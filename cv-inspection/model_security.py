"""
PPC / AQS Vision — AES-256-GCM Model Security Vault
====================================================
Protects proprietary trained AI models (.onnx & .pth) on shop-floor client PCs.
- Encrypts trained weights at rest using AES-256-GCM (authenticated encryption).
- Client stations decrypt models strictly in memory (io.BytesIO) — plaintext weights
  are NEVER written to disk on customer PCs.
- Key is loaded from environment variable `VISION_MODEL_KEY` or a restricted local
  keyfile (`models/.vault.key`, chmod 600 on Linux).
"""
from __future__ import annotations

import base64
import hashlib
import os
import secrets
from typing import Optional

from cryptography.hazmat.primitives.ciphers.aead import AESGCM

MAGIC_HEADER = b"PPCV1ENC"  # 8-byte format header
NONCE_LEN = 12


def _derive_key(raw: str) -> bytes:
    return hashlib.sha256(raw.encode("utf-8")).digest()


def get_or_create_vault_key(model_dir: str, create_if_missing: bool = False) -> Optional[bytes]:
    env_key = os.environ.get("VISION_MODEL_KEY", "").strip()
    if env_key:
        return _derive_key(env_key)

    key_path = os.path.join(model_dir, ".vault.key")
    if os.path.isfile(key_path):
        with open(key_path, "r", encoding="utf-8") as f:
            secret = f.read().strip()
        if secret:
            return _derive_key(secret)

    if not create_if_missing:
        return None

    os.makedirs(model_dir, exist_ok=True)
    new_secret = base64.urlsafe_b64encode(secrets.token_bytes(32)).decode("ascii")
    with open(key_path, "w", encoding="utf-8") as f:
        f.write(new_secret)
    try:
        os.chmod(key_path, 0o600)
    except Exception:
        pass
    return _derive_key(new_secret)


def encrypt_file_to_vault(src_path: str, dst_enc_path: str, model_dir: str) -> bool:
    """Encrypt a plaintext model file into an authenticated AES-256-GCM .enc file."""
    if not os.path.isfile(src_path):
        return False
    key = get_or_create_vault_key(model_dir, create_if_missing=True)
    if key is None:
        return False

    with open(src_path, "rb") as f:
        plaintext = f.read()

    nonce = secrets.token_bytes(NONCE_LEN)
    aes = AESGCM(key)
    ciphertext = aes.encrypt(nonce, plaintext, MAGIC_HEADER)

    with open(dst_enc_path, "wb") as f:
        f.write(MAGIC_HEADER + nonce + ciphertext)
    return True


def decrypt_vault_to_bytes(enc_path: str, model_dir: str) -> bytes:
    """Decrypt an AES-256-GCM .enc model file strictly into RAM (never touches disk)."""
    key = get_or_create_vault_key(model_dir, create_if_missing=False)
    if key is None:
        raise RuntimeError(
            "Encrypted model detected but VISION_MODEL_KEY / models/.vault.key is missing."
        )

    with open(enc_path, "rb") as f:
        blob = f.read()

    if len(blob) < len(MAGIC_HEADER) + NONCE_LEN + 16 or not blob.startswith(MAGIC_HEADER):
        raise ValueError("Invalid or corrupted encrypted model vault header.")

    nonce = blob[len(MAGIC_HEADER) : len(MAGIC_HEADER) + NONCE_LEN]
    ciphertext = blob[len(MAGIC_HEADER) + NONCE_LEN :]
    aes = AESGCM(key)
    return aes.decrypt(nonce, ciphertext, MAGIC_HEADER)
