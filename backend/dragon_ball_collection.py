"""
dragon_ball_collection.py - Coleccion Completa Dragon Ball Universe (Series + Peliculas/Especiales)
- 7 Series en orden cronologico con organizacion de sagas, temporadas, episodios y metadatos TMDB (es-MX).
- 24 Peliculas y Especiales en orden cronologico deduplicados por tmdb_id + titulos alternativos + anio.
- Cruza estrictamente cada titulo contra las fuentes autorizadas reproducibles en SQLite
  (bibliotecas propias Jellyfin/Emby/Plex/Xtream/M3U o dominio publico).
- Nunca contabiliza como reproducible un titulo que solamente tiene metadatos.
"""

import json
import os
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
DB_CACHE_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "dragon_ball_cache.json")

# 7 Series prioritarias en orden cronologico oficial con sus sagas
DRAGON_BALL_SERIES: List[Dict[str, Any]] = [
    {
        "order": 1,
        "canonical": "Dragon Ball",
        "tmdb_id": 12609,
        "year": "1986",
        "sagas": ["Saga de Pilaf", "21° Torneo de Artes Marciales", "Ejército de la Patrulla Roja", "Uranai Baba", "22° Torneo", "Piccolo Daimaku", "23° Torneo"],
    },
    {
        "order": 2,
        "canonical": "Dragon Ball Z",
        "tmdb_id": 12971,
        "year": "1989",
        "sagas": ["Saga Saiyajin", "Saga de Namek y Freezer", "Saga de Garlic Jr.", "Saga de los Androides y Cell", "Torneo del Otro Mundo", "Saga de Majin Buu"],
    },
    {
        "order": 3,
        "canonical": "Dragon Ball GT",
        "tmdb_id": 12697,
        "year": "1996",
        "sagas": ["Esferas del Dragón Negras", "Saga de Baby", "Saga de Super 17", "Saga de los Dragones Oscuros"],
    },
    {
        "order": 4,
        "canonical": "Dragon Ball Z Kai",
        "tmdb_id": 61709,
        "year": "2009",
        "sagas": ["Saga Saiyajin (Kai)", "Saga de Freezer (Kai)", "Saga de los Androides y Cell (Kai)", "Los Capítulos Finales (Majin Buu)"],
    },
    {
        "order": 5,
        "canonical": "Dragon Ball Super",
        "tmdb_id": 62715,
        "year": "2015",
        "sagas": ["Batalla de los Dioses", "Resurrección de Freezer", "Torneo del Universo 6", "Saga de Goku Black", "Torneo del Poder"],
    },
    {
        "order": 6,
        "canonical": "Dragon Ball Daima",
        "tmdb_id": 236994,
        "year": "2024",
        "sagas": ["Saga del Reino Demoníaco"],
    },
    {
        "order": 7,
        "canonical": "Super Dragon Ball Heroes",
        "tmdb_id": 80020,
        "year": "2018",
        "sagas": ["Planeta Prisión", "Conflicto Universal", "Big Bang Mission", "Ultra God Mission"],
    },
]

# Peliculas y Especiales en orden cronologico oficial (con tmdb_id verificado y respaldo de busqueda por anio)
DRAGON_BALL_MOVIES: List[Dict[str, Any]] = [
    {"order": 1, "canonical": "Dragon Ball: La leyenda de Shen Long", "query": "Dragon Ball: Curse of the Blood Rubies", "year": "1986", "era": "Dragon Ball"},
    {"order": 2, "canonical": "Dragon Ball: La princesa durmiente", "query": "Dragon Ball: Sleeping Princess in Devil's Castle", "year": "1987", "era": "Dragon Ball"},
    {"order": 3, "canonical": "Dragon Ball: Una aventura mística", "query": "Dragon Ball: Mystical Adventure", "year": "1988", "era": "Dragon Ball"},
    {"order": 4, "canonical": "Dragon Ball Z: Garlic Jr. inmortal", "query": "Dragon Ball Z: Dead Zone", "year": "1989", "era": "Dragon Ball Z"},
    {"order": 5, "canonical": "Dragon Ball Z: El hombre más fuerte del mundo", "query": "Dragon Ball Z: The World's Strongest", "year": "1990", "era": "Dragon Ball Z"},
    {"order": 6, "canonical": "Dragon Ball Z: La batalla más grande del mundo", "query": "Dragon Ball Z: The Tree of Might", "year": "1990", "era": "Dragon Ball Z"},
    {"order": 7, "canonical": "Dragon Ball Z: Especial de Bardock", "query": "Dragon Ball Z: Bardock - The Father of Goku", "year": "1990", "era": "Especial"},
    {"order": 8, "canonical": "Dragon Ball Z: Goku es un Super Saiyajin", "query": "Dragon Ball Z: Lord Slug", "year": "1991", "era": "Dragon Ball Z"},
    {"order": 9, "canonical": "Dragon Ball Z: Los rivales más poderosos", "query": "Dragon Ball Z: Cooler's Revenge", "year": "1991", "era": "Dragon Ball Z"},
    {"order": 10, "canonical": "Dragon Ball Z: El regreso de Cooler", "query": "Dragon Ball Z: The Return of Cooler", "year": "1992", "era": "Dragon Ball Z"},
    {"order": 11, "canonical": "Dragon Ball Z: La pelea de los tres Saiyajin", "query": "Dragon Ball Z: Super Android 13!", "year": "1992", "era": "Dragon Ball Z"},
    {"order": 12, "canonical": "Dragon Ball Z: Especial de Trunks", "query": "Dragon Ball Z: The History of Trunks", "year": "1993", "era": "Especial"},
    {"order": 13, "canonical": "Dragon Ball Z: El poder invencible", "query": "Dragon Ball Z: Broly - The Legendary Super Saiyan", "year": "1993", "era": "Dragon Ball Z"},
    {"order": 14, "canonical": "Dragon Ball Z: Los guerreros de plata", "query": "Dragon Ball Z: Bojack Unbound", "year": "1993", "era": "Dragon Ball Z"},
    {"order": 15, "canonical": "Dragon Ball Z: El regreso de Broly", "query": "Dragon Ball Z: Broly - Second Coming", "year": "1994", "era": "Dragon Ball Z"},
    {"order": 16, "canonical": "Dragon Ball Z: El combate final", "query": "Dragon Ball Z: Bio-Broly", "year": "1994", "era": "Dragon Ball Z"},
    {"order": 17, "canonical": "Dragon Ball Z: La fusión de Goku y Vegeta", "query": "Dragon Ball Z: Fusion Reborn", "year": "1995", "era": "Dragon Ball Z"},
    {"order": 18, "canonical": "Dragon Ball Z: El ataque del dragón", "query": "Dragon Ball Z: Wrath of the Dragon", "year": "1995", "era": "Dragon Ball Z"},
    {"order": 19, "canonical": "Dragon Ball: El camino hacia el más fuerte", "query": "Dragon Ball: The Path to Power", "year": "1996", "era": "Dragon Ball"},
    {"order": 20, "canonical": "Dragon Ball GT: 100 años después", "query": "Dragon Ball GT: A Hero's Legacy", "year": "1997", "era": "Especial"},
    {"order": 21, "canonical": "Dragon Ball: ¡Hey! Goku y sus amigos regresan", "query": "Dragon Ball: Yo! Son Goku and His Friends Return!!", "year": "2008", "era": "Especial"},
    {"order": 22, "canonical": "Dragon Ball: Episodio de Bardock", "query": "Dragon Ball: Episode of Bardock", "year": "2011", "era": "Especial"},
    {"order": 23, "canonical": "Dragon Ball Z: La batalla de los dioses", "query": "Dragon Ball Z: Battle of Gods", "year": "2013", "era": "Dragon Ball Z"},
    {"order": 24, "canonical": "Dragon Ball Z: La resurrección de Freezer", "query": "Dragon Ball Z: Resurrection 'F'", "year": "2015", "era": "Dragon Ball Z"},
    {"order": 25, "canonical": "Dragon Ball Super: Broly", "query": "Dragon Ball Super: Broly", "year": "2018", "era": "Dragon Ball Super"},
    {"order": 26, "canonical": "Dragon Ball Super: Super Hero", "query": "Dragon Ball Super: Super Hero", "year": "2022", "era": "Dragon Ball Super"},
]


def _load_local_playable_index() -> Dict[str, Any]:
    mov_by_tmdb: Dict[int, str] = {}
    mov_by_norm: Dict[str, str] = {}
    ser_by_tmdb: Dict[int, str] = {}
    ser_by_norm: Dict[str, str] = {}
    conn = db.get_conn()
    try:
        for r in conn.execute("SELECT id, tmdb_id, normalized_title FROM movies WHERE enabled=1 AND is_playable=1").fetchall():
            if r["tmdb_id"]:
                mov_by_tmdb[int(r["tmdb_id"])] = r["id"]
            if r["normalized_title"]:
                mov_by_norm[r["normalized_title"]] = r["id"]
        for r in conn.execute("SELECT id, tmdb_id, normalized_title FROM series WHERE enabled=1 AND is_playable=1").fetchall():
            if r["tmdb_id"]:
                ser_by_tmdb[int(r["tmdb_id"])] = r["id"]
            if r["normalized_title"]:
                ser_by_norm[r["normalized_title"]] = r["id"]
    finally:
        conn.close()
    return {
        "mov_by_tmdb": mov_by_tmdb,
        "mov_by_norm": mov_by_norm,
        "ser_by_tmdb": ser_by_tmdb,
        "ser_by_norm": ser_by_norm,
    }


async def sync_dragon_ball_universe(language: str = "es-MX") -> Dict[str, Any]:
    """Consulta TMDB (es-MX) para las 7 series y 26 peliculas/especiales de Dragon Ball sin duplicados."""
    api_key = tmdb_matcher.get_tmdb_key()
    if not api_key:
        return {"ok": False, "error": "TMDB_API_KEY no configurada"}

    p_idx = _load_local_playable_index()
    series_out: List[Dict[str, Any]] = []
    movies_out: List[Dict[str, Any]] = []
    seen_ser_ids = set()
    seen_mov_ids = set()

    async with httpx.AsyncClient(timeout=12.0) as client:
        # 1. Series en orden cronologico
        for spec in DRAGON_BALL_SERIES:
            tid = int(spec["tmdb_id"])
            if tid in seen_ser_ids:
                continue
            det = None
            try:
                r = await client.get(f"{TMDB_API}/tv/{tid}", params={"api_key": api_key, "language": language})
                if r.status_code == 200:
                    det = r.json()
            except Exception:
                det = None
            if not det:
                continue
            seen_ser_ids.add(tid)
            fa = str(det.get("first_air_date") or spec["year"])
            la = str(det.get("last_air_date") or "")
            yr_range = fa[:4] + (f"-{la[:4]}" if (la[:4] and la[:4] != fa[:4]) else "")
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
            local_id = p_idx["ser_by_tmdb"].get(tid) or p_idx["ser_by_norm"].get(db.normalize_key(spec["canonical"])) or ""
            series_out.append(
                {
                    "order": spec["order"],
                    "tmdb_id": tid,
                    "title": str(det.get("name") or spec["canonical"]),
                    "canonical_title": spec["canonical"],
                    "year": fa[:4],
                    "year_range": yr_range,
                    "rating": round(float(det.get("vote_average") or 0), 1) if det.get("vote_average") else "",
                    "seasons_count": int(det.get("number_of_seasons") or len(seasons_summary) or 1),
                    "episodes_count": int(det.get("number_of_episodes") or 0),
                    "sagas": spec["sagas"],
                    "seasons_summary": seasons_summary,
                    "poster": (TMDB_POSTER + det["poster_path"]) if det.get("poster_path") else "",
                    "backdrop": (TMDB_BACKDROP + det["backdrop_path"]) if det.get("backdrop_path") else "",
                    "synopsis": str(det.get("overview") or "")[:300],
                    "genres": ["Dragon Ball", "Anime", "Acción"],
                    "language": "Español Latino",
                    "is_playable": bool(local_id),
                    "local_id": local_id,
                    "availability_state": "playable" if local_id else "pending_authorized_source",
                }
            )

        # 2. Peliculas y Especiales en orden cronologico (deduplicando por tmdb_id)
        for spec in DRAGON_BALL_MOVIES:
            hit = None
            for q in (spec["query"], spec["canonical"]):
                try:
                    params: Dict[str, Any] = {"api_key": api_key, "query": q, "language": language, "page": 1}
                    if spec.get("year"):
                        params["year"] = spec["year"]
                    rs = await client.get(f"{TMDB_API}/search/movie", params=params)
                    results = (rs.json().get("results") or []) if rs.status_code == 200 else []
                    if not results and "year" in params:
                        params.pop("year", None)
                        rs2 = await client.get(f"{TMDB_API}/search/movie", params=params)
                        results = (rs2.json().get("results") or []) if rs2.status_code == 200 else []
                    if results:
                        # Preferir coincidencia cuyo anio este a <= 1 anio de diferencia
                        target_y = int(spec["year"]) if spec["year"].isdigit() else 0
                        for cand in results[:5]:
                            cy = str(cand.get("release_date") or "")[:4]
                            if target_y and cy.isdigit() and abs(int(cy) - target_y) <= 1:
                                hit = cand
                                break
                        if not hit:
                            hit = results[0]
                        break
                except Exception:
                    continue

            if not hit or not hit.get("id"):
                continue
            tid = int(hit["id"])
            if tid in seen_mov_ids:
                continue
            seen_mov_ids.add(tid)

            det = hit
            try:
                rd = await client.get(f"{TMDB_API}/movie/{tid}", params={"api_key": api_key, "language": language})
                if rd.status_code == 200:
                    det = rd.json()
            except Exception:
                pass

            local_id = (
                p_idx["mov_by_tmdb"].get(tid)
                or p_idx["mov_by_norm"].get(db.normalize_key(spec["canonical"]))
                or p_idx["mov_by_norm"].get(db.normalize_key(det.get("title") or ""))
                or ""
            )
            rd_str = str(det.get("release_date") or spec["year"])
            movies_out.append(
                {
                    "order": spec["order"],
                    "tmdb_id": tid,
                    "title": spec["canonical"],
                    "tmdb_title": str(det.get("title") or spec["canonical"]),
                    "era": spec["era"],
                    "year": rd_str[:4],
                    "runtime": int(det.get("runtime") or 0),
                    "rating": round(float(det.get("vote_average") or 0), 1) if det.get("vote_average") else "",
                    "poster": (TMDB_POSTER + det["poster_path"]) if det.get("poster_path") else "",
                    "backdrop": (TMDB_BACKDROP + det["backdrop_path"]) if det.get("backdrop_path") else "",
                    "synopsis": str(det.get("overview") or "")[:280],
                    "genres": ["Dragon Ball", spec["era"], "Anime"],
                    "language": "Español Latino",
                    "is_playable": bool(local_id),
                    "local_id": local_id,
                    "availability_state": "playable" if local_id else "pending_authorized_source",
                }
            )

    payload = {
        "ok": True,
        "updated_at": int(time.time()),
        "language": language,
        "series": series_out,
        "movies": movies_out,
        "stats": {
            "series_tmdb_found": len(series_out),
            "series_playable": sum(1 for x in series_out if x["is_playable"]),
            "movies_tmdb_found": len(movies_out),
            "movies_playable": sum(1 for x in movies_out if x["is_playable"]),
        },
    }
    with open(DB_CACHE_PATH, "w", encoding="utf-8") as fh:
        json.dump(payload, fh, ensure_ascii=False, indent=2)
    return payload


def load_cached_dragon_ball() -> Dict[str, Any]:
    if os.path.exists(DB_CACHE_PATH):
        try:
            with open(DB_CACHE_PATH, "r", encoding="utf-8") as fh:
                return json.load(fh)
        except Exception:
            pass
    return {"ok": False, "series": [], "movies": [], "stats": {"series_tmdb_found": 0, "series_playable": 0, "movies_tmdb_found": 0, "movies_playable": 0}}
