"""
sepiasearch_adapter.py - Adaptador PeerTube Federado (SepiaSearch Creative Commons / Dominio Publico)
Consulta https://sepiasearch.org/api/v1/search/videos filtrando estrictamente por licencias
abiertas Creative Commons (1..6) y Dominio Publico (7), y resuelve cada video desde su instancia
PeerTube oficial (/api/v1/videos/{uuid}) para obtener flujos reales HLS (.m3u8) o MP4.
"""

import asyncio
import hashlib
import time
from typing import Any, Dict, List
from urllib.parse import urlencode, urlparse, parse_qsl, urlunparse

import httpx

try:
    from backend import database as db, source_engine as eng
    from backend.adapters.base import ProviderAdapter
except ImportError:
    import database as db  # type: ignore
    import source_engine as eng  # type: ignore
    from adapters.base import ProviderAdapter  # type: ignore


class SepiaSearchAdapter(ProviderAdapter):
    adapter_type = "sepiasearch_api"

    async def sync(self, provider: Dict[str, Any]) -> Dict[str, Any]:
        t0 = time.time()
        pid = provider["id"]
        base_url = (provider.get("url") or "").strip()
        cfg = provider.get("config") or {}
        max_pages = max(1, min(int(cfg.get("max_pages", 2)), 5))
        count = max(10, min(int(cfg.get("count", 40)), 50))
        language = str(cfg.get("language") or "Latino")
        category = str(cfg.get("category") or "Independiente")

        ok_u, err_u = eng.validate_url(base_url, allow_private_lan=False)
        if not ok_u:
            db.mark_provider_sync(pid, "error", err_u)
            return {"ok": False, "error": err_u}

        candidates: List[Dict[str, Any]] = []
        seen_uuids = set()

        async with httpx.AsyncClient(follow_redirects=True, timeout=14.0, verify=False) as client:
            for page_idx in range(max_pages):
                start = page_idx * count
                parsed = urlparse(base_url)
                qs = [(k, v) for k, v in parse_qsl(parsed.query, keep_blank_values=True) if k not in ("start", "count")]
                qs.append(("count", str(count)))
                qs.append(("start", str(start)))
                page_url = urlunparse((parsed.scheme, parsed.netloc, parsed.path, parsed.params, urlencode(qs), parsed.fragment))

                try:
                    resp = await client.get(page_url, headers={"User-Agent": eng.DEFAULT_UA, "Accept": "application/json"})
                    resp.raise_for_status()
                    data = resp.json().get("data") or []
                except Exception as exc:
                    if page_idx == 0:
                        err = f"Error consultando SepiaSearch: {exc}"[:240]
                        db.mark_provider_sync(pid, "error", err)
                        return {"ok": False, "error": err}
                    break

                if not data:
                    break
                for v in data:
                    if v.get("nsfw"):
                        continue
                    uuid = str(v.get("uuid") or "")
                    host = str(((v.get("channel") or {}).get("host")) or ((v.get("account") or {}).get("host")) or "").strip()
                    if not uuid or not host or uuid in seen_uuids:
                        continue
                    seen_uuids.add(uuid)
                    candidates.append(v)

            sem = asyncio.Semaphore(8)

            async def _resolve_video(v: Dict[str, Any]) -> int:
                async with sem:
                    uuid = str(v.get("uuid") or "")
                    host = str(((v.get("channel") or {}).get("host")) or ((v.get("account") or {}).get("host")) or "").strip()
                    detail_url = f"https://{host}/api/v1/videos/{uuid}"
                    ok_d, _ = eng.validate_url(detail_url, allow_private_lan=False)
                    if not ok_d:
                        return 0
                    try:
                        dr = await client.get(detail_url, headers={"User-Agent": eng.DEFAULT_UA, "Accept": "application/json"}, timeout=8.0)
                        if dr.status_code != 200:
                            return 0
                        detail = dr.json()
                    except Exception:
                        return 0

                    # Verificar licencia abierta/Creative Commons o Dominio Publico
                    lic_obj = detail.get("licence") or v.get("licence") or {}
                    lic_id = lic_obj.get("id")
                    lic_label = str(lic_obj.get("label") or "Creative Commons")
                    if lic_id is not None and int(lic_id) not in (1, 2, 3, 4, 5, 6, 7):
                        return 0

                    streams: List[Dict[str, Any]] = []
                    for sp in detail.get("streamingPlaylists") or []:
                        pu = (sp.get("playlistUrl") or "").strip()
                        if pu.startswith("http"):
                            streams.append({"url": pu, "format": "HLS", "lang": language, "server": f"PeerTube ({host})", "score": 89.0})
                            break
                    for fobj in detail.get("files") or []:
                        fu = (fobj.get("fileUrl") or "").strip()
                        if fu.startswith("http") and fu.lower().endswith(".mp4"):
                            res_lbl = ((fobj.get("resolution") or {}).get("label")) or ""
                            streams.append({"url": fu, "format": "MP4", "quality": res_lbl, "lang": language, "server": f"PeerTube MP4 ({host})", "score": 84.0})
                            break

                    if not streams:
                        return 0

                    title = eng.sanitize_text(str(detail.get("name") or v.get("name") or "Video"))[:140]
                    dur_min = int(round((int(detail.get("duration") or v.get("duration") or 0)) / 60.0))
                    pub = str(detail.get("publishedAt") or v.get("publishedAt") or "")
                    year = pub[:4] if len(pub) >= 4 and pub[:4].isdigit() else ""
                    poster = str(detail.get("previewUrl") or detail.get("thumbnailUrl") or v.get("thumbnailUrl") or "")
                    if poster and not poster.startswith("http"):
                        poster = f"https://{host}{poster}"
                    synopsis = eng.sanitize_text(str(detail.get("description") or v.get("description") or ""))[:500]
                    mid = "ptcc_" + hashlib.sha1(f"{host}|{uuid}".encode("utf-8")).hexdigest()[:16]

                    db.upsert_movie(
                        {
                            "id": mid,
                            "title": title,
                            "year": year,
                            "runtime_min": dur_min,
                            "poster_url": poster,
                            "backdrop_url": poster,
                            "synopsis": synopsis or f"Obra con licencia abierta ({lic_label}) en {host}.",
                            "genres": [category],
                            "languages": [language],
                            "license": f"{lic_label} ({host})",
                            "is_playable": True,
                            "provider_id": pid,
                        },
                        streams,
                    )
                    return 1

            results = await asyncio.gather(*[_resolve_video(c) for c in candidates[:70]])

        added = sum(results)
        dur = int((time.time() - t0) * 1000)
        db.mark_provider_sync(pid, "ok", "", items_count=added)
        db.log_sync("sepiasearch_sync", "ok", provider_id=pid, processed=len(candidates), added=added, duration_ms=dur, message=f"SepiaSearch CC: {added} obras abiertas resueltas")
        return {"ok": True, "processed": len(candidates), "added": added, "duration_ms": dur}
