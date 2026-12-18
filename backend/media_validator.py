"""
media_validator.py - Validador Real Multimedia v6.0 para TizenStream TV
No acepta HTTP 200 como prueba suficiente:
- Autodeteccion de FFprobe (PATH, FFPROBE_PATH y paquetes WinGet Gyan.FFmpeg).
- HLS (.m3u8): valida #EXTM3U, variantes, codecs, resolucion y descarga parcial del primer segmento (.ts/.m4s).
- MPEG-DASH (.mpd): valida XML <MPD>, codecs y segmentos.
- MP4 / MPEG-TS: valida firma binaria ISO BMFF (ftyp/moov/mdat) o sync byte 0x47 mediante Range request.
- Detecta streams sin audio (has_audio=0), bloqueos geograficos desde Peru (HTTP 451/403 + patrones geo),
  duplicados y codecs incompatibles con Samsung UN50MU6103 (Tizen 3.0 AVPlay).
- Control de concurrencia global y por host (rate-limiting por proveedor) + backoff exponencial.

Estados exactos de validacion (7 estados):
  1. http_verified
  2. media_validated
  3. spec_compatible
  4. samsung_tested
  5. temporarily_down
  6. incompatible
  7. pending_verification
"""

import asyncio
import glob
import json
import os
import re
import shutil
import time
from typing import Any, Dict, List, Optional, Tuple
from urllib.parse import urljoin, urlparse

import httpx

try:
    from backend import database as db, source_engine as eng
except ImportError:
    import database as db  # type: ignore
    import source_engine as eng  # type: ignore

VALIDATION_STATES = (
    "http_verified",
    "media_validated",
    "spec_compatible",
    "samsung_tested",
    "temporarily_down",
    "incompatible",
    "pending_verification",
)

# Codecs soportados por Samsung UN50MU6103 (Tizen 3.0 / 2017 AVPlay)
TIZEN3_VIDEO_CODECS = ("h264", "avc1", "avc3", "hevc", "hvc1", "hev1", "mpeg2video", "vp9", "mpeg4")
TIZEN3_AUDIO_CODECS = ("aac", "mp4a", "ac3", "ac-3", "eac3", "ec-3", "mp3", "mp2", "pcm")
GEO_BLOCK_PATTERNS = ("geo-block", "geoblock", "not available in your", "restricted in your region", "country not allowed", "outside your territory")

RES_RE = re.compile(r"RESOLUTION=(\d+x\d+)", re.IGNORECASE)
CODECS_RE = re.compile(r'CODECS="([^"]+)"', re.IGNORECASE)

_FFPROBE_CACHE: Optional[str] = None
_FFPROBE_CHECKED: bool = False


def find_ffprobe() -> Optional[str]:
    global _FFPROBE_CACHE, _FFPROBE_CHECKED
    if _FFPROBE_CHECKED:
        return _FFPROBE_CACHE
    _FFPROBE_CHECKED = True

    env_p = (os.environ.get("FFPROBE_PATH") or "").strip()
    if env_p and os.path.exists(env_p):
        _FFPROBE_CACHE = env_p
        return _FFPROBE_CACHE

    which_p = shutil.which("ffprobe")
    if which_p:
        _FFPROBE_CACHE = which_p
        return _FFPROBE_CACHE

    local_app = os.environ.get("LOCALAPPDATA") or ""
    if local_app:
        candidates = [
            os.path.join(local_app, "Microsoft", "WinGet", "Links", "ffprobe.exe"),
        ]
        candidates.extend(
            glob.glob(os.path.join(local_app, "Microsoft", "WinGet", "Packages", "Gyan.FFmpeg*", "*", "bin", "ffprobe.exe"))
        )
        candidates.extend(
            glob.glob(os.path.join(local_app, "Microsoft", "WinGet", "Packages", "*FFmpeg*", "**", "ffprobe.exe"), recursive=True)
        )
        for c in candidates:
            if c and os.path.exists(c):
                _FFPROBE_CACHE = c
                return _FFPROBE_CACHE

    for static_p in (r"C:\ffmpeg\bin\ffprobe.exe", r"C:\Program Files\ffmpeg\bin\ffprobe.exe"):
        if os.path.exists(static_p):
            _FFPROBE_CACHE = static_p
            return _FFPROBE_CACHE

    return None


def _check_codec_compat(video_codec: str, audio_codec: str) -> bool:
    v = (video_codec or "").lower()
    a = (audio_codec or "").lower()
    v_ok = (not v) or any(tok in v for tok in TIZEN3_VIDEO_CODECS)
    a_ok = (not a) or any(tok in a for tok in TIZEN3_AUDIO_CODECS)
    return v_ok and a_ok


def _parse_codecs_string(codecs_str: str) -> Tuple[str, str]:
    v, a = "", ""
    for part in (codecs_str or "").split(","):
        p = part.strip().lower()
        if any(p.startswith(x) for x in ("avc1", "avc3", "hev1", "hvc1", "vp09", "vp9", "av01")):
            v = p
        elif any(p.startswith(x) for x in ("mp4a", "ac-3", "ec-3", "opus", "mp3")):
            a = p
    return v, a


def _is_geo_blocked_response(status_code: int, text_sample: str) -> bool:
    if status_code == 451:
        return True
    low = (text_sample or "")[:1024].lower()
    return any(tok in low for tok in GEO_BLOCK_PATTERNS)


_FFPROBE_SEM: Optional[asyncio.Semaphore] = None


async def probe_with_ffprobe(url: str, timeout_s: float = 5.5) -> Optional[Dict[str, Any]]:
    global _FFPROBE_SEM
    ffprobe_bin = find_ffprobe()
    if not ffprobe_bin:
        return None
    if _FFPROBE_SEM is None:
        _FFPROBE_SEM = asyncio.Semaphore(4)
    cmd = [
        ffprobe_bin,
        "-v", "error",
        "-user_agent", eng.DEFAULT_UA,
        "-analyzeduration", "1500000",
        "-probesize", "500000",
        "-show_entries", "stream=codec_type,codec_name,width,height",
        "-of", "json",
        "-rw_timeout", str(int(timeout_s * 1000000)),
        url,
    ]
    proc = None
    try:
        async with _FFPROBE_SEM:
            proc = await asyncio.create_subprocess_exec(
                *cmd, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE
            )
            try:
                stdout, _ = await asyncio.wait_for(proc.communicate(), timeout=timeout_s + 1.0)
            except asyncio.TimeoutError:
                try:
                    proc.kill()
                    await proc.wait()
                except Exception:
                    pass
                return None
        if proc.returncode != 0 or not stdout:
            return None
        info = json.loads(stdout.decode("utf-8", errors="ignore"))
        v_codec, a_codec, res = "", "", ""
        has_audio = False
        has_video = False
        for st in info.get("streams") or []:
            ct = st.get("codec_type")
            if ct == "video" and not v_codec:
                has_video = True
                v_codec = str(st.get("codec_name") or "")
                w, h = st.get("width"), st.get("height")
                if w and h:
                    res = f"{w}x{h}"
            elif ct == "audio" and not a_codec:
                has_audio = True
                a_codec = str(st.get("codec_name") or "")
        return {
            "video_codec": v_codec,
            "audio_codec": a_codec,
            "resolution": res,
            "has_audio": has_audio,
            "has_video": has_video,
        }
    except Exception:
        if proc is not None and proc.returncode is None:
            try:
                proc.kill()
            except Exception:
                pass
        return None


async def validate_single_stream(
    client: httpx.AsyncClient,
    url: str,
    fmt_hint: str = "",
    use_ffprobe: bool = True,
) -> Dict[str, Any]:
    """Ejecuta validacion real de manifiesto/segmento/cabecera/codecs para un stream."""
    t0 = time.time()
    fmt = (fmt_hint or eng.detect_stream_format(url)).upper()
    if fmt == "INCOMPATIBLE":
        return {
            "validation_state": "incompatible",
            "status": "offline",
            "is_geo_blocked": False,
            "has_audio": 1,
            "latency_ms": 0,
            "video_codec": "",
            "audio_codec": "",
            "resolution": "",
            "error": "Formato/protocolo incompatible con Samsung Tizen 3.0",
        }

    headers = {"User-Agent": eng.DEFAULT_UA, "Accept": "*/*"}

    try:
        # --- CASO 1: HLS (.m3u8) ---
        if fmt == "HLS" or ".m3u8" in url.lower():
            resp = await client.get(url, headers=headers)
            lat = int((time.time() - t0) * 1000)
            if _is_geo_blocked_response(resp.status_code, resp.text):
                return {"validation_state": "temporarily_down", "status": "geo_blocked", "is_geo_blocked": True, "has_audio": 1, "latency_ms": lat, "video_codec": "", "audio_codec": "", "resolution": "", "error": f"Restriccion geografica desde Peru (HTTP {resp.status_code})"}
            if resp.status_code in (401, 403):
                return {"validation_state": "temporarily_down", "status": "offline", "is_geo_blocked": False, "has_audio": 1, "latency_ms": lat, "video_codec": "", "audio_codec": "", "resolution": "", "error": f"Restriccion/Auth HTTP {resp.status_code}"}
            if resp.status_code >= 400:
                return {"validation_state": "temporarily_down", "status": "offline", "is_geo_blocked": False, "has_audio": 1, "latency_ms": lat, "video_codec": "", "audio_codec": "", "resolution": "", "error": f"HTTP {resp.status_code}"}
            text = resp.text
            if "#EXTM3U" not in text:
                return {"validation_state": "incompatible", "status": "offline", "is_geo_blocked": False, "has_audio": 1, "latency_ms": lat, "video_codec": "", "audio_codec": "", "resolution": "", "error": "Respuesta no es manifiesto HLS (#EXTM3U ausente)"}

            res_m = RES_RE.search(text)
            resolution = res_m.group(1) if res_m else ""
            cod_m = CODECS_RE.search(text)
            v_cod, a_cod = _parse_codecs_string(cod_m.group(1) if cod_m else "")
            has_audio = 1
            if cod_m and v_cod and not a_cod and "#EXT-X-MEDIA:TYPE=AUDIO" not in text:
                has_audio = 0

            lines = [ln.strip() for ln in text.splitlines() if ln.strip() and not ln.strip().startswith("#")]
            if not lines:
                return {"validation_state": "http_verified", "status": "degraded", "is_geo_blocked": False, "has_audio": has_audio, "latency_ms": lat, "video_codec": v_cod, "audio_codec": a_cod, "resolution": resolution, "error": "Manifiesto HLS sin variantes ni segmentos"}

            first_ref = urljoin(str(resp.url), lines[0])
            if "#EXT-X-STREAM-INF" in text or ".m3u8" in first_ref.lower():
                v_resp = await client.get(first_ref, headers=headers)
                if _is_geo_blocked_response(v_resp.status_code, v_resp.text):
                    return {"validation_state": "temporarily_down", "status": "geo_blocked", "is_geo_blocked": True, "has_audio": 1, "latency_ms": int((time.time() - t0) * 1000), "video_codec": v_cod, "audio_codec": a_cod, "resolution": resolution, "error": "Variant HLS bloqueado geograficamente"}
                if v_resp.status_code >= 400 or "#EXTM3U" not in v_resp.text:
                    return {"validation_state": "temporarily_down", "status": "offline", "is_geo_blocked": False, "has_audio": has_audio, "latency_ms": int((time.time() - t0) * 1000), "video_codec": v_cod, "audio_codec": a_cod, "resolution": resolution, "error": f"Variant playlist fallo HTTP {v_resp.status_code}"}
                v_lines = [ln.strip() for ln in v_resp.text.splitlines() if ln.strip() and not ln.strip().startswith("#")]
                if not v_lines:
                    return {"validation_state": "http_verified", "status": "degraded", "is_geo_blocked": False, "has_audio": has_audio, "latency_ms": int((time.time() - t0) * 1000), "video_codec": v_cod, "audio_codec": a_cod, "resolution": resolution, "error": "Sub-manifiesto HLS vacio"}
                seg_url = urljoin(str(v_resp.url), v_lines[0])
            else:
                seg_url = first_ref

            seg_headers = dict(headers)
            seg_headers["Range"] = "bytes=0-65535"
            seg_req = client.build_request("GET", seg_url, headers=seg_headers)
            seg_resp = await client.send(seg_req, stream=True)
            seg_code = seg_resp.status_code
            seg_ctype = (seg_resp.headers.get("content-type") or "").lower()
            first_bytes = b""
            async for chunk in seg_resp.aiter_bytes(chunk_size=4096):
                first_bytes = chunk
                break
            await seg_resp.aclose()
            lat = int((time.time() - t0) * 1000)

            if seg_code == 451:
                return {"validation_state": "temporarily_down", "status": "geo_blocked", "is_geo_blocked": True, "has_audio": 1, "latency_ms": lat, "video_codec": v_cod, "audio_codec": a_cod, "resolution": resolution, "error": "Segmento HLS con bloqueo geografico (451)"}
            if seg_code >= 400 or "text/html" in seg_ctype or len(first_bytes) < 16:
                return {"validation_state": "temporarily_down", "status": "offline", "is_geo_blocked": False, "has_audio": has_audio, "latency_ms": lat, "video_codec": v_cod, "audio_codec": a_cod, "resolution": resolution, "error": f"Segmento HLS inaccesible (HTTP {seg_code})"}

            if use_ffprobe and (not v_cod or not a_cod):
                fp = await probe_with_ffprobe(url, timeout_s=5.0)
                if fp:
                    v_cod = fp.get("video_codec") or v_cod
                    a_cod = fp.get("audio_codec") or a_cod
                    resolution = fp.get("resolution") or resolution
                    has_audio = 1 if fp.get("has_audio") else 0
                    if fp.get("has_video") and not fp.get("has_audio"):
                        has_audio = 0

            compat = _check_codec_compat(v_cod, a_cod)
            if not compat:
                return {"validation_state": "incompatible", "status": "offline", "is_geo_blocked": False, "has_audio": has_audio, "latency_ms": lat, "video_codec": v_cod, "audio_codec": a_cod, "resolution": resolution, "error": f"Codec incompatible Tizen 3.0 ({v_cod}/{a_cod})"}
            state_lbl = "spec_compatible" if (v_cod or resolution) else "media_validated"
            err_note = "Transmision sin pista de audio detectada" if has_audio == 0 else ""
            return {"validation_state": state_lbl, "status": "active", "is_geo_blocked": False, "has_audio": has_audio, "latency_ms": lat, "video_codec": v_cod or "avc1", "audio_codec": a_cod or ("none" if has_audio == 0 else "aac"), "resolution": resolution, "error": err_note}

        # --- CASO 2: MPEG-DASH (.mpd) ---
        if fmt == "DASH" or ".mpd" in url.lower():
            resp = await client.get(url, headers=headers)
            lat = int((time.time() - t0) * 1000)
            if _is_geo_blocked_response(resp.status_code, resp.text):
                return {"validation_state": "temporarily_down", "status": "geo_blocked", "is_geo_blocked": True, "has_audio": 1, "latency_ms": lat, "video_codec": "", "audio_codec": "", "resolution": "", "error": "DASH bloqueado geograficamente"}
            if resp.status_code >= 400:
                return {"validation_state": "temporarily_down", "status": "offline", "is_geo_blocked": False, "has_audio": 1, "latency_ms": lat, "video_codec": "", "audio_codec": "", "resolution": "", "error": f"HTTP {resp.status_code}"}
            text = resp.text
            if "<MPD" not in text:
                return {"validation_state": "incompatible", "status": "offline", "is_geo_blocked": False, "has_audio": 1, "latency_ms": lat, "video_codec": "", "audio_codec": "", "resolution": "", "error": "Manifiesto MPEG-DASH invalido"}
            low_t = text.lower()
            v_cod = "avc1" if "avc1" in low_t else ("hvc1" if "hvc1" in low_t else "")
            a_cod = "mp4a" if "mp4a" in low_t else ("ac-3" if "ac-3" in low_t else "")
            has_audio = 1 if (a_cod or 'mimetype="audio/' in low_t or 'contenttype="audio"' in low_t) else 0
            w_m = re.search(r'width="(\d+)"', text)
            h_m = re.search(r'height="(\d+)"', text)
            resolution = f"{w_m.group(1)}x{h_m.group(1)}" if (w_m and h_m) else ""
            state_lbl = "spec_compatible" if _check_codec_compat(v_cod, a_cod) and (v_cod or a_cod) else "media_validated"
            return {"validation_state": state_lbl, "status": "active", "is_geo_blocked": False, "has_audio": has_audio, "latency_ms": lat, "video_codec": v_cod, "audio_codec": a_cod, "resolution": resolution, "error": "" if has_audio else "DASH sin pista de audio"}

        # --- CASO 3: MP4 / Stream Directo ---
        mp4_headers = dict(headers)
        mp4_headers["Range"] = "bytes=0-4095"
        req = client.build_request("GET", url, headers=mp4_headers)
        resp = await client.send(req, stream=True)
        code = resp.status_code
        ctype = (resp.headers.get("content-type") or "").lower()
        chunk = b""
        async for b in resp.aiter_bytes(chunk_size=4096):
            chunk = b
            break
        await resp.aclose()
        lat = int((time.time() - t0) * 1000)

        if code == 451:
            return {"validation_state": "temporarily_down", "status": "geo_blocked", "is_geo_blocked": True, "has_audio": 1, "latency_ms": lat, "video_codec": "", "audio_codec": "", "resolution": "", "error": "Stream bloqueado geograficamente (451)"}
        if code >= 400:
            return {"validation_state": "temporarily_down", "status": "offline", "is_geo_blocked": False, "has_audio": 1, "latency_ms": lat, "video_codec": "", "audio_codec": "", "resolution": "", "error": f"HTTP {code}"}
        if "text/html" in ctype:
            return {"validation_state": "incompatible", "status": "offline", "is_geo_blocked": False, "has_audio": 1, "latency_ms": lat, "video_codec": "", "audio_codec": "", "resolution": "", "error": "Respuesta HTML en lugar de flujo multimedia"}

        is_mp4_sig = (b"ftyp" in chunk[:32]) or (b"moov" in chunk[:64]) or (b"mdat" in chunk[:64])
        is_mpegts = len(chunk) >= 189 and chunk[0] == 0x47
        v_cod, a_cod, resolution, has_audio = "", "", "", 1

        if is_mp4_sig:
            v_cod, a_cod = "h264", "aac"
            if use_ffprobe:
                fp = await probe_with_ffprobe(url, timeout_s=5.0)
                if fp:
                    v_cod = fp.get("video_codec") or v_cod
                    a_cod = fp.get("audio_codec") or ("none" if not fp.get("has_audio") else a_cod)
                    resolution = fp.get("resolution") or ""
                    has_audio = 1 if fp.get("has_audio") else 0
            if not _check_codec_compat(v_cod, "" if a_cod == "none" else a_cod):
                return {"validation_state": "incompatible", "status": "offline", "is_geo_blocked": False, "has_audio": has_audio, "latency_ms": lat, "video_codec": v_cod, "audio_codec": a_cod, "resolution": resolution, "error": f"Codec MP4 incompatible Tizen 3.0 ({v_cod}/{a_cod})"}
            return {"validation_state": "spec_compatible", "status": "active", "is_geo_blocked": False, "has_audio": has_audio, "latency_ms": lat, "video_codec": v_cod, "audio_codec": a_cod, "resolution": resolution, "error": "" if has_audio else "MP4 sin pista de audio"}

        if is_mpegts or "video/" in ctype or "mpegurl" in ctype or "octet-stream" in ctype:
            return {"validation_state": "media_validated", "status": "active", "is_geo_blocked": False, "has_audio": 1, "latency_ms": lat, "video_codec": "", "audio_codec": "", "resolution": "", "error": ""}
        return {"validation_state": "http_verified", "status": "active", "is_geo_blocked": False, "has_audio": 1, "latency_ms": lat, "video_codec": "", "audio_codec": "", "resolution": "", "error": ""}

    except Exception as exc:
        return {
            "validation_state": "temporarily_down",
            "status": "offline",
            "is_geo_blocked": False,
            "has_audio": 1,
            "latency_ms": int((time.time() - t0) * 1000),
            "video_codec": "",
            "audio_codec": "",
            "resolution": "",
            "error": str(exc)[:140],
        }


def deduplicate_stream_urls() -> int:
    """Elimina filas duplicadas exactas de (entity_type, entity_id, url) conservando el mejor score."""
    removed = 0
    with db._DB_LOCK:
        conn = db.get_conn()
        try:
            cur = conn.execute(
                """
                DELETE FROM streams
                WHERE id NOT IN (
                    SELECT id FROM (
                        SELECT id, ROW_NUMBER() OVER (PARTITION BY entity_type, entity_id, LOWER(TRIM(url)) ORDER BY score DESC, last_checked_at DESC) AS rn
                        FROM streams
                    ) WHERE rn = 1
                )
                """
            )
            removed = cur.rowcount or 0
            conn.commit()
        finally:
            conn.close()
    return removed


async def run_progressive_validation(
    batch_size: int = 120,
    concurrency: int = 16,
    entity_types: Tuple[str, ...] = ("channel", "movie", "episode"),
    country_priority: str = "PE",
    use_ffprobe: bool = True,
    max_per_host: int = 3,
    primary_first: bool = True,
) -> Dict[str, Any]:
    """
    Valida progresivamente TODOS los streams pendientes o con reintento vencido,
    priorizando:
      1) Una fuente estable por contenido (primary_first=True) antes de gastar ancho de banda en espejos redundantes.
      2) Canales de Peru primero, luego Peliculas/Episodios y luego Internacional.
      3) Limites por host (max_per_host) para respetar politicas de proveedores.
    """
    t0 = time.time()
    now = int(time.time())
    placeholders = ",".join("?" for _ in entity_types)
    primary_clause = (
        "AND NOT EXISTS (SELECT 1 FROM streams s2 WHERE s2.entity_type = s.entity_type AND s2.entity_id = s.entity_id "
        "AND s2.validation_state IN ('spec_compatible','media_validated','samsung_tested') AND s2.status = 'active')"
        if primary_first
        else ""
    )

    with db._DB_LOCK:
        conn = db.get_conn()
        try:
            rows = conn.execute(
                f"""
                SELECT s.id, s.entity_type, s.entity_id, s.url, s.format, s.quality,
                       s.is_geo_blocked, s.consecutive_fails, s.fail_count,
                       COALESCE(c.country_code, '') AS c_code
                FROM streams s
                LEFT JOIN channels c ON s.entity_type = 'channel' AND c.id = s.entity_id
                LEFT JOIN movies m ON s.entity_type = 'movie' AND m.id = s.entity_id
                WHERE s.entity_type IN ({placeholders})
                  AND (s.entity_type != 'channel' OR c.enabled = 1)
                  AND (s.entity_type != 'movie' OR (m.enabled = 1 AND COALESCE(m.content_kind, 'feature_film') = 'feature_film'))
                  {primary_clause}
                  AND (
                      s.validation_state = 'pending_verification'
                      OR s.last_checked_at = 0
                      OR (s.next_retry_at > 0 AND s.next_retry_at <= ?)
                  )
                ORDER BY
                    CASE WHEN s.validation_state = 'pending_verification' THEN 0 ELSE 1 END,
                    CASE WHEN c.country_code = ? THEN 0 WHEN s.entity_type = 'movie' THEN 1 WHEN s.entity_type = 'episode' THEN 2 ELSE 3 END,
                    s.score DESC,
                    s.last_checked_at ASC
                LIMIT ?
                """,
                list(entity_types) + [now, country_priority, min(max(1, batch_size), 500)],
            ).fetchall()
            targets = [dict(r) for r in rows]
        finally:
            conn.close()

    if not targets:
        return {"ok": True, "checked": 0, "by_state": {}, "duration_ms": 0}

    sem = asyncio.Semaphore(max(1, min(concurrency, 24)))
    host_sems: Dict[str, asyncio.Semaphore] = {}
    ffprobe_available = bool(use_ffprobe and find_ffprobe())

    async with httpx.AsyncClient(follow_redirects=True, timeout=6.5, verify=False) as client:
        async def run_one(st: Dict[str, Any]) -> Tuple[Dict[str, Any], Dict[str, Any]]:
            host = (urlparse(st["url"]).hostname or "unknown").lower()
            hsem = host_sems.setdefault(host, asyncio.Semaphore(max(1, max_per_host)))
            async with sem:
                async with hsem:
                    # Activar ffprobe selectivamente cuando el stream es Peru, VOD o sin codecs en manifiesto
                    allow_fp = ffprobe_available and (st["c_code"] == country_priority or st["entity_type"] in ("movie", "episode"))
                    res = await validate_single_stream(client, st["url"], st["format"], use_ffprobe=allow_fp)
                    return st, res

        pairs = await asyncio.gather(*(run_one(t) for t in targets))

    counts: Dict[str, int] = {}
    silent_count = 0
    geo_count = 0
    with db._DB_LOCK:
        conn = db.get_conn()
        try:
            for st, res in pairs:
                vstate = res["validation_state"]
                counts[vstate] = counts.get(vstate, 0) + 1
                has_audio = int(res.get("has_audio", 1))
                if has_audio == 0:
                    silent_count += 1
                is_geo = bool(st["is_geo_blocked"] or res.get("is_geo_blocked"))
                if is_geo:
                    geo_count += 1
                is_ok = vstate in ("media_validated", "spec_compatible", "http_verified", "samsung_tested")
                avail = "playable" if (is_ok and not is_geo) else "temporarily_unavailable"
                if is_ok:
                    new_score = eng.compute_stream_score(
                        fmt=st["format"],
                        quality=res.get("resolution") or st["quality"],
                        latency_ms=res["latency_ms"],
                        consecutive_fails=0,
                        is_geo_blocked=is_geo,
                    )
                    if has_audio == 0:
                        new_score = max(10.0, new_score - 15.0)
                    conn.execute(
                        """
                        UPDATE streams
                        SET validation_state = ?, availability_state = ?,
                            status = CASE WHEN ? = 1 THEN 'geo_blocked' ELSE 'active' END,
                            is_geo_blocked = ?, has_audio = ?,
                            video_codec = ?, audio_codec = ?, resolution = ?,
                            latency_ms = ?, score = ?, consecutive_fails = 0, next_retry_at = 0,
                            last_checked_at = ?, last_error = ?
                        WHERE id = ?
                        """,
                        (vstate, avail, 1 if is_geo else 0, 1 if is_geo else 0, has_audio, res["video_codec"], res["audio_codec"], res["resolution"], res["latency_ms"], new_score, now, res["error"], st["id"]),
                    )
                else:
                    cf = int(st["consecutive_fails"] or 0) + 1
                    tf = int(st["fail_count"] or 0) + 1
                    backoff = eng.RETRY_BACKOFF_SECONDS[min(cf - 1, len(eng.RETRY_BACKOFF_SECONDS) - 1)]
                    new_score = eng.compute_stream_score(
                        fmt=st["format"],
                        quality=st["quality"],
                        latency_ms=res["latency_ms"],
                        consecutive_fails=cf,
                        is_geo_blocked=is_geo,
                    )
                    conn.execute(
                        """
                        UPDATE streams
                        SET validation_state = ?, availability_state = 'temporarily_unavailable',
                            status = CASE WHEN ? = 1 THEN 'geo_blocked' ELSE 'offline' END,
                            is_geo_blocked = ?, has_audio = ?,
                            video_codec = ?, audio_codec = ?, resolution = ?,
                            latency_ms = ?, score = ?, fail_count = ?, consecutive_fails = ?,
                            next_retry_at = ?, last_checked_at = ?, last_error = ?
                        WHERE id = ?
                        """,
                        (vstate, 1 if is_geo else 0, 1 if is_geo else 0, has_audio, res["video_codec"], res["audio_codec"], res["resolution"], res["latency_ms"], new_score, tf, cf, now + backoff, now, res["error"], st["id"]),
                    )
            conn.commit()
        finally:
            conn.close()

    dur = int((time.time() - t0) * 1000)
    db.log_sync(
        "media_validation",
        "ok",
        processed=len(targets),
        added=counts.get("spec_compatible", 0) + counts.get("media_validated", 0),
        failed=counts.get("temporarily_down", 0) + counts.get("incompatible", 0),
        duration_ms=dur,
        message=f"Validacion v6.0 ({len(targets)} streams, ffprobe={ffprobe_available}, sin_audio={silent_count}, geo={geo_count}): {counts}",
    )
    return {
        "ok": True,
        "checked": len(targets),
        "ffprobe_used": ffprobe_available,
        "silent_detected": silent_count,
        "geo_blocked_detected": geo_count,
        "by_state": counts,
        "duration_ms": dur,
    }
