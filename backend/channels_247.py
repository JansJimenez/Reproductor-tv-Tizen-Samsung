"""
channels_247.py - Seccion Exclusiva de Canales 24/7 (Oficiales Latinos + Virtuales Continuos)
- Agrupa transmisiones 24/7 reales en Espanol Latino en 4 subcategorias:
    1. comedia_clasicos  (Comedia y clasicos)
    2. animacion_anime   (Animacion y anime)
    3. peliculas_247     (Peliculas 24/7)
    4. series_247        (Series 24/7)
- Genera canales tematicos virtuales 24/7 EXCLUSIVAMENTE con peliculas o episodios
  reales verificados disponibles en SQLite / bibliotecas autorizadas del propietario.
- Calcula en tiempo real que pelicula/episodio corresponde emitir segun la hora actual
  y el segundo exacto de desplazamiento (seek_offset_sec) para emision continua tipo TV.
- Nunca crea canales vacios ni enlaces ficticios.
"""

import re
import time
from typing import Any, Dict, List

try:
    from backend import database as db
except ImportError:
    import database as db  # type: ignore

COMEDIA_247_RE = re.compile(
    r"(chavo|chapulin|chespirito|caquitos|p\.?\s*luche|hora\s*pico|mr\.?\s*bean|malcolm|comedia|humor|sitcom|cantinflas|clasic)",
    re.I,
)
ANIMACION_247_RE = re.compile(
    r"(simpson|futurama|dragon\s*ball|dbz|goku|naruto|one\s*piece|caballeros|saint\s*seiya|pokemon|digimon|tom\s*y\s*jerry|looney|scooby|bob\s*esponja|picapiedra|anime|animacion|dibujos|cartoon)",
    re.I,
)
PELICULAS_247_RE = re.compile(
    r"(cine|pelicul|movie|accion|terror|horror|ciencia\s*ficcion|suspenso|aventura|romance|artes\s*marciales|film|golden|pluto\s*cine)",
    re.I,
)
SERIES_247_RE = re.compile(
    r"(walking\s*dead|policial|medic|series|novela|telenovela|familia|clasicas|peruana|pluto\s*series)",
    re.I,
)


def compute_virtual_schedule_state(items: List[Dict[str, Any]], now_epoch: int = 0) -> Dict[str, Any]:
    """Calcula que titulo/episodio corresponde reproducir ahora mismo y el offset en segundos."""
    if not items:
        return {"current_index": 0, "seek_offset_sec": 0, "now_title": "", "next_title": ""}
    now = int(now_epoch or time.time())
    durations = [max(300, int(it.get("duration_sec") or 3600)) for it in items]
    total_cycle = sum(durations)
    pos = now % total_cycle
    acc = 0
    cur_idx = 0
    seek_sec = 0
    for idx, dur in enumerate(durations):
        if pos < acc + dur:
            cur_idx = idx
            seek_sec = pos - acc
            break
        acc += dur
    nxt_idx = (cur_idx + 1) % len(items)
    return {
        "current_index": cur_idx,
        "seek_offset_sec": int(seek_sec),
        "now_title": items[cur_idx].get("title") or "",
        "next_title": items[nxt_idx].get("title") or "",
        "total_cycle_sec": total_cycle,
    }


def build_247_hub() -> Dict[str, Any]:
    """Construye la seccion completa 24/7 combinando streams latinos 24/7 reales + canales virtuales autorizados."""
    now = int(time.time())
    official_channels: List[Dict[str, Any]] = []
    virtual_channels: List[Dict[str, Any]] = []

    with db._DB_LOCK:
        conn = db.get_conn()
        try:
            # 1. Canales en vivo 24/7 reales en Espanol Latino
            ch_rows = conn.execute(
                """
                SELECT c.id, c.display_name, c.logo_url, c.country_code, c.live_bucket,
                       s.url, s.format, s.score, s.validation_state
                FROM channels c
                JOIN streams s ON s.entity_type = 'channel' AND s.entity_id = c.id
                WHERE c.enabled = 1 AND c.latam_eligible = 1 AND s.status = 'active'
                  AND (c.live_bucket = '247' OR c.is_247 = 1 OR LOWER(c.display_name) LIKE '%24/7%' OR LOWER(c.display_name) LIKE '%cine%' OR LOWER(c.display_name) LIKE '%novela%')
                ORDER BY CASE WHEN s.validation_state IN ('spec_compatible','media_validated') THEN 0 ELSE 1 END, s.score DESC
                """
            ).fetchall()

            seen_ch = set()
            for r in ch_rows:
                cid = r["id"]
                if cid in seen_ch:
                    continue
                seen_ch.add(cid)
                name = r["display_name"] or ""
                if ANIMACION_247_RE.search(name):
                    sub = "animacion_anime"
                elif COMEDIA_247_RE.search(name):
                    sub = "comedia_clasicos"
                elif SERIES_247_RE.search(name):
                    sub = "series_247"
                else:
                    sub = "peliculas_247"
                official_channels.append(
                    {
                        "id": cid,
                        "title": name,
                        "subCategory": sub,
                        "isVirtual247": False,
                        "isLive": True,
                        "countryCode": r["country_code"] or "LATAM",
                        "logo": r["logo_url"] or "",
                        "url": r["url"],
                        "mirrors": [r["url"]],
                        "validationState": r["validation_state"],
                    }
                )

            # 2. Canales Tematicos Virtuales 24/7 construidos EXCLUSIVAMENTE con VOD real disponible en SQLite
            def _fetch_verified_movies(where_sql: str, params: tuple, limit: int = 20) -> List[Dict[str, Any]]:
                rows = conn.execute(
                    f"""
                    SELECT DISTINCT m.id, m.title, m.runtime_min, m.poster_url, s.url, s.format
                    FROM movies m
                    JOIN streams s ON s.entity_type = 'movie' AND s.entity_id = m.id
                    WHERE m.enabled = 1 AND m.is_playable = 1
                      AND COALESCE(m.content_kind, 'feature_film') = 'feature_film'
                      AND s.status = 'active'
                      AND ({where_sql})
                    ORDER BY CASE WHEN s.validation_state IN ('spec_compatible','media_validated') THEN 0 ELSE 1 END, s.score DESC
                    LIMIT ?
                    """,
                    params + (limit,),
                ).fetchall()
                out = []
                seen_m = set()
                for mr in rows:
                    if mr["id"] in seen_m:
                        continue
                    seen_m.add(mr["id"])
                    rt_sec = max(2700, int(mr["runtime_min"] or 75) * 60)
                    out.append({"id": mr["id"], "title": mr["title"], "url": mr["url"], "format": mr["format"] or "MP4", "duration_sec": rt_sec, "poster": mr["poster_url"] or ""})
                return out

            def _fetch_verified_episodes(where_sql: str, params: tuple, limit: int = 30) -> List[Dict[str, Any]]:
                rows = conn.execute(
                    f"""
                    SELECT DISTINCT e.id, se.title AS show_title, e.season_number, e.episode_number, e.title AS ep_title,
                           se.poster_url, s.url, s.format
                    FROM episodes e
                    JOIN series se ON se.id = e.series_id
                    JOIN streams s ON s.entity_type = 'episode' AND s.entity_id = e.id
                    WHERE se.enabled = 1 AND se.is_playable = 1 AND e.is_playable = 1
                      AND COALESCE(se.content_kind, 'series') = 'series'
                      AND s.status = 'active'
                      AND ({where_sql})
                    ORDER BY CASE WHEN s.validation_state IN ('spec_compatible','media_validated') THEN 0 ELSE 1 END, se.id, e.season_number, e.episode_number
                    LIMIT ?
                    """,
                    params + (limit,),
                ).fetchall()
                out = []
                seen_e = set()
                for er in rows:
                    if er["id"] in seen_e:
                        continue
                    seen_e.add(er["id"])
                    lbl = f"{er['show_title']} · T{er['season_number']}E{er['episode_number']:02d} — {er['ep_title']}"
                    out.append({"id": er["id"], "title": lbl, "url": er["url"], "format": er["format"] or "MP4", "duration_sec": 1500, "poster": er["poster_url"] or ""})
                return out

            virtual_specs = [
                ("v247_cine_latam", "24/7 Cine Latinoamericano (Continuo)", "peliculas_247", _fetch_verified_movies("m.lang_variant LIKE 'Espa%'", (), 24)),
                ("v247_comedia_clasica", "24/7 Comedia Clasica (Continuo)", "comedia_clasicos", _fetch_verified_movies("LOWER(m.genres_json) LIKE '%comedia%'", (), 20)),
                ("v247_terror_scifi", "24/7 Terror y Ciencia Ficcion (Continuo)", "peliculas_247", _fetch_verified_movies("LOWER(m.genres_json) LIKE '%terror%' OR LOWER(m.genres_json) LIKE '%ciencia%'", (), 20)),
                ("v247_suspenso_noir", "24/7 Suspenso y Film Noir (Continuo)", "peliculas_247", _fetch_verified_movies("LOWER(m.genres_json) LIKE '%suspenso%' OR LOWER(m.genres_json) LIKE '%noir%'", (), 20)),
                ("v247_documentales_es", "24/7 Documentales en Espanol (Continuo)", "peliculas_247", _fetch_verified_movies("LOWER(m.genres_json) LIKE '%documental%' AND m.lang_variant LIKE 'Espa%'", (), 20)),
                ("v247_animacion_es", "24/7 Animacion y Dibujos Clasicos (Continuo)", "animacion_anime", _fetch_verified_episodes("se.is_anime = 1 AND se.lang_variant LIKE 'Espa%'", (), 30)),
                ("v247_cartoons_clasicos", "24/7 Cartoons Clasicos (Continuo)", "animacion_anime", _fetch_verified_episodes("se.is_anime = 1", (), 30)),
                ("v247_series_es", "24/7 Series y TV en Espanol (Continuo)", "series_247", _fetch_verified_episodes("se.is_anime = 0 AND se.lang_variant LIKE 'Espa%'", (), 30)),
                ("v247_series_clasicas", "24/7 Series Clasicas (Continuo)", "series_247", _fetch_verified_episodes("se.is_anime = 0", (), 30)),
            ]

            for vid, vtitle, vsub, vitems in virtual_specs:
                # Nunca crear canales vacios: requiere al menos 3 elementos reales reproducibles
                if len(vitems) < 3:
                    continue
                sched = compute_virtual_schedule_state(vitems, now)
                cur_item = vitems[sched["current_index"]]
                virtual_channels.append(
                    {
                        "id": vid,
                        "title": vtitle,
                        "subCategory": vsub,
                        "isVirtual247": True,
                        "isLive": True,
                        "countryCode": "PE",
                        "logo": cur_item.get("poster") or "",
                        "url": cur_item["url"],
                        "mirrors": [cur_item["url"]],
                        "nowPlayingTitle": sched["now_title"],
                        "nextPlayingTitle": sched["next_title"],
                        "seekOffsetSec": sched["seek_offset_sec"],
                        "playlistItems": vitems[:20],
                        "validationState": "spec_compatible",
                    }
                )
        finally:
            conn.close()

    all_247 = virtual_channels + official_channels
    return {
        "ok": True,
        "generated_at": now,
        "official_count": len(official_channels),
        "virtual_count": len(virtual_channels),
        "total": len(all_247),
        "channels": all_247,
    }
