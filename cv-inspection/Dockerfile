FROM ubuntu:24.04

ENV DEBIAN_FRONTEND=noninteractive \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PATH="/opt/venv/bin:$PATH"

# Runtime libs for OpenCV, Matrix Vision / Balluff mvBlueFOX USB SDK, and 2D Data Matrix (pylibdmtx)
RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 \
    python3-venv \
    python3-pip \
    libusb-1.0-0 \
    libudev1 \
    libdmtx-dev \
    libgl1 \
    libglib2.0-0 \
    libsm6 \
    libxext6 \
    libgomp1 \
    libexpat1 \
    ca-certificates \
    && rm -rf /var/lib/apt/lists/*

RUN python3 -m venv /opt/venv

ARG TORCH_INDEX_URL=https://download.pytorch.org/whl/cpu
WORKDIR /app

COPY requirements.txt /app/requirements.txt
RUN pip install --upgrade pip && \
    pip install torch torchvision --index-url "${TORCH_INDEX_URL}" && \
    pip install -r /app/requirements.txt

COPY bluefox_camera.py ai_classifier.py model_security.py train_model.py vision_engine.py /app/

RUN mkdir -p /app/models /app/dataset /app/inspection_logs

ENV PORT=8050 \
    VISION_CAMERA_SOURCE=bluefox:auto \
    VISION_BARCODE_MODE=both \
    VISION_CAMERA_SLOTS_FILE=/app/inspection_logs/camera_slots.json \
    MVIMPACT_ACQUIRE_DIR=/opt/ImpactAcquire \
    MVIMPACT_ACQUIRE_DATA_DIR=/opt/ImpactAcquire/data \
    LD_LIBRARY_PATH=/opt/ImpactAcquire/lib/x86_64:/opt/mvIMPACT_acquire/lib/x86_64

EXPOSE 8050

CMD ["python", "-u", "vision_engine.py", "--host", "0.0.0.0", "--port", "8050", "--camera", "bluefox:auto"]
