import functools
import hashlib
import http.server
import json
import os
import re
import sys
import threading
import time
import unicodedata
from playwright.sync_api import sync_playwright

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
sys.path.insert(0, os.path.join(ROOT, "scripts"))
import sign_ota_manifest as signer  # noqa: E402


class MockOtaState:
    def __init__(self):
        self.mode = "available"  # available | up_to_date | server_503 | download_500 | corrupt_sha | invalid_sig | invalid_alg | wgt_required
        self.payload_bytes = json.dumps({
            "version": "10.2.0",
            "content_version": "2026.12.19.1",
            "generated_at": int(time.time()),
            "channels": [
                {
                    "id": "ota_ch_pe_1",
                    "title": "TV Peru OTA Test",
                    "url": "https://example.org/tvperu.m3u8",
                    "mirrors": ["https://example.org/tvperu.m3u8"],
                    "countryCode": "PE",
                    "countryName": "Peru",
                    "liveCategory": "Peru"
                }
            ],
            "movies": [],
            "series": [],
            "anime": []
        }).encode("utf-8")
        self.valid_sha = hashlib.sha256(self.payload_bytes).hexdigest()

    def build_manifest(
        self,
        base_url,
        content_version="2026.12.19.1",
        wgt_version="10.3.1",
        min_wgt_version="10.3.0",
        update_type="ota_content",
        tamper_sig=False,
        tamper_alg=False,
        override_sha=None,
    ):
        sha = override_sha or self.valid_sha
        size_b = len(self.payload_bytes)
        manifest = {
            "version": content_version,
            "content_version": content_version,
            "wgt_version": wgt_version,
            "min_compatible_version": min_wgt_version,
            "release_date": "2026-12-19",
            "update_type": update_type,
            "changelog": [
                "Actualizacion de prueba OTA " + content_version,
                "Firmada criptograficamente con RSA-2048."
            ],
            "download_url": f"{base_url}/ota_payload.json",
            "download_size_bytes": size_b,
            "sha256": sha,
            "signature": {
                "algorithm": "SHA256-MANIFEST-SIG-V1" if tamper_alg else signer.ALG,
                "key_id": signer.KEY_ID,
                "value": ""
            },
            "components": {
                "catalog": {"enabled": True, "type": "autonomous_catalog_json"},
                "config": {"enabled": True, "overrides": {"otaApplied": True}},
                "css": {"enabled": True, "override_css": "/* ota css ok */"},
                "translations": {"enabled": True, "locale": "es-MX", "overrides": {}}
            }
        }
        canonical = signer.build_canonical_message(manifest)
        sig_hex = signer.sign_rsa_pkcs1v15_sha256(canonical, signer.DEFAULT_PRIVATE_KEY)
        if tamper_sig:
            # Flip 1 nibble in the RSA-2048 signature
            first = "1" if sig_hex[0] != "1" else "2"
            sig_hex = first + sig_hex[1:]
        manifest["signature"]["value"] = sig_hex
        return manifest


def start_mock_ota_server(ota_state):
    class Handler(http.server.SimpleHTTPRequestHandler):
        def log_message(self, fmt, *args):
            pass

        def do_GET(self):
            path = self.path.split("?", 1)[0]
            base_url = f"http://127.0.0.1:{self.server.server_address[1]}"

            if path == "/mock_version.json":
                if ota_state.mode == "server_503":
                    self.send_response(503)
                    self.end_headers()
                    self.wfile.write(b"Service Unavailable")
                    return
                if ota_state.mode == "up_to_date":
                    manifest = ota_state.build_manifest(base_url, content_version="2026.12.18.1")
                elif ota_state.mode == "invalid_sig":
                    manifest = ota_state.build_manifest(base_url, content_version="2026.12.19.1", tamper_sig=True)
                elif ota_state.mode == "invalid_alg":
                    manifest = ota_state.build_manifest(base_url, content_version="2026.12.19.1", tamper_alg=True)
                elif ota_state.mode == "wgt_required":
                    manifest = ota_state.build_manifest(base_url, content_version="2026.12.20.1", min_wgt_version="11.0.0")
                elif ota_state.mode == "corrupt_sha":
                    manifest = ota_state.build_manifest(base_url, content_version="2026.12.19.1", override_sha="a" * 64)
                else:
                    manifest = ota_state.build_manifest(base_url, content_version="2026.12.19.1")
                body = json.dumps(manifest).encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                return

            if path == "/ota_payload.json":
                if ota_state.mode == "download_500":
                    self.send_response(500)
                    self.end_headers()
                    self.wfile.write(b"Interrupted")
                    return
                body = ota_state.payload_bytes
                self.send_response(200)
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                return

            return super().do_GET()

    handler_cls = functools.partial(Handler, directory=ROOT)
    httpd = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler_cls)
    port = httpd.server_address[1]
    t = threading.Thread(target=httpd.serve_forever, daemon=True)
    t.start()
    return httpd, port


def run_ota_tests():
    ota_state = MockOtaState()
    httpd, port = start_mock_ota_server(ota_state)
    base_url = f"http://127.0.0.1:{port}"
    manifest_url = f"{base_url}/mock_version.json"
    page_errors = []
    passed = 0

    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(headless=True)
            context = browser.new_context(viewport={"width": 1920, "height": 1080})
            page = context.new_page()
            page.on("pageerror", lambda exc: page_errors.append(str(exc)))

            page.goto(f"{base_url}/index.html", wait_until="domcontentloaded", timeout=20000)
            page.wait_for_timeout(1500)

            page.evaluate("""(mUrl) => {
                var S = window.TizenStream.Storage;
                var favs = S.getFavorites();
                favs['fav_user_keep'] = { id: 'fav_user_keep', title: 'Mi Favorito Personal', type: 'movies' };
                S.saveFavorites(favs);
                S.addToHistory({ id: 'hist_user_keep', title: 'Mi Historial Personal', type: 'series' });
                S.saveProgress({ id: 'prog_user_keep', title: 'Mi Progreso Personal', type: 'series' }, 420000, 1200000);
                var st = S.getSettings();
                st.preferredQuality = '720';
                S.saveSettings(st);
                window.TizenStream.UpdateManager.setManifestUrl(mUrl);
            }""", manifest_url)

            # Verify ES5 SHA-256 and real root version.json RSA-2048 signature in Chromium
            real_manifest = json.load(open(os.path.join(ROOT, "version.json"), encoding="utf-8"))
            es5_crypto = page.evaluate("""(m) => {
                var U = window.TizenStream.UpdateManager;
                var shaOk = U.sha256Hex('abc');
                var sigCheck = U.verifyManifestSignature(m);
                var tampered = JSON.parse(JSON.stringify(m));
                tampered.content_version = '9999.01.01.1';
                var tamperedCheck = U.verifyManifestSignature(tampered);
                return { sha: shaOk, realSigOk: sigCheck.ok, tamperedRejected: !tamperedCheck.ok };
            }""", real_manifest)
            assert es5_crypto["sha"] == hashlib.sha256(b"abc").hexdigest()
            assert es5_crypto["realSigOk"] and es5_crypto["tamperedRejected"]

            # 1. Deteccion de nueva version disponible + texto exacto del modal
            ota_state.mode = "available"
            res1 = page.evaluate("""() => new Promise(resolve => {
                window.TizenStream.UpdateManager.checkForUpdates({ manual: true, onDone: resolve });
            })""")
            page.wait_for_timeout(200)
            modal_visible = page.locator("#update-modal:not(.hidden)").count() == 1
            modal_title = page.locator("#update-modal-title").text_content().strip()
            btn_accept_txt = page.locator("#update-accept-btn").text_content().strip()
            btn_later_txt = page.locator("#update-later-btn").text_content().strip()
            assert res1["ok"] and res1["updateAvailable"] and modal_visible
            assert modal_title == "Hay una actualización pendiente. ¿Deseas actualizar ahora?"
            assert btn_accept_txt == "Actualizar ahora" and btn_later_txt == "Más tarde"
            print("[PASS] OTA-1. Deteccion de nueva version y modal exacto con botones OK")
            passed += 1

            # 2. Actualizacion pospuesta (Mas tarde)
            page.click("#update-later-btn")
            page.wait_for_timeout(200)
            assert page.locator("#update-modal.hidden").count() == 1
            st2 = page.evaluate("window.TizenStream.UpdateManager.getStatus()")
            assert st2["wgtVersion"] == "10.3.1" and st2["otaContentVersion"] == "2026.12.18.1"
            print("[PASS] OTA-2. Actualizacion pospuesta (Mas tarde) OK")
            passed += 1

            # 3. Sin actualizacion disponible
            ota_state.mode = "up_to_date"
            res3 = page.evaluate("""() => new Promise(resolve => {
                window.TizenStream.UpdateManager.checkForUpdates({ manual: true, onDone: resolve });
            })""")
            assert res3["ok"] and not res3["updateAvailable"]
            print("[PASS] OTA-3. Sin actualizacion disponible (up_to_date) OK")
            passed += 1

            # 4. Servidor no disponible (HTTP 503)
            ota_state.mode = "server_503"
            res4 = page.evaluate("""() => new Promise(resolve => {
                window.TizenStream.UpdateManager.checkForUpdates({ manual: true, onDone: resolve });
            })""")
            assert (not res4["ok"]) and res4["status"] == "error"
            print("[PASS] OTA-4. Servidor no disponible (HTTP 503) manejado sin bloqueo OK")
            passed += 1

            # 5. Firma criptografica RSA-2048 manipulada (1 bit) -> rechazada
            ota_state.mode = "invalid_sig"
            page.evaluate("""() => new Promise(resolve => {
                window.TizenStream.UpdateManager.checkForUpdates({ manual: true, onDone: resolve });
            })""")
            res5 = page.evaluate("""() => new Promise(resolve => {
                window.TizenStream.UpdateManager.applyUpdate(null,
                    okRes => resolve({ ok: true, res: okRes }),
                    errMsg => resolve({ ok: false, err: errMsg })
                );
            })""")
            assert (not res5["ok"]) and "rsa-2048" in res5["err"].lower()
            page.evaluate("window.TizenStream.UpdateManager.hideUpdateModal()")
            print(f"[PASS] OTA-5. Firma RSA-2048 manipulada (1 bit) rechazada OK")
            passed += 1

            # 6. Descarga interrumpida (HTTP 500) -> rollback automatico
            ota_state.mode = "download_500"
            page.evaluate("""() => new Promise(resolve => {
                window.TizenStream.UpdateManager.checkForUpdates({ manual: true, onDone: resolve });
            })""")
            res6 = page.evaluate("""() => new Promise(resolve => {
                window.TizenStream.UpdateManager.applyUpdate(null,
                    okRes => resolve({ ok: true, res: okRes }),
                    errMsg => resolve({ ok: false, err: errMsg })
                );
            })""")
            st6 = page.evaluate("window.TizenStream.UpdateManager.getStatus()")
            assert (not res6["ok"]) and st6["status"] == "rolled_back" and st6["otaContentVersion"] == "2026.12.18.1"
            page.evaluate("window.TizenStream.UpdateManager.hideUpdateModal()")
            print("[PASS] OTA-6. Descarga interrumpida (HTTP 500) + rollback OK")
            passed += 1

            # 7. Archivo corrupto (SHA-256 distinto con firma valida del manifiesto alterado) -> rollback
            ota_state.mode = "corrupt_sha"
            page.evaluate("""() => new Promise(resolve => {
                window.TizenStream.UpdateManager.checkForUpdates({ manual: true, onDone: resolve });
            })""")
            res7 = page.evaluate("""() => new Promise(resolve => {
                window.TizenStream.UpdateManager.applyUpdate(null,
                    okRes => resolve({ ok: true, res: okRes }),
                    errMsg => resolve({ ok: false, err: errMsg })
                );
            })""")
            st7 = page.evaluate("window.TizenStream.UpdateManager.getStatus()")
            assert (not res7["ok"]) and "sha-256" in res7["err"].lower() and st7["status"] == "rolled_back"
            page.evaluate("window.TizenStream.UpdateManager.hideUpdateModal()")
            print("[PASS] OTA-7. Archivo corrupto (SHA-256 invalido) + rollback OK")
            passed += 1

            # 8. Actualizacion aceptada (RSA-2048 + SHA-256) + independencia WGT vs OTA
            ota_state.mode = "available"
            page.evaluate("""() => new Promise(resolve => {
                window.TizenStream.UpdateManager.checkForUpdates({ manual: true, onDone: resolve });
            })""")
            res8 = page.evaluate("""() => new Promise(resolve => {
                window.TizenStream.UpdateManager.applyUpdate(null,
                    okRes => resolve({ ok: true, res: okRes }),
                    errMsg => resolve({ ok: false, err: errMsg })
                );
            })""")
            page.wait_for_timeout(450)
            st8 = page.evaluate("window.TizenStream.UpdateManager.getStatus()")
            side_ver = page.locator("#sidebar-version-txt").text_content().strip()
            assert res8["ok"] and st8["otaContentVersion"] == "2026.12.19.1"
            assert st8["wgtVersion"] == "10.3.1" and side_ver == "v10.3.1", "WGT version debe permanecer independiente del contenido OTA"
            print("[PASS] OTA-8. Actualizacion RSA-2048 aplicada (OTA=2026.12.19.1, WGT inmutable=v10.3.1) OK")
            passed += 1

            # 9. Recuperacion / rollback a version de contenido anterior
            rb = page.evaluate("window.TizenStream.UpdateManager.rollback('Prueba de recuperacion')")
            st9 = page.evaluate("window.TizenStream.UpdateManager.getStatus()")
            assert rb["ok"] and rb["restoredContentVersion"] == "2026.12.18.1" and st9["wgtVersion"] == "10.3.1"
            print("[PASS] OTA-9. Rollback de contenido OTA (2026.12.19.1 -> 2026.12.18.1, WGT=10.3.1) OK")
            passed += 1

            # 10. Preservacion estricta de datos personales
            user_data = page.evaluate("""() => {
                var S = window.TizenStream.Storage;
                var favs = S.getFavorites();
                var hist = S.getHistoryList();
                var prog = S.getProgressFor('prog_user_keep');
                var cfg = S.getSettings();
                var hasHist = false;
                for (var i = 0; i < hist.length; i++) {
                    if (hist[i] && hist[i].id === 'hist_user_keep') { hasHist = true; break; }
                }
                return {
                    favOk: !!favs['fav_user_keep'],
                    histOk: hasHist,
                    progOk: !!(prog && prog.currentMs === 420000),
                    cfgOk: cfg.preferredQuality === '720'
                };
            }""")
            assert all(user_data.values()), f"Datos personales alterados: {user_data}"
            print("[PASS] OTA-10. Datos personales preservados (favoritos, historial, progreso, ajustes) OK")
            passed += 1

            # 11. Reproduccion activa NO interrumpida
            ota_state.mode = "available"
            res11 = page.evaluate("""() => new Promise(resolve => {
                var U = window.TizenStream.UpdateManager;
                U.init({
                    manifestUrl: U.getStatus().manifestUrl,
                    autoCheck: false,
                    isPlaying: function () { return true; }
                });
                U.checkForUpdates({ manual: true, onDone: function (r) {
                    resolve({ modalWhilePlaying: U.isModalOpen(), deferred: U.getStatus().deferredModal, ok: r.ok });
                }});
            })""")
            assert res11["ok"] and (not res11["modalWhilePlaying"]) and res11["deferred"]
            print("[PASS] OTA-11. Reproduccion activa NO interrumpida (modal diferido) OK")
            passed += 1

            # 12. Algoritmo degradado (no RSA-2048) rechazado
            ota_state.mode = "invalid_alg"
            page.evaluate("""() => new Promise(resolve => {
                window.TizenStream.UpdateManager.checkForUpdates({ manual: true, silent: true, onDone: resolve });
            })""")
            res12 = page.evaluate("""() => new Promise(resolve => {
                window.TizenStream.UpdateManager.applyUpdate(null,
                    okRes => resolve({ ok: true, res: okRes }),
                    errMsg => resolve({ ok: false, err: errMsg })
                );
            })""")
            assert (not res12["ok"]) and "no autorizado" in res12["err"].lower()
            print("[PASS] OTA-12. Algoritmo degradado (no RSA-2048) rechazado OK")
            passed += 1

            # 13. Incompatibilidad de paquete WGT (min_compatible_version > wgtVersion) -> wgt_required
            ota_state.mode = "wgt_required"
            res13 = page.evaluate("""() => new Promise(resolve => {
                window.TizenStream.UpdateManager.checkForUpdates({ manual: true, silent: true, onDone: resolve });
            })""")
            assert (not res13["ok"]) and res13.get("wgtRequired") is True
            print("[PASS] OTA-13. Incompatibilidad WGT detectada (wgt_required sin corromper app) OK")
            passed += 1

            # 14. Integridad del catalogo autonomo ampliado: 0 canales duplicados y VOD ampliado
            auto = json.load(open(os.path.join(ROOT, "data", "autonomous_catalog.json"), encoding="utf-8"))
            seen_ch = set()
            for ch in auto.get("channels", []):
                s = unicodedata.normalize("NFKD", str(ch.get("title", ""))).encode("ascii", "ignore").decode("ascii").lower()
                s = re.sub(r"\b(hd|fhd|uhd|4k|sd|tv|live|en vivo|latam|espanol|geo-blocked)\b", "", s)
                s = re.sub(r"[^a-z0-9]+", " ", s).strip()
                k = (s, (ch.get("countryCode") or "INT").upper())
                assert k not in seen_ch, f"Canal duplicado detectado: {ch.get('title')}"
                seen_ch.add(k)
            assert len(auto.get("movies", [])) >= 200 and len(auto.get("series", [])) >= 90 and len(auto.get("anime", [])) >= 80
            print(f"[PASS] OTA-14. Catalogo autonomo ampliado y 0 duplicados OK (ch={len(seen_ch)}, mov={len(auto['movies'])}, ser={len(auto['series'])}, anime={len(auto['anime'])})")
            passed += 1

            # 15. Bootstrap Loader A/B real: instalar bundle HTML+CSS+JS en ranura A + page.reload()
            cfg_code = open(os.path.join(ROOT, "js", "config.js"), encoding="utf-8").read() + "\nwindow.__OTA_AB_JS_MARKER__ = 'SLOT_A_JS_OK';\n"
            css_code = "body { background-color: #0B0D12; } /* OTA_AB_CSS_MARKER_A */"
            ab_bundle_a = json.dumps({
                "schema": "tizenstream-ota-ab-v1",
                "version": "2026.12.20.1",
                "content_version": "2026.12.20.1",
                "css": {"sha256": hashlib.sha256(css_code.encode("utf-8")).hexdigest(), "code": css_code},
                "js": {"js/config.js": {"sha256": hashlib.sha256(cfg_code.encode("utf-8")).hexdigest(), "code": cfg_code}},
                "html_patches": {"topbar-clock": "OTA-A"},
                "assets": {"badge": "vA"},
                "config": {"abSlotTest": "A"}
            }).encode("utf-8")
            ota_state.payload_bytes = ab_bundle_a
            ota_state.valid_sha = hashlib.sha256(ab_bundle_a).hexdigest()
            ab_manifest_a = ota_state.build_manifest(base_url, content_version="2026.12.20.1", update_type="ota_ab_bundle")
            res15 = page.evaluate("""(m) => new Promise(resolve => {
                window.TizenStream.UpdateManager.applyUpdate(m,
                    okRes => resolve({ ok: true, res: okRes }),
                    errMsg => resolve({ ok: false, err: errMsg }),
                    { autoReload: false }
                );
            })""", ab_manifest_a)
            assert res15["ok"] and res15["res"]["activatedSlot"] == "A", f"Fallo activacion ranura A: {res15}"
            page.reload(wait_until="domcontentloaded", timeout=20000)
            page.wait_for_timeout(1400)
            boot_a = page.evaluate("""() => ({
                slot: window.TizenStream.BootstrapLoader.getRuntimeInfo().activeSlot,
                confirmed: window.TizenStream.BootstrapLoader.getRuntimeInfo().bootConfirmed,
                jsMarker: window.__OTA_AB_JS_MARKER__ || '',
                cssApplied: !!(document.getElementById('ota-ab-styles') && document.getElementById('ota-ab-styles').textContent.indexOf('OTA_AB_CSS_MARKER_A') !== -1),
                wgtVer: window.TizenStream.UpdateManager.getStatus().wgtVersion,
                otaVer: window.TizenStream.UpdateManager.getStatus().otaContentVersion
            })""")
            assert boot_a["slot"] == "A" and boot_a["confirmed"] and boot_a["jsMarker"] == "SLOT_A_JS_OK" and boot_a["cssApplied"]
            assert boot_a["wgtVer"] == "10.3.1" and boot_a["otaVer"] == "2026.12.20.1"
            print("[PASS] OTA-15. Bootstrap A/B real: HTML+CSS+JS ejecutados desde ranura A tras reload OK")
            passed += 1

            # 16. Alternancia de doble ranura A -> B
            cfg_code_b = open(os.path.join(ROOT, "js", "config.js"), encoding="utf-8").read() + "\nwindow.__OTA_AB_JS_MARKER__ = 'SLOT_B_JS_OK';\n"
            ab_bundle_b = json.dumps({
                "schema": "tizenstream-ota-ab-v1",
                "version": "2026.12.21.1",
                "content_version": "2026.12.21.1",
                "css": {"sha256": hashlib.sha256(css_code.encode("utf-8")).hexdigest(), "code": css_code},
                "js": {"js/config.js": {"sha256": hashlib.sha256(cfg_code_b.encode("utf-8")).hexdigest(), "code": cfg_code_b}},
                "html_patches": {},
                "assets": {"badge": "vB"}
            }).encode("utf-8")
            ota_state.payload_bytes = ab_bundle_b
            ota_state.valid_sha = hashlib.sha256(ab_bundle_b).hexdigest()
            ab_manifest_b = ota_state.build_manifest(base_url, content_version="2026.12.21.1", update_type="ota_ab_bundle")
            res16 = page.evaluate("""(m) => new Promise(resolve => {
                window.TizenStream.UpdateManager.applyUpdate(m,
                    okRes => resolve({ ok: true, res: okRes }),
                    errMsg => resolve({ ok: false, err: errMsg }),
                    { autoReload: false }
                );
            })""", ab_manifest_b)
            assert res16["ok"] and res16["res"]["activatedSlot"] == "B" and res16["res"]["previousSlot"] == "A"
            page.reload(wait_until="domcontentloaded", timeout=20000)
            page.wait_for_timeout(1400)
            boot_b = page.evaluate("({ slot: window.TizenStream.BootstrapLoader.getRuntimeInfo().activeSlot, jsMarker: window.__OTA_AB_JS_MARKER__ || '' })")
            assert boot_b["slot"] == "B" and boot_b["jsMarker"] == "SLOT_B_JS_OK"
            print("[PASS] OTA-16. Alternancia doble ranura A -> B verificada tras reload OK")
            passed += 1

            # 17. Watchdog anti-brick: fallo en ranura B (bootAttempts >= 2) -> rollback automatico a ranura sana A/factory
            page.evaluate("""() => {
                var B = window.TizenStream.BootstrapLoader;
                var ptr = B.readPointer();
                ptr.activeSlot = 'B';
                ptr.lastGoodSlot = 'A';
                ptr.bootAttempts = 2;
                B.writePointer(ptr);
            }""")
            page.reload(wait_until="domcontentloaded", timeout=20000)
            page.wait_for_timeout(1400)
            rb_info = page.evaluate("""() => ({
                slot: window.TizenStream.BootstrapLoader.getRuntimeInfo().activeSlot,
                reason: window.TizenStream.BootstrapLoader.getRuntimeInfo().lastRollbackReason,
                favKept: !!window.TizenStream.Storage.getFavorites()['fav_user_keep']
            })""")
            assert rb_info["slot"] == "A" and rb_info["favKept"] and "limite de intentos" in rb_info["reason"].lower()
            assert len(page_errors) == 0, f"Errores JS detectados: {page_errors}"
            print(f"[PASS] OTA-17. Watchdog anti-brick rollback automatico B -> A con datos intactos OK")
            passed += 1

            browser.close()
    finally:
        httpd.shutdown()

    print(f"\nOTA TEST SUMMARY: {passed}/17 PASSED (0 pageerrors)")


if __name__ == "__main__":
    run_ota_tests()
