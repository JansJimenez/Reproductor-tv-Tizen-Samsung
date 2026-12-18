"""
archive_adapter.py - Adaptador paginado e incremental para Internet Archive (Dominio Publico)
Sin limite artificial de 30 resultados: pagina multiples paginas y resuelve archivos .mp4 reales.
"""

import asyncio
import os
import re
import time
from typing import Any, Dict, List
from urllib.parse import quote

import httpx

try:
    from backend import database as db, source_engine as eng
    from backend.adapters.base import ProviderAdapter
except ImportError:
    import database as db  # type: ignore
    import source_engine as eng  # type: ignore
    from adapters.base import ProviderAdapter  # type: ignore


class ArchiveAdapter(ProviderAdapter):
    adapter_type = "archive_api"

    async def sync(self, provider: Dict[str, Any]) -> Dict[str, Any]:
        t0 = time.time()
        base_url = str(provider.get("url") or "").strip()
        cfg = provider.get("config") or {}
        section = cfg.get("section", "movies")
        default_lang = cfg.get("language", "Ingles")
        default_cat = cfg.get("category", "Clasicos")
        license_lbl = cfg.get("license", "Dominio Publico (Internet Archive)")
        max_pages = max(1, min(int(cfg.get("max_pages", 3)), 6))
        rows_per_page = max(20, min(int(cfg.get("rows_per_page", 50)), 80))

        total_processed = 0
        total_added = 0
        sem = asyncio.Semaphore(10)

        try:
            async with httpx.AsyncClient(follow_redirects=True, timeout=22.0, verify=True) as client:
                for page in range(1, max_pages + 1):
                    # Construir URL paginada sustituyendo rows y page
                    page_url = re.sub(r"([?&])page=\d+", rf"\1page={page}", base_url)
                    if "page=" not in page_url:
                        page_url += f"&page={page}"
                    page_url = re.sub(r"([?&])rows=\d+", rf"\1rows={rows_per_page}", page_url)

                    resp = await client.get(page_url, headers={"User-Agent": eng.DEFAULT_UA})
                    resp.raise_for_status()
                    docs = (resp.json().get("response") or {}).get("docs") or []
                    if not docs:
                        break
                    total_processed += len(docs)

                    async def process_doc(d: Dict[str, Any]) -> bool:
                        ident = str(d.get("identifier") or "").strip()
                        if not ident:
                            return False
                        title = eng.sanitize_text(d.get("title") or ident, 160)
                        raw_desc = d.get("description")
                        desc_str = " ".join(raw_desc) if isinstance(raw_desc, list) else str(raw_desc or "")
                        desc = eng.sanitize_text(desc_str, 360) or "Obra en dominio publico en Internet Archive."
                        year = str(d.get("year") or "")[:4]
                        poster = f"https://archive.org/services/img/{quote(ident, safe='')}"
                        genres = [default_cat, "Dominio Publico"]
                        subj = d.get("subject")
                        if isinstance(subj, list):
                            for s in subj[:2]:
                                stxt = eng.sanitize_text(s, 28)
                                if stxt and stxt not in genres:
                                    genres.append(stxt)

                        async with sem:
                            mp4_files = await eng.resolve_archive_mp4_files(
                                client, ident, max_files=8 if section in ("series", "anime") else 2
                            )
                        if not mp4_files:
                            return False

                        if section in ("series", "anime"):
                            eps = []
                            for idx_ep, mf in enumerate(mp4_files, start=1):
                                eps.append(
                                    {
                                        "episode": idx_ep,
                                        "title": eng.sanitize_text(mf["name"], 110) or f"Episodio {idx_ep}",
                                        "mirrors": [
                                            {"server": "Internet Archive (MP4)", "lang": default_lang, "format": "MP4", "url": mf["url"]}
                                        ],
                                    }
                                )
                            db.upsert_series(
                                {
                                    "id": f"ia_{section}_{re.sub(r'[^a-zA-Z0-9_-]', '', ident)[:30]}",
                                    "title": title,
                                    "year": year,
                                    "poster_url": poster,
                                    "synopsis": desc,
                                    "genres": genres,
                                    "languages": [default_lang],
                                    "license": license_lbl,
                                    "seasons": [{"season": 1, "episodes": eps}],
                                    "is_playable": True,
                                    "is_anime": section == "anime",
                                    "provider_id": provider["id"],
                                }
                            )
                        else:
                            mirrors = [
                                {"server": "Internet Archive (MP4)", "lang": default_lang, "format": "MP4", "url": mf["url"]}
                                for mf in mp4_files
                            ]
                            db.upsert_movie(
                                {
                                    "id": f"ia_mov_{re.sub(r'[^a-zA-Z0-9_-]', '', ident)[:32]}",
                                    "archive_id": ident,
                                    "title": title,
                                    "year": year,
                                    "poster_url": poster,
                                    "synopsis": desc,
                                    "genres": genres,
                                    "languages": [default_lang],
                                    "license": license_lbl,
                                    "is_playable": True,
                                    "provider_id": provider["id"],
                                },
                                mirrors,
                            )
                        return True

                    page_res = await asyncio.gather(*(process_doc(d) for d in docs))
                    total_added += sum(1 for x in page_res if x)
                    if len(docs) < rows_per_page:
                        break
        except Exception as exc:
            err = f"Error paginando Internet Archive: {exc}"
            db.mark_provider_sync(provider["id"], "error", err)
            db.log_sync("archive_adapter", "error", provider["id"], duration_ms=int((time.time() - t0) * 1000), message=err)
            return {"ok": False, "error": err}

        dur = int((time.time() - t0) * 1000)
        db.mark_provider_sync(provider["id"], "ok", "", items_count=total_added)
        db.log_sync("archive_adapter", "ok", provider["id"], processed=total_processed, added=total_added, duration_ms=dur, message=f"{total_added} titulos reproducibles MP4 ({max_pages} pag.)")
        return {"ok": True, "processed": total_processed, "added": total_added, "duration_ms": dur}
