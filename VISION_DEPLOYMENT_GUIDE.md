# AQS-Vision System — Windows & Ubuntu Linux Setup Guide

Complete installation, startup, training, and daily operations guide for both:
1. **Ubuntu 24.04 Linux Server (TARS — RTX 5060 Ti 16GB GPU)**
2. **Windows 10/11 PC (Shop-Floor Inspection Station / Customer IdeaPad Laptop)**

---

## System Architecture & Ports

| Service | Container / Process | Port | Purpose |
| :--- | :--- | :---: | :--- |
| **React MES Frontend** | `pqc-ui-service` (Docker Nginx) | `9090` | Inspection Console, AI Model Studio, NC Audit & NFC Registry |
| **Java Spring Boot API** | `pqc-core-service` (Docker) | `9091` | PostgreSQL persistence, NFC sessions, Hard NC Lock, Re-scan Gate, WebSockets |
| **PostgreSQL Database** | `pqc-pg-engine` (Docker) | `5444` | Primary MES + Vision + NFC + NC Escalation database (Flyway up to `V31`) |
| **MySQL Analytics** | `pqc-my-engine` (Docker) | `3344` | Analytics database |
| **Redis Cache / WS** | `pqc-cache-engine` (Docker) | `6399` | Caching & WebSocket pub/sub |
| **MinIO Storage** | `pqc-storage-engine` (Docker) | `9110` / `9111` | File storage (`cgr.dev/chainguard/minio:latest`) |
| **Python Vision Engine** | `vision_engine.py` (Native Host) | `8050` | `mvBlueFOX-MLC205C` camera stream, 2D Data Matrix, AI inference & GPU training |

---

## Part 1 — Ubuntu 24.04 Linux Server Setup (TARS RTX 5060 Ti)

### 1.1 Clone the Repository
```bash
git clone -b client/cie-automation3dmodel https://github.com/Prajwal-Pujari/ppc_source_code.git ~/mes-factory
cd ~/mes-factory
```
*(To update an existing clone later: `cd ~/mes-factory && git pull origin client/cie-automation3dmodel`.)*

### 1.2 Install Docker Compose v2 & Start the MES Stack
```bash
sudo apt-get update
sudo apt-get install -y docker-compose-v2
sudo usermod -aG docker $USER

cd ~/mes-factory
sudo docker compose up -d --build
```
Verify all containers are running:
```bash
sudo docker ps
```
Open the MES UI:
- On TARS directly: `http://localhost:9090`
- From another PC on Tailscale: `http://100.85.73.117:9090`

### 1.3 Verify NVIDIA RTX 5060 Ti Driver (Blackwell `sm_120`)
RTX 50-series GPUs require the **NVIDIA Open Kernel Module** (`-open`, 570+/580+):
```bash
nvidia-smi
```
If `nvidia-smi` fails:
1. Ensure **Secure Boot is Disabled** in BIOS (or enroll the MOK key with `sudo update-secureboot-policy --enroll-key`).
2. Install/rebuild the open kernel driver and reboot:
   ```bash
   sudo apt-get update
   sudo apt-get install -y nvidia-driver-580-open nvidia-dkms-580-open
   sudo reboot
   ```
After reboot, confirm `nvidia-smi` shows **NVIDIA GeForce RTX 5060 Ti (16311 MiB)**.

### 1.4 Install `mvBlueFOX-MLC205C` Linux Driver (Only If Camera Is Plugged Into Linux)
Verify USB detection:
```bash
lsusb | grep -iE "matrix|balluff|164c"
# Expected: Matrix Vision GmbH mvBlueFOX camera (164c:0103)
```
Download and install Balluff / Matrix Vision **Impact Acquire 3.6.0** (unified Linux x86_64 installer):
```bash
mkdir -p ~/mvbluefox && cd ~/mvbluefox
wget https://static.matrix-vision.com/mvIMPACT_Acquire/3.6.0/ImpactAcquire-x86_64-linux-3.6.0.sh
chmod +x ImpactAcquire-x86_64-linux-3.6.0.sh
sudo ./ImpactAcquire-x86_64-linux-3.6.0.sh
sudo ldconfig
sudo udevadm control --reload-rules && sudo udevadm trigger
```
> **Note:** If the installer reports an error at the very end while compiling the optional **PCIe (`mvBlueNAOS`)** kernel module, you can safely ignore it — your camera is **USB 2.0 (`mvBlueFOX`)**, which is already installed.
> Unplug and re-plug the `mvBlueFOX` USB cable once after installation.

### 1.5 Set Up Python Environment (PyTorch CUDA 12.8 for RTX 5060 Ti)
```bash
cd ~/mes-factory/cv-inspection
python3 -m venv .venv
source .venv/bin/activate
pip install --upgrade pip
pip install torch torchvision --index-url https://download.pytorch.org/whl/cu128
pip install -r requirements.txt onnx onnxruntime
```

### 1.6 Auto-Start `vision_engine.py` on Boot (`systemd` Service)
Set this up once so the camera + RTX 5060 Ti engine runs automatically 24/7 after every reboot:
```bash
sudo tee /etc/systemd/system/ppc-vision-engine.service > /dev/null <<'EOF'
[Unit]
Description=PPC Optical Vision & RTX 5060 Ti Training Engine
After=network-online.target

[Service]
Type=simple
User=server
WorkingDirectory=/home/server/mes-factory/cv-inspection
Environment="LD_LIBRARY_PATH=/opt/ImpactAcquire/lib/x86_64"
ExecStart=/home/server/mes-factory/cv-inspection/.venv/bin/python vision_engine.py --port 8050 --camera bluefox:0
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
EOF

sudo systemctl daemon-reload
sudo systemctl enable --now ppc-vision-engine
sudo systemctl status ppc-vision-engine --no-pager
```
*(If TARS is used **without** a camera plugged in — GPU training only — change `--camera bluefox:0` to `--camera none`.)*

Useful Linux service commands:
```bash
journalctl -u ppc-vision-engine -f          # Live logs
sudo systemctl restart ppc-vision-engine    # Restart engine
sudo systemctl stop ppc-vision-engine       # Stop engine (e.g., to free camera)
```

---

## Part 2 — Windows 10/11 PC Setup (Shop-Floor / Client IdeaPad)

### 2.1 Prerequisites
1. **Docker Desktop** installed and running.
2. **Python 3.10–3.12** installed (with "Add Python to PATH" checked).
3. **Matrix Vision `mvIMPACT Acquire` Windows Driver** installed (provides `mvDeviceManager.dll` for `mvBlueFOX-MLC205C`).
   - **Important:** Always close **`wxPropView`** before starting `vision_engine.py` because `wxPropView` exclusively locks the camera.

### 2.2 Clone & Start Docker MES (PowerShell)
```powershell
git clone -b client/cie-automation3dmodel https://github.com/Prajwal-Pujari/ppc_source_code.git e:\mes\mes-factory
cd e:\mes\mes-factory
docker compose up -d --build
```
*(After a Windows reboot, just start Docker Desktop and run `docker compose up -d`.)*

### 2.3 Set Up Python Vision Engine (CPU / ONNX Runtime)
```powershell
cd e:\mes\mes-factory\cv-inspection
python -m venv .venv
.\.venv\Scripts\pip.exe install --upgrade pip
.\.venv\Scripts\pip.exe install -r requirements.txt onnxruntime
```

### 2.4 Start the Local Optical Engine (PowerShell)
With `mvBlueFOX-MLC205C` connected:
```powershell
cd e:\mes\mes-factory\cv-inspection
.\.venv\Scripts\python.exe vision_engine.py --port 8050 --camera bluefox:0
```
*(To test using a standard USB webcam instead, change `--camera bluefox:0` to `--camera 0`.)*

### 2.5 Deploying Only the Trained Model to a Client IdeaPad PC
You do **not** need a GPU or training dataset on customer shop-floor PCs. After training on TARS:
- Either click **3. Deploy ONNX to Local PC** in **AI Model Studio**, OR
- Copy these **3 files** from TARS (`~/mes-factory/cv-inspection/models/`) into the client PC's `cv-inspection\models\` folder:
  1. `best_model.pth`
  2. `best_model.onnx` *(runs fast on CPU via ONNX Runtime)*
  3. `model_meta.json`

---

## Part 3 — Daily Operations in the MES UI

Open **http://localhost:9090** (or **http://100.85.73.117:9090** over Tailscale) and log in:

### 1. Bind Worker NFC Badges & Supervisor PINs
- Go to **Quality → Vision Results & NC → NFC Workers & Shifts**.
- Click an employee's **NFC Badge UID** input, tap their physical RFID/NFC card on the USB reader, and click **Save**.
- For **Admin / Supervisor** accounts, also set a 4–6 digit **Authority PIN** (used to clear Hard NC Line-Stop locks alongside Supervisor NFC badges).

### 2. Capture Dataset & Train on RTX 5060 Ti
- Go to **Quality → AI Model Studio → Dataset Capture**.
- Select a consistent ROI window size (default **`960px`** or **`1280px`** for 5MP `mvBlueFOX`) and capture samples across at least 2 classes (for full production, capture all 7):
  - `thread_present` (M6 #3 & Flange Bore tapped threads)
  - `thread_missing` (untapped/missing threads)
  - `hole_present` (Holset marking zone micro-holes #1 & #2)
  - `hole_missing` (missing Holset micro-holes)
  - `wrong_part` (hands, other parts, foreign objects — Anti-Spoof)
  - `background` (empty fixture / workbench)
  - `part_reference` (full-frame Sabre Housing views — Anti-Spoof cosine lock)
- Switch to **Live GPU Training**, verify **NVIDIA GeForce RTX 5060 Ti** is shown, select **EfficientNet-B2 · 320×320 · 25 Epochs**, and click **Start Training**.

### 3. Autonomous Zero-Click Inspection
- Go to **Quality → Auto-Vision Inspect** (**Autonomous** mode is ON by default).
- Operator taps their **NFC Badge** at shift start.
- Present the Sabre Housing's **2D Data Matrix** to the camera → inspection starts automatically:
  - **Already Cleared (All Green):** Immediately displays *"Already Cleared (All Green)"* and refuses duplicate entry.
  - **Prior NC Closed as `REWORK`:** Authorizes re-inspection and logs it under **Repeat-NC Report**.
  - **Prior NC `LOCKED` / `QUARANTINED` / `SCRAP` / Other:** Immediately displays *"Re-Scan Denied"* and refuses entry.
- Hold each of the **4 Sabre Checkpoints** steady in the reticle (`THD_M6_3` auto-infers M6 `#1` & `#2`, `THD_FLANGE_BORE`, `HOLSET_HOLE_1`, `HOLSET_HOLE_2`):
  - **PASS:** Emerald lock-on ring fills → auto-advances → saves to PostgreSQL → auto-resets after 3s.
  - **FAIL (Missing Operation):** Crimson lock-on ring fills → logs NC in PostgreSQL → alerts Higher Authority via WebSocket → **Hard-Locks inspection** until a Supervisor/Admin clears it via NFC badge or Authority PIN.

---

## Part 4 — Quick Troubleshooting

| Issue | Fix |
| :--- | :--- |
| `mvBlueFOX` shows standby / busy | Close `wxPropView` (Windows) or stop any duplicate `vision_engine.py` process holding USB. |
| Training says `Need at least 2 classes` | Capture at least 10–20 images in a second class (e.g. `background` or `thread_missing`). |
| `nvidia-smi` fails on Ubuntu | Disable Secure Boot in BIOS, reinstall `nvidia-dkms-580-open`, and reboot. |
| `unknown shorthand flag: 'd'` on `docker compose` | Install Compose v2: `sudo apt-get install -y docker-compose-v2`. |
| Tailscale SSH says `does not permit user` | Use the actual Ubuntu username (`ssh server@100.85.73.117`) and verify Tailscale ACLs. |
| Updating Docker after `git pull` | Run `docker compose up -d --build pqc-core pqc-ui`. |
