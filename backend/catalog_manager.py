"""
catalog_manager.py - Gestor de backend/catalog.json y Extractor HTML con BeautifulSoup4
Detecta automaticamente enlaces embed de Streamwish, Vidhide, Filemoon, Dood,
Voe, Streamtape y flujos directos .m3u8/.mp4 desde paginas web para poblar
el catalogo de TizenStream TV sin pegar URLs manualmente en el televisor.
"""

import asyncio
import json
import os
import re
import time
from typing import Any, Dict, List, Optional
from urllib.parse import urljoin, urlparse

import httpx
from bs4 import BeautifulSoup

CATALOG_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "catalog.json")
SOURCES_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "sources.json")

DEFAULT_UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) "
    "Chrome/124.0.0.0 Safari/537.36"
)

EMBED_HOST_RULES = [
    ("Streamwish", ("streamwish", "wishfast", "sfastwish", "flaswish", "awish", "dwish", "mwish", "wishembed")),
    ("Vidhide", ("vidhide", "dhtpre", "peytonepre", "niikaplayerr", "callistanise", "vidhidepro", "vidhidevip")),
    ("Filemoon", ("filemoon", "moonmov", "kerapoxy", "fmoon")),
    ("Dood", ("dood", "ds2play", "d000d", "d0o0d")),
    ("Voe", ("voe.sx", "voe.", "markstyleall", "robertordercharacter")),
    ("Streamtape", ("streamtape", "strtape", "tape")),
]

URL_REGEX = re.compile(r"https?://[^\s'\"<>\\]+", re.IGNORECASE)
YEAR_REGEX = re.compile(r"\b(19\d{2}|20\d{2})\b")


def load_catalog() -> Dict[str, List[Dict[str, Any]]]:
    if not os.path.exists(CATALOG_PATH):
        return {"movies": [], "series": [], "anime": [], "channels_24_7": []}
    try:
        with open(CATALOG_PATH, "r", encoding="utf-8") as fh:
            data = json.load(fh)
        if not isinstance(data, dict):
            return {"movies": [], "series": [], "anime": [], "channels_24_7": []}
        return {
            "movies": data.get("movies", []) if isinstance(data.get("movies"), list) else [],
            "series": data.get("series", []) if isinstance(data.get("series"), list) else [],
            "anime": data.get("anime", []) if isinstance(data.get("anime"), list) else [],
            "channels_24_7": data.get("channels_24_7", []) if isinstance(data.get("channels_24_7"), list) else [],
        }
    except Exception:
        return {"movies": [], "series": [], "anime": [], "channels_24_7": []}


def save_catalog(data: Dict[str, List[Dict[str, Any]]]) -> None:
    payload = {
        "movies": data.get("movies", []),
        "series": data.get("series", []),
        "anime": data.get("anime", []),
        "channels_24_7": data.get("channels_24_7", []),
    }
    with open(CATALOG_PATH, "w", encoding="utf-8") as fh:
        json.dump(payload, fh, ensure_ascii=False, indent=2)


def detect_server_name(url: str) -> Optional[str]:
    low = (url or "").lower()
    for name, tokens in EMBED_HOST_RULES:
        for tok in tokens:
            if tok in low:
                return name
    if ".m3u8" in low or ".mp4" in low:
        return "Directo"
    if "/e/" in low or "/embed/" in low:
        return "Embed"
    return None


def detect_language_hint(text: str, default_lang: str = "Latino") -> str:
    low = (text or "").lower()
    if any(k in low for k in ("latino", "es-mx", "es-419", "latam", "audio latino")):
        return "Latino"
    if any(k in low for k in ("castellano", "espana", "españa", "es-es", "spanish spain")):
        return "Espana"
    if any(k in low for k in ("subtitul", "sub esp", "vose", "sub.")):
        return "Subtitulado"
    if any(k in low for k in ("english", "ingles", "inglés")):
        return "Ingles"
    return default_lang


async def extract_from_webpage(
    page_url: str,
    default_lang: str = "Latino",
) -> Dict[str, Any]:
    """Descarga una pagina HTML y extrae metadatos + mirrors (Streamwish, Vidhide, Filemoon, etc.) con BeautifulSoup4."""
    headers = {
        "User-Agent": DEFAULT_UA,
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "es-MX,es;q=0.9,en;q=0.8",
    }

    async with httpx.AsyncClient(follow_redirects=True, timeout=14.0, verify=False) as client:
        resp = await client.get(page_url, headers=headers)
        resp.raise_for_status()
        html = resp.text
        final_url = str(resp.url)

    soup = BeautifulSoup(html, "html.parser")

    # Metadatos basicos (OpenGraph / h1 / title)
    title = ""
    og_title = soup.find("meta", property="og:title")
    if og_title and og_title.get("content"):
        title = str(og_title["content"]).strip()
    elif soup.find("h1"):
        title = soup.find("h1").get_text(strip=True)
    elif soup.title and soup.title.string:
        title = soup.title.string.strip()

    poster = ""
    og_img = soup.find("meta", property="og:image")
    if og_img and og_img.get("content"):
        poster = urljoin(final_url, str(og_img["content"]).strip())

    description = ""
    og_desc = soup.find("meta", property="og:description")
    if og_desc and og_desc.get("content"):
        description = str(og_desc["content"]).strip()[:320]

    year = ""
    ym = YEAR_REGEX.search(title + " " + description)
    if ym:
        year = ym.group(1)

    # Recolectar URLs candidatas de iframes, enlaces, atributos data-* y scripts
    raw_candidates: List[Dict[str, str]] = []
    seen_urls = set()

    def push_candidate(raw_u: str, context_text: str) -> None:
        if not raw_u:
            return
        full_u = urljoin(final_url, raw_u.strip())
        if not full_u.startswith(("http://", "https://")):
            return
        if full_u in seen_urls:
            return
        srv = detect_server_name(full_u)
        if not srv:
            return
        seen_urls.add(full_u)
        raw_candidates.append(
            {
                "server": srv,
                "lang": detect_language_hint(context_text + " " + full_u, default_lang),
                "url": full_u,
            }
        )

    for iframe in soup.find_all("iframe"):
        src = iframe.get("src") or iframe.get("data-src") or ""
        push_candidate(src, iframe.get("title") or "")

    for tag in soup.find_all(["a", "li", "button", "div", "option", "source"]):
        ctx = tag.get_text(" ", strip=True)
        for attr in ("href", "src", "data-src", "data-url", "data-video", "data-embed", "data-link", "value"):
            val = tag.get(attr)
            if isinstance(val, str) and val.startswith(("http://", "https://", "//")):
                push_candidate(val, ctx)

    for script in soup.find_all("script"):
        body = script.string or ""
        if not body:
            continue
        for match in URL_REGEX.finditer(body):
            found = match.group(0).rstrip("',\";)}")
            push_candidate(found, "")

    # Priorizar Streamwish, Vidhide y Filemoon primero
    priority = {"Streamwish": 1, "Vidhide": 2, "Filemoon": 3, "Dood": 4, "Voe": 5, "Streamtape": 6, "Directo": 7, "Embed": 8}
    raw_candidates.sort(key=lambda item: priority.get(item["server"], 99))

    return {
        "title": title or "Titulo Importado",
        "year": int(year) if year.isdigit() else "",
        "poster": poster,
        "description": description,
        "mirrors": raw_candidates[:12],
    }


def upsert_catalog_entry(section: str, entry: Dict[str, Any]) -> Dict[str, Any]:
    sec = section if section in ("movies", "series", "anime", "channels_24_7") else "movies"
    catalog = load_catalog()

    if not entry.get("id"):
        prefix = "mov" if sec == "movies" else ("ser" if sec == "series" else ("ani" if sec == "anime" else "ch247"))
        entry["id"] = f"{prefix}-{int(time.time())}"

    items = catalog[sec]
    replaced = False
    for idx, existing in enumerate(items):
        if existing.get("id") == entry["id"]:
            items[idx] = entry
            replaced = True
            break
    if not replaced:
        items.insert(0, entry)

    save_catalog(catalog)
    return entry


def delete_catalog_entry(item_id: str) -> bool:
    catalog = load_catalog()
    removed = False
    for sec in ("movies", "series", "anime", "channels_24_7"):
        before = len(catalog[sec])
        catalog[sec] = [x for x in catalog[sec] if x.get("id") != item_id]
        if len(catalog[sec]) < before:
            removed = True
    if removed:
        save_catalog(catalog)
    return removed


def load_sources_config() -> List[Dict[str, Any]]:
    """Lee plantillas de proveedores embed desde backend/sources.json sin recompilar la app."""
    if not os.path.exists(SOURCES_PATH):
        return []
    try:
        with open(SOURCES_PATH, "r", encoding="utf-8") as fh:
            data = json.load(fh)
        providers = data.get("providers", []) if isinstance(data, dict) else []
        return [p for p in providers if isinstance(p, dict) and p.get("enabled", True)]
    except Exception:
        return []


def load_m3u_24_7_urls() -> List[str]:
    """Lee las URLs de listas M3U 24/7 adicionales configuradas en backend/sources.json."""
    if not os.path.exists(SOURCES_PATH):
        return []
    try:
        with open(SOURCES_PATH, "r", encoding="utf-8") as fh:
            data = json.load(fh)
        urls = data.get("m3u_24_7", []) if isinstance(data, dict) else []
        return [str(u).strip() for u in urls if isinstance(u, str) and u.strip().startswith(("http://", "https://"))]
    except Exception:
        return []


def _norm_title(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", "", (text or "").lower())


def _sort_mirrors_by_lang(mirrors: List[Dict[str, Any]], pref_lang: str) -> List[Dict[str, Any]]:
    want_spain = (pref_lang or "").lower() == "es-es"

    def score(m: Dict[str, Any]) -> int:
        l = (m.get("lang") or "").lower()
        if want_spain:
            if "espana" in l or "españa" in l or "cast" in l:
                return 0
            if "latino" in l:
                return 1
            return 2
        if "latino" in l:
            return 0
        if "espana" in l or "españa" in l or "cast" in l:
            return 1
        return 2

    return sorted(mirrors, key=score)


def find_catalog_mirrors_for_tmdb(
    media_type: str,
    tmdb_id: str,
    title_hint: str = "",
    season: int = 1,
    episode: int = 1,
    pref_lang: str = "es-MX",
) -> List[Dict[str, Any]]:
    """Busca si el titulo ya tiene mirrors guardados en backend/catalog.json por tmdb_id o titulo."""
    catalog = load_catalog()
    sections = ["movies"] if media_type == "movie" else ["series", "anime"]
    norm_hint = _norm_title(title_hint)

    for sec in sections:
        for item in catalog.get(sec, []):
            item_tmdb = str(item.get("tmdb_id") or "")
            matched = (tmdb_id and item_tmdb == str(tmdb_id)) or (
                norm_hint and _norm_title(item.get("title", "")) == norm_hint
            )
            if not matched:
                continue

            if sec == "movies":
                mirrors = item.get("mirrors", [])
                if mirrors:
                    return _sort_mirrors_by_lang(mirrors, pref_lang)
            else:
                for s_obj in item.get("seasons", []):
                    if int(s_obj.get("season") or 1) == int(season):
                        for ep_obj in s_obj.get("episodes", []):
                            if int(ep_obj.get("episode") or 1) == int(episode):
                                ep_mirrors = ep_obj.get("mirrors", [])
                                if ep_mirrors:
                                    return _sort_mirrors_by_lang(ep_mirrors, pref_lang)
    return []


async def import_category_pages(
    category_url: str,
    section: str = "movies",
    language: str = "Latino",
    category_label: str = "Estrenos",
    max_items: int = 25,
) -> List[Dict[str, Any]]:
    """Extrae hasta 25 fichas desde una pagina de categoria HTML con BeautifulSoup4 y guarda en catalog.json."""
    cap = min(max(1, int(max_items or 25)), 25)
    headers = {
        "User-Agent": DEFAULT_UA,
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "es-MX,es;q=0.9,en;q=0.8",
    }

    async with httpx.AsyncClient(follow_redirects=True, timeout=14.0, verify=False) as client:
        resp = await client.get(category_url, headers=headers)
        resp.raise_for_status()
        base_url = str(resp.url)
        soup = BeautifulSoup(resp.text, "html.parser")

    base_host = urlparse(base_url).netloc
    detail_links: List[Dict[str, str]] = []
    seen = set()

    # Detectar tarjetas/enlaces hacia fichas de peliculas/series dentro del mismo dominio
    for anchor in soup.find_all("a", href=True):
        href = urljoin(base_url, anchor["href"].strip())
        if not href.startswith(("http://", "https://")) or href == base_url:
            continue
        parsed = urlparse(href)
        if parsed.netloc != base_host:
            continue
        if href in seen:
            continue
        # Ignorar enlaces de navegacion triviales
        path_low = parsed.path.lower()
        if any(skip in path_low for skip in ("/login", "/register", "/contact", "/dmca", "/tag/", "/page/", "#")):
            continue

        img = anchor.find("img")
        title_txt = anchor.get("title") or (img.get("alt") if img else "") or anchor.get_text(" ", strip=True)
        title_txt = (title_txt or "").strip()
        if not img and len(title_txt) < 3:
            continue

        seen.add(href)
        poster_src = ""
        if img:
            poster_src = urljoin(base_url, str(img.get("data-src") or img.get("src") or "").strip())
        detail_links.append({"url": href, "title": title_txt, "poster": poster_src})
        if len(detail_links) >= cap:
            break

    semaphore = asyncio.Semaphore(5)
    imported: List[Dict[str, Any]] = []

    async def process_one(link_info: Dict[str, str]) -> Optional[Dict[str, Any]]:
        async with semaphore:
            try:
                extracted = await extract_from_webpage(link_info["url"], default_lang=language)
                mirrors = extracted.get("mirrors", [])
                if not mirrors:
                    return None
                title = extracted.get("title") or link_info["title"] or "Titulo Importado"
                poster = extracted.get("poster") or link_info["poster"] or ""
                if section == "movies":
                    entry: Dict[str, Any] = {
                        "title": title,
                        "year": extracted.get("year") or "",
                        "poster": poster,
                        "backdrop": "",
                        "description": extracted.get("description") or "",
                        "language": language,
                        "category": category_label,
                        "mirrors": mirrors,
                    }
                else:
                    entry = {
                        "title": title,
                        "year": extracted.get("year") or "",
                        "poster": poster,
                        "backdrop": "",
                        "description": extracted.get("description") or "",
                        "language": language,
                        "category": category_label,
                        "seasons": [
                            {
                                "season": 1,
                                "episodes": [
                                    {"episode": 1, "title": "Episodio 1", "mirrors": mirrors}
                                ],
                            }
                        ],
                    }
                return upsert_catalog_entry(section, entry)
            except Exception:
                return None

    results = await asyncio.gather(*(process_one(info) for info in detail_links))
    for item in results:
        if item:
            imported.append(item)

    return imported
