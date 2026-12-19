"""
TizenStream TV - Backend Resolver + Proxy HLS/MP4 (FastAPI)
Extrae flujos reales (.m3u8 / .mp4) desde servidores embed (Streamwish,
Vidhide, Filemoon y similares) y actua como proxy con reescritura de
manifiestos HLS para evitar bloqueos 403 y CORS en Samsung Tizen 3.0 y PC.

Ejecucion:
    pip install -r backend/requirements.txt
    uvicorn backend.resolver_server:app --host 0.0.0.0 --port 8000
"""

import asyncio
import gzip
import hashlib
import hmac
import json
import logging
from logging.handlers import RotatingFileHandler
import os
import re
import secrets
import socket
import time
import xml.etree.ElementTree as ET
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional, Tuple
from urllib.parse import quote, urljoin, urlparse

import httpx
from fastapi import Body, FastAPI, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import HTMLResponse, JSONResponse, Response, StreamingResponse

try:
    from backend import browser_sniffer, catalog_manager, channels_247, curated_series, database as db, dragon_ball_collection, latino_dedup, media_validator, source_engine, sync_scheduler, tmdb_matcher
    from backend.adapters import registry as adapter_registry
except ImportError:
    import browser_sniffer  # type: ignore
    import catalog_manager  # type: ignore
    import channels_247  # type: ignore
    import curated_series  # type: ignore
    import database as db  # type: ignore
    import dragon_ball_collection  # type: ignore
    import latino_dedup  # type: ignore
    import media_validator  # type: ignore
    import source_engine  # type: ignore
    import sync_scheduler  # type: ignore
    import tmdb_matcher  # type: ignore
    from adapters import registry as adapter_registry  # type: ignore

BACKEND_DIR = os.path.dirname(os.path.abspath(__file__))
PROJECT_ROOT = os.path.dirname(BACKEND_DIR)


def _load_dotenv_file() -> None:
    """Carga variables locales desde .env (gitignored) sin sobrescribir variables ya definidas en el entorno."""
    env_path = os.path.join(PROJECT_ROOT, ".env")
    if not os.path.exists(env_path):
        return
    try:
        with open(env_path, "r", encoding="utf-8") as fh:
            for raw in fh:
                line = raw.strip()
                if not line or line.startswith("#") or "=" not in line:
                    continue
                k, v = line.split("=", 1)
                k = k.strip()
                v = v.strip().strip('"').strip("'")
                if k and v and not os.environ.get(k):
                    os.environ[k] = v
    except Exception:
        pass


_load_dotenv_file()

BACKEND_VERSION = "10.3.5"
app = FastAPI(title="TizenStream OTT Backend", version=BACKEND_VERSION)
_SERVER_START_TIME = time.time()
_ALLOW_LOCAL_MEDIA_SERVERS = os.environ.get("ALLOW_LOCAL_MEDIA_SERVERS", "0").strip() == "1"

# Rotacion automatica de logs en backend/logs/tizenstream.log (2MB x 5 archivos)
_LOGS_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "logs")
os.makedirs(_LOGS_DIR, exist_ok=True)
_LOG_FILE = os.path.join(_LOGS_DIR, "tizenstream.log")
logger = logging.getLogger("tizenstream")
if not logger.handlers:
    logger.setLevel(logging.INFO)
    _rfh = RotatingFileHandler(_LOG_FILE, maxBytes=2 * 1024 * 1024, backupCount=5, encoding="utf-8")
    _rfh.setFormatter(logging.Formatter("%(asctime)s [%(levelname)s] %(message)s"))
    logger.addHandler(_rfh)

_CORS_ORIGINS_RAW = os.environ.get("CORS_ALLOWED_ORIGINS", "*").strip()
_CORS_ORIGINS = ["*"] if _CORS_ORIGINS_RAW == "*" else [x.strip() for x in _CORS_ORIGINS_RAW.split(",") if x.strip()]

app.add_middleware(
    CORSMiddleware,
    allow_origins=_CORS_ORIGINS,
    allow_credentials=False,
    allow_methods=["GET", "POST", "PUT", "DELETE", "OPTIONS"],
    allow_headers=["*"],
)


async def _safe_upstream_get(
    url: str,
    headers: Optional[Dict[str, str]] = None,
    timeout: float = 15.0,
    allow_private_lan: bool = False,
    max_redirects: int = 5,
) -> httpx.Response:
    """
    Descarga HTTP(S) segura con validacion TLS estricta (verify=True) y comprobacion SSRF
    en cada salto de redireccion (bloquea loopback, privadas y metadatos cloud).
    """
    current = (url or "").strip()
    async with httpx.AsyncClient(follow_redirects=False, timeout=timeout, verify=True) as client:
        for _ in range(max_redirects + 1):
            ok_u, err_u = source_engine.validate_url(current, allow_private_lan=allow_private_lan)
            if not ok_u:
                raise HTTPException(status_code=400, detail=f"URL bloqueada por seguridad SSRF: {err_u}")
            resp = await client.get(current, headers=headers or {})
            if resp.status_code in (301, 302, 303, 307, 308):
                loc = resp.headers.get("location")
                if not loc:
                    return resp
                current = urljoin(current, loc.strip())
                continue
            return resp
    raise HTTPException(status_code=502, detail="Demasiadas redirecciones en el servidor remoto")

DEFAULT_USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) "
    "Chrome/124.0.0.0 Safari/537.36"
)

DIRECT_MEDIA_RE = re.compile(r"\.(?:m3u8|mpd|mp4|ts|m4s)(?:\?.*)?$", re.IGNORECASE)

BACKEND_DIR = os.path.dirname(os.path.abspath(__file__))
ADMIN_CONFIG_PATH = os.path.join(BACKEND_DIR, "admin_config.json")
ADMIN_HTML_PATH = os.path.join(BACKEND_DIR, "admin_panel.html")
TMDB_API_BASE = "https://api.themoviedb.org/3"

_TMDB_MEM_CACHE: Dict[str, Tuple[float, Any]] = {}
_TMDB_CACHE_TTL_S = 900.0  # 15 minutos
_EPG_MEM_CACHE: Dict[str, Tuple[float, Dict[str, Any]]] = {}
_EPG_CACHE_TTL_S = 1800.0  # 30 minutos


def _load_admin_config() -> Dict[str, Any]:
    defaults: Dict[str, Any] = {
        "tmdb_api_key": "",
        "preferred_lang": "es-MX",
        "epg_url": "",
        "auto_refresh_minutes": 60,
        "sources": [],
    }
    if not os.path.exists(ADMIN_CONFIG_PATH):
        return defaults
    try:
        with open(ADMIN_CONFIG_PATH, "r", encoding="utf-8") as fh:
            data = json.load(fh)
        if not isinstance(data, dict):
            return defaults
        defaults["tmdb_api_key"] = str(data.get("tmdb_api_key") or "").strip()
        defaults["preferred_lang"] = "es-ES" if data.get("preferred_lang") == "es-ES" else "es-MX"
        defaults["epg_url"] = str(data.get("epg_url") or "").strip()
        try:
            defaults["auto_refresh_minutes"] = max(0, int(data.get("auto_refresh_minutes", 60)))
        except Exception:
            defaults["auto_refresh_minutes"] = 60
        srcs = data.get("sources")
        defaults["sources"] = srcs if isinstance(srcs, list) else []
        return defaults
    except Exception:
        return defaults


def _save_admin_config(cfg: Dict[str, Any]) -> None:
    with open(ADMIN_CONFIG_PATH, "w", encoding="utf-8") as fh:
        json.dump(cfg, fh, ensure_ascii=False, indent=2)


def _get_protected_tmdb_key() -> Tuple[str, str]:
    env_key = (os.environ.get("TMDB_API_KEY") or "").strip()
    if env_key:
        return env_key, "env"
    cfg = _load_admin_config()
    cfg_key = str(cfg.get("tmdb_api_key") or "").strip()
    if cfg_key:
        return cfg_key, "admin"
    return "", "none"


async def _tmdb_get_cached(path: str, params: Dict[str, Any]) -> Any:
    api_key, _ = _get_protected_tmdb_key()
    if not api_key:
        raise HTTPException(
            status_code=503,
            detail="TMDB API Key no configurada en el backend. Configurala en /admin o mediante variable de entorno TMDB_API_KEY.",
        )

    cache_key = path + "?" + "&".join(f"{k}={params[k]}" for k in sorted(params.keys()))
    now = time.time()
    cached = _TMDB_MEM_CACHE.get(cache_key)
    if cached and cached[0] > now:
        return cached[1]

    query_params = dict(params)
    query_params["api_key"] = api_key
    url = f"{TMDB_API_BASE}{path}"

    async with httpx.AsyncClient(follow_redirects=True, timeout=12.0, verify=True) as client:
        try:
            resp = await client.get(url, params=query_params)
            if resp.status_code == 401:
                raise HTTPException(status_code=401, detail="TMDB API Key invalida en el backend.")
            resp.raise_for_status()
            data = resp.json()
        except HTTPException:
            raise
        except Exception as exc:
            raise HTTPException(status_code=502, detail=f"Error consultando TMDB: {exc}")

    # Limitar cache en memoria a 250 entradas para eficiencia
    if len(_TMDB_MEM_CACHE) > 250:
        expired = [k for k, v in _TMDB_MEM_CACHE.items() if v[0] <= now]
        for k in expired:
            _TMDB_MEM_CACHE.pop(k, None)
        if len(_TMDB_MEM_CACHE) > 250:
            _TMDB_MEM_CACHE.clear()

    _TMDB_MEM_CACHE[cache_key] = (now + _TMDB_CACHE_TTL_S, data)
    return data


def _norm_epg_key(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", "", (text or "").strip().lower())


def _parse_xmltv_ts_ms(raw: str) -> int:
    m = re.match(r"^\s*(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(?:\s*([+-])(\d{2})(\d{2}))?", raw or "")
    if not m:
        return 0
    dt = datetime(
        int(m.group(1)), int(m.group(2)), int(m.group(3)),
        int(m.group(4)), int(m.group(5)), int(m.group(6)),
        tzinfo=timezone.utc,
    )
    utc_ms = int(dt.timestamp() * 1000)
    if m.group(7):
        sign = 1 if m.group(7) == "+" else -1
        offset_min = int(m.group(8)) * 60 + int(m.group(9))
        utc_ms -= sign * offset_min * 60000
    return utc_ms


def _parse_xmltv_bytes(raw_bytes: bytes) -> Dict[str, Any]:
    # Descomprimir automaticamente si viene en gzip (.xml.gz)
    if len(raw_bytes) >= 2 and raw_bytes[0] == 0x1F and raw_bytes[1] == 0x8B:
        raw_bytes = gzip.decompress(raw_bytes)

    now_ms = int(time.time() * 1000)
    min_ms = now_ms - (3 * 3600000)
    max_ms = now_ms + (24 * 3600000)

    root = ET.fromstring(raw_bytes)
    names: Dict[str, str] = {}
    for ch in root.findall("channel"):
        cid = ch.attrib.get("id", "")
        dn = ch.findtext("display-name") or ""
        if cid and dn:
            names[_norm_epg_key(cid)] = _norm_epg_key(dn)

    by_ch: Dict[str, List[Dict[str, Any]]] = {}
    prog_count = 0
    for pr in root.findall("programme"):
        cid = pr.attrib.get("channel", "")
        if not cid:
            continue
        st = _parse_xmltv_ts_ms(pr.attrib.get("start", ""))
        en = _parse_xmltv_ts_ms(pr.attrib.get("stop", ""))
        if not st or not en or en < min_ms or st > max_ms:
            continue
        title = (pr.findtext("title") or "En Emision").strip()
        desc = (pr.findtext("desc") or "").strip()[:180]
        entry = {"startMs": st, "stopMs": en, "title": title, "desc": desc}
        nk = _norm_epg_key(cid)
        if not nk:
            continue
        bucket = by_ch.setdefault(nk, [])
        if len(bucket) < 16:
            bucket.append(entry)
            prog_count += 1
        alias = names.get(nk)
        if alias and alias not in by_ch:
            by_ch[alias] = bucket

    for k in list(by_ch.keys()):
        by_ch[k].sort(key=lambda x: x["startMs"])

    return {
        "ok": True,
        "channels": len(by_ch),
        "programmes": prog_count,
        "byChannel": by_ch,
    }

# Patrones para detectar bloques ofuscados Dean Edwards P.A.C.K.E.R.
PACKED_RE = re.compile(
    r"eval\(function\(p,a,c,k,e,[dr]\)\{.*?\}\(\s*(['\"])(.*?)\1\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*(['\"])(.*?)\5\.split\(['\"]\|['\"]\)",
    re.DOTALL,
)

# Patrones para extraer URLs de video reales (.m3u8 preferido, luego .mp4)
M3U8_PATTERNS = [
    re.compile(r"""(?:file|src|hls2|hls3|hls4|url)\s*[:=]\s*['"](https?://[^'"\s]+\.m3u8[^'"\s]*)['"]""", re.IGNORECASE),
    re.compile(r"""['"](https?://[^'"\s\\]+\.m3u8[^'"\s\\]*)['"]""", re.IGNORECASE),
    re.compile(r"""(https?://[^\s'"<>\\]+\.m3u8[^\s'"<>\\]*)""", re.IGNORECASE),
]

MP4_PATTERNS = [
    re.compile(r"""(?:file|src|url)\s*[:=]\s*['"](https?://[^'"\s]+\.mp4[^'"\s]*)['"]""", re.IGNORECASE),
    re.compile(r"""['"](https?://[^'"\s\\]+\.mp4[^'"\s\\]*)['"]""", re.IGNORECASE),
]

IFRAME_RE = re.compile(r"""<iframe[^>]+src=['"](https?://[^'"]+)['"]""", re.IGNORECASE)
URI_ATTR_RE = re.compile(r'URI="([^"]+)"')


def _origin_of(url: str) -> str:
    parsed = urlparse(url)
    if parsed.scheme and parsed.netloc:
        return f"{parsed.scheme}://{parsed.netloc}"
    return ""


def _base_encode(num: int, radix: int) -> str:
    alphabet = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ"
    if radix < 2 or radix > len(alphabet):
        return str(num)
    if num == 0:
        return "0"
    chars: List[str] = []
    n = num
    while n > 0:
        n, rem = divmod(n, radix)
        chars.append(alphabet[rem])
    chars.reverse()
    return "".join(chars)


def unpack_packer_blocks(html: str) -> List[str]:
    """Desofusca todos los bloques eval(function(p,a,c,k,e,d)...) presentes en el HTML."""
    unpacked_list: List[str] = []
    for match in PACKED_RE.finditer(html):
        payload = match.group(2)
        radix = int(match.group(3))
        count = int(match.group(4))
        symtab_raw = match.group(6)

        # Desescapar comillas del payload JS
        payload = (
            payload.replace(r"\'", "'")
            .replace(r'\"', '"')
            .replace(r"\\", "\\")
        )
        symtab = symtab_raw.split("|")

        lookup: Dict[str, str] = {}
        for idx in range(min(count, len(symtab))):
            token = _base_encode(idx, radix)
            if symtab[idx]:
                lookup[token] = symtab[idx]

        def replace_token(tok_match: re.Match) -> str:
            word = tok_match.group(0)
            return lookup.get(word, word)

        decoded = re.sub(r"\b\w+\b", replace_token, payload)
        unpacked_list.append(decoded)
    return unpacked_list


def _clean_extracted_url(raw_url: str) -> str:
    return (
        raw_url.replace(r"\/", "/")
        .replace("\\u0026", "&")
        .replace("&amp;", "&")
        .strip()
    )


def extract_stream_url(html: str) -> Optional[str]:
    """Extrae la mejor URL .m3u8 o .mp4 desde HTML bruto y bloques desofuscados."""
    candidates_text = unpack_packer_blocks(html)
    candidates_text.append(html)

    # 1. Priorizar manifiestos HLS (.m3u8)
    for blob in candidates_text:
        for pat in M3U8_PATTERNS:
            for m in pat.finditer(blob):
                found = _clean_extracted_url(m.group(1))
                if found.startswith("http") and ".m3u8" in found.lower():
                    return found

    # 2. Fallback a MP4 directo (evitando miniaturas o sprites)
    for blob in candidates_text:
        for pat in MP4_PATTERNS:
            for m in pat.finditer(blob):
                found = _clean_extracted_url(m.group(1))
                low = found.lower()
                if found.startswith("http") and "preview" not in low and "thumb" not in low:
                    return found

    return None


def _build_upstream_headers(target_url: str, referer: str, range_header: Optional[str] = None) -> Dict[str, str]:
    ref = referer.strip() if referer else _origin_of(target_url) + "/"
    origin = _origin_of(ref) or _origin_of(target_url)
    headers = {
        "User-Agent": DEFAULT_USER_AGENT,
        "Accept": "*/*",
        "Accept-Language": "es-MX,es;q=0.9,en;q=0.8",
        "Referer": ref,
    }
    if origin:
        headers["Origin"] = origin
    if range_header:
        headers["Range"] = range_header
    return headers


def _make_proxy_path(target_url: str, referer: str) -> str:
    return f"/api/proxy?url={quote(target_url, safe='')}&referer={quote(referer, safe='')}"


def _resolve_m3u8_url(base_url: str, ref_url: str) -> str:
    """Resuelve rutas relativas de un .m3u8 preservando ?token=... de la URL base si se pierde."""
    abs_url = urljoin(base_url, ref_url)
    base_parsed = urlparse(base_url)
    abs_parsed = urlparse(abs_url)
    if base_parsed.query and not abs_parsed.query and abs_parsed.netloc == base_parsed.netloc:
        abs_url = f"{abs_url}?{base_parsed.query}"
    return abs_url


def rewrite_m3u8_playlist(playlist_text: str, base_url: str, referer: str, proxy_origin: str = "") -> str:
    """Reescribe rutas relativas y atributos URI= dentro de un .m3u8 para pasar por /api/proxy."""
    rewritten_lines: List[str] = []
    for raw_line in playlist_text.splitlines():
        line = raw_line.strip()
        if not line:
            rewritten_lines.append("")
            continue

        if line.startswith("#"):
            # Reescribir URI="..." en #EXT-X-KEY, #EXT-X-MAP, #EXT-X-MEDIA, etc.
            if 'URI="' in line:
                def _replace_uri(match: re.Match) -> str:
                    abs_uri = _resolve_m3u8_url(base_url, match.group(1))
                    return f'URI="{proxy_origin}{_make_proxy_path(abs_uri, referer)}"'

                line = URI_ATTR_RE.sub(_replace_uri, line)
            rewritten_lines.append(line)
        else:
            abs_url = _resolve_m3u8_url(base_url, line)
            rewritten_lines.append(f"{proxy_origin}{_make_proxy_path(abs_url, referer)}")

    return "\n".join(rewritten_lines) + "\n"


_SESSION_SECRET = (os.environ.get("ADMIN_SESSION_SECRET") or "").strip() or secrets.token_hex(24)
INITIAL_PW_FILE = os.path.join(BACKEND_DIR, ".admin_initial_password.txt")


def _detect_lan_ips() -> List[str]:
    ips: List[str] = []
    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            ip = info[4][0]
            if ip and not ip.startswith(("127.", "169.254.")) and ip not in ips:
                ips.append(ip)
    except Exception:
        pass
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("8.8.8.8", 80))
        local_ip = s.getsockname()[0]
        s.close()
        if local_ip and not local_ip.startswith(("127.", "169.254.")) and local_ip not in ips:
            ips.insert(0, local_ip)
    except Exception:
        pass
    return ips


def _hash_password(password: str, salt: str) -> str:
    return hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt.encode("utf-8"), 120000).hex()


def _ensure_secure_admin_password() -> None:
    """Elimina cualquier contrasena predeterminada debil: usa ADMIN_PASSWORD o genera una aleatoria fuerte."""
    if (os.environ.get("ADMIN_PASSWORD") or "").strip():
        return
    cfg = _load_admin_config()
    if cfg.get("admin_password_hash") and cfg.get("admin_password_salt"):
        return
    # Migrar si existia contrasena en texto plano anterior
    legacy_pw = str(cfg.get("admin_password") or "").strip()
    raw_pw = legacy_pw if (legacy_pw and legacy_pw != "tizenadmin" and len(legacy_pw) >= 8) else secrets.token_urlsafe(15)
    salt = secrets.token_hex(16)
    cfg["admin_password_salt"] = salt
    cfg["admin_password_hash"] = _hash_password(raw_pw, salt)
    cfg.pop("admin_password", None)
    _save_admin_config(cfg)
    if not legacy_pw or legacy_pw == "tizenadmin":
        try:
            with open(INITIAL_PW_FILE, "w", encoding="utf-8") as fh:
                fh.write(raw_pw + "\n")
        except Exception:
            pass
        print(f"[Admin-Security] Contrasena aleatoria generada y guardada en {INITIAL_PW_FILE}", flush=True)


def _verify_admin_password(candidate: str) -> bool:
    cand = (candidate or "").strip()
    if not cand:
        return False
    env_pw = (os.environ.get("ADMIN_PASSWORD") or "").strip()
    if env_pw:
        return hmac.compare_digest(cand, env_pw)
    _ensure_secure_admin_password()
    cfg = _load_admin_config()
    salt = str(cfg.get("admin_password_salt") or "")
    stored_hash = str(cfg.get("admin_password_hash") or "")
    if not salt or not stored_hash:
        return False
    return hmac.compare_digest(_hash_password(cand, salt), stored_hash)


def _issue_admin_token() -> str:
    exp = int(time.time()) + 86400
    payload = f"admin:{exp}"
    sig = hmac.new(_SESSION_SECRET.encode("utf-8"), payload.encode("utf-8"), hashlib.sha256).hexdigest()
    return f"{payload}:{sig}"


def _verify_admin_token(token: str) -> bool:
    parts = (token or "").strip().split(":")
    if len(parts) != 3 or parts[0] != "admin":
        return False
    try:
        exp = int(parts[1])
    except ValueError:
        return False
    if exp < int(time.time()):
        return False
    payload = f"{parts[0]}:{parts[1]}"
    expected = hmac.new(_SESSION_SECRET.encode("utf-8"), payload.encode("utf-8"), hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, parts[2])


def _require_admin(request: Request) -> None:
    token = request.headers.get("x-admin-token") or ""
    if not token:
        auth_h = request.headers.get("authorization") or ""
        if auth_h.lower().startswith("bearer "):
            token = auth_h[7:].strip()
    if not _verify_admin_token(token):
        raise HTTPException(status_code=401, detail="Autenticacion de administrador requerida.")


def _resolve_public_url(request: Optional[Request], lan_ips: List[str]) -> str:
    env_url = (os.environ.get("RENDER_EXTERNAL_URL") or os.environ.get("PUBLIC_BASE_URL") or "").strip().rstrip("/")
    if env_url:
        return env_url
    if request is not None:
        host = (request.headers.get("x-forwarded-host") or request.headers.get("host") or "").strip()
        proto = (request.headers.get("x-forwarded-proto") or request.url.scheme or "http").strip()
        if host and ("onrender.com" in host.lower() or proto == "https"):
            return f"https://{host}"
    return f"http://{lan_ips[0]}:8000" if lan_ips else ""


def _ensure_autonomous_seed_on_ephemeral_boot() -> Dict[str, int]:
    root_dir = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    cand = os.path.join(root_dir, "data", "autonomous_catalog.json")
    if os.path.exists(cand):
        return db.seed_from_autonomous_catalog(cand)
    return {"channels": 0, "movies": 0, "series": 0, "episodes": 0, "skipped": 1}


@app.on_event("startup")
async def on_startup() -> None:
    _ensure_secure_admin_password()
    db.init_db()
    db.seed_from_catalog_json(catalog_manager.load_catalog())
    # Hidratar SQLite automaticamente si arranca vacia (almacenamiento efimero Render Free)
    try:
        seed_res = _ensure_autonomous_seed_on_ephemeral_boot()
        if not seed_res.get("skipped"):
            logger.info("Autoseed desde autonomous_catalog.json completado: %s", seed_res)
    except Exception as exc_seed:
        logger.warning("Autoseed omitido: %s", exc_seed)
    sync_scheduler.start_scheduler()


@app.on_event("shutdown")
async def on_shutdown() -> None:
    await sync_scheduler.stop_scheduler()
    await browser_sniffer.close_browser()


@app.get("/api/health")
async def health_check(request: Request) -> Dict[str, Any]:
    db_stats = db.get_db_stats()
    total = (
        int(db_stats.get("channels_total", 0))
        + int(db_stats.get("movies_playable", 0))
        + int(db_stats.get("series_playable", 0))
    )
    _, tmdb_src = _get_protected_tmdb_key()
    omdb_ok = bool((os.environ.get("OMDB_API_KEY") or _load_admin_config().get("omdb_api_key") or "").strip())
    lan_ips = _detect_lan_ips()
    rec_url = _resolve_public_url(request, lan_ips)
    is_render = bool(os.environ.get("RENDER") or os.environ.get("RENDER_EXTERNAL_URL"))
    return {
        "status": "ok",
        "service": "TizenStream OTT Backend",
        "version": BACKEND_VERSION,
        "uptime_seconds": int(time.time() - _SERVER_START_TIME),
        "lan_ips": lan_ips,
        "recommended_tv_url": rec_url,
        "storage_mode": "ephemeral_auto_reseed" if is_render else "persistent_local",
        "catalog_count": total,
        "db_stats": db_stats,
        "adapters": adapter_registry.list_registered_types(),
        "ffmpeg_available": bool(ffmpeg_service.find_ffmpeg()),
        "ffprobe_available": bool(media_validator.find_ffprobe()),
        "ffprobe_path": media_validator.find_ffprobe() or "",
        "tmdb_configured": tmdb_src != "none",
        "tmdb_source": tmdb_src,
        "omdb_configured": omdb_ok,
        "tvmaze_ready": True,
        "scheduler": sync_scheduler.get_scheduler_status(),
        "playwright_ready": browser_sniffer.PLAYWRIGHT_AVAILABLE,
    }


@app.get("/api/system/health")
async def system_health(request: Request) -> JSONResponse:
    """Panel de salud del sistema: uptime, DB, backups, logs rotativos, FFmpeg/FFprobe y red."""
    db_path = db.get_db_path()
    db_size_kb = round(os.path.getsize(db_path) / 1024.0, 1) if os.path.exists(db_path) else 0.0
    log_size_kb = round(os.path.getsize(_LOG_FILE) / 1024.0, 1) if os.path.exists(_LOG_FILE) else 0.0
    lan_ips = _detect_lan_ips()
    rec_url = _resolve_public_url(request, lan_ips)
    return JSONResponse(
        {
            "ok": True,
            "version": BACKEND_VERSION,
            "uptime_seconds": int(time.time() - _SERVER_START_TIME),
            "lan_ips": lan_ips,
            "recommended_tv_url": rec_url,
            "db_size_kb": db_size_kb,
            "log_size_kb": log_size_kb,
            "backups_count": len(db.list_backups()),
            "last_valid_catalog": db.get_setting("last_valid_catalog_meta", {}),
            "ffmpeg_available": bool(ffmpeg_service.find_ffmpeg()),
            "ffprobe_available": bool(media_validator.find_ffprobe()),
            "adapters_count": len(adapter_registry.list_registered_types()),
            "db_stats": db.get_db_stats(),
        }
    )


@app.get("/admin", response_class=HTMLResponse)
async def serve_admin_panel() -> HTMLResponse:
    if not os.path.exists(ADMIN_HTML_PATH):
        raise HTTPException(status_code=404, detail="admin_panel.html no encontrado.")
    with open(ADMIN_HTML_PATH, "r", encoding="utf-8") as fh:
        return HTMLResponse(content=fh.read(), status_code=200)


@app.post("/api/admin/login")
async def admin_login(payload: Dict[str, Any] = Body(...)) -> JSONResponse:
    pw = str(payload.get("password") or "").strip()
    if not _verify_admin_password(pw):
        raise HTTPException(status_code=401, detail="Contrasena de administrador incorrecta.")
    return JSONResponse({"ok": True, "token": _issue_admin_token(), "expires_in": 86400})


@app.get("/api/client-config")
async def get_client_config() -> JSONResponse:
    """Configuracion segura sincronizada al TV sin exponer claves API ni reinstalar el .wgt."""
    cfg = _load_admin_config()
    _, tmdb_src = _get_protected_tmdb_key()
    active_sources = [s for s in cfg.get("sources", []) if isinstance(s, dict) and s.get("enabled", True)]
    tz = db.get_setting("timezone", os.environ.get("DEFAULT_TIMEZONE") or "America/Lima")
    return JSONResponse(
        {
            "ok": True,
            "tmdb_configured": tmdb_src != "none",
            "tmdb_source": tmdb_src,
            "omdb_configured": bool((os.environ.get("OMDB_API_KEY") or cfg.get("omdb_api_key") or "").strip()),
            "tvmaze_ready": True,
            "preferred_lang": cfg.get("preferred_lang", "es-MX"),
            "timezone": tz,
            "epg_url": cfg.get("epg_url", ""),
            "auto_refresh_minutes": cfg.get("auto_refresh_minutes", 60),
            "sync_frequencies": sync_scheduler.get_frequencies(),
            "admin_sources": active_sources,
            "db_stats": db.get_db_stats(),
        }
    )


@app.get("/api/channels")
async def api_list_channels(
    country: str = Query(""),
    category: str = Query(""),
    language: str = Query(""),
    search: str = Query(""),
    bucket: str = Query(""),
    verified_only: bool = Query(False),
    latino_only: bool = Query(False),
    page: int = Query(1, ge=1),
    page_size: int = Query(40, ge=1, le=100),
) -> JSONResponse:
    res = db.query_channels(
        country=country,
        category=category,
        language=language,
        search=search,
        page=page,
        page_size=page_size,
        verified_only=verified_only,
        latino_only=latino_only,
        live_bucket=bucket,
    )
    return JSONResponse({"ok": True, **res})


@app.get("/api/247/channels")
async def api_247_channels() -> JSONResponse:
    """Devuelve seccion exclusiva 24/7 (oficiales latinos + canales virtuales continuos calculados por hora actual)."""
    return JSONResponse(channels_247.build_247_hub())


@app.get("/api/series/peruvian")
async def api_peruvian_series() -> JSONResponse:
    """Devuelve seccion especial Series Peruanas enriquecidas con TMDB (separando reproducibles vs pendientes)."""
    data = curated_series.load_cached_curated_series()
    return JSONResponse({"ok": True, "items": data.get("peruvian_series") or [], "stats": data.get("stats") or {}})


@app.get("/api/series/priority")
async def api_priority_series() -> JSONResponse:
    """Devuelve Series Internacionales Prioritarias enriquecidas con TMDB (separando reproducibles vs pendientes)."""
    data = curated_series.load_cached_curated_series()
    return JSONResponse({"ok": True, "items": data.get("international_priority_series") or [], "stats": data.get("stats") or {}})


@app.get("/api/collections/dragon-ball")
async def api_dragon_ball_universe() -> JSONResponse:
    """Devuelve la coleccion Dragon Ball Universe (7 series + peliculas/especiales en orden cronologico)."""
    data = dragon_ball_collection.load_cached_dragon_ball()
    return JSONResponse({"ok": True, **data})


@app.post("/api/admin/latino-dedup")
async def admin_latino_dedup(request: Request) -> JSONResponse:
    _require_admin(request)
    res = latino_dedup.run_latino_filter_and_dedup()
    return JSONResponse(res)


@app.get("/api/export/autonomous-catalog")
async def api_export_autonomous_catalog(
    max_channels: int = Query(180, ge=20, le=500),
    max_movies: int = Query(80, ge=10, le=250),
    max_series: int = Query(35, ge=5, le=120),
    since: int = Query(0, ge=0),
) -> JSONResponse:
    """Exporta catalogo compacto 100% verificado y sin claves privadas para Modo Autonomo o actualizacion incremental."""
    data = db.export_autonomous_catalog(max_channels=max_channels, max_movies=max_movies, max_series=max_series, since=since)
    return JSONResponse({"ok": True, **data})


@app.post("/api/admin/audit-clean")
async def admin_audit_clean(request: Request) -> JSONResponse:
    """Ejecuta auditoria de calidad v7.0 (excluye clips/trailers, series <2 eps y canales clon)."""
    _require_admin(request)
    res = db.audit_and_clean_catalog()
    return JSONResponse(res)


@app.post("/api/playback-error")
async def api_report_playback_error(payload: Dict[str, Any] = Body(...)) -> JSONResponse:
    """Registra errores de reproduccion enviados por Samsung AVPlay / HTML5 para diagnostico."""
    title = source_engine.sanitize_text(payload.get("title") or "Stream", 150)
    code = source_engine.sanitize_text(payload.get("error_code") or "ERR", 60)
    msg = source_engine.sanitize_text(payload.get("error_message") or "", 260)
    db.log_playback_error(
        entity_type=str(payload.get("entity_type") or "channel"),
        entity_id=str(payload.get("entity_id") or ""),
        title=title,
        stream_url=str(payload.get("stream_url") or ""),
        engine=str(payload.get("engine") or "avplay"),
        error_code=code,
        error_message=msg,
        device_info=str(payload.get("device_info") or ""),
    )
    logger.warning("PlaybackError [%s] %s (%s): %s", payload.get("engine"), title, code, msg)
    return JSONResponse({"ok": True})


@app.get("/api/tvmaze/shows")
async def api_tvmaze_shows(page: int = Query(0, ge=0, le=20), q: str = Query("")) -> JSONResponse:
    try:
        shows = await source_engine.fetch_tvmaze_shows(page=page, query=q.strip())
        return JSONResponse({"ok": True, "source": "TVmaze", "items": shows})
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Error consultando TVmaze: {exc}")


@app.get("/api/tvmaze/episodes")
async def api_tvmaze_episodes(tvmaze_id: int = Query(..., ge=1)) -> JSONResponse:
    try:
        data = await source_engine.fetch_tvmaze_episodes(tvmaze_id)
        return JSONResponse({"ok": True, "tvmaze_id": tvmaze_id, **data})
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Error consultando episodios TVmaze: {exc}")


@app.get("/api/omdb/enrich")
async def api_omdb_enrich(title: str = Query(""), year: str = Query(""), imdb_id: str = Query("")) -> JSONResponse:
    cfg = _load_admin_config()
    key = (os.environ.get("OMDB_API_KEY") or str(cfg.get("omdb_api_key") or "")).strip()
    if not key:
        return JSONResponse({"ok": False, "configured": False, "detail": "OMDB_API_KEY no configurada en el backend."})
    data = await source_engine.fetch_omdb_enrichment(title=title, year=year, imdb_id=imdb_id, api_key=key)
    return JSONResponse({"ok": bool(data), "configured": True, "data": data})


@app.post("/api/stream-error")
async def report_stream_error(payload: Dict[str, Any] = Body(...)) -> JSONResponse:
    """Registra fallo temporal de reproduccion reportado por el TV con recuperacion controlada (sin borrado)."""
    url = str(payload.get("url") or "").strip()
    err = source_engine.sanitize_text(payload.get("error") or "playback_error", 180)
    if not url:
        return JSONResponse({"ok": False})
    now = int(time.time())
    with db._DB_LOCK:
        conn = db.get_conn()
        try:
            row = conn.execute("SELECT id, consecutive_fails, fail_count, format, quality, is_geo_blocked FROM streams WHERE url = ? LIMIT 1", (url,)).fetchone()
            if row:
                cf = int(row["consecutive_fails"] or 0) + 1
                tf = int(row["fail_count"] or 0) + 1
                backoff = source_engine.RETRY_BACKOFF_SECONDS[min(cf - 1, len(source_engine.RETRY_BACKOFF_SECONDS) - 1)]
                score = source_engine.compute_stream_score(fmt=row["format"], quality=row["quality"], consecutive_fails=cf, is_geo_blocked=bool(row["is_geo_blocked"]))
                conn.execute(
                    "UPDATE streams SET status = ?, fail_count = ?, consecutive_fails = ?, next_retry_at = ?, score = ?, last_checked_at = ?, last_error = ? WHERE id = ?",
                    ("degraded" if cf == 1 else "offline", tf, cf, now + backoff, score, now, err, row["id"]),
                )
                conn.commit()
        finally:
            conn.close()
    return JSONResponse({"ok": True})


@app.get("/api/admin/state")
async def admin_get_state(request: Request) -> JSONResponse:
    _require_admin(request)
    cfg = _load_admin_config()
    _, tmdb_src = _get_protected_tmdb_key()
    omdb_ok = bool((os.environ.get("OMDB_API_KEY") or str(cfg.get("omdb_api_key") or "")).strip())
    cat = catalog_manager.load_catalog()
    safe_cfg = {
        "preferred_lang": cfg.get("preferred_lang", "es-MX"),
        "epg_url": cfg.get("epg_url", ""),
        "auto_refresh_minutes": cfg.get("auto_refresh_minutes", 60),
        "timezone": db.get_setting("timezone", "America/Lima"),
    }
    return JSONResponse(
        {
            "ok": True,
            "tmdb_configured": tmdb_src != "none",
            "tmdb_source": tmdb_src,
            "omdb_configured": omdb_ok,
            "config": safe_cfg,
            "sources": cfg.get("sources", []),
            "providers": db.list_providers(),
            "catalog": cat,
            "db_stats": db.get_db_stats(),
            "inventory": db.get_inventory_report(),
            "backups": db.list_backups(),
            "playback_errors": db.get_playback_errors(40),
            "adapters": adapter_registry.list_registered_types(),
            "ffprobe_available": bool(media_validator.find_ffprobe()),
            "uptime_seconds": int(time.time() - _SERVER_START_TIME),
            "scheduler": sync_scheduler.get_scheduler_status(),
            "sync_logs": db.get_sync_logs(25),
            "failed_streams": db.get_failed_streams(30),
        }
    )


@app.post("/api/admin/providers/{provider_id}/sync")
async def admin_sync_single_provider(request: Request, provider_id: str) -> JSONResponse:
    """Sincroniza un proveedor individualmente desde el Panel Admin."""
    _require_admin(request)
    providers = db.list_providers()
    target = next((p for p in providers if p["id"] == provider_id), None)
    if not target:
        raise HTTPException(status_code=404, detail="Proveedor no encontrado.")
    res = await adapter_registry.sync_provider_with_adapter(target)
    if res.get("ok"):
        db.save_catalog_snapshot()
    logger.info("Admin sync provider %s -> %s", provider_id, res)
    return JSONResponse({"ok": bool(res.get("ok")), "provider_id": provider_id, "result": res})


@app.post("/api/admin/providers/add")
async def admin_add_provider(request: Request, payload: Dict[str, Any] = Body(...)) -> JSONResponse:
    """Agrega un proveedor modular (Jellyfin, Emby, Plex, Xtream, M3U VOD, M3U, JSON, XMLTV) sin reinstalar el .wgt."""
    _require_admin(request)
    ptype = str(payload.get("type") or "").strip().lower()
    if ptype not in adapter_registry.list_registered_types():
        raise HTTPException(status_code=400, detail=f"Tipo no soportado: {ptype}")
    name = source_engine.sanitize_text(payload.get("name") or f"Proveedor {ptype}", 90)
    url = str(payload.get("url") or "").strip()
    if not url.startswith("local://"):
        ok_u, err_u = source_engine.validate_url(url, allow_private_lan=True)
        if not ok_u:
            raise HTTPException(status_code=400, detail=f"URL invalida: {err_u}")
    cfg = payload.get("config") if isinstance(payload.get("config"), dict) else {}
    pid = f"prov_custom_{ptype}_{int(time.time() * 1000)}"
    db.upsert_provider(
        {
            "id": pid,
            "name": name,
            "type": ptype,
            "url": url,
            "priority": int(payload.get("priority", 90)),
            "enabled": 1,
            "config": cfg,
        }
    )
    logger.info("Admin added modular provider %s (%s)", pid, ptype)
    return JSONResponse({"ok": True, "id": pid})


@app.post("/api/admin/validate-media")
async def admin_validate_media(
    request: Request,
    batch_size: int = Query(80, ge=10, le=300),
) -> JSONResponse:
    _require_admin(request)
    deduped = media_validator.deduplicate_stream_urls()
    res = await media_validator.run_progressive_validation(batch_size=batch_size, concurrency=14)
    return JSONResponse({"ok": True, "deduped_streams": deduped, **res})


@app.post("/api/admin/tmdb-enrich")
async def admin_tmdb_enrich(request: Request, max_items: int = Query(25, ge=5, le=60)) -> JSONResponse:
    _require_admin(request)
    lang = db.get_setting("preferred_lang", "es-MX")
    res = await tmdb_matcher.enrich_catalog_with_tmdb(max_items=max_items, language=lang)
    return JSONResponse(res)


@app.post("/api/admin/backups")
async def admin_create_backup(request: Request) -> JSONResponse:
    _require_admin(request)
    res = db.backup_database("manual")
    return JSONResponse(res)


@app.post("/api/admin/backups/restore")
async def admin_restore_backup(request: Request, payload: Dict[str, Any] = Body(...)) -> JSONResponse:
    _require_admin(request)
    fname = str(payload.get("filename") or "").strip()
    res = db.restore_database(fname)
    if not res.get("ok"):
        raise HTTPException(status_code=400, detail=res.get("error", "Error restaurando backup"))
    return JSONResponse(res)


@app.get("/api/admin/playback-errors")
async def admin_playback_errors(request: Request, limit: int = Query(50, ge=1, le=200)) -> JSONResponse:
    _require_admin(request)
    return JSONResponse({"ok": True, "items": db.get_playback_errors(limit)})


@app.post("/api/admin/config")
async def admin_save_config(request: Request, payload: Dict[str, Any] = Body(...)) -> JSONResponse:
    _require_admin(request)
    cfg = _load_admin_config()
    new_key = str(payload.get("tmdb_api_key") or "").strip()
    if new_key:
        cfg["tmdb_api_key"] = new_key
        _TMDB_MEM_CACHE.clear()
    new_omdb = str(payload.get("omdb_api_key") or "").strip()
    if new_omdb:
        cfg["omdb_api_key"] = new_omdb
    new_admin_pw = str(payload.get("new_admin_password") or "").strip()
    if new_admin_pw and len(new_admin_pw) >= 8:
        salt = secrets.token_hex(16)
        cfg["admin_password_salt"] = salt
        cfg["admin_password_hash"] = _hash_password(new_admin_pw, salt)
        cfg.pop("admin_password", None)
    if payload.get("preferred_lang") in ("es-MX", "es-ES"):
        cfg["preferred_lang"] = payload["preferred_lang"]
    if "epg_url" in payload:
        epg_u = str(payload.get("epg_url") or "").strip()
        if epg_u:
            ok_u, err_u = source_engine.validate_url(epg_u, allow_private_lan=False)
            if not ok_u:
                raise HTTPException(status_code=400, detail=f"URL EPG rechazada: {err_u}")
        cfg["epg_url"] = epg_u
    if "timezone" in payload and str(payload.get("timezone") or "").strip():
        db.set_setting("timezone", source_engine.sanitize_text(payload["timezone"], 64))
    if "auto_refresh_minutes" in payload:
        try:
            cfg["auto_refresh_minutes"] = max(0, int(payload.get("auto_refresh_minutes", 60)))
        except Exception:
            cfg["auto_refresh_minutes"] = 60
    if isinstance(payload.get("sync_frequencies"), dict):
        db.set_setting("sync_frequencies", payload["sync_frequencies"])
    _save_admin_config(cfg)
    _, tmdb_src = _get_protected_tmdb_key()
    return JSONResponse({"ok": True, "tmdb_configured": tmdb_src != "none", "tmdb_source": tmdb_src})


@app.post("/api/admin/sources")
async def admin_add_source(request: Request, payload: Dict[str, Any] = Body(...)) -> JSONResponse:
    _require_admin(request)
    src_type = str(payload.get("type") or "m3u").strip().lower()
    if src_type not in ("m3u", "jellyfin", "xtream"):
        raise HTTPException(status_code=400, detail="Tipo de fuente no soportado (m3u, jellyfin o xtream).")
    name = source_engine.sanitize_text(payload.get("name") or f"Fuente {src_type.upper()}", 80)

    entry: Dict[str, Any] = {
        "id": f"adm_{src_type}_{int(time.time() * 1000)}",
        "type": src_type,
        "name": name,
        "enabled": bool(payload.get("enabled", True)),
        "fromAdmin": True,
    }
    if src_type == "m3u":
        url = str(payload.get("url") or "").strip()
        ok_u, err_u = source_engine.validate_url(url, allow_private_lan=False)
        if not ok_u:
            raise HTTPException(status_code=400, detail=f"URL M3U rechazada: {err_u}")
        entry["url"] = url
        db.upsert_provider({"id": entry["id"], "name": name, "type": "m3u", "url": url, "priority": 85, "enabled": True})
    elif src_type == "jellyfin":
        srv = str(payload.get("server") or "").strip().rstrip("/")
        uid = str(payload.get("userId") or payload.get("user") or "").strip()
        key = str(payload.get("apiKey") or payload.get("pass") or "").strip()
        ok_u, err_u = source_engine.validate_url(srv, allow_private_lan=True)
        if not ok_u or not uid or not key:
            raise HTTPException(status_code=400, detail="Completa servidor valido, User ID y API Key de Jellyfin.")
        entry["server"] = srv
        entry["userId"] = uid
        entry["apiKey"] = key
    else:
        srv = str(payload.get("server") or "").strip().rstrip("/")
        usr = str(payload.get("user") or "").strip()
        pwd = str(payload.get("pass") or "").strip()
        ok_u, err_u = source_engine.validate_url(srv, allow_private_lan=True)
        if not ok_u or not usr or not pwd:
            raise HTTPException(status_code=400, detail="Completa servidor valido, usuario y contrasena Xtream.")
        entry["server"] = srv
        entry["user"] = usr
        entry["pass"] = pwd

    cfg = _load_admin_config()
    cfg["sources"].insert(0, entry)
    _save_admin_config(cfg)
    return JSONResponse({"ok": True, "source": entry})


@app.patch("/api/admin/sources/{source_id}")
async def admin_toggle_source(request: Request, source_id: str) -> JSONResponse:
    _require_admin(request)
    cfg = _load_admin_config()
    for s in cfg["sources"]:
        if s.get("id") == source_id:
            s["enabled"] = not bool(s.get("enabled", True))
            _save_admin_config(cfg)
            db.toggle_provider(source_id)
            return JSONResponse({"ok": True, "source": s})
    raise HTTPException(status_code=404, detail="Fuente no encontrada.")


@app.delete("/api/admin/sources/{source_id}")
async def admin_delete_source(request: Request, source_id: str) -> JSONResponse:
    _require_admin(request)
    cfg = _load_admin_config()
    before = len(cfg["sources"])
    cfg["sources"] = [s for s in cfg["sources"] if s.get("id") != source_id]
    if len(cfg["sources"]) == before:
        raise HTTPException(status_code=404, detail="Fuente no encontrada.")
    _save_admin_config(cfg)
    db.delete_provider(source_id)
    return JSONResponse({"ok": True, "deleted": source_id})


@app.post("/api/admin/providers")
async def admin_add_provider(request: Request, payload: Dict[str, Any] = Body(...)) -> JSONResponse:
    _require_admin(request)
    url = str(payload.get("url") or "").strip()
    if not url.startswith("local://"):
        ok_u, err_u = source_engine.validate_url(url, allow_private_lan=False)
        if not ok_u:
            raise HTTPException(status_code=400, detail=f"URL de proveedor rechazada: {err_u}")
    saved = db.upsert_provider(payload)
    return JSONResponse({"ok": True, "provider": saved})


@app.patch("/api/admin/providers/{provider_id}")
async def admin_toggle_provider(request: Request, provider_id: str) -> JSONResponse:
    _require_admin(request)
    updated = db.toggle_provider(provider_id)
    if not updated:
        raise HTTPException(status_code=404, detail="Proveedor no encontrado.")
    return JSONResponse({"ok": True, "provider": updated})


@app.delete("/api/admin/providers/{provider_id}")
async def admin_delete_provider(request: Request, provider_id: str) -> JSONResponse:
    _require_admin(request)
    if not db.delete_provider(provider_id):
        raise HTTPException(status_code=404, detail="Proveedor no encontrado.")
    return JSONResponse({"ok": True, "deleted": provider_id})


@app.post("/api/admin/sync/{job_type}")
async def admin_trigger_sync(request: Request, job_type: str) -> JSONResponse:
    _require_admin(request)
    res = await sync_scheduler.run_job_now(job_type)
    return JSONResponse({"ok": bool(res.get("ok")), "result": res, "db_stats": db.get_db_stats()})


@app.post("/api/admin/import-json")
async def admin_import_json_catalog(request: Request, payload: Dict[str, Any] = Body(...)) -> JSONResponse:
    _require_admin(request)
    added_ch = 0
    added_mv = 0
    added_ser = 0
    for ch in payload.get("channels") or []:
        if not isinstance(ch, dict) or not ch.get("url"):
            continue
        ok_u, _ = source_engine.validate_url(str(ch["url"]), allow_private_lan=False)
        if not ok_u:
            continue
        _, is_new = db.upsert_channel_and_stream(ch, {"url": ch["url"], "format": source_engine.detect_stream_format(ch["url"]), "score": 80.0})
        if is_new:
            added_ch += 1
    for mv in payload.get("movies") or []:
        if isinstance(mv, dict) and mv.get("title"):
            db.upsert_movie(mv, mv.get("mirrors") or [])
            added_mv += 1
    for ser in payload.get("series") or []:
        if isinstance(ser, dict) and ser.get("title"):
            db.upsert_series(ser)
            added_ser += 1
    db.log_sync("json_import", "ok", processed=added_ch + added_mv + added_ser, added=added_ch + added_mv + added_ser, message=f"JSON importado: {added_ch} canales, {added_mv} peliculas, {added_ser} series")
    return JSONResponse({"ok": True, "channels": added_ch, "movies": added_mv, "series": added_ser})


@app.post("/api/admin/catalog/add-vod")
async def admin_add_vod(request: Request, payload: Dict[str, Any] = Body(...)) -> JSONResponse:
    _require_admin(request)
    section = str(payload.get("section") or "movies").strip().lower()
    if section not in ("movies", "series", "anime", "channels_24_7"):
        section = "movies"
    title = source_engine.sanitize_text(payload.get("title") or "", 140)
    url = str(payload.get("url") or "").strip()
    ok_u, err_u = source_engine.validate_url(url, allow_private_lan=True)
    if not title or not ok_u:
        raise HTTPException(status_code=400, detail=f"Titulo o URL invalida: {err_u}")

    lang = source_engine.sanitize_text(payload.get("language") or "Latino", 40)
    category = source_engine.sanitize_text(payload.get("category") or "Estrenos", 50)
    poster = str(payload.get("poster") or "").strip()
    license_lbl = source_engine.sanitize_text(payload.get("license") or "Fuente Autorizada", 80)
    tmdb_raw = str(payload.get("tmdb_id") or "").strip()
    fmt = source_engine.detect_stream_format(url)
    mirror_obj = {"server": f"{license_lbl} ({fmt})", "lang": lang, "format": fmt, "url": url}

    entry: Dict[str, Any] = {
        "title": title,
        "poster": poster,
        "backdrop": "",
        "description": f"{title} — {license_lbl}.",
        "language": lang,
        "category": category,
        "license": license_lbl,
    }
    if tmdb_raw.isdigit():
        entry["tmdb_id"] = int(tmdb_raw)

    if section in ("movies", "channels_24_7"):
        entry["mirrors"] = [mirror_obj]
        if section == "channels_24_7":
            entry["group"] = category
            entry["country"] = str(payload.get("country") or "PE").upper()[:3]
            entry["logo"] = poster
    else:
        entry["seasons"] = [
            {
                "season": int(payload.get("season") or 1),
                "episodes": [
                    {
                        "episode": int(payload.get("episode") or 1),
                        "title": source_engine.sanitize_text(payload.get("episode_title") or "Episodio 1", 100),
                        "mirrors": [mirror_obj],
                    }
                ],
            }
        ]

    saved = catalog_manager.upsert_catalog_entry(section, entry)
    if section == "movies":
        db.upsert_movie(saved, saved.get("mirrors") or [])
    elif section in ("series", "anime"):
        saved_copy = dict(saved)
        saved_copy["is_anime"] = section == "anime"
        db.upsert_series(saved_copy)
    elif section == "channels_24_7":
        db.upsert_channel_and_stream({"display_name": title, "country_code": entry.get("country", "PE"), "category_id": "entertainment", "is_247": True, "logo_url": poster}, mirror_obj)
    return JSONResponse({"ok": True, "section": section, "item": saved})


@app.post("/api/admin/test-stream")
async def admin_test_stream(request: Request, payload: Dict[str, Any] = Body(...)) -> JSONResponse:
    _require_admin(request)
    target = str(payload.get("url") or "").strip()
    ok_u, err_u = source_engine.validate_url(target, allow_private_lan=True)
    if not ok_u:
        return JSONResponse({"reachable": False, "error": err_u})
    headers = _build_upstream_headers(target, "")
    t0 = time.time()
    async with httpx.AsyncClient(follow_redirects=True, timeout=8.0, verify=True) as client:
        try:
            req = client.build_request("GET", target, headers=headers)
            resp = await client.send(req, stream=True)
            status = resp.status_code
            ctype = resp.headers.get("content-type", "")
            await resp.aclose()
            return JSONResponse({"reachable": 200 <= status < 400, "status": status, "content_type": ctype, "latency_ms": int((time.time() - t0) * 1000)})
        except Exception as exc:
            return JSONResponse({"reachable": False, "error": str(exc)})


# --- PROXY PROTEGIDO TMDB API v3 (La API Key nunca sale del servidor) ---

@app.get("/api/tmdb/status")
async def tmdb_status() -> JSONResponse:
    _, src = _get_protected_tmdb_key()
    return JSONResponse({"ok": True, "configured": src != "none", "source": src})


@app.get("/api/tmdb/discover")
async def tmdb_discover(
    section: str = Query("movies", description="movies, series o anime"),
    tab: str = Query("trending", description="trending, now_playing, popular o genreId"),
    page: int = Query(1, ge=1, le=20),
    lang: str = Query("es-MX"),
    region: str = Query("PE"),
) -> JSONResponse:
    language = "es-ES" if lang == "es-ES" else "es-MX"
    eff_region = (region or os.environ.get("TMDB_REGION") or "PE").strip().upper()[:2] or "PE"
    force_anime = section == "anime"
    media_type = "movie" if section == "movies" else "tv"

    if force_anime:
        anime_genres = "16"
        if tab and tab not in ("trending", "now_playing", "popular", "16"):
            tv_map = {"28": "10759", "878": "10765", "27": "9648", "53": "80"}
            anime_genres = "16," + tv_map.get(tab, tab)
        sort_by = "first_air_date.desc" if tab == "now_playing" else "popularity.desc"
        data = await _tmdb_get_cached(
            "/discover/tv",
            {
                "language": language,
                "sort_by": sort_by,
                "with_genres": anime_genres,
                "with_original_language": "ja",
                "page": page,
            },
        )
    elif tab == "trending":
        data = await _tmdb_get_cached(f"/trending/{media_type}/week", {"language": language, "page": page})
    elif tab == "now_playing":
        ep = "/movie/now_playing" if media_type == "movie" else "/tv/on_the_air"
        p_np: Dict[str, Any] = {"language": language, "page": page}
        if media_type == "movie":
            p_np["region"] = eff_region
        data = await _tmdb_get_cached(ep, p_np)
    elif tab == "popular":
        ep = "/movie/popular" if media_type == "movie" else "/tv/popular"
        p_pop: Dict[str, Any] = {"language": language, "page": page}
        if media_type == "movie":
            p_pop["region"] = eff_region
        data = await _tmdb_get_cached(ep, p_pop)
    elif tab == "korean":
        data = await _tmdb_get_cached(
            f"/discover/{media_type}",
            {"language": language, "sort_by": "popularity.desc", "with_original_language": "ko", "page": page},
        )
    elif tab == "latam":
        p_lat: Dict[str, Any] = {"language": language, "sort_by": "popularity.desc", "with_original_language": "es", "page": page}
        if media_type == "movie":
            p_lat["region"] = eff_region
        data = await _tmdb_get_cached(f"/discover/{media_type}", p_lat)
    elif tab == "international":
        data = await _tmdb_get_cached(
            f"/discover/{media_type}",
            {"language": language, "sort_by": "vote_average.desc", "vote_count.gte": 150, "page": page},
        )
    else:
        tv_map = {"28": "10759", "12": "10759", "878": "10765", "27": "9648", "35": "35", "53": "80", "16": "16", "18": "18", "99": "99", "10751": "10751", "10749": "10749"}
        gid = tv_map.get(tab, tab) if media_type == "tv" else tab
        p_gen: Dict[str, Any] = {"language": language, "sort_by": "popularity.desc", "with_genres": gid, "page": page}
        if media_type == "movie":
            p_gen["region"] = eff_region
        data = await _tmdb_get_cached(f"/discover/{media_type}", p_gen)
    return JSONResponse(data)


@app.get("/api/tmdb/home-feed")
async def tmdb_home_feed(
    lang: str = Query("es-MX"),
    region: str = Query("PE"),
) -> JSONResponse:
    """Devuelve estrenos, tendencias y peliculas/series populares en es-MX y region PE enlazados a fuentes autorizadas."""
    language = "es-ES" if lang == "es-ES" else "es-MX"
    eff_region = (region or os.environ.get("TMDB_REGION") or "PE").strip().upper()[:2] or "PE"
    data = await tmdb_matcher.fetch_tmdb_highlights(language=language, region=eff_region)
    return JSONResponse({"ok": bool(data.get("ok")), **data})


@app.get("/api/tmdb/search")
async def tmdb_search(
    query: str = Query(..., min_length=1),
    media_type: str = Query("multi", description="multi, movie o tv"),
    year: str = Query(""),
    page: int = Query(1, ge=1, le=5),
    lang: str = Query("es-MX"),
) -> JSONResponse:
    language = "es-ES" if lang == "es-ES" else "es-MX"
    mt = media_type if media_type in ("multi", "movie", "tv") else "multi"
    params: Dict[str, Any] = {"language": language, "query": query.strip(), "page": page, "include_adult": "false"}
    if year and mt == "movie":
        params["year"] = year.strip()
    data = await _tmdb_get_cached(f"/search/{mt}", params)
    return JSONResponse(data)


@app.get("/api/tmdb/detail")
async def tmdb_detail(
    tmdb_id: str = Query(...),
    media_type: str = Query("movie"),
    lang: str = Query("es-MX"),
) -> JSONResponse:
    language = "es-ES" if lang == "es-ES" else "es-MX"
    mt = "tv" if media_type == "tv" else "movie"
    data = await _tmdb_get_cached(
        f"/{mt}/{tmdb_id.strip()}",
        {"language": language, "append_to_response": "credits,videos,recommendations"},
    )
    return JSONResponse(data)


@app.get("/api/tmdb/season")
async def tmdb_season(
    tmdb_id: str = Query(...),
    season: int = Query(1, ge=1),
    lang: str = Query("es-MX"),
) -> JSONResponse:
    language = "es-ES" if lang == "es-ES" else "es-MX"
    data = await _tmdb_get_cached(f"/tv/{tmdb_id.strip()}/season/{season}", {"language": language})
    return JSONResponse(data)


# --- PARSER XMLTV EPG EN SERVIDOR (Soporta .xml y .xml.gz sin saturar RAM del TV) ---

@app.get("/api/epg/fetch")
async def fetch_epg_xmltv(url: str = Query(..., description="URL XMLTV (.xml o .xml.gz)")) -> JSONResponse:
    target = url.strip()
    ok_u, err_u = source_engine.validate_url(target, allow_private_lan=False)
    if not ok_u:
        raise HTTPException(status_code=400, detail=f"URL XMLTV invalida: {err_u}")

    now = time.time()
    cached = _EPG_MEM_CACHE.get(target)
    if cached and cached[0] > now:
        return JSONResponse(cached[1])

    async with httpx.AsyncClient(follow_redirects=True, timeout=25.0, verify=True) as client:
        try:
            resp = await client.get(target, headers={"User-Agent": DEFAULT_USER_AGENT})
            resp.raise_for_status()
            raw_bytes = resp.content
        except Exception as exc:
            raise HTTPException(status_code=502, detail=f"Error descargando EPG XMLTV: {exc}")

    try:
        parsed = _parse_xmltv_bytes(raw_bytes)
        parsed["timezone"] = db.get_setting("timezone", "America/Lima")
    except Exception as exc:
        raise HTTPException(status_code=422, detail=f"XMLTV invalido o corrupto: {exc}")

    _EPG_MEM_CACHE[target] = (now + _EPG_CACHE_TTL_S, parsed)
    db.log_sync("epg_fetch", "ok", processed=parsed.get("programmes", 0), added=parsed.get("channels", 0), message=f"EPG XMLTV cargada ({parsed.get('channels', 0)} canales)")
    return JSONResponse(parsed)


@app.get("/api/catalog")
async def get_catalog(
    section: str = Query("", description="Opcional: movies, series, anime o channels_24_7"),
) -> JSONResponse:
    cat = catalog_manager.load_catalog()
    db_cat = db.export_playable_catalog()
    m3u_24_7 = catalog_manager.load_m3u_24_7_urls()

    def _merge_unique(primary: List[Dict[str, Any]], extra: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
        seen_ids = {str(x.get("id") or "") for x in primary}
        out = list(primary)
        for item in extra:
            iid = str(item.get("id") or "")
            if iid and iid not in seen_ids:
                seen_ids.add(iid)
                out.append(item)
        return out

    movies = _merge_unique(cat["movies"], db_cat["movies"])
    series = _merge_unique(cat["series"], db_cat["series"])
    anime = _merge_unique(cat["anime"], db_cat["anime"])
    merged = {"movies": movies, "series": series, "anime": anime, "channels_24_7": cat["channels_24_7"]}

    if section in ("movies", "series", "anime", "channels_24_7"):
        return JSONResponse({"ok": True, section: merged[section], "m3u_24_7": m3u_24_7})
    return JSONResponse(
        {
            "ok": True,
            "movies": movies,
            "series": series,
            "anime": anime,
            "channels_24_7": cat["channels_24_7"],
            "m3u_24_7": m3u_24_7,
            "total": len(movies) + len(series) + len(anime) + len(cat["channels_24_7"]),
        }
    )


@app.get("/api/inventory")
async def get_inventory() -> JSONResponse:
    """Devuelve inventario real por pais, idioma y proveedor desde SQLite."""
    return JSONResponse({"ok": True, **db.get_inventory_report()})


@app.post("/api/catalog/import-page")
async def import_page_to_catalog(payload: Dict[str, Any] = Body(...)) -> JSONResponse:
    page_url = str(payload.get("url") or "").strip()
    if not page_url.startswith(("http://", "https://")):
        raise HTTPException(status_code=400, detail="URL invalida para importar.")

    section = str(payload.get("section") or "movies").strip().lower()
    if section not in ("movies", "series", "anime"):
        section = "movies"

    language = str(payload.get("language") or "Latino").strip()
    category = str(payload.get("category") or "Estrenos").strip()
    custom_title = str(payload.get("title") or "").strip()

    try:
        extracted = await catalog_manager.extract_from_webpage(page_url, default_lang=language)
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"No se pudo leer la pagina: {exc}")

    mirrors = extracted.get("mirrors", [])
    if not mirrors:
        raise HTTPException(
            status_code=404,
            detail="No se detectaron servidores Streamwish, Vidhide, Filemoon ni flujos de video en esa pagina.",
        )

    title = custom_title or extracted["title"]
    if section == "movies":
        entry: Dict[str, Any] = {
            "title": title,
            "year": extracted.get("year") or "",
            "poster": extracted.get("poster") or "",
            "backdrop": "",
            "description": extracted.get("description") or "",
            "language": language,
            "category": category,
            "mirrors": mirrors,
        }
    else:
        season_num = int(payload.get("season") or 1)
        ep_num = int(payload.get("episode") or 1)
        entry = {
            "title": title,
            "year": extracted.get("year") or "",
            "poster": extracted.get("poster") or "",
            "backdrop": "",
            "description": extracted.get("description") or "",
            "language": language,
            "category": category,
            "seasons": [
                {
                    "season": season_num,
                    "episodes": [
                        {
                            "episode": ep_num,
                            "title": f"Episodio {ep_num}",
                            "mirrors": mirrors,
                        }
                    ],
                }
            ],
        }

    saved = catalog_manager.upsert_catalog_entry(section, entry)
    return JSONResponse({"ok": True, "section": section, "mirrors_found": len(mirrors), "item": saved})


@app.post("/api/catalog/add")
async def add_catalog_item(payload: Dict[str, Any] = Body(...)) -> JSONResponse:
    section = str(payload.get("section") or "movies").strip().lower()
    item = payload.get("item")
    if not isinstance(item, dict) or not item.get("title"):
        raise HTTPException(status_code=400, detail="Debes enviar { section, item: { title, ... } }.")
    saved = catalog_manager.upsert_catalog_entry(section, item)
    return JSONResponse({"ok": True, "section": section, "item": saved})


@app.delete("/api/catalog/{item_id}")
async def delete_catalog_item(item_id: str) -> JSONResponse:
    removed = catalog_manager.delete_catalog_entry(item_id)
    if not removed:
        raise HTTPException(status_code=404, detail="Elemento no encontrado en catalog.json.")
    return JSONResponse({"ok": True, "deleted": item_id})


@app.post("/api/catalog/import-category")
async def import_category_to_catalog(payload: Dict[str, Any] = Body(...)) -> JSONResponse:
    """Importa masivamente hasta 25 fichas desde una pagina de categoria con BeautifulSoup4."""
    cat_url = str(payload.get("url") or "").strip()
    if not cat_url.startswith(("http://", "https://")):
        raise HTTPException(status_code=400, detail="URL de categoria invalida.")
    section = str(payload.get("section") or "movies").strip().lower()
    if section not in ("movies", "series", "anime"):
        section = "movies"
    language = str(payload.get("language") or "Latino").strip()
    category_label = str(payload.get("category") or "Estrenos").strip()
    max_items = int(payload.get("max_items") or 25)

    try:
        items = await catalog_manager.import_category_pages(
            cat_url, section=section, language=language, category_label=category_label, max_items=max_items
        )
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Error importando categoria: {exc}")

    if not items:
        raise HTTPException(
            status_code=404,
            detail="No se encontraron fichas con servidores reproducibles en esa pagina de categoria.",
        )

    return JSONResponse({"ok": True, "imported_count": len(items), "section": section, "items": items})


async def _try_extract_stream_from_embed(client: httpx.AsyncClient, embed_url: str, referer_hint: str = "") -> Optional[Dict[str, str]]:
    """Intenta resolver un enlace embed (hasta 2 saltos iframe + desofuscador P.A.C.K.E.R.)."""
    target = (embed_url or "").strip()
    if not target.startswith(("http://", "https://")):
        return None
    eff_ref = referer_hint.strip() or (_origin_of(target) + "/")
    if DIRECT_MEDIA_RE.search(target):
        return {"stream": target, "referer": eff_ref}

    headers = _build_upstream_headers(target, eff_ref)
    headers["Accept"] = "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8"

    try:
        resp = await client.get(target, headers=headers)
        if resp.status_code >= 400:
            return None
        cur_url = str(resp.url)
        cur_ref = _origin_of(cur_url) + "/"
        html = resp.text
        stream = extract_stream_url(html)
        if stream:
            return {"stream": stream, "referer": cur_ref}

        # Hasta 2 saltos de iframe interno
        for _ in range(2):
            im = IFRAME_RE.search(html)
            if not im:
                break
            next_u = urljoin(cur_url, im.group(1))
            n_resp = await client.get(next_u, headers=_build_upstream_headers(next_u, cur_url))
            if n_resp.status_code >= 400:
                break
            cur_url = str(n_resp.url)
            cur_ref = _origin_of(cur_url) + "/"
            html = n_resp.text
            stream = extract_stream_url(html)
            if stream:
                return {"stream": stream, "referer": cur_ref}
    except Exception:
        return None
    return None


@app.get("/api/resolve-tmdb")
async def resolve_by_tmdb(
    type: str = Query("movie", description="movie o tv"),
    tmdb_id: str = Query(..., description="ID numerico de TMDB"),
    season: int = Query(1, description="Temporada para series/anime"),
    episode: int = Query(1, description="Episodio para series/anime"),
    lang: str = Query("es-MX", description="Idioma preferido: es-MX o es-ES"),
    title: str = Query("", description="Titulo opcional para coincidencia en catalog.json"),
) -> JSONResponse:
    media_type = "tv" if type.lower() in ("tv", "series", "anime") else "movie"
    clean_id = str(tmdb_id).strip()
    if not clean_id:
        raise HTTPException(status_code=400, detail="Falta tmdb_id.")

    tmdb_cache_key = f"tmdb:{media_type}:{clean_id}:s{season}:e{episode}:{(lang or 'es-MX').lower()}"

    # 1. Buscar primero si ya existe en backend/catalog.json priorizando el idioma pedido
    catalog_mirrors = catalog_manager.find_catalog_mirrors_for_tmdb(
        media_type=media_type,
        tmdb_id=clean_id,
        title_hint=title,
        season=season,
        episode=episode,
        pref_lang=lang,
    )

    candidate_embeds: List[Dict[str, str]] = []
    for cm in catalog_mirrors:
        if cm.get("url"):
            candidate_embeds.append(
                {
                    "server": str(cm.get("server") or "Catalogo"),
                    "lang": str(cm.get("lang") or "Latino"),
                    "url": str(cm["url"]),
                }
            )

    # 2. Agregar plantillas configurables de backend/sources.json
    providers = catalog_manager.load_sources_config()
    for prov in providers:
        tpl = prov.get("tv") if media_type == "tv" else prov.get("movie")
        if not tpl:
            continue
        formatted = (
            str(tpl)
            .replace("{tmdb_id}", clean_id)
            .replace("{season}", str(season))
            .replace("{episode}", str(episode))
        )
        candidate_embeds.append(
            {
                "server": str(prov.get("name") or "Provider"),
                "lang": str(prov.get("lang") or "Multi"),
                "url": formatted,
            }
        )

    # 0. Cache en memoria (20 min) para arranque instantaneo del mismo tmdb_id
    cached_hit = browser_sniffer.get_cached(tmdb_cache_key)
    if cached_hit and cached_hit.get("stream_url"):
        c_ref = (cached_hit.get("headers") or {}).get("Referer") or (_origin_of(cached_hit["stream_url"]) + "/")
        print(f"[Resolve-TMDB] CACHE HIT {media_type}/{clean_id} -> {cached_hit['stream_url']}", flush=True)
        return JSONResponse(
            {
                "ok": True,
                "server": cached_hit.get("server") or "Cache",
                "lang": cached_hit.get("lang") or lang,
                "original_stream": cached_hit["stream_url"],
                "proxy_path": _make_proxy_path(cached_hit["stream_url"], c_ref),
                "referer": c_ref,
                "mirrors": candidate_embeds,
                "resolver": "cache",
            }
        )

    if not candidate_embeds:
        print(f"[Resolve-TMDB] SIN CANDIDATOS para {media_type}/{clean_id}", flush=True)
        raise HTTPException(status_code=404, detail="No hay fuentes configuradas en catalog.json ni sources.json.")

    print(f"[Resolve-TMDB] Resolviendo {media_type}/{clean_id} (S{season}E{episode}, {lang}) — {len(candidate_embeds)} candidatos", flush=True)

    # 3. Fase 1: Extractor rapido (httpx + P.A.C.K.E.R. + iframes)
    async with httpx.AsyncClient(follow_redirects=True, timeout=6.0, verify=True) as client:
        for idx, cand in enumerate(candidate_embeds):
            print(f"[Resolve-TMDB] [httpx {idx + 1}/{len(candidate_embeds)}] Probando {cand['server']}: {cand['url']}", flush=True)
            resolved = await _try_extract_stream_from_embed(client, cand["url"])
            if resolved and resolved.get("stream"):
                print(f"[Resolve-TMDB] [OK httpx] {cand['server']} -> {resolved['stream']}", flush=True)
                proxy_path = _make_proxy_path(resolved["stream"], resolved["referer"])
                browser_sniffer.set_cached(
                    tmdb_cache_key,
                    {
                        "stream_url": resolved["stream"],
                        "headers": {"Referer": resolved["referer"], "User-Agent": DEFAULT_USER_AGENT},
                        "server": cand["server"],
                        "lang": cand["lang"],
                    },
                )
                return JSONResponse(
                    {
                        "ok": True,
                        "server": cand["server"],
                        "lang": cand["lang"],
                        "original_stream": resolved["stream"],
                        "proxy_path": proxy_path,
                        "referer": resolved["referer"],
                        "mirrors": candidate_embeds[idx + 1 :],
                        "resolver": "httpx",
                    }
                )
            print(f"[Resolve-TMDB] [FAIL httpx] {cand['server']} no devolvio flujo directo.", flush=True)

    # 4. Fase 2 (Respaldo): Sniffer de red con Playwright (Chromium persistente, max 12s/proveedor)
    if browser_sniffer.PLAYWRIGHT_AVAILABLE:
        pw_candidates = candidate_embeds[:3]
        for idx, cand in enumerate(pw_candidates):
            print(f"[Resolve-TMDB] [Playwright {idx + 1}/{len(pw_candidates)}] Probando {cand['server']}: {cand['url']}", flush=True)
            sniffed = await browser_sniffer.sniff_stream(
                cand["url"],
                referer=_origin_of(cand["url"]) + "/",
                cache_key=tmdb_cache_key,
                timeout_seconds=12.0,
                preferred_lang=lang,
            )
            if sniffed and sniffed.get("stream_url"):
                s_ref = (sniffed.get("headers") or {}).get("Referer") or (_origin_of(cand["url"]) + "/")
                print(f"[Resolve-TMDB] [OK Playwright] {cand['server']} -> {sniffed['stream_url']}", flush=True)
                sniffed["server"] = cand["server"]
                sniffed["lang"] = cand["lang"]
                browser_sniffer.set_cached(tmdb_cache_key, sniffed)
                return JSONResponse(
                    {
                        "ok": True,
                        "server": cand["server"],
                        "lang": cand["lang"],
                        "original_stream": sniffed["stream_url"],
                        "proxy_path": _make_proxy_path(sniffed["stream_url"], s_ref),
                        "referer": s_ref,
                        "mirrors": candidate_embeds[idx + 1 :],
                        "resolver": "playwright",
                    }
                )
            print(f"[Resolve-TMDB] [FAIL Playwright] {cand['server']} no devolvio .m3u8/.mp4.", flush=True)
    else:
        print("[Resolve-TMDB] Playwright no disponible para respaldo.", flush=True)

    print(f"[Resolve-TMDB] FALLO TOTAL para {media_type}/{clean_id}", flush=True)
    raise HTTPException(
        status_code=404,
        detail="Ningun proveedor en catalog.json o sources.json devolvio un flujo reproducible para este TMDB ID.",
    )


@app.post("/api/check-channels")
async def check_channels_health(payload: Dict[str, Any] = Body(...)) -> JSONResponse:
    """Verifica en paralelo que canales IPTV responden realmente (ignora SSL vencido y sigue redirecciones)."""
    channels = payload.get("channels")
    if not isinstance(channels, list) or len(channels) == 0:
        raise HTTPException(status_code=400, detail="Envia { channels: [{ key, url }] }.")

    batch = channels[:80]
    semaphore = asyncio.Semaphore(12)
    alive: List[str] = []
    dead: List[str] = []

    async with httpx.AsyncClient(follow_redirects=True, timeout=5.5, verify=True) as client:
        async def probe_one(entry: Dict[str, Any]) -> None:
            key = str(entry.get("key") or "").strip()
            url = str(entry.get("url") or "").strip()
            if not key or not url.startswith(("http://", "https://")):
                return
            headers = _build_upstream_headers(url, "")
            async with semaphore:
                try:
                    req = client.build_request("GET", url, headers=headers)
                    resp = await client.send(req, stream=True)
                    status = resp.status_code
                    await resp.aclose()
                    if 200 <= status < 400:
                        alive.append(key)
                    else:
                        dead.append(key)
                except Exception:
                    dead.append(key)

        await asyncio.gather(*(probe_one(ch) for ch in batch))

    return JSONResponse(
        {
            "ok": True,
            "checked": len(alive) + len(dead),
            "alive_count": len(alive),
            "dead_count": len(dead),
            "alive": alive,
            "dead": dead,
        }
    )


@app.get("/api/resolve")
async def resolve_embed(
    url: str = Query(..., description="URL del servidor embed o video"),
    referer: str = Query("", description="Referer opcional"),
) -> JSONResponse:
    target = url.strip()
    if not target.startswith(("http://", "https://")):
        raise HTTPException(status_code=400, detail="La URL debe comenzar con http:// o https://")

    effective_referer = referer.strip() or (_origin_of(target) + "/")

    # Si ya es un enlace directo de medios (.m3u8 / .mp4), devolverlo proxificado de inmediato
    if DIRECT_MEDIA_RE.search(target):
        return JSONResponse(
            {
                "ok": True,
                "original_stream": target,
                "proxy_path": _make_proxy_path(target, effective_referer),
                "referer": effective_referer,
            }
        )

    print(f"[Resolve] Probando embed (httpx): {target}", flush=True)
    # Fase 1: Extractor rapido (httpx + P.A.C.K.E.R. + iframe interno)
    headers = _build_upstream_headers(target, effective_referer)
    headers["Accept"] = "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8"

    stream_url: Optional[str] = None
    final_referer = effective_referer
    resolver_used = "httpx"

    async with httpx.AsyncClient(follow_redirects=True, timeout=8.0, verify=True) as client:
        try:
            resp = await client.get(target, headers=headers)
            if resp.status_code < 400:
                final_url = str(resp.url)
                final_referer = _origin_of(final_url) + "/"
                html = resp.text
                stream_url = extract_stream_url(html)

                if not stream_url:
                    iframe_match = IFRAME_RE.search(html)
                    if iframe_match:
                        nested_url = urljoin(final_url, iframe_match.group(1))
                        try:
                            nested_headers = _build_upstream_headers(nested_url, final_url)
                            nested_resp = await client.get(nested_url, headers=nested_headers)
                            if nested_resp.status_code < 400:
                                final_referer = _origin_of(str(nested_resp.url)) + "/"
                                stream_url = extract_stream_url(nested_resp.text)
                        except Exception:
                            stream_url = None
        except Exception as exc:
            print(f"[Resolve] [FAIL httpx] {exc}", flush=True)
            stream_url = None

    if stream_url:
        print(f"[Resolve] [OK httpx] -> {stream_url}", flush=True)

    # Fase 2 (Respaldo): Sniffer de red con Playwright (Chromium persistente, max 12s)
    if not stream_url and browser_sniffer.PLAYWRIGHT_AVAILABLE:
        print(f"[Resolve] [Playwright] Respaldo para: {target}", flush=True)
        sniffed = await browser_sniffer.sniff_stream(target, referer=effective_referer, timeout_seconds=12.0)
        if sniffed and sniffed.get("stream_url"):
            stream_url = sniffed["stream_url"]
            final_referer = (sniffed.get("headers") or {}).get("Referer") or final_referer
            resolver_used = "playwright"
            print(f"[Resolve] [OK Playwright] -> {stream_url}", flush=True)
        else:
            print(f"[Resolve] [FAIL Playwright] Sin flujo para {target}", flush=True)

    if not stream_url:
        print(f"[Resolve] FALLO TOTAL: {target}", flush=True)
        raise HTTPException(
            status_code=404,
            detail="No se encontro ningun flujo .m3u8 o .mp4 dentro de la pagina embed.",
        )

    return JSONResponse(
        {
            "ok": True,
            "original_stream": stream_url,
            "proxy_path": _make_proxy_path(stream_url, final_referer),
            "referer": final_referer,
            "resolver": resolver_used,
        }
    )


@app.get("/api/proxy")
async def proxy_stream(
    request: Request,
    url: str = Query(..., description="URL real del manifiesto o segmento"),
    referer: str = Query("", description="Referer a inyectar"),
) -> Response:
    target = url.strip()
    ok_proxy_u, err_proxy_u = source_engine.validate_url(target, allow_private_lan=_ALLOW_LOCAL_MEDIA_SERVERS)
    if not ok_proxy_u:
        raise HTTPException(status_code=400, detail=f"URL bloqueada por seguridad: {err_proxy_u}")

    effective_referer = referer.strip() or (_origin_of(target) + "/")
    range_header = request.headers.get("range")
    headers = _build_upstream_headers(target, effective_referer, range_header)
    proxy_origin = f"{request.url.scheme}://{request.url.netloc}"

    low_target = target.lower()
    is_probably_m3u8 = (".m3u8" in low_target) or ("master.txt" in low_target) or ("playlist.txt" in low_target)
    is_probably_mpd = ".mpd" in low_target

    if is_probably_mpd:
        try:
            resp = await _safe_upstream_get(target, headers=headers, timeout=15.0, allow_private_lan=_ALLOW_LOCAL_MEDIA_SERVERS)
            resp.raise_for_status()
        except HTTPException:
            raise
        except Exception as exc:
            raise HTTPException(status_code=502, detail=f"Error descargando manifiesto MPEG-DASH: {exc}")

        final_mpd_url = str(resp.url)
        base_dir = final_mpd_url.rsplit("/", 1)[0] + "/"
        mpd_text = resp.text
        if "<BaseURL" not in mpd_text and "<MPD" in mpd_text:
            mpd_text = re.sub(r"(<MPD[^>]*>)", rf"\1\n  <BaseURL>{base_dir}</BaseURL>", mpd_text, count=1)
        return Response(
            content=mpd_text,
            status_code=200,
            media_type="application/dash+xml",
            headers={"Cache-Control": "no-cache"},
        )

    if is_probably_m3u8:
        try:
            resp = await _safe_upstream_get(target, headers=headers, timeout=15.0, allow_private_lan=_ALLOW_LOCAL_MEDIA_SERVERS)
            resp.raise_for_status()
        except HTTPException:
            raise
        except Exception as exc:
            raise HTTPException(status_code=502, detail=f"Error descargando manifiesto HLS: {exc}")

        content_type = resp.headers.get("content-type", "application/vnd.apple.mpegurl")
        text = resp.text
        if "#EXTM3U" in text or "mpegurl" in content_type.lower():
            rewritten = rewrite_m3u8_playlist(text, str(resp.url), effective_referer, proxy_origin)
            return Response(
                content=rewritten,
                status_code=200,
                media_type="application/vnd.apple.mpegurl",
                headers={"Cache-Control": "no-cache"},
            )
        return Response(content=resp.content, status_code=resp.status_code, media_type=content_type)

    # Streaming directo para segmentos .ts, .m4s, .mp4 con validacion TLS estricta y verificacion de redireccion SSRF
    client = httpx.AsyncClient(follow_redirects=False, timeout=18.0, verify=True)
    try:
        current_stream_url = target
        upstream_resp = None
        for _ in range(6):
            ok_hop, err_hop = source_engine.validate_url(current_stream_url, allow_private_lan=_ALLOW_LOCAL_MEDIA_SERVERS)
            if not ok_hop:
                await client.aclose()
                raise HTTPException(status_code=400, detail=f"Redireccion bloqueada por seguridad SSRF: {err_hop}")
            upstream_req = client.build_request("GET", current_stream_url, headers=headers)
            upstream_resp = await client.send(upstream_req, stream=True)
            if upstream_resp.status_code in (301, 302, 303, 307, 308) and upstream_resp.headers.get("location"):
                next_loc = urljoin(current_stream_url, upstream_resp.headers["location"].strip())
                await upstream_resp.aclose()
                current_stream_url = next_loc
                continue
            break
    except HTTPException:
        raise
    except Exception as exc:
        await client.aclose()
        raise HTTPException(status_code=502, detail=f"Error proxificando stream: {exc}")

    if upstream_resp.status_code >= 400:
        err_status = upstream_resp.status_code
        await upstream_resp.aclose()
        await client.aclose()
        raise HTTPException(status_code=err_status, detail=f"Servidor remoto devolvio HTTP {err_status}")

    ctype = upstream_resp.headers.get("content-type", "application/octet-stream")
    final_u = str(upstream_resp.url)
    if "mpegurl" in ctype.lower() or ".m3u8" in final_u.lower() or "text/plain" in ctype.lower():
        raw_bytes = await upstream_resp.aread()
        await upstream_resp.aclose()
        await client.aclose()
        decoded_text = raw_bytes.decode("utf-8", errors="ignore")
        if "#EXTM3U" in decoded_text:
            rewritten = rewrite_m3u8_playlist(decoded_text, final_u, effective_referer, proxy_origin)
            return Response(
                content=rewritten,
                status_code=200,
                media_type="application/vnd.apple.mpegurl",
                headers={"Cache-Control": "no-cache"},
            )
        return Response(content=raw_bytes, status_code=upstream_resp.status_code, media_type=ctype)

    out_headers: Dict[str, str] = {"Cache-Control": "no-cache"}
    for h_name in ("content-length", "content-range", "accept-ranges"):
        if h_name in upstream_resp.headers:
            out_headers[h_name.title()] = upstream_resp.headers[h_name]

    async def stream_body():
        try:
            async for chunk in upstream_resp.aiter_bytes(chunk_size=65536):
                yield chunk
        finally:
            await upstream_resp.aclose()
            await client.aclose()

    return StreamingResponse(
        stream_body(),
        status_code=upstream_resp.status_code,
        media_type=ctype,
        headers=out_headers,
    )


# ==============================================================================
# API REST VERSIONADA (/api/v1/*) — CATALOGO, BUSQUEDA, PLAY POR ID Y DIAGNOSTICO
# ==============================================================================

def _compute_etag(payload_obj: Any) -> str:
    raw = json.dumps(payload_obj, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    return '"' + hashlib.sha256(raw).hexdigest()[:20] + '"'


def _json_with_etag(request: Request, payload_obj: Dict[str, Any], max_age: int = 60) -> Response:
    etag = _compute_etag(payload_obj)
    if request.headers.get("if-none-match") == etag:
        return Response(status_code=304, headers={"ETag": etag, "Cache-Control": f"public, max-age={max_age}"})
    return JSONResponse(
        content=payload_obj,
        headers={"ETag": etag, "Cache-Control": f"public, max-age={max_age}"},
    )


def _norm_search_text(text: str) -> str:
    import unicodedata
    s = unicodedata.normalize("NFKD", str(text or ""))
    s = "".join(ch for ch in s if not unicodedata.combining(ch))
    return re.sub(r"\s+", " ", s.lower()).strip()


def _sqlite_has_fts5(conn: Any) -> bool:
    try:
        opts = [r[0] for r in conn.execute("PRAGMA compile_options").fetchall()]
        return any("FTS5" in str(o).upper() for o in opts)
    except Exception:
        return False


@app.get("/api/v1/movies")
async def v1_list_movies(
    request: Request,
    page: int = Query(1, ge=1),
    page_size: int = Query(30, ge=1, le=100),
    genre: str = Query(""),
    year: str = Query(""),
    lang: str = Query(""),
    sort: str = Query("recent"),
) -> Response:
    conn = db.get_conn()
    try:
        rows = conn.execute(
            """
            SELECT m.id, m.tmdb_id, m.title, m.year, m.runtime_min, m.poster_url, m.backdrop_url,
                   m.synopsis, m.rating, m.genres_json, m.lang_variant, m.license, m.updated_at,
                   COUNT(s.id) AS sources_count
            FROM movies m
            JOIN streams s ON s.entity_type = 'movie' AND s.entity_id = m.id AND s.status = 'active'
            WHERE m.enabled = 1 AND m.is_playable = 1 AND COALESCE(m.content_kind, 'feature_film') = 'feature_film'
            GROUP BY m.id
            """
        ).fetchall()
    finally:
        conn.close()

    g_norm = _norm_search_text(genre)
    l_norm = _norm_search_text(lang)
    items = []
    for r in rows:
        try:
            genres = json.loads(r["genres_json"] or "[]")
        except Exception:
            genres = []
        if g_norm and g_norm not in _norm_search_text(" ".join(genres)):
            continue
        if year and not str(r["year"] or "").startswith(str(year).strip()):
            continue
        if l_norm and l_norm not in _norm_search_text(r["lang_variant"] or ""):
            continue
        items.append(
            {
                "id": r["id"],
                "tmdb_id": r["tmdb_id"],
                "type": "movie",
                "title": r["title"],
                "year": r["year"] or "",
                "runtime_min": int(r["runtime_min"] or 0),
                "poster": r["poster_url"] or "",
                "backdrop": r["backdrop_url"] or "",
                "synopsis": r["synopsis"] or "",
                "rating": r["rating"] or "",
                "genres": genres,
                "language": r["lang_variant"] or "Español",
                "license": r["license"] or "Autorizado",
                "sources_count": int(r["sources_count"] or 0),
                "availability_state": "playable",
            }
        )

    if sort == "rating":
        items.sort(key=lambda x: float(x["rating"] or 0), reverse=True)
    elif sort == "title":
        items.sort(key=lambda x: _norm_search_text(x["title"]))
    else:
        items.sort(key=lambda x: (str(x["year"] or ""), float(x["rating"] or 0)), reverse=True)

    total = len(items)
    start = (page - 1) * page_size
    return _json_with_etag(
        request,
        {
            "ok": True,
            "version": "v1",
            "page": page,
            "page_size": page_size,
            "total": total,
            "total_pages": max(1, (total + page_size - 1) // page_size),
            "items": items[start : start + page_size],
        },
        max_age=90,
    )


@app.get("/api/v1/series")
async def v1_list_series(
    request: Request,
    page: int = Query(1, ge=1),
    page_size: int = Query(30, ge=1, le=100),
    genre: str = Query(""),
    year: str = Query(""),
    lang: str = Query(""),
    anime_only: bool = Query(False),
) -> Response:
    conn = db.get_conn()
    try:
        rows = conn.execute(
            """
            SELECT se.id, se.tmdb_id, se.title, se.year, se.poster_url, se.backdrop_url,
                   se.synopsis, se.genres_json, se.lang_variant, se.license, se.is_anime,
                   COUNT(DISTINCT e.id) AS episodes_count,
                   COUNT(DISTINCT e.season_number) AS seasons_count
            FROM series se
            JOIN episodes e ON e.series_id = se.id
            JOIN streams s ON s.entity_type = 'episode' AND s.entity_id = e.id AND s.status = 'active'
            WHERE se.enabled = 1 AND se.is_playable = 1
            GROUP BY se.id
            HAVING episodes_count >= 1
            """
        ).fetchall()
    finally:
        conn.close()

    g_norm = _norm_search_text(genre)
    l_norm = _norm_search_text(lang)
    items = []
    for r in rows:
        if anime_only and not r["is_anime"]:
            continue
        try:
            genres = json.loads(r["genres_json"] or "[]")
        except Exception:
            genres = []
        if g_norm and g_norm not in _norm_search_text(" ".join(genres)):
            continue
        if year and not str(r["year"] or "").startswith(str(year).strip()):
            continue
        if l_norm and l_norm not in _norm_search_text(r["lang_variant"] or ""):
            continue
        items.append(
            {
                "id": r["id"],
                "tmdb_id": r["tmdb_id"],
                "type": "anime" if r["is_anime"] else "series",
                "title": r["title"],
                "year": r["year"] or "",
                "poster": r["poster_url"] or "",
                "backdrop": r["backdrop_url"] or "",
                "synopsis": r["synopsis"] or "",
                "genres": genres,
                "language": r["lang_variant"] or "Español",
                "license": r["license"] or "Autorizado",
                "seasons_count": int(r["seasons_count"] or 1),
                "episodes_count": int(r["episodes_count"] or 0),
                "availability_state": "playable",
            }
        )

    total = len(items)
    start = (page - 1) * page_size
    return _json_with_etag(
        request,
        {
            "ok": True,
            "version": "v1",
            "page": page,
            "page_size": page_size,
            "total": total,
            "total_pages": max(1, (total + page_size - 1) // page_size),
            "items": items[start : start + page_size],
        },
        max_age=90,
    )


@app.get("/api/v1/series/{series_id}/seasons")
async def v1_series_seasons(series_id: str) -> JSONResponse:
    conn = db.get_conn()
    try:
        rows = conn.execute(
            """
            SELECT e.season_number, COUNT(DISTINCT e.id) AS episodes_count
            FROM episodes e
            JOIN streams s ON s.entity_type = 'episode' AND s.entity_id = e.id AND s.status = 'active'
            WHERE e.series_id = ?
            GROUP BY e.season_number
            ORDER BY e.season_number ASC
            """,
            (series_id,),
        ).fetchall()
    finally:
        conn.close()
    return JSONResponse(
        {
            "ok": True,
            "series_id": series_id,
            "seasons": [{"season_number": int(r["season_number"]), "episodes_count": int(r["episodes_count"])} for r in rows],
        }
    )


@app.get("/api/v1/series/{series_id}/episodes")
async def v1_series_episodes(series_id: str, season: Optional[int] = Query(None)) -> JSONResponse:
    conn = db.get_conn()
    try:
        if season is not None:
            rows = conn.execute(
                """
                SELECT e.id, e.season_number, e.episode_number, e.title,
                       s.url, s.format, s.server_name, s.validation_state
                FROM episodes e
                JOIN streams s ON s.entity_type = 'episode' AND s.entity_id = e.id AND s.status = 'active'
                WHERE e.series_id = ? AND e.season_number = ?
                ORDER BY e.episode_number ASC
                """,
                (series_id, season),
            ).fetchall()
        else:
            rows = conn.execute(
                """
                SELECT e.id, e.season_number, e.episode_number, e.title,
                       s.url, s.format, s.server_name, s.validation_state
                FROM episodes e
                JOIN streams s ON s.entity_type = 'episode' AND s.entity_id = e.id AND s.status = 'active'
                WHERE e.series_id = ?
                ORDER BY e.season_number ASC, e.episode_number ASC
                """,
                (series_id,),
            ).fetchall()
    finally:
        conn.close()

    ep_map: Dict[str, Dict[str, Any]] = {}
    for r in rows:
        eid = r["id"]
        if eid not in ep_map:
            ep_map[eid] = {
                "id": eid,
                "series_id": series_id,
                "season_number": int(r["season_number"]),
                "episode_number": int(r["episode_number"]),
                "title": r["title"],
                "sources": [],
            }
        ep_map[eid]["sources"].append(
            {
                "url": r["url"],
                "format": r["format"] or "MP4",
                "server": r["server_name"] or "Autorizado",
                "validation_state": r["validation_state"] or "active",
            }
        )
    return JSONResponse({"ok": True, "series_id": series_id, "episodes": list(ep_map.values())})


@app.get("/api/v1/content/{content_id}")
async def v1_content_detail(content_id: str) -> JSONResponse:
    conn = db.get_conn()
    try:
        mv = conn.execute("SELECT * FROM movies WHERE id = ? AND enabled = 1", (content_id,)).fetchone()
        if mv:
            srcs = [dict(r) for r in conn.execute("SELECT id, url, format, server_name, validation_state, resolution, video_codec, audio_codec FROM streams WHERE entity_type='movie' AND entity_id=? AND status='active' ORDER BY score DESC", (content_id,)).fetchall()]
            return JSONResponse({"ok": True, "type": "movie", "item": dict(mv), "sources": srcs})
        se = conn.execute("SELECT * FROM series WHERE id = ? AND enabled = 1", (content_id,)).fetchone()
        if se:
            eps = [dict(r) for r in conn.execute("SELECT id, season_number, episode_number, title FROM episodes WHERE series_id=? ORDER BY season_number, episode_number", (content_id,)).fetchall()]
            return JSONResponse({"ok": True, "type": "series", "item": dict(se), "episodes": eps})
        ch = conn.execute("SELECT * FROM channels WHERE id = ? AND enabled = 1", (content_id,)).fetchone()
        if ch:
            srcs = [dict(r) for r in conn.execute("SELECT id, url, format, server_name, validation_state, resolution FROM streams WHERE entity_type='channel' AND entity_id=? AND status='active' ORDER BY score DESC", (content_id,)).fetchall()]
            return JSONResponse({"ok": True, "type": "channel", "item": dict(ch), "sources": srcs})
    finally:
        conn.close()
    raise HTTPException(status_code=404, detail="Contenido no encontrado")


@app.get("/api/v1/play/{content_id}")
async def v1_resolve_playback_by_id(content_id: str) -> JSONResponse:
    """Resuelve fuentes autorizadas exclusivamente por identificador interno (nunca URL arbitraria)."""
    conn = db.get_conn()
    try:
        rows = conn.execute(
            """
            SELECT entity_type, url, format, server_name, validation_state, score, video_codec, audio_codec, resolution
            FROM streams
            WHERE entity_id = ? AND status = 'active'
            ORDER BY score DESC
            LIMIT 8
            """,
            (content_id,),
        ).fetchall()
    finally:
        conn.close()
    if not rows:
        raise HTTPException(status_code=404, detail="No hay fuentes autorizadas activas para este identificador")
    sources = [dict(r) for r in rows]
    return JSONResponse(
        {
            "ok": True,
            "content_id": content_id,
            "entity_type": sources[0]["entity_type"],
            "primary_url": sources[0]["url"],
            "sources": sources,
        }
    )


@app.get("/api/v1/search")
async def v1_search(
    q: str = Query(..., min_length=1),
    limit: int = Query(25, ge=1, le=80),
) -> JSONResponse:
    """Busqueda unificada sin distincion de mayusculas/tildes agrupada por tipo y relevancia."""
    q_norm = _norm_search_text(q)
    tokens = [t for t in q_norm.split(" ") if t]
    if not tokens:
        return JSONResponse({"ok": True, "query": q, "fts5_available": False, "groups": {"movies": [], "series": [], "episodes": [], "channels": []}})

    def _score_match(title: str, extra: str = "") -> int:
        tn = _norm_search_text(title)
        en = _norm_search_text(extra)
        if tn == q_norm:
            return 100
        if tn.startswith(q_norm):
            return 85
        if q_norm in tn:
            return 70
        if all(t in (tn + " " + en) for t in tokens):
            return 50
        return 0

    conn = db.get_conn()
    try:
        has_fts5 = _sqlite_has_fts5(conn)
        movies_hits = []
        for r in conn.execute("SELECT id, title, year, poster_url, genres_json, lang_variant FROM movies WHERE enabled=1 AND is_playable=1").fetchall():
            sc = _score_match(r["title"], r["genres_json"] or "")
            if sc > 0:
                movies_hits.append({"id": r["id"], "type": "movie", "title": r["title"], "year": r["year"] or "", "poster": r["poster_url"] or "", "language": r["lang_variant"] or "", "score": sc})
        series_hits = []
        for r in conn.execute("SELECT id, title, year, poster_url, genres_json, lang_variant, is_anime FROM series WHERE enabled=1 AND is_playable=1").fetchall():
            sc = _score_match(r["title"], r["genres_json"] or "")
            if sc > 0:
                series_hits.append({"id": r["id"], "type": "anime" if r["is_anime"] else "series", "title": r["title"], "year": r["year"] or "", "poster": r["poster_url"] or "", "language": r["lang_variant"] or "", "score": sc})
        ep_hits = []
        for r in conn.execute("SELECT e.id, e.series_id, e.season_number, e.episode_number, e.title, se.title AS series_title FROM episodes e JOIN series se ON se.id = e.series_id WHERE se.enabled=1 AND se.is_playable=1").fetchall():
            sc = _score_match(r["title"], r["series_title"] or "")
            if sc > 0:
                ep_hits.append({"id": r["id"], "series_id": r["series_id"], "type": "episode", "season": int(r["season_number"]), "episode": int(r["episode_number"]), "title": r["title"], "series_title": r["series_title"], "score": sc})
        ch_hits = []
        for r in conn.execute("SELECT id, display_name, country_code, logo_url, live_bucket FROM channels WHERE enabled=1 AND COALESCE(latam_eligible,0)=1").fetchall():
            sc = _score_match(r["display_name"], (r["live_bucket"] or "") + " " + (r["country_code"] or ""))
            if sc > 0:
                ch_hits.append({"id": r["id"], "type": "channel", "title": r["display_name"], "country": r["country_code"] or "", "logo": r["logo_url"] or "", "category": r["live_bucket"] or "", "score": sc + (10 if r["country_code"] == "PE" else 0)})
    finally:
        conn.close()

    movies_hits.sort(key=lambda x: x["score"], reverse=True)
    series_hits.sort(key=lambda x: x["score"], reverse=True)
    ep_hits.sort(key=lambda x: x["score"], reverse=True)
    ch_hits.sort(key=lambda x: x["score"], reverse=True)

    return JSONResponse(
        {
            "ok": True,
            "query": q,
            "normalized_query": q_norm,
            "fts5_available": has_fts5,
            "total": len(movies_hits) + len(series_hits) + len(ep_hits) + len(ch_hits),
            "groups": {
                "movies": movies_hits[:limit],
                "series": series_hits[:limit],
                "episodes": ep_hits[:limit],
                "channels": ch_hits[:limit],
            },
        }
    )


@app.get("/api/v1/providers")
async def v1_providers() -> JSONResponse:
    return JSONResponse(
        {
            "ok": True,
            "registered_adapters": adapter_registry.list_registered_types(),
            "providers": db.list_providers(),
        }
    )


@app.get("/api/v1/diagnostics")
async def v1_diagnostics() -> JSONResponse:
    """Diagnostico tecnico seguro para Ajustes > Diagnostico (sin secretos ni credenciales)."""
    t0 = time.time()
    stats = db.get_db_stats()
    errs = db.get_playback_errors(limit=5)
    last_err = errs[0] if errs else None
    if last_err and "stream_url" in last_err:
        last_err = {k: v for k, v in last_err.items() if k != "stream_url"}
    return JSONResponse(
        {
            "ok": True,
            "backend_version": app.version,
            "uptime_sec": int(time.time() - _SERVER_START_TIME),
            "db_latency_ms": round((time.time() - t0) * 1000.0, 2),
            "ffprobe_available": bool(media_validator.find_ffprobe()),
            "tls_verify_enforced": True,
            "ssrf_redirect_protection": True,
            "allow_local_media_servers": _ALLOW_LOCAL_MEDIA_SERVERS,
            "adapters_count": len(adapter_registry.list_registered_types()),
            "counts": {
                "movies": stats.get("movies_playable", 0),
                "series": stats.get("series_playable", 0),
                "episodes": stats.get("episodes_total", 0),
                "channels": stats.get("channels_active", 0),
            },
            "last_playback_error": last_err,
        }
    )


# ==========================================================================
# v10.3.4 — MOTOR MULTIMEDIA UNIVERSAL (REMUX FFMPEG, SYNC INCREMENTAL, RATE LIMIT)
# ==========================================================================
try:
    from . import ffmpeg_service  # type: ignore
except ImportError:
    import ffmpeg_service  # type: ignore

_RATE_LIMIT_BUCKETS: Dict[str, List[float]] = {}
_RATE_LIMIT_MAX_REQ = 60
_RATE_LIMIT_WINDOW_SEC = 60.0


def _check_rate_limit(client_ip: str, max_req: int = _RATE_LIMIT_MAX_REQ) -> bool:
    now = time.time()
    key = str(client_ip or "unknown")
    bucket = [ts for ts in _RATE_LIMIT_BUCKETS.get(key, []) if (now - ts) < _RATE_LIMIT_WINDOW_SEC]
    if len(bucket) >= max_req:
        _RATE_LIMIT_BUCKETS[key] = bucket
        return False
    bucket.append(now)
    _RATE_LIMIT_BUCKETS[key] = bucket
    return True


@app.get("/api/v1/remux/capabilities")
async def v1_remux_capabilities() -> JSONResponse:
    return JSONResponse({"ok": True, **ffmpeg_service.get_capabilities()})


@app.post("/api/v1/remux/start")
async def v1_remux_start(request: Request) -> JSONResponse:
    _require_admin(request)
    client_ip = request.client.host if request.client else "unknown"
    if not _check_rate_limit(client_ip, max_req=15):
        return JSONResponse({"ok": False, "error": "Limite de solicitudes excedido (rate limit)."}, status_code=429)
    try:
        body = await request.json()
    except Exception:
        return JSONResponse({"ok": False, "error": "Cuerpo JSON invalido."}, status_code=400)
    src_url = str((body or {}).get("url") or "").strip()
    mode = str((body or {}).get("mode") or "copy").strip()

    def _ssrf_ok(u: str) -> bool:
        ok_u, _ = source_engine.validate_url(u, allow_private_lan=False)
        return bool(ok_u)

    res = ffmpeg_service.start_remux_job(src_url, mode=mode, ssrf_validator=_ssrf_ok)
    if not res.get("ok"):
        return JSONResponse(res, status_code=int(res.get("status_code") or 400))
    return JSONResponse(res)


@app.get("/api/v1/remux/{job_id}/{filename}")
async def v1_remux_file(job_id: str, filename: str) -> Response:
    fpath = ffmpeg_service.resolve_job_file(job_id, filename)
    if not fpath:
        return JSONResponse({"ok": False, "error": "Segmento o manifiesto no disponible aun."}, status_code=404)
    ctype = "application/vnd.apple.mpegurl" if filename.endswith(".m3u8") else "video/mp2t"
    data = open(fpath, "rb").read()
    return Response(content=data, media_type=ctype, headers={"Cache-Control": "no-cache"})


@app.delete("/api/v1/remux/{job_id}")
async def v1_remux_stop(job_id: str, request: Request) -> JSONResponse:
    _require_admin(request)
    stopped = ffmpeg_service.stop_job(job_id)
    return JSONResponse({"ok": stopped, "job_id": job_id})


@app.get("/api/v1/sync/incremental")
async def v1_sync_incremental(
    request: Request,
    since: int = Query(0, ge=0),
    max_channels: int = Query(2500, ge=10, le=3000),
    max_movies: int = Query(500, ge=10, le=1000),
    max_series: int = Query(300, ge=10, le=600),
) -> Response:
    """Sincronizacion dinamica e incremental con soporte ETag/304 para bajo consumo en Tizen 3.0."""
    client_ip = request.client.host if request.client else "unknown"
    if not _check_rate_limit(client_ip, max_req=40):
        return JSONResponse({"ok": False, "error": "Rate limit excedido."}, status_code=429)
    data = db.export_autonomous_catalog(
        max_channels=max_channels,
        max_movies=max_movies,
        max_series=max_series,
        since=since,
    )
    payload = {
        "ok": True,
        "incremental": since > 0,
        "since": since,
        "server_time": int(time.time()),
        "counts": {
            "channels": len(data.get("channels", [])),
            "movies": len(data.get("movies", [])),
            "series": len(data.get("series", [])),
            "anime": len(data.get("anime", [])),
        },
        "data": data,
    }
    etag_basis = {
        "incremental": since > 0,
        "since": since,
        "counts": payload["counts"],
        "channels": len(data.get("channels", [])),
        "movies": len(data.get("movies", [])),
        "series": len(data.get("series", [])),
        "first_ch": (data.get("channels") or [{}])[0].get("id") if data.get("channels") else "",
        "last_ch": (data.get("channels") or [{}])[-1].get("id") if data.get("channels") else "",
        "first_mv": (data.get("movies") or [{}])[0].get("id") if data.get("movies") else "",
        "last_mv": (data.get("movies") or [{}])[-1].get("id") if data.get("movies") else "",
    }
    etag = '"' + hashlib.sha256(json.dumps(etag_basis, sort_keys=True).encode("utf-8")).hexdigest()[:24] + '"'
    if request.headers.get("if-none-match") == etag:
        return Response(status_code=304, headers={"ETag": etag})
    raw = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    return Response(content=raw, media_type="application/json", headers={"ETag": etag, "Cache-Control": "public, max-age=60"})
