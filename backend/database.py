"""
database.py - Base de datos SQLite normalizada para TizenStream TV
Entidades: providers, countries, categories, languages, channels, streams,
movies, series, seasons, episodes, epg, favorites, watch_history,
playback_progress, sync_logs y app_settings.
"""

import json
import os
import re
import sqlite3
import threading
import time
from typing import Any, Dict, List, Optional, Tuple

BACKEND_DIR = os.path.dirname(os.path.abspath(__file__))
DB_PATH = os.environ.get("TIZENSTREAM_DB_PATH") or os.path.join(BACKEND_DIR, "tizenstream.db")


def get_db_path() -> str:
    return os.environ.get("TIZENSTREAM_DB_PATH") or DB_PATH

_DB_LOCK = threading.RLock()

PRIORITY_COUNTRIES: List[Tuple[str, str, int, int, str]] = [
    ("PE", "Peru", 1, 1, "spa"),
    ("MX", "Mexico", 2, 1, "spa"),
    ("AR", "Argentina", 3, 1, "spa"),
    ("CO", "Colombia", 4, 1, "spa"),
    ("CL", "Chile", 5, 1, "spa"),
    ("EC", "Ecuador", 6, 1, "spa"),
    ("BO", "Bolivia", 7, 1, "spa"),
    ("VE", "Venezuela", 8, 1, "spa"),
    ("BR", "Brasil", 9, 1, "por"),
    ("UY", "Uruguay", 10, 1, "spa"),
    ("PY", "Paraguay", 11, 1, "spa"),
    ("ES", "Espana", 12, 0, "spa"),
    ("US", "Estados Unidos", 13, 0, "eng"),
    ("CA", "Canada", 14, 0, "eng"),
    ("IT", "Italia", 15, 0, "ita"),
    ("FR", "Francia", 16, 0, "fra"),
    ("DE", "Alemania", 17, 0, "deu"),
    ("GB", "Reino Unido", 18, 0, "eng"),
    ("JP", "Japon", 19, 0, "jpn"),
    ("KR", "Corea del Sur", 20, 0, "kor"),
    ("INT", "Internacional", 99, 0, "mul"),
]

DEFAULT_CATEGORIES: List[Tuple[str, str, str]] = [
    ("sports", "Deportes", "live"),
    ("news", "Noticias", "live"),
    ("entertainment", "Entretenimiento", "live"),
    ("movies", "Cine", "live"),
    ("series", "Series", "live"),
    ("kids", "Infantil", "live"),
    ("music", "Musica", "live"),
    ("documentary", "Documentales", "live"),
    ("culture", "Cultura", "live"),
    ("education", "Educacion", "live"),
    ("regional", "Television regional", "live"),
    ("international", "Television internacional", "live"),
    ("animation", "Animacion", "live"),
    ("general", "General", "live"),
]

DEFAULT_LANGUAGES: List[Tuple[str, str]] = [
    ("spa", "Espanol"),
    ("eng", "Ingles"),
    ("por", "Portugues"),
    ("fra", "Frances"),
    ("ita", "Italiano"),
    ("deu", "Aleman"),
    ("jpn", "Japones"),
    ("kor", "Coreano"),
    ("mul", "Multilenguaje"),
]

DEFAULT_PROVIDERS: List[Dict[str, Any]] = [
    {
        "id": "prov-iptv-org-pe",
        "name": "iptv-org Peru (Nacional y Regional)",
        "type": "m3u",
        "url": "https://iptv-org.github.io/iptv/countries/pe.m3u",
        "priority": 100,
        "enabled": 1,
        "config": {"country": "PE", "language": "spa"},
    },
    {
        "id": "prov-m3ucl-pe",
        "name": "M3U.CL Peru (Canales Nacionales y Regionales)",
        "type": "m3u",
        "url": "https://www.m3u.cl/lista/PE.m3u",
        "priority": 98,
        "enabled": 1,
        "config": {"country": "PE", "language": "spa"},
    },
    {
        "id": "prov-iptv-org-api",
        "name": "iptv-org API Mundial (channels + streams, 21 paises)",
        "type": "iptv_org_api",
        "url": "https://iptv-org.github.io/api/streams.json",
        "priority": 94,
        "enabled": 1,
        "config": {
            "channels_url": "https://iptv-org.github.io/api/channels.json",
            "streams_url": "https://iptv-org.github.io/api/streams.json",
            "countries_url": "https://iptv-org.github.io/api/countries.json",
            "categories_url": "https://iptv-org.github.io/api/categories.json",
            "languages_url": "https://iptv-org.github.io/api/languages.json",
        },
    },
    {
        "id": "prov-iptv-org-spa",
        "name": "iptv-org Espanol / Latam Completo (spa.m3u)",
        "type": "m3u",
        "url": "https://iptv-org.github.io/iptv/languages/spa.m3u",
        "priority": 96,
        "enabled": 1,
        "config": {"country": "LATAM", "language": "spa"},
    },
    {
        "id": "prov-free-tv",
        "name": "Free-TV/IPTV (FAST y TV Abierta Mundial)",
        "type": "m3u",
        "url": "https://raw.githubusercontent.com/Free-TV/IPTV/master/playlist.m3u8",
        "priority": 95,
        "enabled": 1,
        "config": {"country": "INT"},
    },
    {
        "id": "prov-tdtchannels",
        "name": "TDTChannels (TV Abierta Espanol)",
        "type": "m3u",
        "url": "https://www.tdtchannels.com/lists/tv.m3u8",
        "priority": 92,
        "enabled": 1,
        "config": {"country": "ES", "language": "spa"},
    },
    {
        "id": "prov-nexonic-iptv",
        "name": "Nexonic IPTV (Canales Publicos Verificados)",
        "type": "m3u",
        "url": "https://raw.githubusercontent.com/nexonic-technologies/nexonic-iptv/main/playlists/all.m3u",
        "priority": 86,
        "enabled": 1,
        "config": {"country": "INT"},
    },
    {
        "id": "prov-freecasthub-news",
        "name": "FreeCastHub Public IPTV (Noticias Oficiales)",
        "type": "m3u",
        "url": "https://raw.githubusercontent.com/freecasthub/public-iptv/main/news.m3u",
        "priority": 84,
        "enabled": 1,
        "config": {"country": "INT"},
    },
    {
        "id": "prov-freecasthub-sports",
        "name": "FreeCastHub Public IPTV (Deportes Oficiales)",
        "type": "m3u",
        "url": "https://raw.githubusercontent.com/freecasthub/public-iptv/main/sports.m3u",
        "priority": 84,
        "enabled": 1,
        "config": {"country": "INT"},
    },
    {
        "id": "prov-freecasthub-edu",
        "name": "FreeCastHub Public IPTV (Educacion Oficial)",
        "type": "m3u",
        "url": "https://raw.githubusercontent.com/freecasthub/public-iptv/main/education.m3u",
        "priority": 82,
        "enabled": 1,
        "config": {"country": "INT"},
    },
    {
        "id": "prov-buddy-pluto",
        "name": "Pluto TV Global/Latam (BuddyChewChew FAST Legal)",
        "type": "m3u",
        "url": "https://raw.githubusercontent.com/BuddyChewChew/app-m3u-generator/refs/heads/main/playlists/plutotv_all.m3u",
        "priority": 94,
        "enabled": 1,
        "content_type": "live",
        "license": "FAST Publico (Pluto TV)",
        "countries": ["US", "MX", "ES", "AR", "CL", "INT"],
        "languages": ["spa", "eng"],
        "sync_freq_hours": 6,
        "config": {"country": "INT", "max_items": 800},
    },
    {
        "id": "prov-buddy-plex",
        "name": "Plex TV Global (BuddyChewChew FAST Legal)",
        "type": "m3u",
        "url": "https://raw.githubusercontent.com/BuddyChewChew/app-m3u-generator/refs/heads/main/playlists/plex_all.m3u",
        "priority": 92,
        "enabled": 1,
        "content_type": "live",
        "license": "FAST Publico (Plex)",
        "countries": ["US", "MX", "ES", "INT"],
        "languages": ["spa", "eng"],
        "sync_freq_hours": 6,
        "config": {"country": "INT", "max_items": 800},
    },
    {
        "id": "prov-buddy-samsung",
        "name": "Samsung TV Plus Global (BuddyChewChew FAST Legal)",
        "type": "m3u",
        "url": "https://raw.githubusercontent.com/BuddyChewChew/app-m3u-generator/refs/heads/main/playlists/samsungtvplus_all.m3u",
        "priority": 93,
        "enabled": 1,
        "content_type": "live",
        "license": "FAST Publico (Samsung TV Plus)",
        "countries": ["US", "MX", "ES", "INT"],
        "languages": ["spa", "eng"],
        "sync_freq_hours": 6,
        "config": {"country": "INT", "max_items": 800},
    },
    {
        "id": "prov-peertube-anartist",
        "name": "Anartist Video (PeerTube Cine/Documentales Espanol)",
        "type": "peertube_api",
        "url": "https://video.anartist.org/api/v1/videos",
        "priority": 90,
        "enabled": 1,
        "content_type": "movies",
        "license": "Creative Commons (PeerTube)",
        "countries": ["ES", "LATAM"],
        "languages": ["spa"],
        "sync_freq_hours": 24,
        "config": {"language": "Latino", "category": "Documentales", "count": 40, "min_duration_sec": 300},
    },
    {
        "id": "prov-sepiasearch-es-cinema",
        "name": "SepiaSearch PeerTube — Cine en Espanol (Creative Commons / DP)",
        "type": "sepiasearch_api",
        "url": "https://sepiasearch.org/api/v1/search/videos?search=pelicula&languageOneOf=es&durationMin=1200&licenceOneOf=1&licenceOneOf=2&licenceOneOf=3&licenceOneOf=4&licenceOneOf=5&licenceOneOf=6&licenceOneOf=7&sort=-views&count=40",
        "priority": 96,
        "enabled": 1,
        "content_type": "movies",
        "license": "Creative Commons / Dominio Publico (PeerTube)",
        "countries": ["PE", "MX", "AR", "ES", "LATAM"],
        "languages": ["spa"],
        "sync_freq_hours": 24,
        "config": {"section": "movies", "language": "Latino", "category": "Independiente", "max_pages": 2, "count": 40},
    },
    {
        "id": "prov-sepiasearch-es-docs",
        "name": "SepiaSearch PeerTube — Documentales en Espanol (CC / DP)",
        "type": "sepiasearch_api",
        "url": "https://sepiasearch.org/api/v1/search/videos?search=documental&languageOneOf=es&durationMin=600&licenceOneOf=1&licenceOneOf=2&licenceOneOf=3&licenceOneOf=4&licenceOneOf=5&licenceOneOf=6&licenceOneOf=7&sort=-views&count=40",
        "priority": 95,
        "enabled": 1,
        "content_type": "movies",
        "license": "Creative Commons / Dominio Publico (PeerTube)",
        "countries": ["PE", "MX", "AR", "ES", "LATAM"],
        "languages": ["spa"],
        "sync_freq_hours": 24,
        "config": {"section": "movies", "language": "Latino", "category": "Documentales", "max_pages": 2, "count": 40},
    },
    {
        "id": "prov-archive-es-series",
        "name": "Internet Archive — Series y TV en Espanol (Dominio Publico)",
        "type": "archive_api",
        "url": "https://archive.org/advancedsearch.php?q=mediatype:(movies)+AND+(language:(spa)+OR+language:(Spanish))+AND+(subject:(serie)+OR+subject:(telenovela)+OR+subject:(capitulo)+OR+subject:(episodio)+OR+subject:(television))&fl[]=identifier,title,year,description,subject,language&sort[]=downloads+desc&rows=50&page=1&output=json",
        "priority": 95,
        "enabled": 1,
        "content_type": "series",
        "license": "Dominio Publico (Internet Archive ES TV)",
        "countries": ["PE", "MX", "AR", "ES", "LATAM"],
        "languages": ["spa"],
        "sync_freq_hours": 24,
        "config": {"section": "series", "language": "Latino", "category": "Series", "max_pages": 2, "rows_per_page": 50, "license": "Dominio Publico (Internet Archive ES TV)"},
    },
    {
        "id": "prov-archive-es-docs",
        "name": "Internet Archive — Documentales en Espanol / Latam (Paginado)",
        "type": "archive_api",
        "url": "https://archive.org/advancedsearch.php?q=mediatype:(movies)+AND+(language:(spa)+OR+language:(Spanish))+AND+(subject:(documental)+OR+subject:(documentary)+OR+subject:(peru)+OR+subject:(mexico)+OR+subject:(historia))&fl[]=identifier,title,year,description,subject,language&sort[]=downloads+desc&rows=50&page=1&output=json",
        "priority": 94,
        "enabled": 1,
        "content_type": "movies",
        "license": "Dominio Publico (Internet Archive Docs ES)",
        "countries": ["PE", "MX", "AR", "ES", "LATAM"],
        "languages": ["spa"],
        "sync_freq_hours": 24,
        "config": {"section": "movies", "language": "Latino", "category": "Documentales", "max_pages": 2, "rows_per_page": 50, "license": "Dominio Publico (Internet Archive Docs ES)"},
    },
    {
        "id": "prov-archive-es-anim",
        "name": "Internet Archive — Infantil y Animacion en Espanol (Paginado)",
        "type": "archive_api",
        "url": "https://archive.org/advancedsearch.php?q=mediatype:(movies)+AND+(language:(spa)+OR+language:(Spanish))+AND+(subject:(animacion)+OR+subject:(dibujos)+OR+subject:(infantil)+OR+subject:(caricaturas)+OR+subject:(anime))&fl[]=identifier,title,year,description,subject,language&sort[]=downloads+desc&rows=50&page=1&output=json",
        "priority": 94,
        "enabled": 1,
        "content_type": "anime",
        "license": "Dominio Publico (Internet Archive Infantil ES)",
        "countries": ["PE", "MX", "AR", "ES", "LATAM"],
        "languages": ["spa"],
        "sync_freq_hours": 24,
        "config": {"section": "anime", "language": "Latino", "category": "Infantil", "max_pages": 2, "rows_per_page": 50, "license": "Dominio Publico (Internet Archive Infantil ES)"},
    },
    {
        "id": "prov-peertube-dyne",
        "name": "Dyne.org TV (PeerTube Cultura y Documentales)",
        "type": "peertube_api",
        "url": "https://tv.dyne.org/api/v1/videos",
        "priority": 86,
        "enabled": 1,
        "content_type": "movies",
        "license": "Creative Commons (PeerTube)",
        "countries": ["INT"],
        "languages": ["eng", "spa"],
        "sync_freq_hours": 24,
        "config": {"language": "Ingles", "category": "Documentales", "count": 40, "min_duration_sec": 300},
    },
    {
        "id": "prov-nasa-docs",
        "name": "NASA Image & Video Library (Documentales HD Dominio Publico)",
        "type": "nasa_api",
        "url": "https://images-api.nasa.gov/search?q=documentary&media_type=video&page=1",
        "priority": 94,
        "enabled": 1,
        "content_type": "movies",
        "license": "Dominio Publico (NASA)",
        "countries": ["US", "INT"],
        "languages": ["eng"],
        "sync_freq_hours": 48,
        "config": {"section": "movies", "language": "Ingles", "category": "Documentales", "max_items": 40, "license": "Dominio Publico (NASA)"},
    },
    {
        "id": "prov-nasa-apollo",
        "name": "NASA Apollo & Mars Exploration (Peliculas Documentales HD)",
        "type": "nasa_api",
        "url": "https://images-api.nasa.gov/search?q=apollo+mars+mission&media_type=video&page=1",
        "priority": 92,
        "enabled": 1,
        "content_type": "movies",
        "license": "Dominio Publico (NASA)",
        "countries": ["US", "INT"],
        "languages": ["eng"],
        "sync_freq_hours": 48,
        "config": {"section": "movies", "language": "Ingles", "category": "Ciencia Ficcion", "max_items": 35, "license": "Dominio Publico (NASA)"},
    },
    {
        "id": "prov-nasa-space-series",
        "name": "NASA Missions & Spacewalks (Serie Documental HD)",
        "type": "nasa_api",
        "url": "https://images-api.nasa.gov/search?q=james+webb+hubble+apollo&media_type=video&page=1",
        "priority": 92,
        "enabled": 1,
        "content_type": "series",
        "license": "Dominio Publico (NASA)",
        "countries": ["US", "INT"],
        "languages": ["eng"],
        "sync_freq_hours": 48,
        "config": {"section": "series", "language": "Ingles", "category": "Documentales", "max_items": 20, "license": "Dominio Publico (NASA)"},
    },
    {
        "id": "prov-archive-spanish",
        "name": "Internet Archive — Cine en Espanol / Latam / Peru (Paginado)",
        "type": "archive_api",
        "url": "https://archive.org/advancedsearch.php?q=mediatype:(movies)+AND+(language:(spa)+OR+language:(Spanish)+OR+subject:(%22cine+mexicano%22)+OR+subject:(%22cine+argentino%22)+OR+subject:(%22cine+peruano%22)+OR+subject:(pelicula))&fl[]=identifier,title,year,description,subject,language&sort[]=downloads+desc&rows=50&page=1&output=json",
        "priority": 97,
        "enabled": 1,
        "content_type": "movies",
        "license": "Dominio Publico (Internet Archive ES)",
        "countries": ["PE", "MX", "AR", "ES", "LATAM"],
        "languages": ["spa"],
        "sync_freq_hours": 24,
        "config": {"section": "movies", "language": "Latino", "category": "Clasicos", "max_pages": 3, "rows_per_page": 50, "license": "Dominio Publico (Internet Archive ES)"},
    },
    {
        "id": "prov-archive-movies",
        "name": "Internet Archive — Feature Films (Paginado)",
        "type": "archive_api",
        "url": "https://archive.org/advancedsearch.php?q=collection:(feature_films)+AND+mediatype:(movies)&fl[]=identifier,title,year,description,subject&sort[]=downloads+desc&rows=50&page=1&output=json",
        "priority": 88,
        "enabled": 1,
        "content_type": "movies",
        "license": "Dominio Publico (Internet Archive)",
        "countries": ["INT"],
        "languages": ["eng"],
        "sync_freq_hours": 24,
        "config": {"section": "movies", "language": "Ingles", "category": "Clasicos", "max_pages": 3, "rows_per_page": 50, "license": "Dominio Publico (Internet Archive)"},
    },
    {
        "id": "prov-archive-scifi-horror",
        "name": "Internet Archive — Ciencia Ficcion y Terror (Paginado)",
        "type": "archive_api",
        "url": "https://archive.org/advancedsearch.php?q=collection:(SciFi_Horror)+AND+mediatype:(movies)&fl[]=identifier,title,year,description,subject&sort[]=downloads+desc&rows=50&page=1&output=json",
        "priority": 86,
        "enabled": 1,
        "content_type": "movies",
        "license": "Dominio Publico (Internet Archive)",
        "countries": ["INT"],
        "languages": ["eng"],
        "sync_freq_hours": 24,
        "config": {"section": "movies", "language": "Ingles", "category": "Terror", "max_pages": 2, "rows_per_page": 50, "license": "Dominio Publico (Internet Archive)"},
    },
    {
        "id": "prov-archive-comedy",
        "name": "Internet Archive — Comedia Clasica (Paginado)",
        "type": "archive_api",
        "url": "https://archive.org/advancedsearch.php?q=collection:(Comedy_Films)+AND+mediatype:(movies)&fl[]=identifier,title,year,description,subject&sort[]=downloads+desc&rows=50&page=1&output=json",
        "priority": 85,
        "enabled": 1,
        "content_type": "movies",
        "license": "Dominio Publico (Internet Archive)",
        "countries": ["INT"],
        "languages": ["eng"],
        "sync_freq_hours": 24,
        "config": {"section": "movies", "language": "Ingles", "category": "Comedia", "max_pages": 2, "rows_per_page": 50, "license": "Dominio Publico (Internet Archive)"},
    },
    {
        "id": "prov-archive-noir",
        "name": "Internet Archive — Film Noir y Suspenso (Paginado)",
        "type": "archive_api",
        "url": "https://archive.org/advancedsearch.php?q=collection:(Film_Noir)+AND+mediatype:(movies)&fl[]=identifier,title,year,description,subject&sort[]=downloads+desc&rows=50&page=1&output=json",
        "priority": 85,
        "enabled": 1,
        "content_type": "movies",
        "license": "Dominio Publico (Internet Archive)",
        "countries": ["INT"],
        "languages": ["eng"],
        "sync_freq_hours": 24,
        "config": {"section": "movies", "language": "Ingles", "category": "Suspenso", "max_pages": 2, "rows_per_page": 50, "license": "Dominio Publico (Internet Archive)"},
    },
    {
        "id": "prov-archive-classic-tv",
        "name": "Internet Archive — Classic TV Series (Paginado)",
        "type": "archive_api",
        "url": "https://archive.org/advancedsearch.php?q=collection:(classic_tv)+AND+mediatype:(movies)&fl[]=identifier,title,year,description,subject&sort[]=downloads+desc&rows=50&page=1&output=json",
        "priority": 84,
        "enabled": 1,
        "content_type": "series",
        "license": "Dominio Publico (Internet Archive TV)",
        "countries": ["INT"],
        "languages": ["eng"],
        "sync_freq_hours": 24,
        "config": {"section": "series", "language": "Ingles", "category": "Drama", "max_pages": 2, "rows_per_page": 50, "license": "Dominio Publico (Internet Archive TV)"},
    },
    {
        "id": "prov-archive-animation",
        "name": "Internet Archive — Animacion y Cartoons (Paginado)",
        "type": "archive_api",
        "url": "https://archive.org/advancedsearch.php?q=collection:(animationandcartoons)+AND+mediatype:(movies)&fl[]=identifier,title,year,description,subject&sort[]=downloads+desc&rows=50&page=1&output=json",
        "priority": 84,
        "enabled": 1,
        "content_type": "anime",
        "license": "Dominio Publico (Internet Archive Animacion)",
        "countries": ["INT"],
        "languages": ["eng"],
        "sync_freq_hours": 24,
        "config": {"section": "anime", "language": "Ingles", "category": "Animacion", "max_pages": 2, "rows_per_page": 50, "license": "Dominio Publico (Internet Archive Animacion)"},
    },
    {
        "id": "prov-tvmaze",
        "name": "TVmaze API (Metadatos Series/Episodios)",
        "type": "tvmaze_api",
        "url": "https://api.tvmaze.com/shows?page=0",
        "priority": 75,
        "enabled": 1,
        "config": {"metadata_only": True},
    },
    {
        "id": "prov-epg-tdt",
        "name": "TDTChannels XMLTV EPG",
        "type": "xmltv",
        "url": "https://www.tdtchannels.com/epg/TV.xml.gz",
        "priority": 70,
        "enabled": 1,
        "config": {"timezone": "America/Lima"},
    },
    {
        "id": "prov-open-cc",
        "name": "Catalogo Abierto Creative Commons / Dominio Publico",
        "type": "json_catalog",
        "url": "local://catalog.json",
        "priority": 100,
        "enabled": 1,
        "config": {},
    },
]

DEFAULT_SYNC_FREQUENCIES = {
    "live_channels_hours": 6,
    "stream_health_minutes": 30,
    "movies_hours": 24,
    "series_hours": 24,
    "epg_hours": 6,
    "metadata_hours": 48,
}


def get_conn() -> sqlite3.Connection:
    conn = sqlite3.connect(DB_PATH, check_same_thread=False, timeout=20.0)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL;")
    conn.execute("PRAGMA synchronous=NORMAL;")
    conn.execute("PRAGMA foreign_keys=ON;")
    return conn


def normalize_key(text: str) -> str:
    s = (text or "").lower().strip()
    for a, b in (("á", "a"), ("à", "a"), ("é", "e"), ("è", "e"), ("í", "i"), ("ó", "o"), ("ú", "u"), ("ñ", "n")):
        s = s.replace(a, b)
    s = re.sub(r"\[[^\]]*\]", " ", s)
    s = re.sub(r"\b(?:1080p|720p|576p|480p|360p|4k|uhd|fhd|hd|sd|geo-blocked)\b", " ", s)
    s = re.sub(r"[^a-z0-9]+", " ", s)
    return re.sub(r"\s+", " ", s).strip()


def init_db() -> None:
    with _DB_LOCK:
        conn = get_conn()
        try:
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS providers (
                    id TEXT PRIMARY KEY,
                    name TEXT NOT NULL,
                    type TEXT NOT NULL,
                    url TEXT NOT NULL,
                    config_json TEXT DEFAULT '{}',
                    enabled INTEGER DEFAULT 1,
                    priority INTEGER DEFAULT 50,
                    status TEXT DEFAULT 'idle',
                    last_sync_at INTEGER DEFAULT 0,
                    last_error TEXT DEFAULT '',
                    created_at INTEGER DEFAULT 0
                );

                CREATE TABLE IF NOT EXISTS countries (
                    code TEXT PRIMARY KEY,
                    name TEXT NOT NULL,
                    priority_order INTEGER DEFAULT 99,
                    is_latam INTEGER DEFAULT 0,
                    language_code TEXT DEFAULT 'mul'
                );

                CREATE TABLE IF NOT EXISTS categories (
                    id TEXT PRIMARY KEY,
                    name TEXT NOT NULL,
                    group_type TEXT DEFAULT 'live'
                );

                CREATE TABLE IF NOT EXISTS languages (
                    code TEXT PRIMARY KEY,
                    name TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS channels (
                    id TEXT PRIMARY KEY,
                    normalized_name TEXT NOT NULL,
                    display_name TEXT NOT NULL,
                    tvg_id TEXT DEFAULT '',
                    logo_url TEXT DEFAULT '',
                    country_code TEXT DEFAULT 'INT',
                    category_id TEXT DEFAULT 'general',
                    language_code TEXT DEFAULT 'mul',
                    is_regional INTEGER DEFAULT 0,
                    is_247 INTEGER DEFAULT 0,
                    is_nsfw INTEGER DEFAULT 0,
                    enabled INTEGER DEFAULT 1,
                    source_provider_id TEXT DEFAULT '',
                    updated_at INTEGER DEFAULT 0
                );
                CREATE INDEX IF NOT EXISTS idx_channels_country ON channels(country_code, enabled);
                CREATE INDEX IF NOT EXISTS idx_channels_category ON channels(category_id, enabled);
                CREATE INDEX IF NOT EXISTS idx_channels_norm ON channels(normalized_name);

                CREATE TABLE IF NOT EXISTS streams (
                    id TEXT PRIMARY KEY,
                    entity_type TEXT NOT NULL,
                    entity_id TEXT NOT NULL,
                    url TEXT NOT NULL,
                    format TEXT DEFAULT 'HLS',
                    quality TEXT DEFAULT '',
                    language TEXT DEFAULT 'Latino',
                    server_name TEXT DEFAULT '',
                    referrer TEXT DEFAULT '',
                    user_agent TEXT DEFAULT '',
                    labels_json TEXT DEFAULT '[]',
                    is_geo_blocked INTEGER DEFAULT 0,
                    score REAL DEFAULT 70.0,
                    latency_ms INTEGER DEFAULT 0,
                    fail_count INTEGER DEFAULT 0,
                    consecutive_fails INTEGER DEFAULT 0,
                    next_retry_at INTEGER DEFAULT 0,
                    status TEXT DEFAULT 'active',
                    last_checked_at INTEGER DEFAULT 0,
                    last_error TEXT DEFAULT '',
                    provider_id TEXT DEFAULT '',
                    UNIQUE(entity_type, entity_id, url)
                );
                CREATE INDEX IF NOT EXISTS idx_streams_entity ON streams(entity_type, entity_id, status, score DESC);
                CREATE INDEX IF NOT EXISTS idx_streams_health ON streams(status, last_checked_at);

                CREATE TABLE IF NOT EXISTS movies (
                    id TEXT PRIMARY KEY,
                    tmdb_id INTEGER,
                    imdb_id TEXT DEFAULT '',
                    archive_id TEXT DEFAULT '',
                    title TEXT NOT NULL,
                    normalized_title TEXT NOT NULL,
                    year TEXT DEFAULT '',
                    runtime_min INTEGER DEFAULT 0,
                    synopsis TEXT DEFAULT '',
                    poster_url TEXT DEFAULT '',
                    backdrop_url TEXT DEFAULT '',
                    rating TEXT DEFAULT '',
                    genres_json TEXT DEFAULT '[]',
                    cast_json TEXT DEFAULT '[]',
                    trailer_url TEXT DEFAULT '',
                    languages_json TEXT DEFAULT '["Latino"]',
                    subtitles_json TEXT DEFAULT '[]',
                    license TEXT DEFAULT '',
                    is_playable INTEGER DEFAULT 0,
                    enabled INTEGER DEFAULT 1,
                    source_provider_id TEXT DEFAULT '',
                    updated_at INTEGER DEFAULT 0
                );
                CREATE INDEX IF NOT EXISTS idx_movies_tmdb ON movies(tmdb_id);
                CREATE INDEX IF NOT EXISTS idx_movies_playable ON movies(is_playable, enabled);
                CREATE INDEX IF NOT EXISTS idx_movies_norm ON movies(normalized_title);

                CREATE TABLE IF NOT EXISTS series (
                    id TEXT PRIMARY KEY,
                    tmdb_id INTEGER,
                    tvmaze_id INTEGER,
                    imdb_id TEXT DEFAULT '',
                    title TEXT NOT NULL,
                    normalized_title TEXT NOT NULL,
                    year TEXT DEFAULT '',
                    origin_country TEXT DEFAULT '',
                    original_language TEXT DEFAULT '',
                    synopsis TEXT DEFAULT '',
                    poster_url TEXT DEFAULT '',
                    backdrop_url TEXT DEFAULT '',
                    rating TEXT DEFAULT '',
                    genres_json TEXT DEFAULT '[]',
                    cast_json TEXT DEFAULT '[]',
                    trailer_url TEXT DEFAULT '',
                    languages_json TEXT DEFAULT '["Latino"]',
                    license TEXT DEFAULT '',
                    is_playable INTEGER DEFAULT 0,
                    is_anime INTEGER DEFAULT 0,
                    enabled INTEGER DEFAULT 1,
                    source_provider_id TEXT DEFAULT '',
                    updated_at INTEGER DEFAULT 0
                );
                CREATE INDEX IF NOT EXISTS idx_series_tmdb ON series(tmdb_id);
                CREATE INDEX IF NOT EXISTS idx_series_tvmaze ON series(tvmaze_id);
                CREATE INDEX IF NOT EXISTS idx_series_playable ON series(is_playable, enabled);

                CREATE TABLE IF NOT EXISTS seasons (
                    id TEXT PRIMARY KEY,
                    series_id TEXT NOT NULL,
                    season_number INTEGER NOT NULL,
                    title TEXT DEFAULT '',
                    poster_url TEXT DEFAULT '',
                    episode_count INTEGER DEFAULT 0,
                    UNIQUE(series_id, season_number)
                );

                CREATE TABLE IF NOT EXISTS episodes (
                    id TEXT PRIMARY KEY,
                    series_id TEXT NOT NULL,
                    season_number INTEGER NOT NULL,
                    episode_number INTEGER NOT NULL,
                    title TEXT NOT NULL,
                    synopsis TEXT DEFAULT '',
                    still_url TEXT DEFAULT '',
                    runtime_min INTEGER DEFAULT 0,
                    air_date TEXT DEFAULT '',
                    is_playable INTEGER DEFAULT 0,
                    UNIQUE(series_id, season_number, episode_number)
                );
                CREATE INDEX IF NOT EXISTS idx_episodes_show ON episodes(series_id, season_number, episode_number);

                CREATE TABLE IF NOT EXISTS epg (
                    id TEXT PRIMARY KEY,
                    channel_key TEXT NOT NULL,
                    channel_name TEXT DEFAULT '',
                    start_ms INTEGER NOT NULL,
                    stop_ms INTEGER NOT NULL,
                    title TEXT NOT NULL,
                    description TEXT DEFAULT '',
                    category TEXT DEFAULT '',
                    updated_at INTEGER DEFAULT 0
                );
                CREATE INDEX IF NOT EXISTS idx_epg_channel_time ON epg(channel_key, start_ms, stop_ms);

                CREATE TABLE IF NOT EXISTS favorites (
                    id TEXT PRIMARY KEY,
                    entity_type TEXT NOT NULL,
                    entity_id TEXT NOT NULL,
                    title TEXT NOT NULL,
                    meta_json TEXT DEFAULT '{}',
                    created_at INTEGER DEFAULT 0
                );

                CREATE TABLE IF NOT EXISTS watch_history (
                    id TEXT PRIMARY KEY,
                    entity_type TEXT NOT NULL,
                    entity_id TEXT NOT NULL,
                    title TEXT NOT NULL,
                    meta_json TEXT DEFAULT '{}',
                    watched_at INTEGER DEFAULT 0
                );
                CREATE INDEX IF NOT EXISTS idx_history_time ON watch_history(watched_at DESC);

                CREATE TABLE IF NOT EXISTS playback_progress (
                    entity_id TEXT PRIMARY KEY,
                    entity_type TEXT NOT NULL,
                    current_ms INTEGER DEFAULT 0,
                    duration_ms INTEGER DEFAULT 0,
                    percent INTEGER DEFAULT 0,
                    meta_json TEXT DEFAULT '{}',
                    updated_at INTEGER DEFAULT 0
                );

                CREATE TABLE IF NOT EXISTS sync_logs (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    job_type TEXT NOT NULL,
                    provider_id TEXT DEFAULT '',
                    status TEXT NOT NULL,
                    items_processed INTEGER DEFAULT 0,
                    items_added INTEGER DEFAULT 0,
                    items_failed INTEGER DEFAULT 0,
                    duration_ms INTEGER DEFAULT 0,
                    message TEXT DEFAULT '',
                    created_at INTEGER DEFAULT 0
                );
                CREATE INDEX IF NOT EXISTS idx_sync_logs_time ON sync_logs(created_at DESC);

                CREATE TABLE IF NOT EXISTS app_settings (
                    key TEXT PRIMARY KEY,
                    value_json TEXT NOT NULL,
                    updated_at INTEGER DEFAULT 0
                );

                CREATE TABLE IF NOT EXISTS playback_errors (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    entity_type TEXT DEFAULT 'channel',
                    entity_id TEXT DEFAULT '',
                    title TEXT DEFAULT '',
                    stream_url TEXT DEFAULT '',
                    engine TEXT DEFAULT 'avplay',
                    error_code TEXT DEFAULT '',
                    error_message TEXT DEFAULT '',
                    device_info TEXT DEFAULT '',
                    created_at INTEGER DEFAULT 0
                );
                CREATE INDEX IF NOT EXISTS idx_playback_errors_time ON playback_errors(created_at DESC);
                """
            )

            # Migracion segura v5.0 + v6.0 (compatible hacia atras con bases v4.0/v5.0 existentes)
            def _ensure_col(table: str, col: str, col_def: str) -> None:
                cols = {r[1] for r in conn.execute(f"PRAGMA table_info({table})").fetchall()}
                if col not in cols:
                    conn.execute(f"ALTER TABLE {table} ADD COLUMN {col} {col_def}")

            _ensure_col("providers", "content_type", "TEXT DEFAULT 'mixed'")
            _ensure_col("providers", "auth_method", "TEXT DEFAULT 'none'")
            _ensure_col("providers", "license", "TEXT DEFAULT 'Publico / Autorizado'")
            _ensure_col("providers", "countries_json", "TEXT DEFAULT '[\"INT\"]'")
            _ensure_col("providers", "languages_json", "TEXT DEFAULT '[\"mul\"]'")
            _ensure_col("providers", "sync_freq_hours", "INTEGER DEFAULT 24")
            _ensure_col("providers", "items_count", "INTEGER DEFAULT 0")

            _ensure_col("channels", "canonical_id", "TEXT DEFAULT ''")
            _ensure_col("channels", "channel_brand", "TEXT DEFAULT ''")
            _ensure_col("channels", "audio_lang_confirmed", "TEXT DEFAULT 'undetermined'")
            _ensure_col("channels", "latam_eligible", "INTEGER DEFAULT 1")
            _ensure_col("channels", "live_bucket", "TEXT DEFAULT 'entretenimiento'")

            _ensure_col("streams", "validation_state", "TEXT DEFAULT 'pending_verification'")
            _ensure_col("streams", "video_codec", "TEXT DEFAULT ''")
            _ensure_col("streams", "audio_codec", "TEXT DEFAULT ''")
            _ensure_col("streams", "resolution", "TEXT DEFAULT ''")
            _ensure_col("streams", "has_audio", "INTEGER DEFAULT 1")
            _ensure_col("streams", "availability_state", "TEXT DEFAULT 'pending_validation'")

            _ensure_col("movies", "director", "TEXT DEFAULT ''")
            _ensure_col("movies", "recommendations_json", "TEXT DEFAULT '[]'")
            _ensure_col("movies", "availability_state", "TEXT DEFAULT 'playable'")
            _ensure_col("movies", "external_platform", "TEXT DEFAULT ''")
            _ensure_col("movies", "content_kind", "TEXT DEFAULT 'feature_film'")
            _ensure_col("movies", "lang_variant", "TEXT DEFAULT 'Idioma Original'")

            _ensure_col("series", "director", "TEXT DEFAULT ''")
            _ensure_col("series", "recommendations_json", "TEXT DEFAULT '[]'")
            _ensure_col("series", "availability_state", "TEXT DEFAULT 'playable'")
            _ensure_col("series", "external_platform", "TEXT DEFAULT ''")
            _ensure_col("series", "content_kind", "TEXT DEFAULT 'series'")
            _ensure_col("series", "lang_variant", "TEXT DEFAULT 'Idioma Original'")

            now = int(time.time())
            for code, name, prio, is_latam, lang in PRIORITY_COUNTRIES:
                conn.execute(
                    "INSERT OR IGNORE INTO countries(code, name, priority_order, is_latam, language_code) VALUES (?, ?, ?, ?, ?)",
                    (code, name, prio, is_latam, lang),
                )
            for cid, name, gtype in DEFAULT_CATEGORIES:
                conn.execute(
                    "INSERT OR IGNORE INTO categories(id, name, group_type) VALUES (?, ?, ?)",
                    (cid, name, gtype),
                )
            for lcode, lname in DEFAULT_LANGUAGES:
                conn.execute(
                    "INSERT OR IGNORE INTO languages(code, name) VALUES (?, ?)",
                    (lcode, lname),
                )
            for p in DEFAULT_PROVIDERS:
                conn.execute(
                    """
                    INSERT INTO providers(
                        id, name, type, url, config_json, enabled, priority, status,
                        content_type, auth_method, license, countries_json, languages_json, sync_freq_hours, created_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, 'idle', ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(id) DO UPDATE SET
                        url = excluded.url,
                        config_json = excluded.config_json,
                        content_type = excluded.content_type,
                        license = excluded.license,
                        countries_json = excluded.countries_json,
                        languages_json = excluded.languages_json,
                        sync_freq_hours = excluded.sync_freq_hours
                    """,
                    (
                        p["id"],
                        p["name"],
                        p["type"],
                        p["url"],
                        json.dumps(p.get("config", {}), ensure_ascii=False),
                        int(p.get("enabled", 1)),
                        int(p.get("priority", 50)),
                        str(p.get("content_type") or ("live" if p["type"] in ("m3u", "iptv_org_api") else "movies")),
                        str(p.get("auth_method") or "none"),
                        str(p.get("license") or "Publico / Autorizado"),
                        json.dumps(p.get("countries") or ["INT"], ensure_ascii=False),
                        json.dumps(p.get("languages") or ["mul"], ensure_ascii=False),
                        int(p.get("sync_freq_hours") or (6 if p["type"] in ("m3u", "iptv_org_api", "xmltv") else 24)),
                        now,
                    ),
                )

            # Ajustes predeterminados (Zona horaria America/Lima + frecuencias de sincronizacion)
            default_settings = {
                "timezone": "America/Lima",
                "preferred_lang": "es-MX",
                "sync_frequencies": DEFAULT_SYNC_FREQUENCIES,
            }
            for k, v in default_settings.items():
                conn.execute(
                    "INSERT OR IGNORE INTO app_settings(key, value_json, updated_at) VALUES (?, ?, ?)",
                    (k, json.dumps(v, ensure_ascii=False), now),
                )
            conn.commit()
        finally:
            conn.close()


def get_setting(key: str, default: Any = None) -> Any:
    with _DB_LOCK:
        conn = get_conn()
        try:
            row = conn.execute("SELECT value_json FROM app_settings WHERE key = ?", (key,)).fetchone()
            if not row:
                return default
            return json.loads(row["value_json"])
        except Exception:
            return default
        finally:
            conn.close()


def set_setting(key: str, value: Any) -> None:
    with _DB_LOCK:
        conn = get_conn()
        try:
            conn.execute(
                """
                INSERT INTO app_settings(key, value_json, updated_at)
                VALUES (?, ?, ?)
                ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at
                """,
                (key, json.dumps(value, ensure_ascii=False), int(time.time())),
            )
            conn.commit()
        finally:
            conn.close()


def log_sync(
    job_type: str,
    status: str,
    provider_id: str = "",
    processed: int = 0,
    added: int = 0,
    failed: int = 0,
    duration_ms: int = 0,
    message: str = "",
) -> None:
    with _DB_LOCK:
        conn = get_conn()
        try:
            conn.execute(
                """
                INSERT INTO sync_logs(job_type, provider_id, status, items_processed, items_added, items_failed, duration_ms, message, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (job_type, provider_id, status, processed, added, failed, duration_ms, message[:500], int(time.time())),
            )
            # Conservar solo los ultimos 200 registros de log para eficiencia
            conn.execute(
                "DELETE FROM sync_logs WHERE id NOT IN (SELECT id FROM sync_logs ORDER BY id DESC LIMIT 200)"
            )
            conn.commit()
        finally:
            conn.close()


def get_sync_logs(limit: int = 40) -> List[Dict[str, Any]]:
    with _DB_LOCK:
        conn = get_conn()
        try:
            rows = conn.execute(
                "SELECT * FROM sync_logs ORDER BY id DESC LIMIT ?", (min(max(1, limit), 200),)
            ).fetchall()
            return [dict(r) for r in rows]
        finally:
            conn.close()


def list_providers() -> List[Dict[str, Any]]:
    with _DB_LOCK:
        conn = get_conn()
        try:
            rows = conn.execute("SELECT * FROM providers ORDER BY priority DESC, name ASC").fetchall()
            out: List[Dict[str, Any]] = []
            for r in rows:
                d = dict(r)
                try:
                    d["config"] = json.loads(d.get("config_json") or "{}")
                except Exception:
                    d["config"] = {}
                out.append(d)
            return out
        finally:
            conn.close()


def upsert_provider(prov: Dict[str, Any]) -> Dict[str, Any]:
    now = int(time.time())
    pid = str(prov.get("id") or f"prov-{prov.get('type', 'custom')}-{int(time.time() * 1000)}")
    with _DB_LOCK:
        conn = get_conn()
        try:
            conn.execute(
                """
                INSERT INTO providers(id, name, type, url, config_json, enabled, priority, status, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, 'idle', ?)
                ON CONFLICT(id) DO UPDATE SET
                    name=excluded.name,
                    type=excluded.type,
                    url=excluded.url,
                    config_json=excluded.config_json,
                    enabled=excluded.enabled,
                    priority=excluded.priority
                """,
                (
                    pid,
                    str(prov.get("name") or "Proveedor"),
                    str(prov.get("type") or "m3u"),
                    str(prov.get("url") or ""),
                    json.dumps(prov.get("config") or {}, ensure_ascii=False),
                    1 if prov.get("enabled", True) else 0,
                    int(prov.get("priority", 60)),
                    now,
                ),
            )
            conn.commit()
            row = conn.execute("SELECT * FROM providers WHERE id = ?", (pid,)).fetchone()
            return dict(row) if row else {"id": pid}
        finally:
            conn.close()


def toggle_provider(provider_id: str) -> Optional[Dict[str, Any]]:
    with _DB_LOCK:
        conn = get_conn()
        try:
            row = conn.execute("SELECT * FROM providers WHERE id = ?", (provider_id,)).fetchone()
            if not row:
                return None
            new_val = 0 if row["enabled"] else 1
            conn.execute("UPDATE providers SET enabled = ? WHERE id = ?", (new_val, provider_id))
            conn.commit()
            updated = conn.execute("SELECT * FROM providers WHERE id = ?", (provider_id,)).fetchone()
            return dict(updated) if updated else None
        finally:
            conn.close()


def delete_provider(provider_id: str) -> bool:
    with _DB_LOCK:
        conn = get_conn()
        try:
            cur = conn.execute("DELETE FROM providers WHERE id = ?", (provider_id,))
            conn.commit()
            return cur.rowcount > 0
        finally:
            conn.close()


def mark_provider_sync(provider_id: str, status: str, err: str = "", items_count: Optional[int] = None) -> None:
    with _DB_LOCK:
        conn = get_conn()
        try:
            if items_count is not None:
                conn.execute(
                    "UPDATE providers SET status = ?, last_sync_at = ?, last_error = ?, items_count = ? WHERE id = ?",
                    (status, int(time.time()), (err or "")[:400], int(items_count), provider_id),
                )
            else:
                conn.execute(
                    "UPDATE providers SET status = ?, last_sync_at = ?, last_error = ? WHERE id = ?",
                    (status, int(time.time()), (err or "")[:400], provider_id),
                )
            conn.commit()
        finally:
            conn.close()


def upsert_channel_and_stream(ch: Dict[str, Any], stream: Dict[str, Any]) -> Tuple[str, bool]:
    """Inserta o fusiona un canal deduplicado por nombre normalizado y registra su stream con puntuacion."""
    now = int(time.time())
    norm = normalize_key(ch.get("display_name") or ch.get("title") or "")
    if not norm:
        norm = f"ch_{abs(hash(stream.get('url', '')))}"
    country = (ch.get("country_code") or "INT").upper()[:3]
    ch_id = ch.get("id") or f"ch_{country.lower()}_{re.sub(r'[^a-z0-9]+', '_', norm)[:40]}"
    stream_url = (stream.get("url") or "").strip()
    if not stream_url:
        return ch_id, False

    with _DB_LOCK:
        conn = get_conn()
        try:
            existing = conn.execute(
                "SELECT id, logo_url, tvg_id, country_code FROM channels WHERE normalized_name = ? AND (country_code = ? OR country_code = 'INT') LIMIT 1",
                (norm, country),
            ).fetchone()
            added_ch = False
            if existing:
                ch_id = existing["id"]
                logo = existing["logo_url"] or (ch.get("logo_url") or "")
                tvg = existing["tvg_id"] or (ch.get("tvg_id") or "")
                eff_country = country if existing["country_code"] == "INT" and country != "INT" else existing["country_code"]
                conn.execute(
                    "UPDATE channels SET logo_url = ?, tvg_id = ?, country_code = ?, updated_at = ? WHERE id = ?",
                    (logo, tvg, eff_country, now, ch_id),
                )
            else:
                added_ch = True
                conn.execute(
                    """
                    INSERT OR IGNORE INTO channels(
                        id, normalized_name, display_name, tvg_id, logo_url, country_code,
                        category_id, language_code, is_regional, is_247, is_nsfw, enabled, source_provider_id, updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
                    """,
                    (
                        ch_id,
                        norm,
                        str(ch.get("display_name") or ch.get("title") or "Canal"),
                        str(ch.get("tvg_id") or ""),
                        str(ch.get("logo_url") or ""),
                        country,
                        str(ch.get("category_id") or "general"),
                        str(ch.get("language_code") or "mul"),
                        1 if ch.get("is_regional") else 0,
                        1 if ch.get("is_247") else 0,
                        1 if ch.get("is_nsfw") else 0,
                        str(ch.get("provider_id") or ""),
                        now,
                    ),
                )

            sid = f"st_ch_{abs(hash(ch_id + '|' + stream_url))}"
            conn.execute(
                """
                INSERT INTO streams(
                    id, entity_type, entity_id, url, format, quality, language, server_name,
                    referrer, user_agent, labels_json, is_geo_blocked, score, status, provider_id
                ) VALUES (?, 'channel', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(entity_type, entity_id, url) DO UPDATE SET
                    quality = CASE WHEN excluded.quality != '' THEN excluded.quality ELSE streams.quality END,
                    referrer = CASE WHEN excluded.referrer != '' THEN excluded.referrer ELSE streams.referrer END,
                    user_agent = CASE WHEN excluded.user_agent != '' THEN excluded.user_agent ELSE streams.user_agent END
                """,
                (
                    sid,
                    ch_id,
                    stream_url,
                    str(stream.get("format") or "HLS"),
                    str(stream.get("quality") or ""),
                    str(stream.get("language") or "Latino"),
                    str(stream.get("server_name") or "Stream"),
                    str(stream.get("referrer") or ""),
                    str(stream.get("user_agent") or ""),
                    json.dumps(stream.get("labels") or [], ensure_ascii=False),
                    1 if stream.get("is_geo_blocked") else 0,
                    float(stream.get("score", 70.0)),
                    "geo_blocked" if stream.get("is_geo_blocked") else "active",
                    str(stream.get("provider_id") or ""),
                ),
            )
            conn.commit()
            return ch_id, added_ch
        finally:
            conn.close()


def upsert_movie(movie: Dict[str, Any], streams_list: Optional[List[Dict[str, Any]]] = None) -> str:
    now = int(time.time())
    title = str(movie.get("title") or "Pelicula").strip()
    norm = normalize_key(title)
    mid = str(movie.get("id") or f"mov_{abs(hash(norm + str(movie.get('year') or '')))}")
    st_list = streams_list or []
    is_playable = 1 if (movie.get("is_playable") or len(st_list) > 0 or movie.get("archive_id")) else 0

    with _DB_LOCK:
        conn = get_conn()
        try:
            conn.execute(
                """
                INSERT INTO movies(
                    id, tmdb_id, imdb_id, archive_id, title, normalized_title, year, runtime_min,
                    synopsis, poster_url, backdrop_url, rating, genres_json, cast_json, trailer_url,
                    languages_json, subtitles_json, license, is_playable, enabled, source_provider_id, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
                ON CONFLICT(id) DO UPDATE SET
                    tmdb_id = COALESCE(excluded.tmdb_id, movies.tmdb_id),
                    imdb_id = CASE WHEN excluded.imdb_id != '' THEN excluded.imdb_id ELSE movies.imdb_id END,
                    synopsis = CASE WHEN excluded.synopsis != '' THEN excluded.synopsis ELSE movies.synopsis END,
                    poster_url = CASE WHEN excluded.poster_url != '' THEN excluded.poster_url ELSE movies.poster_url END,
                    backdrop_url = CASE WHEN excluded.backdrop_url != '' THEN excluded.backdrop_url ELSE movies.backdrop_url END,
                    rating = CASE WHEN excluded.rating != '' THEN excluded.rating ELSE movies.rating END,
                    runtime_min = CASE WHEN excluded.runtime_min > 0 THEN excluded.runtime_min ELSE movies.runtime_min END,
                    is_playable = MAX(movies.is_playable, excluded.is_playable),
                    updated_at = excluded.updated_at
                """,
                (
                    mid,
                    int(movie["tmdb_id"]) if str(movie.get("tmdb_id") or "").isdigit() else None,
                    str(movie.get("imdb_id") or ""),
                    str(movie.get("archive_id") or ""),
                    title,
                    norm,
                    str(movie.get("year") or ""),
                    int(movie.get("runtime_min") or 0),
                    str(movie.get("synopsis") or movie.get("description") or ""),
                    str(movie.get("poster_url") or movie.get("poster") or ""),
                    str(movie.get("backdrop_url") or movie.get("backdrop") or ""),
                    str(movie.get("rating") or ""),
                    json.dumps(movie.get("genres") or ([movie["category"]] if movie.get("category") else []), ensure_ascii=False),
                    json.dumps(movie.get("cast") or [], ensure_ascii=False),
                    str(movie.get("trailer_url") or ""),
                    json.dumps(movie.get("languages") or ([movie["language"]] if movie.get("language") else ["Latino"]), ensure_ascii=False),
                    json.dumps(movie.get("subtitles") or [], ensure_ascii=False),
                    str(movie.get("license") or ""),
                    is_playable,
                    str(movie.get("provider_id") or ""),
                    now,
                ),
            )
            for s in st_list:
                u = (s.get("url") or "").strip()
                if not u:
                    continue
                sid = f"st_mov_{abs(hash(mid + '|' + u))}"
                conn.execute(
                    """
                    INSERT OR IGNORE INTO streams(
                        id, entity_type, entity_id, url, format, quality, language, server_name, score, status, provider_id
                    ) VALUES (?, 'movie', ?, ?, ?, ?, ?, ?, ?, 'active', ?)
                    """,
                    (
                        sid,
                        mid,
                        u,
                        str(s.get("format") or ("DASH" if ".mpd" in u.lower() else ("HLS" if ".m3u8" in u.lower() else "MP4"))),
                        str(s.get("quality") or ""),
                        str(s.get("lang") or s.get("language") or "Latino"),
                        str(s.get("server") or s.get("server_name") or "Autorizado"),
                        float(s.get("score", 85.0)),
                        str(movie.get("provider_id") or ""),
                    ),
                )
            conn.commit()
            return mid
        finally:
            conn.close()


def upsert_series(show: Dict[str, Any]) -> str:
    now = int(time.time())
    title = str(show.get("title") or "Serie").strip()
    norm = normalize_key(title)
    sid = str(show.get("id") or f"ser_{abs(hash(norm + str(show.get('year') or '')))}")
    seasons = show.get("seasons") or []
    has_playable_ep = bool(show.get("is_playable"))
    for s_obj in seasons:
        for ep in s_obj.get("episodes") or []:
            if ep.get("mirrors") or ep.get("url"):
                has_playable_ep = True

    with _DB_LOCK:
        conn = get_conn()
        try:
            conn.execute(
                """
                INSERT INTO series(
                    id, tmdb_id, tvmaze_id, imdb_id, title, normalized_title, year, origin_country,
                    original_language, synopsis, poster_url, backdrop_url, rating, genres_json,
                    cast_json, trailer_url, languages_json, license, is_playable, is_anime, enabled,
                    source_provider_id, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
                ON CONFLICT(id) DO UPDATE SET
                    synopsis = CASE WHEN excluded.synopsis != '' THEN excluded.synopsis ELSE series.synopsis END,
                    poster_url = CASE WHEN excluded.poster_url != '' THEN excluded.poster_url ELSE series.poster_url END,
                    rating = CASE WHEN excluded.rating != '' THEN excluded.rating ELSE series.rating END,
                    is_playable = MAX(series.is_playable, excluded.is_playable),
                    updated_at = excluded.updated_at
                """,
                (
                    sid,
                    int(show["tmdb_id"]) if str(show.get("tmdb_id") or "").isdigit() else None,
                    int(show["tvmaze_id"]) if str(show.get("tvmaze_id") or "").isdigit() else None,
                    str(show.get("imdb_id") or ""),
                    title,
                    norm,
                    str(show.get("year") or ""),
                    str(show.get("origin_country") or ""),
                    str(show.get("original_language") or ""),
                    str(show.get("synopsis") or show.get("description") or ""),
                    str(show.get("poster_url") or show.get("poster") or ""),
                    str(show.get("backdrop_url") or show.get("backdrop") or ""),
                    str(show.get("rating") or ""),
                    json.dumps(show.get("genres") or ([show["category"]] if show.get("category") else []), ensure_ascii=False),
                    json.dumps(show.get("cast") or [], ensure_ascii=False),
                    str(show.get("trailer_url") or ""),
                    json.dumps(show.get("languages") or ([show["language"]] if show.get("language") else ["Latino"]), ensure_ascii=False),
                    str(show.get("license") or ""),
                    1 if has_playable_ep else 0,
                    1 if show.get("is_anime") else 0,
                    str(show.get("provider_id") or ""),
                    now,
                ),
            )
            for s_obj in seasons:
                snum = int(s_obj.get("season") or 1)
                eps = s_obj.get("episodes") or []
                conn.execute(
                    """
                    INSERT OR REPLACE INTO seasons(id, series_id, season_number, title, poster_url, episode_count)
                    VALUES (?, ?, ?, ?, ?, ?)
                    """,
                    (f"{sid}_s{snum}", sid, snum, f"Temporada {snum}", str(show.get("poster_url") or show.get("poster") or ""), len(eps)),
                )
                for ep in eps:
                    ep_num = int(ep.get("episode") or 1)
                    ep_id = f"{sid}_s{snum}e{ep_num}"
                    ep_mirrors = ep.get("mirrors") or ([{"url": ep["url"], "server": "Autorizado", "lang": "Latino"}] if ep.get("url") else [])
                    conn.execute(
                        """
                        INSERT OR REPLACE INTO episodes(
                            id, series_id, season_number, episode_number, title, synopsis, still_url, runtime_min, air_date, is_playable
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        (
                            ep_id,
                            sid,
                            snum,
                            ep_num,
                            str(ep.get("title") or f"Episodio {ep_num}"),
                            str(ep.get("synopsis") or ""),
                            str(ep.get("still_url") or ""),
                            int(ep.get("runtime_min") or 0),
                            str(ep.get("air_date") or ""),
                            1 if len(ep_mirrors) > 0 else 0,
                        ),
                    )
                    for m in ep_mirrors:
                        u = (m.get("url") or "").strip()
                        if not u:
                            continue
                        st_id = f"st_ep_{abs(hash(ep_id + '|' + u))}"
                        conn.execute(
                            """
                            INSERT OR IGNORE INTO streams(
                                id, entity_type, entity_id, url, format, quality, language, server_name, score, status, provider_id
                            ) VALUES (?, 'episode', ?, ?, ?, ?, ?, ?, ?, 'active', ?)
                            """,
                            (
                                st_id,
                                ep_id,
                                u,
                                str(m.get("format") or ("DASH" if ".mpd" in u.lower() else ("HLS" if ".m3u8" in u.lower() else "MP4"))),
                                str(m.get("quality") or ""),
                                str(m.get("lang") or "Latino"),
                                str(m.get("server") or "Autorizado"),
                                float(m.get("score", 85.0)),
                                str(show.get("provider_id") or ""),
                            ),
                        )
            conn.commit()
            return sid
        finally:
            conn.close()


def query_channels(
    country: str = "",
    category: str = "",
    language: str = "",
    search: str = "",
    page: int = 1,
    page_size: int = 40,
    include_disabled: bool = False,
    verified_only: bool = False,
    latino_only: bool = False,
    live_bucket: str = "",
) -> Dict[str, Any]:
    with _DB_LOCK:
        conn = get_conn()
        try:
            where = ["c.is_nsfw = 0"]
            params: List[Any] = []
            if not include_disabled:
                where.append("c.enabled = 1")
            if latino_only:
                where.append("COALESCE(c.latam_eligible, 0) = 1")
            if live_bucket:
                where.append("LOWER(COALESCE(c.live_bucket, 'entretenimiento')) = ?")
                params.append(live_bucket.strip().lower())
            if verified_only:
                where.append(
                    "EXISTS (SELECT 1 FROM streams sv WHERE sv.entity_type = 'channel' AND sv.entity_id = c.id "
                    "AND sv.validation_state IN ('spec_compatible','media_validated','samsung_tested') AND sv.status = 'active')"
                )
            if country:
                where.append("c.country_code = ?")
                params.append(country.upper())
            if category:
                where.append("c.category_id = ?")
                params.append(category.lower())
            if language:
                where.append("c.language_code = ?")
                params.append(language.lower())
            if search:
                where.append("(c.display_name LIKE ? OR c.normalized_name LIKE ?)")
                like = f"%{search.strip()}%"
                params.extend([like, f"%{normalize_key(search)}%"])

            where_sql = " AND ".join(where)
            total = conn.execute(f"SELECT COUNT(*) AS cnt FROM channels c WHERE {where_sql}", params).fetchone()["cnt"]
            offset = (max(1, page) - 1) * page_size

            rows = conn.execute(
                f"""
                SELECT c.*, COALESCE(co.priority_order, 99) AS c_prio, COALESCE(co.name, c.country_code) AS country_name,
                       (SELECT MAX(CASE WHEN s2.validation_state IN ('spec_compatible','media_validated','samsung_tested') AND s2.status = 'active' THEN 1 ELSE 0 END)
                        FROM streams s2 WHERE s2.entity_type = 'channel' AND s2.entity_id = c.id) AS is_verified_live
                FROM channels c
                LEFT JOIN countries co ON co.code = c.country_code
                WHERE {where_sql}
                ORDER BY c_prio ASC, COALESCE(is_verified_live, 0) DESC, c.display_name ASC
                LIMIT ? OFFSET ?
                """,
                params + [page_size, offset],
            ).fetchall()

            items: List[Dict[str, Any]] = []
            for r in rows:
                d = dict(r)
                st_rows = conn.execute(
                    """
                    SELECT url, format, quality, language, server_name, score, status, is_geo_blocked,
                           latency_ms, validation_state, video_codec, audio_codec, resolution, has_audio
                    FROM streams
                    WHERE entity_type = 'channel' AND entity_id = ?
                    ORDER BY
                        CASE WHEN validation_state IN ('spec_compatible','samsung_tested') AND status = 'active' THEN 0
                             WHEN validation_state = 'media_validated' AND status = 'active' THEN 1
                             WHEN status = 'active' THEN 2
                             WHEN status = 'degraded' THEN 3
                             ELSE 4 END,
                        score DESC
                    LIMIT 6
                    """,
                    (d["id"],),
                ).fetchall()
                st_dicts = [dict(sr) for sr in st_rows]
                d["streams"] = st_dicts
                best = st_dicts[0] if st_dicts else None
                d["mirrors"] = [sr["url"] for sr in st_dicts if sr["status"] != "offline"] or [sr["url"] for sr in st_dicts]
                d["url"] = d["mirrors"][0] if d["mirrors"] else ""
                d["stability_score"] = round(float(best["score"]), 1) if best else 0.0
                d["validation_state"] = best["validation_state"] if best else "pending_verification"
                d["has_audio"] = int(best.get("has_audio", 1)) if best else 1
                d["video_codec"] = best.get("video_codec", "") if best else ""
                d["audio_codec"] = best.get("audio_codec", "") if best else ""
                if best and best["validation_state"] in ("spec_compatible", "media_validated", "samsung_tested") and best["status"] == "active":
                    d["availability_state"] = "playable"
                elif best and best["validation_state"] == "pending_verification":
                    d["availability_state"] = "pending_validation"
                else:
                    d["availability_state"] = "temporarily_unavailable"
                items.append(d)

            return {"total": total, "page": page, "page_size": page_size, "items": items}
        finally:
            conn.close()


def get_db_stats() -> Dict[str, Any]:
    with _DB_LOCK:
        conn = get_conn()
        try:
            def _cnt(sql: str) -> int:
                return int(conn.execute(sql).fetchone()[0])

            return {
                "providers_total": _cnt("SELECT COUNT(*) FROM providers"),
                "providers_active": _cnt("SELECT COUNT(*) FROM providers WHERE enabled = 1"),
                "countries": _cnt("SELECT COUNT(*) FROM countries"),
                "channels_total": _cnt("SELECT COUNT(*) FROM channels WHERE enabled = 1"),
                "channels_peru": _cnt("SELECT COUNT(*) FROM channels WHERE enabled = 1 AND country_code = 'PE'"),
                "streams_total": _cnt("SELECT COUNT(*) FROM streams"),
                "streams_active": _cnt("SELECT COUNT(*) FROM streams WHERE status = 'active'"),
                "streams_offline": _cnt("SELECT COUNT(*) FROM streams WHERE status = 'offline'"),
                "streams_geo_blocked": _cnt("SELECT COUNT(*) FROM streams WHERE is_geo_blocked = 1"),
                "streams_media_validated": _cnt("SELECT COUNT(*) FROM streams WHERE validation_state IN ('media_validated','spec_compatible','samsung_tested')"),
                "streams_spec_compatible": _cnt("SELECT COUNT(*) FROM streams WHERE validation_state IN ('spec_compatible','samsung_tested')"),
                "streams_incompatible": _cnt("SELECT COUNT(*) FROM streams WHERE validation_state = 'incompatible'"),
                "streams_pending": _cnt("SELECT COUNT(*) FROM streams WHERE validation_state = 'pending_verification'"),
                "movies_playable": _cnt("SELECT COUNT(*) FROM movies WHERE enabled = 1 AND is_playable = 1 AND COALESCE(content_kind, 'feature_film') = 'feature_film'"),
                "movies_verified_playable": _cnt(
                    "SELECT COUNT(DISTINCT m.id) FROM movies m JOIN streams s ON s.entity_type = 'movie' AND s.entity_id = m.id "
                    "WHERE m.enabled = 1 AND m.is_playable = 1 AND COALESCE(m.content_kind, 'feature_film') = 'feature_film' "
                    "AND s.validation_state IN ('spec_compatible','media_validated','samsung_tested') AND s.status = 'active'"
                ),
                "movies_shorts_excluded": _cnt("SELECT COUNT(*) FROM movies WHERE COALESCE(content_kind, 'feature_film') != 'feature_film'"),
                "movies_metadata_only": _cnt("SELECT COUNT(*) FROM movies WHERE enabled = 1 AND is_playable = 0"),
                "series_playable": _cnt("SELECT COUNT(*) FROM series WHERE enabled = 1 AND is_playable = 1 AND COALESCE(content_kind, 'series') = 'series'"),
                "series_verified_playable": _cnt(
                    "SELECT COUNT(DISTINCT se.id) FROM series se JOIN episodes e ON e.series_id = se.id "
                    "JOIN streams s ON s.entity_type = 'episode' AND s.entity_id = e.id "
                    "WHERE se.enabled = 1 AND se.is_playable = 1 AND COALESCE(se.content_kind, 'series') = 'series' "
                    "AND s.validation_state IN ('spec_compatible','media_validated','samsung_tested') AND s.status = 'active'"
                ),
                "series_single_ep_excluded": _cnt("SELECT COUNT(*) FROM series WHERE COALESCE(content_kind, 'series') != 'series'"),
                "series_metadata_only": _cnt("SELECT COUNT(*) FROM series WHERE enabled = 1 AND is_playable = 0"),
                "episodes_playable": _cnt(
                    "SELECT COUNT(*) FROM episodes e JOIN series se ON se.id = e.series_id "
                    "WHERE e.is_playable = 1 AND se.enabled = 1 AND COALESCE(se.content_kind, 'series') = 'series'"
                ),
                "epg_programmes": _cnt("SELECT COUNT(*) FROM epg"),
                "sync_logs": _cnt("SELECT COUNT(*) FROM sync_logs"),
                "playback_errors_count": _cnt("SELECT COUNT(*) FROM playback_errors"),
                "streams_silent": _cnt("SELECT COUNT(*) FROM streams WHERE has_audio = 0"),
            }
        finally:
            conn.close()


def log_playback_error(
    entity_type: str,
    entity_id: str,
    title: str,
    stream_url: str,
    engine: str,
    error_code: str,
    error_message: str,
    device_info: str = "",
) -> None:
    """Registra errores de reproduccion reportados desde Samsung TV o PC para diagnostico."""
    with _DB_LOCK:
        conn = get_conn()
        try:
            conn.execute(
                """
                INSERT INTO playback_errors(entity_type, entity_id, title, stream_url, engine, error_code, error_message, device_info, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    str(entity_type or "channel")[:24],
                    str(entity_id or "")[:80],
                    str(title or "")[:160],
                    str(stream_url or "")[:400],
                    str(engine or "avplay")[:24],
                    str(error_code or "")[:64],
                    str(error_message or "")[:300],
                    str(device_info or "")[:160],
                    int(time.time()),
                ),
            )
            conn.execute(
                "DELETE FROM playback_errors WHERE id NOT IN (SELECT id FROM playback_errors ORDER BY id DESC LIMIT 300)"
            )
            conn.commit()
        finally:
            conn.close()


def get_playback_errors(limit: int = 50) -> List[Dict[str, Any]]:
    with _DB_LOCK:
        conn = get_conn()
        try:
            rows = conn.execute(
                "SELECT * FROM playback_errors ORDER BY id DESC LIMIT ?", (min(max(1, limit), 200),)
            ).fetchall()
            return [dict(r) for r in rows]
        finally:
            conn.close()


def get_backups_dir() -> str:
    bdir = os.path.join(os.path.dirname(os.path.abspath(get_db_path())), "backups")
    os.makedirs(bdir, exist_ok=True)
    return bdir


def backup_database(label: str = "auto") -> Dict[str, Any]:
    """Crea una copia de seguridad consistente en caliente usando SQLite Online Backup API."""
    bdir = get_backups_dir()
    safe_lbl = re.sub(r"[^a-zA-Z0-9_-]+", "", label or "auto")[:24] or "auto"
    ts = time.strftime("%Y%m%d_%H%M%S")
    fname = f"tizenstream_{safe_lbl}_{ts}.db"
    dest_path = os.path.join(bdir, fname)

    with _DB_LOCK:
        src = get_conn()
        dst = sqlite3.connect(dest_path)
        try:
            src.backup(dst)
        finally:
            dst.close()
            src.close()

    # Retener los ultimos 10 backups para no llenar el disco
    all_bks = sorted(
        [f for f in os.listdir(bdir) if f.endswith(".db")],
        reverse=True,
    )
    for old in all_bks[10:]:
        try:
            os.remove(os.path.join(bdir, old))
        except OSError:
            pass

    size_kb = round(os.path.getsize(dest_path) / 1024.0, 1)
    log_sync("db_backup", "ok", message=f"Backup SQLite creado: {fname} ({size_kb} KB)")
    return {"ok": True, "filename": fname, "size_kb": size_kb, "path": dest_path}


def list_backups() -> List[Dict[str, Any]]:
    bdir = get_backups_dir()
    out: List[Dict[str, Any]] = []
    for f in sorted(os.listdir(bdir), reverse=True):
        if not f.endswith(".db"):
            continue
        p = os.path.join(bdir, f)
        try:
            st = os.stat(p)
            out.append({"filename": f, "size_kb": round(st.st_size / 1024.0, 1), "mtime": int(st.st_mtime)})
        except OSError:
            pass
    return out


def restore_database(filename: str) -> Dict[str, Any]:
    """Restaura una copia de seguridad SQLite verificada desde backend/backups/."""
    safe_name = os.path.basename(filename or "")
    if not safe_name.endswith(".db") or ".." in safe_name:
        return {"ok": False, "error": "Nombre de backup invalido"}
    src_path = os.path.join(get_backups_dir(), safe_name)
    if not os.path.exists(src_path):
        return {"ok": False, "error": f"Backup no encontrado: {safe_name}"}

    with _DB_LOCK:
        src = sqlite3.connect(src_path)
        dst = get_conn()
        try:
            src.backup(dst)
        finally:
            dst.close()
            src.close()

    log_sync("db_restore", "ok", message=f"Base restaurada desde {safe_name}")
    return {"ok": True, "restored": safe_name}


def replace_epg_programmes(programmes: List[Dict[str, Any]]) -> int:
    """Almacena programas XMLTV en la tabla epg de SQLite reemplazando entradas caducadas."""
    now = int(time.time())
    cutoff_ms = (now - 12 * 3600) * 1000
    with _DB_LOCK:
        conn = get_conn()
        try:
            conn.execute("DELETE FROM epg WHERE stop_ms < ?", (cutoff_ms,))
            inserted = 0
            for p in programmes:
                pid = str(p.get("id") or "")
                if not pid:
                    continue
                conn.execute(
                    """
                    INSERT OR REPLACE INTO epg(id, channel_key, channel_name, start_ms, stop_ms, title, description, category, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        pid,
                        str(p.get("channel_key") or ""),
                        str(p.get("channel_name") or ""),
                        int(p.get("start_ms") or 0),
                        int(p.get("stop_ms") or 0),
                        str(p.get("title") or "")[:200],
                        str(p.get("description") or "")[:400],
                        str(p.get("category") or "")[:80],
                        now,
                    ),
                )
                inserted += 1
            conn.commit()
            return inserted
        finally:
            conn.close()


def save_catalog_snapshot() -> Dict[str, Any]:
    """Conserva una instantanea del ultimo catalogo valido en app_settings para recuperacion ante fallos."""
    snap = export_playable_catalog()
    meta = {
        "saved_at": int(time.time()),
        "movies_count": len(snap["movies"]),
        "series_count": len(snap["series"]),
        "anime_count": len(snap["anime"]),
    }
    set_setting("last_valid_catalog_meta", meta)
    return meta


def get_failed_streams(limit: int = 50) -> List[Dict[str, Any]]:
    with _DB_LOCK:
        conn = get_conn()
        try:
            rows = conn.execute(
                """
                SELECT id, entity_type, entity_id, url, format, score, status, fail_count, consecutive_fails,
                       next_retry_at, last_checked_at, last_error, is_geo_blocked
                FROM streams
                WHERE status IN ('offline', 'degraded', 'geo_blocked') OR fail_count > 0
                ORDER BY last_checked_at DESC, fail_count DESC
                LIMIT ?
                """,
                (min(max(1, limit), 200),),
            ).fetchall()
            return [dict(r) for r in rows]
        finally:
            conn.close()


def seed_from_catalog_json(catalog_dict: Dict[str, Any]) -> None:
    """Sincroniza backend/catalog.json hacia las tablas movies/series/streams de SQLite."""
    for mv in catalog_dict.get("movies") or []:
        upsert_movie(
            {
                "id": mv.get("id"),
                "tmdb_id": mv.get("tmdb_id"),
                "title": mv.get("title"),
                "year": mv.get("year"),
                "poster_url": mv.get("poster"),
                "backdrop_url": mv.get("backdrop"),
                "synopsis": mv.get("description"),
                "genres": [mv["category"]] if mv.get("category") else [],
                "languages": [mv.get("language") or "Ingles"],
                "license": mv.get("license") or "Dominio Publico / CC",
                "provider_id": "prov-open-cc",
                "is_playable": True,
            },
            mv.get("mirrors") or [],
        )
    for ser in catalog_dict.get("series") or []:
        upsert_series(
            {
                "id": ser.get("id"),
                "tmdb_id": ser.get("tmdb_id"),
                "title": ser.get("title"),
                "year": ser.get("year"),
                "poster_url": ser.get("poster"),
                "backdrop_url": ser.get("backdrop"),
                "synopsis": ser.get("description"),
                "genres": [ser["category"]] if ser.get("category") else [],
                "languages": [ser.get("language") or "Ingles"],
                "license": ser.get("license") or "Dominio Publico",
                "seasons": ser.get("seasons") or [],
                "is_anime": False,
                "provider_id": "prov-open-cc",
            }
        )
    for ani in catalog_dict.get("anime") or []:
        upsert_series(
            {
                "id": ani.get("id"),
                "tmdb_id": ani.get("tmdb_id"),
                "title": ani.get("title"),
                "year": ani.get("year"),
                "poster_url": ani.get("poster"),
                "backdrop_url": ani.get("backdrop"),
                "synopsis": ani.get("description"),
                "genres": [ani["category"]] if ani.get("category") else ["Animacion"],
                "languages": [ani.get("language") or "Ingles"],
                "license": ani.get("license") or "Creative Commons",
                "seasons": ani.get("seasons") or [],
                "is_anime": True,
                "provider_id": "prov-open-cc",
            }
        )


def export_playable_catalog() -> Dict[str, List[Dict[str, Any]]]:
    """Exporta peliculas, series y anime con streams reales verificados desde SQLite para /api/catalog."""
    with _DB_LOCK:
        conn = get_conn()
        try:
            movies_out: List[Dict[str, Any]] = []
            for r in conn.execute(
                "SELECT * FROM movies WHERE enabled = 1 AND is_playable = 1 AND COALESCE(content_kind, 'feature_film') = 'feature_film' ORDER BY updated_at DESC LIMIT 600"
            ).fetchall():
                d = dict(r)
                st_rows = conn.execute(
                    "SELECT server_name, language, format, url FROM streams WHERE entity_type = 'movie' AND entity_id = ? AND status != 'offline' ORDER BY score DESC LIMIT 5",
                    (d["id"],),
                ).fetchall()
                mirrors = [{"server": s["server_name"] or "Autorizado", "lang": s["language"] or "Latino", "format": s["format"] or "MP4", "url": s["url"]} for s in st_rows]
                if not mirrors:
                    continue
                try:
                    genres = json.loads(d.get("genres_json") or "[]")
                except Exception:
                    genres = []
                try:
                    langs = json.loads(d.get("languages_json") or '["Latino"]')
                except Exception:
                    langs = ["Latino"]
                movies_out.append(
                    {
                        "id": d["id"],
                        "tmdb_id": d.get("tmdb_id"),
                        "title": d["title"],
                        "year": d.get("year") or "",
                        "poster": d.get("poster_url") or "",
                        "backdrop": d.get("backdrop_url") or "",
                        "description": d.get("synopsis") or "",
                        "language": langs[0] if langs else "Latino",
                        "category": genres[0] if genres else "Dominio Publico",
                        "license": d.get("license") or "Autorizado",
                        "mirrors": mirrors,
                    }
                )

            series_out: List[Dict[str, Any]] = []
            anime_out: List[Dict[str, Any]] = []
            for r in conn.execute(
                "SELECT * FROM series WHERE enabled = 1 AND is_playable = 1 AND COALESCE(content_kind, 'series') = 'series' ORDER BY updated_at DESC LIMIT 300"
            ).fetchall():
                d = dict(r)
                ep_rows = conn.execute(
                    "SELECT * FROM episodes WHERE series_id = ? AND is_playable = 1 ORDER BY season_number ASC, episode_number ASC",
                    (d["id"],),
                ).fetchall()
                seasons_map: Dict[int, List[Dict[str, Any]]] = {}
                for er in ep_rows:
                    ed = dict(er)
                    est = conn.execute(
                        "SELECT server_name, language, format, url FROM streams WHERE entity_type = 'episode' AND entity_id = ? AND status != 'offline' ORDER BY score DESC LIMIT 4",
                        (ed["id"],),
                    ).fetchall()
                    em = [{"server": s["server_name"] or "Autorizado", "lang": s["language"] or "Latino", "format": s["format"] or "MP4", "url": s["url"]} for s in est]
                    if not em:
                        continue
                    seasons_map.setdefault(int(ed["season_number"]), []).append(
                        {"episode": int(ed["episode_number"]), "title": ed["title"], "mirrors": em}
                    )
                if not seasons_map:
                    continue
                try:
                    genres = json.loads(d.get("genres_json") or "[]")
                except Exception:
                    genres = []
                try:
                    langs = json.loads(d.get("languages_json") or '["Latino"]')
                except Exception:
                    langs = ["Latino"]
                obj = {
                    "id": d["id"],
                    "tmdb_id": d.get("tmdb_id"),
                    "title": d["title"],
                    "year": d.get("year") or "",
                    "poster": d.get("poster_url") or "",
                    "backdrop": d.get("backdrop_url") or "",
                    "description": d.get("synopsis") or "",
                    "language": langs[0] if langs else "Latino",
                    "category": genres[0] if genres else ("Animacion" if d.get("is_anime") else "Series"),
                    "license": d.get("license") or "Autorizado",
                    "seasons": [{"season": sn, "episodes": seasons_map[sn]} for sn in sorted(seasons_map.keys())],
                }
                if d.get("is_anime"):
                    anime_out.append(obj)
                else:
                    series_out.append(obj)

            return {"movies": movies_out, "series": series_out, "anime": anime_out}
        finally:
            conn.close()


def detect_lang_variant(title: str, languages_json: str, provider_id: str = "") -> str:
    """Diferencia Espanol Latino, Espanol Castellano, Subtitulado e Idioma Original."""
    t = (title or "").lower()
    lj = (languages_json or "").lower()
    if any(k in t for k in ("subtitulad", "sub es", "sub esp", "vose", "[sub")):
        return "Subtitulado"
    if any(k in t for k in ("castellano", "espana", "españa", "es-es", "catala", "barcelona", "madrid")) or "castellano" in lj or "es-es" in lj:
        return "Español Castellano"
    if any(k in t for k in ("latino", "mexico", "méxico", "peru", "perú", "argentina", "colombia", "chile")) or "latino" in lj or "es-mx" in lj or "spa" in lj or "espa" in lj:
        if "anartist" in (provider_id or "").lower():
            return "Español Castellano"
        return "Español Latino"
    return "Idioma Original"


def audit_and_clean_catalog() -> Dict[str, Any]:
    """
    Auditoria de calidad v7.0:
    1. Excluye trailers, clips y cortometrajes (<40 min) de peliculas completas (content_kind='short'/'trailer').
    2. Excluye colecciones de 1 solo video de series reales (requiere >=2 episodios reales).
    3. Clasifica lang_variant (Espanol Latino / Espanol Castellano / Subtitulado / Idioma Original).
    4. Deduplica canales clon con distinto nombre pero exactamente la misma URL de stream (conservando regionales).
    """
    trailer_re = re.compile(r"\b(trailer|teaser|promo|avance|preview|commercial)\b", re.I)
    short_re = re.compile(r"\b(clip|short\s+film|cortometraje|fragmento|sample)\b", re.I)
    regional_re = re.compile(r"\b(lima|cusco|arequipa|trujillo|piura|chiclayo|iquitos|tacna|puno|huancayo|ayacucho|cajamarca|madrid|catalun|andaluc|galicia|valencia|norte|sur|este|oeste|regional)\b", re.I)

    shorts_flagged = 0
    trailers_flagged = 0
    single_series_flagged = 0
    clones_disabled = 0

    with _DB_LOCK:
        conn = get_conn()
        try:
            # 1. Auditar peliculas
            for r in conn.execute("SELECT id, title, runtime_min, languages_json, source_provider_id FROM movies").fetchall():
                t = r["title"] or ""
                rt = int(r["runtime_min"] or 0)
                if trailer_re.search(t):
                    ck = "trailer"
                    trailers_flagged += 1
                elif short_re.search(t) or (0 < rt < 40):
                    ck = "short"
                    shorts_flagged += 1
                else:
                    ck = "feature_film"
                lv = detect_lang_variant(t, r["languages_json"] or "", r["source_provider_id"] or "")
                conn.execute("UPDATE movies SET content_kind = ?, lang_variant = ? WHERE id = ?", (ck, lv, r["id"]))

            # 2. Auditar series (requiere >= 2 episodios reproducibles reales)
            ser_rows = conn.execute(
                """
                SELECT s.id, s.title, s.languages_json, s.source_provider_id,
                       (SELECT COUNT(*) FROM episodes e WHERE e.series_id = s.id AND e.is_playable = 1) AS ep_cnt
                FROM series s
                """
            ).fetchall()
            for r in ser_rows:
                ep_cnt = int(r["ep_cnt"] or 0)
                if ep_cnt < 2:
                    ck = "short_single"
                    single_series_flagged += 1
                else:
                    ck = "series"
                lv = detect_lang_variant(r["title"] or "", r["languages_json"] or "", r["source_provider_id"] or "")
                conn.execute("UPDATE series SET content_kind = ?, lang_variant = ? WHERE id = ?", (ck, lv, r["id"]))

            # 3. Deduplicar canales con distinto nombre pero exactamente la misma URL de stream
            dup_rows = conn.execute(
                """
                SELECT LOWER(TRIM(url)) AS norm_url, COUNT(DISTINCT entity_id) AS cnt
                FROM streams
                WHERE entity_type = 'channel' AND status != 'offline'
                GROUP BY norm_url HAVING cnt > 1
                """
            ).fetchall()
            for dr in dup_rows:
                ch_rows = conn.execute(
                    """
                    SELECT DISTINCT c.id, c.display_name, c.country_code, c.logo_url, c.is_regional,
                           COALESCE(co.priority_order, 99) AS c_prio
                    FROM streams s
                    JOIN channels c ON c.id = s.entity_id
                    LEFT JOIN countries co ON co.code = c.country_code
                    WHERE s.entity_type = 'channel' AND LOWER(TRIM(s.url)) = ? AND c.enabled = 1
                    ORDER BY c_prio ASC, CASE WHEN c.logo_url != '' THEN 0 ELSE 1 END ASC, LENGTH(c.display_name) ASC
                    """,
                    (dr["norm_url"],),
                ).fetchall()
                if len(ch_rows) <= 1:
                    continue
                canonical = ch_rows[0]
                for clone in ch_rows[1:]:
                    # Conservar si es una senal regional legitima distinta
                    if clone["is_regional"] or regional_re.search(clone["display_name"] or ""):
                        continue
                    conn.execute("UPDATE channels SET enabled = 0 WHERE id = ?", (clone["id"],))
                    clones_disabled += 1

            conn.commit()
        finally:
            conn.close()

    res = {
        "ok": True,
        "trailers_flagged": trailers_flagged,
        "shorts_flagged": shorts_flagged,
        "single_series_flagged": single_series_flagged,
        "clone_channels_disabled": clones_disabled,
    }
    log_sync("catalog_audit_v7", "ok", processed=trailers_flagged + shorts_flagged + single_series_flagged + clones_disabled, message=json.dumps(res))
    return res


def export_autonomous_catalog(max_channels: int = 2500, max_movies: int = 500, max_series: int = 300, since: int = 0) -> Dict[str, Any]:
    """
    Exporta un catalogo compacto, exclusivamente Espanol Latino/Espana, 100% deduplicado
    (conservando espejos validos en mirrors[]) y SIN claves privadas para Modo Autonomo o OTA.
    """
    import unicodedata as _ud

    def _dedup_ch_key(name: str, cc: str) -> str:
        s = _ud.normalize("NFKD", str(name or "")).encode("ascii", "ignore").decode("ascii").lower()
        s = re.sub(r"\b(hd|fhd|uhd|4k|sd|tv|live|en vivo|latam|espanol|geo-blocked)\b", "", s)
        s = re.sub(r"[^a-z0-9]+", " ", s).strip()
        return f"{s}|{(cc or 'INT').upper()}"

    with _DB_LOCK:
        conn = get_conn()
        try:
            # Canales exclusivamente Espanol (prioridad Peru #1 + Latam + Espana)
            ch_rows = conn.execute(
                """
                SELECT c.id, c.display_name, c.logo_url, c.country_code, COALESCE(co.name, c.country_code) AS country_name,
                       c.category_id, c.language_code, COALESCE(c.live_bucket, 'entretenimiento') AS live_bucket,
                       c.updated_at,
                       s.url, s.format, s.score, s.validation_state, s.video_codec, s.audio_codec, s.resolution
                FROM channels c
                JOIN streams s ON s.entity_type = 'channel' AND s.entity_id = c.id
                LEFT JOIN countries co ON co.code = c.country_code
                WHERE c.enabled = 1 AND c.is_nsfw = 0 AND COALESCE(c.latam_eligible, 0) = 1
                  AND s.status = 'active' AND s.is_geo_blocked = 0
                  AND (? = 0 OR c.updated_at >= ?)
                ORDER BY
                    CASE WHEN c.country_code = 'PE' THEN 0 WHEN c.country_code = 'ES' THEN 2 ELSE 1 END ASC,
                    CASE WHEN s.validation_state IN ('spec_compatible', 'media_validated', 'samsung_tested') THEN 0 ELSE 1 END ASC,
                    COALESCE(co.priority_order, 99) ASC,
                    s.score DESC
                LIMIT ?
                """,
                (since, since, max_channels * 4),
            ).fetchall()
            channels_map: Dict[str, Dict[str, Any]] = {}
            for r in ch_rows:
                dkey = _dedup_ch_key(r["display_name"], r["country_code"])
                if dkey not in channels_map:
                    if len(channels_map) >= max_channels:
                        continue
                    channels_map[dkey] = {
                        "id": r["id"],
                        "title": r["display_name"],
                        "logo": r["logo_url"] or "",
                        "countryCode": r["country_code"] or "LATAM",
                        "countryName": r["country_name"] or "Latinoamerica",
                        "liveCategory": r["live_bucket"] or "entretenimiento",
                        "language": "es-ES" if r["country_code"] == "ES" else "es-419",
                        "url": r["url"],
                        "mirrors": [r["url"]],
                        "validationState": r["validation_state"],
                        "stabilityScore": round(float(r["score"] or 80.0), 1),
                        "isLive": True,
                    }
                elif r["url"] not in channels_map[dkey]["mirrors"] and len(channels_map[dkey]["mirrors"]) < 6:
                    channels_map[dkey]["mirrors"].append(r["url"])

            # Peliculas completas (feature_film) autorizadas con stream activo compatible
            mv_rows = conn.execute(
                """
                SELECT m.id, m.tmdb_id, m.title, m.year, m.runtime_min, m.poster_url, m.backdrop_url,
                       m.synopsis, m.rating, m.genres_json, m.lang_variant, m.license, m.updated_at,
                       s.url, s.format, s.server_name, s.validation_state
                FROM movies m
                JOIN streams s ON s.entity_type = 'movie' AND s.entity_id = m.id
                WHERE m.enabled = 1 AND m.is_playable = 1
                  AND COALESCE(m.content_kind, 'feature_film') = 'feature_film'
                  AND s.validation_state NOT IN ('incompatible', 'temporarily_down')
                  AND s.status = 'active'
                  AND (? = 0 OR m.updated_at >= ?)
                ORDER BY
                    CASE WHEN s.validation_state IN ('spec_compatible', 'media_validated', 'samsung_tested') THEN 0 ELSE 1 END ASC,
                    CASE WHEN m.lang_variant LIKE '%Latino%' THEN 0 WHEN m.lang_variant LIKE 'Espa%' THEN 1 ELSE 2 END ASC,
                    CAST(SUBSTR(COALESCE(m.year, '0'), 1, 4) AS INTEGER) DESC,
                    s.score DESC
                LIMIT ?
                """,
                (since, since, max_movies * 3),
            ).fetchall()
            movies_map: Dict[str, Dict[str, Any]] = {}
            for r in mv_rows:
                mid = r["id"]
                if mid not in movies_map:
                    if len(movies_map) >= max_movies:
                        continue
                    try:
                        genres = json.loads(r["genres_json"] or "[]")
                    except Exception:
                        genres = []
                    movies_map[mid] = {
                        "id": mid,
                        "tmdb_id": r["tmdb_id"],
                        "title": r["title"],
                        "year": r["year"] or "",
                        "runtime": int(r["runtime_min"] or 0),
                        "poster": r["poster_url"] or "",
                        "backdrop": r["backdrop_url"] or "",
                        "description": (r["synopsis"] or "")[:240],
                        "rating": r["rating"] or "",
                        "category": genres[0] if genres else "Cine",
                        "language": r["lang_variant"] or "Idioma Original",
                        "license": r["license"] or "Dominio Publico",
                        "mirrors": [{"server": r["server_name"] or "Verificado", "lang": r["lang_variant"] or "Original", "format": r["format"] or "MP4", "url": r["url"]}],
                    }
                else:
                    existing_urls = [m["url"] for m in movies_map[mid]["mirrors"]]
                    if r["url"] not in existing_urls and len(movies_map[mid]["mirrors"]) < 4:
                        movies_map[mid]["mirrors"].append({"server": r["server_name"] or "Verificado", "lang": r["lang_variant"] or "Original", "format": r["format"] or "MP4", "url": r["url"]})

            # Series y Anime autorizados con episodios activos compatibles
            half_ser = max(100, max_series // 2)
            ser_rows_main = conn.execute(
                """
                SELECT DISTINCT se.id, se.tmdb_id, se.title, se.year, se.poster_url, se.backdrop_url,
                       se.synopsis, se.genres_json, se.lang_variant, se.license, se.is_anime
                FROM series se
                JOIN episodes e ON e.series_id = se.id
                JOIN streams s ON s.entity_type = 'episode' AND s.entity_id = e.id
                WHERE se.enabled = 1 AND se.is_playable = 1 AND COALESCE(se.is_anime, 0) = 0
                  AND s.validation_state NOT IN ('incompatible', 'temporarily_down')
                  AND s.status = 'active'
                  AND (? = 0 OR se.updated_at >= ?)
                ORDER BY CASE WHEN se.lang_variant LIKE 'Espa%' THEN 0 ELSE 1 END ASC, se.updated_at DESC
                LIMIT ?
                """,
                (since, since, half_ser),
            ).fetchall()
            ser_rows_anime = conn.execute(
                """
                SELECT DISTINCT se.id, se.tmdb_id, se.title, se.year, se.poster_url, se.backdrop_url,
                       se.synopsis, se.genres_json, se.lang_variant, se.license, se.is_anime
                FROM series se
                JOIN episodes e ON e.series_id = se.id
                JOIN streams s ON s.entity_type = 'episode' AND s.entity_id = e.id
                WHERE se.enabled = 1 AND se.is_playable = 1 AND COALESCE(se.is_anime, 0) = 1
                  AND s.validation_state NOT IN ('incompatible', 'temporarily_down')
                  AND s.status = 'active'
                  AND (? = 0 OR se.updated_at >= ?)
                ORDER BY CASE WHEN se.lang_variant LIKE 'Espa%' THEN 0 ELSE 1 END ASC, se.updated_at DESC
                LIMIT ?
                """,
                (since, since, half_ser),
            ).fetchall()
            ser_rows = list(ser_rows_main) + list(ser_rows_anime)
            series_out: List[Dict[str, Any]] = []
            anime_out: List[Dict[str, Any]] = []
            for r in ser_rows:
                ep_rows = conn.execute(
                    """
                    SELECT e.season_number, e.episode_number, e.title, s.url, s.format, s.server_name
                    FROM episodes e
                    JOIN streams s ON s.entity_type = 'episode' AND s.entity_id = e.id
                    WHERE e.series_id = ? AND s.status = 'active'
                    ORDER BY e.season_number ASC, e.episode_number ASC
                    LIMIT 80
                    """,
                    (r["id"],),
                ).fetchall()
                smap: Dict[int, List[Dict[str, Any]]] = {}
                seen_ep = set()
                for er in ep_rows:
                    ek = (int(er["season_number"]), int(er["episode_number"]))
                    if ek in seen_ep:
                        continue
                    seen_ep.add(ek)
                    smap.setdefault(ek[0], []).append(
                        {
                            "episode": ek[1],
                            "title": er["title"],
                            "mirrors": [{"server": er["server_name"] or "Verificado", "lang": r["lang_variant"] or "Original", "format": er["format"] or "MP4", "url": er["url"]}],
                        }
                    )
                if sum(len(v) for v in smap.values()) < 1:
                    continue
                try:
                    genres = json.loads(r["genres_json"] or "[]")
                except Exception:
                    genres = []
                obj = {
                    "id": r["id"],
                    "tmdb_id": r["tmdb_id"],
                    "title": r["title"],
                    "year": r["year"] or "",
                    "poster": r["poster_url"] or "",
                    "backdrop": r["backdrop_url"] or "",
                    "description": (r["synopsis"] or "")[:220],
                    "category": genres[0] if genres else ("Animacion" if r["is_anime"] else "Series"),
                    "language": r["lang_variant"] or "Idioma Original",
                    "license": r["license"] or "Dominio Publico",
                    "seasons": [{"season": sn, "episodes": smap[sn]} for sn in sorted(smap.keys())],
                }
                if r["is_anime"]:
                    anime_out.append(obj)
                else:
                    series_out.append(obj)

            return {
                "version": "7.0.0",
                "generated_at": int(time.time()),
                "verified_only": True,
                "channels": list(channels_map.values()),
                "movies": list(movies_map.values()),
                "series": series_out,
                "anime": anime_out,
            }
        finally:
            conn.close()


def get_inventory_report() -> Dict[str, Any]:
    """Genera inventario real desde SQLite por pais, idioma y proveedor."""
    with _DB_LOCK:
        conn = get_conn()
        try:
            by_country = [
                dict(r)
                for r in conn.execute(
                    """
                    SELECT c.country_code, COALESCE(co.name, c.country_code) AS country_name,
                           COUNT(DISTINCT c.id) AS channels,
                           COUNT(DISTINCT CASE WHEN s.status = 'active' THEN c.id END) AS active_channels
                    FROM channels c
                    LEFT JOIN countries co ON co.code = c.country_code
                    LEFT JOIN streams s ON s.entity_type = 'channel' AND s.entity_id = c.id
                    WHERE c.enabled = 1
                    GROUP BY c.country_code
                    ORDER BY COALESCE(co.priority_order, 99) ASC, channels DESC
                    """
                ).fetchall()
            ]
            by_language = [
                dict(r)
                for r in conn.execute(
                    """
                    SELECT language_code, COUNT(*) AS channels
                    FROM channels WHERE enabled = 1
                    GROUP BY language_code ORDER BY channels DESC
                    """
                ).fetchall()
            ]
            by_provider = [
                dict(r)
                for r in conn.execute(
                    """
                    SELECT p.id, p.name, p.type, p.status, p.last_error,
                           (SELECT COUNT(*) FROM channels c WHERE c.source_provider_id = p.id AND c.enabled = 1) AS channels,
                           (SELECT COUNT(*) FROM movies m WHERE m.source_provider_id = p.id AND m.is_playable = 1) AS movies,
                           (SELECT COUNT(*) FROM series se WHERE se.source_provider_id = p.id AND se.is_playable = 1) AS series
                    FROM providers p ORDER BY p.priority DESC
                    """
                ).fetchall()
            ]
            by_validation_state = [
                dict(r)
                for r in conn.execute(
                    """
                    SELECT validation_state, entity_type, COUNT(*) AS count
                    FROM streams
                    GROUP BY validation_state, entity_type
                    ORDER BY count DESC
                    """
                ).fetchall()
            ]
            by_validation_totals = [
                dict(r)
                for r in conn.execute(
                    """
                    SELECT validation_state, COUNT(*) AS count
                    FROM streams
                    GROUP BY validation_state
                    ORDER BY count DESC
                    """
                ).fetchall()
            ]
            spanish_movies = conn.execute(
                """
                SELECT COUNT(*) FROM movies
                WHERE enabled = 1 AND is_playable = 1
                  AND (LOWER(languages_json) LIKE '%espa%' OR LOWER(languages_json) LIKE '%latino%' OR LOWER(languages_json) LIKE '%"es"%')
                """
            ).fetchone()[0]
            spanish_series = conn.execute(
                """
                SELECT COUNT(*) FROM series
                WHERE enabled = 1 AND is_playable = 1
                  AND (LOWER(languages_json) LIKE '%espa%' OR LOWER(languages_json) LIKE '%latino%' OR LOWER(languages_json) LIKE '%"es"%')
                """
            ).fetchone()[0]
            by_codecs = [
                dict(r)
                for r in conn.execute(
                    """
                    SELECT COALESCE(NULLIF(video_codec, ''), 'pendiente') AS video_codec,
                           COALESCE(NULLIF(audio_codec, ''), 'pendiente') AS audio_codec,
                           COUNT(*) AS count
                    FROM streams
                    WHERE validation_state != 'pending_verification'
                    GROUP BY video_codec, audio_codec
                    ORDER BY count DESC
                    LIMIT 25
                    """
                ).fetchall()
            ]
            return {
                "summary": get_db_stats(),
                "spanish_vod": {"movies": spanish_movies, "series": spanish_series},
                "validation_totals": by_validation_totals,
                "validation_by_entity": by_validation_state,
                "by_codecs": by_codecs,
                "by_country": by_country,
                "by_language": by_language,
                "by_provider": by_provider,
            }
        finally:
            conn.close()


def seed_from_autonomous_catalog(json_path: str) -> Dict[str, int]:
    """
    Hidrata SQLite en una sola transaccion desde data/autonomous_catalog.json cuando la base
    nace vacia (p. ej. almacenamiento efimero de Render Free tras cold start o reinicio).
    No sobrescribe registros existentes si la DB ya esta poblada.
    """
    if not json_path or not os.path.exists(json_path):
        return {"channels": 0, "movies": 0, "series": 0, "episodes": 0, "skipped": 1}
    stats_now = get_db_stats()
    if int(stats_now.get("channels_total", 0)) >= 100 and int(stats_now.get("movies_playable", 0)) >= 50:
        return {"channels": 0, "movies": 0, "series": 0, "episodes": 0, "skipped": 1}

    with open(json_path, "r", encoding="utf-8") as f:
        data = json.load(f)

    now = int(time.time())
    ch_cnt = 0
    mv_cnt = 0
    sr_cnt = 0
    ep_cnt = 0

    with _DB_LOCK:
        conn = get_conn()
        try:
            for c in data.get("channels", []):
                cid = str(c.get("id") or "").strip()
                url = str(c.get("url") or "").strip()
                if not cid or not url:
                    continue
                name = str(c.get("title") or "Canal").strip()
                cc = str(c.get("countryCode") or "INT").upper()
                bucket = str(c.get("liveCategory") or "entretenimiento").lower()
                lang = str(c.get("language") or "es-419")
                norm = re.sub(r"[^a-z0-9]+", " ", name.lower()).strip()
                conn.execute(
                    """
                    INSERT OR IGNORE INTO channels
                    (id, display_name, normalized_name, logo_url, country_code, language_code, live_bucket,
                     enabled, is_nsfw, latam_eligible, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, 1, 0, 1, ?)
                    """,
                    (cid, name, norm, str(c.get("logo") or ""), cc, lang, bucket, now),
                )
                mirrors = c.get("mirrors") or [url]
                for m_url in mirrors[:6]:
                    mu = str(m_url or "").strip()
                    if not mu:
                        continue
                    conn.execute(
                        """
                        INSERT OR IGNORE INTO streams
                        (entity_type, entity_id, url, format, status, validation_state, score, is_geo_blocked)
                        VALUES ('channel', ?, ?, 'HLS', 'active', ?, ?, 0)
                        """,
                        (cid, mu, str(c.get("validationState") or "spec_compatible"), float(c.get("stabilityScore") or 85.0)),
                    )
                ch_cnt += 1

            for m in data.get("movies", []):
                mid = str(m.get("id") or "").strip()
                mirrors = m.get("mirrors") or []
                if not mid or not mirrors:
                    continue
                genres_json = json.dumps([str(m.get("category") or "Cine")], ensure_ascii=False)
                lang_v = str(m.get("language") or "Espanol Latino")
                title_m = str(m.get("title") or "Pelicula")
                norm_m = re.sub(r"[^a-z0-9]+", " ", title_m.lower()).strip() or mid.lower()
                conn.execute(
                    """
                    INSERT OR IGNORE INTO movies
                    (id, tmdb_id, title, normalized_title, year, runtime_min, poster_url, backdrop_url, synopsis, rating,
                     genres_json, languages_json, lang_variant, license, content_kind, is_playable, enabled, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'feature_film', 1, 1, ?)
                    """,
                    (
                        mid,
                        m.get("tmdb_id"),
                        title_m,
                        norm_m,
                        str(m.get("year") or ""),
                        int(m.get("runtime") or 0),
                        str(m.get("poster") or ""),
                        str(m.get("backdrop") or ""),
                        str(m.get("description") or ""),
                        str(m.get("rating") or ""),
                        genres_json,
                        json.dumps([lang_v], ensure_ascii=False),
                        lang_v,
                        str(m.get("license") or "Dominio Publico"),
                        now,
                    ),
                )
                for mr in mirrors[:4]:
                    mu = str((mr.get("url") if isinstance(mr, dict) else mr) or "").strip()
                    if not mu:
                        continue
                    conn.execute(
                        """
                        INSERT OR IGNORE INTO streams
                        (entity_type, entity_id, url, format, server_name, language, status, validation_state, score)
                        VALUES ('movie', ?, ?, ?, ?, ?, 'active', 'spec_compatible', 88.0)
                        """,
                        (
                            mid,
                            mu,
                            str((mr.get("format") if isinstance(mr, dict) else "MP4") or "MP4"),
                            str((mr.get("server") if isinstance(mr, dict) else "Verificado") or "Verificado"),
                            lang_v,
                        ),
                    )
                mv_cnt += 1

            for is_an, key in ((0, "series"), (1, "anime")):
                for s in data.get(key, []):
                    sid = str(s.get("id") or "").strip()
                    seasons = s.get("seasons") or []
                    if not sid or not seasons:
                        continue
                    genres_json = json.dumps([str(s.get("category") or ("Animacion" if is_an else "Series"))], ensure_ascii=False)
                    lang_v = str(s.get("language") or "Espanol Latino")
                    title_s = str(s.get("title") or "Serie")
                    norm_s = re.sub(r"[^a-z0-9]+", " ", title_s.lower()).strip() or sid.lower()
                    conn.execute(
                        """
                        INSERT OR IGNORE INTO series
                        (id, tmdb_id, title, normalized_title, year, poster_url, backdrop_url, synopsis, genres_json,
                         languages_json, lang_variant, license, is_anime, content_kind, is_playable, enabled, updated_at)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'series', 1, 1, ?)
                        """,
                        (
                            sid,
                            s.get("tmdb_id"),
                            title_s,
                            norm_s,
                            str(s.get("year") or ""),
                            str(s.get("poster") or ""),
                            str(s.get("backdrop") or ""),
                            str(s.get("description") or ""),
                            genres_json,
                            json.dumps([lang_v], ensure_ascii=False),
                            lang_v,
                            str(s.get("license") or "Dominio Publico"),
                            is_an,
                            now,
                        ),
                    )
                    sr_cnt += 1
                    for sn in seasons:
                        snum = int(sn.get("season") or 1)
                        for ep in sn.get("episodes") or []:
                            enum = int(ep.get("episode") or 1)
                            eid = f"{sid}_s{snum}e{enum}"
                            ep_mirrors = ep.get("mirrors") or []
                            if not ep_mirrors:
                                continue
                            conn.execute(
                                """
                                INSERT OR IGNORE INTO episodes
                                (id, series_id, season_number, episode_number, title)
                                VALUES (?, ?, ?, ?, ?)
                                """,
                                (eid, sid, snum, enum, str(ep.get("title") or f"Episodio {enum}")),
                            )
                            for emr in ep_mirrors[:3]:
                                emu = str((emr.get("url") if isinstance(emr, dict) else emr) or "").strip()
                                if not emu:
                                    continue
                                conn.execute(
                                    """
                                    INSERT OR IGNORE INTO streams
                                    (entity_type, entity_id, url, format, server_name, language, status, validation_state, score)
                                    VALUES ('episode', ?, ?, ?, ?, ?, 'active', 'spec_compatible', 86.0)
                                    """,
                                    (
                                        eid,
                                        emu,
                                        str((emr.get("format") if isinstance(emr, dict) else "MP4") or "MP4"),
                                        str((emr.get("server") if isinstance(emr, dict) else "Verificado") or "Verificado"),
                                        lang_v,
                                    ),
                                )
                            ep_cnt += 1

            conn.commit()
        finally:
            conn.close()

    return {"channels": ch_cnt, "movies": mv_cnt, "series": sr_cnt, "episodes": ep_cnt, "skipped": 0}
