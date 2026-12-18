"""
Native Matrix Vision / Balluff mvBlueFOX Camera Wrapper for Python & OpenCV.
Talks directly to `mvDeviceManager.dll` (Windows) or `libmvDeviceManager.so` (Linux)
using ctypes — zero extra Python SDK wheels required!

Supports:
  - Live hardware discovery of all connected mvBlueFOX cameras (exact Serial, Product, FW, InUse)
  - Opening by exact serial number (`bluefox:29616191`) OR index (`bluefox:0`, `bluefox:1`, `bluefox:auto`)
  - Safe reference-counted DMR_Init / DMR_Close for 1..4 simultaneous mvBlueFOX cameras
  - AutoExposeControl = On (with ExposeUpperLimit_us = 150,000 us so indoor/microscope scenes are bright)
  - AutoGainControl   = On
  - WhiteBalance      = Fluorescent / DayLight + optional Gray-World True-Color balance

Drop-in replacement for cv2.VideoCapture:
    cap = BlueFoxCamera(serial="29616191")  # or BlueFoxCamera(device_index=0)
    if cap.isOpened():
        ret, frame = cap.read()   # returns bright, true-color BGR numpy array (H, W, 3)
    cap.release()
"""
import ctypes
import os
import platform
import threading
from typing import Any, Dict, List, Optional
import numpy as np
import cv2


_INFO_STRING_SIZE = 38
_DSM_SERIAL = 1
_DMR_NO_ERROR = 0
_DMLT_SETTING = 0
_DMDIT_DEVICE_INFO_STRUCTURE = 0
_DMDIT_DEVICE_IS_IN_USE = 1


class TDMR_DeviceInfo(ctypes.Structure):
    """Exact C ABI layout matching mvDeviceManager.h TDMR_DeviceInfo."""

    _fields_ = [
        ("serial", ctypes.c_char * _INFO_STRING_SIZE),
        ("family", ctypes.c_char * _INFO_STRING_SIZE),
        ("product", ctypes.c_char * _INFO_STRING_SIZE),
        ("firmwareVersion", ctypes.c_int),
        ("deviceId", ctypes.c_int),
    ]


_dm_lock = threading.Lock()
_usb_grab_lock = threading.Lock()
_dm_lib: Any = None
_dm_refcount: int = 0
_dm_open_devices: int = 0
_dm_handle = ctypes.c_int(0)


def _load_mv_library():
    if platform.system() == "Windows":
        return ctypes.WinDLL("mvDeviceManager.dll")
    # Linux (Ubuntu Server / Client PC): try system ldconfig first, then standard Matrix Vision / Balluff SDK paths
    candidates = [
        "libmvDeviceManager.so",
        "/opt/mvIMPACT_acquire/lib/x86_64/libmvDeviceManager.so",
        "/opt/ImpactAcquire/lib/x86_64/libmvDeviceManager.so",
        "/opt/mvIMPACT_acquire/lib/arm64/libmvDeviceManager.so",
        "/opt/ImpactAcquire/lib/arm64/libmvDeviceManager.so",
        "/usr/local/lib/libmvDeviceManager.so",
    ]
    mv_root = os.environ.get("MVIMPACT_ACQUIRE_DIR", "").strip()
    if mv_root:
        candidates.insert(1, os.path.join(mv_root, "lib", "x86_64", "libmvDeviceManager.so"))
    last_err = None
    for path in candidates:
        if "/" in path and not os.path.isfile(path):
            continue
        try:
            return ctypes.CDLL(path)
        except OSError as e:
            last_err = e
    raise OSError(f"Could not load libmvDeviceManager.so (install Matrix Vision / Balluff mvIMPACT Acquire Linux driver): {last_err}")


def _configure_dm_prototypes(dm) -> None:
    dm.DMR_Init.argtypes = [ctypes.POINTER(ctypes.c_int)]
    dm.DMR_Init.restype = ctypes.c_int
    dm.DMR_Close.argtypes = []
    dm.DMR_Close.restype = ctypes.c_int
    dm.DMR_GetDeviceCount.argtypes = [ctypes.POINTER(ctypes.c_uint)]
    dm.DMR_GetDeviceCount.restype = ctypes.c_int
    dm.DMR_UpdateDeviceList.argtypes = [ctypes.c_uint, ctypes.c_int]
    dm.DMR_UpdateDeviceList.restype = ctypes.c_int
    dm.DMR_GetDevice.argtypes = [
        ctypes.POINTER(ctypes.c_int), ctypes.c_int, ctypes.c_char_p, ctypes.c_uint, ctypes.c_char
    ]
    dm.DMR_GetDevice.restype = ctypes.c_int
    dm.DMR_GetDeviceInfoEx.argtypes = [
        ctypes.c_int, ctypes.c_int, ctypes.c_void_p, ctypes.POINTER(ctypes.c_size_t)
    ]
    dm.DMR_GetDeviceInfoEx.restype = ctypes.c_int
    dm.DMR_OpenDevice.argtypes = [ctypes.c_int, ctypes.POINTER(ctypes.c_int)]
    dm.DMR_OpenDevice.restype = ctypes.c_int
    dm.DMR_ErrorCodeToString.argtypes = [ctypes.c_int]
    dm.DMR_ErrorCodeToString.restype = ctypes.c_char_p
    dm.DMR_CloseDevice.argtypes = [ctypes.c_int, ctypes.c_int]
    dm.DMR_CloseDevice.restype = ctypes.c_int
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


def _acquire_dm():
    """Reference-counted DMR_Init so multiple mvBlueFOX cameras and live scans share one SDK session."""
    global _dm_lib, _dm_refcount, _dm_handle
    with _dm_lock:
        if _dm_lib is None:
            dm = _load_mv_library()
            _configure_dm_prototypes(dm)
            _dm_lib = dm
        if _dm_refcount == 0:
            _dm_handle = ctypes.c_int(0)
            err = _dm_lib.DMR_Init(ctypes.byref(_dm_handle))
            if err != _DMR_NO_ERROR:
                raise RuntimeError(f"DMR_Init failed (err={err})")
        _dm_refcount += 1
        return _dm_lib


def _release_dm():
    global _dm_refcount
    with _dm_lock:
        if _dm_refcount > 0:
            _dm_refcount -= 1
            if _dm_refcount == 0 and _dm_lib is not None:
                try:
                    _dm_lib.DMR_Close()
                except Exception:
                    pass


def _read_device_info(dm, h_dev: ctypes.c_int) -> Dict[str, Any]:
    info = TDMR_DeviceInfo()
    sz = ctypes.c_size_t(ctypes.sizeof(info))
    err = dm.DMR_GetDeviceInfoEx(h_dev, _DMDIT_DEVICE_INFO_STRUCTURE, ctypes.byref(info), ctypes.byref(sz))
    in_use = ctypes.c_uint(0)
    sz_use = ctypes.c_size_t(ctypes.sizeof(in_use))
    dm.DMR_GetDeviceInfoEx(h_dev, _DMDIT_DEVICE_IS_IN_USE, ctypes.byref(in_use), ctypes.byref(sz_use))
    if err != _DMR_NO_ERROR:
        return {
            "serial": "",
            "family": "mvBlueFOX",
            "product": "Matrix Vision mvBlueFOX",
            "firmware_version": 0,
            "device_id": 0,
            "in_use": bool(in_use.value),
        }
    return {
        "serial": info.serial.decode("ascii", errors="ignore").strip(),
        "family": info.family.decode("ascii", errors="ignore").strip() or "mvBlueFOX",
        "product": info.product.decode("ascii", errors="ignore").strip() or "mvBlueFOX",
        "firmware_version": int(info.firmwareVersion),
        "device_id": int(info.deviceId),
        "in_use": bool(in_use.value),
    }


def list_bluefox_devices(refresh: bool = True, force_refresh: bool = False) -> List[Dict[str, Any]]:
    """Discover all physically connected Matrix Vision / Balluff mvBlueFOX cameras safely across any USB port or hub."""
    try:
        dm = _acquire_dm()
    except Exception:
        return []

    devices: List[Dict[str, Any]] = []
    try:
        # Serialize against active USB hub grabs when forcing a live USB rescan
        if force_refresh and _dm_open_devices > 0:
            with _usb_grab_lock:
                with _dm_lock:
                    try:
                        dm.DMR_UpdateDeviceList(0, 0)
                    except Exception:
                        pass
        with _dm_lock:
            if refresh and _dm_open_devices == 0:
                try:
                    dm.DMR_UpdateDeviceList(0, 0)
                except Exception:
                    pass
            dev_count = ctypes.c_uint(0)
            if dm.DMR_GetDeviceCount(ctypes.byref(dev_count)) != _DMR_NO_ERROR:
                return []

            for idx in range(int(dev_count.value)):
                h_dev = ctypes.c_int(0)
                err = dm.DMR_GetDevice(
                    ctypes.byref(h_dev), _DSM_SERIAL, b"*", ctypes.c_uint(idx), b"*"
                )
                if err != _DMR_NO_ERROR:
                    continue
                meta = _read_device_info(dm, h_dev)
                serial = meta["serial"]
                product = meta["product"]
                devices.append(
                    {
                        "index": idx,
                        "serial": serial,
                        "family": meta["family"],
                        "product": product,
                        "firmware_version": meta["firmware_version"],
                        "device_id": meta["device_id"],
                        "in_use": meta["in_use"],
                        "source": f"bluefox:{serial}" if serial else f"bluefox:{idx}",
                        "index_source": f"bluefox:{idx}",
                        "label": f"{product} (S/N {serial})" if serial else f"{product} (#{idx})",
                        "driver": "mvBlueFOX",
                    }
                )
    finally:
        _release_dm()
    return devices


def list_usb_cameras(max_index: int = 3) -> List[Dict[str, Any]]:
    """Quick probe for standard USB/UVC cameras (non-blocking fallback options)."""
    found: List[Dict[str, Any]] = []
    is_win = platform.system() == "Windows"
    for idx in range(max_index):
        cap = None
        try:
            cap = cv2.VideoCapture(idx, cv2.CAP_DSHOW) if is_win else cv2.VideoCapture(idx)
            if cap is not None and cap.isOpened():
                w = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH) or 0)
                h = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT) or 0)
                found.append(
                    {
                        "index": idx,
                        "serial": "",
                        "family": "USB/UVC",
                        "product": f"USB Camera #{idx}",
                        "firmware_version": 0,
                        "device_id": idx,
                        "in_use": False,
                        "source": str(idx),
                        "index_source": str(idx),
                        "label": f"USB Camera #{idx} ({w}x{h})" if w and h else f"USB Camera #{idx}",
                        "driver": "opencv",
                    }
                )
        except Exception:
            pass
        finally:
            if cap is not None:
                try:
                    cap.release()
                except Exception:
                    pass
    return found


def apply_gray_world_wb(frame: np.ndarray) -> np.ndarray:
    """Ultra-fast Gray-World white balance via subsampled mean + uint8 LUT (~1.5 ms vs 90 ms float32)."""
    sample = frame[::8, ::8]
    b_mean = float(sample[:, :, 0].mean())
    g_mean = float(sample[:, :, 1].mean())
    r_mean = float(sample[:, :, 2].mean())
    if b_mean <= 1.0 or g_mean <= 1.0 or r_mean <= 1.0:
        return frame
    avg = (b_mean + g_mean + r_mean) / 3.0
    gb = float(np.clip(avg / b_mean, 0.5, 2.5))
    gg = float(np.clip(avg / g_mean, 0.5, 2.5))
    gr = float(np.clip(avg / r_mean, 0.5, 2.5))
    ramp = np.arange(256, dtype=np.float32)
    lut = np.empty((256, 1, 3), dtype=np.uint8)
    lut[:, 0, 0] = np.clip(ramp * gb, 0, 255).astype(np.uint8)
    lut[:, 0, 1] = np.clip(ramp * gg, 0, 255).astype(np.uint8)
    lut[:, 0, 2] = np.clip(ramp * gr, 0, 255).astype(np.uint8)
    return cv2.LUT(frame, lut)


class BlueFoxCamera:
    """OpenCV-compatible wrapper around Matrix Vision mvDeviceManager C API."""

    _DSM_SERIAL = _DSM_SERIAL
    _DMR_NO_ERROR = _DMR_NO_ERROR
    _DMLT_SETTING = _DMLT_SETTING

    def __init__(
        self,
        device_index: int = 0,
        serial: Optional[str] = None,
        timeout_ms: int = 3000,
        auto_exposure: bool = True,
        max_exposure_us: int = 95000,
        software_wb: bool = True,
        high_fps_binning: bool = True,
    ):
        self.device_index = device_index
        self.requested_serial = (serial or "").strip() or None
        self.timeout_ms = timeout_ms
        self.auto_exposure = auto_exposure
        self.max_exposure_us = max_exposure_us
        self.software_wb = software_wb
        self.high_fps_binning = high_fps_binning
        self.manual_exposure_us = 35000
        self.manual_gain_db = 8.0

        # Detected hardware identity populated on open
        self.serial: str = self.requested_serial or ""
        self.family: str = "mvBlueFOX"
        self.product: str = "Matrix Vision mvBlueFOX"
        self.firmware_version: int = 0
        self.device_id: int = 0
        self.last_error: Optional[str] = None

        self._dm = None
        self._dm_acquired = False
        self._h_dev = ctypes.c_int(0)
        self._h_drv = ctypes.c_int(0)
        self._h_setting_list = ctypes.c_int(0)
        self._opened = False
        self._cam_lock = threading.Lock()
        self._queued_requests: int = 0

        self._open()

    @property
    def display_label(self) -> str:
        if self.serial:
            return f"{self.product} (S/N {self.serial})"
        return f"{self.product} (#{self.device_index})"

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
        try:
            self._dm.DMR_LoadSettingFromDefault(self._h_drv, 0)
        except Exception:
            pass

        err = self._dm.DMR_FindList(
            self._h_drv, b"Base", self._DMLT_SETTING, 0, ctypes.byref(self._h_setting_list)
        )
        if err != self._DMR_NO_ERROR:
            print(f"  [BlueFox] Warning: could not open Setting/Base list (err={err})")
            return

        # Boost sensor pixel clock to 40 MHz + 2x2 hardware binning (1296x972 HD, 4x less USB data, 4x brighter pixels!)
        for clk in ("40000", "32000", "24000"):
            if self.set_prop_str("PixelClock_KHz", clk) or self.set_prop_int("PixelClock_KHz", int(clk)):
                break
        if self.high_fps_binning:
            self.set_prop_str("BinningMode", "BinningHV")
        else:
            self.set_prop_str("BinningMode", "Off")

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

        self.set_prop_str("ColorProcessing", "Auto")
        if not self.set_prop_str("WhiteBalance", "Fluorescent"):
            self.set_prop_str("WhiteBalance", "DayLight")

        mode_tag = "BinningHV-HD 40MHz" if self.high_fps_binning else "Full-5MP 40MHz"
        print(
            f"  [BlueFox] Opened {self.display_label} [{mode_tag}]: AutoExposure={'On' if self.auto_exposure else 'Off'} "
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
            self._dm = _acquire_dm()
            self._dm_acquired = True
        except Exception as e:
            print(f"  [BlueFox] Could not load/init mvDeviceManager library: {e}")
            return

        dm = self._dm
        global _dm_open_devices
        with _usb_grab_lock:
            with _dm_lock:
                if _dm_open_devices == 0:
                    try:
                        dm.DMR_UpdateDeviceList(0, 0)
                    except Exception:
                        pass

                dev_count = ctypes.c_uint(0)
                dm.DMR_GetDeviceCount(ctypes.byref(dev_count))
                if dev_count.value == 0:
                    print("  [BlueFox] No mvBlueFOX cameras detected on USB.")
                    self._cleanup_dm_unlocked()
                    return

                if self.requested_serial:
                    err = dm.DMR_GetDevice(
                        ctypes.byref(self._h_dev),
                        self._DSM_SERIAL,
                        self.requested_serial.encode("ascii"),
                        ctypes.c_uint(0),
                        b"*",
                    )
                    if err != self._DMR_NO_ERROR:
                        print(f"  [BlueFox] Serial '{self.requested_serial}' not found (err={err}, connected={dev_count.value})")
                        self._cleanup_dm_unlocked()
                        return
                else:
                    if self.device_index >= dev_count.value:
                        print(f"  [BlueFox] No camera at index {self.device_index} (found {dev_count.value})")
                        self._cleanup_dm_unlocked()
                        return
                    err = dm.DMR_GetDevice(
                        ctypes.byref(self._h_dev), self._DSM_SERIAL, b"*", ctypes.c_uint(self.device_index), b"*"
                    )
                    if err != self._DMR_NO_ERROR:
                        print(f"  [BlueFox] DMR_GetDevice failed (err={err})")
                        self._cleanup_dm_unlocked()
                        return

                meta = _read_device_info(dm, self._h_dev)
                self.serial = meta["serial"] or self.serial
                self.family = meta["family"]
                self.product = meta["product"]
                self.firmware_version = meta["firmware_version"]
                self.device_id = meta["device_id"]

                err = dm.DMR_OpenDevice(self._h_dev, ctypes.byref(self._h_drv))
                if err != self._DMR_NO_ERROR:
                    err_name = ""
                    try:
                        raw_err = dm.DMR_ErrorCodeToString(err)
                        if raw_err:
                            err_name = raw_err.decode("ascii", errors="ignore")
                    except Exception:
                        pass
                    if err == -2102 or "ALREADY_IN_USE" in err_name:
                        self.last_error = (
                            f"{self.display_label} is currently in use by another app (e.g. wxPropView). "
                            "Close wxPropView to attach automatically."
                        )
                    else:
                        self.last_error = f"Could not open {self.display_label} ({err_name or err})."
                    print(f"  [BlueFox] DMR_OpenDevice failed: {self.last_error}")
                    self._cleanup_dm_unlocked()
                    return

                self._opened = True
                _dm_open_devices += 1
                self.configure_defaults()

        # Warm up 2 frames so Auto Exposure & Auto Gain settle before first read()
        for _ in range(2):
            self._grab_raw(pipeline_depth=1)

    def _cleanup_dm_unlocked(self):
        global _dm_refcount
        if self._dm_acquired:
            self._dm_acquired = False
            if _dm_refcount > 0:
                _dm_refcount -= 1
                if _dm_refcount == 0 and _dm_lib is not None:
                    try:
                        _dm_lib.DMR_Close()
                    except Exception:
                        pass

    def _cleanup_dm(self):
        if self._dm_acquired:
            self._dm_acquired = False
            _release_dm()

    def isOpened(self) -> bool:
        return self._opened

    def _grab_raw(self, pipeline_depth: int = 2):
        """
        Double-buffered continuous request grabber:
        Keeps `pipeline_depth` requests queued so sensor exposure overlaps with USB transfer (~12+ FPS single, ~6+ FPS x4 on hub!).
        """
        if not self._opened:
            return False, None

        dm = self._dm
        with self._cam_lock:
            if not self._opened:
                return False, None

            # Ensure at least pipeline_depth requests are queued ahead so exposure overlaps readout
            target_q = max(1, min(2, int(pipeline_depth)))
            while self._queued_requests < target_q:
                err = dm.DMR_ImageRequestSingle(self._h_drv, 0, None)
                if err != self._DMR_NO_ERROR:
                    if self._queued_requests == 0:
                        return False, None
                    break
                self._queued_requests += 1

            req_nr = ctypes.c_int(-1)
            err = dm.DMR_ImageRequestWaitFor(self._h_drv, self.timeout_ms, 0, ctypes.byref(req_nr))
            if err != self._DMR_NO_ERROR or req_nr.value < 0:
                self._queued_requests = max(0, self._queued_requests - 1)
                return False, None
            self._queued_requests = max(0, self._queued_requests - 1)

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
                # Immediately re-queue next frame so sensor exposes while caller processes this frame
                if self._opened and self._queued_requests < target_q:
                    if dm.DMR_ImageRequestSingle(self._h_drv, 0, None) == self._DMR_NO_ERROR:
                        self._queued_requests += 1

    def read(self, pipeline_depth: int = 2):
        ret, frame = self._grab_raw(pipeline_depth=pipeline_depth)
        if not ret:
            return False, None
        if self.software_wb:
            frame = apply_gray_world_wb(frame)
        return True, frame

    def release(self):
        global _dm_open_devices
        with self._cam_lock:
            with _usb_grab_lock:
                with _dm_lock:
                    if self._opened and self._dm is not None:
                        # Drain any pre-queued buffers cleanly before closing device handle
                        while self._queued_requests > 0:
                            req_nr = ctypes.c_int(-1)
                            if self._dm.DMR_ImageRequestWaitFor(self._h_drv, 400, 0, ctypes.byref(req_nr)) == self._DMR_NO_ERROR and req_nr.value >= 0:
                                self._dm.DMR_ImageRequestUnlock(self._h_drv, req_nr.value)
                            self._queued_requests -= 1
                        try:
                            self._dm.DMR_CloseDevice(self._h_drv, self._h_dev)
                        except Exception:
                            pass
                        self._opened = False
                        _dm_open_devices = max(0, _dm_open_devices - 1)
                    self._cleanup_dm_unlocked()


def open_camera_auto(
    source: str = "bluefox:0",
    auto_exposure: bool = True,
    exposure_us: int = 95000,
    auto_wb: bool = True,
    high_fps_binning: bool = True,
):
    """Unified camera opener supporting Matrix Vision mvBlueFOX (index or serial), USB indices, and RTSP/HTTP URLs."""
    src = str(source or "bluefox:0").strip()
    low = src.lower()

    if low.startswith("bluefox"):
        idx = 0
        serial: Optional[str] = None
        if ":" in src:
            token = src.split(":", 1)[1].strip()
            if token.lower() in ("auto", ""):
                # Auto-pick first available mvBlueFOX (preferring one not already locked by another app)
                detected = list_bluefox_devices(refresh=True)
                preferred = next((d for d in detected if not d["in_use"]), detected[0] if detected else None)
                if preferred and preferred.get("serial"):
                    serial = preferred["serial"]
                else:
                    idx = 0
            elif token.isdigit() and len(token) <= 2:
                idx = int(token)
            else:
                serial = token

        cam = BlueFoxCamera(
            device_index=idx,
            serial=serial,
            auto_exposure=auto_exposure,
            max_exposure_us=min(max(30000, exposure_us), 150000) if auto_exposure else max(150000, exposure_us),
            software_wb=auto_wb,
            high_fps_binning=high_fps_binning,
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

    detected = list_bluefox_devices(refresh=True)
    for d in detected:
        print(f"  Detected: {d['label']} | source={d['source']} | FW={d['firmware_version']} | in_use={d['in_use']}")

    cap = open_camera_auto("bluefox:auto", auto_exposure=True, exposure_us=150000, auto_wb=True)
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
        hud = f"{cap.display_label} ({frame.shape[1]}x{frame.shape[0]}) | Exp:{mode_str} | WB:{wb_str} | Bright:{mean_luma:.0f} | [A][+/-][W][Q]"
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
