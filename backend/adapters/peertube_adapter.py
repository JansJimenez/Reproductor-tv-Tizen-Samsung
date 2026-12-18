"""
peertube_adapter.py - Adaptador REST v1 para instancias abiertas de PeerTube
Obtiene peliculas independientes, documentales y contenido cultural en espanol e internacional
con licencias abiertas (Creative Commons) y streams HLS (.m3u8) / MP4 reales compatibles con Tizen 3.0.
"""

import asyncio
import re
import time
from typing import Any, Dict, List
from urllib.parse import urljoin

import httpx

try:
    from backend import database as db, source_engine as eng
    from backend.adapters.base import ProviderAdapter
except ImportError:
    import database as db  # type: ignore
    import source_engine as eng  # type: ignore
    from adapters.base import ProviderAdapter  # type: ignore


class PeerTubeAdapter(ProviderAdapter):
    adapter_type = "peertube_api"

    async def sync(self, provider: Dict[str, Any]) -> Dict[str, Any]:
        t0 = time.time()
        base_api = str(provider.get("url") or "").strip().rstrip("/")
        cfg = provider.get("config") or {}
        default_lang = cfg.get("language", "Latino")
        default_cat = cfg.get("category", "Documentales")
        min_duration = int(cfg.get("min_duration_sec", 480))  # Min 8 min (cortos/documentales/peliculas reales)
        count = min(max(10, int(cfg.get("count", 40))), 60)
        license_lbl = cfg.get("license", "Licencia Abierta (PeerTube)")

        ok_u, err_u = eng.validate_url(base_api, allow_private_lan=False)
        if not ok_u:
            db.mark_provider_sync(provider["id"], "error", err_u)
            return {"ok": False, "error": err_u}

        # Extraer origen del servidor PeerTube
        origin_m = re.match(r"^(https?://[^/]+)", base_api)
        origin = origin_m.group(1) if origin_m else ""

        added = 0
        processed = 0
        sem = asyncio.Semaphore(8)

        try:
            async with httpx.AsyncClient(follow_redirects=True, timeout=16.0, verify=True) as client:
                list_url = f"{base_api}?count={count}&sort=-views&isLocal=true"
                if cfg.get("search"):
                    list_url += f"&search={cfg['search']}"
                resp = await client.get(list_url, headers={"User-Agent": eng.DEFAULT_UA})
                resp.raise_for_status()
                raw_list = resp.json().get("data") or []
                processed = len(raw_list)

                async def fetch_detail(v: Dict[str, Any]) -> bool:
                    uuid = str(v.get("uuid") or "").strip()
                    dur_s = int(v.get("duration") or 0)
                    if not uuid or dur_s < min_duration:
                        return False
                    async with sem:
                        try:
                            d_resp = await client.get(f"{origin}/api/v1/videos/{uuid}", headers={"User-Agent": eng.DEFAULT_UA})
                            if d_resp.status_code != 200:
                                return False
                            detail = d_resp.json()
                        except Exception:
                            return False

                    mirrors: List[Dict[str, Any]] = []
                    for sp in detail.get("streamingPlaylists") or []:
                        pl_url = str(sp.get("playlistUrl") or "").strip()
                        if pl_url.startswith(("http://", "https://")):
                            mirrors.append({"server": "PeerTube HLS", "lang": default_lang, "format": "HLS", "url": pl_url, "score": 88.0})
                        for f in sp.get("files") or []:
                            fu = str(f.get("fileUrl") or "").strip()
                            if fu.lower().endswith(".mp4"):
                                res_lbl = str((f.get("resolution") or {}).get("label") or "")
                                mirrors.append({"server": f"PeerTube MP4 {res_lbl}".strip(), "lang": default_lang, "format": "MP4", "quality": res_lbl, "url": fu, "score": 85.0})
                                break
                    for f in detail.get("files") or []:
                        fu = str(f.get("fileUrl") or "").strip()
                        if fu.lower().endswith(".mp4"):
                            res_lbl = str((f.get("resolution") or {}).get("label") or "")
                            mirrors.append({"server": f"PeerTube MP4 {res_lbl}".strip(), "lang": default_lang, "format": "MP4", "quality": res_lbl, "url": fu, "score": 84.0})
                            break

                    if not mirrors:
                        return False

                    thumb = str(detail.get("previewPath") or detail.get("thumbnailPath") or "")
                    poster = urljoin(origin + "/", thumb) if thumb else ""
                    v_lang_label = str((detail.get("language") or {}).get("label") or default_lang)
                    if "spanish" in v_lang_label.lower() or "espanol" in v_lang_label.lower() or "español" in v_lang_label.lower():
                        v_lang_label = "Latino"
                    cat_label = str((detail.get("category") or {}).get("label") or default_cat)
                    lic_name = str((detail.get("licence") or {}).get("label") or license_lbl)

                    db.upsert_movie(
                        {
                            "id": f"pt_{uuid[:20]}",
                            "title": eng.sanitize_text(detail.get("name") or "Video Independiente", 150),
                            "year": str(detail.get("publishedAt") or "")[:4],
                            "runtime_min": max(1, dur_s // 60),
                            "poster_url": poster,
                            "backdrop_url": poster,
                            "synopsis": eng.sanitize_text(detail.get("description") or f"Obra independiente con licencia {lic_name}.", 340),
                            "genres": [cat_label, "Independiente"],
                            "languages": [v_lang_label],
                            "license": lic_name,
                            "is_playable": True,
                            "provider_id": provider["id"],
                        },
                        mirrors[:3],
                    )
                    return True

                results = await asyncio.gather(*(fetch_detail(v) for v in raw_list))
                added = sum(1 for r in results if r)
        except Exception as exc:
            err = f"Error consultando PeerTube ({base_api}): {exc}"
            db.mark_provider_sync(provider["id"], "error", err)
            db.log_sync("peertube_adapter", "error", provider["id"], duration_ms=int((time.time() - t0) * 1000), message=err)
            return {"ok": False, "error": err}

        dur = int((time.time() - t0) * 1000)
        db.mark_provider_sync(provider["id"], "ok", "", items_count=added)
        db.log_sync("peertube_adapter", "ok", provider["id"], processed=processed, added=added, duration_ms=dur, message=f"{added} obras PeerTube HLS/MP4 sincronizadas")
        return {"ok": True, "processed": processed, "added": added, "duration_ms": dur}
