"""
browser_sniffer.py - Sniffer de red con Patchright (Chromium)
Intercepta flujos reales (.m3u8, master.txt, .mp4 y manifiestos #EXTM3U camuflados)
en proveedores embed protegidos con JavaScript/Cloudflare, seleccionando idioma.
"""

import asyncio
import time
from typing import Any, Dict, Optional, Tuple
from urllib.parse import urlparse

try:
    from patchright.async_api import Browser, Playwright, async_playwright
    PLAYWRIGHT_AVAILABLE = True
except ImportError:
    Browser = Any  # type: ignore
    Playwright = Any  # type: ignore
    async_playwright = None  # type: ignore
    PLAYWRIGHT_AVAILABLE = False

DEFAULT_USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) "
    "Chrome/131.0.0.0 Safari/537.36"
)

CACHE_TTL_SECONDS = 20 * 60  # 20 minutos

PLAY_SELECTORS = (
    ".vjs-big-play-button",
    ".jw-icon-display",
    ".jw-display-icon-container",
    ".plyr__control--overlaid",
    "#play-button",
    ".play-button",
    ".play-btn",
    "button[aria-label*='Play' i]",
    "button[title*='Play' i]",
    "[data-testid='play-button']",
)

_SNIFF_CACHE: Dict[str, Tuple[float, Dict[str, Any]]] = {}
_BROWSER_LOCK = asyncio.Lock()
_PLAYWRIGHT_INSTANCE: Optional[Playwright] = None
_BROWSER_INSTANCE: Optional[Browser] = None


def _origin_of(url: str) -> str:
    parsed = urlparse(url)
    if parsed.scheme and parsed.netloc:
        return f"{parsed.scheme}://{parsed.netloc}"
    return ""


def get_cached(cache_key: str) -> Optional[Dict[str, Any]]:
    if not cache_key:
        return None
    entry = _SNIFF_CACHE.get(cache_key)
    if not entry:
        return None
    expires_at, data = entry
    if time.time() > expires_at:
        _SNIFF_CACHE.pop(cache_key, None)
        return None
    return data


def set_cached(cache_key: str, data: Dict[str, Any]) -> None:
    if not cache_key or not data:
        return
    if len(_SNIFF_CACHE) > 250:
        now = time.time()
        expired = [k for k, v in _SNIFF_CACHE.items() if v[0] < now]
        for k in expired:
            _SNIFF_CACHE.pop(k, None)
    _SNIFF_CACHE[cache_key] = (time.time() + CACHE_TTL_SECONDS, data)


async def _get_browser() -> Optional[Browser]:
    global _PLAYWRIGHT_INSTANCE, _BROWSER_INSTANCE
    if not PLAYWRIGHT_AVAILABLE or async_playwright is None:
        print("[Sniffer] Patchright no esta instalado.", flush=True)
        return None

    async with _BROWSER_LOCK:
        if _BROWSER_INSTANCE is not None and _BROWSER_INSTANCE.is_connected():
            return _BROWSER_INSTANCE
        try:
            print("[Sniffer] Iniciando instancia persistente de Chromium (Patchright)...", flush=True)
            if _PLAYWRIGHT_INSTANCE is None:
                _PLAYWRIGHT_INSTANCE = await async_playwright().start()
            _BROWSER_INSTANCE = await _PLAYWRIGHT_INSTANCE.chromium.launch(
                headless=False,
                args=[
                    "--no-sandbox",
                    "--disable-dev-shm-usage",
                    "--disable-quic",
                    "--autoplay-policy=no-user-gesture-required",
                    "--mute-audio",
                ],
            )
            print("[Sniffer] Chromium persistente listo y en espera de peticiones.", flush=True)
            return _BROWSER_INSTANCE
        except Exception as exc:
            print(f"[Sniffer] Error al iniciar Chromium: {exc}", flush=True)
            return None


async def close_browser() -> None:
    global _PLAYWRIGHT_INSTANCE, _BROWSER_INSTANCE
    async with _BROWSER_LOCK:
        try:
            if _BROWSER_INSTANCE is not None:
                await _BROWSER_INSTANCE.close()
        except Exception:
            pass
        finally:
            _BROWSER_INSTANCE = None
        try:
            if _PLAYWRIGHT_INSTANCE is not None:
                await _PLAYWRIGHT_INSTANCE.stop()
        except Exception:
            pass
        finally:
            _PLAYWRIGHT_INSTANCE = None


def _is_candidate_video_response(url: str, content_type: str) -> bool:
    low_url = (url or "").lower()
    low_ct = (content_type or "").lower()

    if not low_url.startswith(("http://", "https://")):
        return False

    if any(
        bad in low_url
        for bad in ("thumb", "preview", "sprite", "poster", "blank.mp4", "intro.mp4", "ad_", "/ads/")
    ):
        return False

    if any(
        ct in low_ct
        for ct in ("application/vnd.apple.mpegurl", "application/x-mpegurl", "audio/mpegurl")
    ):
        return True

    if any(tok in low_url for tok in (".m3u8", "master.txt", "playlist.txt", "/playlist")):
        return True

    if "video/mp4" in low_ct or ".mp4" in low_url.split("?")[0]:
        return True

    return False


async def _try_select_language(page: Any, preferred_lang: str) -> None:
    """Intenta hacer clic en la pestana de idioma (Latino / Castellano / Ingles) del embed."""
    lang_code = (preferred_lang or "es-MX").lower()
    if "es-es" in lang_code or "castellano" in lang_code:
        keywords = ("castellano", "español", "espanol", "spain")
    elif "en" in lang_code:
        keywords = ("subtitulado", "ingles", "english", "sub")
    else:
        keywords = ("latino", "es-mx", "lat")

    frames = [page.main_frame] + [f for f in page.frames if f != page.main_frame]
    for frame in frames:
        for kw in keywords:
            try:
                loc = frame.locator(f"text=/{kw}/i").first
                if await loc.is_visible(timeout=250):
                    await loc.click(force=True, timeout=500)
                    await asyncio.sleep(0.8)
                    return
            except Exception:
                continue


async def _try_click_play_overlays(page: Any) -> None:
    frames = [page.main_frame] + [f for f in page.frames if f != page.main_frame]
    for frame in frames:
        for selector in PLAY_SELECTORS:
            try:
                loc = frame.locator(selector).first
                if await loc.is_visible(timeout=250):
                    await loc.click(force=True, timeout=500)
                    return
            except Exception:
                continue

    try:
        await page.mouse.click(640, 360)
    except Exception:
        pass


async def sniff_stream(
    embed_url: str,
    referer: str = "",
    cache_key: str = "",
    timeout_seconds: float = 12.0,
    preferred_lang: str = "es-MX",
) -> Optional[Dict[str, Any]]:
    target = (embed_url or "").strip()
    if not target.startswith(("http://", "https://")):
        return None

    max_timeout = min(max(3.0, float(timeout_seconds or 12.0)), 12.0)
    lang_norm = (preferred_lang or "es-MX").lower()
    url_cache_key = f"url:{target}:{lang_norm}"

    if cache_key:
        hit = get_cached(cache_key)
        if hit:
            print(f"[Sniffer] CACHE HIT ({cache_key}) -> {hit.get('stream_url')}", flush=True)
            return hit
    url_hit = get_cached(url_cache_key)
    if url_hit:
        print(f"[Sniffer] CACHE HIT (url) -> {url_hit.get('stream_url')}", flush=True)
        if cache_key:
            set_cached(cache_key, url_hit)
        return url_hit

    browser = await _get_browser()
    if browser is None:
        return None

    started_at = time.time()
    print(f"[Sniffer] Abriendo en Chromium (max {max_timeout:.0f}s, lang={preferred_lang}): {target}", flush=True)
    eff_referer = (referer or "").strip() or (_origin_of(target) + "/")
    loop = asyncio.get_running_loop()
    found_future: asyncio.Future = loop.create_future()

    context = await browser.new_context(
        viewport={"width": 1280, "height": 720},
        ignore_https_errors=True,
    )

    # Primero creamos la pestana principal y LUEGO bloqueamos popups
    page = await context.new_page()
    context.on("page", lambda popup: asyncio.create_task(popup.close()) if popup != page else None)

    async def _inspect_response(response: Any) -> None:
        if found_future.done():
            return
        try:
            resp_url = response.url
            status = response.status
            if status < 200 or status >= 400:
                return
            ctype = response.headers.get("content-type", "")
            matched = _is_candidate_video_response(resp_url, ctype)

            if not matched and status == 200 and any(
                k in ctype.lower() for k in ("text/plain", "application/octet-stream", "text/html")
            ):
                try:
                    cl = int(response.headers.get("content-length") or "0")
                    if cl <= 200000:
                        body = await response.text()
                        if body.lstrip().startswith("#EXTM3U"):
                            matched = True
                except Exception:
                    pass

            if matched and not found_future.done():
                req_headers = response.request.headers or {}
                captured_ref = req_headers.get("referer") or (_origin_of(page.url) + "/") or eff_referer
                captured_ua = req_headers.get("user-agent") or DEFAULT_USER_AGENT
                found_future.set_result(
                    {
                        "stream_url": resp_url,
                        "headers": {
                            "Referer": captured_ref,
                            "User-Agent": captured_ua,
                        },
                    }
                )
        except Exception:
            pass

    page.on("response", lambda r: asyncio.create_task(_inspect_response(r)))

    async def _run_sniff_flow() -> Optional[Dict[str, Any]]:
        try:
            await page.goto(target, wait_until="domcontentloaded", timeout=10000)
        except Exception as goto_err:
            print(f"[Sniffer] GOTO ERROR en {target}: {goto_err}", flush=True)

        await _try_select_language(page, preferred_lang)

        for _ in range(2):
            if found_future.done():
                break
            try:
                await asyncio.wait_for(asyncio.shield(found_future), timeout=1.5)
            except asyncio.TimeoutError:
                await _try_click_play_overlays(page)

        if not found_future.done():
            elapsed = time.time() - started_at
            remaining = max(1.0, max_timeout - elapsed)
            try:
                await asyncio.wait_for(asyncio.shield(found_future), timeout=remaining)
            except asyncio.TimeoutError:
                pass

        if found_future.done() and not found_future.cancelled():
            return found_future.result()
        return None

    try:
        try:
            result = await asyncio.wait_for(_run_sniff_flow(), timeout=max_timeout)
        except asyncio.TimeoutError:
            result = found_future.result() if (found_future.done() and not found_future.cancelled()) else None

        elapsed_total = time.time() - started_at
        if result:
            print(f"[Sniffer] OK ({elapsed_total:.1f}s) -> {result['stream_url']}", flush=True)
            set_cached(url_cache_key, result)
            if cache_key:
                set_cached(cache_key, result)
            return result

        title = ""
        try:
            title = await page.title()
        except Exception:
            pass
        frames = [f.url for f in page.frames if f.url and f.url != "about:blank"][:3]
        print(
            f"[Sniffer] SIN FLUJO ({elapsed_total:.1f}s) | title='{title}' | frames={frames}",
            flush=True,
        )
        return None
    finally:
        try:
            await page.close()
        except Exception:
            pass
        try:
            await context.close()
        except Exception:
            pass