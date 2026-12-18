"""
PPC / AQS Optical Vision & AI Training Engine (Stateless Microservice)
====================================================================
Pure camera acquisition, real-time AI inference, dataset capture, and GPU training API.
All business persistence (NFC workers, shift logs, inspection records, NC interlocks,
higher-authority clearances, and repeat-scan audit history) lives exclusively in the
Dockerized Java Spring Boot + PostgreSQL MES backend.

Runs in two modes automatically:
  1. Shop-Floor Camera Station (Windows/Linux with mvBlueFOX-MLC205C, USB, or 4-Cam IP):
     python vision_engine.py --port 8050 --camera bluefox:0
  2. Remote GPU Training Server (TARS RTX 5060 Ti, Ubuntu 24.04):
     python vision_engine.py --port 8050 --camera none
"""
from __future__ import annotations

import argparse
import base64
import io
import json
import os
import shutil
import threading
import time
import zipfile
from datetime import datetime
from typing import Any, Dict, List, Optional

import cv2
import numpy as np
import torch
from fastapi import FastAPI, File, HTTPException, Query, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, StreamingResponse
from pydantic import BaseModel

from ai_classifier import HoleClassifier, compute_focus_sharpness
from bluefox_camera import list_bluefox_devices, list_usb_cameras, open_camera_auto
from train_model import (
    DATASET_DIR,
    MODEL_DIR,
    MODEL_PATH,
    ONNX_PATH,
    PART_REFERENCE_DIR,
    TRAINABLE_CLASSES,
    run_training,
    scan_dataset,
)

try:
    import serial as pyserial
except Exception:
    pyserial = None

# Optional Data Matrix decoder (pylibdmtx)
try:
    from pylibdmtx.pylibdmtx import decode as dm_decode
    HAS_DMTX = True
except Exception:
    dm_decode = None
    HAS_DMTX = False

VALID_DATASET_CLASSES = set(TRAINABLE_CLASSES) | {PART_REFERENCE_DIR}


# ---------------------------------------------------------------------------
# Camera & Live Inference Worker
# ---------------------------------------------------------------------------
# Global active MJPEG viewer tracker so a single focused camera gets ~100% of USB hub bandwidth (~12+ FPS),
# while quad view gives all 4 cameras equal high-speed parallel priority (~6+ FPS each).
_viewer_lock = threading.Lock()
_total_stream_viewers: int = 0


class OpticalPipeline:
    """Thread-safe camera grabber + live AI classifier + Motion/Focus/Part-Presence + 2D Scanner."""

    def __init__(
        self,
        initial_source: str = "bluefox:0",
        crop_box_size: int = 0,
        barcode_mode: str = "both",
        scanner_port: Optional[str] = None,
        shared_classifier: Optional[HoleClassifier] = None,
    ):
        self.source: str = initial_source
        self._auto_fallback_bluefox: bool = (initial_source or "").strip().lower() in ("bluefox", "bluefox:0", "bluefox:auto")
        self.crop_box_size: int = crop_box_size  # 0 = Full Frame 100% (recommended for fixed cabinet cameras)
        self.roi_rect: Optional[List[float]] = None  # Optional normalized [x, y, w, h] focus box (0..1)
        self.barcode_mode: str = barcode_mode  # "both" (camera + hardware scanner), "scanner", or "camera"
        self.scanner_port: Optional[str] = scanner_port
        self.auto_exposure: bool = True
        self.exposure_us: int = 95000
        self.auto_wb: bool = True

        self.cap: Any = None
        self.connected: bool = False
        self.camera_label: str = "Disconnected"
        self.camera_serial: Optional[str] = None
        self.camera_product: Optional[str] = None
        self.resolution: List[int] = [0, 0]
        self.fps: float = 0.0
        self.last_error: Optional[str] = None

        self._lock = threading.Lock()
        self._frame: Optional[np.ndarray] = None
        self._frame_seq: int = 0
        self._frame_cond = threading.Condition()
        self._jpeg_cache_key: tuple = (-1, 0, 0)
        self._jpeg_cache_bytes: Optional[bytes] = None
        self._stream_viewers: int = 0
        self._prev_gray_small: Optional[np.ndarray] = None
        self._running = True
        self._reconnect_flag = threading.Event()

        self.classifier = shared_classifier if shared_classifier is not None else HoleClassifier(
            model_path=MODEL_PATH,
            onnx_path=ONNX_PATH,
            prefer_onnx_on_cpu=True,
        )

        self._live_state: Dict[str, Any] = {
            "class_name": "background",
            "confidence": 0.0,
            "all_probs": {},
            "is_hole": False,
            "is_threaded": False,
            "is_wrong_part": False,
            "part_present": False,
            "motion_score": 0.0,
            "is_stable": True,
            "focus_score": 0.0,
            "part_identity": {
                "enabled": False,
                "is_verified": True,
                "similarity": 1.0,
                "threshold": 0.78,
                "status_label": "REFERENCE_NOT_CONFIGURED",
            },
            "data_matrix": None,
            "data_matrix_ts": 0.0,
            "barcode_mode": self.barcode_mode,
            "inference_ms": 0.0,
            "timestamp": time.time(),
        }

        self._qr_detector = cv2.QRCodeDetector()
        self._last_dm_value: Optional[str] = None
        self._last_dm_ts: float = 0.0
        self.standby: bool = False

        self._grab_thread = threading.Thread(target=self._capture_loop, daemon=True)
        self._ai_thread = threading.Thread(target=self._inference_loop, daemon=True)
        self._dm_thread = threading.Thread(target=self._barcode_loop, daemon=True)
        self._grab_thread.start()
        self._ai_thread.start()
        self._dm_thread.start()
        if self.scanner_port:
            threading.Thread(target=self._serial_scanner_loop, daemon=True).start()

    def _release_cap(self):
        if self.cap is not None:
            try:
                self.cap.release()
            except Exception:
                pass
            self.cap = None
        self.connected = False

    def _open_source(self):
        self._release_cap()
        src = (self.source or "none").strip()
        if src.lower() in ("none", "off", ""):
            self.camera_label = "Training Server Mode (No Camera)"
            self.last_error = None
            return

        try:
            cap = open_camera_auto(
                src,
                auto_exposure=self.auto_exposure,
                exposure_us=self.exposure_us,
                auto_wb=self.auto_wb,
            )
            # If a previously auto-bound serial was unplugged and a new mvBlueFOX was plugged in, auto-discover the new unit
            if (cap is None or not cap.isOpened()) and self._auto_fallback_bluefox and src.lower().startswith("bluefox:") and src.lower() != "bluefox:auto":
                cap_err_check = getattr(cap, "last_error", "") or ""
                if "in use" not in cap_err_check.lower():
                    detected_now = list_bluefox_devices(refresh=True)
                    if detected_now:
                        src = detected_now[0]["source"]
                        self.source = src
                        cap = open_camera_auto(
                            src,
                            auto_exposure=self.auto_exposure,
                            exposure_us=self.exposure_us,
                            auto_wb=self.auto_wb,
                        )
            if cap is not None and cap.isOpened():
                self.cap = cap
                self.connected = True
                self.last_error = None
                if hasattr(cap, "display_label"):
                    self.camera_serial = getattr(cap, "serial", None) or None
                    self.camera_product = getattr(cap, "product", None) or None
                    self.camera_label = cap.display_label
                    if self.camera_serial and src.lower() in ("bluefox", "bluefox:0", "bluefox:auto"):
                        self.source = f"bluefox:{self.camera_serial}"
                elif src.lower().startswith("bluefox"):
                    self.camera_label = f"Matrix Vision mvBlueFOX ({src})"
                elif src.isdigit():
                    self.camera_serial = None
                    self.camera_product = f"USB Camera #{src}"
                    self.camera_label = f"USB Camera #{src}"
                else:
                    self.camera_serial = None
                    self.camera_product = "Network Stream"
                    self.camera_label = f"Network Stream ({src})"
            else:
                self.connected = False
                cap_label = getattr(cap, "display_label", None) if cap is not None else None
                cap_serial = getattr(cap, "serial", None) if cap is not None else None
                cap_product = getattr(cap, "product", None) if cap is not None else None
                cap_err = getattr(cap, "last_error", None) if cap is not None else None
                if cap_serial:
                    self.camera_serial = cap_serial
                if cap_product:
                    self.camera_product = cap_product
                self.camera_label = f"Unavailable ({cap_label or src})"
                self.last_error = cap_err or f"Could not open camera source '{src}'. Close wxPropView if using mvBlueFOX."
        except Exception as exc:
            self.connected = False
            self.camera_label = f"Error ({src})"
            self.last_error = str(exc)

    def configure(
        self,
        source: Optional[str] = None,
        auto_exposure: Optional[bool] = None,
        exposure_us: Optional[int] = None,
        auto_wb: Optional[bool] = None,
        crop_box_size: Optional[int] = None,
        roi_rect: Optional[List[float]] = None,
        clear_roi_rect: bool = False,
    ):
        need_reopen = False
        if source is not None and source.strip() != self.source:
            self.source = source.strip()
            need_reopen = True
        if auto_exposure is not None:
            self.auto_exposure = bool(auto_exposure)
        if exposure_us is not None:
            self.exposure_us = max(1000, min(500000, int(exposure_us)))
        if auto_wb is not None:
            self.auto_wb = bool(auto_wb)
        if crop_box_size is not None:
            val = int(crop_box_size)
            self.crop_box_size = 0 if val <= 0 else max(240, min(1800, val))
        if clear_roi_rect:
            self.roi_rect = None
        elif roi_rect is not None:
            if len(roi_rect) == 4:
                rx = max(0.0, min(0.95, float(roi_rect[0])))
                ry = max(0.0, min(0.95, float(roi_rect[1])))
                rw = max(0.05, min(1.0 - rx, float(roi_rect[2])))
                rh = max(0.05, min(1.0 - ry, float(roi_rect[3])))
                if rx <= 0.005 and ry <= 0.005 and rw >= 0.99 and rh >= 0.99:
                    self.roi_rect = None
                else:
                    self.roi_rect = [round(rx, 4), round(ry, 4), round(rw, 4), round(rh, 4)]
                    self.crop_box_size = 0
            else:
                self.roi_rect = None

        # Apply live exposure/WB on BlueFoxCamera if already open
        if not need_reopen and self.cap is not None:
            if hasattr(self.cap, "set_auto_exposure"):
                try:
                    self.cap.set_auto_exposure(self.auto_exposure)
                    if not self.auto_exposure and hasattr(self.cap, "set_exposure"):
                        self.cap.set_exposure(self.exposure_us)
                    if hasattr(self.cap, "software_wb"):
                        self.cap.software_wb = self.auto_wb
                except Exception:
                    need_reopen = True
            else:
                need_reopen = True

        if need_reopen:
            self._reconnect_flag.set()

    def start_camera(self):
        """Activate camera capture (called on operator RFID Tap-In)."""
        self.standby = False
        self._reconnect_flag.set()

    def stop_camera(self):
        """Put camera into safe standby mode (called on operator RFID Tap-Out)."""
        self.standby = True
        self._release_cap()
        with self._lock:
            self._frame = None
            self._last_dm_value = None
            self._prev_gray_small = None
        self.fps = 0.0

    def reset_camera(self):
        """Cleanly reset camera handle and transient inspection buffers without ending shift."""
        self.standby = False
        with self._lock:
            self._frame = None
            self._last_dm_value = None
            self._prev_gray_small = None
        self._reconnect_flag.set()

    def register_viewer(self):
        global _total_stream_viewers
        with _viewer_lock:
            self._stream_viewers += 1
            _total_stream_viewers += 1

    def unregister_viewer(self):
        global _total_stream_viewers
        with _viewer_lock:
            self._stream_viewers = max(0, self._stream_viewers - 1)
            _total_stream_viewers = max(0, _total_stream_viewers - 1)

    def _is_background_throttled(self) -> bool:
        """True when another camera has active browser stream viewer(s) and this slot has none."""
        with _viewer_lock:
            return _total_stream_viewers > 0 and self._stream_viewers == 0

    def get_encoded_jpeg(self, max_w: int = 960, quality: int = 78, last_seq: int = -1, wait_sec: float = 0.25):
        """Wait efficiently for a newer frame and return cached JPEG bytes (zero redundant re-encoding)."""
        with self._frame_cond:
            if self._frame_seq == last_seq and self._frame is not None:
                self._frame_cond.wait(timeout=wait_sec)
        with self._lock:
            seq = self._frame_seq
            frame = self._frame
            if frame is None:
                return None, seq
            cache_key = (seq, max_w, quality)
            if self._jpeg_cache_key == cache_key and self._jpeg_cache_bytes is not None:
                return self._jpeg_cache_bytes, seq
            frame_copy = frame

        h, w = frame_copy.shape[:2]
        if w > max_w:
            scale = float(max_w) / float(w)
            out = cv2.resize(frame_copy, (max_w, int(h * scale)), interpolation=cv2.INTER_LINEAR)
        else:
            out = frame_copy
        ok, buf = cv2.imencode(".jpg", out, [int(cv2.IMWRITE_JPEG_QUALITY), quality])
        if not ok:
            return None, seq
        data = buf.tobytes()
        with self._lock:
            if self._frame_seq == seq:
                self._jpeg_cache_key = cache_key
                self._jpeg_cache_bytes = data
        return data, seq

    def _capture_loop(self):
        self._open_source()
        frame_count = 0
        consecutive_failures = 0
        t0 = time.time()
        last_retry_t = time.time()

        while self._running:
            if self.standby:
                if self.cap is not None or self.connected:
                    self._release_cap()
                time.sleep(0.25)
                continue

            if self._reconnect_flag.is_set():
                self._reconnect_flag.clear()
                self._open_source()
                frame_count = 0
                consecutive_failures = 0
                t0 = time.time()
                last_retry_t = time.time()

            if not self.connected or self.cap is None:
                # Auto hot-plug detection: retry opening the camera every 3s when plugged in later
                src_lower = (self.source or "").strip().lower()
                if src_lower and src_lower not in ("none", "off", "disabled"):
                    now_t = time.time()
                    if now_t - last_retry_t >= 3.0:
                        last_retry_t = now_t
                        self._open_source()
                        frame_count = 0
                        consecutive_failures = 0
                        t0 = time.time()
                        continue
                time.sleep(0.25)
                continue

            throttled = self._is_background_throttled()
            try:
                if hasattr(self.cap, "high_fps_binning"):
                    ok, frame = self.cap.read(pipeline_depth=1 if throttled else 2)
                else:
                    ok, frame = self.cap.read()
                if ok and frame is not None and frame.size > 0:
                    consecutive_failures = 0
                    h, w = frame.shape[:2]
                    with self._lock:
                        self._frame = frame
                        self._frame_seq += 1
                        self.resolution = [w, h]
                    with self._frame_cond:
                        self._frame_cond.notify_all()
                    frame_count += 1
                    dt = time.time() - t0
                    if dt >= 1.0:
                        self.fps = round(frame_count / dt, 1)
                        frame_count = 0
                        t0 = time.time()
                    if throttled:
                        # Yield USB hub bandwidth & CPU completely to the actively watched camera!
                        time.sleep(0.65)
                    elif len(quad_pipelines) >= 3 and _total_stream_viewers != 1:
                        # Fair-share USB 2.0 hub bandwidth across all 4 cameras so CAM-4 is never starved (~7-8 FPS EACH!)
                        time.sleep(0.055)
                else:
                    consecutive_failures += 1
                    fail_limit = 3 if (self.source or "").lower().startswith("bluefox") else 30
                    if consecutive_failures >= fail_limit:
                        self.last_error = "Camera stream interrupted — waiting for hot-plug reconnect"
                        self._release_cap()
                        self.fps = 0.0
                        with self._lock:
                            self._frame = None
                        last_retry_t = time.time()
                    time.sleep(0.05)
            except Exception as exc:
                self.last_error = str(exc)
                self.connected = False
                self.fps = 0.0
                with self._lock:
                    self._frame = None
                last_retry_t = time.time()
                time.sleep(0.5)

    def _serial_scanner_loop(self):
        """Optional USB Virtual COM / Serial 2D barcode scanner listener (e.g. COM4 or /dev/ttyACM0)."""
        if pyserial is None or not self.scanner_port:
            return
        while self._running:
            try:
                with pyserial.Serial(self.scanner_port, baudrate=9600, timeout=0.5) as ser:
                    print(f"  [2D-SCANNER] Listening on serial port {self.scanner_port}")
                    while self._running:
                        raw = ser.readline().decode("utf-8", errors="ignore").strip()
                        if raw:
                            with self._lock:
                                self._last_dm_value = raw
                                self._last_dm_ts = time.time()
            except Exception:
                time.sleep(2.0)

    def _barcode_loop(self):
        """
        Multi-pass 2D Data Matrix + QR decoder matching the proven local_scanner.py pipeline:
          Pass 1: Center ROI linear contrast (alpha=1.5) — clean finder edges (no CLAHE noise)
          Pass 2: Center ROI raw grayscale — best for bright/printed labels
          Pass 3: Center ROI morphological close + Otsu — connects dot-peen DPM dots on cast metal
          Pass 4: Full-frame shrink=2 linear contrast — catches off-center codes fast
        """
        morph_kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (3, 3))
        last_dm_seq = -1
        while self._running:
            if self.barcode_mode == "scanner" or self._is_background_throttled():
                now = time.time()
                with self._lock:
                    if self._last_dm_value and now - self._last_dm_ts > 4.0:
                        self._last_dm_value = None
                time.sleep(0.45)
                continue

            with self._lock:
                cur_seq = self._frame_seq
                frame = None if self._frame is None else self._frame.copy()
            if frame is None or cur_seq == last_dm_seq:
                time.sleep(0.25)
                continue
            last_dm_seq = cur_seq

            found_code: Optional[str] = None
            try:
                roi = self.get_roi_crop(frame)
                roi_small = cv2.resize(roi, (480, 480), interpolation=cv2.INTER_AREA) if roi.shape[1] > 480 else roi
                roi_gray = cv2.cvtColor(roi_small, cv2.COLOR_BGR2GRAY)

                if HAS_DMTX and dm_decode is not None:
                    # Pass 1: Proven linear contrast stretch (exact local_scanner.py recipe)
                    roi_contrast = cv2.convertScaleAbs(roi_gray, alpha=1.5, beta=0)
                    decoded = dm_decode(roi_contrast, timeout=110, max_count=1)

                    # Pass 2: Raw grayscale (for high-brightness stickers / screens)
                    if not decoded:
                        decoded = dm_decode(roi_gray, timeout=90, max_count=1)

                    # Pass 3: Dot-peen DPM morphological close + Otsu binary
                    if not decoded:
                        blurred = cv2.GaussianBlur(roi_gray, (3, 3), 0)
                        _, otsu = cv2.threshold(blurred, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
                        closed = cv2.morphologyEx(otsu, cv2.MORPH_CLOSE, morph_kernel)
                        decoded = dm_decode(closed, timeout=90, max_count=1)

                    # Pass 4: Full-frame shrink=2 for codes slightly outside the center reticle
                    if not decoded:
                        h, w = frame.shape[:2]
                        scale = min(1.0, 800.0 / max(w, 1))
                        full_small = cv2.resize(frame, (int(w * scale), int(h * scale)), interpolation=cv2.INTER_AREA)
                        full_gray = cv2.convertScaleAbs(cv2.cvtColor(full_small, cv2.COLOR_BGR2GRAY), alpha=1.5, beta=0)
                        decoded = dm_decode(full_gray, timeout=110, max_count=1, shrink=2)

                    if decoded:
                        val = decoded[0].data.decode("utf-8", errors="ignore").strip()
                        if val:
                            found_code = val

                if not found_code:
                    qr_text, _, _ = self._qr_detector.detectAndDecode(roi_gray)
                    if qr_text and qr_text.strip():
                        found_code = qr_text.strip()
            except Exception:
                pass

            now = time.time()
            with self._lock:
                if found_code:
                    self._last_dm_value = found_code
                    self._last_dm_ts = now
                    print(f"  [2D-DM] Decoded: {found_code}")
                elif now - self._last_dm_ts > 4.0:
                    self._last_dm_value = None

            time.sleep(0.35)

    def _inference_loop(self):
        last_infer_seq = -1
        while self._running:
            try:
                with self._lock:
                    cur_seq = self._frame_seq
                    frame = None if self._frame is None else self._frame.copy()
                if frame is None or cur_seq == last_infer_seq:
                    time.sleep(0.08)
                    continue
                last_infer_seq = cur_seq

                t0 = time.perf_counter()
                roi_tuple = tuple(self.roi_rect) if self.roi_rect else None
                res = self.classifier.classify(
                    frame,
                    crop_center=(self.crop_box_size > 0 and roi_tuple is None),
                    crop_box_size=self.crop_box_size,
                    roi_rect=roi_tuple,
                )
                part_ver = self.classifier.verify_part_identity(frame)
                roi = self.get_roi_crop(frame)
                focus_score = compute_focus_sharpness(roi)

                # Motion Stability Detection (prevents false alerts while operator seats part in fixture)
                gray_small = cv2.cvtColor(cv2.resize(roi, (160, 160)), cv2.COLOR_BGR2GRAY)
                motion_score = 0.0
                if self._prev_gray_small is not None:
                    diff = cv2.absdiff(gray_small, self._prev_gray_small)
                    motion_score = round(float(diff.mean()), 2)
                self._prev_gray_small = gray_small
                is_stable = motion_score < 4.5

                # Part Presence: true when ROI is NOT background/wrong_part and anti-spoof passes
                part_present = (
                    res.class_name != "background"
                    and not res.is_wrong_part
                    and (not part_ver.enabled or part_ver.is_verified)
                )
                inf_ms = round((time.perf_counter() - t0) * 1000.0, 1)

                with self._lock:
                    self._live_state = {
                        "class_name": res.class_name,
                        "confidence": round(res.confidence, 4),
                        "all_probs": {k: round(v, 4) for k, v in res.all_probs.items()},
                        "is_hole": res.is_hole,
                        "is_threaded": res.is_threaded,
                        "is_wrong_part": res.is_wrong_part,
                        "part_present": part_present,
                        "motion_score": motion_score,
                        "is_stable": is_stable,
                        "focus_score": focus_score,
                        "part_identity": {
                            "enabled": part_ver.enabled,
                            "is_verified": part_ver.is_verified,
                            "similarity": part_ver.similarity,
                            "threshold": part_ver.threshold,
                            "status_label": part_ver.status_label,
                        },
                        "data_matrix": self._last_dm_value,
                        "data_matrix_ts": self._last_dm_ts,
                        "barcode_mode": self.barcode_mode,
                        "inference_ms": inf_ms,
                        "timestamp": time.time(),
                    }

                time.sleep(0.9 if self._is_background_throttled() else 0.08)
            except Exception as exc:
                # Never allow a transient exception or model hot-reload to kill the AI inference thread!
                print(f"  [AI-LOOP] Recoverable error on {self.source}: {exc}")
                time.sleep(0.35)

    def get_frame(self) -> Optional[np.ndarray]:
        with self._lock:
            return None if self._frame is None else self._frame.copy()

    def get_roi_crop(self, frame: np.ndarray) -> np.ndarray:
        h, w = frame.shape[:2]
        if self.roi_rect is not None and len(self.roi_rect) == 4:
            rx, ry, rw, rh = [float(v) for v in self.roi_rect]
            if rw > 0.04 and rh > 0.04 and not (rx <= 0.005 and ry <= 0.005 and rw >= 0.99 and rh >= 0.99):
                x1 = max(0, min(w - 16, int(round(rx * w))))
                y1 = max(0, min(h - 16, int(round(ry * h))))
                x2 = max(x1 + 16, min(w, int(round((rx + rw) * w))))
                y2 = max(y1 + 16, min(h, int(round((ry + rh) * h))))
                return frame[y1:y2, x1:x2].copy()
        if self.crop_box_size <= 0:
            return frame.copy()
        cx, cy = w // 2, h // 2
        half = min(self.crop_box_size // 2, h // 2, w // 2)
        return frame[cy - half : cy + half, cx - half : cx + half].copy()

    def get_live_state(self) -> Dict[str, Any]:
        with self._lock:
            state = dict(self._live_state)
        state["camera"] = {
            "connected": self.connected,
            "active": not self.standby,
            "standby": self.standby,
            "source": self.source,
            "label": self.camera_label,
            "serial": self.camera_serial,
            "product": self.camera_product,
            "resolution": self.resolution,
            "fps": self.fps,
            "auto_exposure": self.auto_exposure,
            "exposure_us": self.exposure_us,
            "auto_wb": self.auto_wb,
            "crop_box_size": self.crop_box_size,
            "roi_rect": self.roi_rect,
            "last_error": self.last_error,
        }
        state["model"] = self.classifier.get_metadata()
        return state

    def shutdown(self):
        self._running = False
        self._release_cap()


# ---------------------------------------------------------------------------
# Background GPU Training Controller
# ---------------------------------------------------------------------------
class TrainingController:
    def __init__(self, pipeline: OpticalPipeline):
        self.pipeline = pipeline
        self._lock = threading.Lock()
        self._stop_event = threading.Event()
        self._thread: Optional[threading.Thread] = None
        self._state: Dict[str, Any] = {
            "status": "IDLE",
            "error": None,
            "current_epoch": 0,
            "total_epochs": 0,
            "batch_progress": 0.0,
            "best_val_acc": 0.0,
            "best_epoch": 0,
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

    def is_running(self) -> bool:
        return self._thread is not None and self._thread.is_alive()

    def get_status(self) -> Dict[str, Any]:
        with self._lock:
            data = dict(self._state)
        data["gpu"] = self.get_gpu_info()
        data["dataset"] = scan_dataset(DATASET_DIR)
        data["model"] = self.pipeline.classifier.get_metadata()
        return data

    @staticmethod
    def get_gpu_info() -> Dict[str, Any]:
        cuda_ok = torch.cuda.is_available()
        if cuda_ok:
            props = torch.cuda.get_device_properties(0)
            return {
                "cuda_available": True,
                "device_name": torch.cuda.get_device_name(0),
                "vram_total_gb": round(props.total_memory / (1024 ** 3), 2),
                "vram_used_gb": round(torch.cuda.memory_allocated(0) / (1024 ** 3), 2),
                "cuda_version": torch.version.cuda or "unknown",
                "pytorch_version": torch.__version__,
            }
        return {
            "cuda_available": False,
            "device_name": "CPU",
            "vram_total_gb": 0.0,
            "vram_used_gb": 0.0,
            "cuda_version": None,
            "pytorch_version": torch.__version__,
        }

    def start(
        self,
        arch: str = "convnext_tiny",
        image_size: int = 512,
        epochs: int = 25,
        batch_size: int = 24,
        learning_rate: float = 0.0004,
    ) -> Dict[str, Any]:
        if self.is_running():
            raise HTTPException(status_code=409, detail="Training job is already running.")

        self._stop_event.clear()

        def on_update(new_state: Dict[str, Any]):
            with self._lock:
                self._state = new_state

        def worker():
            try:
                final_state = run_training(
                    arch=arch,
                    image_size=image_size,
                    epochs=epochs,
                    batch_size=batch_size,
                    learning_rate=learning_rate,
                    dataset_dir=DATASET_DIR,
                    state_callback=on_update,
                    stop_event=self._stop_event,
                )
                with self._lock:
                    self._state = final_state
                if final_state.get("status") in ("COMPLETED", "STOPPED"):
                    self.pipeline.classifier.reload()
            except Exception as exc:
                with self._lock:
                    self._state["status"] = "ERROR"
                    self._state["error"] = str(exc)

        self._thread = threading.Thread(target=worker, daemon=True)
        self._thread.start()
        return {"started": True, "arch": arch, "image_size": image_size, "epochs": epochs}

    def stop(self) -> Dict[str, Any]:
        if not self.is_running():
            return {"stopped": False, "message": "No training job is currently running."}
        self._stop_event.set()
        return {"stopped": True, "message": "Stop signal sent; finishing current epoch safely."}


# ---------------------------------------------------------------------------
# FastAPI App & Routes (100% Stateless JSON/MJPEG — Zero SQLite, Zero HTML)
# ---------------------------------------------------------------------------
PROD_MODE = os.environ.get("VISION_PROD_MODE", "0") == "1"
app = FastAPI(
    title="AQS-Vision System — Optical & AI Training Engine",
    version="2.1.0",
    docs_url=None if PROD_MODE else "/docs",
    redoc_url=None if PROD_MODE else "/redoc",
    openapi_url=None if PROD_MODE else "/openapi.json",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

QUAD_SLOTS = ("CAM-1", "CAM-2", "CAM-3", "CAM-4")
CAMERA_SLOTS_FILE = os.environ.get(
    "VISION_CAMERA_SLOTS_FILE",
    os.path.join(os.path.dirname(os.path.abspath(__file__)), "camera_slots.json"),
)
CAMERA_ROI_FILE = os.environ.get(
    "VISION_CAMERA_ROI_FILE",
    os.path.join(os.path.dirname(os.path.abspath(__file__)), "camera_roi.json"),
)


def _load_saved_roi_map() -> Dict[str, List[float]]:
    try:
        if os.path.isfile(CAMERA_ROI_FILE):
            with open(CAMERA_ROI_FILE, "r", encoding="utf-8") as f:
                data = json.load(f)
            if isinstance(data, dict):
                out: Dict[str, List[float]] = {}
                for k, v in data.items():
                    if isinstance(v, list) and len(v) == 4:
                        out[str(k).upper()] = [float(x) for x in v]
                return out
    except Exception:
        pass
    return {}


def _save_slot_roi(slot_key: str, roi_rect: Optional[List[float]]) -> None:
    try:
        cur = _load_saved_roi_map()
        key = slot_key.upper()
        if roi_rect is None:
            cur.pop(key, None)
        else:
            cur[key] = [round(float(x), 4) for x in roi_rect]
        with open(CAMERA_ROI_FILE, "w", encoding="utf-8") as f:
            json.dump(cur, f, indent=2)
    except Exception:
        pass


def _load_saved_slot_map() -> Dict[str, str]:
    """Load persisted slot -> serial bindings so swapping USB hub ports preserves CAM-1..CAM-4 identity."""
    try:
        if os.path.isfile(CAMERA_SLOTS_FILE):
            with open(CAMERA_SLOTS_FILE, "r", encoding="utf-8") as f:
                data = json.load(f)
            if isinstance(data, dict):
                return {str(k).upper(): str(v).strip() for k, v in data.items() if str(k).upper() in QUAD_SLOTS and str(v).strip()}
    except Exception:
        pass
    return {}


def _save_slot_map(slot_map: Dict[str, str]) -> None:
    try:
        clean = {slot: ser for slot, ser in slot_map.items() if slot in QUAD_SLOTS and ser}
        if clean:
            with open(CAMERA_SLOTS_FILE, "w", encoding="utf-8") as f:
                json.dump(clean, f, indent=2)
    except Exception:
        pass


def _plan_slot_assignments(detected_bf: List[Dict[str, Any]]) -> Dict[str, str]:
    """
    Port-agnostic camera assignment across ANY USB port or USB hub:
      1. If a detected camera's serial was previously mapped to a slot, keep that exact slot.
      2. Assign any newly seen cameras to the next free slots in order.
      3. Guarantee CAM-1 ALWAYS receives a connected camera if any camera is plugged in anywhere!
    """
    if not detected_bf:
        return {}
    saved = _load_saved_slot_map()
    by_serial = {d["serial"]: d for d in detected_bf if d.get("serial")}
    assigned: Dict[str, str] = {}
    used_serials = set()

    # Step 1: Honor saved slot -> serial bindings for cameras currently connected anywhere on PC/hub
    for slot in QUAD_SLOTS:
        ser = saved.get(slot)
        if ser and ser in by_serial and ser not in used_serials:
            assigned[slot] = by_serial[ser]["source"]
            used_serials.add(ser)

    # Step 2: Assign remaining connected cameras to empty slots
    remaining = [d for d in detected_bf if d.get("serial") not in used_serials]
    for d in remaining:
        free_slot = next((s for s in QUAD_SLOTS if s not in assigned), None)
        if not free_slot:
            break
        assigned[free_slot] = d["source"]
        if d.get("serial"):
            used_serials.add(d["serial"])

    # Step 3: If CAM-1 is still empty (e.g. only 1 camera plugged into hub that used to be CAM-3), promote it to CAM-1
    if "CAM-1" not in assigned and assigned:
        first_slot = next(iter(assigned.keys()))
        assigned["CAM-1"] = assigned.pop(first_slot)

    # Persist updated slot -> serial mapping when multiple cameras are bound
    persisted = dict(saved)
    for slot, src in assigned.items():
        if src.lower().startswith("bluefox:"):
            tok = src.split(":", 1)[1].strip()
            if len(tok) >= 4:
                persisted[slot] = tok
    _save_slot_map(persisted)
    return assigned


INITIAL_CAM = os.environ.get("VISION_CAMERA_SOURCE", "bluefox:auto")
_extra_cams_env = os.environ.get("VISION_QUAD_CAMERAS", "").strip()

# Scan ALL connected mvBlueFOX cameras cleanly BEFORE opening any driver handles (eliminates hub startup races!)
_boot_slot_plan: Dict[str, str] = {}
if not _extra_cams_env and INITIAL_CAM.lower().startswith("bluefox"):
    _boot_bf = list_bluefox_devices(refresh=True)
    _boot_slot_plan = _plan_slot_assignments(_boot_bf)
    if _boot_slot_plan:
        print(f"  [HUB-AUTO] Discovered {len(_boot_bf)} mvBlueFOX camera(s) across USB/Hub: {_boot_slot_plan}")

_cam1_source = _boot_slot_plan.get("CAM-1", INITIAL_CAM)
_saved_rois = _load_saved_roi_map()
pipeline = OpticalPipeline(initial_source=_cam1_source)
if "CAM-1" in _saved_rois:
    pipeline.configure(roi_rect=_saved_rois["CAM-1"])
trainer = TrainingController(pipeline)

# 4-Camera Quad Station Registry (CAM-1..CAM-4 share one AI classifier instance -> 4x faster & saves ~1.2GB RAM!)
quad_pipelines: Dict[str, OpticalPipeline] = {"CAM-1": pipeline}

if _extra_cams_env:
    parts = [p.strip() for p in _extra_cams_env.split(",")]
    for idx, slot in enumerate(QUAD_SLOTS):
        if idx < len(parts) and parts[idx]:
            if slot == "CAM-1":
                pipeline.configure(source=parts[idx])
            elif parts[idx].lower() not in ("none", "off", ""):
                qp = OpticalPipeline(
                    initial_source=parts[idx],
                    crop_box_size=pipeline.crop_box_size,
                    barcode_mode="scanner",
                    shared_classifier=pipeline.classifier,
                )
                if slot in _saved_rois:
                    qp.configure(roi_rect=_saved_rois[slot])
                quad_pipelines[slot] = qp
else:
    for _slot in QUAD_SLOTS[1:]:
        _src = _boot_slot_plan.get(_slot)
        if _src:
            qp = OpticalPipeline(
                initial_source=_src,
                crop_box_size=pipeline.crop_box_size,
                barcode_mode="scanner",
                shared_classifier=pipeline.classifier,
            )
            if _slot in _saved_rois:
                qp.configure(roi_rect=_saved_rois[_slot])
            quad_pipelines[_slot] = qp


def _build_camera_inventory(include_usb: bool = False, force_refresh: bool = False) -> Dict[str, Any]:
    """Scan physically connected mvBlueFOX (+ optional USB/UVC) cameras and map active slot bindings."""
    detected_bf = list_bluefox_devices(refresh=True, force_refresh=force_refresh)
    slot_by_serial: Dict[str, str] = {}
    slot_by_source: Dict[str, str] = {}
    for slot, p in quad_pipelines.items():
        if p.camera_serial:
            slot_by_serial[p.camera_serial] = slot
        if p.source:
            slot_by_source[p.source.lower()] = slot

    cameras: List[Dict[str, Any]] = []
    for dev in detected_bf:
        serial = dev.get("serial") or ""
        src = dev.get("source") or f"bluefox:{dev['index']}"
        assigned_slot = slot_by_serial.get(serial) or slot_by_source.get(src.lower()) or slot_by_source.get(dev.get("index_source", "").lower())
        p_slot = quad_pipelines.get(assigned_slot) if assigned_slot else None
        is_attached = bool(p_slot is not None and p_slot.connected)
        cameras.append(
            {
                **dev,
                "assigned_slot": assigned_slot,
                "attached": is_attached,
                "locked_by_other_app": bool(dev.get("in_use")) and not is_attached,
            }
        )

    if include_usb:
        for usb in list_usb_cameras(max_index=3):
            assigned_slot = slot_by_source.get(usb["source"].lower())
            p_slot = quad_pipelines.get(assigned_slot) if assigned_slot else None
            cameras.append(
                {
                    **usb,
                    "assigned_slot": assigned_slot,
                    "attached": bool(p_slot is not None and p_slot.connected),
                    "locked_by_other_app": False,
                }
            )

    return {
        "bluefox_count": len(detected_bf),
        "cameras": cameras,
        "slots": {
            slot: (quad_pipelines[slot].get_live_state()["camera"] if slot in quad_pipelines else None)
            for slot in QUAD_SLOTS
        },
    }


def auto_attach_connected_cameras() -> Dict[str, Any]:
    """Auto-detect ALL physically plugged-in mvBlueFOX cameras across any USB port/hub and bind to CAM-1..CAM-4."""
    detected_bf = list_bluefox_devices(refresh=True, force_refresh=True)
    if not detected_bf:
        return {"attached_count": 0, "message": "No Matrix Vision mvBlueFOX cameras detected on USB/Hub.", **_build_camera_inventory(include_usb=False)}

    plan = _plan_slot_assignments(detected_bf)
    for slot, target_src in plan.items():
        target_ser = target_src.split(":", 1)[1].strip() if ":" in target_src else ""
        existing = quad_pipelines.get(slot)
        if existing is None:
            new_p = OpticalPipeline(
                initial_source=target_src,
                crop_box_size=pipeline.crop_box_size,
                barcode_mode="scanner" if slot != "CAM-1" else pipeline.barcode_mode,
                shared_classifier=pipeline.classifier,
            )
            quad_pipelines[slot] = new_p
        else:
            existing.standby = False
            already_bound = (
                existing.connected
                and existing.camera_serial
                and existing.camera_serial == target_ser
            )
            if not already_bound:
                existing.source = target_src
                existing._reconnect_flag.set()

    # Wait briefly for newly added hub cameras to finish opening cleanly
    deadline = time.time() + 4.5
    while time.time() < deadline:
        if all((quad_pipelines.get(s) is not None and quad_pipelines[s].connected) for s in plan.keys()):
            break
        time.sleep(0.25)

    inv = _build_camera_inventory(include_usb=False)
    attached_count = sum(1 for c in inv["cameras"] if c.get("attached"))
    locked = [c["label"] for c in inv["cameras"] if c.get("locked_by_other_app")]
    if locked:
        msg = f"Detected {len(detected_bf)} mvBlueFOX camera(s), but {', '.join(locked)} is locked by another app (close wxPropView)."
    elif attached_count > 0:
        names = ", ".join(f"{c['assigned_slot']}={c['serial']}" for c in inv["cameras"] if c.get("attached"))
        msg = f"Attached {attached_count}/{len(detected_bf)} mvBlueFOX camera(s): {names}"
    else:
        msg = f"Detected {len(detected_bf)} mvBlueFOX camera(s); initializing connection..."
    return {"attached_count": attached_count, "message": msg, **inv}


def _make_standby_frame(slot_label: str) -> np.ndarray:
    blank = np.full((540, 960, 3), (18, 17, 15), dtype=np.uint8)
    cv2.putText(blank, f"{slot_label}  STANDBY", (345, 275), cv2.FONT_HERSHEY_SIMPLEX, 0.85, (145, 138, 128), 1, cv2.LINE_AA)
    return blank


class CameraConfigRequest(BaseModel):
    source: Optional[str] = None
    auto_exposure: Optional[bool] = None
    exposure_us: Optional[int] = None
    auto_wb: Optional[bool] = None
    crop_box_size: Optional[int] = None
    roi_rect: Optional[List[float]] = None
    clear_roi_rect: bool = False
    barcode_mode: Optional[str] = None


class CaptureRequest(BaseModel):
    class_name: str
    count: int = 1
    interval_ms: int = 180
    slot: str = "CAM-1"


class ArchiveLegacyRequest(BaseModel):
    date_prefix: Optional[str] = None


class TrainStartRequest(BaseModel):
    arch: str = "convnext_tiny"
    image_size: int = 512
    epochs: int = 25
    batch_size: int = 24
    learning_rate: float = 0.0004


def _encode_jpeg_b64(bgr: np.ndarray, max_dim: int = 960, quality: int = 82) -> str:
    h, w = bgr.shape[:2]
    if max(h, w) > max_dim:
        scale = max_dim / float(max(h, w))
        bgr = cv2.resize(bgr, (int(w * scale), int(h * scale)), interpolation=cv2.INTER_AREA)
    ok, buf = cv2.imencode(".jpg", bgr, [int(cv2.IMWRITE_JPEG_QUALITY), quality])
    if not ok:
        return ""
    return "data:image/jpeg;base64," + base64.b64encode(buf.tobytes()).decode("ascii")


@app.get("/api/health")
def health():
    return {
        "status": "ok",
        "service": "aqs-vision-engine",
        "camera_connected": pipeline.connected,
        "camera_active": not pipeline.standby,
        "standby": pipeline.standby,
        "camera_label": pipeline.camera_label,
        "camera_serial": pipeline.camera_serial,
        "camera_product": pipeline.camera_product,
        "camera_source": pipeline.source,
        "camera_error": pipeline.last_error,
        "active_cameras": sum(1 for p in quad_pipelines.values() if p.connected),
        "model_loaded": pipeline.classifier.is_loaded,
        "dmtx_available": HAS_DMTX,
        "barcode_mode": pipeline.barcode_mode,
        "gpu": trainer.get_gpu_info(),
    }


@app.get("/api/cameras/detect")
def detect_cameras(include_usb: bool = Query(False)):
    """Live scan of connected Matrix Vision mvBlueFOX cameras (+ optional USB/UVC devices)."""
    return _build_camera_inventory(include_usb=include_usb)


@app.post("/api/cameras/auto-attach")
def auto_attach_cameras():
    """Detect all physically connected mvBlueFOX cameras and auto-attach them to CAM-1..CAM-4."""
    return auto_attach_connected_cameras()


@app.post("/api/camera/start")
def camera_start():
    for p in quad_pipelines.values():
        p.start_camera()
    time.sleep(0.2)
    return {"status": "started", "camera_active": True, "camera_connected": pipeline.connected}


@app.post("/api/camera/stop")
def camera_stop():
    for p in quad_pipelines.values():
        p.stop_camera()
    return {"status": "standby", "camera_active": False, "camera_connected": False}


@app.post("/api/camera/reset")
def camera_reset():
    for p in quad_pipelines.values():
        p.reset_camera()
    time.sleep(0.25)
    return {"status": "reset", "camera_active": True, "camera_connected": pipeline.connected}


@app.get("/api/ai/live")
def ai_live(slot: str = Query("CAM-1")):
    slot_key = (slot or "CAM-1").upper()
    p = quad_pipelines.get(slot_key)
    if p is not None:
        return p.get_live_state()
    return quad_cameras_live()["slots"].get(slot_key, pipeline.get_live_state())


@app.post("/api/ai/snapshot")
def ai_snapshot(slot: str = Query("CAM-1")):
    """Capture crisp current full-frame + ROI crop + instant AI evaluation for MES PostgreSQL storage."""
    slot_key = (slot or "CAM-1").upper()
    active_p = quad_pipelines.get(slot_key, pipeline)
    frame = active_p.get_frame()
    if frame is None:
        raise HTTPException(status_code=503, detail=f"Camera {slot_key} is not streaming frames.")

    roi_tuple = tuple(active_p.roi_rect) if active_p.roi_rect else None
    res = active_p.classifier.classify(
        frame,
        crop_center=(active_p.crop_box_size > 0 and roi_tuple is None),
        crop_box_size=active_p.crop_box_size,
        roi_rect=roi_tuple,
    )
    part_ver = active_p.classifier.verify_part_identity(frame)
    roi = active_p.get_roi_crop(frame)

    return {
        "captured_at": datetime.utcnow().isoformat() + "Z",
        "full_image_b64": _encode_jpeg_b64(frame, max_dim=960, quality=80),
        "roi_image_b64": _encode_jpeg_b64(roi, max_dim=360, quality=86),
        "class_name": res.class_name,
        "confidence": round(res.confidence, 4),
        "all_probs": {k: round(v, 4) for k, v in res.all_probs.items()},
        "is_wrong_part": res.is_wrong_part,
        "part_identity": {
            "enabled": part_ver.enabled,
            "is_verified": part_ver.is_verified,
            "similarity": part_ver.similarity,
            "threshold": part_ver.threshold,
            "status_label": part_ver.status_label,
        },
        "data_matrix": pipeline.get_live_state().get("data_matrix"),
    }


@app.post("/api/camera/config")
def update_camera_config(req: CameraConfigRequest):
    if req.barcode_mode in ("both", "scanner", "camera"):
        pipeline.barcode_mode = req.barcode_mode
    pipeline.configure(
        source=req.source,
        auto_exposure=req.auto_exposure,
        exposure_us=req.exposure_us,
        auto_wb=req.auto_wb,
        crop_box_size=req.crop_box_size,
        roi_rect=req.roi_rect,
        clear_roi_rect=req.clear_roi_rect,
    )
    if req.clear_roi_rect or req.roi_rect is not None:
        _save_slot_roi("CAM-1", pipeline.roi_rect)
    time.sleep(0.2)
    return pipeline.get_live_state()["camera"]


@app.get("/api/cameras/live")
def quad_cameras_live():
    """Return live AI telemetry for all 4 shop-floor camera slots (CAM-1..CAM-4)."""
    slots: Dict[str, Any] = {}
    for slot in QUAD_SLOTS:
        p = quad_pipelines.get(slot)
        if p is not None:
            slots[slot] = p.get_live_state()
        else:
            slots[slot] = {
                "class_name": "standby",
                "confidence": 0.0,
                "all_probs": {},
                "is_hole": False,
                "is_threaded": False,
                "is_wrong_part": False,
                "part_present": False,
                "motion_score": 0.0,
                "is_stable": True,
                "focus_score": 0.0,
                "part_identity": {"enabled": False, "is_verified": True, "similarity": 1.0, "threshold": 0.78, "status_label": "STANDBY"},
                "data_matrix": None,
                "inference_ms": 0.0,
                "camera": {
                    "connected": False,
                    "source": "none",
                    "label": f"{slot} Standby",
                    "resolution": [0, 0],
                    "fps": 0.0,
                    "auto_exposure": True,
                    "exposure_us": 95000,
                    "auto_wb": True,
                    "crop_box_size": pipeline.crop_box_size,
                    "last_error": None,
                },
                "model": pipeline.classifier.get_metadata(),
            }
    return {"slots": slots, "active_cameras": sum(1 for s in slots.values() if s["camera"]["connected"])}


@app.post("/api/cameras/{slot}/config")
def configure_quad_slot(slot: str, req: CameraConfigRequest):
    slot_key = slot.upper()
    if slot_key not in QUAD_SLOTS:
        raise HTTPException(status_code=400, detail="Slot must be CAM-1, CAM-2, CAM-3, or CAM-4")
    if slot_key == "CAM-1" and req.barcode_mode in ("both", "scanner", "camera"):
        pipeline.barcode_mode = req.barcode_mode
    p = quad_pipelines.get(slot_key)
    if p is None:
        src = (req.source or "none").strip()
        if src.lower() in ("none", "off", ""):
            return {"slot": slot_key, "connected": False, "source": "none"}
        p = OpticalPipeline(
            initial_source=src,
            crop_box_size=req.crop_box_size if req.crop_box_size is not None else pipeline.crop_box_size,
            barcode_mode="scanner",
            shared_classifier=pipeline.classifier,
        )
        quad_pipelines[slot_key] = p
    else:
        p.configure(
            source=req.source,
            auto_exposure=req.auto_exposure,
            exposure_us=req.exposure_us,
            auto_wb=req.auto_wb,
            crop_box_size=req.crop_box_size,
            roi_rect=req.roi_rect,
            clear_roi_rect=req.clear_roi_rect,
        )
    if req.clear_roi_rect or req.roi_rect is not None:
        _save_slot_roi(slot_key, p.roi_rect)
    if req.source and req.source.lower().startswith("bluefox:"):
        tok = req.source.split(":", 1)[1].strip()
        if len(tok) >= 4:
            saved = _load_saved_slot_map()
            saved[slot_key] = tok
            _save_slot_map(saved)
    time.sleep(0.25)
    return p.get_live_state()["camera"]


@app.get("/api/cameras/{slot}/stream")
def quad_camera_stream(slot: str, quality: int = Query(78, ge=40, le=95)):
    slot_key = slot.upper()
    if slot_key not in QUAD_SLOTS:
        raise HTTPException(status_code=400, detail="Slot must be CAM-1, CAM-2, CAM-3, or CAM-4")

    def generate():
        standby_ok, standby_buf = cv2.imencode(".jpg", _make_standby_frame(slot_key), [int(cv2.IMWRITE_JPEG_QUALITY), 75])
        standby_bytes = standby_buf.tobytes() if standby_ok else b""
        registered_p = quad_pipelines.get(slot_key)
        if registered_p is not None:
            registered_p.register_viewer()
        last_seq = -1
        try:
            while True:
                p = quad_pipelines.get(slot_key)
                if p is not registered_p:
                    if registered_p is not None:
                        registered_p.unregister_viewer()
                    registered_p = p
                    if registered_p is not None:
                        registered_p.register_viewer()
                if p is None:
                    if standby_bytes:
                        yield b"--frame\r\nContent-Type: image/jpeg\r\n\r\n" + standby_bytes + b"\r\n"
                    time.sleep(0.4)
                    continue
                jpg, seq = p.get_encoded_jpeg(max_w=960, quality=quality, last_seq=last_seq, wait_sec=0.35)
                if jpg is None:
                    if standby_bytes:
                        yield b"--frame\r\nContent-Type: image/jpeg\r\n\r\n" + standby_bytes + b"\r\n"
                    time.sleep(0.35)
                else:
                    last_seq = seq
                    yield b"--frame\r\nContent-Type: image/jpeg\r\n\r\n" + jpg + b"\r\n"
        finally:
            if registered_p is not None:
                registered_p.unregister_viewer()

    return StreamingResponse(generate(), media_type="multipart/x-mixed-replace; boundary=frame")


@app.get("/api/stream")
def video_stream(quality: int = Query(80, ge=40, le=95)):
    """Clean, unannotated MJPEG stream with zero-duplicate JPEG caching and active-viewer USB priority."""

    def generate():
        placeholder = np.full((540, 960, 3), (20, 19, 17), dtype=np.uint8)
        cv2.putText(
            placeholder,
            "OPTICAL SENSOR STANDBY",
            (310, 260),
            cv2.FONT_HERSHEY_SIMPLEX,
            0.8,
            (180, 170, 155),
            1,
            cv2.LINE_AA,
        )
        cv2.putText(
            placeholder,
            "Connect mvBlueFOX or configure camera source",
            (270, 295),
            cv2.FONT_HERSHEY_SIMPLEX,
            0.55,
            (120, 114, 106),
            1,
            cv2.LINE_AA,
        )
        ph_ok, ph_buf = cv2.imencode(".jpg", placeholder, [int(cv2.IMWRITE_JPEG_QUALITY), 75])
        ph_bytes = ph_buf.tobytes() if ph_ok else b""

        pipeline.register_viewer()
        last_seq = -1
        try:
            while True:
                jpg, seq = pipeline.get_encoded_jpeg(max_w=1080, quality=quality, last_seq=last_seq, wait_sec=0.3)
                if jpg is None:
                    if ph_bytes:
                        yield b"--frame\r\nContent-Type: image/jpeg\r\n\r\n" + ph_bytes + b"\r\n"
                    time.sleep(0.3)
                else:
                    last_seq = seq
                    yield b"--frame\r\nContent-Type: image/jpeg\r\n\r\n" + jpg + b"\r\n"
        finally:
            pipeline.unregister_viewer()

    return StreamingResponse(generate(), media_type="multipart/x-mixed-replace; boundary=frame")


# ---------------------------------------------------------------------------
# Dataset Capture, Curation & Cross-Machine Sync (Local Camera <-> TARS GPU)
# ---------------------------------------------------------------------------
@app.get("/api/dataset/stats")
def dataset_stats():
    scan = scan_dataset(DATASET_DIR)
    return {
        "counts": scan["counts"],
        "active_classes": scan["active_classes"],
        "total_trainable": sum(scan["counts"].get(c, 0) for c in TRAINABLE_CLASSES),
        "part_reference_count": scan["counts"].get(PART_REFERENCE_DIR, 0),
        "classes": TRAINABLE_CLASSES + [PART_REFERENCE_DIR],
    }


def _extract_date_token(fname: str) -> str:
    for tok in fname.split("_"):
        if len(tok) == 8 and tok.isdigit() and tok.startswith("20"):
            return tok
    return "unknown"


@app.get("/api/dataset/health")
def dataset_health():
    """Analyze dataset dates, class balance, and legacy pre-cabinet macro contamination."""
    scan = scan_dataset(DATASET_DIR)
    all_dates = set()
    by_class_dates: Dict[str, Dict[str, int]] = {}
    for cls in TRAINABLE_CLASSES:
        dcounts: Dict[str, int] = {}
        for fpath in scan["samples_by_class"].get(cls, []):
            dt = _extract_date_token(os.path.basename(fpath))
            dcounts[dt] = dcounts.get(dt, 0) + 1
            if dt != "unknown":
                all_dates.add(dt)
        by_class_dates[cls] = dcounts

    sorted_dates = sorted(all_dates)
    latest_date = sorted_dates[-1] if sorted_dates else None
    legacy_dates = [d for d in sorted_dates if latest_date and d < latest_date]
    legacy_total = sum(
        cnt
        for dmap in by_class_dates.values()
        for dt, cnt in dmap.items()
        if dt in legacy_dates
    )

    warnings: List[str] = []
    if legacy_total > 0 and latest_date:
        warnings.append(
            f"Found {legacy_total} older photos from {', '.join(legacy_dates)} mixed with current {latest_date} cabinet photos. "
            "Mixing handheld macro shots with fixed cabinet views causes scale shortcuts — archive old sessions before retraining."
        )
    active_counts = [scan["counts"][c] for c in scan["active_classes"] if scan["counts"][c] > 0]
    if len(active_counts) >= 2 and max(active_counts) > 3 * min(active_counts):
        warnings.append(
            f"Class imbalance detected ({min(active_counts)} min vs {max(active_counts)} max). "
            "Auto class-balanced sampling is enabled during training, and adding more defect samples will further boost reliability."
        )

    return {
        "latest_date": latest_date,
        "legacy_dates": legacy_dates,
        "legacy_total": legacy_total,
        "by_class_dates": by_class_dates,
        "warnings": warnings,
    }


@app.post("/api/dataset/archive-legacy")
def archive_legacy_dataset(req: ArchiveLegacyRequest):
    """Safely move legacy date-batch images out of dataset/ into dataset_archive/ (never deletes)."""
    health = dataset_health()
    target_dates = [req.date_prefix.strip()] if (req.date_prefix and req.date_prefix.strip()) else health["legacy_dates"]
    if not target_dates:
        return {"moved": 0, "archive_dir": None, "message": "No legacy dates found to archive.", "stats": dataset_stats()}

    archive_root = os.path.join(
        os.path.dirname(os.path.abspath(DATASET_DIR)),
        "dataset_archive",
        f"legacy_{'_'.join(target_dates)}_{datetime.now().strftime('%Y%m%d_%H%M%S')}",
    )
    moved = 0
    moved_by_class: Dict[str, int] = {}
    for cls in TRAINABLE_CLASSES:
        src_dir = os.path.join(DATASET_DIR, cls)
        if not os.path.isdir(src_dir):
            continue
        for fname in list(os.listdir(src_dir)):
            if not fname.lower().endswith((".jpg", ".jpeg", ".png", ".bmp", ".webp")):
                continue
            dt = _extract_date_token(fname)
            if dt in target_dates:
                dst_dir = os.path.join(archive_root, cls)
                os.makedirs(dst_dir, exist_ok=True)
                shutil.move(os.path.join(src_dir, fname), os.path.join(dst_dir, fname))
                moved += 1
                moved_by_class[cls] = moved_by_class.get(cls, 0) + 1

    return {
        "moved": moved,
        "moved_by_class": moved_by_class,
        "archived_dates": target_dates,
        "archive_dir": archive_root,
        "stats": dataset_stats(),
        "health": dataset_health(),
    }


@app.get("/api/dataset/samples/{class_name}")
def dataset_samples(class_name: str, limit: int = Query(48, ge=1, le=200)):
    if class_name not in VALID_DATASET_CLASSES:
        raise HTTPException(status_code=400, detail=f"Invalid class: {class_name}")
    folder = os.path.join(DATASET_DIR, class_name)
    if not os.path.isdir(folder):
        return {"class_name": class_name, "total": 0, "samples": []}

    files = sorted(
        (f for f in os.listdir(folder) if f.lower().endswith((".jpg", ".jpeg", ".png", ".bmp"))),
        reverse=True,
    )
    items = []
    for fname in files[:limit]:
        fpath = os.path.join(folder, fname)
        img = cv2.imread(fpath)
        if img is None:
            continue
        items.append(
            {
                "filename": fname,
                "class_name": class_name,
                "thumbnail": _encode_jpeg_b64(img, max_dim=320, quality=85),
            }
        )
    return {"class_name": class_name, "total": len(files), "samples": items}


@app.post("/api/dataset/capture")
def dataset_capture(req: CaptureRequest):
    if req.class_name not in VALID_DATASET_CLASSES:
        raise HTTPException(status_code=400, detail=f"Invalid class: {req.class_name}")

    folder = os.path.join(DATASET_DIR, req.class_name)
    os.makedirs(folder, exist_ok=True)
    count = max(1, min(30, req.count))
    saved = []

    slot_key = (req.slot or "CAM-1").upper()
    active_p = quad_pipelines.get(slot_key, pipeline)
    for i in range(count):
        frame = active_p.get_frame()
        if frame is None:
            raise HTTPException(status_code=503, detail=f"Camera {slot_key} is not streaming frames.")

        # Full-frame for Part Reference Anti-Spoof; exact camera ROI/Full-Frame for feature classes
        img_to_save = frame if req.class_name == PART_REFERENCE_DIR else active_p.get_roi_crop(frame)
        ts = datetime.now().strftime("%Y%m%d_%H%M%S_%f")[:-3]
        fname = f"{slot_key}_{req.class_name}_{ts}_{i:02d}.jpg"
        fpath = os.path.join(folder, fname)
        cv2.imwrite(fpath, img_to_save, [int(cv2.IMWRITE_JPEG_QUALITY), 95])
        saved.append(fname)

        if i < count - 1:
            time.sleep(max(0.05, req.interval_ms / 1000.0))

    return {"saved": saved, "count": len(saved), "stats": dataset_stats()}


@app.post("/api/dataset/upload/{class_name}")
async def dataset_upload(class_name: str, files: List[UploadFile] = File(...)):
    if class_name not in VALID_DATASET_CLASSES:
        raise HTTPException(status_code=400, detail=f"Invalid class: {class_name}")

    folder = os.path.join(DATASET_DIR, class_name)
    os.makedirs(folder, exist_ok=True)
    saved = []
    for uf in files:
        raw = await uf.read()
        arr = np.frombuffer(raw, np.uint8)
        img = cv2.imdecode(arr, cv2.IMREAD_COLOR)
        if img is None:
            continue
        ts = datetime.now().strftime("%Y%m%d_%H%M%S_%f")[:-3]
        fname = f"upload_{ts}_{os.path.basename(uf.filename or 'img.jpg')}"
        if not fname.lower().endswith((".jpg", ".jpeg", ".png")):
            fname += ".jpg"
        cv2.imwrite(os.path.join(folder, fname), img, [int(cv2.IMWRITE_JPEG_QUALITY), 95])
        saved.append(fname)

    return {"saved": saved, "count": len(saved), "stats": dataset_stats()}


@app.delete("/api/dataset/sample/{class_name}/{filename}")
def dataset_delete_sample(class_name: str, filename: str):
    if class_name not in VALID_DATASET_CLASSES:
        raise HTTPException(status_code=400, detail=f"Invalid class: {class_name}")
    safe_name = os.path.basename(filename)
    fpath = os.path.join(DATASET_DIR, class_name, safe_name)
    if not os.path.isfile(fpath):
        raise HTTPException(status_code=404, detail="Sample not found")
    os.remove(fpath)
    return {"deleted": safe_name, "stats": dataset_stats()}


@app.get("/api/dataset/export-zip")
def export_dataset_zip():
    """Export entire dataset/ as a zip archive for 1-click upload to TARS GPU server."""
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        for cls in VALID_DATASET_CLASSES:
            folder = os.path.join(DATASET_DIR, cls)
            if not os.path.isdir(folder):
                continue
            for fname in os.listdir(folder):
                fpath = os.path.join(folder, fname)
                if os.path.isfile(fpath) and fname.lower().endswith((".jpg", ".jpeg", ".png")):
                    zf.write(fpath, arcname=f"{cls}/{fname}")
    buf.seek(0)
    return StreamingResponse(
        buf,
        media_type="application/zip",
        headers={"Content-Disposition": "attachment; filename=sabre_dataset.zip"},
    )


@app.post("/api/dataset/import-zip")
async def import_dataset_zip(file: UploadFile = File(...)):
    """Import a dataset zip archive onto TARS GPU server before training."""
    raw = await file.read()
    extracted = 0
    with zipfile.ZipFile(io.BytesIO(raw), "r") as zf:
        for member in zf.namelist():
            parts = member.replace("\\", "/").strip("/").split("/")
            if len(parts) != 2:
                continue
            cls, fname = parts
            if cls not in VALID_DATASET_CLASSES or not fname.lower().endswith((".jpg", ".jpeg", ".png")):
                continue
            folder = os.path.join(DATASET_DIR, cls)
            os.makedirs(folder, exist_ok=True)
            with open(os.path.join(folder, os.path.basename(fname)), "wb") as out:
                out.write(zf.read(member))
            extracted += 1
    return {"extracted": extracted, "stats": dataset_stats()}


# ---------------------------------------------------------------------------
# GPU Training & Model Distribution (TARS RTX 5060 Ti -> IdeaPad ONNX)
# ---------------------------------------------------------------------------
@app.get("/api/training/status")
def training_status():
    return trainer.get_status()


@app.post("/api/training/start")
def training_start(req: TrainStartRequest):
    return trainer.start(
        arch=req.arch,
        image_size=req.image_size,
        epochs=req.epochs,
        batch_size=req.batch_size,
        learning_rate=req.learning_rate,
    )


@app.post("/api/training/stop")
def training_stop():
    return trainer.stop()


@app.post("/api/models/reload")
def reload_model():
    ok = pipeline.classifier.reload()
    return {"reloaded": ok, "model": pipeline.classifier.get_metadata()}


@app.get("/api/models/download/{filename}")
def download_model(filename: str):
    allowed = {"best_model.pth", "best_model.onnx", "best_model.pth.enc", "best_model.onnx.enc", "model_meta.json"}
    if filename not in allowed:
        raise HTTPException(status_code=400, detail="Invalid model artifact name.")
    path = os.path.join(MODEL_DIR, filename)
    if not os.path.isfile(path):
        raise HTTPException(status_code=404, detail=f"{filename} not found.")
    return FileResponse(path, filename=filename)


@app.post("/api/models/upload")
async def upload_model(file: UploadFile = File(...)):
    """Upload trained model (.enc encrypted vault or .pth/.onnx) onto local station and hot-reload."""
    allowed = {"best_model.pth", "best_model.onnx", "best_model.pth.enc", "best_model.onnx.enc", "model_meta.json"}
    fname = os.path.basename(file.filename or "")
    if fname not in allowed:
        raise HTTPException(status_code=400, detail="Invalid model artifact filename.")
    os.makedirs(MODEL_DIR, exist_ok=True)
    raw = await file.read()
    with open(os.path.join(MODEL_DIR, fname), "wb") as out:
        out.write(raw)
    reloaded = pipeline.classifier.reload() if fname.endswith((".pth", ".onnx", ".enc")) else False
    return {"uploaded": fname, "size_bytes": len(raw), "reloaded": reloaded, "model": pipeline.classifier.get_metadata()}


if __name__ == "__main__":
    import uvicorn

    parser = argparse.ArgumentParser(description="PPC Optical Vision & AI Training Engine")
    parser.add_argument("--host", default="0.0.0.0")
    parser.add_argument("--port", type=int, default=int(os.environ.get("PORT", "8050")))
    parser.add_argument("--camera", default=os.environ.get("VISION_CAMERA_SOURCE", "bluefox:auto"))
    parser.add_argument("--barcode-mode", choices=["both", "scanner", "camera"], default=os.environ.get("VISION_BARCODE_MODE", "both"))
    parser.add_argument("--scanner-port", default=os.environ.get("VISION_SCANNER_PORT", ""))
    args = parser.parse_args()

    pipeline.barcode_mode = args.barcode_mode
    if args.scanner_port:
        pipeline.scanner_port = args.scanner_port
        threading.Thread(target=pipeline._serial_scanner_loop, daemon=True).start()
    # Keep auto-discovered hub serial bindings when default --camera bluefox:0 / bluefox:auto is passed
    if args.camera and args.camera.lower() not in ("bluefox", "bluefox:0", "bluefox:auto") and args.camera.lower() != INITIAL_CAM.lower():
        pipeline.configure(source=args.camera)

    active_summary = ", ".join(f"{k}={v.source}" for k, v in quad_pipelines.items())
    print(f"\n  AQS-Vision System Engine -> http://{args.host}:{args.port}")
    print(f"  Cameras ({len(quad_pipelines)}): {active_summary} | Barcode: {args.barcode_mode} | GPU: {trainer.get_gpu_info()['device_name']}\n")
    try:
        uvicorn.run(app, host=args.host, port=args.port, log_level="warning")
    finally:
        for p in quad_pipelines.values():
            p.shutdown()
