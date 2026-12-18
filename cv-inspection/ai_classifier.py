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
    Bring out fine internal M6 helical thread ridges & micro-holes inside dark metallic bores
    using LAB-space gentle CLAHE + subtle edge sharpening. Applied identically during
    training and live inference so the neural network sees crisp thread pitch geometry.
    """
    lab = cv2.cvtColor(bgr, cv2.COLOR_BGR2LAB)
    l_ch, a_ch, b_ch = cv2.split(lab)
    clahe = cv2.createCLAHE(clipLimit=2.2, tileGridSize=(8, 8))
    l_enh = clahe.apply(l_ch)
    merged = cv2.cvtColor(cv2.merge((l_enh, a_ch, b_ch)), cv2.COLOR_LAB2BGR)
    blur = cv2.GaussianBlur(merged, (0, 0), sigmaX=1.1)
    return cv2.addWeighted(merged, 1.28, blur, -0.28, 0)


def compute_focus_sharpness(bgr: np.ndarray) -> float:
    """Return normalized optical focus score (0..100) using Laplacian variance on center ROI."""
    if bgr is None or bgr.size == 0:
        return 0.0
    gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY)
    var = float(cv2.Laplacian(gray, cv2.CV_64F).var())
    return round(min(100.0, (var / 320.0) * 100.0), 1)


def build_backbone(arch: str, num_classes: int, pretrained: bool = False) -> nn.Module:
    """Create either EfficientNet-B2 or MobileNetV2 with a clean feature + classifier head."""
    arch = (arch or "mobilenet_v2").lower().strip()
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
        """Load or hot-reload model weights (supports AES-256-GCM .enc in-memory vault)."""
        self.is_loaded = False
        self.model = None
        self.ort_session = None
        self.part_centroid = None
        self.is_encrypted_vault = False

        model_dir = os.path.dirname(os.path.abspath(self.model_path))
        enc_pth = self.model_path + ".enc"
        enc_onnx = self.onnx_path + ".enc"

        has_enc_pth = os.path.exists(enc_pth) and decrypt_vault_to_bytes is not None
        has_plain_pth = os.path.exists(self.model_path)

        if not has_enc_pth and not has_plain_pth:
            print(f"  [AI] Model not found at {self.model_path} (or .enc)")
            return False

        try:
            if has_enc_pth:
                raw_pth = decrypt_vault_to_bytes(enc_pth, model_dir)
                checkpoint = torch.load(io.BytesIO(raw_pth), map_location=self.device, weights_only=False)
                self.is_encrypted_vault = True
            else:
                checkpoint = torch.load(self.model_path, map_location=self.device, weights_only=False)

            self.class_names = checkpoint["class_names"]
            num_classes = checkpoint["num_classes"]
            self.image_size = int(checkpoint.get("image_size", 224))
            self.arch = checkpoint.get("arch", "mobilenet_v2")
            self.val_accuracy = float(checkpoint.get("val_accuracy", 0.0))
            self.trained_epoch = int(checkpoint.get("epoch", 0))
            self.enhance_threads = bool(checkpoint.get("enhance_threads", False))
            self.transform = self._make_transform(self.image_size)

            # Load Part Identity Fingerprint if embedded in checkpoint
            if "part_centroid" in checkpoint and checkpoint["part_centroid"] is not None:
                vec = np.asarray(checkpoint["part_centroid"], dtype=np.float32)
                norm = np.linalg.norm(vec)
                if norm > 1e-6:
                    self.part_centroid = vec / norm
                    self.part_similarity_threshold = float(checkpoint.get("part_similarity_threshold", 0.78))

            self.model = build_backbone(self.arch, num_classes, pretrained=False)
            self.model.load_state_dict(checkpoint["model_state_dict"])
            self.model.to(self.device)
            self.model.eval()
            vault_tag = " [AES-256 RAM]" if self.is_encrypted_vault else ""
            self.backend_name = f"PyTorch ({self.device.type.upper()}){vault_tag}"

            # Optional ONNX Runtime acceleration on CPU-only shop-floor laptops (IdeaPad)
            if self.device.type == "cpu" and self.prefer_onnx_on_cpu and ort is not None:
                try:
                    if os.path.exists(enc_onnx) and decrypt_vault_to_bytes is not None:
                        onnx_bytes = decrypt_vault_to_bytes(enc_onnx, model_dir)
                        self.ort_session = ort.InferenceSession(onnx_bytes, providers=["CPUExecutionProvider"])
                        self.is_encrypted_vault = True
                        self.backend_name = "ONNX Runtime (CPU) [AES-256 RAM]"
                    elif os.path.exists(self.onnx_path):
                        self.ort_session = ort.InferenceSession(self.onnx_path, providers=["CPUExecutionProvider"])
                        self.backend_name = "ONNX Runtime (CPU)"
                except Exception as e:
                    print(f"  [AI] ONNX load skipped, using PyTorch CPU: {e}")

            self.is_loaded = True
            print(
                f"  [AI] Loaded {self.arch} ({self.image_size}px) via {self.backend_name} | "
                f"ThreadEnhance={self.enhance_threads} | ValAcc={self.val_accuracy:.1%} | "
                f"PartLock={'ACTIVE' if self.part_centroid is not None else 'OFF'}"
            )
            return True
        except Exception as e:
            print(f"  [AI] Failed to load model: {e}")
            return False

    def _preprocess_bgr(
        self,
        frame: np.ndarray,
        crop_center: bool = False,
        crop_box_size: int = 0,
        apply_enhance: bool = True,
    ) -> torch.Tensor:
        if crop_center and crop_box_size > 0:
            h, w = frame.shape[:2]
            cx, cy = w // 2, h // 2
            half = min(crop_box_size // 2, h // 2, w // 2)
            region = frame[cy - half:cy + half, cx - half:cx + half]
        else:
            region = frame
        if apply_enhance and self.enhance_threads:
            region = enhance_thread_contrast(region)
        rgb = cv2.cvtColor(region, cv2.COLOR_BGR2RGB)
        return self.transform(rgb).unsqueeze(0)

    def _run_probs(self, tensor: torch.Tensor) -> np.ndarray:
        with self._infer_lock:
            if self.ort_session is not None:
                inp_name = self.ort_session.get_inputs()[0].name
                logits = self.ort_session.run(None, {inp_name: tensor.numpy()})[0][0]
                exp_x = np.exp(logits - np.max(logits))
                return exp_x / exp_x.sum()
            with torch.no_grad():
                outputs = self.model(tensor.to(self.device))
                return torch.nn.functional.softmax(outputs, dim=1)[0].cpu().numpy()

    def classify(
        self,
        frame: np.ndarray,
        crop_center: bool = False,
        crop_box_size: int = 0,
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
        # Full-frame (crop_box_size <= 0) inspects the entire cabinet camera view
        # so off-center threads and Holset rim micro-holes are never cropped out.
        use_crop = bool(crop_center and crop_box_size > 0)
        tensor_main = self._preprocess_bgr(
            frame,
            crop_center=use_crop,
            crop_box_size=crop_box_size,
            apply_enhance=True,
        )
        probs = self._run_probs(tensor_main)

        predicted_idx = int(np.argmax(probs))
        predicted_class = self.class_names[predicted_idx]
        confidence = float(probs[predicted_idx])
        all_probs = {name: float(probs[i]) for i, name in enumerate(self.class_names)}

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
        verified = sim >= self.part_similarity_threshold
        return PartVerificationResult(
            enabled=True,
            is_verified=verified,
            similarity=round(sim, 4),
            threshold=self.part_similarity_threshold,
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
            "encrypted_vault": self.is_encrypted_vault,
            "device": str(self.device),
            "onnx_available": os.path.exists(self.onnx_path) or os.path.exists(self.onnx_path + ".enc"),
        }
