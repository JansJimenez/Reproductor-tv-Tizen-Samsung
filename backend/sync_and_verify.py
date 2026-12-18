"""
sync_and_verify.py - Sincronizacion modular v5.0 y validacion multimedia progresiva
Ejecuta todos los proveedores habilitados mediante backend.adapters.registry
(iptv-org Peru/API/Espanol, M3U.CL Peru, Free-TV, TDTChannels, BuddyChewChew FAST,
Nexonic, FreeCastHub, Internet Archive multipagina, PeerTube REST v1, NASA HD),
preserva el snapshot valido, ejecuta multiples pasadas de validacion multimedia real
(HLS segmentos, DASH MPD, MP4 ftyp, FFprobe si esta disponible) y reporta metricas exactas.
"""

import asyncio
import json
import os
import sys

ROOT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if ROOT_DIR not in sys.path:
    sys.path.insert(0, ROOT_DIR)

from backend import catalog_manager, database as db, media_validator  # noqa: E402
from backend.adapters import registry as adapter_registry  # noqa: E402


async def main() -> None:
    db.init_db()
    db.seed_from_catalog_json(catalog_manager.load_catalog())

    providers = [p for p in db.list_providers() if p.get("enabled")]
    print(f"=== [v5.0] SINCRONIZANDO {len(providers)} PROVEEDORES AUTORIZADOS ===", flush=True)

    sync_results = []
    for p in providers:
        pid = p["id"]
        ptype = p["type"]
        if ptype in ("json_catalog", "tvmaze_api"):
            continue
        print(f"-> [{ptype}] {p['name']} ...", flush=True)
        res = await adapter_registry.sync_provider_with_adapter(p)
        print(f"   Resultado: {res}", flush=True)
        sync_results.append({"id": pid, "name": p["name"], "type": ptype, "result": res})

    snap_ok = db.save_catalog_snapshot()
    print(f"=== SNAPSHOT DE RESPALDO GUARDADO: {snap_ok} ===", flush=True)

    print("=== [v5.0] VALIDACION MULTIMEDIA REAL PROGRESIVA (HLS SEGMENTOS / DASH / MP4) ===", flush=True)
    # 6 pasadas x 60 streams = hasta 360 streams validados profundamente (priorizando VOD + Peru + Live)
    val_passes = []
    for i in range(1, 7):
        res_v = await media_validator.run_progressive_validation(batch_size=60, concurrency=12)
        print(f"   Pasada {i}: {res_v}", flush=True)
        val_passes.append(res_v)
        if res_v.get("checked", 0) == 0:
            break

    report = db.get_inventory_report()
    report["ffprobe_available"] = bool(media_validator.find_ffprobe())
    report["sync_results"] = sync_results
    report["validation_passes"] = val_passes

    out_path = os.path.join(ROOT_DIR, "backend", "v5_sync_report.json")
    with open(out_path, "w", encoding="utf-8") as fh:
        json.dump(report, fh, ensure_ascii=False, indent=2)

    print("\n=== INVENTARIO REAL v5.0 EN SQLITE ===", flush=True)
    print(json.dumps(report["summary"], ensure_ascii=False, indent=2), flush=True)
    print("SPANISH_VOD:", json.dumps(report["spanish_vod"], ensure_ascii=False), flush=True)
    print("VALIDATION_TOTALS:", json.dumps(report["validation_totals"], ensure_ascii=False), flush=True)
    print(f"REPORTE COMPLETO GUARDADO EN: {out_path}", flush=True)


if __name__ == "__main__":
    asyncio.run(main())
