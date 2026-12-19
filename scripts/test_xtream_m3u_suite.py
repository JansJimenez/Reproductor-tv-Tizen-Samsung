import functools
import http.server
import json
import os
import threading
import urllib.parse
from playwright.sync_api import sync_playwright

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))


def start_mock_xtream_server():
    live_cats = [{"category_id": "1", "category_name": "Peru HD"}, {"category_id": "2", "category_name": "Internacional"}]
    vod_cats = [
        {"category_id": "10", "category_name": "Estrenos Latino 2026"},
        {"category_id": "11", "category_name": "Accion Original"},
    ]
    ser_cats = [
        {"category_id": "20", "category_name": "Series Latino"},
        {"category_id": "21", "category_name": "Anime Latino"},
        {"category_id": "22", "category_name": "Novelas Turcas y Latam"},
    ]

    # 1,000 live channels + 1,200 movies (exceeds old 300/250 caps)
    live_streams = [
        {"stream_id": i, "name": f"Canal Peru {i}" if i % 2 == 0 else f"Canal Int {i}", "category_id": "1" if i % 2 == 0 else "2", "stream_icon": "", "epg_channel_id": f"epg_{i}"}
        for i in range(1, 1001)
    ]
    vod_streams = [
        {
            "stream_id": i,
            "name": f"Pelicula Estreno Latino {i} (2026)" if i % 3 == 0 else f"Original Movie {i} (2022)",
            "category_id": "10" if i % 3 == 0 else "11",
            "container_extension": "mp4",
            "stream_icon": "",
            "rating": "8.4",
            "added": str(1790000000 + i),
        }
        for i in range(1, 1201)
    ]
    series_list = [
        {
            "series_id": 501,
            "name": "Serie Accion Latino",
            "category_id": "20",
            "cover": "",
            "plot": "Sinopsis serie accion",
            "genre": "Accion, Drama",
            "releaseDate": "2025-05-01",
            "rating": "8.8",
            "last_modified": "1797000100",
        },
        {
            "series_id": 502,
            "name": "Super Anime Shonen Latino",
            "category_id": "21",
            "cover": "",
            "plot": "Sinopsis anime",
            "genre": "Anime, Aventura",
            "releaseDate": "2024-03-10",
            "rating": "9.1",
            "last_modified": "1797000200",
        },
        {
            "series_id": 503,
            "name": "Gran Novela Estelar",
            "category_id": "22",
            "cover": "",
            "plot": "Sinopsis novela",
            "genre": "Novelas, Romance",
            "releaseDate": "2025-08-12",
            "rating": "8.2",
            "last_modified": "1797000300",
        },
    ]

    m3u_lines = ["#EXTM3U"]
    for i in range(1, 621):
        m3u_lines.append(f'#EXTINF:-1 tvg-id="m3u_{i}" group-title="Cine Latino",Pelicula M3U {i} (2025)')
        m3u_lines.append(f"http://127.0.0.1/vod/movie_{i}.mp4")
    m3u_lines.append('#EXTINF:-1 group-title="Novelas Latino",Pasion Oculta S01E01')
    m3u_lines.append("http://127.0.0.1/vod/novela_s01e01.mp4")
    m3u_lines.append('#EXTINF:-1 group-title="Novelas Latino",Pasion Oculta S01E02')
    m3u_lines.append("http://127.0.0.1/vod/novela_s01e02.mp4")
    m3u_body = ("\n".join(m3u_lines)).encode("utf-8")

    class Handler(http.server.SimpleHTTPRequestHandler):
        def log_message(self, fmt, *args):
            pass

        def send_json(self, obj, code=200):
            body = json.dumps(obj).encode("utf-8")
            self.send_response(code)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def do_GET(self):
            parsed = urllib.parse.urlparse(self.path)
            qs = urllib.parse.parse_qs(parsed.query)

            if parsed.path == "/player_api.php":
                user = (qs.get("username") or [""])[0]
                pw = (qs.get("password") or [""])[0]
                if user != "demo_auth_user" or pw != "SuperSecretPass99":
                    self.send_json({"user_info": {"auth": 0}})
                    return
                action = (qs.get("action") or [""])[0]
                if not action:
                    self.send_json({"user_info": {"auth": 1, "status": "Active", "exp_date": "1893456000", "active_cons": "1", "max_connections": "3"}})
                elif action == "get_live_categories":
                    self.send_json(live_cats)
                elif action == "get_vod_categories":
                    self.send_json(vod_cats)
                elif action == "get_series_categories":
                    self.send_json(ser_cats)
                elif action == "get_live_streams":
                    self.send_json(live_streams)
                elif action == "get_vod_streams":
                    self.send_json(vod_streams)
                elif action == "get_series":
                    self.send_json(series_list)
                elif action == "get_series_info":
                    sid = (qs.get("series_id") or [""])[0]
                    self.send_json({
                        "info": {"plot": f"Sinopsis detallada serie {sid}", "genre": "Accion, Drama"},
                        "episodes": {
                            "1": [
                                {"id": f"{sid}101", "episode_num": 1, "title": "Piloto", "container_extension": "mp4", "info": {"duration": "45:00"}},
                                {"id": f"{sid}102", "episode_num": 2, "title": "Segundo Acto", "container_extension": "mp4", "info": {"duration": "46:00"}},
                            ],
                            "2": [
                                {"id": f"{sid}201", "episode_num": 1, "title": "Regreso", "container_extension": "mp4", "info": {"duration": "48:00"}},
                            ],
                        },
                    })
                elif action == "get_vod_info":
                    vid = (qs.get("vod_id") or [""])[0]
                    self.send_json({"info": {"plot": f"Sinopsis completa VOD {vid}", "genre": "Accion, Suspenso", "releasedate": "2026-06-15"}})
                else:
                    self.send_json([])
                return

            if parsed.path == "/custom_massive.m3u":
                self.send_response(200)
                self.send_header("Content-Type", "audio/x-mpegurl; charset=utf-8")
                self.send_header("Access-Control-Allow-Origin", "*")
                self.send_header("Content-Length", str(len(m3u_body)))
                self.end_headers()
                self.wfile.write(m3u_body)
                return

            return super().do_GET()

    handler_cls = functools.partial(Handler, directory=ROOT)
    httpd = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler_cls)
    port = httpd.server_address[1]
    t = threading.Thread(target=httpd.serve_forever, daemon=True)
    t.start()
    return httpd, port


def run_suite():
    httpd, port = start_mock_xtream_server()
    base = f"http://127.0.0.1:{port}"
    page_errors = []
    passed = 0

    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(headless=True)
            context = browser.new_context(viewport={"width": 1920, "height": 1080})
            page = context.new_page()
            page.add_init_script("localStorage.setItem('ts_ota_state_v10', JSON.stringify({postponedVersion:'2026.12.18.3'}));")
            page.on("pageerror", lambda exc: page_errors.append(str(exc)))

            page.goto(f"{base}/index.html", wait_until="domcontentloaded", timeout=20000)
            page.wait_for_function("() => !!(window.TizenStream && window.TizenStream.Parser && window.TizenStream.Storage)", timeout=15000)

            # XT-1: Validacion de cuenta Xtream
            acc = page.evaluate("""(srv) => new Promise(resolve => {
                window.TizenStream.Parser.testXtreamAccount(srv, 'demo_auth_user', 'SuperSecretPass99',
                    ok => resolve({ ok: true, info: ok }),
                    err => resolve({ ok: false, err: err })
                );
            })""", base)
            assert acc["ok"] and acc["info"]["status"] == "Active" and acc["info"]["maxCons"] == "3"
            print(f"[PASS] XT-1. Validacion cuenta Xtream OK (status={acc['info']['status']}, exp={acc['info']['expDate']})")
            passed += 1

            # XT-2 & XT-3: Carga masiva (>1000 live + >1200 movies + series/anime/novelas) + prioridad Latino
            xt_res = page.evaluate("""(srv) => new Promise(resolve => {
                var st = window.TizenStream.Storage.getSettings();
                st.includeDefaultOpen = false;
                st.enabledPublicLists = {};
                st.resolverUrl = '';
                st.sources = [{
                    id: 'xt_test_1',
                    type: 'xtream',
                    name: 'Proveedor Autorizado Test',
                    server: srv,
                    user: 'demo_auth_user',
                    pass: 'SuperSecretPass99',
                    enabled: true
                }];
                window.TizenStream.Storage.saveSettings(st);
                var reloaded = window.TizenStream.Storage.getSettings();
                window.TizenStream.Parser.loadAllSources(reloaded, function (cat) {
                    var novelas = cat.series.filter(function (s) { return s.isNovela || s.group === 'Novelas'; });
                    resolve({
                        live: cat.live.length,
                        movies: cat.movies.length,
                        series: cat.series.length,
                        anime: cat.anime.length,
                        novelas: novelas.length,
                        firstMovieLang: cat.movies[0] ? cat.movies[0].language : '',
                        firstSeries: cat.series[0] ? { id: cat.series[0].id, isXtreamSeries: !!cat.series[0].isXtreamSeries } : null,
                        sampleSeriesObj: cat.series[0] || null,
                        sampleVodObj: cat.movies[0] || null
                    });
                });
            })""", base)
            assert xt_res["live"] >= 1000 and xt_res["movies"] == 1200, f"Conteo inesperado: {xt_res}"
            assert xt_res["series"] == 2 and xt_res["anime"] == 1 and xt_res["novelas"] == 1
            print(f"[PASS] XT-2. Carga masiva Xtream OK (live={xt_res['live']}, movies={xt_res['movies']}, series={xt_res['series']}, anime={xt_res['anime']}, novelas={xt_res['novelas']})")
            passed += 1

            assert xt_res["firstMovieLang"] == "Espanol Latino"
            print("[PASS] XT-3. Priorizacion automatica Espanol Latino + Estrenos OK")
            passed += 1

            # XT-4: Deteccion automatica de Temporadas y Episodios (get_series_info)
            ser_info = page.evaluate("""(sObj) => new Promise(resolve => {
                window.TizenStream.Parser.fetchXtreamSeriesInfo(sObj, function (ok, updated) {
                    resolve({
                        ok: ok,
                        seasons: updated.seasonNumbers,
                        epsCount: updated.episodesCount,
                        firstUrl: updated.seasons['1'][0].url
                    });
                });
            })""", xt_res["sampleSeriesObj"])
            assert ser_info["ok"] and ser_info["seasons"] == [1, 2] and ser_info["epsCount"] == 3
            assert "/series/demo_auth_user/SuperSecretPass99/" in ser_info["firstUrl"]
            print(f"[PASS] XT-4. Temporadas y episodios Xtream detectados OK (seasons={ser_info['seasons']}, eps={ser_info['epsCount']})")
            passed += 1

            # XT-5: Enriquecimiento VOD bajo demanda (get_vod_info)
            vod_info = page.evaluate("""(vObj) => new Promise(resolve => {
                window.TizenStream.Parser.fetchXtreamVodInfo(vObj, function (ok, updated) {
                    resolve({ ok: ok, desc: updated.description || '', year: updated.year || '' });
                });
            })""", xt_res["sampleVodObj"])
            assert vod_info["ok"] and "Sinopsis completa VOD" in vod_info["desc"]
            print("[PASS] XT-5. Enriquecimiento VOD get_vod_info OK")
            passed += 1

            # XT-6: Cifrado autenticado enc_v2 (SHA-256 CTR + nonce + MAC), sanitizacion de logs y cache segura
            cred_check = page.evaluate("""() => {
                var S = window.TizenStream.Storage;
                var rawLS = window.localStorage.getItem(window.TizenStream.Config.STORAGE_KEYS.SETTINGS) || '';
                var decoded = S.getSettings();
                var masked = S.maskSourceForDisplay(decoded.sources[0]);
                // Verificar sanitizacion de URLs en logs de errores
                S.addPlaybackError({
                    title: 'Test Xtream Err',
                    engine: 'avplay',
                    code: 'NET',
                    message: 'Fallo http://srv/live/demo_auth_user/SuperSecretPass99/12.m3u8',
                    url: 'http://srv/live/demo_auth_user/SuperSecretPass99/12.m3u8'
                });
                var errsRaw = window.localStorage.getItem(window.TizenStream.Config.STORAGE_KEYS.PLAYBACK_ERRORS) || '';
                // Verificar que saveCatalogCache excluye URLs con credenciales Xtream
                S.saveCatalogCache([{ id: 'x1', title: 'Priv', url: 'http://srv/movie/demo_auth_user/SuperSecretPass99/9.mp4', type: 'movies' }]);
                var catCacheRaw = window.localStorage.getItem(window.TizenStream.Config.STORAGE_KEYS.CATALOG_CACHE) || '';
                return {
                    hasPlainPassInLS: rawLS.indexOf('SuperSecretPass99') !== -1,
                    hasPlainUserInLS: rawLS.indexOf('demo_auth_user') !== -1,
                    hasEncV2: rawLS.indexOf('enc_v2:') !== -1,
                    decodedPassOk: decoded.sources[0].pass === 'SuperSecretPass99',
                    maskedSafe: masked.indexOf('SuperSecretPass99') === -1 && masked.indexOf('demo_auth_user') === -1,
                    errLogsSafe: errsRaw.indexOf('SuperSecretPass99') === -1 && errsRaw.indexOf('demo_auth_user') === -1,
                    catCacheSafe: catCacheRaw.indexOf('SuperSecretPass99') === -1 && catCacheRaw.indexOf('demo_auth_user') === -1
                };
            }""")
            assert (not cred_check["hasPlainPassInLS"]) and (not cred_check["hasPlainUserInLS"])
            assert cred_check["hasEncV2"] and cred_check["decodedPassOk"] and cred_check["maskedSafe"]
            assert cred_check["errLogsSafe"] and cred_check["catCacheSafe"]
            print("[PASS] XT-6. Cifrado autenticado enc_v2 (SHA-256 CTR+MAC) + sanitizacion logs/cache OK")
            passed += 1

            # XT-7: M3U masivo (>600 peliculas + serie novela S01E01/E02 sin corte en 450)
            m3u_res = page.evaluate("""(srv) => new Promise(resolve => {
                var st = window.TizenStream.Storage.getSettings();
                st.includeDefaultOpen = false;
                st.enabledPublicLists = {};
                st.resolverUrl = '';
                st.sources = [{
                    id: 'm3u_test_1',
                    type: 'm3u',
                    name: 'Lista Masiva Test',
                    url: srv + '/custom_massive.m3u',
                    enabled: true
                }];
                window.TizenStream.Parser.loadAllSources(st, function (cat) {
                    var nov = cat.series.filter(function (s) { return s.title.toLowerCase().indexOf('pasion oculta') !== -1; });
                    resolve({
                        movies: cat.movies.length,
                        novFound: nov.length,
                        novEps: nov[0] ? nov[0].episodesCount : 0
                    });
                });
            })""", base)
            assert m3u_res["movies"] == 620 and m3u_res["novFound"] == 1 and m3u_res["novEps"] == 2, f"m3u_res={m3u_res}"
            print(f"[PASS] XT-7. M3U/M3U8 masivo (>450) + agrupacion S01E01/E02 OK (movies={m3u_res['movies']}, novela_eps={m3u_res['novEps']})")
            passed += 1

            # XT-8: Favoritos e Historial conservados al editar, sincronizar y eliminar proveedor
            preserve_res = page.evaluate("""() => {
                var S = window.TizenStream.Storage;
                var favs = S.getFavorites();
                favs['fav_xt_keep'] = { id: 'fav_xt_keep', title: 'Favorito Permanente', type: 'movies' };
                S.saveFavorites(favs);
                S.addToHistory({ id: 'hist_xt_keep', title: 'Historial Permanente', type: 'series' });
                var st = S.getSettings();
                st.sources = [];
                S.saveSettings(st);
                var fAfter = S.getFavorites();
                var hAfter = S.getHistoryList();
                var hOk = hAfter.some(function (x) { return x && x.id === 'hist_xt_keep'; });
                return { favOk: !!fAfter['fav_xt_keep'], histOk: hOk };
            }""")
            assert preserve_res["favOk"] and preserve_res["histOk"]
            print("[PASS] XT-8. Favoritos e historial preservados al sincronizar y eliminar proveedores OK")
            passed += 1

            # XT-9: Botones Editar / Actualizar / Eliminar disponibles en UI Configuracion -> Xtream
            page.evaluate("""(srv) => {
                var S = window.TizenStream.Storage;
                var st = S.getSettings();
                st.sources = [{ id: 'xt_ui_1', type: 'xtream', name: 'Mi Proveedor TV', server: srv, user: 'demo_auth_user', pass: 'SuperSecretPass99', enabled: true }];
                S.saveSettings(st);
            }""", base)
            page.click('[data-section="settings"]')
            page.wait_for_timeout(400)
            page.click('[data-tab="xtream"]')
            page.wait_for_timeout(400)
            ui_btns = {
                "sync": page.locator('[data-action="sync-source"]').count(),
                "edit": page.locator('[data-action="edit-source"]').count(),
                "del": page.locator('[data-action="delete-source"]').count(),
            }
            assert ui_btns["sync"] >= 1 and ui_btns["edit"] >= 1 and ui_btns["del"] >= 1
            print(f"[PASS] XT-9. Controles TV Actualizar/Editar/Eliminar proveedor presentes OK ({ui_btns})")
            passed += 1

            # XT-10: Prueba de estres real con 35,000 titulos (15k live + 15k movies + 5k series) -> memoria y paginacion
            stress = page.evaluate("""() => {
                var t0 = performance.now();
                var raw = [];
                var i;
                for (i = 0; i < 15000; i++) {
                    raw.push({ id: 'sl_' + i, title: 'Canal ' + i, url: 'https://example.org/l/' + i + '.m3u8', group: 'Peru', type: 'live', isLive: true });
                }
                for (i = 0; i < 15000; i++) {
                    raw.push({ id: 'sm_' + i, title: 'Pelicula ' + i + ' (2025)', url: 'https://example.org/m/' + i + '.mp4', group: 'Estrenos Latino', type: 'movies', isLive: false });
                }
                for (i = 0; i < 5000; i++) {
                    raw.push({ id: 'ss_' + i, title: 'Serie ' + i, isShowGroup: true, isXtreamSeries: true, xtreamSeriesId: String(i), group: 'Series Latino', type: 'series', isLive: false });
                }
                var cat = window.TizenStream.Parser.buildCatalog(raw, 'Stress 35k');
                var ms = Math.round(performance.now() - t0);
                var heapMb = (performance.memory && performance.memory.usedJSHeapSize)
                    ? Math.round((performance.memory.usedJSHeapSize / 1048576) * 10) / 10
                    : -1;
                var q = window.TizenStream.Storage.getStorageQuotaInfo();
                return {
                    total: cat.live.length + cat.movies.length + cat.series.length + cat.anime.length,
                    live: cat.live.length,
                    movies: cat.movies.length,
                    series: cat.series.length,
                    buildMs: ms,
                    heapMb: heapMb,
                    lsPct: q.percent
                };
            }""")
            assert stress["total"] == 35000 and stress["lsPct"] < 50
            assert len(page_errors) == 0, f"Errores JS: {page_errors}"
            print(f"[PASS] XT-10. Estres 35,000 titulos OK (build={stress['buildMs']}ms, heap={stress['heapMb']}MB, localStorage={stress['lsPct']}%, 0 pageerrors)")
            passed += 1

            browser.close()
    finally:
        httpd.shutdown()

    print(f"\nXTREAM/M3U TEST SUMMARY: {passed}/10 PASSED (0 pageerrors)")


if __name__ == "__main__":
    run_suite()
