"""
AQS Vision Studio — High-Performance GPU/CPU AI Trainer with Real-Time Visual Telemetry.

Features:
  - RTX 5060 Ti (CUDA 12.8 Blackwell BF16/FP16) Mixed Precision + multi-worker DataLoader
  - Selectable Backbones: EfficientNet-B2 (320px recommended) or MobileNetV2 (lightweight)
  - Stratified 80/20 split + Class-Weighted CrossEntropyLoss + AdamW + CosineAnnealingLR
  - Real-time visual telemetry stream:
      * Live Loss & Accuracy curves
      * Augmented training batch thumbnails
      * Validation predictions gallery (misclassifications highlighted first!)
      * Grad-CAM attention heatmaps proving where the model focuses
      * N x N Confusion Matrix + Per-Class Precision/Recall/F1
      * Full-Frame Part Reference Fingerprint centroid & threshold calibration
  - Automatic Export:
      * models/best_model.pth   (PyTorch + embedded Part Fingerprint)
      * models/best_model.onnx  (2-3x faster CPU inference on customer IdeaPad laptops!)
      * models/model_meta.json
      * models/training_report.html (offline archival report)
"""
import os
import io
import time
import json
import base64
import argparse
import threading
from datetime import datetime
from typing import Callable, Optional, Dict, Any, List, Tuple

import cv2
import numpy as np
import torch
import torch.nn as nn
import torch.optim as optim
from torch.utils.data import Dataset, DataLoader
from torchvision import transforms
from PIL import Image

from ai_classifier import build_backbone, enhance_thread_contrast, extract_backbone_embedding, generate_gradcam_overlay
try:
    from model_security import encrypt_file_to_vault
except Exception:
    encrypt_file_to_vault = None

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
DATASET_DIR = os.path.join(BASE_DIR, "dataset")
MODEL_DIR = os.path.join(BASE_DIR, "models")
MODEL_PATH = os.path.join(MODEL_DIR, "best_model.pth")
ONNX_PATH = os.path.join(MODEL_DIR, "best_model.onnx")
META_PATH = os.path.join(MODEL_DIR, "model_meta.json")
REPORT_HTML_PATH = os.path.join(MODEL_DIR, "training_report.html")

TRAINABLE_CLASSES = [
    "thread_present",
    "thread_missing",
    "hole_present",
    "hole_missing",
    "wrong_part",
    "background",
]
PART_REFERENCE_DIR = "part_reference"
IMG_EXTS = (".jpg", ".jpeg", ".png", ".bmp", ".webp")


def _bgr_to_b64(bgr: np.ndarray, size: int = 280, quality: int = 88) -> str:
    if bgr.shape[0] != size or bgr.shape[1] != size:
        bgr = cv2.resize(bgr, (size, size), interpolation=cv2.INTER_AREA)
    ok, buf = cv2.imencode(".jpg", bgr, [int(cv2.IMWRITE_JPEG_QUALITY), quality])
    if not ok:
        return ""
    return "data:image/jpeg;base64," + base64.b64encode(buf.tobytes()).decode("ascii")


def _tensor_to_bgr(tensor: torch.Tensor) -> np.ndarray:
    mean = np.array([0.485, 0.456, 0.406], dtype=np.float32)[:, None, None]
    std = np.array([0.229, 0.224, 0.225], dtype=np.float32)[:, None, None]
    arr = tensor.detach().cpu().numpy() * std + mean
    arr = np.clip(arr.transpose(1, 2, 0) * 255.0, 0, 255).astype(np.uint8)
    return cv2.cvtColor(arr, cv2.COLOR_RGB2BGR)


class ListImageDataset(Dataset):
    def __init__(self, samples: List[Tuple[str, int]], transform=None, apply_thread_enhance: bool = True):
        self.samples = samples
        self.transform = transform
        self.apply_thread_enhance = apply_thread_enhance

    def __len__(self):
        return len(self.samples)

    def __getitem__(self, idx):
        path, label = self.samples[idx]
        if self.apply_thread_enhance:
            bgr = cv2.imread(path)
            if bgr is not None:
                bgr = enhance_thread_contrast(bgr)
                img = Image.fromarray(cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB))
            else:
                img = Image.open(path).convert("RGB")
        else:
            img = Image.open(path).convert("RGB")
        if self.transform is not None:
            img = self.transform(img)
        return img, label, path


def scan_dataset(dataset_dir: str = DATASET_DIR) -> Dict[str, Any]:
    counts: Dict[str, int] = {}
    samples_by_class: Dict[str, List[str]] = {}
    for cls in TRAINABLE_CLASSES:
        p = os.path.join(dataset_dir, cls)
        if os.path.isdir(p):
            files = sorted(
                os.path.join(p, f)
                for f in os.listdir(p)
                if f.lower().endswith(IMG_EXTS)
            )
            counts[cls] = len(files)
            samples_by_class[cls] = files
        else:
            counts[cls] = 0
            samples_by_class[cls] = []

    ref_dir = os.path.join(dataset_dir, PART_REFERENCE_DIR)
    ref_files = (
        sorted(os.path.join(ref_dir, f) for f in os.listdir(ref_dir) if f.lower().endswith(IMG_EXTS))
        if os.path.isdir(ref_dir)
        else []
    )
    counts[PART_REFERENCE_DIR] = len(ref_files)

    active_classes = [cls for cls in TRAINABLE_CLASSES if counts[cls] >= 2]
    return {
        "counts": counts,
        "samples_by_class": samples_by_class,
        "part_reference_files": ref_files,
        "active_classes": active_classes,
        "total_trainable": sum(counts[c] for c in active_classes),
    }


def stratified_split(
    samples_by_class: Dict[str, List[str]],
    active_classes: List[str],
    train_ratio: float = 0.8,
    seed: int = 42,
) -> Tuple[List[Tuple[str, int]], List[Tuple[str, int]]]:
    rng = np.random.default_rng(seed)
    train_samples: List[Tuple[str, int]] = []
    val_samples: List[Tuple[str, int]] = []

    for label_idx, cls in enumerate(active_classes):
        files = list(samples_by_class[cls])
        rng.shuffle(files)
        n = len(files)
        val_n = max(1, int(round(n * (1.0 - train_ratio))))
        if n - val_n < 1:
            val_n = 1
        for f in files[val_n:]:
            train_samples.append((f, label_idx))
        for f in files[:val_n]:
            val_samples.append((f, label_idx))

    return train_samples, val_samples


def compute_part_fingerprint(
    model: nn.Module,
    val_transform,
    device: torch.device,
    ref_files: List[str],
    negative_files: List[str],
) -> Tuple[Optional[np.ndarray], float, Dict[str, Any]]:
    """Compute normalized feature centroid for genuine Sabre Turbine Housing full-frame photos."""
    if len(ref_files) < 3:
        return None, 0.78, {"enabled": False, "reference_count": len(ref_files)}

    model.eval()
    ref_embs = []
    for path in ref_files[:120]:
        try:
            img = Image.open(path).convert("RGB")
            t = val_transform(img).unsqueeze(0).to(device)
            ref_embs.append(extract_backbone_embedding(model, t))
        except Exception:
            continue

    if len(ref_embs) < 3:
        return None, 0.78, {"enabled": False, "reference_count": len(ref_embs)}

    mat = np.stack(ref_embs, axis=0)
    centroid = mat.mean(axis=0)
    centroid = centroid / max(np.linalg.norm(centroid), 1e-6)
    pos_sims = [float(np.dot(e, centroid)) for e in ref_embs]

    neg_sims = []
    for path in negative_files[:60]:
        try:
            img = Image.open(path).convert("RGB")
            t = val_transform(img).unsqueeze(0).to(device)
            emb = extract_backbone_embedding(model, t)
            neg_sims.append(float(np.dot(emb, centroid)))
        except Exception:
            continue

    p10_pos = float(np.percentile(pos_sims, 10))
    if neg_sims:
        p90_neg = float(np.percentile(neg_sims, 90))
        threshold = float(np.clip((p10_pos + p90_neg) / 2.0, 0.65, 0.92))
    else:
        threshold = float(np.clip(p10_pos - 0.06, 0.70, 0.88))

    stats = {
        "enabled": True,
        "reference_count": len(ref_embs),
        "positive_mean": round(float(np.mean(pos_sims)), 4),
        "positive_min": round(float(np.min(pos_sims)), 4),
        "negative_mean": round(float(np.mean(neg_sims)), 4) if neg_sims else None,
        "threshold": round(threshold, 4),
    }
    return centroid.astype(np.float32), threshold, stats


def export_offline_html_report(state: Dict[str, Any], out_path: str = REPORT_HTML_PATH):
    """Save an archival standalone HTML training report with embedded curves & images."""
    history = state.get("history", [])
    rows_html = "".join(
        f"<tr><td>{h['epoch']}</td><td>{h['train_loss']:.4f}</td><td>{h['train_acc']*100:.1f}%</td>"
        f"<td>{h['val_loss']:.4f}</td><td>{h['val_acc']*100:.1f}%</td></tr>"
        for h in history
    )
    gradcam_html = "".join(
        f"<div class='card'><img src='{g['image']}'/><div class='cap'>{g['true_label']} -> {g['pred_label']} ({g['confidence']*100:.0f}%)</div></div>"
        for g in state.get("gradcam_samples", [])
    )
    val_html = "".join(
        f"<div class='card {'ok' if v['correct'] else 'err'}'><img src='{v['image']}'/>"
        f"<div class='cap'>T: {v['true_label']} | P: {v['pred_label']} ({v['confidence']*100:.0f}%)</div></div>"
        for v in state.get("val_gallery", [])
    )
    html = f"""<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>AQS Vision Training Report</title>
<style>
body{{background:#090b0e;color:#e8e6e1;font-family:Inter,system-ui,sans-serif;padding:32px;max-width:1200px;margin:0 auto}}
h1,h2{{color:#c89b54;font-weight:700}} .meta{{display:grid;grid-template-columns:repeat(4,1fr);gap:12px;margin:20px 0}}
.box{{background:#12161c;border:1px solid #242a34;border-radius:10px;padding:14px}}
.val{{font-size:22px;font-weight:800;font-family:monospace;margin-top:4px}}
.grid{{display:grid;grid-template-columns:repeat(auto-fill,minmax(170px,1fr));gap:12px}}
.card{{background:#12161c;border:1px solid #242a34;border-radius:8px;overflow:hidden}}
.card.ok{{border-color:#22c55e}} .card.err{{border-color:#ef4444}}
.card img{{width:100%;display:block}} .cap{{padding:8px;font-size:11px;font-family:monospace}}
table{{width:100%;border-collapse:collapse;margin-top:14px}} th,td{{padding:8px 12px;border-bottom:1px solid #242a34;text-align:left;font-family:monospace;font-size:12px}}
</style></head><body>
<h1>AQS Vision Studio — AI Model Training Report</h1>
<p>Generated: {datetime.now().strftime('%Y-%m-%d %H:%M:%S')} | Backbone: {state.get('arch')} | Resolution: {state.get('image_size')}px | GPU: {state.get('gpu_name')}</p>
<div class="meta">
  <div class="box"><div>Best Val Accuracy</div><div class="val">{state.get('best_val_acc', 0)*100:.1f}%</div></div>
  <div class="box"><div>Best Epoch</div><div class="val">{state.get('best_epoch', 0)} / {state.get('total_epochs', 0)}</div></div>
  <div class="box"><div>Training Time</div><div class="val">{state.get('elapsed_sec', 0):.1f}s</div></div>
  <div class="box"><div>ONNX Export</div><div class="val">{'READY' if state.get('onnx_exported') else 'SKIPPED'}</div></div>
</div>
<h2>Grad-CAM Attention Heatmaps (Where the AI Looks)</h2><div class="grid">{gradcam_html}</div>
<h2>Validation Predictions Gallery</h2><div class="grid">{val_html}</div>
<h2>Epoch History</h2><table><thead><tr><th>Epoch</th><th>Train Loss</th><th>Train Acc</th><th>Val Loss</th><th>Val Acc</th></tr></thead><tbody>{rows_html}</tbody></table>
</body></html>"""
    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    with open(out_path, "w", encoding="utf-8") as f:
        f.write(html)


def run_training(
    arch: str = "efficientnet_b2",
    image_size: int = 320,
    epochs: int = 25,
    batch_size: int = 32,
    learning_rate: float = 0.0008,
    dataset_dir: str = DATASET_DIR,
    state_callback: Optional[Callable[[Dict[str, Any]], None]] = None,
    stop_event: Optional[threading.Event] = None,
) -> Dict[str, Any]:
    """Run full GPU/CPU transfer-learning pipeline with live visual telemetry."""
    os.makedirs(MODEL_DIR, exist_ok=True)
    scan = scan_dataset(dataset_dir)
    active_classes = scan["active_classes"]

    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    gpu_name = torch.cuda.get_device_name(0) if device.type == "cuda" else "CPU"
    vram_total_gb = (
        round(torch.cuda.get_device_properties(0).total_memory / (1024 ** 3), 2)
        if device.type == "cuda"
        else 0.0
    )

    state: Dict[str, Any] = {
        "status": "INITIALIZING",
        "error": None,
        "arch": arch,
        "image_size": image_size,
        "total_epochs": epochs,
        "current_epoch": 0,
        "batch_progress": 0.0,
        "best_val_acc": 0.0,
        "best_epoch": 0,
        "device": str(device),
        "gpu_name": gpu_name,
        "vram_total_gb": vram_total_gb,
        "vram_used_gb": 0.0,
        "throughput_ips": 0.0,
        "elapsed_sec": 0.0,
        "eta_sec": 0.0,
        "class_names": active_classes,
        "dataset_counts": scan["counts"],
        "history": [],
        "confusion_matrix": [],
        "per_class_metrics": [],
        "augmented_samples": [],
        "val_gallery": [],
        "gradcam_samples": [],
        "part_fingerprint": {"enabled": False},
        "onnx_exported": False,
        "log_lines": [],
    }

    def emit(msg: Optional[str] = None):
        if msg:
            ts = datetime.now().strftime("%H:%M:%S")
            state["log_lines"] = (state["log_lines"] + [f"[{ts}] {msg}"])[-60:]
            print(f"  [TRAIN] {msg}")
        if device.type == "cuda":
            state["vram_used_gb"] = round(torch.cuda.memory_allocated(0) / (1024 ** 3), 2)
        if state_callback:
            state_callback(dict(state))

    if len(active_classes) < 2 or scan["total_trainable"] < 12:
        state["status"] = "ERROR"
        state["error"] = f"Need at least 2 classes with >= 12 total images (found {scan['total_trainable']}). Capture more images in Dataset Studio."
        emit(state["error"])
        return state

    emit(f"Initialized {arch} ({image_size}px) on {gpu_name} | Classes: {active_classes} | Total: {scan['total_trainable']}")

    train_transform = transforms.Compose([
        transforms.Resize((image_size, image_size)),
        transforms.RandomHorizontalFlip(),
        transforms.RandomVerticalFlip(),
        transforms.RandomRotation(180),
        transforms.ColorJitter(brightness=0.45, contrast=0.45, saturation=0.22),
        transforms.RandomAffine(degrees=0, translate=(0.08, 0.08), scale=(0.85, 1.15)),
        transforms.ToTensor(),
        transforms.Normalize(mean=[0.485, 0.456, 0.406], std=[0.229, 0.224, 0.225]),
    ])
    val_transform = transforms.Compose([
        transforms.Resize((image_size, image_size)),
        transforms.ToTensor(),
        transforms.Normalize(mean=[0.485, 0.456, 0.406], std=[0.229, 0.224, 0.225]),
    ])

    train_samples, val_samples = stratified_split(scan["samples_by_class"], active_classes, train_ratio=0.8)
    train_ds = ListImageDataset(train_samples, transform=train_transform, apply_thread_enhance=True)
    val_ds = ListImageDataset(val_samples, transform=val_transform, apply_thread_enhance=True)

    # Safe worker count across Windows & Ubuntu
    workers = 4 if (device.type == "cuda" and os.name != "nt") else 0
    pin = device.type == "cuda"
    eff_batch = min(batch_size, max(4, len(train_ds)))

    train_loader = DataLoader(train_ds, batch_size=eff_batch, shuffle=True, num_workers=workers, pin_memory=pin)
    val_loader = DataLoader(val_ds, batch_size=eff_batch, shuffle=False, num_workers=workers, pin_memory=pin)

    num_classes = len(active_classes)
    model = build_backbone(arch, num_classes, pretrained=True).to(device)

    # 2-Phase Transfer Learning: keep stem frozen, fine-tune deeper feature blocks with lower LR
    total_blocks = len(model.features)
    freeze_until = int(total_blocks * 0.40)
    backbone_params = []
    head_params = list(model.classifier.parameters())
    for idx_b, block in enumerate(model.features):
        if idx_b < freeze_until:
            for p in block.parameters():
                p.requires_grad = False
        else:
            backbone_params.extend(block.parameters())

    # Class-weighted CrossEntropy with subtle label smoothing (prevents overconfident false alerts)
    cls_counts = np.array([max(1, scan["counts"][c]) for c in active_classes], dtype=np.float32)
    cls_weights = cls_counts.sum() / (num_classes * cls_counts)
    criterion = nn.CrossEntropyLoss(
        weight=torch.tensor(cls_weights, dtype=torch.float32, device=device),
        label_smoothing=0.05,
    )

    optimizer = optim.AdamW(
        [
            {"params": backbone_params, "lr": learning_rate * 0.35},
            {"params": head_params, "lr": learning_rate},
        ],
        weight_decay=1e-4,
    )
    scheduler = optim.lr_scheduler.CosineAnnealingLR(optimizer, T_max=max(1, epochs), eta_min=learning_rate * 0.04)

    use_amp = device.type == "cuda"
    amp_dtype = torch.bfloat16 if (use_amp and torch.cuda.is_bf16_supported()) else torch.float16
    scaler = torch.amp.GradScaler("cuda", enabled=(use_amp and amp_dtype == torch.float16))

    state["status"] = "TRAINING"
    start_time = time.time()
    best_state_dict = None

    for epoch in range(1, epochs + 1):
        if stop_event and stop_event.is_set():
            state["status"] = "STOPPED"
            emit("Training stopped by user.")
            break

        epoch_start = time.time()
        state["current_epoch"] = epoch
        model.train()
        train_loss_sum = 0.0
        train_correct = 0
        train_total = 0
        captured_aug = False

        num_batches = max(1, len(train_loader))
        for b_idx, (images, labels, _paths) in enumerate(train_loader):
            if stop_event and stop_event.is_set():
                break
            images, labels = images.to(device, non_blocking=True), labels.to(device, non_blocking=True)

            # Grab 8 live augmented training images on batch 0 for the UI
            if not captured_aug:
                captured_aug = True
                aug_previews = []
                for k in range(min(8, images.size(0))):
                    bgr = _tensor_to_bgr(images[k])
                    aug_previews.append({
                        "image": _bgr_to_b64(bgr, size=144),
                        "label": active_classes[int(labels[k].item())],
                    })
                state["augmented_samples"] = aug_previews

            optimizer.zero_grad(set_to_none=True)
            with torch.amp.autocast(device_type=device.type, dtype=amp_dtype, enabled=use_amp):
                outputs = model(images)
                loss = criterion(outputs, labels)

            if scaler.is_enabled():
                scaler.scale(loss).backward()
                scaler.step(optimizer)
                scaler.update()
            else:
                loss.backward()
                optimizer.step()

            bs = images.size(0)
            train_loss_sum += float(loss.item()) * bs
            preds = outputs.argmax(dim=1)
            train_total += bs
            train_correct += int((preds == labels).sum().item())

            state["batch_progress"] = round((b_idx + 1) / num_batches, 3)
            if (b_idx + 1) % max(1, num_batches // 3) == 0:
                emit()

        scheduler.step()
        train_loss = train_loss_sum / max(1, train_total)
        train_acc = train_correct / max(1, train_total)

        # Validation phase
        model.eval()
        val_loss_sum = 0.0
        val_correct = 0
        val_total = 0
        cm = np.zeros((num_classes, num_classes), dtype=np.int64)
        wrong_cards: List[Dict[str, Any]] = []
        right_cards: List[Dict[str, Any]] = []
        gradcam_candidates: List[Tuple[torch.Tensor, str, int, int, float]] = []

        with torch.no_grad():
            for images, labels, paths in val_loader:
                images, labels = images.to(device, non_blocking=True), labels.to(device, non_blocking=True)
                with torch.amp.autocast(device_type=device.type, dtype=amp_dtype, enabled=use_amp):
                    outputs = model(images)
                    loss = criterion(outputs, labels)
                probs = torch.softmax(outputs.float(), dim=1)
                confs, preds = probs.max(dim=1)

                bs = images.size(0)
                val_loss_sum += float(loss.item()) * bs
                val_total += bs
                val_correct += int((preds == labels).sum().item())

                for k in range(bs):
                    t_idx = int(labels[k].item())
                    p_idx = int(preds[k].item())
                    conf = float(confs[k].item())
                    cm[t_idx, p_idx] += 1

                    # Collect visual gallery cards (up to 6 mistakes + 6 correct)
                    if t_idx != p_idx and len(wrong_cards) < 6:
                        raw_bgr = cv2.imread(paths[k])
                        if raw_bgr is not None:
                            wrong_cards.append({
                                "image": _bgr_to_b64(raw_bgr, size=144),
                                "true_label": active_classes[t_idx],
                                "pred_label": active_classes[p_idx],
                                "confidence": round(conf, 4),
                                "correct": False,
                            })
                    elif t_idx == p_idx and len(right_cards) < 6:
                        raw_bgr = cv2.imread(paths[k])
                        if raw_bgr is not None:
                            right_cards.append({
                                "image": _bgr_to_b64(raw_bgr, size=144),
                                "true_label": active_classes[t_idx],
                                "pred_label": active_classes[p_idx],
                                "confidence": round(conf, 4),
                                "correct": True,
                            })

                    if len(gradcam_candidates) < 4 and active_classes[t_idx] in ("thread_present", "thread_missing", "hole_present", "hole_missing", "wrong_part"):
                        if not any(c[2] == t_idx for c in gradcam_candidates):
                            gradcam_candidates.append((images[k:k+1].detach().clone(), paths[k], t_idx, p_idx, conf))

        val_loss = val_loss_sum / max(1, val_total)
        val_acc = val_correct / max(1, val_total)

        # Generate Grad-CAM overlays on key epochs (epoch 1, every 3 epochs, best, or final)
        is_best = val_acc >= state["best_val_acc"]
        if epoch == 1 or epoch % 3 == 0 or is_best or epoch == epochs:
            cam_list = []
            for tensor_1, path_1, t_idx, p_idx, conf in gradcam_candidates:
                try:
                    raw_bgr = cv2.imread(path_1)
                    if raw_bgr is not None:
                        overlay = generate_gradcam_overlay(model, tensor_1.to(device), cv2.resize(raw_bgr, (224, 224)), target_class=p_idx)
                        cam_list.append({
                            "image": _bgr_to_b64(overlay, size=180),
                            "true_label": active_classes[t_idx],
                            "pred_label": active_classes[p_idx],
                            "confidence": round(conf, 4),
                        })
                except Exception:
                    pass
            if cam_list:
                state["gradcam_samples"] = cam_list

        # Per-class precision / recall / F1
        per_class = []
        for idx_c, cname in enumerate(active_classes):
            tp = int(cm[idx_c, idx_c])
            fp = int(cm[:, idx_c].sum() - tp)
            fn = int(cm[idx_c, :].sum() - tp)
            prec = tp / max(1, tp + fp)
            rec = tp / max(1, tp + fn)
            f1 = (2 * prec * rec) / max(1e-6, prec + rec)
            per_class.append({
                "class_name": cname,
                "support": int(cm[idx_c, :].sum()),
                "precision": round(prec, 4),
                "recall": round(rec, 4),
                "f1": round(f1, 4),
            })

        epoch_dur = max(0.01, time.time() - epoch_start)
        elapsed = time.time() - start_time
        eta = (elapsed / epoch) * (epochs - epoch)

        state["elapsed_sec"] = round(elapsed, 1)
        state["eta_sec"] = round(eta, 1)
        state["throughput_ips"] = round((train_total + val_total) / epoch_dur, 1)
        state["confusion_matrix"] = cm.tolist()
        state["per_class_metrics"] = per_class
        state["val_gallery"] = wrong_cards + right_cards[: max(0, 10 - len(wrong_cards))]
        state["history"].append({
            "epoch": epoch,
            "train_loss": round(train_loss, 4),
            "train_acc": round(train_acc, 4),
            "val_loss": round(val_loss, 4),
            "val_acc": round(val_acc, 4),
            "lr": round(optimizer.param_groups[0]["lr"], 6),
        })

        if is_best:
            state["best_val_acc"] = round(val_acc, 4)
            state["best_epoch"] = epoch
            best_state_dict = {k: v.detach().cpu().clone() for k, v in model.state_dict().items()}

        emit(
            f"Epoch {epoch:02d}/{epochs} | Train Loss {train_loss:.4f} Acc {train_acc:.1%} | "
            f"Val Loss {val_loss:.4f} Acc {val_acc:.1%}{' * BEST' if is_best else ''}"
        )

    # Restore best weights, compute Part Identity Fingerprint, and export .pth + .onnx
    if best_state_dict is not None:
        model.load_state_dict(best_state_dict)
        model.to(device)
        model.eval()

        neg_files = scan["samples_by_class"].get("wrong_part", []) + scan["samples_by_class"].get("background", [])
        centroid, sim_thresh, fp_stats = compute_part_fingerprint(
            model, val_transform, device, scan["part_reference_files"], neg_files
        )
        state["part_fingerprint"] = fp_stats

        torch.save(
            {
                "arch": arch,
                "model_state_dict": best_state_dict,
                "class_names": active_classes,
                "num_classes": num_classes,
                "image_size": image_size,
                "val_accuracy": state["best_val_acc"],
                "epoch": state["best_epoch"],
                "enhance_threads": True,
                "part_centroid": centroid.tolist() if centroid is not None else None,
                "part_similarity_threshold": sim_thresh,
            },
            MODEL_PATH,
        )
        emit(f"Saved best PyTorch model -> {MODEL_PATH}")

        # Export ONNX for 2-3x faster CPU inference on customer IdeaPad laptops
        try:
            model_cpu = build_backbone(arch, num_classes, pretrained=False)
            model_cpu.load_state_dict(best_state_dict)
            model_cpu.eval()
            dummy = torch.randn(1, 3, image_size, image_size)
            export_kwargs = dict(
                input_names=["input"],
                output_names=["logits"],
                dynamic_axes={"input": {0: "batch"}, "logits": {0: "batch"}},
                opset_version=17,
            )
            try:
                torch.onnx.export(model_cpu, dummy, ONNX_PATH, dynamo=False, **export_kwargs)
            except TypeError:
                torch.onnx.export(model_cpu, dummy, ONNX_PATH, **export_kwargs)
            state["onnx_exported"] = True
            emit(f"Exported ONNX CPU model -> {ONNX_PATH}")
        except Exception as e:
            emit(f"ONNX export skipped ({e}) — PyTorch .pth model is ready.")

        # Encrypt trained model weights into AES-256-GCM .enc vaults for secure client deployment
        if encrypt_file_to_vault is not None:
            try:
                enc_ok = encrypt_file_to_vault(MODEL_PATH, MODEL_PATH + ".enc", MODEL_DIR)
                if os.path.exists(ONNX_PATH):
                    encrypt_file_to_vault(ONNX_PATH, ONNX_PATH + ".enc", MODEL_DIR)
                if enc_ok:
                    state["vault_encrypted"] = True
                    emit("Encrypted model weights into AES-256-GCM vault (.enc) for secure client deployment.")
            except Exception as e:
                emit(f"Model vault encryption skipped ({e}).")

        meta = {
            "arch": arch,
            "class_names": active_classes,
            "num_classes": num_classes,
            "image_size": image_size,
            "best_epoch": state["best_epoch"],
            "best_val_accuracy": state["best_val_acc"],
            "training_time_seconds": state["elapsed_sec"],
            "device": str(device),
            "gpu_name": gpu_name,
            "part_fingerprint": fp_stats,
            "onnx_exported": state["onnx_exported"],
            "model_path": MODEL_PATH,
        }
        with open(META_PATH, "w", encoding="utf-8") as f:
            json.dump(meta, f, indent=2)

        export_offline_html_report(state, REPORT_HTML_PATH)
        emit(f"Saved offline report -> {REPORT_HTML_PATH}")

    if state["status"] == "TRAINING":
        state["status"] = "COMPLETED"
    emit(f"Training finished! Best Val Acc: {state['best_val_acc']:.1%} (Epoch {state['best_epoch']})")
    return state


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="AQS Vision Studio GPU/CPU Trainer")
    parser.add_argument("--arch", default="efficientnet_b2", choices=["efficientnet_b2", "mobilenet_v2"])
    parser.add_argument("--img-size", type=int, default=320)
    parser.add_argument("--epochs", type=int, default=25)
    parser.add_argument("--batch-size", type=int, default=32)
    parser.add_argument("--lr", type=float, default=0.0008)
    args = parser.parse_args()
    run_training(
        arch=args.arch,
        image_size=args.img_size,
        epochs=args.epochs,
        batch_size=args.batch_size,
        learning_rate=args.lr,
    )
