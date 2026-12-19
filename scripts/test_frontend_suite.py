"""
test_frontend_suite.py - Suite automatizada de frontend TizenStream TV v10.1 (1920x1080)
Verifica en navegador Chromium sin backend (Modo Autonomo):
1. Arranque autonomo sin backend + Hero y filas horizontales
2. Navegacion por control remoto (flechas y Enter)
3. Buscador integrado sin tildes ni mayusculas
4. Persistencia de favoritos, progreso por episodio e historial (localStorage)
5. Panel de Diagnostico en Configuracion y exportacion de informe tecnico sin secretos
6. Reproduccion real de video MP4/HLS en navegador (HTML5 fallback)
"""

import functools
import http.server
import os
import socketserver
import threading
from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, format, *args):
        pass


def start_server():
    handler = functools.partial(QuietHandler, directory=ROOT)
    httpd = socketserver.TCPServer(("127.0.0.1", 0), handler)
    port = httpd.server_address[1]
    t = threading.Thread(target=httpd.serve_forever, daemon=True)
    t.start()
    return httpd, port


def run_suite():
    httpd, port = start_server()
    url = f"http://127.0.0.1:{port}/index.html"
    passed = 0
    page_errors = []

    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        ctx = browser.new_context(viewport={"width": 1920, "height": 1080})
        page = ctx.new_page()
        page.add_init_script("localStorage.setItem('ts_ota_state_v10', JSON.stringify({postponedVersion:'2026.12.18.3'}));")
        page.on("pageerror", lambda err: page_errors.append(str(err)))

        # 1. Inicio autonomo sin backend
        page.goto(url, wait_until="domcontentloaded", timeout=25000)
        page.wait_for_selector(".hero-banner", timeout=30000)
        page.wait_for_timeout(1500)
        rows = page.locator(".carousel-row").count()
        assert rows >= 4, f"Esperadas >=4 filas en Home, encontradas {rows}"
        ver = page.locator("#sidebar-version-txt").text_content().strip()
        assert ver == "v10.3.1", f"Version esperada v10.3.1, obtenida {ver}"
        print(f"[PASS] FE-1. Inicio autonomo sin backend OK (rows={rows}, version={ver})")
        passed += 1

        # 2. Navegacion por teclado (flechas + Enter)
        page.keyboard.press("ArrowDown")
        page.wait_for_timeout(200)
        page.keyboard.press("ArrowRight")
        page.wait_for_timeout(200)
        focused_cnt = page.locator(".focused").count()
        assert focused_cnt >= 1
        print("[PASS] FE-2. Navegacion por teclado / control remoto OK")
        passed += 1

        # 3. Buscador integrado normalizado
        page.click('[data-section="search"]')
        page.wait_for_timeout(600)
        page.fill("#search-input", "dragon ball")
        page.wait_for_timeout(700)
        res_cnt = page.locator("#search-results-grid .media-card").count()
        assert res_cnt >= 1, "Buscador debe localizar Dragon Ball"
        print(f"[PASS] FE-3. Buscador normalizado OK (Dragon Ball hits={res_cnt})")
        passed += 1

        # 4. Favoritos, historial, progreso por episodio y cuota localStorage
        storage_check = page.evaluate("""() => {
            var S = window.TizenStream.Storage;
            S.markAsWatched({ id: 'ep_test_01', title: 'Test Ep 1', type: 'series' });
            var pr = S.getProgressFor('ep_test_01');
            S.removeProgress('ep_test_01');
            var prAfter = S.getProgressFor('ep_test_01');
            var q = S.getStorageQuotaInfo();
            return { watched: !!(pr && pr.watched), removed: !prAfter, quotaOk: q.maxKb === 5120 };
        }""")
        assert storage_check["watched"] and storage_check["removed"] and storage_check["quotaOk"]
        print("[PASS] FE-4. Persistencia por episodio, markAsWatched, removeProgress y cuota OK")
        passed += 1

        # 5. Panel de Diagnostico en Configuracion + exportacion segura sin secretos
        if page.locator("#update-modal:not(.hidden)").count() > 0:
            page.click("#update-later-btn")
            page.wait_for_timeout(200)
        page.click('[data-section="settings"]')
        page.wait_for_timeout(600)
        page.click('[data-tab="diagnostics"]')
        page.wait_for_timeout(500)
        page.click('[data-action="export-diagnostics"]')
        page.wait_for_timeout(500)
        diag_text = page.locator(".settings-panel").text_content()
        assert "v10.3.1" in diag_text and "tmdb_api_key" not in diag_text.lower()
        print("[PASS] FE-5. Panel de Diagnostico e informe tecnico sin secretos OK")
        passed += 1

        # 6. Reproduccion real de episodio en navegador (HTML5 fallback)
        page.click('[data-section="series"]')
        page.wait_for_timeout(800)
        page.locator("#active-grid-track .media-card").first.click()
        page.wait_for_timeout(900)
        ep_cards = page.locator(".episode-card").count()
        assert ep_cards >= 1
        page.click("#details-play-btn")
        page.wait_for_timeout(2000)
        video_src = page.locator("#html5-player").evaluate("el => el.currentSrc || el.src || ''")
        assert bool(video_src), "Video debe recibir URL real reproducible"
        page.evaluate("window.TizenStream.Player.stop()")
        print(f"[PASS] FE-6. Reproduccion real navegador OK (episodes={ep_cards}, src={video_src[:65]}...)")
        passed += 1

        # 7. Tiempo de espera 30.000 ms + cancelacion inmediata por control remoto sin bloqueo
        t_cfg = page.evaluate("""() => ({
            cfgTimeout: window.TizenStream.Config.FAILOVER_TIMEOUT_MS,
            playerTimeout: window.TizenStream.Player.getFailoverTimeoutMs()
        })""")
        assert t_cfg["cfgTimeout"] == 30000 and t_cfg["playerTimeout"] == 30000
        page.evaluate("""() => {
            window.TizenStream.Player.play({
                id: 'slow_test_01',
                title: 'Prueba Espera 30s',
                type: 'live',
                isLive: true,
                url: 'https://10.255.255.1/slow.m3u8',
                mirrors: ['https://10.255.255.1/slow.m3u8', 'https://10.255.255.1/backup.m3u8']
            }, [], 0);
        }""")
        page.wait_for_timeout(400)
        active_before = page.evaluate("window.TizenStream.Player.isActive()")
        credit_during_play = page.locator("#creator-credit").is_visible()
        page.evaluate("window.TizenStream.Player.handleBack()")
        page.wait_for_timeout(200)
        active_after = page.evaluate("window.TizenStream.Player.isActive()")
        assert active_before and (not active_after), "Debe cancelar la espera de 30s inmediatamente con Return"
        print("[PASS] FE-7. Tiempo de espera 30.000 ms y cancelacion inmediata con control remoto OK")
        passed += 1

        # 8. Creditos del creador exactos en parte inferior derecha (visible en portal, oculto en reproduccion)
        credit_visible_portal = page.locator("#creator-credit").is_visible()
        credit_text = page.locator("#creator-credit").text_content().strip()
        credit_box = page.locator("#creator-credit").bounding_box()
        assert credit_visible_portal and (not credit_during_play)
        assert credit_text == "Creado por Jans Jimenez", f"Texto de credito inesperado: {credit_text}"
        assert credit_box and credit_box["x"] > 1400 and credit_box["y"] > 950
        print(f"[PASS] FE-8. Creditos '{credit_text}' en inferior derecha (visible portal, oculto video) OK")
        passed += 1

        # 9. Nuevo logo oficial 1:1 en esquina superior izquierda e icon.png 512x512 en raiz
        logo_info = page.evaluate("""() => {
            var img = document.getElementById('app-brand-logo');
            if (!img) return null;
            var r = img.getBoundingClientRect();
            return {
                src: img.getAttribute('src'),
                complete: img.complete,
                nw: img.naturalWidth,
                nh: img.naturalHeight,
                x: r.left,
                y: r.top,
                w: r.width,
                h: r.height
            };
        }""")
        icon_bytes = open(os.path.join(ROOT, "icon.png"), "rb").read()
        icon_w = int.from_bytes(icon_bytes[16:20], "big")
        icon_h = int.from_bytes(icon_bytes[20:24], "big")
        assert logo_info and logo_info["complete"] and logo_info["nw"] == 256 and logo_info["nh"] == 256
        assert logo_info["x"] < 120 and logo_info["y"] < 120 and abs(logo_info["w"] - logo_info["h"]) <= 1
        assert icon_bytes[:8] == b"\x89PNG\r\n\x1a\n" and icon_w == 512 and icon_h == 512
        print(f"[PASS] FE-9. Logo oficial verificado (portal={logo_info['nw']}x{logo_info['nh']}, icon.png={icon_w}x{icon_h}) OK")
        passed += 1

        browser.close()

    httpd.shutdown()
    assert len(page_errors) == 0, f"Errores JS detectados: {page_errors}"
    print(f"\nALL_FRONTEND_TESTS_PASSED: {passed}/{passed} (0 pageerrors)")


if __name__ == "__main__":
    run_suite()
