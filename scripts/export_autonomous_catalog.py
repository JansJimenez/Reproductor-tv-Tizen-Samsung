"""
export_autonomous_catalog.py - Genera data/autonomous_catalog.json para TizenStream TV V8.0
Exporta exclusivamente:
  - Canales TV en Vivo 100% en Espanol Latino deduplicados (Peru #1 + Latam + 14 categorias)
  - Seccion exclusiva 24/7 (oficiales latinos + canales virtuales continuos con playlist real)
  - Peliculas completas, Series reales (>=2 eps) y Anime verificados
  - Series Peruanas + Series Internacionales Prioritarias (TMDB es-MX, separando disponibles vs pendientes)
  - Instantanea TMDB Estrenos PE / Tendencias / Populares (es-MX)
SIN incluir NINGUNA clave API ni credencial.
"""

import asyncio
import json
import os
import sys

ROOT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if ROOT_DIR not in sys.path:
    sys.path.insert(0, ROOT_DIR)

from backend import channels_247, classification_engine, curated_series, database as db, dragon_ball_collection, tmdb_matcher  # noqa: E402


async def _run() -> None:
    db.init_db()
    payload = db.export_autonomous_catalog(max_channels=2200, max_movies=400, max_series=300)
    payload["version"] = "10.3.7"
    payload["spanish_only"] = True
    payload["playable_only_main"] = True

    # Separar estrictamente cualquier contenido explicito +18 fuera de Inicio/Peliculas/Series/Anime/Canales
    adult18 = []
    clean_channels = []
    for ch in (payload.get("channels") or []):
        if classification_engine.is_explicit_adult(ch.get("title", ""), ch.get("liveCategory", "")):
            ch["isAdult"] = True
            ch["category"] = "+18"
            adult18.append(ch)
        else:
            clean_channels.append(ch)
    payload["channels"] = clean_channels

    clean_movies = []
    for mv in (payload.get("movies") or []):
        if classification_engine.is_explicit_adult(mv.get("title", ""), mv.get("category", ""), mv.get("description", "")):
            mv["isAdult"] = True
            mv["category"] = "+18"
            adult18.append(mv)
        else:
            mv["category"] = classification_engine.classify_movie_genre(
                mv.get("title", ""), mv.get("category", ""), mv.get("description", ""), mv.get("year"), mv.get("rating", 0)
            )
            clean_movies.append(mv)
    payload["movies"] = clean_movies

    clean_series = []
    clean_anime = []
    for key_s in ("series", "anime"):
        for sr in (payload.get(key_s) or []):
            if classification_engine.is_explicit_adult(sr.get("title", ""), sr.get("category", ""), sr.get("description", "")):
                sr["isAdult"] = True
                sr["category"] = "+18"
                adult18.append(sr)
            else:
                nov_org = classification_engine.detect_novela_origin(sr.get("title", ""), sr.get("category", ""), sr.get("description", ""))
                if nov_org:
                    sr["novelaOrigin"] = nov_org
                if key_s == "anime":
                    clean_anime.append(sr)
                else:
                    clean_series.append(sr)
    payload["series"] = clean_series
    payload["anime"] = clean_anime
    payload["adult18"] = adult18

    # Seccion exclusiva 24/7 (oficiales en espanol + canales virtuales continuos reales)
    hub_247 = channels_247.build_247_hub()
    payload["channels247"] = hub_247.get("channels") or []

    # Solo incluir en Dragon Ball Universe los titulos con fuente reproducible real (enriquecidos con TMDB)
    dbu = dragon_ball_collection.load_cached_dragon_ball()
    payload["dragonBallUniverse"] = {
        "series": [s for s in (dbu.get("series") or []) if s.get("is_playable")],
        "movies": [m for m in (dbu.get("movies") or []) if m.get("is_playable")],
    }
    # No mezclar fichas solo-metadatos en el catalogo visible de la app
    payload["peruvianSeries"] = []
    payload["prioritySeries"] = []

    out_dir = os.path.join(ROOT_DIR, "data")
    os.makedirs(out_dir, exist_ok=True)
    out_path = os.path.join(out_dir, "autonomous_catalog.json")
    with open(out_path, "w", encoding="utf-8") as fh:
        json.dump(payload, fh, ensure_ascii=False, separators=(",", ":"))
    size_kb = round(os.path.getsize(out_path) / 1024.0, 1)
    print(
        f"AUTONOMOUS_V10_EXPORT_OK: {out_path} ({size_kb} KB) -> "
        f"channels_es={len(payload['channels'])}, channels247={len(payload['channels247'])}, "
        f"movies={len(payload['movies'])}, series={len(payload['series'])}, anime={len(payload['anime'])}, "
        f"db_playable_series={len(payload['dragonBallUniverse']['series'])}, db_playable_movies={len(payload['dragonBallUniverse']['movies'])}"
    )


if __name__ == "__main__":
    asyncio.run(_run())
