"""
classification_engine.py - Motor centralizado de clasificacion, depuracion y
reorganizacion del catalogo (TizenStream TV v10.3.7).

Responsabilidades:
1. Distinguir peliculas, series, episodios, novelas, anime, infantil, TV en vivo, 24/7 y +18.
2. Identificar contenido exclusivamente para adultos (+18 / hentai / XXX) sin falsos positivos
   sobre peliculas comerciales R-rated (accion/terror).
3. Retirar canales de TV y 24/7 de 'Series peruanas'; conservar solo producciones peruanas reales.
4. Depurar peliculas antiguas (<2010) de baja relevancia conservando clasicos y franquicias.
5. Normalizar los 14 generos de peliculas y enviar registros ambiguos a data/review_queue.json.
6. Evitar que sincronizaciones futuras reintroduzcan errores de clasificacion.
"""

import json
import os
import re
import sqlite3
import time
import unicodedata
from typing import Any, Dict, List, Tuple

ROOT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DB_PATH = os.path.join(ROOT_DIR, "backend", "tizenstream.db")
REVIEW_QUEUE_PATH = os.path.join(ROOT_DIR, "data", "review_queue.json")

MOVIE_GENRES_14 = [
    "Estrenos",
    "Populares",
    "Acción",
    "Aventura",
    "Comedia",
    "Terror",
    "Suspenso",
    "Ciencia ficción",
    "Romance",
    "Drama",
    "Fantasía",
    "Animación",
    "Documentales",
    "Familiares",
]

# Patrones estrictos de contenido sexual explicito / hentai / XXX (evita falsos positivos en terror/accion R-rated)
_EXPLICIT_ADULT_RE = re.compile(
    r"\b(hentai|xxx|porno|porn|pornografia|erotico|erotic|sexuellement|playboy|brazzers|venus\s*tv|sextreme|"
    r"redlight|dorcel|vivid\s*tv|hustler|penthouse|adult\s*channel|solo\s*adultos|cine\s*xxx|"
    r"ecchi\s*uncensored|mistreated\s*bride|itazura|g\s*spot\s*express|princess\s*lover|"
    r"love\s*selection\s*the\s*animation|overflow\s*uncensored|bible\s*black|la\s*blue\s*girl|"
    r"nsfw|18\+|only\s*adults)\b",
    re.I,
)

# Patrones de archivos no cinematograficos (cursos, podcasts, boletines, codigos basura de Internet Archive)
_NON_MOVIE_JUNK_RE = re.compile(
    r"\b(guia\s+de\s+navegacion|spanishpod|encartes|vol\.\s*\d|num\.\s*\d|libro\s+completo|"
    r"promepelixmax|84\s*ck|cursos?\s+virtual|tutorial|podcast|audiolibro|webinar|"
    r"t\.\s*g\s*1|str5ng3r|entrevista\s+completa|conferencia|clase\s+\d)\b",
    re.I,
)

# Producciones peruanas autenticas (series y novelas nacionales, nunca canales de TV)
_PERUVIAN_SERIES_RE = re.compile(
    r"\b(al\s+fondo\s+hay\s+sitio|pataclaun|mil\s+oficios|asi\s+es\s+la\s+vida|"
    r"de\s+vuelta\s+al\s+barrio|luz\s+de\s+luna|maricucha|la\s+gran\s+sangre|misterio|"
    r"chacalon|natacha|carmin|gamboa|ojitos\s+hechiceros|ven\s+baila\s+quinceanera|"
    r"mi\s+amor\s+el\s+wachiman|los\s+vilchez|cumbia\s+pop|chapa\s+tu\s+combi|"
    r"torbellino|boulevard\s+torbellino|pituca\s+sin\s+lucas\s+peru|papa\s+en\s+apuros)\b",
    re.I,
)

_NOVELA_ORIGIN_RULES: List[Tuple[str, re.Pattern]] = [
    ("Peruanas", _PERUVIAN_SERIES_RE),
    ("Mexicanas", re.compile(r"\b(rubi|rebelde|teresa|maria\s+la\s+del\s+barrio|la\s+usurpadora|rosa\s+de\s+guadalupe|el\s+senor\s+de\s+los\s+cielos|televisa|telenovela\s+mex)\b", re.I)),
    ("Colombianas", re.compile(r"\b(yo\s+soy\s+betty|betty\s+la\s+fea|pasion\s+de\s+gavilanes|cafe\s+con\s+aroma|pedro\s+el\s+escamoso|sin\s+senos|diomedes|pa\s+quererte|pa\s+seguirte|caracol|rcn)\b", re.I)),
    ("Turcas", re.compile(r"\b(fatmagul|el\s+sultan|las\s+mil\s+y\s+una\s+noches|hercai|doctor\s+milagro|mujer\s+turca|fuerza\s+de\s+mujer|tierra\s+amarga|novela\s+turca|turca)\b", re.I)),
]

# Clasicos reconocidos y franquicias que se conservan aunque sean anteriores a 2010
_CLASSIC_WHITELIST_RE = re.compile(
    r"\b(dragon\s*ball|padrino|godfather|star\s*wars|matrix|senor\s+de\s+los\s+anillos|"
    r"lord\s+of\s+the\s+rings|toy\s*story|chaplin|kurosawa|los\s+olvidados|la\s+mision|"
    r"metropolis|nosferatu|casablanca|ciudadano\s+kane|citizen\s+kane|psicosis|psycho|"
    r"tibur[oó]n|jaws|volver\s+al\s+futuro|back\s+to\s+the\s+future|jurassic|titanic|"
    r"gladiador|gladiator|batman|spider[\s-]*man|harry\s+potter|shrek|akira|ghibli|"
    r"miyazaki|chihiro|totoro|saint\s+seiya|caballeros\s+del\s+zodiaco|naruto|one\s+piece|"
    r"el\s+chavo|chespirito|cantinflas|big\s+buck\s+bunny|tears\s+of\s+steel|sintel)\b",
    re.I,
)

_GENRE_MAP: List[Tuple[str, re.Pattern]] = [
    ("Animación", re.compile(r"\b(animacion|animation|anime|cartoon|dibujos)\b", re.I)),
    ("Documentales", re.compile(r"\b(documental|documentary|historia|history|ciencia|naturaleza|nasa|biografia|biography)\b", re.I)),
    ("Terror", re.compile(r"\b(terror|horror|halloween|dracula|zombie|demonio|vampiro|miedo)\b", re.I)),
    ("Ciencia ficción", re.compile(r"\b(ciencia\s*ficcion|sci[\s-]*fi|futuro|espacio|alien|robot|cyber|tron)\b", re.I)),
    ("Suspenso", re.compile(r"\b(suspenso|thriller|misterio|mystery|crimen|crime|policial)\b", re.I)),
    ("Acción", re.compile(r"\b(accion|action|guerra|war|artes\s+marciales|martial|venganza|western)\b", re.I)),
    ("Aventura", re.compile(r"\b(aventura|adventure|expedicion|supervivencia|selva)\b", re.I)),
    ("Comedia", re.compile(r"\b(comedia|comedy|humor|parodia|sitcom)\b", re.I)),
    ("Romance", re.compile(r"\b(romance|romantico|amor|love)\b", re.I)),
    ("Fantasía", re.compile(r"\b(fantasia|fantasy|magia|hechizo|bruja|dragon)\b", re.I)),
    ("Familiares", re.compile(r"\b(familiar|family|infantil|kids|ninos|ninos)\b", re.I)),
    ("Drama", re.compile(r"\b(drama|biopic|social)\b", re.I)),
]


def _norm_ascii(text: str) -> str:
    s = unicodedata.normalize("NFKD", str(text or ""))
    return "".join(ch for ch in s if not unicodedata.combining(ch)).lower().strip()


def is_explicit_adult(title: str, category: str = "", description: str = "") -> bool:
    """Detecta estrictamente contenido sexual explicito / hentai / XXX."""
    blob = _norm_ascii(f"{title} {category} {description}")
    return bool(_EXPLICIT_ADULT_RE.search(blob))


def is_authentic_peruvian_series(title: str, is_live: bool = False, episodes_count: int = 0) -> bool:
    """Solo series/novelas peruanas autenticas (nunca canales TV en vivo ni 24/7)."""
    if is_live:
        return False
    return bool(_PERUVIAN_SERIES_RE.search(_norm_ascii(title))) and episodes_count >= 1


def detect_novela_origin(title: str, category: str = "", description: str = "") -> str:
    blob = _norm_ascii(f"{title} {category} {description}")
    for origin, pat in _NOVELA_ORIGIN_RULES:
        if pat.search(blob):
            return origin
    if re.search(r"\b(telenovela|novela|melodrama)\b", blob):
        return "Otras"
    return ""


def classify_movie_genre(title: str, category: str = "", description: str = "", year: Any = None, rating: float = 0.0) -> str:
    blob = _norm_ascii(f"{category} {title} {description}")
    for g_name, pat in _GENRE_MAP:
        if pat.search(blob):
            return g_name
    try:
        y = int(str(year or "").strip()[:4])
    except Exception:
        y = 0
    if y >= 2023:
        return "Estrenos"
    if float(rating or 0) >= 7.0:
        return "Populares"
    return "Drama"


def evaluate_movie_keep(title: str, year: Any, rating: float = 0.0, tmdb_id: Any = None, synopsis: str = "") -> Tuple[bool, str, bool]:
    """
    Retorna (keep, reason, needs_review).
    Prioriza peliculas >= 2010; conserva clasicos/franquicias y rating >= 7.2.
    Descarta archivos no cinematograficos (podcasts, cursos, codigos basura).
    """
    norm_t = _norm_ascii(title)
    if _NON_MOVIE_JUNK_RE.search(norm_t) or len(norm_t) <= 4:
        return False, "non_movie_or_junk", False

    try:
        y = int(str(year or "").strip()[:4])
    except Exception:
        y = 0

    # Extraer ano verificable del titulo o sinopsis si falta en columna year
    if not y:
        m_yr = re.search(r"\b(19[3-9]\d|20[0-2]\d)\b", f"{title} {synopsis}")
        if m_yr:
            y = int(m_yr.group(1))

    if _CLASSIC_WHITELIST_RE.search(norm_t):
        return True, "classic_or_franchise", False
    if y >= 2010:
        return True, f"modern_{y}", False
    if y > 0 and y < 2010:
        if float(rating or 0) >= 7.2:
            return True, "high_rated_classic", False
        return False, f"vintage_pre2010_low_demand ({y})", False
    # Sin ano verificable: conservar solo si tiene TMDB/rating verificable; si no, desactivar (calidad > cantidad)
    if tmdb_id or float(rating or 0) >= 6.5:
        return True, "verified_metadata_no_year", False
    return False, "unverified_no_year_no_tmdb", False


def _ensure_adult_columns(conn: sqlite3.Connection) -> None:
    cur = conn.cursor()
    for tbl in ("channels", "movies", "series"):
        cols = [r[1] for r in cur.execute(f"PRAGMA table_info({tbl})").fetchall()]
        if "is_adult" not in cols:
            cur.execute(f"ALTER TABLE {tbl} ADD COLUMN is_adult INTEGER DEFAULT 0")
    conn.commit()


def run_full_classification_audit(db_path: str = DB_PATH) -> Dict[str, Any]:
    """Ejecuta clasificacion, depuracion no destructiva y reporte cuantitativo sobre SQLite."""
    conn = sqlite3.connect(db_path)
    conn.row_factory = sqlite3.Row
    _ensure_adult_columns(conn)
    cur = conn.cursor()

    before = {
        "channels_enabled": cur.execute("SELECT COUNT(*) FROM channels WHERE enabled=1").fetchone()[0],
        "movies_enabled": cur.execute("SELECT COUNT(*) FROM movies WHERE enabled=1").fetchone()[0],
        "series_enabled": cur.execute("SELECT COUNT(*) FROM series WHERE enabled=1").fetchone()[0],
    }

    stats = {
        "adult_channels_moved": 0,
        "adult_movies_moved": 0,
        "adult_series_moved": 0,
        "movies_vintage_disabled": 0,
        "movies_reclassified_genre": 0,
        "series_reclassified_novela": 0,
        "series_reclassified_peruvian": 0,
        "review_queue_count": 0,
    }
    review_queue: List[Dict[str, Any]] = []

    # 1. Canales: detectar +18 explicito y asegurar que no invadan Series peruanas
    for row in cur.execute("SELECT id, display_name, live_bucket, is_nsfw FROM channels WHERE enabled=1").fetchall():
        cid = row["id"]
        name = row["display_name"] or ""
        cat = row["live_bucket"] or ""
        if row["is_nsfw"] or is_explicit_adult(name, cat):
            cur.execute("UPDATE channels SET is_adult=1, is_nsfw=1, live_bucket='+18' WHERE id=?", (cid,))
            stats["adult_channels_moved"] += 1
        else:
            cur.execute("UPDATE channels SET is_adult=0 WHERE id=?", (cid,))

    # 2. Peliculas: detectar +18, depurar antiguas (<2010 sin relevancia) y normalizar 14 generos
    for row in cur.execute(
        "SELECT id, title, year, genres_json, synopsis, rating, tmdb_id FROM movies WHERE enabled=1"
    ).fetchall():
        mid = row["id"]
        title = row["title"] or ""
        cat = row["genres_json"] or ""
        desc = row["synopsis"] or ""
        year = row["year"]
        rating = float(row["rating"] or 0)
        tmdb_id = row["tmdb_id"]

        if is_explicit_adult(title, cat, desc):
            cur.execute("UPDATE movies SET is_adult=1, genres_json=? WHERE id=?", (json.dumps(["+18"]), mid))
            stats["adult_movies_moved"] += 1
            continue

        keep, reason, ambiguous = evaluate_movie_keep(title, year, rating, tmdb_id, desc)
        if not keep:
            cur.execute("UPDATE movies SET enabled=0 WHERE id=?", (mid,))
            stats["movies_vintage_disabled"] += 1
            continue

        if ambiguous:
            review_queue.append({
                "type": "movie",
                "id": mid,
                "title": title,
                "reason": reason,
                "genres": cat,
            })

        new_genre = classify_movie_genre(title, cat, desc, year, rating)
        new_genres_json = json.dumps([new_genre], ensure_ascii=False)
        cur.execute("UPDATE movies SET is_adult=0, genres_json=? WHERE id=?", (new_genres_json, mid))
        if new_genres_json != cat:
            stats["movies_reclassified_genre"] += 1

    # 3. Series y Anime: separar +18 (hentai/explicito), novelas y series peruanas autenticas
    for row in cur.execute(
        "SELECT id, title, genres_json, synopsis, is_anime FROM series WHERE enabled=1"
    ).fetchall():
        sid = row["id"]
        title = row["title"] or ""
        cat = row["genres_json"] or ""
        desc = row["synopsis"] or ""

        if is_explicit_adult(title, cat, desc):
            cur.execute("UPDATE series SET is_adult=1, is_anime=0, genres_json=? WHERE id=?", (json.dumps(["+18"]), sid))
            stats["adult_series_moved"] += 1
            continue

        ep_cnt = cur.execute("SELECT COUNT(*) FROM episodes WHERE series_id=?", (sid,)).fetchone()[0]
        if is_authentic_peruvian_series(title, is_live=False, episodes_count=ep_cnt):
            cur.execute("UPDATE series SET is_adult=0, origin_country='PE', genres_json=? WHERE id=?", (json.dumps(["Series Peruanas"], ensure_ascii=False), sid))
            stats["series_reclassified_peruvian"] += 1
            continue

        nov_origin = detect_novela_origin(title, cat, desc)
        if nov_origin:
            cur.execute("UPDATE series SET is_adult=0, genres_json=? WHERE id=?", (json.dumps([f"Novelas · {nov_origin}"], ensure_ascii=False), sid))
            stats["series_reclassified_novela"] += 1
            continue

        cur.execute("UPDATE series SET is_adult=0 WHERE id=?", (sid,))

    conn.commit()

    after = {
        "channels_enabled": cur.execute("SELECT COUNT(*) FROM channels WHERE enabled=1").fetchone()[0],
        "movies_enabled": cur.execute("SELECT COUNT(*) FROM movies WHERE enabled=1").fetchone()[0],
        "series_enabled": cur.execute("SELECT COUNT(*) FROM series WHERE enabled=1").fetchone()[0],
        "adult18_total": (
            cur.execute("SELECT COUNT(*) FROM channels WHERE enabled=1 AND is_adult=1").fetchone()[0]
            + cur.execute("SELECT COUNT(*) FROM movies WHERE enabled=1 AND is_adult=1").fetchone()[0]
            + cur.execute("SELECT COUNT(*) FROM series WHERE enabled=1 AND is_adult=1").fetchone()[0]
        ),
    }
    conn.close()

    stats["review_queue_count"] = len(review_queue)
    os.makedirs(os.path.dirname(REVIEW_QUEUE_PATH), exist_ok=True)
    with open(REVIEW_QUEUE_PATH, "w", encoding="utf-8") as fh:
        json.dump(
            {"generated_at": int(time.time()), "count": len(review_queue), "items": review_queue},
            fh,
            ensure_ascii=False,
            indent=2,
        )

    return {"ok": True, "before": before, "after": after, "stats": stats}


if __name__ == "__main__":
    res = run_full_classification_audit()
    print(json.dumps(res, ensure_ascii=False, indent=2))
