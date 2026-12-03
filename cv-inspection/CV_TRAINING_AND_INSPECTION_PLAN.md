# Sabre Turbine Housing — AI Vision Training, Anti-Spoof & Deployment Plan

> **Scope:** End-to-end engineering plan & Standard Operating Procedure (SOP) for upgrading `cv-inspection` to inspect the exact Sabre Turbine Housing checkpoints, prevent wrong-part/false-check tampering, train on the remote **TARS GPU Server (RTX 5060 Ti)** with a **real-time visual training dashboard**, and deploy on a **low-cost CPU-only customer laptop (IdeaPad)**.

---

## 1. End-to-End Architecture

```mermaid
flowchart LR
    A["1. Data Collection\n(Shop-Floor Fixture)\ndata_collector.py"] -->|"rsync / scp\nover Tailscale"| B["2. GPU Training Server (TARS)\nUbuntu 24.04 · RTX 5060 Ti 16GB\ntrain_model.py + FP16 CUDA 12.8"]
    B -->|"Live HTTP :8050\n(100.85.73.117:8050)"| C["Real-Time Visual Dashboard\nCurves · Sample Images\nVal Mistakes · Grad-CAM · Confusion Matrix"]
    B -->|"Export\nbest_model.pth + best_model.onnx\n+ Part Fingerprint"| D["3. Customer Shop-Floor PC\nBudget IdeaPad (CPU-Only)\nlocal_scanner.py + ai_classifier.py"]
    D -->|"POST /api/v1/vision/results\n+ CSV Audit Log"| E["MES Factory Backend\n(Spring Boot + PostgreSQL)"]
```

---

## 2. Exact Inspection Checkpoints & Multi-Camera Map

Based on the Sabre Turbine Housing 3D IGES model and production process rules, **4 physical checkpoints** are inspected (plus **2 M6 holes auto-inferred**):

| # | Checkpoint ID | Feature Location (Sabre Housing) | Camera | AI Check | Pass / Fail & Process Rule |
|---|---|---|---|---|---|
| **1** | **`THD_M6_3`** | **M6 Threaded Hole #3** *(Balloon 70–73, front face)* | **Camera 0** | `thread_present` vs `thread_missing` | **Only M6 #3 is inspected.** If `thread_present` → **`THD_M6_1` & `THD_M6_2` are auto-marked `PASS (INFERRED)`** (same tapping cycle). If `thread_missing` → immediate **FAIL**. |
| **2** | **`THD_FLANGE_BORE`** | **Threaded Hole near Flange Bore 1 & 2** *(separate threaded hole)* | **Camera 1** *(dedicated camera)* | `thread_present` vs `thread_missing` | Independent thread presence verification (`PASS` if `thread_present`, `FAIL` if `thread_missing`). |
| **3** | **`HOLSET_HOLE_1`** | **Very Small Hole #1 at HOLSET Marking** *(front / back)* | **Camera 2** *(configurable)* | `hole_present` vs `hole_missing` | Verifies small drilled hole #1 in the HOLSET marking zone. |
| **4** | **`HOLSET_HOLE_2`** | **Very Small Hole #2 at HOLSET Marking** *(front / back)* | **Camera 2 / 3** *(configurable)* | `hole_present` vs `hole_missing` | Verifies small drilled hole #2 in the HOLSET marking zone / back side. |

> All camera mappings (`0`, `1`, `2`, `3`) are configurable at the top of `local_scanner.py` (`CAMERAS` dictionary) to match either USB cameras or PoE IP camera streams.

---

## 3. Three-Layer Part-Identity & Anti-Tampering Lock

To ensure the system **only accepts the genuine Sabre Turbine Housing** and cannot be tricked into falsely passing or failing a serial number with another part, hand, or foreign object:

### Layer 1 — Full-Frame Part Fingerprint (Deep Embedding Cosine Similarity)
- During data collection, capture **30–50 full-frame reference images** of the genuine Sabre Turbine Housing seated in the fixture (`dataset/part_reference/`).
- During training on TARS, the model extracts normalized **EfficientNet-B2 feature embeddings** for all reference images and stores a **Part Identity Centroid + Similarity Threshold** (e.g. `>= 0.80`) inside `models/best_model.pth` and `models/model_meta.json`.
- At runtime, before any checkpoint is allowed to lock `PASS` or `FAIL`, the full frame is compared to this signature:
  - **Match `>= threshold`:** `PART VERIFIED` → checkpoint inspection proceeds.
  - **Match `< threshold`:** **`WRONG PART / TAMPERING DETECTED`** lockout banner → blocks locking and logs `PART_MISMATCH`.

### Layer 2 — Explicit `wrong_part` Class (6-Class Model)
The classifier is trained on **6 distinct classes**:

| Class Folder | Key in `data_collector.py` | What to Capture |
|---|---|---|
| `dataset/thread_present/` | `T` | M6 Thread #3 & Flange Bore 1–2 threaded hole (cleanly tapped) |
| `dataset/thread_missing/` | `N` | Un-tapped / smooth M6 #3 & Flange Bore 1–2 hole |
| `dataset/hole_present/` | `H` | The 2 very small HOLSET-zone & back-side holes (drilled) |
| `dataset/hole_missing/` | `M` | Solid metal / un-drilled HOLSET-zone & back-side area |
| `dataset/wrong_part/` | `W` | Other castings, hands, tools, wrong parts placed in fixture |
| `dataset/background/` | `B` | Empty fixture, table, background surface |
| `dataset/part_reference/` | `P` | **Full-frame** photos of the genuine Sabre Turbine Housing in fixture |

### Layer 3 — Data Matrix Format Lock & Continuous Verification
- Validate scanned 2D Data Matrix against the expected Sabre Turbine Housing prefix/pattern (configurable).
- Run the Part Identity check **continuously across all 4 checkpoints**, preventing mid-inspection part swaps after scanning a valid Data Matrix.

---

## 4. Dataset Collection SOP (`data_collector.py`)

### Recommended Minimum Images per Class
- `thread_present`: **150–250 images** (vary lighting angle slightly, capture both M6 #3 and Flange Bore threaded hole)
- `thread_missing`: **100–200 images** (un-tapped/smooth bores)
- `hole_present`: **150–250 images** (both tiny HOLSET front & back holes)
- `hole_missing`: **100–200 images** (solid metal at HOLSET location)
- `wrong_part`: **100–150 images** (other housings, hands, random metal parts)
- `background`: **80–120 images** (empty fixture)
- `part_reference`: **40–60 full-frame images** (genuine Sabre Turbine Housing properly seated)

### Capture Resolution
- Save hole crops at **`320×320`** (upgraded from `224×224`) so fine **1.0 mm M6 thread grooves** and **very small HOLSET holes** remain crisp.

---

## 5. GPU Training Procedure on TARS Server

### TARS Hardware & Environment
- **GPU:** NVIDIA RTX 5060 Ti (16 GB VRAM — Blackwell `sm_120`)
- **RAM:** 32 GB DDR5 | **Storage:** 2 TB NVMe | **OS:** Ubuntu 24.04 LTS
- **Remote Access:** SSH over Tailscale (`100.85.73.117`)

### Step 1 — One-Time Setup on TARS (via SSH)
> **Critical:** RTX 50-series (Blackwell `sm_120`) GPUs require **PyTorch with CUDA 12.8 (`cu128`)**.

```bash
ssh <user>@100.85.73.117

mkdir -p ~/cv-training && cd ~/cv-training
python3 -m venv .venv
source .venv/bin/activate

# Install PyTorch with CUDA 12.8 for RTX 5060 Ti (sm_120)
pip install --upgrade pip
pip install torch torchvision --index-url https://download.pytorch.org/whl/cu128

# Install supporting headless vision & export libraries
pip install opencv-python-headless numpy pillow scikit-learn onnx onnxruntime fastapi uvicorn
```

Verify GPU detection:
```bash
python3 -c "import torch; print(torch.__version__, torch.cuda.is_available(), torch.cuda.get_device_name(0))"
```

### Step 2 — Upload Code & Dataset from Windows PC to TARS
```powershell
scp -r e:\mes\mes-factory\cv-inspection\dataset <user>@100.85.73.117:~/cv-training/
scp e:\mes\mes-factory\cv-inspection\train_model.py e:\mes\mes-factory\cv-inspection\training_dashboard.py <user>@100.85.73.117:~/cv-training/
```

### Step 3 — Launch Training + Live Visual Dashboard on TARS
```bash
cd ~/cv-training && source .venv/bin/activate

python3 train_model.py \
  --arch efficientnet_b2 \
  --img-size 320 \
  --batch-size 32 \
  --epochs 30 \
  --dashboard-port 8050
```

- **Training Engine Features:**
  - **Backbone:** `efficientnet_b2` (default) or `mobilenet_v2` (`--arch mobilenet_v2`)
  - **Mixed Precision:** Automatic CUDA `bfloat16`/`float16` Tensor Core acceleration
  - **Stratified 80/20 Split** + **Class-Weighted CrossEntropyLoss** + **CosineAnnealingLR**
  - **Automatic Exports:** `models/best_model.pth`, `models/best_model.onnx`, `models/model_meta.json`, and `models/training_report.html`

---

## 6. Real-Time Visual Training Dashboard (`http://100.85.73.117:8050`)

While `train_model.py` runs headlessly over SSH on TARS, open **`http://100.85.73.117:8050`** in Chrome on your Windows laptop to watch training live:

1. **GPU & Training Telemetry Bar:**
   - GPU name (`RTX 5060 Ti`), live VRAM usage bar, throughput (`images/sec`), current Epoch & Batch progress bar, elapsed time & ETA.
2. **Real-Time Loss & Accuracy Curves:**
   - Live Train vs Validation Loss and Accuracy charts updating automatically every epoch.
3. **Live Visual Image Panels:**
   - **Augmented Training Batch Grid:** Shows the actual augmented `320×320` crops being fed to the GPU.
   - **Validation Predictions Gallery:** Thumbnails of validation images showing **Ground Truth vs Predicted Class + Confidence %** (green border = correct, red border = misclassified so you can spot dataset/lighting issues immediately).
   - **Grad-CAM Attention Heatmaps:** Overlay heatmaps on sample `thread_present`, `thread_missing`, and `hole_present` images confirming the network is focusing on the **M6 thread ridges and HOLSET hole edges** rather than background glare.
4. **Live 6×6 Confusion Matrix & Per-Class F1:**
   - Tracks recall & precision for every class (especially `thread_missing`, `hole_missing`, and `wrong_part`).
5. **Part Identity Fingerprint Chart:**
   - Displays cosine similarity distribution of genuine `part_reference` images vs `wrong_part` images and the calibrated lockout threshold.
6. **Offline Archive:**
   - Automatically exports `models/training_report.html` when training finishes.

---

## 7. Customer Deployment on Budget IdeaPad Laptop (CPU-Only)

### Step 1 — Download Trained Model from TARS
```powershell
scp <user>@100.85.73.117:~/cv-training/models/best_model.pth e:\mes\mes-factory\cv-inspection\models\
scp <user>@100.85.73.117:~/cv-training/models/best_model.onnx e:\mes\mes-factory\cv-inspection\models\
scp <user>@100.85.73.117:~/cv-training/models/model_meta.json e:\mes\mes-factory\cv-inspection\models\
scp <user>@100.85.73.117:~/cv-training/models/training_report.html e:\mes\mes-factory\cv-inspection\models\
```

### Step 2 — Run on Customer's IdeaPad (No GPU Required)
- `ai_classifier.py` supports **both** PyTorch CPU (`best_model.pth` via `map_location='cpu'`) **and** ultra-fast **ONNX Runtime CPU (`best_model.onnx`)** automatically:

| Backbone | Model Size | IdeaPad CPU (PyTorch) | IdeaPad CPU (ONNX Runtime) |
|---|---|---|---|
| **`EfficientNet-B2` (`320×320`)** | ~32 MB | ~70–100 ms (10–14 FPS) | **~25–40 ms (25–35 FPS)** |
| **`MobileNetV2` (`256×256`)** | ~14 MB | ~25–35 ms (30 FPS) | **~10–15 ms (60+ FPS)** |

- Start shop-floor inspection on the IdeaPad:
  ```powershell
  cd e:\mes\mes-factory\cv-inspection
  python local_scanner.py
  ```

---

## 8. Implementation Checklist (Files to Create / Update)

- [ ] `cv-inspection/training_dashboard.py` — New headless real-time FastAPI/HTTP training dashboard (`0.0.0.0:8050`) + static HTML report exporter.
- [ ] `cv-inspection/train_model.py` — GPU FP16/BF16 trainer, `efficientnet_b2` / `mobilenet_v2` selector, `320×320` support, 6 classes, stratified split, Grad-CAM heatmaps, Part Reference Embedding centroid calculation, live dashboard updates, and `.pth` + `.onnx` export.
- [ ] `cv-inspection/ai_classifier.py` — Auto-load backbone & image size from checkpoint (with optional ONNX Runtime CPU acceleration), fix 6-class `is_hole` / `is_threaded` / `is_wrong_part` flags, and add `verify_part_identity(frame)`.
- [ ] `cv-inspection/data_collector.py` — Capture all 6 classes (`T`, `N`, `H`, `M`, `W`, `B`) + full-frame `part_reference` (`P`) at `320×320`, with live camera switcher (`0`–`3`).
- [ ] `cv-inspection/local_scanner.py` — Update to the **4 physical checkpoints** (`THD_M6_3` + auto-inferred `THD_M6_1`/`THD_M6_2`, `THD_FLANGE_BORE` on dedicated Camera 1, `HOLSET_HOLE_1` & `HOLSET_HOLE_2` on Camera 2/3) + continuous **Part Identity Anti-Spoof Lock**.
- [ ] `cv-inspection/requirements.txt` — Add `scikit-learn`, `onnx`, `onnxruntime` cleanly.
