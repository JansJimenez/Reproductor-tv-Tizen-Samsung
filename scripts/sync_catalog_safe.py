"""
sync_catalog_safe.py - Sincronizacion segura de catalogo con respaldo previo,
comparacion cuantitativa y rollback automatico si el catalogo nuevo es inferior
o contiene registros desactivados.
"""

import json
import os
import shutil
import time
from typing import Any, Dict

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CATALOG_PATH = os.path.join(ROOT, "data", "autonomous_catalog.json")
BACKUP_DIR = os.path.join(os.path.expanduser("~"), ".tizenstream_ota_keys", "catalog_snapshots")


def _count_playable(cat: Dict[str, Any]) -> Dict[str, int]:
    chs = [c for c in (cat.get("channels") or []) if isinstance(c, dict) and c.get("url")]
    mvs = [m for m in (cat.get("movies") or []) if isinstance(m, dict) and (m.get("mirrors") or m.get("url"))]
    srs = [s for s in (cat.get("series") or []) if isinstance(s, dict) and s.get("seasons")]
    ani = [a for a in (cat.get("anime") or []) if isinstance(a, dict) and a.get("seasons")]
    return {
        "channels": len(chs),
        "movies": len(mvs),
        "series": len(srs),
        "anime": len(ani),
        "total": len(chs) + len(mvs) + len(srs) + len(ani),
    }


def create_snapshot(label: str = "auto") -> str:
    os.makedirs(BACKUP_DIR, exist_ok=True)
    ts = time.strftime("%Y%m%d_%H%M%S")
    dst = os.path.join(BACKUP_DIR, f"autonomous_catalog_{label}_{ts}.json")
    if os.path.exists(CATALOG_PATH):
        shutil.copy2(CATALOG_PATH, dst)
    return dst


def safe_replace_catalog(candidate_cat: Dict[str, Any], min_ratio: float = 0.85) -> Dict[str, Any]:
    """Compara el catalogo candidato contra el actual y hace rollback automatico si es inferior."""
    snap_path = create_snapshot("pre_replace")
    current_cat = json.load(open(CATALOG_PATH, encoding="utf-8")) if os.path.exists(CATALOG_PATH) else {}
    cur_stats = _count_playable(current_cat)
    new_stats = _count_playable(candidate_cat)

    if new_stats["total"] < int(cur_stats["total"] * min_ratio) or new_stats["total"] == 0:
        # Rollback automatico: conservar catalogo funcional existente
        if os.path.exists(snap_path):
            shutil.copy2(snap_path, CATALOG_PATH)
        return {
            "replaced": False,
            "rolled_back": True,
            "reason": "Catalogo candidato inferior o sin fuentes reproducibles; se conservo el catalogo funcional existente.",
            "previous": cur_stats,
            "candidate": new_stats,
            "snapshot": snap_path,
        }

    with open(CATALOG_PATH, "w", encoding="utf-8") as fh:
        json.dump(candidate_cat, fh, ensure_ascii=False, separators=(",", ":"))
    return {
        "replaced": True,
        "rolled_back": False,
        "previous": cur_stats,
        "applied": new_stats,
        "snapshot": snap_path,
    }


if __name__ == "__main__":
    snap = create_snapshot("manual")
    cur = json.load(open(CATALOG_PATH, encoding="utf-8"))
    print("SNAPSHOT_CREATED:", snap, "STATS:", _count_playable(cur))
