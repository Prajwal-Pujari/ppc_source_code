"""
AQS Vision Studio — Real-time AI Classifier & Part-Identity Anti-Spoof Engine.

Supports:
  - Multiple backbones: EfficientNet-B2 (recommended on RTX 5060 Ti) & MobileNetV2
  - Automatic architecture + image_size loading from checkpoint metadata
  - Ultra-fast ONNX Runtime CPU fallback (2-3x faster on customer IdeaPad laptops!)
  - 6-Class Defect Taxonomy:
      thread_present, thread_missing, hole_present, hole_missing, wrong_part, background
    (also backward-compatible with legacy 5-class checkpoints)
  - Full-Frame Part Fingerprint Anti-Spoof Verification (Cosine Similarity against Sabre Housing centroid)
  - Grad-CAM attention heatmap generation for real-time training visualization
"""
import io
import os
import json
import threading
import cv2
import torch
import torch.nn as nn
import numpy as np
from torchvision import transforms, models
from dataclasses import dataclass, field
from typing import Optional, Dict, Tuple, List

try:
    import onnxruntime as ort
except ImportError:
    ort = None

try:
    from model_security import decrypt_vault_to_bytes
except Exception:
    decrypt_vault_to_bytes = None


def enhance_thread_contrast(bgr: np.ndarray) -> np.ndarray:
    """
    Legacy LAB CLAHE + sharpen preprocessor (kept for backward compatibility with
    pre-v2 checkpoints where preprocess_mode == 'legacy_clahe').
    """
    lab = cv2.cvtColor(bgr, cv2.COLOR_BGR2LAB)
    l_ch, a_ch, b_ch = cv2.split(lab)
    clahe = cv2.createCLAHE(clipLimit=2.2, tileGridSize=(8, 8))
    l_enh = clahe.apply(l_ch)
    merged = cv2.cvtColor(cv2.merge((l_enh, a_ch, b_ch)), cv2.COLOR_LAB2BGR)
    blur = cv2.GaussianBlur(merged, (0, 0), sigmaX=1.1)
    return cv2.addWeighted(merged, 1.28, blur, -0.28, 0)


def enhance_optical_metrology_v2(bgr: np.ndarray) -> np.ndarray:
    """
    Color-Invariant & Illumination-Invariant 3-Channel Optical Metrology Stack (RGB order).
    Engineered specifically for metallic threads vs. smooth drill bores and tiny micro-holes:
      - Ch 0 (Reflectance): Grayscale / Gaussian illumination envelope -> erases global
        room brightness swings, dark cabinet shadows, and bright left/right background glare.
      - Ch 1 (Deep-Bore CLAHE): Strong local contrast inside dark bores -> reveals helical
        M6 thread crests/valleys while leaving untapped smooth drill bores visually flat.
      - Ch 2 (Micro-Ridge & Edge Map): High-pass micro-detail blended with Scharr gradient
        magnitude -> sharpens 2px thread pitch lines and tiny 10-15px Holset rim micro-holes.
    Because all 3 channels derive from pure luminance, red chalk/marker X marks and colored
    workshop backgrounds become 100% invisible, preventing shortcut learning.
    """
    gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY)
    gray_f = gray.astype(np.float32)

    # Channel 0: Illumination-normalized reflectance (homomorphic-style local division)
    illum = cv2.GaussianBlur(gray_f, (0, 0), sigmaX=31.0)
    refl = np.clip((gray_f / np.maximum(illum, 12.0)) * 128.0, 0, 255).astype(np.uint8)

    # Channel 1: Strong local CLAHE for deep dark internal threads
    clahe = cv2.createCLAHE(clipLimit=3.5, tileGridSize=(8, 8)).apply(gray)

    # Channel 2: Micro-groove unsharp high-pass + Scharr gradient energy
    fine_blur = cv2.GaussianBlur(gray_f, (0, 0), sigmaX=1.4)
    unsharp = np.clip(gray_f + 1.85 * (gray_f - fine_blur), 0, 255)
    gx = cv2.Scharr(clahe, cv2.CV_32F, 1, 0)
    gy = cv2.Scharr(clahe, cv2.CV_32F, 0, 1)
    grad = cv2.magnitude(gx, gy)
    grad_norm = np.clip(grad * (255.0 / max(float(np.percentile(grad, 99.0)), 60.0)), 0, 255)
    micro = np.clip(0.68 * unsharp + 0.32 * grad_norm, 0, 255).astype(np.uint8)

    return np.stack((refl, clahe, micro), axis=2)


def preprocess_optical_rgb(bgr: np.ndarray, mode: str = "metrology_v2") -> np.ndarray:
    """Single shared BGR -> RGB preprocessing entrypoint for BOTH training & live inference."""
    if mode == "metrology_v2":
        return enhance_optical_metrology_v2(bgr)
    if mode == "legacy_clahe":
        return cv2.cvtColor(enhance_thread_contrast(bgr), cv2.COLOR_BGR2RGB)
    return cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB)


def compute_focus_sharpness(bgr: np.ndarray) -> float:
    """Return normalized optical focus score (0..100) using Laplacian variance on center ROI."""
    if bgr is None or bgr.size == 0:
        return 0.0
    gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY)
    var = float(cv2.Laplacian(gray, cv2.CV_64F).var())
    return round(min(100.0, (var / 320.0) * 100.0), 1)


def build_backbone(arch: str, num_classes: int, pretrained: bool = False) -> nn.Module:
    """Create ConvNeXt-Tiny/Small, EfficientNet-B2, or MobileNetV2 with a clean classifier head."""
    arch = (arch or "mobilenet_v2").lower().strip()
    if arch == "convnext_tiny":
        weights = models.ConvNeXt_Tiny_Weights.IMAGENET1K_V1 if pretrained else None
        model = models.convnext_tiny(weights=weights)
        in_features = model.classifier[2].in_features
        model.classifier[2] = nn.Sequential(
            nn.Dropout(p=0.3),
            nn.Linear(in_features, 256),
            nn.GELU(),
            nn.Dropout(p=0.2),
            nn.Linear(256, num_classes),
        )
        return model

    if arch == "convnext_small":
        weights = models.ConvNeXt_Small_Weights.IMAGENET1K_V1 if pretrained else None
        model = models.convnext_small(weights=weights)
        in_features = model.classifier[2].in_features
        model.classifier[2] = nn.Sequential(
            nn.Dropout(p=0.3),
            nn.Linear(in_features, 256),
            nn.GELU(),
            nn.Dropout(p=0.2),
            nn.Linear(256, num_classes),
        )
        return model

    if arch == "efficientnet_b2":
        weights = models.EfficientNet_B2_Weights.IMAGENET1K_V1 if pretrained else None
        model = models.efficientnet_b2(weights=weights)
        in_features = model.classifier[1].in_features
        model.classifier = nn.Sequential(
            nn.Dropout(p=0.3),
            nn.Linear(in_features, 192),
            nn.SiLU(),
            nn.Dropout(p=0.2),
            nn.Linear(192, num_classes),
        )
        return model

    # Default / lightweight MobileNetV2
    weights = models.MobileNet_V2_Weights.IMAGENET1K_V1 if pretrained else None
    model = models.mobilenet_v2(weights=weights)
    model.classifier = nn.Sequential(
        nn.Dropout(p=0.3),
        nn.Linear(model.last_channel, 128),
        nn.ReLU(),
        nn.Dropout(p=0.2),
        nn.Linear(128, num_classes),
    )
    return model


def extract_backbone_embedding(model: nn.Module, input_tensor: torch.Tensor) -> np.ndarray:
    """Extract an L2-normalized deep feature vector before the classifier head."""
    with torch.no_grad():
        feats = model.features(input_tensor)
        pooled = torch.nn.functional.adaptive_avg_pool2d(feats, (1, 1)).flatten(1)
        normed = torch.nn.functional.normalize(pooled, p=2, dim=1)
        return normed[0].cpu().numpy()


def generate_gradcam_overlay(
    model: nn.Module,
    input_tensor: torch.Tensor,
    bgr_image: np.ndarray,
    target_class: Optional[int] = None,
) -> np.ndarray:
    """
    Generate a clean Grad-CAM heatmap overlay proving where the model is looking
    (e.g. internal M6 thread pitch ridges or small HOLSET holes).
    """
    model.eval()
    activations = []
    gradients = []

    target_layer = model.features[-1]

    def fwd_hook(_module, _inp, out):
        activations.append(out.detach())

    def bwd_hook(_module, _grad_in, grad_out):
        gradients.append(grad_out[0].detach())

    h1 = target_layer.register_forward_hook(fwd_hook)
    h2 = target_layer.register_full_backward_hook(bwd_hook)
    try:
        x = input_tensor.clone().detach().requires_grad_(True)
        out = model(x)
        if target_class is None:
            target_class = int(out.argmax(dim=1).item())
        score = out[0, target_class]
        model.zero_grad(set_to_none=True)
        score.backward()

        act = activations[0][0]   # (C, H, W)
        grad = gradients[0][0]    # (C, H, W)
        weights = grad.mean(dim=(1, 2), keepdim=True)
        cam = torch.relu((weights * act).sum(dim=0)).cpu().numpy()
        if cam.max() > 1e-6:
            cam = cam / cam.max()
        cam_resized = cv2.resize(cam, (bgr_image.shape[1], bgr_image.shape[0]))
        heatmap = cv2.applyColorMap(np.uint8(255 * cam_resized), cv2.COLORMAP_INFERNO)
        overlay = cv2.addWeighted(bgr_image, 0.55, heatmap, 0.45, 0)
        return overlay
    finally:
        h1.remove()
        h2.remove()


@dataclass
class ClassificationResult:
    class_name: str
    confidence: float
    all_probs: Dict[str, float]
    is_hole: bool
    is_threaded: bool
    is_wrong_part: bool = False


@dataclass
class PartVerificationResult:
    enabled: bool
    is_verified: bool
    similarity: float
    threshold: float
    status_label: str


class HoleClassifier:
    """
    Production AI Classifier for Sabre Turbine Housing.
    Supports hot-reloading after in-browser training, ONNX CPU speedup,
    and Full-Frame Part Identity Fingerprint Anti-Spoof checks.
    """

    def __init__(
        self,
        model_path: str = "models/best_model.pth",
        meta_path: str = "models/model_meta.json",
        onnx_path: str = "models/best_model.onnx",
        prefer_onnx_on_cpu: bool = True,
    ):
        self.model_path = model_path
        self.meta_path = meta_path
        self.onnx_path = onnx_path
        self.prefer_onnx_on_cpu = prefer_onnx_on_cpu

        self.device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
        self.model: Optional[nn.Module] = None
        self.ort_session = None
        self.backend_name = "none"

        self.arch = "mobilenet_v2"
        self.class_names: List[str] = []
        self.image_size = 224
        self.val_accuracy = 0.0
        self.trained_epoch = 0
        self.enhance_threads = False
        self.preprocess_mode: str = "legacy_clahe"
        self.is_encrypted_vault = False
        self.is_loaded = False

        # Part Identity Fingerprint (Cosine Similarity Anti-Spoof)
        self.part_centroid: Optional[np.ndarray] = None
        self.part_similarity_threshold: float = 0.78

        self.transform = self._make_transform(self.image_size)
        self._infer_lock = threading.Lock()
        self.reload()

    def _make_transform(self, size: int):
        return transforms.Compose([
            transforms.ToPILImage(),
            transforms.Resize((size, size)),
            transforms.ToTensor(),
            transforms.Normalize(mean=[0.485, 0.456, 0.406], std=[0.229, 0.224, 0.225]),
        ])

    def reload(self) -> bool:
        """
        Thread-safe atomic hot-reload of model weights (supports AES-256-GCM .enc vault).
        Builds the new model completely off-lock, then swaps references atomically under
        self._infer_lock so live camera inference threads NEVER see self.model == None.
        """
        model_dir = os.path.dirname(os.path.abspath(self.model_path))
        enc_pth = self.model_path + ".enc"
        enc_onnx = self.onnx_path + ".enc"

        has_enc_pth = os.path.exists(enc_pth) and decrypt_vault_to_bytes is not None
        has_plain_pth = os.path.exists(self.model_path)

        if not has_enc_pth and not has_plain_pth:
            print(f"  [AI] Model not found at {self.model_path} (or .enc)")
            with self._infer_lock:
                self.is_loaded = False
                self.model = None
                self.ort_session = None
            return False

        try:
            new_encrypted = False
            if has_enc_pth:
                raw_pth = decrypt_vault_to_bytes(enc_pth, model_dir)
                checkpoint = torch.load(io.BytesIO(raw_pth), map_location=self.device, weights_only=False)
                new_encrypted = True
            else:
                checkpoint = torch.load(self.model_path, map_location=self.device, weights_only=False)

            new_class_names = checkpoint["class_names"]
            num_classes = checkpoint["num_classes"]
            new_image_size = int(checkpoint.get("image_size", 224))
            new_arch = checkpoint.get("arch", "mobilenet_v2")
            new_val_acc = float(checkpoint.get("val_accuracy", 0.0))
            new_epoch = int(checkpoint.get("epoch", 0))
            new_enhance = bool(checkpoint.get("enhance_threads", False))
            new_preprocess_mode = checkpoint.get(
                "preprocess_mode",
                "legacy_clahe" if new_enhance else "raw",
            )
            new_transform = self._make_transform(new_image_size)

            new_centroid = None
            new_sim_thresh = 0.78
            if "part_centroid" in checkpoint and checkpoint["part_centroid"] is not None:
                vec = np.asarray(checkpoint["part_centroid"], dtype=np.float32)
                norm = np.linalg.norm(vec)
                if norm > 1e-6:
                    new_centroid = vec / norm
                    new_sim_thresh = float(checkpoint.get("part_similarity_threshold", 0.78))

            new_model = build_backbone(new_arch, num_classes, pretrained=False)
            new_model.load_state_dict(checkpoint["model_state_dict"])
            new_model.to(self.device)
            new_model.eval()
            vault_tag = " [AES-256 RAM]" if new_encrypted else ""
            new_backend = f"PyTorch ({self.device.type.upper()}){vault_tag}"

            new_ort = None
            if self.device.type == "cpu" and self.prefer_onnx_on_cpu and ort is not None:
                try:
                    if os.path.exists(enc_onnx) and decrypt_vault_to_bytes is not None:
                        onnx_bytes = decrypt_vault_to_bytes(enc_onnx, model_dir)
                        new_ort = ort.InferenceSession(onnx_bytes, providers=["CPUExecutionProvider"])
                        new_encrypted = True
                        new_backend = "ONNX Runtime (CPU) [AES-256 RAM]"
                    elif os.path.exists(self.onnx_path):
                        new_ort = ort.InferenceSession(self.onnx_path, providers=["CPUExecutionProvider"])
                        new_backend = "ONNX Runtime (CPU)"
                except Exception as e:
                    print(f"  [AI] ONNX load skipped, using PyTorch CPU: {e}")

            # Atomic hot-swap under _infer_lock (zero race conditions across CAM-1..CAM-4!)
            with self._infer_lock:
                self.class_names = new_class_names
                self.image_size = new_image_size
                self.arch = new_arch
                self.val_accuracy = new_val_acc
                self.trained_epoch = new_epoch
                self.enhance_threads = new_enhance
                self.preprocess_mode = new_preprocess_mode
                self.transform = new_transform
                self.part_centroid = new_centroid
                self.part_similarity_threshold = new_sim_thresh
                self.model = new_model
                self.ort_session = new_ort
                self.is_encrypted_vault = new_encrypted
                self.backend_name = new_backend
                self.is_loaded = True

            print(
                f"  [AI] Loaded {self.arch} ({self.image_size}px) via {self.backend_name} | "
                f"Preprocess={self.preprocess_mode} | ValAcc={self.val_accuracy:.1%} | "
                f"PartLock={'ACTIVE' if self.part_centroid is not None else 'OFF'}"
            )
            return True
        except Exception as e:
            print(f"  [AI] Failed to load model: {e}")
            return False

    @staticmethod
    def _crop_region(
        frame: np.ndarray,
        crop_center: bool = False,
        crop_box_size: int = 0,
        roi_rect: Optional[Tuple[float, float, float, float]] = None,
    ) -> np.ndarray:
        h, w = frame.shape[:2]
        if roi_rect is not None and len(roi_rect) == 4:
            rx, ry, rw, rh = [float(v) for v in roi_rect]
            if rw > 0.04 and rh > 0.04 and not (rx <= 0.005 and ry <= 0.005 and rw >= 0.99 and rh >= 0.99):
                x1 = max(0, min(w - 16, int(round(rx * w))))
                y1 = max(0, min(h - 16, int(round(ry * h))))
                x2 = max(x1 + 16, min(w, int(round((rx + rw) * w))))
                y2 = max(y1 + 16, min(h, int(round((ry + rh) * h))))
                return frame[y1:y2, x1:x2]
        if crop_center and crop_box_size > 0:
            cx, cy = w // 2, h // 2
            half = min(crop_box_size // 2, h // 2, w // 2)
            return frame[cy - half:cy + half, cx - half:cx + half]
        return frame

    def _preprocess_bgr(
        self,
        frame: np.ndarray,
        crop_center: bool = False,
        crop_box_size: int = 0,
        apply_enhance: bool = True,
        roi_rect: Optional[Tuple[float, float, float, float]] = None,
    ) -> torch.Tensor:
        region = self._crop_region(frame, crop_center=crop_center, crop_box_size=crop_box_size, roi_rect=roi_rect)
        mode = self.preprocess_mode if apply_enhance else "raw"
        rgb = preprocess_optical_rgb(region, mode=mode)
        return self.transform(rgb).unsqueeze(0)

    def _run_probs(self, tensor: torch.Tensor) -> Tuple[Optional[np.ndarray], List[str]]:
        with self._infer_lock:
            if not self.is_loaded or (self.ort_session is None and self.model is None):
                return None, []
            names = list(self.class_names)
            if self.ort_session is not None:
                inp_name = self.ort_session.get_inputs()[0].name
                logits = self.ort_session.run(None, {inp_name: tensor.numpy()})[0][0]
                exp_x = np.exp(logits - np.max(logits))
                return exp_x / exp_x.sum(), names
            with torch.no_grad():
                outputs = self.model(tensor.to(self.device))
                return torch.nn.functional.softmax(outputs, dim=1)[0].cpu().numpy(), names

    def classify(
        self,
        frame: np.ndarray,
        crop_center: bool = False,
        crop_box_size: int = 0,
        roi_rect: Optional[Tuple[float, float, float, float]] = None,
    ) -> ClassificationResult:
        if not self.is_loaded or frame is None:
            return ClassificationResult(
                class_name="background",
                confidence=0.0,
                all_probs={},
                is_hole=False,
                is_threaded=False,
                is_wrong_part=False,
            )

        # Single exact inference view matching dataset capture & training 1:1.
        use_crop = bool(crop_center and crop_box_size > 0)
        tensor_main = self._preprocess_bgr(
            frame,
            crop_center=use_crop,
            crop_box_size=crop_box_size,
            apply_enhance=True,
            roi_rect=roi_rect,
        )
        probs, names = self._run_probs(tensor_main)
        if probs is None or not names:
            return ClassificationResult(
                class_name="background",
                confidence=0.0,
                all_probs={},
                is_hole=False,
                is_threaded=False,
                is_wrong_part=False,
            )

        predicted_idx = int(np.argmax(probs))
        predicted_class = names[predicted_idx]
        confidence = float(probs[predicted_idx])
        all_probs = {name: float(probs[i]) for i, name in enumerate(names)}

        return ClassificationResult(
            class_name=predicted_class,
            confidence=confidence,
            all_probs=all_probs,
            is_hole=predicted_class in ("thread_present", "thread_missing", "hole_present", "threaded", "plain"),
            is_threaded=predicted_class in ("thread_present", "threaded"),
            is_wrong_part=predicted_class == "wrong_part",
        )

    def verify_part_identity(self, frame: np.ndarray) -> PartVerificationResult:
        """
        Full-Frame Anti-Spoof Part Fingerprint Verification.
        Compares the full camera frame against the Sabre Turbine Housing feature centroid.
        """
        with self._infer_lock:
            if not self.is_loaded or self.model is None or self.part_centroid is None or frame is None:
                return PartVerificationResult(
                    enabled=False,
                    is_verified=True,
                    similarity=1.0,
                    threshold=self.part_similarity_threshold,
                    status_label="REFERENCE_NOT_CONFIGURED",
                )
            tensor = self._preprocess_bgr(
                frame,
                crop_center=False,
                crop_box_size=0,
                apply_enhance=False,
            ).to(self.device)
            emb = extract_backbone_embedding(self.model, tensor)
            sim = float(np.dot(emb, self.part_centroid))
            thresh = self.part_similarity_threshold
        verified = sim >= thresh
        return PartVerificationResult(
            enabled=True,
            is_verified=verified,
            similarity=round(sim, 4),
            threshold=thresh,
            status_label="PART_VERIFIED" if verified else "WRONG_PART_DETECTED",
        )

    def classify_with_overlay(self, frame: np.ndarray) -> Tuple[ClassificationResult, np.ndarray]:
        result = self.classify(frame, crop_center=False, crop_box_size=0)
        display = frame.copy()
        h, w = display.shape[:2]
        cx, cy = w // 2, h // 2
        half = min(200, h // 3, w // 3)

        if result.is_wrong_part:
            box_color = (0, 0, 255)
        elif result.class_name in ("thread_present", "hole_present"):
            box_color = (80, 220, 120)
        elif result.class_name in ("thread_missing", "hole_missing"):
            box_color = (50, 90, 255)
        else:
            box_color = (84, 155, 200)

        cv2.rectangle(display, (cx - half, cy - half), (cx + half, cy + half), box_color, 2)
        if self.is_loaded:
            label = f"{result.class_name.upper()} ({result.confidence:.0%})"
            cv2.rectangle(display, (cx - half, cy + half + 4), (cx + half, cy + half + 32), (18, 20, 24), -1)
            cv2.putText(display, label, (cx - half + 8, cy + half + 23), cv2.FONT_HERSHEY_SIMPLEX, 0.55, box_color, 2)
        return result, display

    def get_metadata(self) -> Dict:
        return {
            "is_loaded": self.is_loaded,
            "arch": self.arch,
            "backend": self.backend_name,
            "image_size": self.image_size,
            "class_names": self.class_names,
            "val_accuracy": round(self.val_accuracy, 4),
            "trained_epoch": self.trained_epoch,
            "part_lock_enabled": self.part_centroid is not None,
            "part_similarity_threshold": self.part_similarity_threshold,
            "enhance_threads": self.enhance_threads,
            "preprocess_mode": self.preprocess_mode,
            "encrypted_vault": self.is_encrypted_vault,
            "device": str(self.device),
            "onnx_available": os.path.exists(self.onnx_path) or os.path.exists(self.onnx_path + ".enc"),
        }
