"""
source_engine.py - Motor Inteligente de Fuentes Multimedia, Seguridad SSRF,
Puntuacion de Estabilidad, Sincronizacion iptv-org / TVmaze / OMDb / Archive /
M3U / JSON y Verificacion por Lotes con Recuperacion Controlada.
"""

import asyncio
import ipaddress
import json
import os
import re
import socket
import time
from typing import Any, Dict, List, Optional, Tuple
from urllib.parse import urlparse

import httpx

try:
    from backend import database as db
except ImportError:
    import database as db  # type: ignore

DEFAULT_UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) "
    "Chrome/124.0.0.0 Safari/537.36"
)

TVMAZE_BASE = "https://api.tvmaze.com"
OMDB_BASE = "https://www.omdbapi.com/"
AMODB_BASE = "https://api.amodb.dev"

RETRY_BACKOFF_SECONDS = [900, 3600, 21600, 43200]  # 15m -> 1h -> 6h -> 12h

CATEGORY_MAP = {
    "sports": "sports",
    "news": "news",
    "entertainment": "entertainment",
    "movies": "movies",
    "series": "series",
    "kids": "kids",
    "music": "music",
    "documentary": "documentary",
    "culture": "culture",
    "education": "education",
    "animation": "animation",
    "classic": "movies",
    "comedy": "entertainment",
    "general": "general",
}


# ---------------------------------------------------------------------------
# SEGURIDAD: Validacion de URLs y proteccion SSRF + Sanitizacion XSS
# ---------------------------------------------------------------------------

def sanitize_text(val: Any, max_len: int = 400) -> str:
    txt = str(val or "")
    txt = re.sub(r"<[^>]+>", " ", txt)
    txt = re.sub(r"\s+", " ", txt).strip()
    return txt[:max_len]


def validate_url(url: str, allow_private_lan: bool = False) -> Tuple[bool, str]:
    """Valida esquema http/https y bloquea direcciones de metadatos/SSRF."""
    clean = (url or "").strip()
    if not clean:
        return False, "URL vacia"
    parsed = urlparse(clean)
    if parsed.scheme not in ("http", "https"):
        return False, "Solo se permiten esquemas http:// o https://"
    host = (parsed.hostname or "").strip().lower()
    if not host:
        return False, "Host invalido"
    if host in ("metadata.google.internal", "169.254.169.254"):
        return False, "Host bloqueado por proteccion SSRF"

    try:
        ip_obj = ipaddress.ip_address(host)
        if ip_obj.is_link_local or ip_obj.is_multicast:
            return False, "Direccion IP no permitida (link-local/multicast)"
        if not allow_private_lan and (ip_obj.is_private or ip_obj.is_loopback):
            return False, "IP privada/loopback bloqueada para importaciones remotas"
    except ValueError:
        if not allow_private_lan and host in ("localhost", "localhost.localdomain"):
            return False, "localhost bloqueado para importaciones remotas"
    return True, clean


# ---------------------------------------------------------------------------
# SISTEMA DE PUNTUACION DE FUENTES (Estabilidad, Latencia, Calidad, Compatibilidad)
# ---------------------------------------------------------------------------

def compute_stream_score(
    fmt: str = "HLS",
    quality: str = "",
    latency_ms: int = 0,
    consecutive_fails: int = 0,
    is_geo_blocked: bool = False,
    provider_priority: int = 70,
) -> float:
    score = float(min(max(provider_priority, 20), 100)) * 0.6  # hasta 60 pts base
    f_up = (fmt or "HLS").upper()
    if f_up in ("HLS", "DASH"):
        score += 18.0
    elif f_up == "MP4":
        score += 14.0
    else:
        score += 6.0

    q_low = (quality or "").lower()
    if "1080" in q_low or "4k" in q_low or "2160" in q_low:
        score += 12.0
    elif "720" in q_low:
        score += 8.0
    elif "480" in q_low or "576" in q_low:
        score += 4.0

    if latency_ms > 0:
        if latency_ms < 600:
            score += 10.0
        elif latency_ms < 1800:
            score += 5.0
        elif latency_ms > 4500:
            score -= 10.0

    if is_geo_blocked:
        score -= 40.0

    if consecutive_fails > 0:
        score -= min(60.0, consecutive_fails * 15.0)

    return round(max(0.0, min(100.0, score)), 2)


INCOMPATIBLE_EXT_RE = re.compile(r"\.(?:flv|wmv|avi|rmvb|ogv|ogg|swf|asf)(?:\?.*)?$", re.IGNORECASE)


def detect_stream_format(url: str) -> str:
    low = (url or "").lower()
    if low.startswith(("rtmp://", "rtsp://", "mms://")) or INCOMPATIBLE_EXT_RE.search(low):
        return "INCOMPATIBLE"
    if ".mpd" in low:
        return "DASH"
    if ".m3u8" in low:
        return "HLS"
    if ".mp4" in low:
        return "MP4"
    return "LIVE"


def is_tizen_compatible_format(fmt: str) -> bool:
    return (fmt or "").upper() in ("HLS", "DASH", "MP4", "LIVE")


# ---------------------------------------------------------------------------
# IMPORTADOR M3U / M3U8 HACIA SQLITE (con deduplicacion y deteccion geo)
# ---------------------------------------------------------------------------

def _extract_attr(line: str, name: str) -> str:
    m = re.search(rf'{name}="([^"]*)"', line, re.IGNORECASE)
    if m:
        return m.group(1).strip()
    m2 = re.search(rf"{name}='([^']*)'", line, re.IGNORECASE)
    return m2.group(1).strip() if m2 else ""


def _map_category_text(group_title: str, title: str) -> str:
    hay = db.normalize_key(f"{group_title} {title}")
    if any(k in hay for k in ("sport", "deport", "futbol", "soccer", "gol", "espn", "tyc")):
        return "sports"
    if any(k in hay for k in ("notic", "news", "info", "cnn", "24h")):
        return "news"
    if any(k in hay for k in ("infantil", "kids", "cartoon", "disney", "nick", "ninos")):
        return "kids"
    if any(k in hay for k in ("music", "mtv", "vh1", "radio", "concert")):
        return "music"
    if any(k in hay for k in ("docum", "history", "natgeo", "discovery", "ciencia")):
        return "documentary"
    if any(k in hay for k in ("educa", "universidad", "escuela")):
        return "education"
    if any(k in hay for k in ("cultur", "arte", "teatro")):
        return "culture"
    if any(k in hay for k in ("cine", "pelicula", "movie", "film")):
        return "movies"
    if any(k in hay for k in ("serie", "novela", "drama")):
        return "series"
    if any(k in hay for k in ("regional", "local", "provincia")):
        return "regional"
    if any(k in hay for k in ("animac", "anime")):
        return "animation"
    return "entertainment"


async def sync_m3u_provider(provider: Dict[str, Any], max_items: int = 500) -> Dict[str, Any]:
    t0 = time.time()
    url = str(provider.get("url") or "").strip()
    ok_url, reason = validate_url(url, allow_private_lan=False)
    if not ok_url:
        db.mark_provider_sync(provider["id"], "error", reason)
        db.log_sync("m3u_sync", "error", provider["id"], message=reason)
        return {"ok": False, "error": reason}

    cfg = provider.get("config") or {}
    forced_country = str(cfg.get("country") or "").upper()
    forced_lang = str(cfg.get("language") or "mul").lower()
    prio = int(provider.get("priority") or 70)

    try:
        async with httpx.AsyncClient(follow_redirects=True, timeout=20.0, verify=False) as client:
            resp = await client.get(url, headers={"User-Agent": DEFAULT_UA})
            resp.raise_for_status()
            text = resp.text
    except Exception as exc:
        err = f"Error descargando M3U: {exc}"
        db.mark_provider_sync(provider["id"], "error", err)
        db.log_sync("m3u_sync", "error", provider["id"], duration_ms=int((time.time() - t0) * 1000), message=err)
        return {"ok": False, "error": err}

    lines = text.splitlines()
    meta: Optional[Dict[str, str]] = None
    processed = 0
    added = 0

    for raw_line in lines:
        line = raw_line.strip()
        if not line:
            continue
        if line.startswith("#EXTINF:"):
            comma = line.rfind(",")
            title = line[comma + 1 :].strip() if comma != -1 else ""
            meta = {
                "title": sanitize_text(title or _extract_attr(line, "tvg-name") or "Canal", 120),
                "logo": _extract_attr(line, "tvg-logo"),
                "tvg_id": _extract_attr(line, "tvg-id"),
                "country": (_extract_attr(line, "tvg-country") or forced_country or "INT").upper()[:3],
                "language": (_extract_attr(line, "tvg-language") or forced_lang or "mul").lower()[:3],
                "group": _extract_attr(line, "group-title") or "General",
            }
        elif not line.startswith("#"):
            if processed >= max_items:
                break
            if not line.startswith(("http://", "https://")):
                meta = None
                continue
            m = meta or {"title": f"Canal {processed + 1}", "logo": "", "tvg_id": "", "country": forced_country or "INT", "language": forced_lang, "group": "General"}
            geo = "geo-blocked" in m["title"].lower() or "geoblocked" in m["title"].lower()
            fmt = detect_stream_format(line)
            if not is_tizen_compatible_format(fmt):
                meta = None
                continue
            qual_match = re.search(r"\b(1080p|720p|576p|480p|360p|4K)\b", m["title"], re.IGNORECASE)
            qual = qual_match.group(1) if qual_match else ""
            cat_id = _map_category_text(m["group"], m["title"])
            score = compute_stream_score(fmt=fmt, quality=qual, is_geo_blocked=geo, provider_priority=prio)
            _, is_new = db.upsert_channel_and_stream(
                {
                    "display_name": re.sub(r"\s*\[[^\]]+\]", "", m["title"]).strip() or m["title"],
                    "tvg_id": m["tvg_id"],
                    "logo_url": m["logo"],
                    "country_code": m["country"],
                    "category_id": cat_id,
                    "language_code": m["language"],
                    "is_247": "24/7" in m["group"].lower() or "24/7" in m["title"].lower(),
                    "provider_id": provider["id"],
                },
                {
                    "url": line,
                    "format": fmt,
                    "quality": qual,
                    "language": "Latino" if m["language"] == "spa" else m["language"],
                    "server_name": provider.get("name", "M3U"),
                    "labels": ["Geo-blocked"] if geo else [],
                    "is_geo_blocked": geo,
                    "score": score,
                    "provider_id": provider["id"],
                },
            )
            processed += 1
            if is_new:
                added += 1
            meta = None

    dur = int((time.time() - t0) * 1000)
    db.mark_provider_sync(provider["id"], "ok", "")
    db.log_sync("m3u_sync", "ok", provider["id"], processed=processed, added=added, duration_ms=dur, message=f"{processed} streams procesados, {added} canales nuevos")
    return {"ok": True, "processed": processed, "added": added, "duration_ms": dur}


# ---------------------------------------------------------------------------
# SINCRONIZACION iptv-org API (channels.json + streams.json) CON PRIORIDAD 21 PAISES
# ---------------------------------------------------------------------------

async def sync_iptv_org_api(provider: Dict[str, Any], target_countries: Optional[List[str]] = None, max_streams: int = 1200) -> Dict[str, Any]:
    t0 = time.time()
    cfg = provider.get("config") or {}
    ch_url = cfg.get("channels_url") or "https://iptv-org.github.io/api/channels.json"
    st_url = cfg.get("streams_url") or "https://iptv-org.github.io/api/streams.json"
    wanted = set(c.upper() for c in (target_countries or [c[0] for c in db.PRIORITY_COUNTRIES if c[0] != "INT"]))

    try:
        async with httpx.AsyncClient(follow_redirects=True, timeout=25.0, verify=True) as client:
            ch_resp, st_resp = await asyncio.gather(
                client.get(ch_url, headers={"User-Agent": DEFAULT_UA}),
                client.get(st_url, headers={"User-Agent": DEFAULT_UA}),
            )
            ch_resp.raise_for_status()
            st_resp.raise_for_status()
            channels_raw = ch_resp.json()
            streams_raw = st_resp.json()
    except Exception as exc:
        err = f"Error consultando iptv-org API: {exc}"
        db.mark_provider_sync(provider["id"], "error", err)
        db.log_sync("iptv_org_api", "error", provider["id"], duration_ms=int((time.time() - t0) * 1000), message=err)
        return {"ok": False, "error": err}

    ch_map: Dict[str, Dict[str, Any]] = {}
    for ch in channels_raw:
        if not isinstance(ch, dict) or ch.get("is_nsfw") or ch.get("closed"):
            continue
        cid = ch.get("id")
        cc = (ch.get("country") or "").upper()
        if cid and (not wanted or cc in wanted):
            ch_map[cid] = ch

    # Ordenar prioridad geografica (Peru #1, Mexico #2, Argentina #3...)
    prio_rank = {c[0]: c[2] for c in db.PRIORITY_COUNTRIES}
    matched_streams = []
    for st in streams_raw:
        if not isinstance(st, dict):
            continue
        cid = st.get("channel")
        u = (st.get("url") or "").strip()
        if not cid or cid not in ch_map or not u.startswith(("http://", "https://")):
            continue
        cc = (ch_map[cid].get("country") or "INT").upper()
        matched_streams.append((prio_rank.get(cc, 99), ch_map[cid], st))

    matched_streams.sort(key=lambda tup: tup[0])

    processed = 0
    added = 0
    for _, ch_meta, st in matched_streams[:max_streams]:
        cats = ch_meta.get("categories") or []
        raw_cat = str(cats[0]).lower() if cats else "general"
        cat_id = CATEGORY_MAP.get(raw_cat, "general")
        labels = st.get("labels") or []
        geo = any("geo" in str(lb).lower() for lb in labels)
        fmt = detect_stream_format(st["url"])
        qual = str(st.get("quality") or "")
        score = compute_stream_score(fmt=fmt, quality=qual, is_geo_blocked=geo, provider_priority=90)
        cc = (ch_meta.get("country") or "INT").upper()
        lang_code = "spa" if cc in ("PE", "MX", "AR", "CO", "CL", "EC", "BO", "VE", "UY", "PY", "ES") else ("por" if cc == "BR" else "eng")

        _, is_new = db.upsert_channel_and_stream(
            {
                "display_name": sanitize_text(ch_meta.get("name") or st.get("title") or "Canal", 120),
                "tvg_id": ch_meta.get("id") or "",
                "logo_url": "",
                "country_code": cc,
                "category_id": cat_id,
                "language_code": lang_code,
                "is_regional": bool(st.get("feed")),
                "is_nsfw": False,
                "provider_id": provider["id"],
            },
            {
                "url": st["url"],
                "format": fmt,
                "quality": qual,
                "language": "Latino" if lang_code == "spa" else lang_code,
                "server_name": "iptv-org API",
                "referrer": str(st.get("referrer") or ""),
                "user_agent": str(st.get("user_agent") or ""),
                "labels": labels,
                "is_geo_blocked": geo,
                "score": score,
                "provider_id": provider["id"],
            },
        )
        processed += 1
        if is_new:
            added += 1

    dur = int((time.time() - t0) * 1000)
    db.mark_provider_sync(provider["id"], "ok", "")
    db.log_sync("iptv_org_api", "ok", provider["id"], processed=processed, added=added, duration_ms=dur, message=f"{processed} streams iptv-org sincronizados ({added} canales nuevos)")
    return {"ok": True, "processed": processed, "added": added, "duration_ms": dur}


# ---------------------------------------------------------------------------
# INTERNET ARCHIVE VOD (PELICULAS Y SERIES CLASICAS DE DOMINIO PUBLICO)
# ---------------------------------------------------------------------------

async def resolve_archive_mp4_files(client: httpx.AsyncClient, identifier: str, max_files: int = 8) -> List[Dict[str, str]]:
    """Resuelve archivos .mp4 reales reproducibles de un item de Internet Archive via /metadata/<id>."""
    from urllib.parse import quote
    try:
        resp = await client.get(f"https://archive.org/metadata/{quote(identifier, safe='')}", headers={"User-Agent": DEFAULT_UA})
        if resp.status_code != 200:
            return []
        data = resp.json()
        files = data.get("files") or []
    except Exception:
        return []

    primary: List[Dict[str, str]] = []
    secondary: List[Dict[str, str]] = []
    for f in files:
        if not isinstance(f, dict):
            continue
        name = str(f.get("name") or "")
        if not name.lower().endswith(".mp4"):
            continue
        encoded_name = quote(name, safe="/")
        url = f"https://archive.org/download/{quote(identifier, safe='')}/{encoded_name}"
        ep_title = re.sub(r"\.ia\.mp4$|\.mp4$|_512kb$", "", os.path.basename(name), flags=re.IGNORECASE).replace("_", " ").strip()
        entry = {"name": ep_title or identifier, "url": url}
        if name.lower().endswith(".ia.mp4") or "_512kb" in name.lower():
            secondary.append(entry)
        else:
            primary.append(entry)
    return (primary + secondary)[:max_files]


async def sync_archive_provider(provider: Dict[str, Any], resolve_streams: bool = True, max_resolve: int = 35) -> Dict[str, Any]:
    t0 = time.time()
    url = str(provider.get("url") or "").strip()
    cfg = provider.get("config") or {}
    section = cfg.get("section", "movies")
    default_lang = cfg.get("language", "Ingles")
    license_lbl = cfg.get("license", "Dominio Publico (Internet Archive)")

    try:
        async with httpx.AsyncClient(follow_redirects=True, timeout=20.0, verify=True) as client:
            resp = await client.get(url, headers={"User-Agent": DEFAULT_UA})
            resp.raise_for_status()
            data = resp.json()

            docs = (data.get("response") or {}).get("docs") or []
            added = 0
            sem = asyncio.Semaphore(8)

            async def process_doc(d: Dict[str, Any]) -> bool:
                ident = str(d.get("identifier") or "").strip()
                if not ident:
                    return False
                title = sanitize_text(d.get("title") or ident, 160)
                raw_desc = d.get("description")
                desc_str = " ".join(raw_desc) if isinstance(raw_desc, list) else str(raw_desc or "")
                desc = sanitize_text(desc_str, 360) or "Obra en dominio publico alojada oficialmente en Internet Archive."
                year = str(d.get("year") or "")[:4]
                poster = f"https://archive.org/services/img/{ident}"
                subj = d.get("subject")
                genres = ["Clasicos", "Dominio Publico"]
                if section == "anime":
                    genres.insert(0, "Animacion")
                if isinstance(subj, list):
                    for s in subj[:2]:
                        stxt = sanitize_text(s, 30)
                        if stxt and stxt not in genres:
                            genres.append(stxt)

                mp4_files: List[Dict[str, str]] = []
                if resolve_streams:
                    async with sem:
                        mp4_files = await resolve_archive_mp4_files(client, ident, max_files=6 if section != "movies" else 2)
                if resolve_streams and not mp4_files:
                    return False

                if section in ("series", "anime"):
                    eps = []
                    for idx_ep, mf in enumerate(mp4_files, start=1):
                        eps.append(
                            {
                                "episode": idx_ep,
                                "title": sanitize_text(mf["name"], 110) or f"Episodio {idx_ep}",
                                "mirrors": [{"server": "Internet Archive (MP4)", "lang": default_lang, "format": "MP4", "url": mf["url"]}],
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
                            "is_playable": len(eps) > 0,
                            "is_anime": section == "anime",
                            "provider_id": provider["id"],
                        }
                    )
                else:
                    mirrors = [{"server": "Internet Archive (MP4)", "lang": default_lang, "format": "MP4", "url": mf["url"]} for mf in mp4_files]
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
                            "is_playable": len(mirrors) > 0,
                            "provider_id": provider["id"],
                        },
                        mirrors,
                    )
                return True

            results = await asyncio.gather(*(process_doc(d) for d in docs[:max_resolve]))
            added = sum(1 for r in results if r)
    except Exception as exc:
        err = f"Error consultando Internet Archive: {exc}"
        db.mark_provider_sync(provider["id"], "error", err)
        db.log_sync("archive_sync", "error", provider["id"], duration_ms=int((time.time() - t0) * 1000), message=err)
        return {"ok": False, "error": err}

    dur = int((time.time() - t0) * 1000)
    db.mark_provider_sync(provider["id"], "ok", "")
    db.log_sync("archive_sync", "ok", provider["id"], processed=len(docs[:max_resolve]), added=added, duration_ms=dur, message=f"{added} titulos con MP4 real verificado en Internet Archive")
    return {"ok": True, "processed": len(docs[:max_resolve]), "added": added, "duration_ms": dur}


# ---------------------------------------------------------------------------
# NASA IMAGE & VIDEO LIBRARY API (DOCUMENTALES HD MP4 H.264 — DOMINIO PUBLICO)
# ---------------------------------------------------------------------------

async def sync_nasa_provider(provider: Dict[str, Any], max_items: int = 20) -> Dict[str, Any]:
    t0 = time.time()
    url = str(provider.get("url") or "").strip()
    cfg = provider.get("config") or {}
    section = cfg.get("section", "movies")
    category = cfg.get("category", "Documentales")
    license_lbl = cfg.get("license", "Dominio Publico (NASA)")
    lang = cfg.get("language", "Ingles")

    try:
        async with httpx.AsyncClient(follow_redirects=True, timeout=18.0, verify=True) as client:
            resp = await client.get(url, headers={"User-Agent": DEFAULT_UA})
            resp.raise_for_status()
            data = resp.json()
            raw_items = ((data.get("collection") or {}).get("items") or [])[:max_items]
            sem = asyncio.Semaphore(6)
            episodes_collected: List[Dict[str, Any]] = []

            async def fetch_asset(entry: Dict[str, Any]) -> Optional[Dict[str, Any]]:
                meta_list = entry.get("data") or []
                if not meta_list or not isinstance(meta_list[0], dict):
                    return None
                info = meta_list[0]
                nasa_id = str(info.get("nasa_id") or "").strip()
                if not nasa_id:
                    return None
                links = entry.get("links") or []
                poster = ""
                for lk in links:
                    if isinstance(lk, dict) and lk.get("rel") == "preview" and lk.get("href"):
                        poster = str(lk["href"])
                        break
                async with sem:
                    try:
                        a_resp = await client.get(f"https://images-api.nasa.gov/asset/{nasa_id}", headers={"User-Agent": DEFAULT_UA})
                        if a_resp.status_code != 200:
                            return None
                        a_items = (a_resp.json().get("collection") or {}).get("items") or []
                    except Exception:
                        return None

                mp4_urls = [str(ai["href"]).replace("http://", "https://") for ai in a_items if isinstance(ai, dict) and str(ai.get("href", "")).lower().endswith(".mp4")]
                if not mp4_urls:
                    return None
                # Preferir ~medium o ~orig (H.264/AAC compatible con Samsung Tizen 3.0)
                mp4_urls.sort(key=lambda u: 0 if "~medium" in u.lower() else (1 if "~mobile" in u.lower() else 2))
                return {
                    "nasa_id": nasa_id,
                    "title": sanitize_text(info.get("title") or nasa_id, 140),
                    "year": str(info.get("date_created") or "")[:4],
                    "synopsis": sanitize_text(info.get("description") or "Documental oficial de NASA en dominio publico.", 340),
                    "poster": poster,
                    "mp4": mp4_urls[0],
                }

            resolved = [r for r in await asyncio.gather(*(fetch_asset(e) for e in raw_items)) if r]
            added = 0
            if section == "series" and resolved:
                for idx_ep, r in enumerate(resolved[:12], start=1):
                    episodes_collected.append(
                        {
                            "episode": idx_ep,
                            "title": r["title"],
                            "synopsis": r["synopsis"],
                            "still_url": r["poster"],
                            "mirrors": [{"server": "NASA Official HD (MP4)", "lang": lang, "format": "MP4", "url": r["mp4"]}],
                        }
                    )
                db.upsert_series(
                    {
                        "id": "nasa_series_missions",
                        "title": "NASA Missions & Space Exploration (HD)",
                        "year": resolved[0]["year"] or "2024",
                        "poster_url": resolved[0]["poster"],
                        "synopsis": "Serie documental oficial de NASA con misiones James Webb, Hubble y Apollo en dominio publico HD.",
                        "genres": ["Documentales", "Ciencia Ficcion"],
                        "languages": [lang],
                        "license": license_lbl,
                        "seasons": [{"season": 1, "episodes": episodes_collected}],
                        "is_playable": True,
                        "is_anime": False,
                        "provider_id": provider["id"],
                    }
                )
                added = 1
            else:
                for r in resolved:
                    db.upsert_movie(
                        {
                            "id": f"nasa_mov_{re.sub(r'[^a-zA-Z0-9_-]', '', r['nasa_id'])[:28]}",
                            "title": r["title"],
                            "year": r["year"],
                            "poster_url": r["poster"],
                            "synopsis": r["synopsis"],
                            "genres": [category, "Dominio Publico"],
                            "languages": [lang],
                            "license": license_lbl,
                            "is_playable": True,
                            "provider_id": provider["id"],
                        },
                        [{"server": "NASA Official HD (MP4)", "lang": lang, "format": "MP4", "url": r["mp4"]}],
                    )
                    added += 1
    except Exception as exc:
        err = f"Error consultando NASA API: {exc}"
        db.mark_provider_sync(provider["id"], "error", err)
        db.log_sync("nasa_sync", "error", provider["id"], duration_ms=int((time.time() - t0) * 1000), message=err)
        return {"ok": False, "error": err}

    dur = int((time.time() - t0) * 1000)
    db.mark_provider_sync(provider["id"], "ok", "")
    db.log_sync("nasa_sync", "ok", provider["id"], processed=len(raw_items), added=added, duration_ms=dur, message=f"{added} documentales/series HD MP4 de NASA sincronizados")
    return {"ok": True, "processed": len(raw_items), "added": added, "duration_ms": dur}


# ---------------------------------------------------------------------------
# TVMAZE (GRATUITO SIN CLAVE) Y OMDB (CLAVE OPCIONAL VIA ENV)
# ---------------------------------------------------------------------------

async def fetch_tvmaze_shows(page: int = 0, query: str = "") -> List[Dict[str, Any]]:
    url = f"{TVMAZE_BASE}/search/shows?q={query}" if query else f"{TVMAZE_BASE}/shows?page={max(0, page)}"
    async with httpx.AsyncClient(follow_redirects=True, timeout=12.0, verify=True) as client:
        resp = await client.get(url, headers={"User-Agent": DEFAULT_UA})
        resp.raise_for_status()
        raw = resp.json()

    shows: List[Dict[str, Any]] = []
    for entry in raw[:40]:
        sh = entry.get("show") if isinstance(entry, dict) and "show" in entry else entry
        if not isinstance(sh, dict) or not sh.get("id"):
            continue
        img = sh.get("image") or {}
        net = sh.get("network") or sh.get("webChannel") or {}
        country_code = ((net.get("country") or {}).get("code") or "").upper()
        rating_avg = (sh.get("rating") or {}).get("average")
        genres = sh.get("genres") or ["Drama"]
        lang = str(sh.get("language") or "English")
        shows.append(
            {
                "id": f"tvmaze_tv_{sh['id']}",
                "tvmaze_id": sh["id"],
                "title": sanitize_text(sh.get("name") or "Serie", 140),
                "year": str(sh.get("premiered") or "")[:4],
                "origin_country": country_code,
                "original_language": lang,
                "synopsis": sanitize_text(sh.get("summary") or "Informacion de serie provista por TVmaze.", 360),
                "poster": img.get("original") or img.get("medium") or "",
                "backdrop": img.get("original") or "",
                "rating": f"{float(rating_avg):.1f}" if rating_avg else "",
                "genres": genres[:4],
                "is_anime": ("Anime" in genres) or (lang.lower() == "japanese" and "Animation" in genres),
                "is_playable": False,
                "catalog_only": True,
                "source": "TVmaze",
            }
        )
    return shows


async def fetch_tvmaze_episodes(tvmaze_id: int) -> Dict[str, Any]:
    async with httpx.AsyncClient(follow_redirects=True, timeout=12.0, verify=True) as client:
        ep_resp, cast_resp = await asyncio.gather(
            client.get(f"{TVMAZE_BASE}/shows/{tvmaze_id}/episodes", headers={"User-Agent": DEFAULT_UA}),
            client.get(f"{TVMAZE_BASE}/shows/{tvmaze_id}/cast", headers={"User-Agent": DEFAULT_UA}),
        )
        ep_resp.raise_for_status()
        raw_eps = ep_resp.json()
        raw_cast = cast_resp.json() if cast_resp.status_code == 200 else []

    seasons_map: Dict[int, List[Dict[str, Any]]] = {}
    for ep in raw_eps:
        snum = int(ep.get("season") or 1)
        enum = int(ep.get("number") or 1)
        img = ep.get("image") or {}
        seasons_map.setdefault(snum, []).append(
            {
                "episode": enum,
                "title": sanitize_text(ep.get("name") or f"Episodio {enum}", 120),
                "synopsis": sanitize_text(ep.get("summary") or "", 260),
                "still_url": img.get("medium") or img.get("original") or "",
                "runtime_min": int(ep.get("runtime") or 0),
                "air_date": str(ep.get("airdate") or ""),
                "is_playable": False,
            }
        )
    cast = [sanitize_text((c.get("person") or {}).get("name") or "", 60) for c in raw_cast[:6] if isinstance(c, dict)]
    cast = [c for c in cast if c]
    return {"seasons": seasons_map, "cast": cast}


async def fetch_omdb_enrichment(title: str, year: str = "", imdb_id: str = "", api_key: str = "") -> Optional[Dict[str, Any]]:
    key = (api_key or os.environ.get("OMDB_API_KEY") or "").strip()
    if not key:
        return None
    params: Dict[str, str] = {"apikey": key, "plot": "short"}
    if imdb_id:
        params["i"] = imdb_id.strip()
    else:
        params["t"] = title.strip()
        if year:
            params["y"] = year.strip()
    try:
        async with httpx.AsyncClient(follow_redirects=True, timeout=10.0, verify=True) as client:
            resp = await client.get(OMDB_BASE, params=params)
            if resp.status_code != 200:
                return None
            data = resp.json()
            if data.get("Response") != "True":
                return None
            runtime_str = str(data.get("Runtime") or "")
            rt_m = re.search(r"(\d+)", runtime_str)
            return {
                "imdb_id": data.get("imdbID") or "",
                "rating": data.get("imdbRating") if data.get("imdbRating") not in (None, "N/A") else "",
                "runtime_min": int(rt_m.group(1)) if rt_m else 0,
                "actors": [a.strip() for a in str(data.get("Actors") or "").split(",") if a.strip() and a.strip() != "N/A"],
                "awards": data.get("Awards") if data.get("Awards") not in (None, "N/A") else "",
                "rated": data.get("Rated") if data.get("Rated") not in (None, "N/A") else "",
            }
    except Exception:
        return None


# ---------------------------------------------------------------------------
# VERIFICACION POR LOTES CON RECUPERACION CONTROLADA (SIN BORRADO PERMANENTE)
# ---------------------------------------------------------------------------

async def run_stream_health_batch(batch_size: int = 40, concurrency: int = 10) -> Dict[str, Any]:
    t0 = time.time()
    now = int(time.time())
    with db._DB_LOCK:
        conn = db.get_conn()
        try:
            rows = conn.execute(
                """
                SELECT id, url, format, quality, is_geo_blocked, fail_count, consecutive_fails
                FROM streams
                WHERE (status = 'active' OR (next_retry_at > 0 AND next_retry_at <= ?))
                ORDER BY last_checked_at ASC
                LIMIT ?
                """,
                (now, min(max(1, batch_size), 80)),
            ).fetchall()
            targets = [dict(r) for r in rows]
        finally:
            conn.close()

    if not targets:
        return {"ok": True, "checked": 0, "alive": 0, "failed": 0}

    sem = asyncio.Semaphore(max(1, min(concurrency, 12)))
    alive = 0
    failed = 0

    async with httpx.AsyncClient(follow_redirects=True, timeout=5.5, verify=False) as client:
        async def probe(st: Dict[str, Any]) -> Tuple[str, bool, int, str]:
            async with sem:
                p0 = time.time()
                try:
                    req = client.build_request("GET", st["url"], headers={"User-Agent": DEFAULT_UA})
                    resp = await client.send(req, stream=True)
                    code = resp.status_code
                    ctype = (resp.headers.get("content-type") or "").lower()
                    await resp.aclose()
                    lat = int((time.time() - p0) * 1000)
                    if 200 <= code < 400 and "text/html" not in ctype:
                        return st["id"], True, lat, ""
                    return st["id"], False, lat, (f"HTTP {code}" if code >= 400 else f"Incompatible content-type: {ctype[:40]}")
                except Exception as exc:
                    return st["id"], False, int((time.time() - p0) * 1000), str(exc)[:180]

        results = await asyncio.gather(*(probe(t) for t in targets))

    by_id = {t["id"]: t for t in targets}
    with db._DB_LOCK:
        conn = db.get_conn()
        try:
            for sid, is_ok, lat_ms, err in results:
                st = by_id[sid]
                if is_ok:
                    alive += 1
                    new_score = compute_stream_score(
                        fmt=st["format"],
                        quality=st["quality"],
                        latency_ms=lat_ms,
                        consecutive_fails=0,
                        is_geo_blocked=bool(st["is_geo_blocked"]),
                    )
                    conn.execute(
                        """
                        UPDATE streams
                        SET status = CASE WHEN is_geo_blocked = 1 THEN 'geo_blocked' ELSE 'active' END,
                            latency_ms = ?, score = ?, consecutive_fails = 0, next_retry_at = 0,
                            last_checked_at = ?, last_error = ''
                        WHERE id = ?
                        """,
                        (lat_ms, new_score, now, sid),
                    )
                else:
                    failed += 1
                    c_fails = int(st["consecutive_fails"] or 0) + 1
                    tot_fails = int(st["fail_count"] or 0) + 1
                    backoff = RETRY_BACKOFF_SECONDS[min(c_fails - 1, len(RETRY_BACKOFF_SECONDS) - 1)]
                    new_status = "degraded" if c_fails == 1 else "offline"
                    new_score = compute_stream_score(
                        fmt=st["format"],
                        quality=st["quality"],
                        latency_ms=lat_ms,
                        consecutive_fails=c_fails,
                        is_geo_blocked=bool(st["is_geo_blocked"]),
                    )
                    conn.execute(
                        """
                        UPDATE streams
                        SET status = ?, latency_ms = ?, score = ?, fail_count = ?, consecutive_fails = ?,
                            next_retry_at = ?, last_checked_at = ?, last_error = ?
                        WHERE id = ?
                        """,
                        (new_status, lat_ms, new_score, tot_fails, c_fails, now + backoff, now, err, sid),
                    )
            conn.commit()
        finally:
            conn.close()

    dur = int((time.time() - t0) * 1000)
    db.log_sync("stream_health", "ok", processed=len(targets), added=alive, failed=failed, duration_ms=dur, message=f"Lote {len(targets)}: {alive} activos, {failed} con fallo temporal (reintento programado)")
    return {"ok": True, "checked": len(targets), "alive": alive, "failed": failed, "duration_ms": dur}
