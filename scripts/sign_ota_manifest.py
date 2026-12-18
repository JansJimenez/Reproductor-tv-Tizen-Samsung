import argparse
import hashlib
import json
import os
import shutil
import subprocess
import tempfile
from datetime import datetime, timezone

DEFAULT_PRIVATE_KEY = r"C:\Users\jans7\.tizenstream_ota_keys\ota_private_rsa2048.pem"
DEFAULT_PUBLIC_KEY = r"C:\Users\jans7\.tizenstream_ota_keys\ota_public_rsa2048.pem"
KEY_ID = "tizenstream-rsa2048-v1"
ALG = "RSASSA-PKCS1-v1_5-SHA256"


def find_openssl() -> str:
    found = shutil.which("openssl")
    if found:
        return found
    for cand in (
        r"C:\Program Files\Git\usr\bin\openssl.exe",
        r"C:\tizen-studio\tools\openssl\openssl.exe",
    ):
        if os.path.exists(cand):
            return cand
    raise RuntimeError("OpenSSL no encontrado en PATH ni en rutas estandar.")


def build_canonical_message(manifest: dict) -> bytes:
    """Cadena canonica deterministica cubierta por la firma RSA-2048."""
    key_id = str((manifest.get("signature") or {}).get("key_id") or KEY_ID)
    parts = [
        key_id,
        str(manifest.get("content_version") or manifest.get("version") or ""),
        str(manifest.get("wgt_version") or ""),
        str(manifest.get("min_compatible_version") or ""),
        str(manifest.get("update_type") or "ota_content"),
        str(manifest.get("sha256") or "").lower(),
        str(int(manifest.get("download_size_bytes") or 0)),
    ]
    return "|".join(parts).encode("utf-8")


def sign_rsa_pkcs1v15_sha256(message: bytes, private_key_path: str) -> str:
    ossl = find_openssl()
    with tempfile.NamedTemporaryFile(delete=False) as msg_f:
        msg_f.write(message)
        msg_path = msg_f.name
    sig_path = msg_path + ".sig"
    try:
        subprocess.run(
            [ossl, "dgst", "-sha256", "-sign", private_key_path, "-out", sig_path, msg_path],
            check=True,
            capture_output=True,
        )
        sig_bytes = open(sig_path, "rb").read()
        if len(sig_bytes) != 256:
            raise RuntimeError(f"Firma RSA inesperada: {len(sig_bytes)} bytes (se esperaban 256)")
        return sig_bytes.hex()
    finally:
        for p in (msg_path, sig_path):
            try:
                os.remove(p)
            except OSError:
                pass


def verify_rsa_pkcs1v15_sha256(message: bytes, sig_hex: str, public_key_path: str) -> bool:
    ossl = find_openssl()
    with tempfile.NamedTemporaryFile(delete=False) as msg_f:
        msg_f.write(message)
        msg_path = msg_f.name
    sig_path = msg_path + ".sig"
    try:
        open(sig_path, "wb").write(bytes.fromhex(sig_hex))
        res = subprocess.run(
            [ossl, "dgst", "-sha256", "-verify", public_key_path, "-signature", sig_path, msg_path],
            capture_output=True,
            text=True,
        )
        return res.returncode == 0 and "Verified OK" in (res.stdout or "")
    finally:
        for p in (msg_path, sig_path):
            try:
                os.remove(p)
            except OSError:
                pass


def main():
    ap = argparse.ArgumentParser(description="Firma version.json con RSA-2048 PKCS#1 v1.5 + SHA-256")
    ap.add_argument("--payload", default="data/autonomous_catalog.json")
    ap.add_argument("--output", default="version.json")
    ap.add_argument("--wgt-version", default="10.2.0")
    ap.add_argument("--content-version", default="2026.12.18.1")
    ap.add_argument("--min-wgt-version", default="10.3.0")
    ap.add_argument("--update-type", default="ota_ab_bundle")
    ap.add_argument("--download-path", default="ota/ota_bundle.json")
    ap.add_argument("--repo", default="JansJimenez/Reproductor-tv-Tizen-Samsung")
    ap.add_argument("--private-key", default=os.environ.get("OTA_RSA_PRIVATE_KEY_PATH", DEFAULT_PRIVATE_KEY))
    ap.add_argument("--public-key", default=DEFAULT_PUBLIC_KEY)
    args = ap.parse_args()

    temp_priv = None
    priv_path = args.private_key
    env_pem = os.environ.get("OTA_RSA_PRIVATE_KEY_PEM", "").strip()
    if env_pem:
        tf = tempfile.NamedTemporaryFile(delete=False, mode="w", encoding="utf-8")
        tf.write(env_pem)
        tf.close()
        priv_path = tf.name
        temp_priv = tf.name

    if not os.path.exists(priv_path):
        raise SystemExit(f"[ERROR] Clave privada RSA no encontrada fuera del repositorio: {priv_path}")

    try:
        raw = open(args.payload, "rb").read()
        sha = hashlib.sha256(raw).hexdigest()
        size_bytes = len(raw)

        manifest = {
            "version": args.content_version,
            "content_version": args.content_version,
            "wgt_version": args.wgt_version,
            "min_compatible_version": args.min_wgt_version,
            "release_date": datetime.now(timezone.utc).strftime("%Y-%m-%d"),
            "update_type": args.update_type,
            "changelog": [
                "Arquitectura Bootstrap Loader permanente con doble ranura A/B y rollback automatico anti-brick.",
                "Actualizacion remota OTA de HTML, CSS, JavaScript ES5, diseno, recursos, configuracion y catalogo.",
                "Firma criptografica asimetrica real RSA-2048 (RSASSA-PKCS1-v1_5-SHA256) verificada con clave publica confiable.",
                "Separacion independiente entre version base del paquete WGT y version del contenido/codigo OTA."
            ],
            "download_url": f"https://raw.githubusercontent.com/{args.repo}/main/{args.download_path}",
            "download_size_bytes": size_bytes,
            "sha256": sha,
            "signature": {
                "algorithm": ALG,
                "key_id": KEY_ID,
                "value": ""
            },
            "components": {
                "catalog": {"enabled": True, "type": "autonomous_catalog_json"},
                "config": {"enabled": True, "overrides": {}},
                "css": {"enabled": True, "override_css": ""},
                "translations": {"enabled": True, "locale": "es-MX", "overrides": {}}
            },
            "wgt_release": {
                "latest_wgt_version": args.wgt_version,
                "requires_sdb": True,
                "note": "En Samsung Tizen 3.0 el contenido OTA se actualiza sobre HTTPS (TLS 1.2 + CORS) de forma independiente al paquete base .wgt, el cual requiere instalacion autorizada via SDB/Tizen CLI."
            }
        }

        canonical = build_canonical_message(manifest)
        sig_hex = sign_rsa_pkcs1v15_sha256(canonical, priv_path)
        manifest["signature"]["value"] = sig_hex

        if os.path.exists(args.public_key):
            if not verify_rsa_pkcs1v15_sha256(canonical, sig_hex, args.public_key):
                raise SystemExit("[ERROR] La verificacion OpenSSL de la firma RSA-2048 fallo.")

        with open(args.output, "w", encoding="utf-8") as f:
            json.dump(manifest, f, ensure_ascii=False, indent=2)
        print(f"[OK] version.json firmado con {ALG} | content_version={args.content_version} | wgt_version={args.wgt_version} | size={size_bytes} | sha256={sha}")
    finally:
        if temp_priv:
            try:
                os.remove(temp_priv)
            except OSError:
                pass


if __name__ == "__main__":
    main()
