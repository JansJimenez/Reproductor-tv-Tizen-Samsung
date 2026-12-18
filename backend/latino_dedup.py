"""
latino_dedup.py - Filtro Obligatorio de Espanol Latino y Motor Avanzado de Deduplicacion (V8.0)
- Clasifica canales estrictamente por audio en Espanol Latino (excluyendo ingles, portugues,
  frances, italiano, aleman, castellano de Espana exclusivo e idiomas indeterminados).
- No borra registros inciertos: los mantiene en SQLite con latam_eligible=0 para revision.
- Deduplica canales repetidos entre paises y proveedores usando nombre normalizado, marca,
  tvg_id (EPG), URL y logotipo, consolidando TODAS sus URLs autorizadas como espejos
  (mirrors) en un unico registro canonico con prioridad Peru #1 -> Latinoamerica -> Latino.
- Conserva canales regionales con programacion realmente distinta (ej. Lima, Cusco, Arequipa).
- Asigna categoria definitiva (peru, latam, deportes, noticias, cine, series, entretenimiento,
  documentales, infantil, anime, musica, cultura, religion, 247).
"""

import json
import re
import time
import unicodedata
from typing import Any, Dict, List, Tuple

try:
    from backend import database as db
except ImportError:
    import database as db  # type: ignore

LATAM_SPANISH_COUNTRIES = {
    "PE", "MX", "AR", "CO", "CL", "EC", "BO", "VE", "UY", "PY",
    "CR", "PA", "DO", "GT", "HN", "NI", "SV", "CU", "PR",
}

EXCLUDED_NON_LATINO_COUNTRIES = {
    "BR", "PT", "FR", "IT", "DE", "GB", "UK", "AU", "NZ", "IE",
    "JP", "KR", "CN", "TW", "IN", "RU", "PL", "NL", "BE", "CH",
    "AT", "SE", "NO", "DK", "FI", "TR", "GR", "RO", "CZ", "HU",
    "UA", "IL", "AE", "SA", "EG", "ZA", "PH", "ID", "VN", "TH",
}

SPAIN_CASTELLANO_RE = re.compile(
    r"\b(espana|españa|castellano|rtve|tve\s*1|la\s*1\b|la\s*2\b|antena\s*3|telecinco|la\s*sexta|cuatro\b|"
    r"tv3\b|3/24|etb\s*[1234]|tvg\b|canal\s*sur|telemadrid|a\s*punt|aragon\s*tv|cmmedia|cyltv|ib3|rtpa|"
    r"canarias\s*tv|7rm|catalunya|euskadi|galicia|madrid|barcelona|andalucia|valencia|tdtchannels|"
    r"movistar\s*esp|dazn\s*esp|gol\s*play|atreseries\s*esp|neox|nova\b|mega\s*esp|divinity|fdf|boing\s*esp|clan\s*tve)\b",
    re.I,
)

NON_SPANISH_TITLE_RE = re.compile(
    r"\b(english|uk\b|usa\b|u\.s\.|british|bbc\b|itv\b|sky\s*news|cbs\b|nbc\b|abc\s*news|fox\s*news|"
    r"portugues|brasil|brazil|globo\b|sbt\b|record\s*tv|band\b|francais|france\s*\d|tf1|m6\b|bfm|"
    r"italiano|rai\s*\d|mediaset|deutsch|ard\b|zdf\b|rtl\b|prosieben|japanese|nhk\b|korean|kbs\b|mbc\b|sbs\b|"
    r"arabic|hindi|russian|turkish|polish|dutch|swedish|greek|chinese|cctv\b|cgtn\b|al\s*jazeera\s*eng|dw\s*english|france\s*24\s*eng)\b",
    re.I,
)

EXPLICIT_LATINO_RE = re.compile(
    r"\b(latino|latam|latinoamerica|hispano|panregional|peru|perú|mexico|méxico|argentina|colombia|"
    r"chile|ecuador|bolivia|venezuela|uruguay|paraguay|en\s*espanol|en\s*español|espanol\s*latino|"
    r"telemundo|univision|unimas|galavision|estrella\s*tv|cnn\s*en\s*espanol|espn\s*sur|espn\s*norte|"
    r"espn\s*deportes|fox\s*deportes|tudn|tyc\s*sports|win\s*sports|gol\s*peru|liga\s*1\s*max|l1\s*max|"
    r"movistar\s*deportes|tv\s*peru|latina\b|america\s*tv|panamericana|atv\b|willax|exitosa|rpp\b|"
    r"canal\s*n\b|pluto\s*tv\s*(latam|mx|ar|cl|co|pe|es\s*lat)|dw\s*espanol|rt\s*en\s*espanol|france\s*24\s*espanol)\b",
    re.I,
)

REGIONAL_DISTINCT_RE = re.compile(
    r"\b(lima|cusco|cuzco|arequipa|trujillo|piura|chiclayo|iquitos|tacna|puno|huancayo|ayacucho|"
    r"cajamarca|loreto|junin|ucayali|tarapoto|chimbote|ica\b|moquegua|tumbes|ancash|lambayeque|"
    r"huanuco|pasco|apurimac|amazonas|madre\s*de\s*dios|san\s*martin|huancavelica|"
    r"monterrey|guadalajara|veracruz|yucatan|puebla|jalisco|cordoba|mendoza|rosario|tucuman|medellin|cali|barranquilla|valparaiso)\b",
    re.I,
)

BRAND_CLEAN_RE = re.compile(
    r"\s*[\(\[][^\)\]]*[\)\]]\s*|"
    r"\b(uhd|4k|fhd|full\s*hd|hd|sd|1080p|720p|480p|360p|576i|hevc|h265|h264|live|en\s*vivo|"
    r"backup|respaldo|alt|opcion\s*\d+|opt\s*\d+|feed\s*\d+|server\s*\d+|srv\s*\d+|"
    r"geo-?blocked|not\s*24/7|latam|latino|panregional|sur|norte|centro|hd\d?)\b",
    re.I,
)


def _strip_accents(text: str) -> str:
    nfkd = unicodedata.normalize("NFKD", text or "")
    return "".join(ch for ch in nfkd if not unicodedata.combining(ch))


def normalize_brand_key(display_name: str, tvg_id: str = "") -> str:
    """Genera una clave de marca televisiva para detectar canales repetidos entre proveedores/paises."""
    s = _strip_accents(display_name or "").lower()
    s = BRAND_CLEAN_RE.sub(" ", s)
    # Quitar prefijos/sufijos de pais cuando no es un canal regional distinto
    if not REGIONAL_DISTINCT_RE.search(s):
        s = re.sub(r"\b(pe|mx|ar|co|cl|ec|bo|ve|uy|py|us|int|peru|mexico|argentina|colombia|chile|ecuador)\b", " ", s)
    s = re.sub(r"[^a-z0-9]+", " ", s).strip()
    if len(s) >= 3:
        return s
    # Respaldo con tvg_id sin sufijo .pe/.mx/.us
    if tvg_id:
        tid = re.sub(r"\.[a-z]{2,3}(@.*)?$", "", _strip_accents(tvg_id).lower())
        tid = re.sub(r"[^a-z0-9]+", " ", tid).strip()
        if len(tid) >= 3:
            return tid
    return re.sub(r"[^a-z0-9]+", "", _strip_accents(display_name or "").lower())


def classify_latino_audio(ch: Dict[str, Any], streams: List[Dict[str, Any]]) -> Tuple[bool, str]:
    """
    Filtro global de idioma en Espanol (V10.0):
    1. Espanol Latino (es-419): Peru #1 -> Latinoamerica -> Centroamerica -> DO -> US en espanol.
    2. Espanol de Espana (es-ES): TDTChannels / IPTV-ORG ES / RTVE.
    3. Excluye ingles, portugues, frances, italiano, aleman y otros idiomas sin audio en espanol.
    """
    name = str(ch.get("display_name") or "")
    country = str(ch.get("country_code") or "").upper()
    lang = str(ch.get("language_code") or "").lower()
    prov = str(ch.get("source_provider_id") or "").lower()
    tvg = str(ch.get("tvg_id") or "").lower()
    urls_blob = " ".join(str(s.get("url") or "") for s in streams).lower()
    stream_langs = " ".join(str(s.get("language") or "") for s in streams).lower()
    combined = f"{name} {tvg}".strip()

    # 1. Rechazar idiomas no espanoles explicitos
    if lang in ("eng", "en", "por", "pt", "fra", "fr", "ita", "it", "deu", "de", "jpn", "ja", "kor", "ko", "rus", "ara", "zho", "hin", "tur", "pol", "nld"):
        if not EXPLICIT_LATINO_RE.search(combined) and not SPAIN_CASTELLANO_RE.search(combined):
            return False, f"other_{lang}"

    if country in EXCLUDED_NON_LATINO_COUNTRIES:
        if not EXPLICIT_LATINO_RE.search(combined):
            return False, f"country_{country.lower()}"

    if NON_SPANISH_TITLE_RE.search(combined) and not EXPLICIT_LATINO_RE.search(combined) and not SPAIN_CASTELLANO_RE.search(combined):
        return False, "non_spanish_title"

    # 2. Prioridad 2: Espanol de Espana (es-ES) — TDTChannels / IPTV-ORG ES / RTVE
    if country == "ES" or ".es" in tvg or "tdtchannels" in prov or SPAIN_CASTELLANO_RE.search(combined):
        if re.search(r"\b(latam|latino|america\s*latina|peru|mexico|argentina|colombia)\b", combined, re.I):
            return True, "es-419"
        if NON_SPANISH_TITLE_RE.search(name):
            return False, "non_spanish_in_es"
        return True, "es-ES"

    # 3. Listas FAST internacionales: solo si hay evidencia de audio en espanol
    if any(tok in prov for tok in ("buddy-pluto", "buddy-samsung", "buddy-plex")):
        if country in LATAM_SPANISH_COUNTRIES or EXPLICIT_LATINO_RE.search(combined) or any(x in urls_blob for x in ("/es/", "latam", "_es_", "-es-")):
            return True, "es-419"
        return False, "fast_non_spanish"

    # 4. Prioridad 1: Paises hispanohablantes de Latinoamerica, Centroamerica y Rep. Dominicana (Peru #1)
    if country in LATAM_SPANISH_COUNTRIES:
        if NON_SPANISH_TITLE_RE.search(name):
            return False, "non_spanish_in_latam"
        return True, "es-419"

    # 5. Canales de EE.UU. / Internacionales con programacion confirmada en espanol
    if country in ("US", "INT", "CA", "") and (EXPLICIT_LATINO_RE.search(combined) or lang in ("spa", "es")):
        if NON_SPANISH_TITLE_RE.search(name) and not EXPLICIT_LATINO_RE.search(combined):
            return False, "non_spanish_us"
        return True, "es-419"

    # 6. Si tiene etiqueta spa pero pais desconocido/indeterminado
    if lang in ("spa", "es"):
        if any(dom in urls_blob for dom in (".pe/", ".mx/", ".ar/", ".co/", ".cl/", ".ec/", ".uy/", ".bo/", ".py/", ".es/", "iblups", "rudo.video", "latam", "latino")) or "latino" in stream_langs:
            return True, "es-419"
        return False, "spa_unconfirmed_region"

    # 7. Idioma indeterminado -> excluir de UI principal (se conserva en DB con latam_eligible=0)
    return False, "undetermined"


def classify_live_bucket(ch: Dict[str, Any]) -> str:
    """Clasifica cada canal en una de las categorias definitivas de TV en Vivo."""
    name = _strip_accents(str(ch.get("display_name") or "")).lower()
    cat = _strip_accents(str(ch.get("category_id") or "")).lower()
    blob = f"{name} {cat}"

    if ch.get("is_247") or re.search(r"\b(24/7|24x7|24h|maraton|chavo|chespirito|chapulin|simpson|dragon\s*ball)\b", blob):
        return "247"
    if re.search(r"\b(futbol|soccer|deport|sport|espn|tudn|tyc|gol\b|liga\s*1|l1\s*max|win\s*sports|tnt\s*sports|fox\s*sports|beinsports|tenis|boxeo|motor|nba)\b", blob):
        return "deportes"
    if re.search(r"\b(notic|news|informativ|24\s*horas|canal\s*n|rpp|exitosa|cnn|tn\b|c5n|a24|milenio|forotv|ntn24|telesur|dw\s*espanol|rt\s*en\s*espanol|france\s*24)\b", blob):
        return "noticias"
    if re.search(r"\b(anime|crunchy|dragon\s*ball|naruto|one\s*piece|pokemon|digimon|saint\s*seiya|caballeros|animax|bitme)\b", blob):
        return "anime"
    if re.search(r"\b(infantil|kids|ninos|dibujos|cartoon|disney|nick|discovery\s*kids|paka\s*paka|ipe\b|peques|baby|toon)\b", blob):
        return "infantil"
    if re.search(r"\b(cine|pelicul|movie|cinema|film|golden|tnt\b|space\b|cinemax|studio\s*universal|multipremier|de\s*pelicula|cinecanal|amc\b|paramount)\b", blob):
        return "cine"
    if re.search(r"\b(series|novela|telenovela|tlnovelas|pasiones|warner|sony\b|axn\b|universal\s*tv|star\s*channel|fx\b|comedy\s*central)\b", blob):
        return "series"
    if re.search(r"\b(documental|documentary|history|discovery|nat\s*geo|national\s*geographic|animal\s*planet|ciencia|science|curiosity|nasa)\b", blob):
        return "documentales"
    if re.search(r"\b(music|musica|mtv|htv|vh1|telehit|bandamax|ritmoson|concert|radio\s*tv|fm\b|cumbia|salsa|rock|hits|karaoke)\b", blob):
        return "musica"
    if re.search(r"\b(religi|cristian|catolic|iglesia|ewtn|enlace|bethel|paz\s*tv|nuevo\s*tiempo|fe\b|biblia|evangel|jesus|dios|esperanza|maria\s*vision|shalom)\b", blob):
        return "religion"
    if re.search(r"\b(cultur|educa|universidad|congreso|justicia|parlamento|senado|arte|museo|tv\s*peru|canal\s*22|encuentro|tv\s*unam|senal\s*colombia)\b", blob):
        return "cultura"
    return "entretenimiento"


def ensure_v8_channel_columns() -> None:
    with db._DB_LOCK:
        conn = db.get_conn()
        try:
            cols = {r[1] for r in conn.execute("PRAGMA table_info(channels)").fetchall()}
            additions = [
                ("canonical_id", "TEXT DEFAULT ''"),
                ("channel_brand", "TEXT DEFAULT ''"),
                ("audio_lang_confirmed", "TEXT DEFAULT 'undetermined'"),
                ("latam_eligible", "INTEGER DEFAULT 0"),
                ("live_bucket", "TEXT DEFAULT 'entretenimiento'"),
            ]
            for col, cdef in additions:
                if col not in cols:
                    conn.execute(f"ALTER TABLE channels ADD COLUMN {col} {cdef}")
            conn.commit()
        finally:
            conn.close()


def run_latino_filter_and_dedup() -> Dict[str, Any]:
    """
    Ejecuta el motor completo v8.0 sobre SQLite:
    1. Filtro estricto de Espanol Latino (mantiene registros no elegibles con latam_eligible=0, sin borrarlos).
    2. Deduplicacion avanzada por marca + nombre normalizado + tvg_id + URL + region,
       consolidando espejos en el canal canonico (prioridad Peru #1 -> Latam -> Latino confirmado).
    3. Clasificacion en categorias definitivas de TV en Vivo.
    """
    t0 = time.time()
    ensure_v8_channel_columns()

    with db._DB_LOCK:
        conn = db.get_conn()
        try:
            before_enabled = conn.execute("SELECT COUNT(*) FROM channels WHERE enabled = 1").fetchone()[0]
            all_channels = [
                dict(r)
                for r in conn.execute(
                    """
                    SELECT c.*, COALESCE(co.priority_order, 99) AS c_prio
                    FROM channels c
                    LEFT JOIN countries co ON co.code = c.country_code
                    """
                ).fetchall()
            ]
            # Cargar streams por canal
            streams_by_ch: Dict[str, List[Dict[str, Any]]] = {}
            for sr in conn.execute("SELECT * FROM streams WHERE entity_type = 'channel' ORDER BY score DESC").fetchall():
                d = dict(sr)
                streams_by_ch.setdefault(d["entity_id"], []).append(d)

            latino_candidates: List[Dict[str, Any]] = []
            excluded_by_reason: Dict[str, int] = {}

            for ch in all_channels:
                cid = ch["id"]
                st_list = streams_by_ch.get(cid, [])
                is_lat, reason = classify_latino_audio(ch, st_list)
                brand = normalize_brand_key(ch["display_name"], ch.get("tvg_id") or "")
                bucket = classify_live_bucket(ch)
                ch["_brand"] = brand
                ch["_bucket"] = bucket
                ch["_streams"] = st_list
                ch["_has_verified"] = any(
                    s.get("validation_state") in ("spec_compatible", "media_validated", "samsung_tested") and s.get("status") == "active"
                    for s in st_list
                )
                ch["_best_score"] = max((float(s.get("score") or 0) for s in st_list), default=0.0)
                ch["_is_regional_distinct"] = bool(ch.get("is_regional") or REGIONAL_DISTINCT_RE.search(ch["display_name"] or ""))

                if is_lat and len(st_list) > 0:
                    latino_candidates.append(ch)
                else:
                    excluded_by_reason[reason] = excluded_by_reason.get(reason, 0) + 1
                    conn.execute(
                        "UPDATE channels SET latam_eligible = 0, audio_lang_confirmed = ?, channel_brand = ?, live_bucket = ?, enabled = 0 WHERE id = ?",
                        (reason, brand, bucket, cid),
                    )

            # Deduplicar candidatos en Espanol Latino por marca (o marca+region si es señal regional distinta)
            groups: Dict[str, List[Dict[str, Any]]] = {}
            for ch in latino_candidates:
                brand = ch["_brand"]
                if ch["_is_regional_distinct"]:
                    # Conservar regionales distintas (ej. Sol TV Trujillo vs TV Cusco)
                    reg_m = REGIONAL_DISTINCT_RE.search(ch["display_name"] or "")
                    reg_tok = _strip_accents(reg_m.group(1)).lower() if reg_m else ch["country_code"].lower()
                    gkey = f"{brand}::reg::{reg_tok}"
                else:
                    gkey = f"{brand}::brand"
                groups.setdefault(gkey, []).append(ch)

            merged_duplicates = 0
            canonical_count = 0
            mirrors_consolidated = 0

            for gkey, members in groups.items():
                # Prioridad canonica: 1) Peru (PE), 2) Validado multimedia, 3) Prioridad pais Latam, 4) Logo, 5) Mejor score
                members.sort(
                    key=lambda x: (
                        0 if x["country_code"] == "PE" else 1,
                        0 if x["_has_verified"] else 1,
                        int(x["c_prio"]),
                        0 if (x.get("logo_url") or "") else 1,
                        -float(x["_best_score"]),
                        len(x["display_name"] or ""),
                    )
                )
                winner = members[0]
                wid = winner["id"]
                canonical_count += 1

                best_logo = winner.get("logo_url") or ""
                best_tvg = winner.get("tvg_id") or ""
                for dup in members[1:]:
                    if not best_logo and dup.get("logo_url"):
                        best_logo = dup["logo_url"]
                    if not best_tvg and dup.get("tvg_id"):
                        best_tvg = dup["tvg_id"]
                    # Consolidar TODAS las fuentes autorizadas del duplicado como espejos del canal canonico
                    for st in dup["_streams"]:
                        cur = conn.execute(
                            "UPDATE OR IGNORE streams SET entity_id = ? WHERE id = ?",
                            (wid, st["id"]),
                        )
                        if cur.rowcount:
                            mirrors_consolidated += 1
                    conn.execute(
                        "UPDATE channels SET enabled = 0, latam_eligible = 0, canonical_id = ?, audio_lang_confirmed = 'es-419_merged_dup', channel_brand = ?, live_bucket = ? WHERE id = ?",
                        (wid, dup["_brand"], dup["_bucket"], dup["id"]),
                    )
                    merged_duplicates += 1

                conn.execute(
                    """
                    UPDATE channels
                    SET enabled = 1, latam_eligible = 1, canonical_id = ?, audio_lang_confirmed = ?,
                        channel_brand = ?, live_bucket = ?, logo_url = ?, tvg_id = ?
                    WHERE id = ?
                    """,
                    (wid, winner.get("_lang_tag") or ("es-ES" if winner["country_code"] == "ES" else "es-419"), winner["_brand"], winner["_bucket"], best_logo, best_tvg, wid),
                )

            # Segunda pasada: garantizar 0 URLs de stream compartidas entre canales activos distintos
            url_dups = conn.execute(
                """
                SELECT LOWER(TRIM(s.url)) AS u, COUNT(DISTINCT s.entity_id) AS cnt
                FROM streams s
                JOIN channels c ON c.id = s.entity_id
                WHERE s.entity_type = 'channel' AND c.enabled = 1 AND c.latam_eligible = 1
                GROUP BY u HAVING cnt > 1
                """
            ).fetchall()
            for ud in url_dups:
                chs = conn.execute(
                    """
                    SELECT DISTINCT c.id, c.country_code, COALESCE(co.priority_order, 99) AS c_prio, c.logo_url
                    FROM streams s
                    JOIN channels c ON c.id = s.entity_id
                    LEFT JOIN countries co ON co.code = c.country_code
                    WHERE s.entity_type = 'channel' AND LOWER(TRIM(s.url)) = ? AND c.enabled = 1
                    ORDER BY CASE WHEN c.country_code='PE' THEN 0 ELSE 1 END, c_prio ASC, CASE WHEN c.logo_url != '' THEN 0 ELSE 1 END
                    """,
                    (ud["u"],),
                ).fetchall()
                if len(chs) > 1:
                    w2 = chs[0]["id"]
                    for ex in chs[1:]:
                        conn.execute("UPDATE channels SET enabled = 0, latam_eligible = 0, canonical_id = ? WHERE id = ?", (w2, ex["id"]))
                        merged_duplicates += 1

            conn.commit()

            after_latino = conn.execute("SELECT COUNT(*) FROM channels WHERE enabled = 1 AND latam_eligible = 1").fetchone()[0]
            peru_active = conn.execute("SELECT COUNT(*) FROM channels WHERE enabled = 1 AND latam_eligible = 1 AND country_code = 'PE'").fetchone()[0]
            by_bucket = [
                dict(r)
                for r in conn.execute(
                    "SELECT live_bucket, COUNT(*) AS count FROM channels WHERE enabled = 1 AND latam_eligible = 1 GROUP BY live_bucket ORDER BY count DESC"
                ).fetchall()
            ]
            by_country = [
                dict(r)
                for r in conn.execute(
                    """
                    SELECT c.country_code, COALESCE(co.name, c.country_code) AS country_name, COUNT(*) AS count
                    FROM channels c LEFT JOIN countries co ON co.code = c.country_code
                    WHERE c.enabled = 1 AND c.latam_eligible = 1
                    GROUP BY c.country_code ORDER BY COALESCE(co.priority_order, 99) ASC, count DESC
                    """
                ).fetchall()
            ]
        finally:
            conn.close()

    dur = int((time.time() - t0) * 1000)
    res = {
        "ok": True,
        "before_enabled_channels": before_enabled,
        "after_latino_unique_channels": after_latino,
        "peru_channels": peru_active,
        "merged_duplicates": merged_duplicates,
        "mirrors_consolidated": mirrors_consolidated,
        "excluded_non_latino_by_reason": excluded_by_reason,
        "by_bucket": by_bucket,
        "by_country": by_country,
        "duration_ms": dur,
    }
    db.log_sync("latino_dedup_v8", "ok", processed=len(all_channels), added=after_latino, duration_ms=dur, message=f"Filtro Latino + Dedup: {before_enabled} -> {after_latino} canales latinos unicos (PE={peru_active}, dup={merged_duplicates})")
    return res
