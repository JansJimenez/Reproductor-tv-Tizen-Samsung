import argparse
import hashlib
import json
import os
import sys
from datetime import datetime, timezone

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
sys.path.insert(0, os.path.join(ROOT, "scripts"))
import sign_ota_manifest as signer  # noqa: E402

JS_MODULES = [
    "js/config.js",
    "js/storage.js",
    "js/parser.js",
    "js/metadata.js",
    "js/remote.js",
    "js/player.js",
    "js/ui.js",
    "js/updater.js",
    "js/app.js",
]


def sha256_text(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def build_bundle(content_version: str, wgt_version: str, out_path: str, include_catalog: bool = True, visual_tag: str = "") -> dict:
    css_path = os.path.join(ROOT, "css", "styles.css")
    css_code = open(css_path, "r", encoding="utf-8").read()
    html_patches = {}
    # Compatibilidad OTA desde WGT v10.3.1: inyectar el menu lateral actualizado (Novelas, Deportes, +18)
    idx_path = os.path.join(ROOT, "index.html")
    if os.path.exists(idx_path):
        import re as _re
        idx_html = open(idx_path, "r", encoding="utf-8").read()
        m_nav = _re.search(r'<nav[^>]*id="sidebar-nav"[^>]*>([\s\S]*?)</nav>', idx_html, _re.I)
        if m_nav:
            html_patches["sidebar-nav"] = m_nav.group(1).strip()
    if visual_tag:
        css_code += (
            "\n/* OTA Visual Marker: " + visual_tag + " */\n"
            ".creator-credit {\n"
            "    border: 1px solid rgba(229, 9, 20, 0.78);\n"
            "    -webkit-box-shadow: 0 0 14px rgba(229, 9, 20, 0.42);\n"
            "    box-shadow: 0 0 14px rgba(229, 9, 20, 0.42);\n"
            "    color: #FFFFFF;\n"
            "}\n"
            ".sidebar-version-pill {\n"
            "    border: 1px solid rgba(229, 9, 20, 0.65);\n"
            "    background-color: rgba(229, 9, 20, 0.16);\n"
            "}\n"
        )
        html_patches["sidebar-version-txt"] = "v" + wgt_version + " · OTA " + visual_tag

    js_map = {}
    providers_path = os.path.join(ROOT, "js", "providers.js")
    providers_code = open(providers_path, "r", encoding="utf-8").read() if os.path.exists(providers_path) else ""
    for rel in JS_MODULES:
        full = os.path.join(ROOT, rel.replace("/", os.sep))
        code = open(full, "r", encoding="utf-8").read()
        # Compatibilidad OTA con WGT base v10.3.1: inyectar providers.js al inicio de parser.js
        if rel == "js/parser.js" and providers_code:
            code = providers_code + "\n" + code
        js_map[rel] = {
            "sha256": sha256_text(code),
            "bytes": len(code.encode("utf-8")),
            "code": code,
        }

    catalog_data = None
    if include_catalog:
        cat_path = os.path.join(ROOT, "data", "autonomous_catalog.json")
        if os.path.exists(cat_path):
            catalog_data = json.load(open(cat_path, "r", encoding="utf-8"))

    bundle = {
        "schema": "tizenstream-ota-ab-v1",
        "version": content_version,
        "content_version": content_version,
        "min_wgt_version": "10.3.0",
        "built_at": datetime.now(timezone.utc).isoformat(),
        "css": {
            "sha256": sha256_text(css_code),
            "bytes": len(css_code.encode("utf-8")),
            "code": css_code,
        },
        "js": js_map,
        "html_patches": html_patches,
        "assets": {},
        "config": {
            "otaContentVersion": content_version,
            "wgtTargetVersion": wgt_version,
        },
        "catalog": catalog_data,
    }

    os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(bundle, f, ensure_ascii=False, separators=(",", ":"))
    return bundle


def main():
    ap = argparse.ArgumentParser(description="Construye ota/ota_bundle.json (HTML/CSS/JS/Catalogo) y firma version.json con RSA-2048")
    ap.add_argument("--content-version", default="2026.12.18.1")
    ap.add_argument("--wgt-version", default="10.3.0")
    ap.add_argument("--min-wgt-version", default="10.3.0")
    ap.add_argument("--repo", default="JansJimenez/Reproductor-tv-Tizen-Samsung")
    ap.add_argument("--visual-tag", default="")
    ap.add_argument("--out-bundle", default=os.path.join(ROOT, "ota", "ota_bundle.json"))
    ap.add_argument("--out-manifest", default=os.path.join(ROOT, "version.json"))
    args = ap.parse_args()

    build_bundle(args.content_version, args.wgt_version, args.out_bundle, include_catalog=True, visual_tag=args.visual_tag)
    size_kb = round(os.path.getsize(args.out_bundle) / 1024.0, 1)
    print(f"[OK] Bundle A/B generado: {args.out_bundle} ({size_kb} KB, {len(JS_MODULES)} modulos JS + CSS + Catalogo)")

    # Firmar version.json con RSA-2048 apuntando al bundle A/B
    sys.argv = [
        "sign_ota_manifest.py",
        "--payload", args.out_bundle,
        "--output", args.out_manifest,
        "--wgt-version", args.wgt_version,
        "--content-version", args.content_version,
        "--min-wgt-version", args.min_wgt_version,
        "--update-type", "ota_ab_bundle",
        "--download-path", "ota/ota_bundle.json",
        "--repo", args.repo,
    ]
    signer.main()


if __name__ == "__main__":
    main()
