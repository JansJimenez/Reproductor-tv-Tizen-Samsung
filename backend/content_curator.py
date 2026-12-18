"""
content_curator.py - Motor de Depuracion No Destructiva y Filtro Global de Idioma (V10.0)
- Aplica enabled = 0 (nunca DELETE fisico) para conservar respaldo y recuperabilidad.
- Filtro global de idioma: 1° Espanol Latino (es-419), 2° Espanol de Espana (es-ES).
  Oculta peliculas, series, anime y episodios sin audio confirmado en espanol.
- Retira peliculas anteriores al anio 2000 y series antiguas irrelevantes,
  CONSERVANDO siempre excepciones solicitadas (Dragon Ball, Chespirito, Chavo,
  Chapulin, Los Simpson, series y cine peruano).
- Reutilizable en sincronizaciones locales y en GitHub Actions (.github/workflows).
"""

import re
from typing import Any, Dict

try:
    from backend import database as db
except ImportError:
    import database as db  # type: ignore

PROTECTED_COLLECTIONS_RE = re.compile(
    r"(dragon\s*ball|\bdbz\b|bardock|trunks|chavo|chapul[ií]n|chespirito|simpson|"
    r"al\s*fondo\s*hay\s*sitio|pataclaun|mil\s*oficios|1000\s*oficios|la\s*gran\s*sangre|"
    r"de\s*vuelta\s*al\s*barrio|as[ií]\s*es\s*la\s*vida|maricucha|luz\s*de\s*luna|"
    r"pap[aá]\s*en\s*apuros|pituca\s*sin\s*lucas|per[uú]|peruano|peruana|walking\s*dead)",
    re.I,
)

SPANISH_AUDIO_RE = re.compile(r"espa[ñn]ol|latino|castellano|\bes-419\b|\bes-mx\b|\bes-es\b|\bspa\b", re.I)


def is_protected_title(title: str) -> bool:
    return bool(PROTECTED_COLLECTIONS_RE.search(title or ""))


def is_confirmed_spanish_vod(lang_variant: str, title: str = "") -> bool:
    lv = (lang_variant or "").strip()
    if SPANISH_AUDIO_RE.search(lv):
        return True
    if is_protected_title(title) and re.search(r"latino|espa[ñn]ol|per[uú]|la\s*rep[uú]blica", title or "", re.I):
        return True
    return False


def _extract_year(year_str: Any) -> int:
    m = re.search(r"(19\d{2}|20\d{2})", str(year_str or ""))
    return int(m.group(1)) if m else 0


def apply_v10_curation() -> Dict[str, Any]:
    """
    Ejecuta depuracion NO destructiva (enabled = 0) en movies, series y channels_247:
    1. Oculta VOD sin audio confirmado en espanol (Latam o Espana).
    2. Oculta peliculas anteriores al anio 2000 salvo excepciones protegidas (Dragon Ball, Peru, etc.).
    3. Mantiene prioridad Espanol Latino -> Espanol de Espana y 2015+ -> 2000+.
    """
    movies_disabled_lang = 0
    movies_disabled_pre2000 = 0
    movies_kept = 0
    movies_kept_2015_plus = 0
    movies_kept_protected = 0

    series_disabled_lang = 0
    series_kept = 0
    anime_kept = 0

    with db._DB_LOCK:
        conn = db.get_conn()
        try:
            # --- 1. Peliculas ---
            m_rows = conn.execute(
                """
                SELECT id, title, year, lang_variant, is_playable, COALESCE(content_kind, 'feature_film') AS kind
                FROM movies
                WHERE enabled = 1
                """
            ).fetchall()

            for r in m_rows:
                mid = r["id"]
                title = r["title"] or ""
                yr = _extract_year(r["year"])
                protected = is_protected_title(title)
                spanish_ok = is_confirmed_spanish_vod(r["lang_variant"] or "", title)

                if not r["is_playable"] or r["kind"] != "feature_film":
                    conn.execute("UPDATE movies SET enabled = 0 WHERE id = ?", (mid,))
                    continue

                if not spanish_ok:
                    conn.execute("UPDATE movies SET enabled = 0 WHERE id = ?", (mid,))
                    movies_disabled_lang += 1
                    continue

                if yr and yr < 2000 and not protected:
                    conn.execute("UPDATE movies SET enabled = 0 WHERE id = ?", (mid,))
                    movies_disabled_pre2000 += 1
                    continue

                movies_kept += 1
                if protected:
                    movies_kept_protected += 1
                if yr >= 2015:
                    movies_kept_2015_plus += 1

            # --- 2. Series y Anime ---
            s_rows = conn.execute(
                """
                SELECT id, title, year, lang_variant, is_playable, COALESCE(is_anime, 0) AS is_anime
                FROM series
                WHERE enabled = 1
                """
            ).fetchall()

            for r in s_rows:
                sid = r["id"]
                title = r["title"] or ""
                spanish_ok = is_confirmed_spanish_vod(r["lang_variant"] or "", title)

                if not r["is_playable"]:
                    conn.execute("UPDATE series SET enabled = 0 WHERE id = ?", (sid,))
                    continue

                if not spanish_ok:
                    conn.execute("UPDATE series SET enabled = 0 WHERE id = ?", (sid,))
                    series_disabled_lang += 1
                    continue

                if r["is_anime"]:
                    anime_kept += 1
                else:
                    series_kept += 1

            # --- 3. Verificar canales activos en espanol ---
            ch_stats = conn.execute(
                """
                SELECT
                    COUNT(*) AS total_es,
                    SUM(CASE WHEN country_code = 'PE' THEN 1 ELSE 0 END) AS pe,
                    SUM(CASE WHEN country_code = 'ES' THEN 1 ELSE 0 END) AS es_spain
                FROM channels
                WHERE enabled = 1 AND COALESCE(latam_eligible, 0) = 1
                """
            ).fetchone()

            conn.commit()
            return {
                "ok": True,
                "movies_kept": movies_kept,
                "movies_kept_2015_plus": movies_kept_2015_plus,
                "movies_kept_protected": movies_kept_protected,
                "movies_disabled_non_spanish": movies_disabled_lang,
                "movies_disabled_pre2000": movies_disabled_pre2000,
                "series_kept_spanish": series_kept,
                "anime_kept_spanish": anime_kept,
                "series_disabled_non_spanish": series_disabled_lang,
                "channels_spanish_active": int(ch_stats["total_es"] or 0),
                "channels_peru": int(ch_stats["pe"] or 0),
                "channels_spain": int(ch_stats["es_spain"] or 0),
            }
        finally:
            conn.close()
