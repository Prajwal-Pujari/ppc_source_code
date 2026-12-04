"""
Native Matrix Vision / Balluff mvBlueFOX Camera Wrapper for Python & OpenCV.
Talks directly to `mvDeviceManager.dll` (Windows) or `libmvDeviceManager.so` (Linux)
using ctypes — zero extra Python SDK wheels required!

Automatically configures:
  - AutoExposeControl = On (with ExposeUpperLimit_us = 150,000 us so indoor/microscope scenes are bright!)
  - AutoGainControl   = On
  - WhiteBalance      = Fluorescent / DayLight + optional Gray-World True-Color balance

Drop-in replacement for cv2.VideoCapture:
    cap = BlueFoxCamera(device_index=0)
    if cap.isOpened():
        ret, frame = cap.read()   # returns bright, true-color BGR numpy array (H, W, 3)
    cap.release()
"""
import ctypes
import platform
import numpy as np
import cv2


def apply_gray_world_wb(frame: np.ndarray) -> np.ndarray:
    """Fast Gray-World white balance to remove Bayer green tint under shop-floor lighting."""
    f = frame.astype(np.float32)
    b_mean, g_mean, r_mean = f[:, :, 0].mean(), f[:, :, 1].mean(), f[:, :, 2].mean()
    avg = (b_mean + g_mean + r_mean) / 3.0
    if b_mean > 1.0 and g_mean > 1.0 and r_mean > 1.0:
        f[:, :, 0] *= np.clip(avg / b_mean, 0.5, 2.5)
        f[:, :, 1] *= np.clip(avg / g_mean, 0.5, 2.5)
        f[:, :, 2] *= np.clip(avg / r_mean, 0.5, 2.5)
    return np.clip(f, 0, 255).astype(np.uint8)


class BlueFoxCamera:
    """OpenCV-compatible wrapper around Matrix Vision mvDeviceManager C API."""

    _DSM_SERIAL = 1
    _DMR_NO_ERROR = 0
    _DMLT_SETTING = 0

    def __init__(
        self,
        device_index: int = 0,
        timeout_ms: int = 3000,
        auto_exposure: bool = True,
        max_exposure_us: int = 150000,
        software_wb: bool = True,
    ):
        self.device_index = device_index
        self.timeout_ms = timeout_ms
        self.auto_exposure = auto_exposure
        self.max_exposure_us = max_exposure_us
        self.software_wb = software_wb
        self.manual_exposure_us = 80000
        self.manual_gain_db = 8.0

        self._dm = None
        self._h_dmr = ctypes.c_int(0)
        self._h_dev = ctypes.c_int(0)
        self._h_drv = ctypes.c_int(0)
        self._h_setting_list = ctypes.c_int(0)
        self._opened = False

        self._open()

    def _load_library(self):
        if platform.system() == "Windows":
            return ctypes.WinDLL("mvDeviceManager.dll")
        return ctypes.CDLL("libmvDeviceManager.so")

    def _find_prop(self, name: str):
        if not self._h_setting_list.value:
            return None
        h_prop = ctypes.c_int(0)
        err = self._dm.OBJ_GetHandleEx(
            self._h_setting_list, name.encode("ascii"), ctypes.byref(h_prop), 0, -1
        )
        if err == 0 and h_prop.value != 0:
            return h_prop
        return None

    def set_prop_str(self, name: str, value: str) -> bool:
        h = self._find_prop(name)
        if h is None:
            return False
        return self._dm.OBJ_SetS(h, value.encode("ascii"), 0) == 0

    def set_prop_int(self, name: str, value: int) -> bool:
        h = self._find_prop(name)
        if h is None:
            return False
        return self._dm.OBJ_SetI(h, int(value), 0) == 0

    def set_prop_float(self, name: str, value: float) -> bool:
        h = self._find_prop(name)
        if h is None:
            return False
        return self._dm.OBJ_SetF(h, float(value), 0) == 0

    def configure_defaults(self):
        """Apply bright, true-color settings so the camera never starts pitch-black."""
        # First load any saved default setting from wxPropView if available
        try:
            self._dm.DMR_LoadSettingFromDefault(self._h_drv, 0)
        except Exception:
            pass

        # Locate Setting/Base list
        err = self._dm.DMR_FindList(
            self._h_drv, b"Base", self._DMLT_SETTING, 0, ctypes.byref(self._h_setting_list)
        )
        if err != self._DMR_NO_ERROR:
            print(f"  [BlueFox] Warning: could not open Setting/Base list (err={err})")
            return

        # Unlock higher exposure upper limit so indoor/microscope lighting works cleanly
        self.set_prop_int("ExposeUpperLimit_us", self.max_exposure_us)
        self.set_prop_int("ExposeLowerLimit_us", 100)
        self.set_prop_float("GainUpperLimit_dB", 22.0)

        if self.auto_exposure:
            self.set_prop_str("AutoExposeControl", "On")
            self.set_prop_str("AutoGainControl", "On")
        else:
            self.set_prop_str("AutoExposeControl", "Off")
            self.set_prop_str("AutoGainControl", "Off")
            self.set_prop_int("Expose_us", self.manual_exposure_us)
            self.set_prop_float("Gain_dB", self.manual_gain_db)

        # Enable hardware color processing & daylight/fluorescent white balance
        self.set_prop_str("ColorProcessing", "Auto")
        if not self.set_prop_str("WhiteBalance", "Fluorescent"):
            self.set_prop_str("WhiteBalance", "DayLight")

        print(
            f"  [BlueFox] Configured: AutoExposure={'On' if self.auto_exposure else 'Off'} "
            f"(max {self.max_exposure_us} us), AutoGain=On, SoftwareWB={'On' if self.software_wb else 'Off'}"
        )

    def set_auto_exposure(self, enabled: bool):
        self.auto_exposure = enabled
        if enabled:
            self.set_prop_str("AutoExposeControl", "On")
            self.set_prop_str("AutoGainControl", "On")
        else:
            self.set_prop_str("AutoExposeControl", "Off")
            self.set_prop_str("AutoGainControl", "Off")
            self.set_prop_int("Expose_us", self.manual_exposure_us)
            self.set_prop_float("Gain_dB", self.manual_gain_db)

    def adjust_exposure(self, delta_us: int):
        self.auto_exposure = False
        self.manual_exposure_us = max(1000, min(500000, self.manual_exposure_us + delta_us))
        self.set_prop_str("AutoExposeControl", "Off")
        self.set_prop_int("Expose_us", self.manual_exposure_us)

    def set_exposure(self, exposure_us: int):
        self.auto_exposure = False
        self.manual_exposure_us = max(1000, min(500000, int(exposure_us)))
        self.set_prop_str("AutoExposeControl", "Off")
        self.set_prop_int("Expose_us", self.manual_exposure_us)

    def _open(self):
        try:
            self._dm = self._load_library()
        except OSError as e:
            print(f"  [BlueFox] Could not load mvDeviceManager library: {e}")
            return

        dm = self._dm
        dm.DMR_Init.argtypes = [ctypes.POINTER(ctypes.c_int)]
        dm.DMR_Init.restype = ctypes.c_int
        dm.DMR_GetDeviceCount.argtypes = [ctypes.POINTER(ctypes.c_uint)]
        dm.DMR_GetDeviceCount.restype = ctypes.c_int
        dm.DMR_GetDevice.argtypes = [
            ctypes.POINTER(ctypes.c_int), ctypes.c_int, ctypes.c_char_p, ctypes.c_uint, ctypes.c_char
        ]
        dm.DMR_GetDevice.restype = ctypes.c_int
        dm.DMR_OpenDevice.argtypes = [ctypes.c_int, ctypes.POINTER(ctypes.c_int)]
        dm.DMR_OpenDevice.restype = ctypes.c_int
        dm.DMR_CloseDevice.argtypes = [ctypes.c_int, ctypes.c_int]
        dm.DMR_CloseDevice.restype = ctypes.c_int
        dm.DMR_Close.argtypes = []
        dm.DMR_Close.restype = ctypes.c_int
        dm.DMR_FindList.argtypes = [
            ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_uint, ctypes.POINTER(ctypes.c_int)
        ]
        dm.DMR_FindList.restype = ctypes.c_int
        dm.DMR_LoadSettingFromDefault.argtypes = [ctypes.c_int, ctypes.c_int]
        dm.DMR_LoadSettingFromDefault.restype = ctypes.c_int
        dm.OBJ_GetHandleEx.argtypes = [
            ctypes.c_int, ctypes.c_char_p, ctypes.POINTER(ctypes.c_int), ctypes.c_uint, ctypes.c_int
        ]
        dm.OBJ_GetHandleEx.restype = ctypes.c_int
        dm.OBJ_SetS.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int]
        dm.OBJ_SetS.restype = ctypes.c_int
        dm.OBJ_SetI.argtypes = [ctypes.c_int, ctypes.c_int, ctypes.c_int]
        dm.OBJ_SetI.restype = ctypes.c_int
        dm.OBJ_SetF.argtypes = [ctypes.c_int, ctypes.c_double, ctypes.c_int]
        dm.OBJ_SetF.restype = ctypes.c_int
        dm.DMR_ImageRequestSingle.argtypes = [ctypes.c_int, ctypes.c_int, ctypes.POINTER(ctypes.c_int)]
        dm.DMR_ImageRequestSingle.restype = ctypes.c_int
        dm.DMR_ImageRequestWaitFor.argtypes = [
            ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.POINTER(ctypes.c_int)
        ]
        dm.DMR_ImageRequestWaitFor.restype = ctypes.c_int
        dm.DMR_ImageRequestUnlock.argtypes = [ctypes.c_int, ctypes.c_int]
        dm.DMR_ImageRequestUnlock.restype = ctypes.c_int
        dm.DMR_GetImageRequestBufferData.argtypes = [
            ctypes.c_int, ctypes.c_int,
            ctypes.POINTER(ctypes.c_int), ctypes.POINTER(ctypes.c_int),
            ctypes.POINTER(ctypes.c_int), ctypes.POINTER(ctypes.c_int),
            ctypes.POINTER(ctypes.c_int), ctypes.POINTER(ctypes.c_int),
            ctypes.POINTER(ctypes.c_void_p),
        ]
        dm.DMR_GetImageRequestBufferData.restype = ctypes.c_int

        err = dm.DMR_Init(ctypes.byref(self._h_dmr))
        if err != self._DMR_NO_ERROR:
            print(f"  [BlueFox] DMR_Init failed (err={err})")
            return

        dev_count = ctypes.c_uint(0)
        dm.DMR_GetDeviceCount(ctypes.byref(dev_count))
        if dev_count.value == 0 or self.device_index >= dev_count.value:
            print(f"  [BlueFox] No camera at index {self.device_index} (found {dev_count.value})")
            dm.DMR_Close()
            return

        err = dm.DMR_GetDevice(
            ctypes.byref(self._h_dev), self._DSM_SERIAL, b"*", ctypes.c_uint(self.device_index), b"*"
        )
        if err != self._DMR_NO_ERROR:
            print(f"  [BlueFox] DMR_GetDevice failed (err={err})")
            dm.DMR_Close()
            return

        err = dm.DMR_OpenDevice(self._h_dev, ctypes.byref(self._h_drv))
        if err != self._DMR_NO_ERROR:
            print(f"  [BlueFox] DMR_OpenDevice failed (err={err}) — close wxPropView first!")
            dm.DMR_Close()
            return

        self._opened = True
        self.configure_defaults()

        # Warm up 3 frames so Auto Exposure & Auto Gain settle before first read()
        for _ in range(3):
            self._grab_raw()

    def isOpened(self) -> bool:
        return self._opened

    def _grab_raw(self):
        if not self._opened:
            return False, None

        dm = self._dm
        err = dm.DMR_ImageRequestSingle(self._h_drv, 0, None)
        if err != self._DMR_NO_ERROR:
            return False, None

        req_nr = ctypes.c_int(-1)
        err = dm.DMR_ImageRequestWaitFor(self._h_drv, self.timeout_ms, 0, ctypes.byref(req_nr))
        if err != self._DMR_NO_ERROR or req_nr.value < 0:
            return False, None

        try:
            bpp = ctypes.c_int(0)
            channels = ctypes.c_int(0)
            height = ctypes.c_int(0)
            width = ctypes.c_int(0)
            size = ctypes.c_int(0)
            pixfmt = ctypes.c_int(0)
            data_ptr = ctypes.c_void_p(0)

            err = dm.DMR_GetImageRequestBufferData(
                self._h_drv, req_nr.value,
                ctypes.byref(bpp), ctypes.byref(channels),
                ctypes.byref(height), ctypes.byref(width),
                ctypes.byref(size), ctypes.byref(pixfmt), ctypes.byref(data_ptr),
            )
            if err != self._DMR_NO_ERROR or not data_ptr.value or size.value <= 0:
                return False, None

            raw_bytes = ctypes.string_at(data_ptr.value, size.value)
            h, w, b = height.value, width.value, bpp.value

            if b == 4:
                arr = np.frombuffer(raw_bytes, dtype=np.uint8).reshape((h, w, 4))
                frame = arr[:, :, :3].copy()
            elif b == 3:
                arr = np.frombuffer(raw_bytes, dtype=np.uint8).reshape((h, w, 3))
                frame = arr.copy()
            elif b == 1:
                arr = np.frombuffer(raw_bytes, dtype=np.uint8).reshape((h, w))
                frame = cv2.cvtColor(arr, cv2.COLOR_GRAY2BGR)
            else:
                return False, None

            return True, frame
        finally:
            dm.DMR_ImageRequestUnlock(self._h_drv, req_nr.value)

    def read(self):
        ret, frame = self._grab_raw()
        if not ret:
            return False, None
        if self.software_wb:
            frame = apply_gray_world_wb(frame)
        return True, frame

    def release(self):
        if self._opened and self._dm is not None:
            try:
                self._dm.DMR_CloseDevice(self._h_drv, self._h_dev)
                self._dm.DMR_Close()
            except Exception:
                pass
            self._opened = False


def open_camera_auto(
    source: str = "bluefox:0",
    auto_exposure: bool = True,
    exposure_us: int = 80000,
    auto_wb: bool = True,
):
    """Unified camera opener supporting Matrix Vision mvBlueFOX, USB indices, and RTSP/HTTP URLs."""
    src = str(source or "bluefox:0").strip()
    low = src.lower()

    if low.startswith("bluefox"):
        idx = 0
        if ":" in low:
            try:
                idx = int(low.split(":", 1)[1])
            except ValueError:
                idx = 0
        cam = BlueFoxCamera(
            device_index=idx,
            auto_exposure=auto_exposure,
            max_exposure_us=max(150000, exposure_us),
            software_wb=auto_wb,
        )
        if cam.isOpened() and not auto_exposure:
            cam.set_exposure(exposure_us)
        return cam

    if src.isdigit():
        cam_idx = int(src)
        cap = cv2.VideoCapture(cam_idx, cv2.CAP_DSHOW) if platform.system() == "Windows" else cv2.VideoCapture(cam_idx)
        cap.set(cv2.CAP_PROP_FRAME_WIDTH, 1280)
        cap.set(cv2.CAP_PROP_FRAME_HEIGHT, 720)
        return cap

    return cv2.VideoCapture(src)


if __name__ == "__main__":
    """Live preview + existing AI model test with real-time brightness/WB controls."""
    from ai_classifier import HoleClassifier

    print("=" * 60)
    print("  mvBlueFOX Live Camera + AI Model Test")
    print("  Controls: [A] Auto/Manual Exp | [+/-] Exposure | [W] True-Color WB | [Q] Quit")
    print("=" * 60)

    cap = BlueFoxCamera(device_index=0, auto_exposure=True, max_exposure_us=150000, software_wb=True)
    if not cap.isOpened():
        print("  ERROR: Could not open mvBlueFOX camera. Close wxPropView first!")
        raise SystemExit(1)

    classifier = HoleClassifier("models/best_model.pth")

    while True:
        ret, frame = cap.read()
        if not ret:
            continue

        preview = cv2.resize(frame, (960, 720))
        result, annotated = classifier.classify_with_overlay(preview)

        mode_str = "AUTO" if cap.auto_exposure else f"{cap.manual_exposure_us // 1000}ms"
        wb_str = "ON" if cap.software_wb else "OFF"
        mean_luma = float(frame.mean())
        hud = f"mvBlueFOX ({frame.shape[1]}x{frame.shape[0]}) | Exp:{mode_str} | WB:{wb_str} | Bright:{mean_luma:.0f} | [A][+/-][W][Q]"
        cv2.rectangle(annotated, (0, 0), (annotated.shape[1], 36), (20, 20, 20), -1)
        cv2.putText(annotated, hud, (12, 24), cv2.FONT_HERSHEY_SIMPLEX, 0.52, (0, 255, 255), 1)
        cv2.imshow("mvBlueFOX + AI Model Test", annotated)

        key = cv2.waitKey(1) & 0xFF
        if key == ord("q"):
            break
        elif key == ord("a"):
            cap.set_auto_exposure(not cap.auto_exposure)
        elif key in (ord("+"), ord("=")):
            cap.adjust_exposure(20000)
        elif key in (ord("-"), ord("_")):
            cap.adjust_exposure(-20000)
        elif key == ord("w"):
            cap.software_wb = not cap.software_wb

    cap.release()
    cv2.destroyAllWindows()
