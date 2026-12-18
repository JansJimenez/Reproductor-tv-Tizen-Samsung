"""
tmdb_matcher.py - Motor de Enriquecimiento Inteligente TMDB v6.0 (FASE 4)
Relaciona titulos de proveedores locales/abiertos en SQLite con sus tmdb_id reales
por nombre + anio, enriquece carátulas HD, fondos, sinopsis en espanol, reparto,
director, calificaciones, trailers oficiales y recomendaciones, y fusiona duplicados.

Diferencia estrictamente los 5 estados oficiales de disponibilidad:
  1. playable                  (Disponible para reproducir)
  2. pending_validation        (Pendiente de validacion)
  3. catalog_only              (Solo informacion de catalogo)
  4. external_authorized       (Disponible en plataforma externa autorizada)
  5. temporarily_unavailable   (Temporalmente no disponible)
"""

from difflib import SequenceMatcher
import json
import os
import re
import time
from typing import Any, Dict, List, Optional

import httpx

try:
    from backend import database as db
except ImportError:
    import database as db  # type: ignore

AVAILABILITY_STATES = (
    "playable",
    "pending_validation",
    "catalog_only",
    "external_authorized",
    "temporarily_unavailable",
)

TMDB_API = "https://api.themoviedb.org/3"
TMDB_IMG_POSTER = "https://image.tmdb.org/t/p/w500"
TMDB_IMG_BACKDROP = "https://image.tmdb.org/t/p/w1280"

_CLEAN_TITLE_RE = re.compile(r"\s*[\(\[].*?[\)\]]\s*|\b(1080p|720p|480p|hd|fhd|full\s+movie|pelicula\s+completa|sub\s+es|latino|espanol)\b", re.IGNORECASE)


def _clean_search_title(raw: str) -> str:
    s = _CLEAN_TITLE_RE.sub(" ", raw or "")
    s = re.sub(r"[_|:]+", " ", s)
    s = re.sub(r"\s+", " ", s).strip(" -.")
    return s[:90]


def get_tmdb_key() -> str:
    env_k = (os.environ.get("TMDB_API_KEY") or "").strip()
    if env_k:
        return env_k
    # Cargar .env local si existe (gitignored)
    env_file = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), ".env")
    if os.path.exists(env_file):
        try:
            with open(env_file, "r", encoding="utf-8") as fh:
                for raw in fh:
                    ln = raw.strip()
                    if ln.startswith("TMDB_API_KEY="):
                        val = ln.split("=", 1)[1].strip().strip('"').strip("'")
                        if val:
                            os.environ["TMDB_API_KEY"] = val
                            return val
        except Exception:
            pass
    cfg_path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "admin_config.json")
    try:
        if os.path.exists(cfg_path):
            with open(cfg_path, "r", encoding="utf-8") as fh:
                return str((json.load(fh) or {}).get("tmdb_api_key") or "").strip()
    except Exception:
        pass
    return ""


async def fetch_tmdb_highlights(language: str = "es-MX", region: str = "PE") -> Dict[str, Any]:
    """Obtiene Estrenos (PE), Tendencias, Peliculas Populares (PE) y Series Populares en es-MX sin exponer API Key."""
    api_key = get_tmdb_key()
    if not api_key:
        return {"ok": False, "error": "TMDB_API_KEY no configurada"}

    conn = db.get_conn()
    try:
        playable_mov_ids = {
            int(r[0]) for r in conn.execute("SELECT tmdb_id FROM movies WHERE tmdb_id IS NOT NULL AND is_playable = 1 AND enabled = 1").fetchall()
        }
        playable_ser_ids = {
            int(r[0]) for r in conn.execute("SELECT tmdb_id FROM series WHERE tmdb_id IS NOT NULL AND is_playable = 1 AND enabled = 1").fetchall()
        }
    finally:
        conn.close()

    def _fmt_list(raw_items: List[Dict[str, Any]], media_type: str) -> List[Dict[str, Any]]:
        out: List[Dict[str, Any]] = []
        p_set = playable_mov_ids if media_type == "movie" else playable_ser_ids
        for x in raw_items[:15]:
            tid = x.get("id")
            if not tid:
                continue
            dt = x.get("release_date") or x.get("first_air_date") or ""
            out.append(
                {
                    "tmdb_id": int(tid),
                    "media_type": media_type,
                    "title": str(x.get("title") or x.get("name") or ""),
                    "year": dt[:4] if len(dt) >= 4 else "",
                    "rating": round(float(x.get("vote_average") or 0), 1) if x.get("vote_average") else "",
                    "poster": (TMDB_IMG_POSTER + x["poster_path"]) if x.get("poster_path") else "",
                    "backdrop": (TMDB_IMG_BACKDROP + x["backdrop_path"]) if x.get("backdrop_path") else "",
                    "synopsis": str(x.get("overview") or "")[:240],
                    "is_playable_linked": int(tid) in p_set,
                }
            )
        return out

    async with httpx.AsyncClient(timeout=12.0) as client:
        r_np = await client.get(f"{TMDB_API}/movie/now_playing", params={"api_key": api_key, "language": language, "region": region, "page": 1})
        r_tr = await client.get(f"{TMDB_API}/trending/movie/week", params={"api_key": api_key, "language": language, "page": 1})
        r_mp = await client.get(f"{TMDB_API}/movie/popular", params={"api_key": api_key, "language": language, "region": region, "page": 1})
        r_tp = await client.get(f"{TMDB_API}/tv/popular", params={"api_key": api_key, "language": language, "page": 1})
        r_np.raise_for_status()
        r_tr.raise_for_status()
        r_mp.raise_for_status()
        r_tp.raise_for_status()

    return {
        "ok": True,
        "language": language,
        "region": region,
        "fetched_at": int(time.time()),
        "now_playing_movies": _fmt_list(r_np.json().get("results") or [], "movie"),
        "trending_movies": _fmt_list(r_tr.json().get("results") or [], "movie"),
        "popular_movies": _fmt_list(r_mp.json().get("results") or [], "movie"),
        "popular_series": _fmt_list(r_tp.json().get("results") or [], "tv"),
    }


def is_precise_tmdb_match(local_title: str, local_year: str, tmdb_title: str, tmdb_orig_title: str, tmdb_release_date: str) -> bool:
    """Evita asignar caratulas de peliculas comerciales a videos que no corresponden realmente."""
    lt = _clean_search_title(local_title).lower()
    t1 = _clean_search_title(tmdb_title or "").lower()
    t2 = _clean_search_title(tmdb_orig_title or "").lower()
    if not lt or (not t1 and not t2):
        return False
    sim1 = SequenceMatcher(None, lt, t1).ratio() if t1 else 0.0
    sim2 = SequenceMatcher(None, lt, t2).ratio() if t2 else 0.0
    if max(sim1, sim2) < 0.78:
        return False
    ly = str(local_year or "").strip()
    ty = str(tmdb_release_date or "")[:4]
    if ly.isdigit() and ty.isdigit() and abs(int(ly) - int(ty)) > 2:
        return False
    return True


async def enrich_catalog_with_tmdb(max_items: int = 30, language: str = "es-MX") -> Dict[str, Any]:
    """Enriquece peliculas y series reproducibles sin tmdb_id usando TMDB API v3."""
    api_key = get_tmdb_key()
    if not api_key:
        return {"ok": False, "skipped": True, "reason": "TMDB_API_KEY no configurada en .env o /admin"}

    t0 = time.time()
    conn = db.get_conn()
    try:
        movs = [
            dict(r)
            for r in conn.execute(
                "SELECT id, title, year FROM movies WHERE enabled = 1 AND is_playable = 1 AND (tmdb_id IS NULL OR director = '') ORDER BY updated_at DESC LIMIT ?",
                (min(max_items, 60),),
            ).fetchall()
        ]
        sers = [
            dict(r)
            for r in conn.execute(
                "SELECT id, title, year FROM series WHERE enabled = 1 AND is_playable = 1 AND (tmdb_id IS NULL OR director = '') ORDER BY updated_at DESC LIMIT ?",
                (min(max_items // 2, 30),),
            ).fetchall()
        ]
    finally:
        conn.close()

    enriched_movies = 0
    enriched_series = 0

    async with httpx.AsyncClient(timeout=10.0) as client:
        for mv in movs:
            q = _clean_search_title(mv["title"])
            if len(q) < 2:
                continue
            params: Dict[str, Any] = {"api_key": api_key, "query": q, "language": language}
            if str(mv.get("year") or "").isdigit():
                params["year"] = str(mv["year"])
            try:
                rs = await client.get(f"{TMDB_API}/search/movie", params=params)
                if rs.status_code != 200:
                    continue
                results = rs.json().get("results") or []
                hit = None
                for cand in results[:5]:
                    if is_precise_tmdb_match(mv["title"], str(mv.get("year") or ""), cand.get("title") or "", cand.get("original_title") or "", cand.get("release_date") or ""):
                        hit = cand
                        break
                if not hit:
                    continue
                tid = int(hit["id"])
                rd = await client.get(
                    f"{TMDB_API}/movie/{tid}",
                    params={"api_key": api_key, "language": language, "append_to_response": "credits,videos,recommendations"},
                )
                if rd.status_code != 200:
                    continue
                det = rd.json()
                credits = det.get("credits") or {}
                cast = [c.get("name") for c in (credits.get("cast") or [])[:8] if c.get("name")]
                directors = [c.get("name") for c in (credits.get("crew") or []) if c.get("job") == "Director" and c.get("name")]
                trailer = ""
                for v in (det.get("videos") or {}).get("results") or []:
                    if v.get("site") == "YouTube" and v.get("type") in ("Trailer", "Teaser") and v.get("key"):
                        trailer = f"https://www.youtube.com/watch?v={v['key']}"
                        break
                recs = [
                    {"tmdb_id": r.get("id"), "title": r.get("title"), "poster": (TMDB_IMG_POSTER + r["poster_path"]) if r.get("poster_path") else ""}
                    for r in ((det.get("recommendations") or {}).get("results") or [])[:6]
                ]
                genres = [g.get("name") for g in (det.get("genres") or []) if g.get("name")]
                poster = (TMDB_IMG_POSTER + det["poster_path"]) if det.get("poster_path") else ""
                backdrop = (TMDB_IMG_BACKDROP + det["backdrop_path"]) if det.get("backdrop_path") else ""
                rating = str(round(float(det.get("vote_average") or 0), 1)) if det.get("vote_average") else ""

                with db._DB_LOCK:
                    c2 = db.get_conn()
                    try:
                        c2.execute(
                            """
                            UPDATE movies
                            SET tmdb_id = ?, synopsis = CASE WHEN ? != '' THEN ? ELSE synopsis END,
                                poster_url = CASE WHEN ? != '' THEN ? ELSE poster_url END,
                                backdrop_url = CASE WHEN ? != '' THEN ? ELSE backdrop_url END,
                                rating = CASE WHEN ? != '' THEN ? ELSE rating END,
                                genres_json = CASE WHEN ? != '[]' THEN ? ELSE genres_json END,
                                cast_json = ?, director = ?, trailer_url = ?, recommendations_json = ?,
                                runtime_min = CASE WHEN ? > 0 THEN ? ELSE runtime_min END,
                                updated_at = ?
                            WHERE id = ?
                            """,
                            (
                                tid,
                                det.get("overview") or "", det.get("overview") or "",
                                poster, poster,
                                backdrop, backdrop,
                                rating, rating,
                                json.dumps(genres, ensure_ascii=False), json.dumps(genres, ensure_ascii=False),
                                json.dumps(cast, ensure_ascii=False),
                                ", ".join(directors[:2]),
                                trailer,
                                json.dumps(recs, ensure_ascii=False),
                                int(det.get("runtime") or 0), int(det.get("runtime") or 0),
                                int(time.time()),
                                mv["id"],
                            ),
                        )
                        c2.commit()
                    finally:
                        c2.close()
                enriched_movies += 1
            except Exception:
                continue

        for sh in sers:
            q = _clean_search_title(sh["title"])
            if len(q) < 2:
                continue
            try:
                rs = await client.get(f"{TMDB_API}/search/tv", params={"api_key": api_key, "query": q, "language": language})
                if rs.status_code != 200:
                    continue
                results = rs.json().get("results") or []
                hit = None
                for cand in results[:5]:
                    if is_precise_tmdb_match(sh["title"], str(sh.get("year") or ""), cand.get("name") or "", cand.get("original_name") or "", cand.get("first_air_date") or ""):
                        hit = cand
                        break
                if not hit:
                    continue
                tid = int(hit["id"])
                rd = await client.get(
                    f"{TMDB_API}/tv/{tid}",
                    params={"api_key": api_key, "language": language, "append_to_response": "credits,videos,recommendations"},
                )
                if rd.status_code != 200:
                    continue
                det = rd.json()
                credits = det.get("credits") or {}
                cast = [c.get("name") for c in (credits.get("cast") or [])[:8] if c.get("name")]
                creators = [c.get("name") for c in (det.get("created_by") or []) if c.get("name")]
                trailer = ""
                for v in (det.get("videos") or {}).get("results") or []:
                    if v.get("site") == "YouTube" and v.get("type") in ("Trailer", "Teaser") and v.get("key"):
                        trailer = f"https://www.youtube.com/watch?v={v['key']}"
                        break
                recs = [
                    {"tmdb_id": r.get("id"), "title": r.get("name"), "poster": (TMDB_IMG_POSTER + r["poster_path"]) if r.get("poster_path") else ""}
                    for r in ((det.get("recommendations") or {}).get("results") or [])[:6]
                ]
                poster = (TMDB_IMG_POSTER + det["poster_path"]) if det.get("poster_path") else ""
                backdrop = (TMDB_IMG_BACKDROP + det["backdrop_path"]) if det.get("backdrop_path") else ""
                rating = str(round(float(det.get("vote_average") or 0), 1)) if det.get("vote_average") else ""

                with db._DB_LOCK:
                    c2 = db.get_conn()
                    try:
                        c2.execute(
                            """
                            UPDATE series
                            SET tmdb_id = ?, synopsis = CASE WHEN ? != '' THEN ? ELSE synopsis END,
                                poster_url = CASE WHEN ? != '' THEN ? ELSE poster_url END,
                                backdrop_url = CASE WHEN ? != '' THEN ? ELSE backdrop_url END,
                                rating = CASE WHEN ? != '' THEN ? ELSE rating END,
                                cast_json = ?, director = ?, trailer_url = ?, recommendations_json = ?,
                                updated_at = ?
                            WHERE id = ?
                            """,
                            (
                                tid,
                                det.get("overview") or "", det.get("overview") or "",
                                poster, poster,
                                backdrop, backdrop,
                                rating, rating,
                                json.dumps(cast, ensure_ascii=False),
                                ", ".join(creators[:2]),
                                trailer,
                                json.dumps(recs, ensure_ascii=False),
                                int(time.time()),
                                sh["id"],
                            ),
                        )
                        c2.commit()
                    finally:
                        c2.close()
                enriched_series += 1
            except Exception:
                continue

    deduped = deduplicate_movies_by_tmdb()
    dur = int((time.time() - t0) * 1000)
    db.log_sync("tmdb_enrich", "ok", processed=len(movs) + len(sers), added=enriched_movies + enriched_series, duration_ms=dur, message=f"TMDB match: {enriched_movies} peliculas, {enriched_series} series, {deduped} duplicados fusionados")
    return {"ok": True, "enriched_movies": enriched_movies, "enriched_series": enriched_series, "deduped": deduped, "duration_ms": dur}


def deduplicate_movies_by_tmdb() -> int:
    """Fusiona peliculas duplicadas que comparten el mismo tmdb_id moviendo sus streams al registro principal."""
    merged = 0
    with db._DB_LOCK:
        conn = db.get_conn()
        try:
            dups = conn.execute(
                "SELECT tmdb_id FROM movies WHERE tmdb_id IS NOT NULL GROUP BY tmdb_id HAVING COUNT(*) > 1"
            ).fetchall()
            for row in dups:
                tid = row["tmdb_id"]
                items = conn.execute(
                    "SELECT id FROM movies WHERE tmdb_id = ? ORDER BY is_playable DESC, updated_at DESC", (tid,)
                ).fetchall()
                primary_id = items[0]["id"]
                for extra in items[1:]:
                    eid = extra["id"]
                    conn.execute(
                        "UPDATE OR IGNORE streams SET entity_id = ? WHERE entity_type = 'movie' AND entity_id = ?",
                        (primary_id, eid),
                    )
                    conn.execute("DELETE FROM streams WHERE entity_type = 'movie' AND entity_id = ?", (eid,))
                    conn.execute("DELETE FROM movies WHERE id = ?", (eid,))
                    merged += 1
            conn.commit()
        finally:
            conn.close()
    return merged
