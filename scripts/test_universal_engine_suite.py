import functools
import http.server
import json
import os
import sys
import threading
import urllib.parse
from fastapi.testclient import TestClient
from playwright.sync_api import sync_playwright

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
sys.path.insert(0, os.path.join(ROOT, "backend"))
import resolver_server  # noqa: E402


def start_mock_universal_server():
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

            # Emby mock API
            if parsed.path == "/emby/Users/u1/Items":
                self.send_json({
                    "Items": [
                        {"Id": "em_m1", "Type": "Movie", "Name": "Cine Emby Latino", "ProductionYear": 2025, "CommunityRating": 8.3, "Genres": ["Accion"], "Overview": "Sinopsis Emby"},
                        {"Id": "em_e1", "Type": "Episode", "SeriesId": "em_s1", "SeriesName": "Serie Emby", "Name": "Capitulo Uno", "ParentIndexNumber": 1, "IndexNumber": 1, "Genres": ["Drama"], "Overview": "Ep 1"},
                    ]
                })
                return

            # Plex mock API
            if parsed.path == "/library/sections":
                self.send_json({"MediaContainer": {"Directory": [{"key": "1", "type": "movie", "title": "Peliculas Plex"}, {"key": "2", "type": "show", "title": "Anime Plex"}]}})
                return
            if parsed.path == "/library/sections/1/all":
                self.send_json({"MediaContainer": {"Metadata": [{"ratingKey": "px1", "type": "movie", "title": "Film Plex HD", "year": 2024, "summary": "Sinopsis Plex", "Genre": [{"tag": "Ciencia Ficcion"}], "Media": [{"Part": [{"key": "/library/parts/10/file.mp4"}]}]}]}})
                return
            if parsed.path == "/library/sections/2/all":
                self.send_json({"MediaContainer": {"Metadata": [{"ratingKey": "px2", "type": "episode", "grandparentTitle": "Anime Plex Show", "title": "Episodio 1", "parentIndex": 1, "index": 1, "Genre": [{"tag": "Anime"}], "Media": [{"Part": [{"key": "/library/parts/20/ep1.mp4"}]}]}]}})
                return

            # JSON incremental catalog mock
            if parsed.path == "/remote_catalog.json":
                since = int((qs.get("since") or ["0"])[0])
                if since > 0:
                    self.send_json({"generated_at": since + 100, "channels": [], "movies": [{"id": "jm_inc", "title": "Estreno Incremental", "url": "https://example.org/inc.mp4", "year": "2026"}], "series": []})
                else:
                    self.send_json({"generated_at": 1797000000, "channels": [{"id": "jc1", "title": "Canal TS", "url": "https://example.org/live/stream.ts", "countryCode": "PE"}], "movies": [{"id": "jm1", "title": "Pelicula JSON", "url": "https://example.org/m1.mp4"}], "series": []})
                return

            return super().do_GET()

    handler_cls = functools.partial(Handler, directory=ROOT)
    httpd = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler_cls)
    port = httpd.server_address[1]
    t = threading.Thread(target=httpd.serve_forever, daemon=True)
    t.start()
    return httpd, port


def run_suite():
    passed = 0

    # --- PARTE A: Backend FastAPI (FFmpeg Remux, SSRF, Sync Incremental ETag/304) ---
    client = TestClient(resolver_server.app)

    r_cap = client.get("/api/v1/remux/capabilities")
    assert r_cap.status_code == 200 and r_cap.json()["ok"]
    cap = r_cap.json()
    assert "MPEG-TS" in cap["supported_input_formats"] and cap["max_concurrent_jobs"] == 2
    print(f"[PASS] UE-1. /api/v1/remux/capabilities OK (ffmpeg={cap['ffmpeg_available']}, slots={cap['free_slots']})")
    passed += 1

    r_unauth = client.post("/api/v1/remux/start", json={"url": "https://example.org/a.m3u8", "mode": "copy"})
    assert r_unauth.status_code == 401, f"Remux debe exigir autorizacion (401), recibido: {r_unauth.status_code}"
    admin_tok = resolver_server._issue_admin_token()
    auth_hdr = {"X-Admin-Token": admin_tok}
    r_ssrf = client.post("/api/v1/remux/start", headers=auth_hdr, json={"url": "http://169.254.169.254/latest/meta-data/", "mode": "copy"})
    assert r_ssrf.status_code == 403, f"SSRF debe bloquear metadatos cloud: {r_ssrf.status_code}"
    print("[PASS] UE-2. /api/v1/remux/start exige autorizacion (401) y bloquea SSRF (403) OK")
    passed += 1

    # Prueba real de remuxeo FFmpeg con fuente abierta autorizada (ATV+ Peru HLS)
    import time as _t
    auto_cat = json.load(open(os.path.join(ROOT, "data", "autonomous_catalog.json"), encoding="utf-8"))
    real_ch = next((c for c in auto_cat.get("channels", []) if "atv+" in (c.get("title") or "").lower()), auto_cat["channels"][0])
    r_remux = client.post("/api/v1/remux/start", headers=auth_hdr, json={"url": real_ch["url"], "mode": "copy"})
    assert r_remux.status_code == 200 and r_remux.json().get("ok"), f"Remux real fallo: {r_remux.text}"
    jid = r_remux.json()["job_id"]
    m3u8_ok = False
    for _ in range(16):
        _t.sleep(0.5)
        r_m3u = client.get(f"/api/v1/remux/{jid}/index.m3u8")
        if r_m3u.status_code == 200 and "#EXTM3U" in r_m3u.text:
            m3u8_ok = True
            break
    r_stop = client.delete(f"/api/v1/remux/{jid}", headers=auth_hdr)
    assert m3u8_ok and r_stop.status_code == 200 and r_stop.json().get("ok")
    print(f"[PASS] UE-2B. Remuxeo FFmpeg REAL sobre '{real_ch['title']}' -> HLS #EXTM3U generado y detenido OK")
    passed += 1

    r_inc1 = client.get("/api/v1/sync/incremental?since=0")
    assert r_inc1.status_code == 200 and r_inc1.headers.get("etag")
    etag = r_inc1.headers["etag"]
    r_inc2 = client.get("/api/v1/sync/incremental?since=0", headers={"If-None-Match": etag})
    assert r_inc2.status_code == 304
    print(f"[PASS] UE-3. /api/v1/sync/incremental con ETag -> 304 Not Modified OK")
    passed += 1

    # --- PARTE B: Frontend ES5 ProviderEngine (Emby, Plex, JSON incremental, MPEG-TS, Renovacion, OTA registerAdapter) ---
    httpd, port = start_mock_universal_server()
    base = f"http://127.0.0.1:{port}"
    page_errors = []

    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(headless=True)
            ctx = browser.new_context(viewport={"width": 1920, "height": 1080})
            page = ctx.new_page()
            page.route("**/version.json*", lambda route: route.abort())
            page.on("pageerror", lambda e: page_errors.append(str(e)))

            page.goto(f"{base}/index.html", wait_until="domcontentloaded", timeout=20000)
            page.wait_for_function("() => !!(window.TizenStream && window.TizenStream.ProviderEngine && window.TizenStream.Parser)", timeout=15000)

            # UE-4: Adaptadores Emby + Plex + JSON cargados y unificados
            uni_res = page.evaluate("""(srv) => new Promise(resolve => {
                var S = window.TizenStream.Storage;
                var st = S.getSettings();
                st.includeDefaultOpen = false;
                st.enabledPublicLists = {};
                st.resolverUrl = '';
                st.sources = [
                    { id: 'em1', type: 'emby', name: 'Mi Emby', server: srv, userId: 'u1', apiKey: 'EmbySecretKey99', enabled: true },
                    { id: 'px1', type: 'plex', name: 'Mi Plex', server: srv, apiKey: 'PlexSecretTok88', plexToken: 'PlexSecretTok88', enabled: true },
                    { id: 'js1', type: 'json', name: 'Mi JSON', url: srv + '/remote_catalog.json', incremental: true, enabled: true }
                ];
                S.saveSettings(st);
                var dec = S.getSettings();
                var rawLS = localStorage.getItem(window.TizenStream.Config.STORAGE_KEYS.SETTINGS) || '';
                window.TizenStream.Parser.loadAllSources(dec, function (cat) {
                    var tsCh = cat.live.filter(function (c) { return c.format === 'MPEG-TS'; });
                    resolve({
                        movies: cat.movies.length,
                        series: cat.series.length,
                        anime: cat.anime.length,
                        live: cat.live.length,
                        tsCount: tsCh.length,
                        tokensEncrypted: rawLS.indexOf('EmbySecretKey99') === -1 && rawLS.indexOf('PlexSecretTok88') === -1 && rawLS.indexOf('enc_v2:') !== -1,
                        adapters: window.TizenStream.ProviderEngine.listAdapterTypes()
                    });
                });
            })""", base)
            assert uni_res["movies"] == 3 and uni_res["series"] == 1 and uni_res["anime"] == 1 and uni_res["tsCount"] == 1
            assert uni_res["tokensEncrypted"]
            print(f"[PASS] UE-4. Emby + Plex + JSON unificados + MPEG-TS + tokens enc_v2 OK ({uni_res})")
            passed += 1

            # UE-5: Sincronizacion incremental JSON (?since=...) y renovacion autorizada de enlaces caducados
            inc_renew = page.evaluate("""(srv) => new Promise(resolve => {
                var PE = window.TizenStream.ProviderEngine;
                var adp = PE.getAdapter('json');
                adp.loadItems({ id: 'js1', type: 'json', name: 'Mi JSON', url: srv + '/remote_catalog.json', incremental: true }, function (items, ok) {
                    var st = window.TizenStream.Storage.getSettings();
                    PE.refreshExpiredUrl({ providerType: 'plex', providerSourceId: 'px1', providerPartKey: '/library/parts/10/file.mp4' }, st, function (freshUrl) {
                        var customOk = PE.registerAdapter('custom_ota_test', { loadItems: function (s, cb) { cb([], true); } });
                        resolve({
                            incOk: ok && items.length === 1 && items[0].title === 'Estreno Incremental',
                            renewedOk: !!(freshUrl && freshUrl.indexOf('_r=') !== -1 && freshUrl.indexOf('X-Plex-Token=') !== -1),
                            customOtaAdapterOk: customOk && PE.listAdapterTypes().indexOf('custom_ota_test') !== -1
                        });
                    });
                });
            })""", base)
            assert inc_renew["incOk"] and inc_renew["renewedOk"] and inc_renew["customOtaAdapterOk"]
            print("[PASS] UE-5. Sync incremental (?since=), renovacion autorizada de enlaces y registerAdapter OTA OK")
            passed += 1

            # UE-6: Pestana Emby / Plex / JSON accesible desde Configuracion en TV + 0 pageerrors
            page.click('[data-section="settings"]')
            page.wait_for_timeout(400)
            page.click('[data-tab="emby_plex"]')
            page.wait_for_timeout(400)
            has_form = page.locator('[data-action="add-universal-provider"]').count() == 1
            assert has_form and len(page_errors) == 0, f"Errores: {page_errors}"
            print("[PASS] UE-6. Interfaz TV Emby/Plex/JSON en Configuracion + 0 pageerrors OK")
            passed += 1

            browser.close()
    finally:
        httpd.shutdown()

    print(f"\nUNIVERSAL ENGINE TEST SUMMARY: {passed}/7 PASSED (0 pageerrors)")


if __name__ == "__main__":
    run_suite()
