#!/usr/bin/env bash
# ============================================================================
# AQS-Vision System — One-Command Linux Docker Launcher (Includes 4-Cam Vision)
# Runs PostgreSQL, MySQL, Redis, MinIO, Java Core, React UI, AND pqc-vision!
# ============================================================================
set -euo pipefail
cd "$(dirname "$0")"

echo "=== 1. Checking Linux USBFS Memory for 4-Camera USB Hub ==="
if [ -w /sys/module/usbcore/parameters/usbfs_memory_mb ]; then
  CUR_MEM=$(cat /sys/module/usbcore/parameters/usbfs_memory_mb 2>/dev/null || echo 16)
  if [ "${CUR_MEM}" -lt 512 ]; then
    echo 1000 > /sys/module/usbcore/parameters/usbfs_memory_mb
    echo "  Raised usbfs_memory_mb: ${CUR_MEM} MB -> 1000 MB"
  else
    echo "  usbfs_memory_mb already ${CUR_MEM} MB (OK)"
  fi
else
  CUR_MEM=$(cat /sys/module/usbcore/parameters/usbfs_memory_mb 2>/dev/null || echo 16)
  if [ "${CUR_MEM}" -lt 512 ]; then
    echo "  Raising usbfs_memory_mb (${CUR_MEM} MB -> 1000 MB) via sudo..."
    echo 1000 | sudo tee /sys/module/usbcore/parameters/usbfs_memory_mb >/dev/null || true
  fi
fi

echo "=== 2. Checking for Legacy Native Vision Service on Port 8050 ==="
for svc in aqs-vision-engine ppc-vision-engine; do
  if systemctl is-active --quiet "${svc}" 2>/dev/null; then
    echo "  Stopping legacy native ${svc} service so Docker pqc-vision owns port 8050..."
    sudo systemctl disable --now "${svc}" || true
  fi
done

echo "=== 3. Detecting Matrix Vision / Balluff SDK & Enabling linux-vision Profile in .env ==="
SDK_DIR="/opt/ImpactAcquire"
if [ -d "/opt/ImpactAcquire/lib/x86_64" ]; then
  SDK_DIR="/opt/ImpactAcquire"
elif [ -d "/opt/mvIMPACT_acquire/lib/x86_64" ]; then
  SDK_DIR="/opt/mvIMPACT_acquire"
fi
echo "  Using host mvBlueFOX SDK path: ${SDK_DIR}"

touch .env
if ! grep -q '^COMPOSE_PROFILES=' .env; then
  echo "COMPOSE_PROFILES=linux-vision" >> .env
  echo "  Added COMPOSE_PROFILES=linux-vision to .env"
fi
if ! grep -q '^MVIMPACT_HOST_DIR=' .env; then
  echo "MVIMPACT_HOST_DIR=${SDK_DIR}" >> .env
  echo "  Added MVIMPACT_HOST_DIR=${SDK_DIR} to .env"
fi

echo "=== 4. Building & Starting Complete AQS-Vision Docker Stack ==="
docker compose --profile linux-vision up -d --build

echo ""
echo "All services started! Check live 4-camera hub status:"
echo "  curl -s http://localhost:8050/api/cameras/live"
echo "  UI: http://localhost:9090"
