"""
media_servers.py - Adaptadores opcionales para servidores multimedia propios y listas autorizadas (FASE 3)
Soporta:
  - Jellyfin (jellyfin_api)
  - Emby (emby_api)
  - Plex Media Server (plex_api)
  - Xtream Codes con credenciales propias del propietario (xtream_api)
  - Listas M3U/M3U8 de Peliculas y Series VOD (m3u_vod)
  - Catalogos JSON personalizados (json_catalog)

Todas las credenciales pertenecen exclusivamente al propietario y se configuran desde /admin
sin necesidad de reinstalar el paquete .wgt en el televisor Samsung.
"""

import hashlib
import json
import os
import re
import time
import xml.etree.ElementTree as ET
from typing import Any, Dict, List
from urllib.parse import quote

import httpx

try:
    from backend import catalog_manager, database as db, source_engine as eng
    from backend.adapters.base import ProviderAdapter
except ImportError:
    import catalog_manager  # type: ignore
    import database as db  # type: ignore
    import source_engine as eng  # type: ignore
    from adapters.base import ProviderAdapter  # type: ignore

EP_PATTERN = re.compile(r"(?:S(\d{1,2})\s*E(\d{1,3})|(\d{1,2})x(\d{1,3})|Temporada\s*(\d{1,2}).*?(?:Ep|Cap)[a-z.]*\s*(\d{1,3}))", re.IGNORECASE)


def _clean_base_url(url: str) -> str:
    return (url or "").strip().rstrip("/")


class _JellyfinEmbyBaseAdapter(ProviderAdapter):
    server_label = "Jellyfin"

    async def sync(self, provider: Dict[str, Any]) -> Dict[str, Any]:
        t0 = time.time()
        pid = provider["id"]
        base_url = _clean_base_url(provider.get("url") or "")
        cfg = provider.get("config") or {}
        api_key = str(cfg.get("api_key") or "").strip()
        user_id = str(cfg.get("user_id") or "").strip()
        language = str(cfg.get("language") or "Latino")
        max_items = max(20, min(int(cfg.get("max_items", 400)), 2000))

        ok_u, err_u = eng.validate_url(base_url, allow_private_lan=True)
        if not ok_u:
            db.mark_provider_sync(pid, "error", err_u)
            return {"ok": False, "error": err_u}
        if not api_key:
            msg = f"Falta api_key del propietario para {self.server_label}"
            db.mark_provider_sync(pid, "error", msg)
            return {"ok": False, "error": msg}

        headers = {"X-Emby-Token": api_key, "Accept": "application/json", "User-Agent": eng.DEFAULT_UA}
        movies_added = 0
        series_added = 0

        async with httpx.AsyncClient(follow_redirects=True, timeout=18.0, verify=False) as client:
            # Autodetectar primer usuario si no se indico user_id
            if not user_id:
                try:
                    ru = await client.get(f"{base_url}/Users", headers=headers)
                    ru.raise_for_status()
                    users = ru.json() or []
                    if users:
                        user_id = str(users[0].get("Id") or "")
                except Exception as exc:
                    err = f"No se pudo conectar a {self.server_label}/Users: {exc}"[:240]
                    db.mark_provider_sync(pid, "error", err)
                    return {"ok": False, "error": err}

            if not user_id:
                err = f"No se encontro user_id en {self.server_label}"
                db.mark_provider_sync(pid, "error", err)
                return {"ok": False, "error": err}

            # 1. Peliculas
            try:
                rm = await client.get(
                    f"{base_url}/Users/{user_id}/Items",
                    params={
                        "IncludeItemTypes": "Movie",
                        "Recursive": "true",
                        "Fields": "Overview,Genres,ProviderIds,RunTimeTicks,CommunityRating",
                        "Limit": str(max_items),
                    },
                    headers=headers,
                )
                rm.raise_for_status()
                for item in (rm.json().get("Items") or []):
                    iid = str(item.get("Id") or "")
                    if not iid:
                        continue
                    title = eng.sanitize_text(str(item.get("Name") or "Pelicula"))
                    year = str(item.get("ProductionYear") or "")
                    tmdb_id = (item.get("ProviderIds") or {}).get("Tmdb")
                    poster = f"{base_url}/Items/{iid}/Images/Primary?maxHeight=600&api_key={quote(api_key)}"
                    backdrop = f"{base_url}/Items/{iid}/Images/Backdrop?maxWidth=1280&api_key={quote(api_key)}"
                    stream_url = f"{base_url}/Videos/{iid}/stream.mp4?static=true&api_key={quote(api_key)}"
                    hls_url = f"{base_url}/Videos/{iid}/master.m3u8?api_key={quote(api_key)}"
                    runtime = int((int(item.get("RunTimeTicks") or 0)) / 600000000)
                    db.upsert_movie(
                        {
                            "id": f"{self.adapter_type}_{iid}",
                            "tmdb_id": tmdb_id,
                            "title": title,
                            "year": year,
                            "runtime_min": runtime,
                            "poster_url": poster,
                            "backdrop_url": backdrop,
                            "synopsis": eng.sanitize_text(str(item.get("Overview") or ""))[:600],
                            "rating": str(item.get("CommunityRating") or ""),
                            "genres": item.get("Genres") or ["Servidor Local"],
                            "languages": [language],
                            "license": f"Biblioteca Personal ({self.server_label})",
                            "is_playable": True,
                            "provider_id": pid,
                        },
                        [
                            {"url": stream_url, "format": "MP4", "lang": language, "server": f"{self.server_label} Direct", "score": 98.0},
                            {"url": hls_url, "format": "HLS", "lang": language, "server": f"{self.server_label} HLS", "score": 94.0},
                        ],
                    )
                    movies_added += 1
            except Exception as exc:
                err = f"Error importando peliculas de {self.server_label}: {exc}"[:240]
                db.mark_provider_sync(pid, "error", err)
                return {"ok": False, "error": err}

            # 2. Series y Episodios
            try:
                rs = await client.get(
                    f"{base_url}/Users/{user_id}/Items",
                    params={
                        "IncludeItemTypes": "Series",
                        "Recursive": "true",
                        "Fields": "Overview,Genres,ProviderIds,CommunityRating",
                        "Limit": str(min(max_items, 200)),
                    },
                    headers=headers,
                )
                if rs.status_code == 200:
                    for show in (rs.json().get("Items") or []):
                        sid = str(show.get("Id") or "")
                        if not sid:
                            continue
                        re_ep = await client.get(
                            f"{base_url}/Shows/{sid}/Episodes",
                            params={"UserId": user_id, "Fields": "Overview"},
                            headers=headers,
                        )
                        seasons_map: Dict[int, List[Dict[str, Any]]] = {}
                        if re_ep.status_code == 200:
                            for ep in (re_ep.json().get("Items") or []):
                                eid = str(ep.get("Id") or "")
                                if not eid:
                                    continue
                                snum = int(ep.get("ParentIndexNumber") or 1)
                                enum = int(ep.get("IndexNumber") or (len(seasons_map.get(snum, [])) + 1))
                                seasons_map.setdefault(snum, []).append(
                                    {
                                        "episode": enum,
                                        "title": eng.sanitize_text(str(ep.get("Name") or f"Episodio {enum}")),
                                        "synopsis": eng.sanitize_text(str(ep.get("Overview") or ""))[:400],
                                        "mirrors": [
                                            {"url": f"{base_url}/Videos/{eid}/stream.mp4?static=true&api_key={quote(api_key)}", "format": "MP4", "lang": language, "server": f"{self.server_label} Direct", "score": 98.0}
                                        ],
                                    }
                                )
                        if not seasons_map:
                            continue
                        genres = show.get("Genres") or ["Series"]
                        is_anime = any("anim" in str(g).lower() for g in genres)
                        db.upsert_series(
                            {
                                "id": f"{self.adapter_type}_ser_{sid}",
                                "tmdb_id": (show.get("ProviderIds") or {}).get("Tmdb"),
                                "title": eng.sanitize_text(str(show.get("Name") or "Serie")),
                                "year": str(show.get("ProductionYear") or ""),
                                "poster_url": f"{base_url}/Items/{sid}/Images/Primary?maxHeight=600&api_key={quote(api_key)}",
                                "backdrop_url": f"{base_url}/Items/{sid}/Images/Backdrop?maxWidth=1280&api_key={quote(api_key)}",
                                "synopsis": eng.sanitize_text(str(show.get("Overview") or ""))[:600],
                                "rating": str(show.get("CommunityRating") or ""),
                                "genres": genres,
                                "languages": [language],
                                "license": f"Biblioteca Personal ({self.server_label})",
                                "is_anime": is_anime,
                                "seasons": [{"season": sn, "episodes": seasons_map[sn]} for sn in sorted(seasons_map.keys())],
                                "provider_id": pid,
                            }
                        )
                        series_added += 1
            except Exception:
                pass

        dur = int((time.time() - t0) * 1000)
        total = movies_added + series_added
        db.mark_provider_sync(pid, "ok", "", items_count=total)
        db.log_sync(f"{self.adapter_type}_sync", "ok", provider_id=pid, processed=total, added=total, duration_ms=dur, message=f"{self.server_label}: {movies_added} peliculas, {series_added} series")
        return {"ok": True, "movies": movies_added, "series": series_added, "added": total, "duration_ms": dur}


class JellyfinAdapter(_JellyfinEmbyBaseAdapter):
    adapter_type = "jellyfin_api"
    server_label = "Jellyfin"


class EmbyAdapter(_JellyfinEmbyBaseAdapter):
    adapter_type = "emby_api"
    server_label = "Emby"


class PlexAdapter(ProviderAdapter):
    adapter_type = "plex_api"

    async def sync(self, provider: Dict[str, Any]) -> Dict[str, Any]:
        t0 = time.time()
        pid = provider["id"]
        base_url = _clean_base_url(provider.get("url") or "")
        cfg = provider.get("config") or {}
        token = str(cfg.get("token") or cfg.get("api_key") or "").strip()
        language = str(cfg.get("language") or "Latino")

        ok_u, err_u = eng.validate_url(base_url, allow_private_lan=True)
        if not ok_u:
            db.mark_provider_sync(pid, "error", err_u)
            return {"ok": False, "error": err_u}
        if not token:
            msg = "Falta X-Plex-Token del propietario para Plex Media Server"
            db.mark_provider_sync(pid, "error", msg)
            return {"ok": False, "error": msg}

        headers = {"X-Plex-Token": token, "Accept": "application/xml", "User-Agent": eng.DEFAULT_UA}
        movies_added = 0

        async with httpx.AsyncClient(follow_redirects=True, timeout=16.0, verify=False) as client:
            try:
                rsec = await client.get(f"{base_url}/library/sections", headers=headers)
                rsec.raise_for_status()
                root = ET.fromstring(rsec.content)
            except Exception as exc:
                err = f"Error conectando a Plex ({base_url}): {exc}"[:240]
                db.mark_provider_sync(pid, "error", err)
                return {"ok": False, "error": err}

            for directory in root.findall("Directory"):
                stype = directory.attrib.get("type") or ""
                skey = directory.attrib.get("key") or ""
                if stype != "movie" or not skey:
                    continue
                try:
                    rit = await client.get(f"{base_url}/library/sections/{skey}/all", headers=headers)
                    rit.raise_for_status()
                    vroot = ET.fromstring(rit.content)
                except Exception:
                    continue

                for vid in vroot.findall("Video")[:400]:
                    rkey = vid.attrib.get("ratingKey") or ""
                    part = vid.find("./Media/Part")
                    pkey = part.attrib.get("key") if part is not None else ""
                    if not rkey or not pkey:
                        continue
                    title = eng.sanitize_text(vid.attrib.get("title") or "Pelicula Plex")
                    year = vid.attrib.get("year") or ""
                    thumb = vid.attrib.get("thumb") or ""
                    art = vid.attrib.get("art") or ""
                    poster = f"{base_url}{thumb}?X-Plex-Token={quote(token)}" if thumb else ""
                    backdrop = f"{base_url}{art}?X-Plex-Token={quote(token)}" if art else poster
                    stream_url = f"{base_url}{pkey}?X-Plex-Token={quote(token)}"
                    db.upsert_movie(
                        {
                            "id": f"plex_{rkey}",
                            "title": title,
                            "year": year,
                            "poster_url": poster,
                            "backdrop_url": backdrop,
                            "synopsis": eng.sanitize_text(vid.attrib.get("summary") or "")[:600],
                            "rating": vid.attrib.get("rating") or "",
                            "genres": ["Plex Local"],
                            "languages": [language],
                            "license": "Biblioteca Personal (Plex Media Server)",
                            "is_playable": True,
                            "provider_id": pid,
                        },
                        [{"url": stream_url, "format": "MP4", "lang": language, "server": "Plex Direct", "score": 97.0}],
                    )
                    movies_added += 1

        dur = int((time.time() - t0) * 1000)
        db.mark_provider_sync(pid, "ok", "", items_count=movies_added)
        db.log_sync("plex_sync", "ok", provider_id=pid, processed=movies_added, added=movies_added, duration_ms=dur, message=f"Plex Local: {movies_added} peliculas")
        return {"ok": True, "added": movies_added, "duration_ms": dur}


class XtreamAdapter(ProviderAdapter):
    adapter_type = "xtream_api"

    async def sync(self, provider: Dict[str, Any]) -> Dict[str, Any]:
        t0 = time.time()
        pid = provider["id"]
        base_url = _clean_base_url(provider.get("url") or "")
        cfg = provider.get("config") or {}
        username = str(cfg.get("username") or "").strip()
        password = str(cfg.get("password") or "").strip()
        language = str(cfg.get("language") or "Latino")

        ok_u, err_u = eng.validate_url(base_url, allow_private_lan=True)
        if not ok_u:
            db.mark_provider_sync(pid, "error", err_u)
            return {"ok": False, "error": err_u}
        if not username or not password:
            msg = "Faltan credenciales username/password del propietario para Xtream Codes"
            db.mark_provider_sync(pid, "error", msg)
            return {"ok": False, "error": msg}

        api = f"{base_url}/player_api.php?username={quote(username)}&password={quote(password)}"
        ch_added = 0
        mov_added = 0

        async with httpx.AsyncClient(follow_redirects=True, timeout=20.0, verify=False) as client:
            try:
                rl = await client.get(f"{api}&action=get_live_streams", headers={"User-Agent": eng.DEFAULT_UA})
                if rl.status_code == 200 and isinstance(rl.json(), list):
                    for item in rl.json()[:600]:
                        sid = item.get("stream_id")
                        name = eng.sanitize_text(str(item.get("name") or ""))
                        if not sid or not name:
                            continue
                        surl = f"{base_url}/live/{quote(username)}/{quote(password)}/{sid}.m3u8"
                        _, added = db.upsert_channel_and_stream(
                            {
                                "display_name": name,
                                "logo_url": str(item.get("stream_icon") or ""),
                                "tvg_id": str(item.get("epg_channel_id") or ""),
                                "country_code": str(cfg.get("country_code") or "INT"),
                                "category_id": "general",
                                "language_code": "spa",
                                "provider_id": pid,
                            },
                            {"url": surl, "format": "HLS", "language": language, "server_name": provider.get("name") or "Xtream", "score": 88.0, "provider_id": pid},
                        )
                        if added:
                            ch_added += 1
            except Exception as exc:
                err = f"Error Xtream Live: {exc}"[:240]
                db.mark_provider_sync(pid, "error", err)
                return {"ok": False, "error": err}

            try:
                rv = await client.get(f"{api}&action=get_vod_streams", headers={"User-Agent": eng.DEFAULT_UA})
                if rv.status_code == 200 and isinstance(rv.json(), list):
                    for item in rv.json()[:400]:
                        sid = item.get("stream_id")
                        name = eng.sanitize_text(str(item.get("name") or ""))
                        ext = str(item.get("container_extension") or "mp4").lstrip(".")
                        if not sid or not name:
                            continue
                        surl = f"{base_url}/movie/{quote(username)}/{quote(password)}/{sid}.{ext}"
                        db.upsert_movie(
                            {
                                "id": f"xt_mov_{sid}",
                                "title": name,
                                "poster_url": str(item.get("stream_icon") or ""),
                                "rating": str(item.get("rating") or ""),
                                "genres": ["Xtream VOD"],
                                "languages": [language],
                                "license": "Suscripcion Autorizada (Xtream)",
                                "is_playable": True,
                                "provider_id": pid,
                            },
                            [{"url": surl, "format": "MP4" if ext == "mp4" else "HLS", "lang": language, "server": "Xtream VOD", "score": 88.0}],
                        )
                        mov_added += 1
            except Exception:
                pass

        dur = int((time.time() - t0) * 1000)
        total = ch_added + mov_added
        db.mark_provider_sync(pid, "ok", "", items_count=total)
        db.log_sync("xtream_sync", "ok", provider_id=pid, processed=total, added=total, duration_ms=dur, message=f"Xtream: {ch_added} canales, {mov_added} peliculas")
        return {"ok": True, "channels": ch_added, "movies": mov_added, "added": total, "duration_ms": dur}


class M3uVodAdapter(ProviderAdapter):
    adapter_type = "m3u_vod"

    async def sync(self, provider: Dict[str, Any]) -> Dict[str, Any]:
        t0 = time.time()
        pid = provider["id"]
        url = (provider.get("url") or "").strip()
        cfg = provider.get("config") or {}
        language = str(cfg.get("language") or "Latino")

        ok_u, err_u = eng.validate_url(url, allow_private_lan=True)
        if not ok_u:
            db.mark_provider_sync(pid, "error", err_u)
            return {"ok": False, "error": err_u}

        try:
            async with httpx.AsyncClient(follow_redirects=True, timeout=20.0, verify=False) as client:
                r = await client.get(url, headers={"User-Agent": eng.DEFAULT_UA})
                r.raise_for_status()
                text = r.text
        except Exception as exc:
            err = f"Error descargando M3U VOD: {exc}"[:240]
            db.mark_provider_sync(pid, "error", err)
            return {"ok": False, "error": err}

        entries = eng.parse_m3u_entries(text)
        mov_count = 0
        series_groups: Dict[str, Dict[str, Any]] = {}

        for e in entries[:800]:
            title = eng.sanitize_text(e.get("title") or "")
            surl = (e.get("url") or "").strip()
            group = eng.sanitize_text(e.get("group") or "VOD")
            logo = e.get("logo") or ""
            if not title or not surl:
                continue
            m = EP_PATTERN.search(title)
            if m:
                snum = int(m.group(1) or m.group(3) or m.group(5) or 1)
                enum = int(m.group(2) or m.group(4) or m.group(6) or 1)
                base_title = EP_PATTERN.sub("", title).strip(" -|:") or title
                key = db.normalize_key(base_title)
                sg = series_groups.setdefault(
                    key,
                    {
                        "id": "m3uvod_ser_" + hashlib.sha1(key.encode("utf-8")).hexdigest()[:14],
                        "title": base_title,
                        "poster_url": logo,
                        "genres": [group],
                        "languages": [language],
                        "is_anime": "anim" in group.lower(),
                        "license": "Lista M3U VOD Autorizada",
                        "provider_id": pid,
                        "seasons_map": {},
                    },
                )
                sg["seasons_map"].setdefault(snum, []).append(
                    {"episode": enum, "title": title, "mirrors": [{"url": surl, "format": eng.detect_stream_format(surl), "lang": language, "server": provider.get("name") or "M3U VOD", "score": 86.0}]}
                )
            else:
                mid = "m3uvod_mov_" + hashlib.sha1(f"{title}|{surl}".encode("utf-8")).hexdigest()[:14]
                db.upsert_movie(
                    {
                        "id": mid,
                        "title": title,
                        "poster_url": logo,
                        "genres": [group],
                        "languages": [language],
                        "license": "Lista M3U VOD Autorizada",
                        "is_playable": True,
                        "provider_id": pid,
                    },
                    [{"url": surl, "format": eng.detect_stream_format(surl), "lang": language, "server": provider.get("name") or "M3U VOD", "score": 86.0}],
                )
                mov_count += 1

        ser_count = 0
        for sg in series_groups.values():
            smap = sg.pop("seasons_map")
            sg["seasons"] = [{"season": sn, "episodes": smap[sn]} for sn in sorted(smap.keys())]
            db.upsert_series(sg)
            ser_count += 1

        dur = int((time.time() - t0) * 1000)
        total = mov_count + ser_count
        db.mark_provider_sync(pid, "ok", "", items_count=total)
        db.log_sync("m3u_vod_sync", "ok", provider_id=pid, processed=len(entries), added=total, duration_ms=dur, message=f"M3U VOD: {mov_count} peliculas, {ser_count} series")
        return {"ok": True, "movies": mov_count, "series": ser_count, "added": total, "duration_ms": dur}


class JsonCatalogAdapter(ProviderAdapter):
    adapter_type = "json_catalog"

    async def sync(self, provider: Dict[str, Any]) -> Dict[str, Any]:
        t0 = time.time()
        pid = provider["id"]
        url = (provider.get("url") or "").strip()

        if url.startswith("local://"):
            cat = catalog_manager.load_catalog()
            db.seed_from_catalog_json(cat)
            total = len(cat.get("movies") or []) + len(cat.get("series") or []) + len(cat.get("anime") or [])
            dur = int((time.time() - t0) * 1000)
            db.mark_provider_sync(pid, "ok", "", items_count=total)
            return {"ok": True, "added": total, "duration_ms": dur}

        ok_u, err_u = eng.validate_url(url, allow_private_lan=True)
        if not ok_u:
            db.mark_provider_sync(pid, "error", err_u)
            return {"ok": False, "error": err_u}

        try:
            async with httpx.AsyncClient(follow_redirects=True, timeout=18.0, verify=False) as client:
                r = await client.get(url, headers={"User-Agent": eng.DEFAULT_UA, "Accept": "application/json"})
                r.raise_for_status()
                payload = r.json()
        except Exception as exc:
            err = f"Error descargando catalogo JSON: {exc}"[:240]
            db.mark_provider_sync(pid, "error", err)
            return {"ok": False, "error": err}

        db.seed_from_catalog_json(payload if isinstance(payload, dict) else {})
        added_ch = 0
        for ch in (payload.get("channels") or []) if isinstance(payload, dict) else []:
            if ch.get("url"):
                _, is_new = db.upsert_channel_and_stream(
                    {"display_name": ch.get("display_name") or ch.get("title") or "Canal", "country_code": ch.get("country_code") or "INT", "category_id": ch.get("category_id") or "general", "logo_url": ch.get("logo_url") or "", "provider_id": pid},
                    {"url": ch["url"], "format": eng.detect_stream_format(ch["url"]), "provider_id": pid, "score": 85.0},
                )
                if is_new:
                    added_ch += 1
        total = added_ch + len((payload.get("movies") or [])) + len((payload.get("series") or [])) if isinstance(payload, dict) else 0
        dur = int((time.time() - t0) * 1000)
        db.mark_provider_sync(pid, "ok", "", items_count=total)
        db.log_sync("json_catalog_sync", "ok", provider_id=pid, processed=total, added=total, duration_ms=dur, message=f"Catalogo JSON: {total} elementos")
        return {"ok": True, "added": total, "duration_ms": dur}
