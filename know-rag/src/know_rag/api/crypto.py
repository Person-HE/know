"""本地密钥加密（阶段 0，app_settings 密钥落盘加密）。

威胁模型：单机桌面应用，密钥与数据同机存放。这里的加密是「静态加密」——
防止他人直接打开 know_v1.db 或 .master_key 之外的地方捡到明文密钥，而非对抗
本机已登录的攻击者（那需要 OS 级凭据保险箱，超出本地文件方案）。

方案：
- 主密钥 32 字节随机，落盘于 kb-data/.master_key（0600，尽力），首次启动生成。
- 密文格式：enc:v1:<base64(nonce12 + ciphertext + tag16)>，前缀用于区分明文/密文，
  读取时非前缀值按「遗留明文」处理（脱敏、不回显，避免误删）。
- 算法 AES-256-GCM（认证加密，密文被篡改会解密失败）。
"""

from __future__ import annotations

import base64
import os
import secrets

from cryptography.hazmat.primitives.ciphers.aead import AESGCM

SECRET_PREFIX = "enc:v1:"
_NONCE_LEN = 12  # GCM 推荐 nonce 长度
_KEY_LEN = 32   # AES-256

# 复用 v1 的 KB_DATA_ROOT 约定（与 know_v1.db 同目录）。延迟导入避免与 v1 循环依赖：
# v1 在模块顶部 import 本模块，本模块仅在运行时取路径，彼时 v1 已完整加载。
def master_key_path() -> str:
    from know_rag.api.v1 import KB_DATA_ROOT

    return str(KB_DATA_ROOT / ".master_key")


def get_master_key() -> bytes:
    """取主密钥：文件存在则读 hex；不存在则生成并落盘（0600 尽力）。"""
    p = master_key_path()
    if os.path.exists(p):
        with open(p, "r", encoding="utf-8") as f:
            hexkey = f.read().strip()
        if hexkey:
            return bytes.fromhex(hexkey)
    # 生成新密钥
    key = secrets.token_bytes(_KEY_LEN)
    try:
        with open(p, "w", encoding="utf-8") as f:
            f.write(key.hex())
        # Windows 下 chmod 仅做尽力限制；真正的隔离靠文件位于用户私有数据目录。
        try:
            os.chmod(p, 0o600)
        except OSError:
            pass
    except OSError as exc:  # 密钥写不出：内存兜底，启动告警（重启后需重新配置密钥）
        import logging
        logging.getLogger("know_rag.crypto").warning("master_key.write_failed path=%s cause=%s", p, exc)
    return key


def encrypt_secret(plaintext: str) -> str:
    """AES-256-GCM 加密，返回带前缀的可存储串。"""
    key = get_master_key()
    aes = AESGCM(key)
    nonce = secrets.token_bytes(_NONCE_LEN)
    ct = aes.encrypt(nonce, plaintext.encode("utf-8"), None)
    blob = base64.b64encode(nonce + ct).decode("ascii")
    return SECRET_PREFIX + blob


def decrypt_secret(token: str) -> str | None:
    """解密 enc:v1: 串；非前缀（遗留明文）或解密失败返回 None。"""
    if not token or not token.startswith(SECRET_PREFIX):
        return None
    try:
        blob = base64.b64decode(token[len(SECRET_PREFIX):])
        nonce, ct = blob[:_NONCE_LEN], blob[_NONCE_LEN:]
        key = get_master_key()
        aes = AESGCM(key)
        pt = aes.decrypt(nonce, ct, None)
        return pt.decode("utf-8")
    except Exception:
        return None
