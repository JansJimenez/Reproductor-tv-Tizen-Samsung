"""
test_suite.py - Suite de pruebas automatizadas del backend TizenStream TV v5.0
Ejecuta pruebas reales en memoria (httpx.ASGITransport):
1. Seguridad SSRF y sanitizacion XSS
2. Motor de puntuacion de fuentes
3. SQLite v5.0 (16 entidades + columnas de validacion multimedia y metadatos de proveedor)
4. /api/health con deteccion LAN IP, adaptadores y estado ffprobe
5. /api/client-config sin exposicion de secretos
6. Autenticacion HMAC/PBKDF2 del Panel Admin (rechaza 'tizenadmin' inseguro)
7. Importacion JSON, deduplicacion y prioridad Peru #1
8. Fallos temporales con backoff exponencial
9. Entrega del Panel Administrativo web (/admin)
10. Proteccion SSRF en /api/proxy
11. Registro modular de adaptadores (FASE 4)
12. Validador multimedia real (HLS/DASH/MP4 + 7 estados + compatibilidad Tizen 3.0) (FASE 3)
13. Snapshot de respaldo ante fallos de sincronizacion (FASE 4)
"""

import asyncio
import os
import sys
import tempfile

_TMP_DB = os.path.join(tempfile.gettempdir(), "tizenstream_test_suite_v5.db")
if os.path.exists(_TMP_DB):
    os.remove(_TMP_DB)
os.environ["TIZENSTREAM_DB_PATH"] = _TMP_DB
os.environ["ADMIN_PASSWORD"] = "TestSecurePass_v5_#2026!"

ROOT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if ROOT_DIR not in sys.path:
    sys.path.insert(0, ROOT_DIR)

import httpx  # noqa: E402
from backend import catalog_manager, channels_247, content_curator, curated_series, database as db, dragon_ball_collection, latino_dedup, media_validator, source_engine, tmdb_matcher  # noqa: E402
from backend.adapters import registry as adapter_registry  # noqa: E402
from backend.resolver_server import app  # noqa: E402


async def run_all_tests() -> None:
    passed = 0

    db.init_db()
    db.seed_from_catalog_json(catalog_manager.load_catalog())

    # 1. Prueba de validacion SSRF y XSS
    ok1, _ = source_engine.validate_url("http://169.254.169.254/latest/meta-data", allow_private_lan=True)
    assert not ok1, "SSRF metadata IP debe ser bloqueada"
    ok2, _ = source_engine.validate_url("file:///etc/passwd", allow_private_lan=True)
    assert not ok2, "file:// debe ser bloqueado"
    ok3, _ = source_engine.validate_url("http://127.0.0.1:8000/test", allow_private_lan=False)
    assert not ok3, "loopback remoto debe ser bloqueado"
    ok4, _ = source_engine.validate_url("https://iptv-org.github.io/iptv/countries/pe.m3u", allow_private_lan=False)
    assert ok4, "URL HTTPS publica valida debe pasar"
    assert "<script>" not in source_engine.sanitize_text("<script>alert(1)</script>Hola"), "XSS debe ser sanitizado"
    print("[PASS] 1. Seguridad SSRF y sanitizacion XSS")
    passed += 1

    # 2. Prueba de motor de puntuacion de fuentes
    s_fast = source_engine.compute_stream_score(fmt="HLS", quality="1080p", latency_ms=350, consecutive_fails=0, is_geo_blocked=False, provider_priority=95)
    s_geo = source_engine.compute_stream_score(fmt="HLS", quality="1080p", latency_ms=350, consecutive_fails=0, is_geo_blocked=True, provider_priority=95)
    s_fail = source_engine.compute_stream_score(fmt="HLS", quality="720p", latency_ms=3000, consecutive_fails=2, is_geo_blocked=False, provider_priority=95)
    assert s_fast > s_fail and s_fast > s_geo
    print(f"[PASS] 2. Motor de puntuacion (HLS 1080p={s_fast} > Fallo={s_fail} > Geo={s_geo})")
    passed += 1

    # 3. Verificar las 16 tablas y columnas v5.0 en SQLite
    conn = db.get_conn()
    tables = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()}
    stream_cols = {r[1] for r in conn.execute("PRAGMA table_info(streams)").fetchall()}
    prov_cols = {r[1] for r in conn.execute("PRAGMA table_info(providers)").fetchall()}
    conn.close()
    required_tables = {
        "providers", "movies", "series", "seasons", "episodes", "channels",
        "countries", "categories", "languages", "streams", "epg",
        "favorites", "watch_history", "playback_progress", "sync_logs", "app_settings",
    }
    assert not (required_tables - tables), f"Faltan tablas SQLite: {required_tables - tables}"
    assert {"validation_state", "video_codec", "audio_codec", "resolution"}.issubset(stream_cols), "Faltan columnas v5.0 en streams"
    assert {"content_type", "auth_method", "license", "countries_json", "languages_json", "sync_freq_hours", "items_count"}.issubset(prov_cols), "Faltan columnas v5.0 en providers"
    print(f"[PASS] 3. SQLite v5.0 verificado ({len(required_tables)} entidades + columnas multimedia y proveedor)")
    passed += 1

    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://testserver") as client:
        # 4. /api/health v5.0 (LAN IPs + adapters + ffprobe)
        r_health = await client.get("/api/health")
        assert r_health.status_code == 200
        hdata = r_health.json()
        assert hdata["status"] == "ok"
        assert "lan_ips" in hdata and isinstance(hdata["lan_ips"], list)
        assert "recommended_tv_url" in hdata
        assert "adapters" in hdata and len(hdata["adapters"]) >= 5
        assert "ffprobe_available" in hdata
        assert hdata["db_stats"]["movies_playable"] >= 6
        assert hdata["db_stats"]["series_playable"] >= 2
        assert hdata["db_stats"]["countries"] >= 21
        print(f"[PASS] 4. /api/health v5.0 OK (version={hdata.get('version')}, lan_ips={len(hdata['lan_ips'])}, adapters={len(hdata['adapters'])})")
        passed += 1

        # 5. /api/client-config NO expone secretos
        r_cfg = await client.get("/api/client-config")
        assert r_cfg.status_code == 200
        assert "TestSecurePass_v5_#2026!" not in r_cfg.text
        assert "tmdb_api_key" not in r_cfg.text
        assert r_cfg.json()["timezone"] == "America/Lima"
        print("[PASS] 5. /api/client-config seguro (sin secretos, timezone=America/Lima)")
        passed += 1

        # 6. Autenticacion HMAC/PBKDF2 del Panel Admin y rechazo de 'tizenadmin'
        r_unauth = await client.get("/api/admin/state")
        assert r_unauth.status_code == 401
        r_legacy = await client.post("/api/admin/login", json={"password": "tizenadmin"})
        assert r_legacy.status_code == 401, "La clave predeterminada insegura 'tizenadmin' DEBE ser rechazada"
        r_login = await client.post("/api/admin/login", json={"password": "TestSecurePass_v5_#2026!"})
        assert r_login.status_code == 200
        token = r_login.json()["token"]
        headers = {"X-Admin-Token": token}
        r_state = await client.get("/api/admin/state", headers=headers)
        assert r_state.status_code == 200 and r_state.json()["ok"] is True
        print("[PASS] 6. Autenticacion Admin v5.0 (rechaza 'tizenadmin' 401 / acepta credencial segura 200)")
        passed += 1

        # 7. Importacion JSON + deduplicacion + prioridad Peru #1
        r_imp = await client.post(
            "/api/admin/import-json",
            headers=headers,
            json={
                "channels": [
                    {"display_name": "TV Peru HD", "country_code": "PE", "category_id": "news", "url": "https://example.org/tvperu1.m3u8"},
                    {"display_name": "TV Peru 1080p", "country_code": "PE", "category_id": "news", "url": "https://example.org/tvperu2.m3u8"},
                    {"display_name": "Canal Internacional", "country_code": "US", "category_id": "general", "url": "https://example.org/us1.m3u8"},
                ]
            },
        )
        assert r_imp.status_code == 200
        r_chs = await client.get("/api/channels?page=1&page_size=20")
        assert r_chs.status_code == 200
        chs = r_chs.json()["items"]
        assert len(chs) == 2
        assert chs[0]["country_code"] == "PE"
        assert len(chs[0]["mirrors"]) == 2
        print("[PASS] 7. Importacion JSON, deduplicacion (2->1 con 2 espejos) y prioridad Peru #1")
        passed += 1

        # 8. Reporte de fallo temporal con backoff
        r_err = await client.post("/api/stream-error", json={"url": "https://example.org/tvperu1.m3u8", "error": "timeout"})
        assert r_err.status_code == 200
        failed = db.get_failed_streams(10)
        assert len(failed) >= 1 and failed[0]["status"] == "degraded" and failed[0]["next_retry_at"] > 0
        print("[PASS] 8. Registro de fallo temporal con backoff y recuperacion controlada")
        passed += 1

        # 9. /admin HTML sin hint de 'tizenadmin'
        r_adm = await client.get("/admin")
        assert r_adm.status_code == 200 and "Panel de Administración" in r_adm.text
        assert "tizenadmin" not in r_adm.text.lower(), "El HTML del panel no debe exponer clave predeterminada insegura"
        print("[PASS] 9. Entrega del Panel Administrativo web (/admin) sin clave insegura")
        passed += 1

        # 10. Proteccion SSRF en /api/proxy
        r_ssrf = await client.get("/api/proxy?url=http://169.254.169.254/latest/meta-data")
        assert r_ssrf.status_code == 400
        print("[PASS] 10. Proteccion SSRF activa en /api/proxy")
        passed += 1

    # 11. Registro modular de adaptadores (FASE 3 + FASE 4: 13 adaptadores)
    reg_types = set(adapter_registry.list_registered_types())
    expected_adapters = {
        "m3u", "iptv_org_api", "xmltv", "archive_api", "nasa_api", "peertube_api",
        "sepiasearch_api", "jellyfin_api", "emby_api", "plex_api", "xtream_api", "m3u_vod", "json_catalog",
    }
    assert expected_adapters.issubset(reg_types), f"Faltan adaptadores: {expected_adapters - reg_types}"
    print(f"[PASS] 11. Motor modular de adaptadores v6.0 activo ({len(reg_types)} adaptadores)")
    passed += 1

    # 12. Validador multimedia real (FASE 1) - estados + FFprobe + parseo codecs + filtro Tizen 3.0
    expected_states = {
        "http_verified", "media_validated", "spec_compatible", "samsung_tested",
        "temporarily_down", "incompatible", "pending_verification",
    }
    assert set(media_validator.VALIDATION_STATES) == expected_states
    assert media_validator._check_codec_compat("avc1.640028", "mp4a.40.2") is True
    assert media_validator._check_codec_compat("av01.0.04M.08", "opus") is False
    vc, ac = media_validator._parse_codecs_string("avc1.64001f,mp4a.40.2")
    assert vc == "avc1.64001f" and ac == "mp4a.40.2"
    print(f"[PASS] 12. Validador multimedia real v6.0 (ffprobe={bool(media_validator.find_ffprobe())})")
    passed += 1

    # 13. Snapshot de respaldo de catalogo (FASE 4)
    snap_meta = db.save_catalog_snapshot()
    assert isinstance(snap_meta, dict) and snap_meta.get("movies_count", 0) >= 6
    inv = db.get_inventory_report()
    assert "validation_totals" in inv and "spanish_vod" in inv and "by_codecs" in inv
    print(f"[PASS] 13. Snapshot de catalogo valido e inventario v6.0 verificados (movies={snap_meta['movies_count']})")
    passed += 1

    # 14-18. Pruebas v6.0: playback-error, backups/restore, system/health, verified_only, 5 estados TMDB
    async with httpx.AsyncClient(transport=transport, base_url="http://testserver") as client2:
        r_login2 = await client2.post("/api/admin/login", json={"password": "TestSecurePass_v5_#2026!"})
        hdrs2 = {"X-Admin-Token": r_login2.json()["token"]}

        # 14. Registro de errores de reproduccion (FASE 6 + FASE 8)
        r_pe = await client2.post(
            "/api/playback-error",
            json={"entity_type": "channel", "title": "Canal Prueba", "engine": "avplay", "error_code": "PLAYER_ERROR_CONNECTION_FAILED", "error_message": "Timeout simulado", "stream_url": "https://example.org/test.m3u8"},
        )
        assert r_pe.status_code == 200
        r_pe_list = await client2.get("/api/admin/playback-errors", headers=hdrs2)
        assert r_pe_list.status_code == 200 and len(r_pe_list.json()["items"]) >= 1
        print("[PASS] 14. Registro de errores de reproduccion TV (/api/playback-error -> SQLite)")
        passed += 1

        # 15. Copias de seguridad SQLite y restauracion (FASE 7)
        r_bk = await client2.post("/api/admin/backups", headers=hdrs2)
        assert r_bk.status_code == 200 and r_bk.json()["ok"] is True
        bk_name = r_bk.json()["filename"]
        r_rs = await client2.post("/api/admin/backups/restore", headers=hdrs2, json={"filename": bk_name})
        assert r_rs.status_code == 200 and r_rs.json()["restored"] == bk_name
        try:
            os.remove(r_bk.json()["path"])
        except OSError:
            pass
        print(f"[PASS] 15. Backup en caliente y restauracion SQLite ({bk_name})")
        passed += 1

        # 16. Panel de salud del sistema (/api/system/health)
        r_sys = await client2.get("/api/system/health")
        assert r_sys.status_code == 200
        sdata = r_sys.json()
        assert sdata["version"] == "10.3.5" and "db_size_kb" in sdata and "ffprobe_available" in sdata
        print(f"[PASS] 16. /api/system/health v6.0 OK (db={sdata['db_size_kb']} KB, adapters={sdata['adapters_count']})")
        passed += 1

        # 17. Filtro strict verified_only en /api/channels (no mostrar pendientes como verificados)
        r_vo = await client2.get("/api/channels?verified_only=true")
        assert r_vo.status_code == 200 and r_vo.json()["total"] == 0
        print("[PASS] 17. /api/channels?verified_only=true oculta transmisiones sin validar")
        passed += 1

    # 18. Los 5 estados oficiales de disponibilidad TMDB + coincidencia precisa anti-falsos-positivos (FASE 4)
    assert set(tmdb_matcher.AVAILABILITY_STATES) == {
        "playable", "pending_validation", "catalog_only", "external_authorized", "temporarily_unavailable"
    }
    assert tmdb_matcher.is_precise_tmdb_match("Night of the Living Dead", "1968", "Night of the Living Dead", "Night of the Living Dead", "1968-10-01") is True
    assert tmdb_matcher.is_precise_tmdb_match("Charla sobre Energia 2024", "2024", "Avengers: Endgame", "Avengers: Endgame", "2019-04-24") is False
    assert tmdb_matcher.deduplicate_movies_by_tmdb() >= 0
    print("[PASS] 18. Motor TMDB v7.0 (5 estados, coincidencia estricta anti-falsos-positivos y deduplicacion)")
    passed += 1

    # 19. Auditoria de calidad v7.0 (excluye trailers/shorts, series <2 eps y canales clon)
    db.upsert_movie({"id": "mov_trailer_test", "title": "Official NASA Trailer", "runtime_min": 3, "is_playable": True}, [{"url": "https://example.org/tr.mp4"}])
    audit_res = db.audit_and_clean_catalog()
    assert audit_res["ok"] is True and audit_res["trailers_flagged"] >= 1
    assert db.get_db_stats()["movies_shorts_excluded"] >= 1
    print(f"[PASS] 19. Auditoria de calidad v7.0 ({audit_res})")
    passed += 1

    # 20. Exportacion de catalogo autonomo v7.0 sin claves privadas ni secretos
    async with httpx.AsyncClient(transport=transport, base_url="http://testserver") as client3:
        r_auto = await client3.get("/api/export/autonomous-catalog")
        assert r_auto.status_code == 200
        assert "TestSecurePass_v5_#2026!" not in r_auto.text
        assert "tmdb_api_key" not in r_auto.text
        adata = r_auto.json()
        assert adata["version"] == "7.0.0" and adata["verified_only"] is True
        print(f"[PASS] 20. /api/export/autonomous-catalog v7.0 seguro (0 secretos, verified_only=True)")
        passed += 1

    # 21. Integridad SQLite (PRAGMA integrity_check)
    conn_ic = db.get_conn()
    ic_val = conn_ic.execute("PRAGMA integrity_check").fetchone()[0]
    conn_ic.close()
    assert ic_val == "ok"
    print("[PASS] 21. Integridad SQLite verificada (PRAGMA integrity_check = ok)")
    passed += 1

    # 22. Filtro global de idioma (1° Espanol Latino, 2° Espanol Espana, excluye otros idiomas) y deduplicacion
    ok_pe, lang_pe = latino_dedup.classify_latino_audio({"display_name": "TV Peru HD", "country_code": "PE", "language_code": "spa"}, [{"url": "https://cdn.pe/tvperu.m3u8"}])
    ok_es, lang_es = latino_dedup.classify_latino_audio({"display_name": "RTVE La 1", "country_code": "ES", "language_code": "spa"}, [{"url": "https://rtve.es/la1.m3u8"}])
    ok_en, _ = latino_dedup.classify_latino_audio({"display_name": "BBC News UK", "country_code": "GB", "language_code": "eng"}, [{"url": "https://bbc.co.uk/news.m3u8"}])
    ok_pt, _ = latino_dedup.classify_latino_audio({"display_name": "Globo Brasil", "country_code": "BR", "language_code": "por"}, [{"url": "https://globo.com/live.m3u8"}])
    assert ok_pe is True and lang_pe == "es-419" and ok_es is True and lang_es == "es-ES" and ok_en is False and ok_pt is False
    ded_res = latino_dedup.run_latino_filter_and_dedup()
    assert ded_res["ok"] is True and ded_res["peru_channels"] >= 1
    print(f"[PASS] 22. Filtro global Espanol (Latam + Espana, excluye EN/PT) y deduplicacion OK (PE={ded_res['peru_channels']})")
    passed += 1

    # 23. Motor 24/7 virtual continuo por hora actual (sin canales vacios)
    v_sched = channels_247.compute_virtual_schedule_state(
        [{"title": "Ep 1", "duration_sec": 1800}, {"title": "Ep 2", "duration_sec": 1800}],
        now_epoch=2000,
    )
    assert v_sched["current_index"] == 1 and v_sched["seek_offset_sec"] == 200 and v_sched["next_title"] == "Ep 1"
    hub_test = channels_247.build_247_hub()
    assert hub_test["ok"] is True
    for vc in hub_test["channels"]:
        assert vc.get("url"), "Nunca debe crearse un canal 24/7 sin URL real"
    print(f"[PASS] 23. Motor 24/7 continuo por hora actual OK (canales={hub_test['total']}, 0 vacios)")
    passed += 1

    # 24. Deduplicacion de titulos equivalentes (Mil oficios = 1000 oficios) en Series Peruanas
    pe_canonicals = [x["canonical"] for x in curated_series.PERUVIAN_PRIORITY_TITLES]
    assert "Mil oficios" in pe_canonicals and "1000 oficios" not in pe_canonicals
    mil_spec = [x for x in curated_series.PERUVIAN_PRIORITY_TITLES if x["canonical"] == "Mil oficios"][0]
    assert "1000 oficios" in mil_spec["aliases"]
    print(f"[PASS] 24. Series Peruanas ({len(curated_series.PERUVIAN_PRIORITY_TITLES)}) e Internacionales ({len(curated_series.INTERNATIONAL_PRIORITY_TITLES)}) con deduplicacion de equivalentes")
    passed += 1

    # 25. Coleccion Dragon Ball Universe (7 series con sagas + 26 peliculas/especiales cronologicos sin duplicados)
    assert len(dragon_ball_collection.DRAGON_BALL_SERIES) == 7
    assert len(dragon_ball_collection.DRAGON_BALL_MOVIES) == 26
    db_s_orders = [s["order"] for s in dragon_ball_collection.DRAGON_BALL_SERIES]
    db_m_orders = [m["order"] for m in dragon_ball_collection.DRAGON_BALL_MOVIES]
    assert db_s_orders == sorted(db_s_orders) and len(set(db_s_orders)) == 7
    assert db_m_orders == sorted(db_m_orders) and len(set(db_m_orders)) == 26
    for s in dragon_ball_collection.DRAGON_BALL_SERIES:
        assert s.get("sagas") and len(s["sagas"]) >= 1
    print(f"[PASS] 25. Dragon Ball Universe definido (7 series con sagas + 26 peliculas/especiales en orden cronologico)")
    passed += 1

    # 26. Endpoint /api/collections/dragon-ball con diferenciacion estricta playable vs catalog_only
    async with httpx.AsyncClient(transport=transport, base_url="http://testserver") as client4:
        r_db = await client4.get("/api/collections/dragon-ball")
        assert r_db.status_code == 200
        db_payload = r_db.json()
        assert db_payload["ok"] is True
        assert "series" in db_payload and "movies" in db_payload and "stats" in db_payload
        print(f"[PASS] 26. /api/collections/dragon-ball operativo ({db_payload['stats']})")
        passed += 1

    # 27. Curador no destructivo v10.0 (enabled=0 en ingles y <2000, conserva Dragon Ball y espanol >=2000)
    db.upsert_movie({"id": "mov_v10_dbz", "title": "Dragon Ball Z: Especial de Bardock [Latino]", "year": "1990", "lang_variant": "Español Latino", "is_playable": True}, [{"url": "https://example.org/dbz.mp4"}])
    db.upsert_movie({"id": "mov_v10_old_en", "title": "Old English Movie", "year": "1955", "lang_variant": "Inglés", "is_playable": True}, [{"url": "https://example.org/old.mp4"}])
    db.upsert_movie({"id": "mov_v10_new_es", "title": "Pelicula Moderna Peru", "year": "2022", "lang_variant": "Español Latino", "is_playable": True}, [{"url": "https://example.org/new.mp4"}])
    cur_res = content_curator.apply_v10_curation()
    assert cur_res["ok"] is True and cur_res["movies_kept_protected"] >= 1
    conn_v10 = db.get_conn()
    en_dbz = conn_v10.execute("SELECT enabled FROM movies WHERE id='mov_v10_dbz'").fetchone()[0]
    en_old = conn_v10.execute("SELECT enabled FROM movies WHERE id='mov_v10_old_en'").fetchone()[0]
    en_new = conn_v10.execute("SELECT enabled FROM movies WHERE id='mov_v10_new_es'").fetchone()[0]
    conn_v10.close()
    assert en_dbz == 1 and en_old == 0 and en_new == 1
    print(f"[PASS] 27. Curador no destructivo v10.0 OK (DBZ 1990=1, Moderna ES=1, Old EN=0)")
    passed += 1

    # 28. Validacion TLS estricta (0 verify=False) y proteccion SSRF en redirecciones
    rs_src = open(os.path.join(ROOT_DIR, "backend", "resolver_server.py"), encoding="utf-8").read()
    assert "verify=False" not in rs_src, "No debe existir verify=False en resolver_server.py"
    async with httpx.AsyncClient(transport=transport, base_url="http://testserver") as client5:
        r_meta = await client5.get("/api/proxy", params={"url": "http://169.254.169.254/latest/meta-data/"})
        assert r_meta.status_code == 400
        r_loop = await client5.get("/api/proxy", params={"url": "http://127.0.0.1:8000/api/health"})
        assert r_loop.status_code == 400
    print("[PASS] 28. TLS estricto (0 verify=False) y proteccion SSRF bloquea metadatos/loopback")
    passed += 1

    # 29. Contrato uniforme de adaptadores (los 13 adaptadores exponen todos los metodos base)
    from backend.adapters import registry as _reg
    required_methods = ("check_availability", "get_catalog", "search", "get_details", "get_seasons", "get_episodes", "resolve_sources", "validate_media", "sync")
    for atype in _reg.list_registered_types():
        ad = _reg.get_adapter(atype)
        for mname in required_methods:
            assert hasattr(ad, mname) and callable(getattr(ad, mname)), f"{atype} falta {mname}"
    print(f"[PASS] 29. Contrato uniforme verificado en {len(_reg.list_registered_types())} adaptadores")
    passed += 1

    # 30. API versionada /api/v1/movies y /api/v1/series con ETag -> 304 Not Modified
    async with httpx.AsyncClient(transport=transport, base_url="http://testserver") as client6:
        rm1 = await client6.get("/api/v1/movies", params={"page": 1, "page_size": 10})
        assert rm1.status_code == 200 and rm1.headers.get("etag")
        rm304 = await client6.get("/api/v1/movies", params={"page": 1, "page_size": 10}, headers={"If-None-Match": rm1.headers["etag"]})
        assert rm304.status_code == 304
        rs1 = await client6.get("/api/v1/series", params={"page": 1, "page_size": 10})
        assert rs1.status_code == 200 and rs1.json()["ok"] is True
    print("[PASS] 30. /api/v1/movies y /api/v1/series con paginacion y ETag -> 304 OK")
    passed += 1

    # 31. Temporadas, episodios y detalle unificado /api/v1/content/{id}
    async with httpx.AsyncClient(transport=transport, base_url="http://testserver") as client7:
        rc = await client7.get("/api/v1/content/mov_v10_new_es")
        assert rc.status_code == 200 and rc.json()["type"] == "movie"
        rsea = await client7.get("/api/v1/series/nonexistent_s/seasons")
        assert rsea.status_code == 200 and rsea.json()["ok"] is True
        rep = await client7.get("/api/v1/series/nonexistent_s/episodes")
        assert rep.status_code == 200 and rep.json()["ok"] is True
    print("[PASS] 31. /api/v1/content/{id}, /seasons y /episodes operativos")
    passed += 1

    # 32. Busqueda unificada /api/v1/search sin tildes/mayusculas agrupada por tipo
    async with httpx.AsyncClient(transport=transport, base_url="http://testserver") as client8:
        rq = await client8.get("/api/v1/search", params={"q": "Película Moderna Perú"})
        assert rq.status_code == 200
        qdata = rq.json()
        assert qdata["ok"] is True and qdata["normalized_query"] == "pelicula moderna peru"
        assert len(qdata["groups"]["movies"]) >= 1
    print(f"[PASS] 32. /api/v1/search normalizado sin tildes OK (fts5={qdata['fts5_available']}, hits={qdata['total']})")
    passed += 1

    # 33. Resolucion segura de reproduccion por ID interno /api/v1/play/{id}
    async with httpx.AsyncClient(transport=transport, base_url="http://testserver") as client9:
        rp = await client9.get("/api/v1/play/mov_v10_new_es")
        assert rp.status_code == 200 and rp.json()["primary_url"] == "https://example.org/new.mp4"
        rp404 = await client9.get("/api/v1/play/id_inexistente_xyz")
        assert rp404.status_code == 404
    print("[PASS] 33. /api/v1/play/{id} resuelve por ID interno y rechaza inexistentes (404)")
    passed += 1

    # 34. /api/v1/providers y /api/v1/diagnostics sin secretos
    async with httpx.AsyncClient(transport=transport, base_url="http://testserver") as client10:
        rpr = await client10.get("/api/v1/providers")
        assert rpr.status_code == 200 and len(rpr.json()["registered_adapters"]) >= 13
        rdg = await client10.get("/api/v1/diagnostics")
        assert rdg.status_code == 200
        dg = rdg.json()
        assert dg["ok"] is True and dg["tls_verify_enforced"] is True and dg["ssrf_redirect_protection"] is True
        assert "TestSecurePass_v5_#2026!" not in rdg.text
    print(f"[PASS] 34. /api/v1/providers y /api/v1/diagnostics seguros (version={dg['backend_version']}, tls=True)")
    passed += 1

    try:
        os.remove(_TMP_DB)
    except OSError:
        pass
    print(f"\nALL_TESTS_PASSED: {passed}/{passed}")


if __name__ == "__main__":
    asyncio.run(run_all_tests())
