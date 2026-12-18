"""
curated_series.py - Curador TMDB de Series Peruanas y Series Internacionales Prioritarias (V8.0)
- Consulta TMDB API v3 (es-MX) para obtener metadatos reales (temporadas, episodios, anos,
  caratulas HD, fondos, sinopsis en espanol latino).
- Detecta titulos equivalentes (ej. 'Mil oficios' y '1000 oficios') para evitar duplicados.
- Cruza cada serie contra las fuentes autorizadas reproducibles en SQLite (bibliotecas propias
  Jellyfin/Emby/Plex/Xtream/M3U o dominio publico).
- Mantiene estrictamente separados los titulos reproducibles de los titulos pendientes de fuente
  autorizada (NUNCA crea enlaces ficticios ni falsifica disponibilidad).
"""

import json
import os
import re
import time
from typing import Any, Dict, List, Optional

import httpx

try:
    from backend import database as db, tmdb_matcher
except ImportError:
    import database as db  # type: ignore
    import tmdb_matcher  # type: ignore

TMDB_API = "https://api.themoviedb.org/3"
TMDB_POSTER = "https://image.tmdb.org/t/p/w500"
TMDB_BACKDROP = "https://image.tmdb.org/t/p/w1280"

# Lista oficial de Series Peruanas solicitadas (con alias equivalentes deduplicados)
PERUVIAN_PRIORITY_TITLES: List[Dict[str, Any]] = [
    {"canonical": "Al fondo hay sitio", "aliases": ["Al fondo hay sitio"]},
    {"canonical": "De vuelta al barrio", "aliases": ["De vuelta al barrio"]},
    {"canonical": "Así es la vida", "aliases": ["Así es la vida", "Asi es la vida"]},
    {"canonical": "Mil oficios", "aliases": ["Mil oficios", "1000 oficios", "1000 Oficios"]},
    {"canonical": "Pataclaun", "aliases": ["Pataclaun", "Pataclaún"]},
    {"canonical": "Los de arriba y los de abajo", "aliases": ["Los de arriba y los de abajo"]},
    {"canonical": "El especial del humor", "aliases": ["El especial del humor"]},
    {"canonical": "La gran sangre", "aliases": ["La gran sangre"]},
    {"canonical": "Misterio", "aliases": ["Misterio"]},
    {"canonical": "Lobos de mar", "aliases": ["Lobos de mar"]},
    {"canonical": "Los exitosos Gome$", "aliases": ["Los exitosos Gome$", "Los exitosos Gomes"]},
    {"canonical": "Yo no me llamo Natacha", "aliases": ["Yo no me llamo Natacha"]},
    {"canonical": "Mi amor, el wachimán", "aliases": ["Mi amor, el wachimán", "Mi amor el wachiman"]},
    {"canonical": "La reina de las carretillas", "aliases": ["La reina de las carretillas"]},
    {"canonical": "Avenida Perú", "aliases": ["Avenida Perú", "Avenida Peru"]},
    {"canonical": "Ojitos hechiceros", "aliases": ["Ojitos hechiceros"]},
    {"canonical": "Señores papis", "aliases": ["Señores papis"]},
    {"canonical": "Luz de luna", "aliases": ["Luz de luna"]},
    {"canonical": "Maricucha", "aliases": ["Maricucha"]},
    {"canonical": "Los otros Concha", "aliases": ["Los otros Concha"]},
    {"canonical": "Papá en apuros", "aliases": ["Papá en apuros", "Papa en apuros"]},
    {"canonical": "Pituca sin lucas", "aliases": ["Pituca sin lucas"]},
]

# Lista oficial de Series Internacionales Prioritarias solicitadas
INTERNATIONAL_PRIORITY_TITLES: List[Dict[str, Any]] = [
    {"canonical": "The Walking Dead", "aliases": ["The Walking Dead"]},
    {"canonical": "Fear the Walking Dead", "aliases": ["Fear the Walking Dead"]},
    {"canonical": "The Walking Dead: Daryl Dixon", "aliases": ["The Walking Dead: Daryl Dixon"]},
    {"canonical": "The Walking Dead: Dead City", "aliases": ["The Walking Dead: Dead City"]},
    {"canonical": "The Walking Dead: The Ones Who Live", "aliases": ["The Walking Dead: The Ones Who Live"]},
    {"canonical": "Breaking Bad", "aliases": ["Breaking Bad"]},
    {"canonical": "Better Call Saul", "aliases": ["Better Call Saul"]},
    {"canonical": "Prison Break", "aliases": ["Prison Break"]},
    {"canonical": "Game of Thrones", "aliases": ["Game of Thrones", "Juego de tronos"]},
    {"canonical": "House of the Dragon", "aliases": ["House of the Dragon", "La casa del dragón"]},
    {"canonical": "Stranger Things", "aliases": ["Stranger Things"]},
    {"canonical": "The Last of Us", "aliases": ["The Last of Us"]},
    {"canonical": "The Boys", "aliases": ["The Boys"]},
    {"canonical": "Supernatural", "aliases": ["Supernatural", "Sobrenatural"]},
    {"canonical": "Lost", "aliases": ["Lost", "Perdidos"]},
    {"canonical": "Vikings", "aliases": ["Vikings", "Vikingos"]},
    {"canonical": "The 100", "aliases": ["The 100", "Los 100"]},
    {"canonical": "Dr. House", "aliases": ["House", "Dr. House"]},
    {"canonical": "Grey's Anatomy", "aliases": ["Grey's Anatomy", "Anatomía según Grey"]},
    {"canonical": "The Big Bang Theory", "aliases": ["The Big Bang Theory", "La teoría del Big Bang"]},
    {"canonical": "Friends", "aliases": ["Friends"]},
    {"canonical": "Malcolm el de en medio", "aliases": ["Malcolm in the Middle", "Malcolm el de en medio"]},
]

CURATED_CACHE_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "curated_series_cache.json")


def _load_playable_series_index() -> Dict[str, Dict[str, Any]]:
    """Indexa todas las series realmente reproducibles en SQLite por tmdb_id y titulo normalizado."""
    by_tmdb: Dict[int, Dict[str, Any]] = {}
    by_norm: Dict[str, Dict[str, Any]] = {}
    conn = db.get_conn()
    try:
        rows = conn.execute(
            "SELECT id, tmdb_id, title, normalized_title FROM series WHERE enabled = 1 AND is_playable = 1"
        ).fetchall()
        for r in rows:
            d = dict(r)
            if d.get("tmdb_id"):
                by_tmdb[int(d["tmdb_id"])] = d
            if d.get("normalized_title"):
                by_norm[d["normalized_title"]] = d
    finally:
        conn.close()
    return {"by_tmdb": by_tmdb, "by_norm": by_norm}


async def _fetch_tmdb_tv_entry(
    client: httpx.AsyncClient,
    api_key: str,
    spec: Dict[str, Any],
    prefer_country: str = "",
    language: str = "es-MX",
) -> Optional[Dict[str, Any]]:
    canonical = spec["canonical"]
    aliases = spec.get("aliases") or [canonical]
    hit = None

    for q in aliases:
        try:
            r = await client.get(
                f"{TMDB_API}/search/tv",
                params={"api_key": api_key, "query": q, "language": language, "page": 1},
            )
            if r.status_code != 200:
                continue
            results = r.json().get("results") or []
            if not results:
                continue
            if prefer_country:
                for cand in results[:6]:
                    if prefer_country in (cand.get("origin_country") or []):
                        hit = cand
                        break
            if not hit:
                # Elegir mejor coincidencia por nombre o primer resultado
                norm_q = db.normalize_key(q)
                for cand in results[:5]:
                    if db.normalize_key(cand.get("name") or "") == norm_q or db.normalize_key(cand.get("original_name") or "") == norm_q:
                        hit = cand
                        break
                if not hit:
                    hit = results[0]
            if hit:
                break
        except Exception:
            continue

    if not hit or not hit.get("id"):
        return None

    tid = int(hit["id"])
    det = hit
    try:
        rd = await client.get(f"{TMDB_API}/tv/{tid}", params={"api_key": api_key, "language": language})
        if rd.status_code == 200:
            det = rd.json()
    except Exception:
        pass

    fa = str(det.get("first_air_date") or "")
    la = str(det.get("last_air_date") or "")
    year_range = fa[:4] + (f"-{la[:4]}" if (la[:4] and la[:4] != fa[:4]) else "") if fa else ""
    seasons_summary = []
    for s in det.get("seasons") or []:
        sn = int(s.get("season_number") or 0)
        if sn <= 0:
            continue
        seasons_summary.append(
            {
                "season": sn,
                "name": s.get("name") or f"Temporada {sn}",
                "episode_count": int(s.get("episode_count") or 0),
                "year": str(s.get("air_date") or "")[:4],
            }
        )

    return {
        "tmdb_id": tid,
        "requested_title": canonical,
        "aliases": aliases,
        "title": str(det.get("name") or canonical),
        "original_title": str(det.get("original_name") or canonical),
        "origin_country": det.get("origin_country") or ([prefer_country] if prefer_country else []),
        "year": fa[:4] if fa else "",
        "year_range": year_range,
        "rating": round(float(det.get("vote_average") or 0), 1) if det.get("vote_average") else "",
        "seasons_count": int(det.get("number_of_seasons") or len(seasons_summary) or 1),
        "episodes_count": int(det.get("number_of_episodes") or 0),
        "seasons_summary": seasons_summary,
        "poster": (TMDB_POSTER + det["poster_path"]) if det.get("poster_path") else "",
        "backdrop": (TMDB_BACKDROP + det["backdrop_path"]) if det.get("backdrop_path") else "",
        "synopsis": str(det.get("overview") or "")[:280],
        "genres": [g.get("name") for g in (det.get("genres") or []) if g.get("name")],
    }


async def sync_curated_series(language: str = "es-MX") -> Dict[str, Any]:
    """Sincroniza Series Peruanas + Series Internacionales Prioritarias desde TMDB y cruza con fuentes autorizadas."""
    api_key = tmdb_matcher.get_tmdb_key()
    if not api_key:
        return {"ok": False, "error": "TMDB_API_KEY no configurada"}

    playable_idx = _load_playable_series_index()
    peruvian_list: List[Dict[str, Any]] = []
    seen_pe_ids = set()
    intl_list: List[Dict[str, Any]] = []
    seen_intl_ids = set()

    def _attach_availability(entry: Dict[str, Any]) -> Dict[str, Any]:
        tid = entry["tmdb_id"]
        match = playable_idx["by_tmdb"].get(tid)
        if not match:
            for al in entry.get("aliases") or [entry["title"]]:
                nm = db.normalize_key(al)
                if nm in playable_idx["by_norm"]:
                    match = playable_idx["by_norm"][nm]
                    break
        entry["is_playable"] = bool(match)
        entry["local_series_id"] = match["id"] if match else ""
        entry["availability_state"] = "playable" if match else "pending_authorized_source"
        return entry

    async with httpx.AsyncClient(timeout=12.0) as client:
        # 1. Series Peruanas prioritarias (deduplicando equivalentes como Mil oficios / 1000 oficios)
        for spec in PERUVIAN_PRIORITY_TITLES:
            item = await _fetch_tmdb_tv_entry(client, api_key, spec, prefer_country="PE", language=language)
            if item and item["tmdb_id"] not in seen_pe_ids:
                seen_pe_ids.add(item["tmdb_id"])
                peruvian_list.append(_attach_availability(item))

        # 1b. Descubrir producciones peruanas adicionales desde TMDB (/discover/tv?with_origin_country=PE)
        try:
            rd = await client.get(
                f"{TMDB_API}/discover/tv",
                params={"api_key": api_key, "language": language, "with_origin_country": "PE", "sort_by": "popularity.desc", "page": 1},
            )
            if rd.status_code == 200:
                for raw in (rd.json().get("results") or [])[:20]:
                    tid = int(raw.get("id") or 0)
                    if not tid or tid in seen_pe_ids:
                        continue
                    seen_pe_ids.add(tid)
                    fa = str(raw.get("first_air_date") or "")
                    extra = {
                        "tmdb_id": tid,
                        "requested_title": raw.get("name") or "",
                        "aliases": [raw.get("name") or ""],
                        "title": str(raw.get("name") or ""),
                        "original_title": str(raw.get("original_name") or ""),
                        "origin_country": raw.get("origin_country") or ["PE"],
                        "year": fa[:4] if fa else "",
                        "year_range": fa[:4] if fa else "",
                        "rating": round(float(raw.get("vote_average") or 0), 1) if raw.get("vote_average") else "",
                        "seasons_count": 1,
                        "episodes_count": 0,
                        "seasons_summary": [],
                        "poster": (TMDB_POSTER + raw["poster_path"]) if raw.get("poster_path") else "",
                        "backdrop": (TMDB_BACKDROP + raw["backdrop_path"]) if raw.get("backdrop_path") else "",
                        "synopsis": str(raw.get("overview") or "")[:280],
                        "genres": ["Produccion Peruana"],
                    }
                    peruvian_list.append(_attach_availability(extra))
        except Exception:
            pass

        # 2. Series Internacionales prioritarias
        for spec in INTERNATIONAL_PRIORITY_TITLES:
            item = await _fetch_tmdb_tv_entry(client, api_key, spec, prefer_country="", language=language)
            if item and item["tmdb_id"] not in seen_intl_ids:
                seen_intl_ids.add(item["tmdb_id"])
                intl_list.append(_attach_availability(item))

    payload = {
        "ok": True,
        "updated_at": int(time.time()),
        "language": language,
        "peruvian_series": peruvian_list,
        "international_priority_series": intl_list,
        "stats": {
            "peruvian_tmdb_found": len(peruvian_list),
            "peruvian_playable": sum(1 for x in peruvian_list if x["is_playable"]),
            "peruvian_pending_source": sum(1 for x in peruvian_list if not x["is_playable"]),
            "intl_tmdb_found": len(intl_list),
            "intl_playable": sum(1 for x in intl_list if x["is_playable"]),
            "intl_pending_source": sum(1 for x in intl_list if not x["is_playable"]),
        },
    }
    with open(CURATED_CACHE_PATH, "w", encoding="utf-8") as fh:
        json.dump(payload, fh, ensure_ascii=False, indent=2)
    return payload


def load_cached_curated_series() -> Dict[str, Any]:
    if os.path.exists(CURATED_CACHE_PATH):
        try:
            with open(CURATED_CACHE_PATH, "r", encoding="utf-8") as fh:
                return json.load(fh)
        except Exception:
            pass
    return {
        "ok": False,
        "peruvian_series": [],
        "international_priority_series": [],
        "stats": {"peruvian_tmdb_found": 0, "peruvian_playable": 0, "intl_tmdb_found": 0, "intl_playable": 0},
    }
