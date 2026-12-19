/* ==========================================================================
   player.js - Reproductor Hibrido Profesional (webapis.avplay + HTML5/HLS.js)
   Diferenciacion inteligente Live vs VOD, Continuar viendo automatico,
   Guia EPG, Zapping flotante, Pistas Audio/Subtitulos y Siguiente Episodio.
   100% ES5 puro (Chrome 47 / Samsung UN50MU6103 Tizen 3.0)
   ========================================================================== */

(function (window) {
    'use strict';

    window.TizenStream = window.TizenStream || {};

    var CFG = window.TizenStream.Config;

    var state = {
        active: false,
        engine: 'html5',
        isPlaying: false,
        isPaused: false,
        currentItem: null,
        mirrors: [],
        mirrorLabels: [],
        mirrorIndex: 0,
        currentMirrorRawUrl: '',
        mirrorProxyUsed: false,
        mirrorDirectFallbackUsed: false,
        failoverTimer: null,
        stallTimer: null,
        lastProgressMs: -1,
        stallTicks: 0,
        retryLevel: 0,
        playSessionId: 0,
        resolverXhr: null,
        resolverBaseUrl: CFG.DEFAULT_RESOLVER_URL || 'http://127.0.0.1:8000',
        playlist: [],
        playlistIndex: -1,
        currentTimeMs: 0,
        durationMs: 0,
        resumeMs: 0,
        lastSavedAt: 0,
        osdTimer: null,
        zapTimer: null,
        numBuffer: '',
        numTimer: null,
        reconnectAttempted: false,
        subtitleTimer: null,
        hlsInstance: null,
        dashInstance: null,
        audioTracks: [],
        subtitleTracks: [],
        selectedAudio: -1,
        selectedSubtitle: -1,
        qualityLevels: [],
        selectedQualityMode: 'auto', // 'auto' | 'max' | 'level:<index>'
        activeQualityLabel: 'Auto',
        preferredLang: 'es-MX',
        preferredQuality: 'auto', // 'max' | 'auto' | '720' | '480'
        playbackMode: 'normal', // 'normal' | 'fluido'
        audioNoVideoTicks: 0,
        freezeRecoveryCount: 0,
        callbacks: {
            onClose: null,
            onToggleFavorite: null,
            isFavorite: null,
            onChannelOffline: null
        }
    };

    // Clasifica y etiqueta pistas de audio/subtitulos de forma clara para el usuario
    function classifyTrackLanguage(rawLang, rawName) {
        var combined = (String(rawLang || '') + ' ' + String(rawName || '')).toLowerCase()
            .replace(/[áà]/g, 'a').replace(/[éè]/g, 'e').replace(/[íì]/g, 'i').replace(/[óò]/g, 'o').replace(/[úù]/g, 'u').replace(/ñ/g, 'n');

        if (combined.indexOf('419') !== -1 || combined.indexOf('es-mx') !== -1 ||
            combined.indexOf('es_mx') !== -1 || combined.indexOf('es-la') !== -1 ||
            combined.indexOf('latino') !== -1 || /\blat\b|\bmx\b/.test(combined)) {
            return { key: 'latino', label: 'Espanol Latino' };
        }
        if (combined.indexOf('es-es') !== -1 || combined.indexOf('es_es') !== -1 ||
            combined.indexOf('castellano') !== -1 || combined.indexOf('espana') !== -1 ||
            combined.indexOf('spain') !== -1 || /\bcast\b|\besp\b/.test(combined)) {
            return { key: 'spain', label: 'Espanol Espana' };
        }
        if (combined.indexOf('espanol') !== -1 || combined.indexOf('spanish') !== -1 || /\b(es|spa)\b/.test(combined)) {
            return { key: 'spanish', label: 'Espanol' };
        }
        if (combined.indexOf('english') !== -1 || combined.indexOf('ingles') !== -1 || /\b(en|eng|en-us|en-gb)\b/.test(combined)) {
            return { key: 'english', label: 'Ingles' };
        }
        if (combined.indexOf('japanese') !== -1 || combined.indexOf('japones') !== -1 || /\b(ja|jpn)\b/.test(combined)) {
            return { key: 'japanese', label: 'Japones' };
        }
        if (combined.indexOf('portug') !== -1 || /\b(pt|por)\b/.test(combined)) {
            return { key: 'portuguese', label: 'Portugues' };
        }
        if (combined.indexOf('french') !== -1 || combined.indexOf('frances') !== -1 || /\b(fr|fre|fra)\b/.test(combined)) {
            return { key: 'french', label: 'Frances' };
        }
        var fallback = String(rawName || rawLang || '').replace(/^\s+|\s+$/g, '');
        return { key: 'other', label: fallback ? fallback.toUpperCase() : 'Pista' };
    }

    function findPreferredAudioTrackIndex(tracks) {
        if (!tracks || tracks.length === 0) { return -1; }
        var primaryKey = (state.preferredLang === 'es-ES') ? 'spain' : 'latino';
        var i;
        for (i = 0; i < tracks.length; i++) {
            if (tracks[i].langKey === primaryKey) { return tracks[i].index; }
        }
        for (i = 0; i < tracks.length; i++) {
            if (tracks[i].langKey === 'spanish') { return tracks[i].index; }
        }
        return -1;
    }

    function el(id) {
        return document.getElementById(id);
    }

    function hasClass(node, cls) {
        if (!node || !node.className) { return false; }
        return (' ' + node.className + ' ').indexOf(' ' + cls + ' ') !== -1;
    }

    function addClass(node, cls) {
        if (!node || hasClass(node, cls)) { return; }
        node.className = (node.className ? node.className + ' ' : '') + cls;
    }

    function removeClass(node, cls) {
        if (!node || !node.className) { return; }
        node.className = (' ' + node.className + ' ').replace(' ' + cls + ' ', ' ').replace(/^\s+|\s+$/g, '');
    }

    function hasAVPlay() {
        return typeof window.webapis !== 'undefined' &&
            typeof window.webapis.avplay !== 'undefined';
    }

    function formatTime(ms) {
        if (!ms || ms < 0 || !isFinite(ms)) { return '00:00'; }
        var total = Math.floor(ms / 1000);
        var h = Math.floor(total / 3600);
        var m = Math.floor((total % 3600) / 60);
        var s = total % 60;
        var mm = (m < 10 ? '0' : '') + m;
        var ss = (s < 10 ? '0' : '') + s;
        return h > 0 ? (h + ':' + mm + ':' + ss) : (mm + ':' + ss);
    }

    function setTVTransparentMode(enabled) {
        if (enabled && state.engine === 'avplay') {
            addClass(document.documentElement, 'tv-video-active');
            addClass(document.body, 'tv-video-active');
        } else {
            removeClass(document.documentElement, 'tv-video-active');
            removeClass(document.body, 'tv-video-active');
        }
    }

    function persistProgress(force) {
        if (!state.currentItem || state.currentItem.isLive || !state.durationMs || state.durationMs <= 0) {
            return;
        }
        var now = new Date().getTime();
        if (!force && (now - state.lastSavedAt) < 5000) {
            return;
        }
        state.lastSavedAt = now;
        if (window.TizenStream.Storage) {
            window.TizenStream.Storage.saveProgress(state.currentItem, state.currentTimeMs, state.durationMs);
        }
    }

    function showLoader(text) {
        var lbl = el('player-loader-text');
        if (lbl) { lbl.textContent = text || 'Cargando stream...'; }
        removeClass(el('player-loader'), 'hidden');
    }

    function hideLoader() {
        addClass(el('player-loader'), 'hidden');
    }

    function trimStr(str) {
        return str ? String(str).replace(/^\s+|\s+$/g, '') : '';
    }

    function normalizeBaseUrl(url) {
        return trimStr(url).replace(/\/+$/, '');
    }

    // Detecta si la URL pertenece a un servidor embed (Streamwish, Vidhide, Filemoon, etc.)
    // o no termina en flujo directo (.m3u8, .mp4, .ts)
    function isEmbedUrl(url) {
        if (!url) { return false; }
        var low = String(url).toLowerCase();
        // No re-resolver URLs ya proxificadas ni streams directos de Jellyfin
        if (low.indexOf('/api/proxy') !== -1) { return false; }
        if (low.indexOf('/videos/') !== -1 && low.indexOf('/stream') !== -1) { return false; }

        var embedTokens = [
            'streamwish', 'wish', 'vidhide', 'filemoon', 'dood',
            'voe', 'streamtape', '/e/', '/embed/'
        ];
        var i;
        for (i = 0; i < embedTokens.length; i++) {
            if (low.indexOf(embedTokens[i]) !== -1) {
                return true;
            }
        }

        // Verificar si termina en flujo directo (.m3u8, .mp4, .ts, .mkv, .m4s)
        var cleanPath = low.split('?')[0].split('#')[0];
        if (/\.(?:m3u8|mp4|ts|mkv|m4s|webm|mpd|mov)$/i.test(cleanPath)) {
            return false;
        }
        return true;
    }

    function abortResolverXhr() {
        if (state.resolverXhr) {
            try { state.resolverXhr.abort(); } catch (e) { }
            state.resolverXhr = null;
        }
    }

    function reportStreamErrorToBackend(url, errText) {
        var base = normalizeBaseUrl(state.resolverBaseUrl);
        if (!base || !url) { return; }
        var safeUrl = (window.TizenStream.Storage && typeof window.TizenStream.Storage.sanitizeUrlForLogs === 'function')
            ? window.TizenStream.Storage.sanitizeUrlForLogs(url)
            : String(url);
        try {
            var xhr = new XMLHttpRequest();
            xhr.open('POST', base + '/api/stream-error', true);
            xhr.timeout = 4000;
            xhr.setRequestHeader('Content-Type', 'application/json');
            xhr.send(JSON.stringify({ url: safeUrl, error: String(errText || 'error') }));
        } catch (e) { }
    }

    function adjustVolume(delta) {
        if (typeof window.tizen !== 'undefined' && window.tizen.tvaudiocontrol) {
            try {
                if (delta > 0) { window.tizen.tvaudiocontrol.setVolumeUp(); }
                else { window.tizen.tvaudiocontrol.setVolumeDown(); }
                var tvVol = window.tizen.tvaudiocontrol.getVolume();
                if (window.TizenStream.UI) { window.TizenStream.UI.showToast('Volumen: ' + tvVol + '%'); }
                return;
            } catch (e) { }
        }
        var v = el('html5-player');
        if (v) {
            v.muted = false;
            v.volume = Math.max(0, Math.min(1, (typeof v.volume === 'number' ? v.volume : 1) + (delta > 0 ? 0.1 : -0.1)));
            if (window.TizenStream.UI) { window.TizenStream.UI.showToast('Volumen: ' + Math.round(v.volume * 100) + '%'); }
        }
    }

    function toggleMute() {
        if (typeof window.tizen !== 'undefined' && window.tizen.tvaudiocontrol) {
            try {
                var muted = window.tizen.tvaudiocontrol.isMute();
                window.tizen.tvaudiocontrol.setMute(!muted);
                if (window.TizenStream.UI) { window.TizenStream.UI.showToast(!muted ? 'Silenciado' : 'Audio activado'); }
                return;
            } catch (e) { }
        }
        var v = el('html5-player');
        if (v) {
            v.muted = !v.muted;
            if (window.TizenStream.UI) { window.TizenStream.UI.showToast(v.muted ? 'Silenciado' : 'Audio activado'); }
        }
    }

    function handleNumericDigit(digit) {
        if (!state.active || !state.currentItem || !state.currentItem.isLive) { return; }
        if (state.numBuffer.length >= 3) { state.numBuffer = ''; }
        state.numBuffer += String(digit);
        var hud = el('zap-num-hud');
        if (hud) {
            hud.textContent = 'CH #' + state.numBuffer;
            removeClass(hud, 'hidden');
        }
        if (state.numTimer) { clearTimeout(state.numTimer); }
        state.numTimer = setTimeout(function () {
            var num = parseInt(state.numBuffer, 10);
            state.numBuffer = '';
            if (hud) { addClass(hud, 'hidden'); }
            if (num >= 1 && state.playlist && num <= state.playlist.length) {
                var targetIdx = num - 1;
                var diff = targetIdx - state.playlistIndex;
                if (diff !== 0) { switchChannel(diff); }
            } else if (window.TizenStream.UI) {
                window.TizenStream.UI.showToast('Canal #' + num + ' fuera de rango (1-' + (state.playlist ? state.playlist.length : 1) + ')');
            }
        }, 1200);
    }

    function startEngine(streamUrl, isFailoverRetry) {
        if (state.engine === 'avplay') {
            startAVPlay(streamUrl, isFailoverRetry);
        } else {
            startHTML5(streamUrl, isFailoverRetry);
        }
    }

    function isHlsUrl(url) {
        return !!url && String(url).toLowerCase().indexOf('.m3u8') !== -1;
    }

    function isDashUrl(url) {
        return !!url && String(url).toLowerCase().indexOf('.mpd') !== -1;
    }

    function buildProxyUrl(rawUrl) {
        var base = normalizeBaseUrl(state.resolverBaseUrl);
        if (!base || !rawUrl) { return rawUrl; }
        if (String(rawUrl).indexOf('/api/proxy') !== -1) { return rawUrl; }
        return base + '/api/proxy?url=' + encodeURIComponent(rawUrl);
    }

    // Enrutamiento inteligente:
    // - Embeds -> /api/resolve
    // - PC (!avplay) + canal .m3u8 -> /api/proxy automaticamente (evita CORS)
    // - MPEG-DASH (.mpd) -> directo primero (DASH CDN abierto), proxy automatico si falla
    // - Samsung TV (avplay) -> directo primero (HLS y DASH nativos), reintento via /api/proxy ante fallo
    function resolveAndPlayUrl(rawUrl, isFailoverRetry) {
        abortResolverXhr();
        state.currentMirrorRawUrl = rawUrl || '';
        state.mirrorProxyUsed = false;
        state.mirrorDirectFallbackUsed = false;

        if (!isEmbedUrl(rawUrl)) {
            var resolverBase = normalizeBaseUrl(state.resolverBaseUrl);
            var isPcBrowser = !hasAVPlay();
            if (isPcBrowser && resolverBase && isHlsUrl(rawUrl)) {
                state.mirrorProxyUsed = true;
                startEngine(buildProxyUrl(rawUrl), isFailoverRetry);
                return;
            }
            startEngine(rawUrl, isFailoverRetry);
            return;
        }

        var base = normalizeBaseUrl(state.resolverBaseUrl);
        if (!base) {
            tryNextMirror('URL del Servidor Resolver no configurada en Ajustes');
            return;
        }

        clearFailoverTimer();
        hideError();
        hideNextEpisodeCard();
        var srvLabel = (state.mirrorLabels && state.mirrorLabels[state.mirrorIndex]) ? state.mirrorLabels[state.mirrorIndex] : 'servidor de video';
        showLoader('Resolviendo ' + srvLabel + '...');
        var subEl = el('osd-subtitle');
        if (subEl) { subEl.textContent = 'Resolviendo ' + srvLabel + '...'; }

        var reqUrl = base + '/api/resolve?url=' + encodeURIComponent(rawUrl);
        var xhr = new XMLHttpRequest();
        state.resolverXhr = xhr;
        xhr.open('GET', reqUrl, true);
        xhr.timeout = 45000;

        xhr.onreadystatechange = function () {
            if (xhr.readyState !== 4) { return; }
            if (state.resolverXhr === xhr) { state.resolverXhr = null; }
            if (!state.active) { return; }

            if (xhr.status >= 200 && xhr.status < 300) {
                try {
                    var data = JSON.parse(xhr.responseText);
                    if (data && data.ok && data.proxy_path) {
                        var proxiedUrl = base + data.proxy_path;
                        updateOSDMeta();
                        startEngine(proxiedUrl, isFailoverRetry);
                        return;
                    }
                    tryNextMirror('Respuesta invalida del Resolver');
                } catch (e) {
                    tryNextMirror('Error JSON del Resolver');
                }
            } else {
                var detail = 'Resolver HTTP ' + (xhr.status || 'sin conexion');
                try {
                    var errJson = JSON.parse(xhr.responseText);
                    if (errJson && errJson.detail) { detail = errJson.detail; }
                } catch (e2) { }
                tryNextMirror(detail);
            }
        };

        xhr.ontimeout = function () {
            if (state.resolverXhr === xhr) { state.resolverXhr = null; }
            if (state.active) {
                tryNextMirror('Timeout del Resolver (45s)');
            }
        };

        xhr.onerror = function () {
            if (state.resolverXhr === xhr) { state.resolverXhr = null; }
            if (state.active) {
                tryNextMirror('No se pudo conectar al Servidor Resolver (' + base + ')');
            }
        };

        try {
            xhr.send(null);
        } catch (ex) {
            state.resolverXhr = null;
            tryNextMirror('Error XHR Resolver: ' + ex.message);
        }
    }

    function isRemoteCloudUrl(u) {
        var s = String(u || '').toLowerCase();
        return /^https:\/\//.test(s) && s.indexOf('127.0.0.1') === -1 && s.indexOf('localhost') === -1 && s.indexOf('192.168.') === -1 && s.indexOf('10.') === -1;
    }

    function testResolverHealth(baseUrl, onSuccess, onError) {
        var base = normalizeBaseUrl(baseUrl || state.resolverBaseUrl);
        if (!base) {
            if (onError) { onError('Ingresa la URL del Servidor Resolver.'); }
            return;
        }
        var isRemote = isRemoteCloudUrl(base);
        var wakeTimer = null;
        if (isRemote) {
            wakeTimer = setTimeout(function () {
                if (window.TizenStream.UI && typeof window.TizenStream.UI.showToast === 'function') {
                    window.TizenStream.UI.showToast('Iniciando servidor remoto\u2026');
                }
            }, 2500);
        }
        function clearWake() { if (wakeTimer) { clearTimeout(wakeTimer); wakeTimer = null; } }
        var xhr = new XMLHttpRequest();
        xhr.open('GET', base + '/api/health', true);
        xhr.timeout = isRemote ? (CFG.REMOTE_COLD_START_TIMEOUT_MS || 120000) : 6000;
        xhr.onreadystatechange = function () {
            if (xhr.readyState === 4) {
                clearWake();
                if (xhr.status >= 200 && xhr.status < 300) {
                    try {
                        var res = JSON.parse(xhr.responseText);
                        if (res && res.status === 'ok') {
                            if (onSuccess) { onSuccess('En linea v' + (res.version || '') + ' (' + base + ')'); }
                            return;
                        }
                    } catch (e) { }
                }
                if (onError) { onError('Desconectado (' + base + ')'); }
            }
        };
        xhr.ontimeout = function () { clearWake(); if (onError) { onError('Sin respuesta (timeout)'); } };
        xhr.onerror = function () { clearWake(); if (onError) { onError('Desconectado o bloqueado'); } };
        try { xhr.send(null); } catch (ex) { clearWake(); if (onError) { onError(ex.message); } }
    }

    function clearFailoverTimer() {
        if (state.failoverTimer) {
            clearTimeout(state.failoverTimer);
            state.failoverTimer = null;
        }
    }

    function startFailoverTimer() {
        clearFailoverTimer();
        var timeoutMs = CFG.FAILOVER_TIMEOUT_MS || 30000;
        var sessId = state.playSessionId;
        state.failoverTimer = setTimeout(function () {
            if (state.active && !state.isPlaying && state.playSessionId === sessId) {
                tryNextMirror('Tiempo de espera agotado (30s)');
            }
        }, timeoutMs);
    }

    function tryNextMirror(reason) {
        clearFailoverTimer();
        if (!state.active || !state.currentItem) { return; }

        state.failoverAttempts = (state.failoverAttempts || 0) + 1;
        var maxAttempts = Math.min(8, Math.max(4, (state.mirrors ? state.mirrors.length : 1) + 2));
        if (state.failoverAttempts > maxAttempts) {
            showError('Limite de reintentos alcanzado (' + (reason || 'sin respuesta del servidor') + '). Pulsa VOLVER para salir.');
            return;
        }

        var resolverBase = normalizeBaseUrl(state.resolverBaseUrl);
        var rawUrl = state.currentMirrorRawUrl;

        // Si ya estaba reproduciendo y hubo caida transitoria de red, intentar 1 reconexion automatica
        if (state.isPlaying && !state.reconnectAttempted && rawUrl) {
            state.reconnectAttempted = true;
            state.isPlaying = false;
            showLoader('Reconectando transmision...');
            resolveAndPlayUrl(rawUrl, true);
            return;
        }
        reportStreamErrorToBackend(rawUrl, reason);

        // Renovacion autorizada de enlace caducado (Xtream / Emby / Plex / Jellyfin) antes de descartar servidor
        if (!state.urlRenewAttempted && window.TizenStream.ProviderEngine && typeof window.TizenStream.ProviderEngine.refreshExpiredUrl === 'function' && window.TizenStream.Storage) {
            state.urlRenewAttempted = true;
            var curSettings = window.TizenStream.Storage.getSettings();
            var renewHandled = false;
            window.TizenStream.ProviderEngine.refreshExpiredUrl(state.currentItem, curSettings, function (freshUrl) {
                if (freshUrl && freshUrl !== rawUrl) {
                    renewHandled = true;
                    showLoader('Renovando enlace autorizado del proveedor...');
                    resolveAndPlayUrl(freshUrl, true);
                }
            });
            if (renewHandled) { return; }
        }

        // En Samsung TV (AVPlay): si fallo la reproduccion directa, reintentar esa misma URL via Proxy antes de saltar/marcar caido
        if (state.engine === 'avplay' && resolverBase && rawUrl && !state.mirrorProxyUsed && !isEmbedUrl(rawUrl)) {
            state.mirrorProxyUsed = true;
            var tvProxyMsg = 'Reintentando via Proxy local...';
            showLoader(tvProxyMsg);
            if (window.TizenStream.UI && typeof window.TizenStream.UI.showToast === 'function') {
                window.TizenStream.UI.showToast(tvProxyMsg);
            }
            startAVPlay(buildProxyUrl(rawUrl), true);
            return;
        }

        // En PC: si el proxy local no responde (backend apagado), intentar reproduccion directa como respaldo una vez
        if (state.engine !== 'avplay' && state.mirrorProxyUsed && !state.mirrorDirectFallbackUsed && rawUrl && !isEmbedUrl(rawUrl)) {
            state.mirrorDirectFallbackUsed = true;
            showLoader('Proxy no disponible, probando directo...');
            startHTML5(rawUrl, true);
            return;
        }

        if (state.mirrors && (state.mirrorIndex + 1) < state.mirrors.length) {
            state.mirrorIndex++;
            var nextUrl = state.mirrors[state.mirrorIndex];
            var nextLbl = (state.mirrorLabels && state.mirrorLabels[state.mirrorIndex]) ? state.mirrorLabels[state.mirrorIndex] : 'servidor de respaldo';
            state.currentItem.url = nextUrl;
            var msg = 'Cambiando a ' + nextLbl + ' (' + (state.mirrorIndex + 1) + '/' + state.mirrors.length + ')...';
            showLoader(msg);
            if (window.TizenStream.UI && typeof window.TizenStream.UI.showToast === 'function') {
                window.TizenStream.UI.showToast(msg);
            }
            resolveAndPlayUrl(nextUrl, true);
            return;
        }

        // Todos los servidores espejo fallaron: marcar canal como caido (expiracion 12h)
        if (state.currentItem.isLive && window.TizenStream.Storage) {
            var offKey = state.currentItem.mirrorKey || state.currentItem.id;
            window.TizenStream.Storage.markChannelOffline(offKey);
            if (typeof state.callbacks.onChannelOffline === 'function') {
                state.callbacks.onChannelOffline(state.currentItem);
            }
            showError('Todos los servidores (' + (state.mirrors ? state.mirrors.length : 1) + ') fallaron (' + (reason || 'sin senal') + '). Canal ocultado automaticamente por 12h.');
        } else {
            showError('No se pudo reproducir el video (' + (reason || 'error de red o formato') + ').');
        }
    }

    function showError(msg) {
        clearFailoverTimer();
        hideLoader();
        var m = el('player-error-msg');
        if (m) { m.textContent = msg || 'No se pudo conectar con el servidor de video.'; }
        removeClass(el('player-error'), 'hidden');
    }

    function hideError() {
        addClass(el('player-error'), 'hidden');
    }

    function clearSubtitles() {
        if (state.subtitleTimer) {
            clearTimeout(state.subtitleTimer);
            state.subtitleTimer = null;
        }
        var sub = el('subtitle-overlay');
        if (sub) {
            sub.innerHTML = '';
            addClass(sub, 'hidden');
        }
    }

    function hideNextEpisodeCard() {
        addClass(el('next-episode-card'), 'hidden');
    }

    function showNextEpisodeCard() {
        if (!state.playlist || state.playlistIndex + 1 >= state.playlist.length) {
            return false;
        }
        var nextEp = state.playlist[state.playlistIndex + 1];
        if (!nextEp) { return false; }

        hideOSD();
        var t = el('next-ep-title');
        if (t) {
            t.textContent = nextEp.episodeLabel
                ? (nextEp.seriesTitle + ' - ' + nextEp.episodeLabel + ' ' + nextEp.episodeTitle)
                : nextEp.title;
        }
        removeClass(el('next-episode-card'), 'hidden');
        if (window.TizenStream.Remote) {
            window.TizenStream.Remote.setScope('nextep');
            window.TizenStream.Remote.focus(el('next-ep-play-btn'));
        }
        return true;
    }

    function updatePlayPauseUI() {
        var icon = el('osd-play-icon');
        var label = el('osd-play-label');
        if (!icon || !label) { return; }
        if (state.isPaused) {
            icon.innerHTML = '&#9654;';
            label.textContent = 'Reproducir';
        } else {
            icon.innerHTML = '&#10074;&#10074;';
            label.textContent = 'Pausa';
        }
    }

    function updateFavoriteUI() {
        var icon = el('osd-fav-icon');
        if (!icon || !state.currentItem) { return; }
        var fav = typeof state.callbacks.isFavorite === 'function' && state.callbacks.isFavorite(state.currentItem.id);
        icon.innerHTML = fav ? '&#9733;' : '&#9734;';
    }

    function updateProgressUI() {
        if (!state.currentItem || state.currentItem.isLive) {
            return;
        }
        var curEl = el('osd-time-current');
        var totEl = el('osd-time-total');
        var fillEl = el('osd-progress-fill');
        var thumbEl = el('osd-progress-thumb');
        var pct = state.durationMs > 0 ? Math.min(100, Math.max(0, (state.currentTimeMs / state.durationMs) * 100)) : 0;

        if (curEl) { curEl.textContent = formatTime(state.currentTimeMs); }
        if (totEl) { totEl.textContent = formatTime(state.durationMs); }
        if (fillEl) { fillEl.style.width = pct.toFixed(1) + '%'; }
        if (thumbEl) { thumbEl.style.left = pct.toFixed(1) + '%'; }
    }

    // Diferenciacion inteligente Live vs VOD en la barra OSD
    function updateOSDMeta() {
        if (!state.currentItem) { return; }
        var item = state.currentItem;
        var isLive = !!item.isLive;
        var hasMulti = state.playlist && state.playlist.length > 1;

        var titleEl = el('osd-title');
        var subEl = el('osd-subtitle');
        var liveBadge = el('osd-live-badge');
        var vodBadge = el('osd-vod-badge');
        var countryBadge = el('osd-country-badge');
        var epgBar = el('osd-epg-bar');
        var progressRow = el('osd-progress-row');
        var rewBtn = el('osd-rew-btn');
        var fwdBtn = el('osd-fwd-btn');
        var prevBtn = el('osd-prev-btn');
        var nextBtn = el('osd-next-btn');
        var prevLbl = el('osd-prev-label');
        var nextLbl = el('osd-next-label');

        if (titleEl) {
            titleEl.textContent = item.episodeLabel
                ? (item.seriesTitle + ' · ' + item.episodeLabel + ' — ' + item.episodeTitle)
                : item.title;
        }
        if (subEl) {
            var eng = state.engine === 'avplay' ? 'AVPlay TV' : 'HTML5 / HLS';
            var activeSrv = (state.mirrorLabels && state.mirrorLabels[state.mirrorIndex]) ? (state.mirrorLabels[state.mirrorIndex] + '  ·  ') : '';
            subEl.textContent = activeSrv + item.group + '  ·  ' + (item.year ? (item.year + '  ·  ') : '') + eng;
        }

        if (isLive) {
            removeClass(liveBadge, 'hidden');
            addClass(vodBadge, 'hidden');
            addClass(progressRow, 'hidden');
            addClass(rewBtn, 'hidden');
            addClass(fwdBtn, 'hidden');
            if (prevLbl) { prevLbl.textContent = 'CH -'; }
            if (nextLbl) { nextLbl.textContent = 'CH +'; }
            if (hasMulti) {
                removeClass(prevBtn, 'hidden');
                removeClass(nextBtn, 'hidden');
            } else {
                addClass(prevBtn, 'hidden');
                addClass(nextBtn, 'hidden');
            }

            if (item.countryCode) {
                countryBadge.textContent = item.countryCode + ' · ' + item.countryName;
                removeClass(countryBadge, 'hidden');
            } else {
                addClass(countryBadge, 'hidden');
            }

            var epg = window.TizenStream.EPG ? window.TizenStream.EPG.getNowNext(item) : null;
            if (epg && (epg.now || epg.next)) {
                el('osd-epg-now').textContent = epg.now ? (epg.now.title + ' (' + epg.now.timeRange + ')') : '--';
                el('osd-epg-next').textContent = epg.next ? (epg.next.title + ' (' + epg.next.timeRange + ')') : '--';
                var epgFill = el('osd-epg-progress-fill');
                if (epgFill) {
                    epgFill.style.width = (epg.now && typeof epg.now.progressPct === 'number' ? epg.now.progressPct : 0) + '%';
                }
                removeClass(epgBar, 'hidden');
            } else {
                addClass(epgBar, 'hidden');
            }
        } else {
            addClass(liveBadge, 'hidden');
            removeClass(vodBadge, 'hidden');
            addClass(countryBadge, 'hidden');
            addClass(epgBar, 'hidden');
            removeClass(progressRow, 'hidden');
            removeClass(rewBtn, 'hidden');
            removeClass(fwdBtn, 'hidden');
            if (prevLbl) { prevLbl.textContent = 'Ep Ant'; }
            if (nextLbl) { nextLbl.textContent = 'Sig Ep'; }
            if (hasMulti) {
                removeClass(prevBtn, 'hidden');
                removeClass(nextBtn, 'hidden');
            } else {
                addClass(prevBtn, 'hidden');
                addClass(nextBtn, 'hidden');
            }
        }

        updatePlayPauseUI();
        updateFavoriteUI();
        updateProgressUI();
        updateQualityButtonLabel();
    }

    function resetOSDTimer() {
        if (state.osdTimer) {
            clearTimeout(state.osdTimer);
            state.osdTimer = null;
        }
        if (!hasClass(el('tracks-modal'), 'hidden') ||
            !hasClass(el('quality-modal'), 'hidden') ||
            !hasClass(el('next-episode-card'), 'hidden')) {
            return;
        }
        state.osdTimer = setTimeout(function () {
            hideOSD();
        }, CFG.OSD_TIMEOUT_MS || 4000);
    }

    function updateQualityButtonLabel() {
        var lbl = el('osd-quality-label');
        if (!lbl) { return; }
        lbl.textContent = 'Calidad: ' + (state.activeQualityLabel || 'Auto');
    }

    function bitrateToResolutionMeta(bps) {
        var mbps = (bps / 1000000).toFixed(1) + ' Mbps';
        if (bps >= 4000000) {
            return { height: 1080, shortLabel: '1080p', resStr: '1920X1080', label: '1080p (' + mbps + ')' };
        }
        if (bps >= 1800000) {
            return { height: 720, shortLabel: '720p', resStr: '1280X720', label: '720p (' + mbps + ')' };
        }
        if (bps >= 800000) {
            return { height: 480, shortLabel: '480p', resStr: '854X480', label: '480p (' + mbps + ')' };
        }
        return { height: 360, shortLabel: '360p', resStr: '640X360', label: '360p (' + mbps + ')' };
    }

    function updatePlaybackModeLabel() {
        var lbl = el('osd-mode-label');
        if (lbl) {
            lbl.textContent = (state.playbackMode === 'fluido') ? 'Modo: Fluido' : 'Modo: Normal';
        }
    }

    function setPlaybackMode(mode, applyNow) {
        state.playbackMode = (mode === 'fluido') ? 'fluido' : 'normal';
        updatePlaybackModeLabel();
        if (window.TizenStream.Storage && typeof window.TizenStream.Storage.getSettings === 'function') {
            var st = window.TizenStream.Storage.getSettings();
            if (st && st.playbackMode !== state.playbackMode) {
                st.playbackMode = state.playbackMode;
                window.TizenStream.Storage.saveSettings(st);
            }
        }
        if (applyNow && state.active && state.currentItem) {
            var resumePos = state.currentItem.isLive ? 0 : (state.currentTimeMs || state.resumeMs || 0);
            state.resumeMs = resumePos;
            var curUrl = state.mirrors[state.mirrorIndex] || state.currentMirrorRawUrl;
            if (window.TizenStream.UI && typeof window.TizenStream.UI.showToast === 'function') {
                window.TizenStream.UI.showToast(state.playbackMode === 'fluido'
                    ? 'Modo Fluido activado (720p max · buffer optimizado)'
                    : 'Modo Normal activado (calidad adaptativa)');
            }
            if (curUrl) { resolveAndPlayUrl(curUrl, true); }
        }
    }

    function getAvPlayAdaptiveString(mode, levelObj) {
        if (state.playbackMode === 'fluido' && !levelObj) {
            return 'FIXED_MAX_RESOLUTION=1280X720|STARTBITRATE=LOWEST';
        }
        if (mode === 'auto') {
            return 'STARTBITRATE=AVERAGE';
        }
        if (mode === 'max') {
            return 'FIXED_MAX_RESOLUTION=1920X1080|STARTBITRATE=HIGHEST';
        }
        if (levelObj) {
            var res = levelObj.resStr || '1280X720';
            return 'FIXED_MAX_RESOLUTION=' + res + '|BITRATES=' + levelObj.bitrate + '|STARTBITRATE=HIGHEST';
        }
        if (mode === '720') {
            return 'FIXED_MAX_RESOLUTION=1280X720|STARTBITRATE=HIGHEST';
        }
        if (mode === '480') {
            return 'FIXED_MAX_RESOLUTION=854X480|STARTBITRATE=HIGHEST';
        }
        return 'STARTBITRATE=AVERAGE';
    }

    function loadAVPlayQualityLevels() {
        state.qualityLevels = [];
        if (!hasAVPlay()) { return; }
        try {
            var raw = window.webapis.avplay.getStreamingProperty('AVAILABLE_BITRATE');
            if (!raw) {
                state.activeQualityLabel = 'Origen';
                updateQualityButtonLabel();
                return;
            }
            var parts = String(raw).split(/[:,;\s]+/);
            var seen = {};
            var levels = [];
            var i;
            for (i = 0; i < parts.length; i++) {
                var bps = parseInt(parts[i], 10);
                if (!bps || bps <= 0 || seen[bps]) { continue; }
                seen[bps] = true;
                var meta = bitrateToResolutionMeta(bps);
                levels.push({
                    levelIndex: levels.length,
                    bitrate: bps,
                    height: meta.height,
                    resStr: meta.resStr,
                    shortLabel: meta.shortLabel,
                    label: meta.label
                });
            }
            levels.sort(function (a, b) { return b.bitrate - a.bitrate; });
            state.qualityLevels = levels;
            if (levels.length === 0) {
                state.activeQualityLabel = 'Origen';
            }
            updateQualityButtonLabel();
        } catch (e) {
            state.qualityLevels = [];
            state.activeQualityLabel = 'Origen';
            updateQualityButtonLabel();
        }
    }

    function loadHlsQualityLevels(hls) {
        state.qualityLevels = [];
        if (!hls || !hls.levels || hls.levels.length === 0) {
            state.activeQualityLabel = 'Origen';
            updateQualityButtonLabel();
            return;
        }
        var byHeight = {};
        var list = [];
        var i;
        for (i = 0; i < hls.levels.length; i++) {
            var lv = hls.levels[i];
            var h = lv.height || 0;
            var bps = lv.bitrate || 0;
            var key = h > 0 ? ('h_' + h) : ('b_' + bps + '_' + i);
            if (!byHeight[key] || bps > byHeight[key].bitrate) {
                var shortL = h > 0 ? (h + 'p') : (bps > 0 ? (Math.round(bps / 1000) + ' kbps') : ('Nivel ' + (i + 1)));
                var fullL = h > 0
                    ? (h + 'p' + (bps > 0 ? (' (' + (bps / 1000000).toFixed(1) + ' Mbps)') : ''))
                    : shortL;
                byHeight[key] = {
                    levelIndex: i,
                    height: h,
                    bitrate: bps,
                    shortLabel: shortL,
                    label: fullL
                };
            }
        }
        var k;
        for (k in byHeight) {
            if (Object.prototype.hasOwnProperty.call(byHeight, k)) {
                list.push(byHeight[k]);
            }
        }
        list.sort(function (a, b) {
            if (b.height !== a.height) { return b.height - a.height; }
            return b.bitrate - a.bitrate;
        });
        state.qualityLevels = list;
        applyPreferredQualitySetting();
    }

    function applyPreferredQualitySetting() {
        var pref = state.preferredQuality || 'auto';
        if (state.qualityLevels.length === 0) {
            state.selectedQualityMode = 'auto';
            state.activeQualityLabel = 'Origen';
            updateQualityButtonLabel();
            return;
        }
        if (pref === 'auto') {
            applyQualityChoice('auto', -1, true);
            return;
        }
        if (pref === 'max') {
            applyQualityChoice('max', -1, true);
            return;
        }
        var targetH = parseInt(pref, 10) || 720;
        var chosen = state.qualityLevels[state.qualityLevels.length - 1];
        var i;
        for (i = 0; i < state.qualityLevels.length; i++) {
            if (state.qualityLevels[i].height > 0 && state.qualityLevels[i].height <= targetH) {
                chosen = state.qualityLevels[i];
                break;
            }
        }
        applyQualityChoice('level', chosen.levelIndex, true);
    }

    function loadDashQualityLevels(dash) {
        state.qualityLevels = [];
        if (!dash || typeof dash.getBitrateInfoListFor !== 'function') {
            state.activeQualityLabel = 'Auto';
            updateQualityButtonLabel();
            return;
        }
        var raw = dash.getBitrateInfoListFor('video') || [];
        var byHeight = {};
        var list = [];
        var i;
        for (i = 0; i < raw.length; i++) {
            var lv = raw[i];
            var h = lv.height || 0;
            var bps = lv.bitrate || 0;
            var qIdx = typeof lv.qualityIndex === 'number' ? lv.qualityIndex : i;
            var key = h > 0 ? ('h_' + h) : ('b_' + bps + '_' + qIdx);
            if (!byHeight[key] || bps > byHeight[key].bitrate) {
                var shortL = h > 0 ? (h + 'p') : (bps > 0 ? (Math.round(bps / 1000) + ' kbps') : ('Nivel ' + (qIdx + 1)));
                var fullL = h > 0
                    ? (h + 'p' + (bps > 0 ? (' (' + (bps / 1000000).toFixed(1) + ' Mbps)') : ''))
                    : shortL;
                byHeight[key] = {
                    levelIndex: qIdx,
                    height: h,
                    bitrate: bps,
                    shortLabel: shortL,
                    label: fullL
                };
            }
        }
        var k;
        for (k in byHeight) {
            if (Object.prototype.hasOwnProperty.call(byHeight, k)) { list.push(byHeight[k]); }
        }
        list.sort(function (a, b) {
            if (b.height !== a.height) { return b.height - a.height; }
            return b.bitrate - a.bitrate;
        });
        state.qualityLevels = list;
        applyPreferredQualitySetting();
    }

    function applyDashQuality(mode, levelIndex) {
        var dash = state.dashInstance;
        if (!dash) { return; }
        try {
            if (mode === 'auto') {
                dash.updateSettings({ streaming: { abr: { autoSwitchBitrate: { video: true } } } });
            } else {
                dash.updateSettings({ streaming: { abr: { autoSwitchBitrate: { video: false } } } });
                if (typeof levelIndex === 'number' && levelIndex >= 0) {
                    dash.setQualityFor('video', levelIndex, true);
                }
            }
        } catch (e) { }
    }

    function applyQualityChoice(mode, levelIndex, silent) {
        var chosenObj = null;
        var i;
        if (mode === 'level') {
            for (i = 0; i < state.qualityLevels.length; i++) {
                if (state.qualityLevels[i].levelIndex === levelIndex) {
                    chosenObj = state.qualityLevels[i];
                    break;
                }
            }
        }

        if (mode === 'auto') {
            state.selectedQualityMode = 'auto';
            state.activeQualityLabel = 'Auto';
            if (state.engine === 'avplay' && hasAVPlay()) {
                try { window.webapis.avplay.setStreamingProperty('ADAPTIVE_INFO', getAvPlayAdaptiveString('auto', null)); } catch (e1) { }
            } else if (state.hlsInstance) {
                state.hlsInstance.currentLevel = -1;
            } else if (state.dashInstance) {
                applyDashQuality('auto', -1);
            }
        } else if (mode === 'max') {
            state.selectedQualityMode = 'max';
            var top = state.qualityLevels.length > 0 ? state.qualityLevels[0] : null;
            state.activeQualityLabel = top ? top.shortLabel : 'Max';
            if (state.engine === 'avplay' && hasAVPlay()) {
                try { window.webapis.avplay.setStreamingProperty('ADAPTIVE_INFO', getAvPlayAdaptiveString('max', top)); } catch (e2) { }
            } else if (state.hlsInstance && top) {
                state.hlsInstance.currentLevel = top.levelIndex;
            } else if (state.dashInstance && top) {
                applyDashQuality('max', top.levelIndex);
            }
        } else if (chosenObj) {
            state.selectedQualityMode = 'level:' + chosenObj.levelIndex;
            state.activeQualityLabel = chosenObj.shortLabel;
            if (state.engine === 'avplay' && hasAVPlay()) {
                try { window.webapis.avplay.setStreamingProperty('ADAPTIVE_INFO', getAvPlayAdaptiveString('level', chosenObj)); } catch (e3) { }
            } else if (state.hlsInstance) {
                state.hlsInstance.currentLevel = chosenObj.levelIndex;
            } else if (state.dashInstance) {
                applyDashQuality('level', chosenObj.levelIndex);
            }
        }

        updateQualityButtonLabel();
        if (!silent && window.TizenStream.UI && typeof window.TizenStream.UI.showToast === 'function') {
            window.TizenStream.UI.showToast('Calidad aplicada: ' + state.activeQualityLabel);
        }
    }

    function showOSD(focusPlay) {
        var osd = el('player-osd');
        if (!osd) { return; }
        updateOSDMeta();
        removeClass(osd, 'osd-hidden');
        if (focusPlay !== false && window.TizenStream.Remote) {
            window.TizenStream.Remote.focus(el('osd-play-btn'));
        }
        resetOSDTimer();
    }

    function hideOSD() {
        if (state.osdTimer) {
            clearTimeout(state.osdTimer);
            state.osdTimer = null;
        }
        addClass(el('player-osd'), 'osd-hidden');
    }

    function showZapBanner(item, index) {
        var banner = el('zap-banner');
        if (!banner || !item) { return; }
        el('zap-number').textContent = index >= 0 ? ('#' + (index + 1)) : 'CH';

        var logoEl = el('zap-logo');
        logoEl.onerror = function () {
            if (item.placeholder && logoEl.src !== item.placeholder) {
                logoEl.src = item.placeholder;
            }
        };
        logoEl.src = item.logo || item.poster || item.placeholder || '';

        var cEl = el('zap-country');
        if (item.countryCode) {
            cEl.textContent = item.countryCode;
            removeClass(cEl, 'hidden');
        } else {
            addClass(cEl, 'hidden');
        }

        el('zap-title').textContent = item.episodeLabel
            ? (item.seriesTitle + ' ' + item.episodeLabel)
            : item.title;
        el('zap-group').textContent = item.countryName ? (item.countryName + ' · ' + item.liveCategory) : item.group;

        var epgEl = el('zap-epg');
        var epg = (item.isLive && window.TizenStream.EPG) ? window.TizenStream.EPG.getNowNext(item) : null;
        if (epg && epg.now) {
            epgEl.textContent = 'Ahora: ' + epg.now.title;
            removeClass(epgEl, 'hidden');
        } else {
            addClass(epgEl, 'hidden');
        }

        removeClass(banner, 'hidden');
        if (state.zapTimer) { clearTimeout(state.zapTimer); }
        state.zapTimer = setTimeout(function () {
            addClass(banner, 'hidden');
        }, 3500);
    }

    /* ----------------------------------------------------------------------
       MOTOR 1: SAMSUNG TIZEN webapis.avplay
       ---------------------------------------------------------------------- */

    function recordPlaybackDiagnostic(code, message, streamUrl) {
        var item = state.currentItem || {};
        if (window.TizenStream.Storage && typeof window.TizenStream.Storage.addPlaybackError === 'function') {
            var safeErrUrl = (window.TizenStream.Storage && typeof window.TizenStream.Storage.sanitizeUrlForLogs === 'function')
                ? window.TizenStream.Storage.sanitizeUrlForLogs(streamUrl || state.currentMirrorRawUrl || '')
                : String(streamUrl || state.currentMirrorRawUrl || '');
            window.TizenStream.Storage.addPlaybackError({
                title: item.title || 'Stream',
                engine: state.engine || 'avplay',
                code: code || 'PLAY_ERR',
                message: message || '',
                url: safeErrUrl
            });
        }
        var base = normalizeBaseUrl(state.resolverBaseUrl);
        if (!base) { return; }
        try {
            var xhr = new XMLHttpRequest();
            xhr.open('POST', base + '/api/playback-error', true);
            xhr.timeout = 4000;
            xhr.setRequestHeader('Content-Type', 'application/json');
            xhr.send(JSON.stringify({
                entity_type: item.isLive ? 'channel' : (item.type === 'movies' ? 'movie' : 'episode'),
                entity_id: String(item.id || ''),
                title: String(item.title || ''),
                stream_url: String(streamUrl || state.currentMirrorRawUrl || ''),
                engine: String(state.engine || 'avplay'),
                error_code: String(code || 'PLAY_ERR'),
                error_message: String(message || '').slice(0, 260),
                device_info: (typeof navigator !== 'undefined' && navigator.userAgent) ? String(navigator.userAgent).slice(0, 140) : ''
            }));
        } catch (e) { }
    }

    function cleanupAVPlay() {
        if (!hasAVPlay()) { return; }
        try { window.webapis.avplay.setListener({}); } catch (e0) { }
        try {
            var st = window.webapis.avplay.getState();
            if (st === 'PLAYING' || st === 'PAUSED' || st === 'READY') {
                window.webapis.avplay.stop();
            }
        } catch (e) { }
        try {
            var st2 = window.webapis.avplay.getState();
            if (st2 !== 'NONE') {
                window.webapis.avplay.close();
            }
        } catch (e2) { }
    }

    function loadAVPlayTracks() {
        state.audioTracks = [];
        state.subtitleTracks = [];
        state.selectedAudio = -1;
        state.selectedSubtitle = -1;
        if (!hasAVPlay()) { return; }
        try {
            var list = window.webapis.avplay.getTotalTrackInfo() || [];
            var i;
            for (i = 0; i < list.length; i++) {
                var tr = list[i];
                var info = {};
                try { info = tr.extra_info ? JSON.parse(tr.extra_info) : {}; } catch (e) { }
                var rawLang = info.language || info.track_lang || '';
                var rawName = info.name || info.label || '';
                var classified = classifyTrackLanguage(rawLang, rawName);

                if (tr.type === 'AUDIO') {
                    state.audioTracks.push({
                        index: tr.index,
                        langKey: classified.key,
                        label: classified.label + (info.channels ? ' (' + info.channels + 'ch)' : '')
                    });
                } else if (tr.type === 'TEXT') {
                    state.subtitleTracks.push({
                        index: tr.index,
                        langKey: classified.key,
                        label: classified.label
                    });
                }
            }
            if (state.audioTracks.length > 0) {
                var preferredIdx = findPreferredAudioTrackIndex(state.audioTracks);
                if (preferredIdx >= 0) {
                    state.selectedAudio = preferredIdx;
                    try { window.webapis.avplay.setSelectTrack('AUDIO', preferredIdx); } catch (selErr) { }
                } else {
                    state.selectedAudio = state.audioTracks[0].index;
                }
            }
        } catch (e) { }
    }

    function startAVPlay(url, isFailoverRetry) {
        cleanupAVPlay();
        cleanupHTML5();
        state.playSessionId = (state.playSessionId || 0) + 1;
        var mySession = state.playSessionId;
        state.isPlaying = false;
        if (!isFailoverRetry) {
            showLoader('Conectando AVPlay...');
        }
        hideError();
        hideNextEpisodeCard();
        clearSubtitles();
        startFailoverTimer();

        removeClass(el('av-player'), 'hidden');
        addClass(el('html5-player'), 'hidden');
        setTVTransparentMode(true);

        try {
            window.webapis.avplay.open(url);
            window.webapis.avplay.setDisplayRect(0, 0, 1920, 1080);
            try { window.webapis.avplay.setDisplayMethod('PLAYER_DISPLAY_MODE_LETTER_BOX'); } catch (e1) { }
            try { window.webapis.avplay.setTimeoutForBuffering(state.playbackMode === 'fluido' ? 10 : 6); } catch (e2) { }
            try { window.webapis.avplay.setBufferingParam('PLAYER_BUFFER_FOR_PLAY', 'PLAYER_BUFFER_SIZE_IN_SECOND', state.playbackMode === 'fluido' ? 5 : 3); } catch (e2b) { }
            try { window.webapis.avplay.setStreamingProperty('ADAPTIVE_INFO', getAvPlayAdaptiveString(state.preferredQuality || 'auto', null)); } catch (e3) { }

            window.webapis.avplay.setListener({
                onbufferingstart: function () {
                    if (!state.active || state.playSessionId !== mySession) { return; }
                    showLoader('Cargando buffer...');
                },
                onbufferingprogress: function (pct) {
                    if (!state.active || state.playSessionId !== mySession) { return; }
                    showLoader('Buffering ' + pct + '%');
                },
                onbufferingcomplete: function () {
                    if (!state.active || state.playSessionId !== mySession) { return; }
                    clearFailoverTimer();
                    hideLoader();
                    state.isPlaying = true;
                },
                oncurrentplaytime: function (ms) {
                    if (!state.active || state.playSessionId !== mySession) { return; }
                    if (ms > 0) {
                        clearFailoverTimer();
                        state.isPlaying = true;
                    }
                    state.currentTimeMs = ms || 0;
                    updateProgressUI();
                    persistProgress(false);
                },
                onstreamcompleted: function () {
                    if (!state.active || state.playSessionId !== mySession) { return; }
                    clearFailoverTimer();
                    hideLoader();
                    state.currentTimeMs = state.durationMs;
                    persistProgress(true);
                    if (!state.currentItem.isLive && showNextEpisodeCard()) {
                        return;
                    }
                    try { window.webapis.avplay.stop(); } catch (e) { }
                    state.isPaused = true;
                    updatePlayPauseUI();
                    showOSD(true);
                },
                onsubtitlechange: function (dur, txt) {
                    if (!state.active || state.playSessionId !== mySession) { return; }
                    var sub = el('subtitle-overlay');
                    if (!sub) { return; }
                    if (txt) {
                        sub.innerHTML = txt;
                        removeClass(sub, 'hidden');
                        if (state.subtitleTimer) { clearTimeout(state.subtitleTimer); }
                        if (dur > 0) {
                            state.subtitleTimer = setTimeout(function () { addClass(sub, 'hidden'); }, dur);
                        }
                    } else {
                        addClass(sub, 'hidden');
                    }
                },
                onerror: function (err) {
                    if (!state.active || state.playSessionId !== mySession) { return; }
                    recordPlaybackDiagnostic('AVPLAY_ERR', String(err), url);
                    tryNextMirror('AVPlay ' + err);
                }
            });

            window.webapis.avplay.prepareAsync(function () {
                if (!state.active || state.playSessionId !== mySession) {
                    cleanupAVPlay();
                    return;
                }
                clearFailoverTimer();
                hideLoader();
                state.isPlaying = true;
                state.isPaused = false;
                try { state.durationMs = window.webapis.avplay.getDuration() || 0; } catch (e) { state.durationMs = 0; }
                loadAVPlayTracks();
                loadAVPlayQualityLevels();
                if (!state.currentItem.isLive && state.resumeMs > 5000 && state.durationMs > state.resumeMs + 5000) {
                    try { window.webapis.avplay.seekTo(state.resumeMs); } catch (se) { }
                }
                window.webapis.avplay.play();
                updateOSDMeta();
                showOSD(true);
            }, function (err) {
                if (!state.active || state.playSessionId !== mySession) { return; }
                var emsg = (err && err.message) ? err.message : String(err);
                recordPlaybackDiagnostic('AVPLAY_PREPARE', emsg, url);
                tryNextMirror('AVPlay prepare ' + emsg);
            });
        } catch (ex) {
            recordPlaybackDiagnostic('AVPLAY_EX', ex && ex.message ? ex.message : String(ex), url);
            tryNextMirror('AVPlay ' + (ex && ex.message ? ex.message : ex));
        }
    }

    /* ----------------------------------------------------------------------
       MOTOR 2: FALLBACK HTML5 <video> + HLS.js (PC)
       ---------------------------------------------------------------------- */

    function cleanupHTML5() {
        var v = el('html5-player');
        if (state.hlsInstance) {
            try { state.hlsInstance.destroy(); } catch (e) { }
            state.hlsInstance = null;
        }
        if (state.dashInstance) {
            try { state.dashInstance.reset(); } catch (eDash) { }
            state.dashInstance = null;
        }
        if (v) {
            try {
                v.pause();
                v.removeAttribute('src');
                v.load();
            } catch (e2) { }
        }
    }

    function bindHTML5Events(videoEl) {
        if (videoEl.getAttribute('data-bound') === '1') { return; }
        videoEl.setAttribute('data-bound', '1');

        videoEl.addEventListener('waiting', function () {
            if (state.active) { showLoader('Buffering...'); }
        }, false);

        videoEl.addEventListener('loadedmetadata', function () {
            if (!state.active) { return; }
            state.durationMs = isFinite(videoEl.duration) ? (videoEl.duration * 1000) : 0;
            if (!state.currentItem.isLive && state.resumeMs > 5000 && state.durationMs > state.resumeMs + 5000) {
                try { videoEl.currentTime = state.resumeMs / 1000; } catch (e) { }
                state.resumeMs = 0;
            }
            updateProgressUI();
        }, false);

        videoEl.addEventListener('playing', function () {
            clearFailoverTimer();
            hideLoader();
            state.isPlaying = true;
            state.isPaused = false;
            updatePlayPauseUI();
        }, false);

        videoEl.addEventListener('pause', function () {
            state.isPaused = true;
            updatePlayPauseUI();
            persistProgress(true);
        }, false);

        videoEl.addEventListener('timeupdate', function () {
            if (!state.active) { return; }
            if (videoEl.currentTime > 0) {
                clearFailoverTimer();
                state.isPlaying = true;
            }
            state.currentTimeMs = (videoEl.currentTime || 0) * 1000;
            state.durationMs = isFinite(videoEl.duration) ? (videoEl.duration * 1000) : 0;
            updateProgressUI();
            persistProgress(false);
        }, false);

        videoEl.addEventListener('ended', function () {
            clearFailoverTimer();
            state.currentTimeMs = state.durationMs;
            persistProgress(true);
            if (!state.currentItem.isLive && showNextEpisodeCard()) {
                return;
            }
            state.isPaused = true;
            updatePlayPauseUI();
            showOSD(true);
        }, false);

        videoEl.addEventListener('error', function () {
            if (state.active) {
                recordPlaybackDiagnostic('HTML5_ERR', 'Error HTML5 / CORS', state.currentMirrorRawUrl);
                tryNextMirror('Error HTML5 / CORS');
            }
        }, false);
    }

    function startHTML5(url, isFailoverRetry) {
        cleanupHTML5();
        state.isPlaying = false;
        if (!isFailoverRetry) {
            showLoader('Cargando stream...');
        }
        hideError();
        hideNextEpisodeCard();
        clearSubtitles();
        startFailoverTimer();

        var v = el('html5-player');
        addClass(el('av-player'), 'hidden');
        removeClass(v, 'hidden');
        setTVTransparentMode(false);
        bindHTML5Events(v);

        state.audioTracks = [];
        state.subtitleTracks = [];
        state.selectedAudio = -1;
        state.selectedSubtitle = -1;

        var isHls = /\.m3u8(\?|$)/i.test(url) || url.indexOf('.m3u8') !== -1;
        var isDash = isDashUrl(url);

        if (isDash && typeof window.dashjs !== 'undefined' && typeof window.dashjs.MediaPlayer === 'function') {
            var dash = window.dashjs.MediaPlayer().create();
            state.dashInstance = dash;
            try {
                dash.updateSettings({
                    debug: { logLevel: 0 },
                    streaming: {
                        abr: { autoSwitchBitrate: { video: true, audio: true } },
                        fastSwitchEnabled: true
                    }
                });
            } catch (dashCfgErr) { }

            dash.on(window.dashjs.MediaPlayer.events.STREAM_INITIALIZED, function () {
                hideLoader();
                loadDashQualityLevels(dash);
                try {
                    var aTracks = dash.getTracksFor('audio') || [];
                    var ai;
                    state.audioTracks = [];
                    for (ai = 0; ai < aTracks.length; ai++) {
                        var cl = classifyTrackLanguage(aTracks[ai].lang, aTracks[ai].id);
                        state.audioTracks.push({ index: ai, langKey: cl.key, label: cl.label, rawTrack: aTracks[ai] });
                    }
                    var prefA = findPreferredAudioTrackIndex(state.audioTracks);
                    if (prefA >= 0 && state.audioTracks[prefA] && state.audioTracks[prefA].rawTrack) {
                        dash.setCurrentTrack(state.audioTracks[prefA].rawTrack);
                        state.selectedAudio = prefA;
                    } else if (state.audioTracks.length > 0) {
                        state.selectedAudio = 0;
                    }
                    var tTracks = dash.getTracksFor('text') || [];
                    var ti;
                    state.subtitleTracks = [];
                    for (ti = 0; ti < tTracks.length; ti++) {
                        var tcl = classifyTrackLanguage(tTracks[ti].lang, tTracks[ti].id);
                        state.subtitleTracks.push({ index: ti, langKey: tcl.key, label: tcl.label, rawTrack: tTracks[ti] });
                    }
                } catch (trErr) { }
                showOSD(true);
            });

            dash.on(window.dashjs.MediaPlayer.events.QUALITY_CHANGE_RENDERED, function (ev) {
                if (!ev || ev.mediaType !== 'video') { return; }
                if (state.selectedQualityMode === 'auto') {
                    var list = dash.getBitrateInfoListFor('video') || [];
                    var cur = list[ev.newQuality];
                    state.activeQualityLabel = (cur && cur.height > 0) ? ('Auto · ' + cur.height + 'p') : 'Auto';
                    updateQualityButtonLabel();
                }
            });

            dash.on(window.dashjs.MediaPlayer.events.ERROR, function (ev) {
                var errTxt = (ev && ev.error && ev.error.message) ? ev.error.message : 'DASH error';
                tryNextMirror('DASH ' + errTxt);
            });

            dash.initialize(v, url, true);
        } else if (isHls && typeof window.Hls !== 'undefined' && window.Hls.isSupported()) {
            var hls = new window.Hls({ enableWorker: false, manifestLoadingTimeOut: 5500 });
            state.hlsInstance = hls;

            hls.on(window.Hls.Events.MANIFEST_PARSED, function () {
                hideLoader();
                loadHlsQualityLevels(hls);
                var p = v.play();
                if (p && typeof p.catch === 'function') { p.catch(function () { }); }
                showOSD(true);
            });

            hls.on(window.Hls.Events.LEVEL_SWITCHED, function (ev, data) {
                if (!data || !hls.levels || !hls.levels[data.level]) { return; }
                if (state.selectedQualityMode === 'auto') {
                    var h = hls.levels[data.level].height;
                    state.activeQualityLabel = h > 0 ? ('Auto · ' + h + 'p') : 'Auto';
                    updateQualityButtonLabel();
                }
            });

            hls.on(window.Hls.Events.AUDIO_TRACKS_UPDATED, function (ev, data) {
                state.audioTracks = [];
                var trs = data && data.audioTracks ? data.audioTracks : [];
                var i;
                for (i = 0; i < trs.length; i++) {
                    var classified = classifyTrackLanguage(trs[i].lang, trs[i].name);
                    state.audioTracks.push({
                        index: i,
                        langKey: classified.key,
                        label: classified.label
                    });
                }
                var prefIdx = findPreferredAudioTrackIndex(state.audioTracks);
                if (prefIdx >= 0) {
                    hls.audioTrack = prefIdx;
                    state.selectedAudio = prefIdx;
                } else {
                    state.selectedAudio = hls.audioTrack;
                }
            });

            hls.on(window.Hls.Events.SUBTITLE_TRACKS_UPDATED, function (ev, data) {
                state.subtitleTracks = [];
                var trs = data && data.subtitleTracks ? data.subtitleTracks : [];
                var i;
                for (i = 0; i < trs.length; i++) {
                    var classified = classifyTrackLanguage(trs[i].lang, trs[i].name);
                    state.subtitleTracks.push({
                        index: i,
                        langKey: classified.key,
                        label: classified.label
                    });
                }
                state.selectedSubtitle = hls.subtitleTrack;
            });

            hls.on(window.Hls.Events.ERROR, function (ev, data) {
                if (data && data.fatal) {
                    tryNextMirror('HLS ' + (data.details || data.type || 'fatal'));
                }
            });

            hls.loadSource(url);
            hls.attachMedia(v);
        } else {
            state.qualityLevels = [];
            state.selectedQualityMode = 'auto';
            state.activeQualityLabel = 'Origen';
            updateQualityButtonLabel();
            v.src = url;
            v.load();
            var pr = v.play();
            if (pr && typeof pr.catch === 'function') { pr.catch(function () { }); }
            showOSD(true);
        }
    }

    /* ----------------------------------------------------------------------
       API PUBLICA DE CONTROL, ZAPPING Y PISTAS
       ---------------------------------------------------------------------- */

    function prepareMirrors(item, startMirrorIndex) {
        var urls = [];
        var labels = [];
        var i;

        if (item.mirrorObjects && item.mirrorObjects.length) {
            for (i = 0; i < item.mirrorObjects.length; i++) {
                var mo = item.mirrorObjects[i];
                if (mo && mo.url && urls.indexOf(mo.url) === -1) {
                    urls.push(mo.url);
                    labels.push((mo.server || 'Servidor') + (mo.lang ? (' (' + mo.lang + ')') : ''));
                }
            }
        }
        if (item.mirrors && item.mirrors.length) {
            for (i = 0; i < item.mirrors.length; i++) {
                if (item.mirrors[i] && urls.indexOf(item.mirrors[i]) === -1) {
                    urls.push(item.mirrors[i]);
                    labels.push('Servidor ' + urls.length);
                }
            }
        }
        if (item.url && urls.indexOf(item.url) === -1) {
            urls.unshift(item.url);
            labels.unshift('Servidor 1');
        }

        // Si el usuario eligio un servidor especifico (ej. Filemoon), colocarlo primero manteniendo el resto como failover
        if (typeof startMirrorIndex === 'number' && startMirrorIndex > 0 && startMirrorIndex < urls.length) {
            var pickedUrl = urls.splice(startMirrorIndex, 1)[0];
            var pickedLbl = labels.splice(startMirrorIndex, 1)[0];
            urls.unshift(pickedUrl);
            labels.unshift(pickedLbl);
        }

        state.mirrors = urls;
        state.mirrorLabels = labels;
        state.mirrorIndex = 0;
    }

    function resolveTmdbAndPlay(item) {
        abortResolverXhr();
        clearFailoverTimer();
        hideError();
        hideNextEpisodeCard();

        var base = normalizeBaseUrl(state.resolverBaseUrl);
        if (!base) {
            showError('Configura la URL del Servidor Resolver en Ajustes para reproducir titulos de TMDB.');
            return;
        }

        var mediaType = (item.type === 'movies') ? 'movie' : 'tv';
        var season = item.seasonNumber || 1;
        var episode = item.episodeNumber || 1;
        var titleParam = item.seriesTitle || item.title || '';

        showLoader('Buscando servidores para ' + item.title + '...');
        var subEl = el('osd-subtitle');
        if (subEl) { subEl.textContent = 'Resolviendo fuentes via Resolver (' + state.preferredLang + ')...'; }

        var reqUrl = base + '/api/resolve-tmdb' +
            '?type=' + encodeURIComponent(mediaType) +
            '&tmdb_id=' + encodeURIComponent(String(item.tmdbId)) +
            '&season=' + encodeURIComponent(String(season)) +
            '&episode=' + encodeURIComponent(String(episode)) +
            '&lang=' + encodeURIComponent(state.preferredLang || 'es-MX') +
            '&title=' + encodeURIComponent(titleParam);

        var xhr = new XMLHttpRequest();
        state.resolverXhr = xhr;
        xhr.open('GET', reqUrl, true);
        xhr.timeout = 45000;

        xhr.onreadystatechange = function () {
            if (xhr.readyState !== 4) { return; }
            if (state.resolverXhr === xhr) { state.resolverXhr = null; }
            if (!state.active) { return; }

            if (xhr.status >= 200 && xhr.status < 300) {
                try {
                    var data = JSON.parse(xhr.responseText);
                    if (data && data.ok && data.proxy_path) {
                        var primaryUrl = base + data.proxy_path;
                        var primaryLabel = (data.server || 'Resolver') + (data.lang ? (' (' + data.lang + ')') : '');
                        var urls = [primaryUrl];
                        var labels = [primaryLabel];
                        var alts = data.mirrors || [];
                        var i;
                        for (i = 0; i < alts.length; i++) {
                            if (alts[i] && alts[i].url && urls.indexOf(alts[i].url) === -1) {
                                urls.push(alts[i].url);
                                labels.push((alts[i].server || ('Respaldo ' + (i + 2))) + (alts[i].lang ? (' (' + alts[i].lang + ')') : ''));
                            }
                        }
                        state.mirrors = urls;
                        state.mirrorLabels = labels;
                        state.mirrorIndex = 0;
                        state.currentMirrorRawUrl = primaryUrl;
                        state.mirrorProxyUsed = true;
                        item.url = primaryUrl;
                        updateOSDMeta();
                        startEngine(primaryUrl, false);
                        return;
                    }
                    showError('El servidor Resolver no devolvio un flujo reproducible.');
                } catch (e) {
                    showError('Respuesta JSON invalida desde /api/resolve-tmdb.');
                }
            } else {
                var detail = 'No se encontraron servidores disponibles (HTTP ' + (xhr.status || 'sin conexion') + ').';
                try {
                    var ej = JSON.parse(xhr.responseText);
                    if (ej && ej.detail) { detail = ej.detail; }
                } catch (e2) { }
                showError(detail + ' Verifica el backend en Ajustes > Resolver / Proxy.');
            }
        };

        xhr.ontimeout = function () {
            if (state.resolverXhr === xhr) { state.resolverXhr = null; }
            if (state.active) { showError('Tiempo agotado (45s) buscando servidores en /api/resolve-tmdb.'); }
        };

        xhr.onerror = function () {
            if (state.resolverXhr === xhr) { state.resolverXhr = null; }
            if (state.active) { showError('No se pudo conectar al backend Resolver (' + base + ').'); }
        };

        try { xhr.send(null); } catch (ex) {
            state.resolverXhr = null;
            showError('Error XHR TMDB Resolver: ' + ex.message);
        }
    }

    function stopStallWatchdog() {
        if (state.stallTimer) {
            clearInterval(state.stallTimer);
            state.stallTimer = null;
        }
        state.stallTicks = 0;
        state.audioNoVideoTicks = 0;
        state.lastProgressMs = -1;
    }

    function detectAudioWithoutVideo() {
        if (!state.isPlaying || state.isPaused) { return false; }
        if (state.engine === 'html5') {
            var v = el('html5-player');
            if (v && !v.paused && v.readyState >= 2 && v.currentTime > 3 && (v.videoWidth === 0 || v.videoHeight === 0)) {
                return true;
            }
            return false;
        }
        if (state.engine === 'avplay' && hasAVPlay() && (state.currentTimeMs || 0) > 6000) {
            try {
                var info = window.webapis.avplay.getCurrentStreamInfo();
                if (info && info.length > 0) {
                    var hasVid = false;
                    var hasAud = false;
                    var i;
                    for (i = 0; i < info.length; i++) {
                        if (info[i].type === 'VIDEO') { hasVid = true; }
                        if (info[i].type === 'AUDIO') { hasAud = true; }
                    }
                    return hasAud && !hasVid;
                }
            } catch (e) {}
        }
        return false;
    }

    function startStallWatchdog(sessionId) {
        stopStallWatchdog();
        state.stallTimer = setInterval(function () {
            if (!state.active || state.playSessionId !== sessionId || state.isPaused) {
                return;
            }
            if (!hasClass(el('player-error'), 'hidden')) {
                return;
            }
            // Detector de audio sin imagen (pantalla negra)
            if (detectAudioWithoutVideo()) {
                state.audioNoVideoTicks++;
                if (state.audioNoVideoTicks >= 2) {
                    state.audioNoVideoTicks = 0;
                    recordPlaybackDiagnostic('AUDIO_NO_VIDEO', 'Audio activo sin pista de video', state.currentMirrorRawUrl);
                    if (state.playbackMode !== 'fluido') {
                        if (window.TizenStream.UI && typeof window.TizenStream.UI.showToast === 'function') {
                            window.TizenStream.UI.showToast('Audio sin imagen detectado: activando Modo Fluido...');
                        }
                        setPlaybackMode('fluido', true);
                        return;
                    }
                    tryNextMirror('Audio sin imagen (codec incompatible)');
                    return;
                }
            } else {
                state.audioNoVideoTicks = 0;
            }

            var cur = state.currentTimeMs || 0;
            if (state.isPlaying && cur > 0 && cur === state.lastProgressMs) {
                state.stallTicks++;
            } else {
                state.lastProgressMs = cur;
                state.stallTicks = 0;
            }
            // Recuperacion automatica ante congelamiento (10s sin avance)
            if (state.stallTicks >= 4) {
                state.stallTicks = 0;
                state.freezeRecoveryCount++;
                if (state.retryLevel < 2 && state.currentItem) {
                    state.retryLevel++;
                    var delayMs = state.retryLevel * 1200;
                    var resumeTarget = state.currentItem.isLive ? 0 : (state.currentTimeMs || state.resumeMs || 0);
                    if (state.retryLevel === 2 && state.playbackMode !== 'fluido') {
                        state.playbackMode = 'fluido';
                        updatePlaybackModeLabel();
                    }
                    showLoader('Recuperando transmision (intento ' + state.retryLevel + '/2)...');
                    setTimeout(function () {
                        if (!state.active || state.playSessionId !== sessionId) { return; }
                        state.resumeMs = resumeTarget;
                        var retryUrl = state.mirrors[state.mirrorIndex] || state.currentMirrorRawUrl;
                        if (retryUrl) { resolveAndPlayUrl(retryUrl, true); }
                    }, delayMs);
                } else {
                    stopStallWatchdog();
                    tryNextMirror('Congelamiento prolongado en la transmision.');
                }
            }
        }, 2500);
    }

    function playItem(item, playlist, index, resumeMs, startMirrorIndex) {
        var hasDirect = !!(item && (item.url || (item.mirrors && item.mirrors.length > 0) || (item.mirrorObjects && item.mirrorObjects.length > 0)));
        var canResolveTmdb = !!(item && item.tmdbId && !item.isLive && !item.catalogOnly);
        if (!item) { return; }
        if (!hasDirect && !canResolveTmdb) {
            if (window.TizenStream.UI && typeof window.TizenStream.UI.showToast === 'function') {
                window.TizenStream.UI.showToast('Este contenido no tiene transmision disponible en este momento.');
            }
            return;
        }

        if (window.TizenStream.Storage && typeof window.TizenStream.Storage.addToHistory === 'function') {
            window.TizenStream.Storage.addToHistory(item);
        }
        if (item.isLive && window.TizenStream.Storage) {
            if (typeof window.TizenStream.Storage.saveLastChannel === 'function') {
                window.TizenStream.Storage.saveLastChannel(item);
            }
            if (typeof window.TizenStream.Storage.addRecentChannel === 'function') {
                window.TizenStream.Storage.addRecentChannel(item);
            }
        }

        state.playSessionId = (state.playSessionId || 0) + 1;
        state.retryLevel = 0;
        state.active = true;
        state.engine = hasAVPlay() ? 'avplay' : 'html5';
        state.currentItem = item;
        prepareMirrors(item, startMirrorIndex);
        state.playlist = (playlist && playlist.length) ? playlist : [item];
        state.playlistIndex = typeof index === 'number' ? index : 0;
        state.currentTimeMs = 0;
        state.durationMs = 0;
        state.lastSavedAt = 0;
        state.reconnectAttempted = false;

        state.failoverAttempts = 0;
        state.urlRenewAttempted = false;
        var savedProg = (!item.isLive && window.TizenStream.Storage) ? window.TizenStream.Storage.getProgressFor(item.id) : null;
        state.resumeMs = typeof resumeMs === 'number' ? resumeMs : (savedProg ? savedProg.currentMs : 0);

        addClass(el('app-shell'), 'hidden');
        removeClass(el('player-layer'), 'hidden');
        addClass(el('tracks-modal'), 'hidden');
        addClass(el('quality-modal'), 'hidden');
        hideNextEpisodeCard();
        state.qualityLevels = [];
        state.selectedQualityMode = state.preferredQuality || 'auto';
        state.activeQualityLabel = state.preferredQuality === 'max' ? 'Max' : (state.preferredQuality === '720' ? '720p' : (state.preferredQuality === '480' ? '480p' : 'Auto'));

        if (window.TizenStream.Remote) {
            window.TizenStream.Remote.setScope('player');
        }

        updateOSDMeta();
        startStallWatchdog(state.playSessionId);

        if (!hasDirect && canResolveTmdb) {
            resolveTmdbAndPlay(item);
            return;
        }

        var startUrl = state.mirrors[0];
        resolveAndPlayUrl(startUrl, false);
    }

    function stopAndClose() {
        if (!state.active) { return; }
        abortResolverXhr();
        clearFailoverTimer();
        stopStallWatchdog();
        persistProgress(true);
        state.playSessionId = (state.playSessionId || 0) + 1;
        state.active = false;
        state.isPlaying = false;
        state.isPaused = false;

        hideOSD();
        hideLoader();
        hideError();
        hideNextEpisodeCard();
        clearSubtitles();
        addClass(el('zap-banner'), 'hidden');
        addClass(el('tracks-modal'), 'hidden');
        addClass(el('quality-modal'), 'hidden');

        if (state.engine === 'avplay') {
            cleanupAVPlay();
        } else {
            cleanupHTML5();
        }

        setTVTransparentMode(false);
        addClass(el('player-layer'), 'hidden');
        removeClass(el('app-shell'), 'hidden');

        if (window.TizenStream.Remote) {
            window.TizenStream.Remote.setScope('app');
        }
        if (typeof state.callbacks.onClose === 'function') {
            state.callbacks.onClose();
        }
    }

    function togglePlayPause() {
        if (!state.active) { return; }
        if (state.engine === 'avplay') {
            try {
                var st = window.webapis.avplay.getState();
                if (st === 'PLAYING') {
                    window.webapis.avplay.pause();
                    state.isPaused = true;
                    persistProgress(true);
                } else if (st === 'PAUSED' || st === 'READY') {
                    window.webapis.avplay.play();
                    state.isPaused = false;
                }
            } catch (e) { }
        } else {
            var v = el('html5-player');
            if (v) {
                if (v.paused) { v.play(); state.isPaused = false; }
                else { v.pause(); state.isPaused = true; }
            }
        }
        updatePlayPauseUI();
        showOSD(false);
    }

    function seekRelative(deltaMs) {
        if (!state.active || (state.currentItem && state.currentItem.isLive)) {
            showOSD(false);
            return;
        }
        if (state.engine === 'avplay') {
            try {
                if (deltaMs > 0) { window.webapis.avplay.jumpForward(deltaMs); }
                else { window.webapis.avplay.jumpBackward(-deltaMs); }
            } catch (e) {
                try { window.webapis.avplay.seekTo(Math.max(0, state.currentTimeMs + deltaMs)); } catch (e2) { }
            }
        } else {
            var v = el('html5-player');
            if (v && isFinite(v.duration)) {
                v.currentTime = Math.max(0, Math.min(v.duration, v.currentTime + (deltaMs / 1000)));
            }
        }
        showOSD(false);
    }

    function switchChannel(step) {
        if (!state.active || !state.playlist || state.playlist.length <= 1) { return; }
        persistProgress(true);
        var len = state.playlist.length;
        var nextIdx = (state.playlistIndex + step + len) % len;
        var nextItem = state.playlist[nextIdx];
        if (!nextItem) { return; }

        state.playlistIndex = nextIdx;
        state.currentItem = nextItem;
        if (nextItem.isLive && window.TizenStream.Storage) {
            if (typeof window.TizenStream.Storage.saveLastChannel === 'function') {
                window.TizenStream.Storage.saveLastChannel(nextItem);
            }
            if (typeof window.TizenStream.Storage.addRecentChannel === 'function') {
                window.TizenStream.Storage.addRecentChannel(nextItem);
            }
        }
        prepareMirrors(nextItem);
        state.currentTimeMs = 0;
        state.durationMs = 0;
        state.resumeMs = 0;

        hideNextEpisodeCard();
        if (window.TizenStream.Remote) {
            window.TizenStream.Remote.setScope('player');
        }
        updateOSDMeta();
        showZapBanner(nextItem, nextIdx);

        if ((!state.mirrors || state.mirrors.length === 0) && nextItem.tmdbId && !nextItem.isLive) {
            resolveTmdbAndPlay(nextItem);
            return;
        }
        resolveAndPlayUrl(state.mirrors[0], false);
    }

    function renderQualityModal() {
        var listEl = el('quality-options-list');
        if (!listEl) { return; }
        var html = '';
        var i;

        if (state.qualityLevels.length === 0) {
            html = '<button class="track-item selected focusable" data-zone="quality" data-action="close-quality">Calidad unica (Origen)</button>';
        } else {
            html += '<button class="track-item' + (state.selectedQualityMode === 'auto' ? ' selected' : '') + ' focusable" data-zone="quality" data-action="select-quality" data-mode="auto" data-index="-1">Auto (Adaptativa)</button>';
            html += '<button class="track-item' + (state.selectedQualityMode === 'max' ? ' selected' : '') + ' focusable" data-zone="quality" data-action="select-quality" data-mode="max" data-index="-1">Maxima disponible (' + state.qualityLevels[0].shortLabel + ')</button>';
            for (i = 0; i < state.qualityLevels.length; i++) {
                var q = state.qualityLevels[i];
                var isSel = (state.selectedQualityMode === ('level:' + q.levelIndex));
                html += '<button class="track-item' + (isSel ? ' selected' : '') + ' focusable" data-zone="quality" data-action="select-quality" data-mode="level" data-index="' + q.levelIndex + '">' + q.label + '</button>';
            }
        }
        listEl.innerHTML = html;
    }

    function openQualityModal() {
        if (state.osdTimer) { clearTimeout(state.osdTimer); state.osdTimer = null; }
        renderQualityModal();
        removeClass(el('quality-modal'), 'hidden');
        if (window.TizenStream.Remote) {
            window.TizenStream.Remote.setScope('quality');
            window.TizenStream.Remote.focusFirstIn(el('quality-modal'));
        }
    }

    function closeQualityModal() {
        addClass(el('quality-modal'), 'hidden');
        if (window.TizenStream.Remote) {
            window.TizenStream.Remote.setScope('player');
        }
        showOSD(true);
    }

    function renderTracksModal() {
        var aList = el('audio-tracks-list');
        var sList = el('subtitle-tracks-list');
        var mCol = el('mirrors-tracks-col');
        var mList = el('mirrors-tracks-list');
        var aHtml = '';
        var i;

        if (state.audioTracks.length === 0) {
            aHtml = '<button class="track-item selected focusable" data-zone="tracks" data-action="select-audio" data-index="-1">Original / Predeterminado</button>';
        } else {
            for (i = 0; i < state.audioTracks.length; i++) {
                var a = state.audioTracks[i];
                aHtml += '<button class="track-item' + (a.index === state.selectedAudio ? ' selected' : '') + ' focusable" data-zone="tracks" data-action="select-audio" data-index="' + a.index + '">' + a.label + '</button>';
            }
        }
        aList.innerHTML = aHtml;

        var sHtml = '<button class="track-item' + (state.selectedSubtitle === -1 ? ' selected' : '') + ' focusable" data-zone="tracks" data-action="select-sub" data-index="-1">Desactivados</button>';
        for (i = 0; i < state.subtitleTracks.length; i++) {
            var s = state.subtitleTracks[i];
            sHtml += '<button class="track-item' + (s.index === state.selectedSubtitle ? ' selected' : '') + ' focusable" data-zone="tracks" data-action="select-sub" data-index="' + s.index + '">' + s.label + '</button>';
        }
        sList.innerHTML = sHtml;

        // Bloque 3: Cambiar Version / Servidor (Mirrors) conservando posicion exacta
        if (mCol && mList) {
            if (state.mirrors && state.mirrors.length > 1) {
                var mHtml = '';
                for (i = 0; i < state.mirrors.length; i++) {
                    var mLbl = (state.mirrorLabels && state.mirrorLabels[i]) ? state.mirrorLabels[i] : ('Servidor ' + (i + 1));
                    mHtml += '<button class="track-item' + (i === state.mirrorIndex ? ' selected' : '') + ' focusable" data-zone="tracks" data-action="select-mirror" data-index="' + i + '">' + mLbl + '</button>';
                }
                mList.innerHTML = mHtml;
                removeClass(mCol, 'hidden');
            } else {
                mList.innerHTML = '';
                addClass(mCol, 'hidden');
            }
        }
    }

    function switchToMirrorAt(idx) {
        if (!state.mirrors || idx < 0 || idx >= state.mirrors.length) { return; }
        if (idx === state.mirrorIndex) {
            closeTracksModal();
            return;
        }
        var resumePos = (state.currentItem && !state.currentItem.isLive) ? state.currentTimeMs : 0;
        state.mirrorIndex = idx;
        state.resumeMs = resumePos;
        state.currentItem.url = state.mirrors[idx];

        addClass(el('tracks-modal'), 'hidden');
        if (window.TizenStream.Remote) {
            window.TizenStream.Remote.setScope('player');
        }

        var mLbl = (state.mirrorLabels && state.mirrorLabels[idx]) ? state.mirrorLabels[idx] : ('Servidor ' + (idx + 1));
        var msg = 'Cambiando a ' + mLbl + (resumePos > 3000 ? (' (retomando ' + formatTime(resumePos) + ')') : '') + '...';
        if (window.TizenStream.UI && typeof window.TizenStream.UI.showToast === 'function') {
            window.TizenStream.UI.showToast(msg);
        }
        updateOSDMeta();
        resolveAndPlayUrl(state.mirrors[idx], false);
    }

    function openTracksModal() {
        if (state.osdTimer) { clearTimeout(state.osdTimer); state.osdTimer = null; }
        renderTracksModal();
        removeClass(el('tracks-modal'), 'hidden');
        if (window.TizenStream.Remote) {
            window.TizenStream.Remote.setScope('tracks');
            window.TizenStream.Remote.focusFirstIn(el('tracks-modal'));
        }
    }

    function closeTracksModal() {
        addClass(el('tracks-modal'), 'hidden');
        if (window.TizenStream.Remote) {
            window.TizenStream.Remote.setScope('player');
        }
        showOSD(true);
    }

    function selectAudio(idx) {
        state.selectedAudio = idx;
        if (state.engine === 'avplay' && idx >= 0) {
            try { window.webapis.avplay.setSelectTrack('AUDIO', idx); } catch (e) { }
        } else if (state.hlsInstance && idx >= 0) {
            state.hlsInstance.audioTrack = idx;
        } else if (state.dashInstance && idx >= 0 && state.audioTracks[idx] && state.audioTracks[idx].rawTrack) {
            try { state.dashInstance.setCurrentTrack(state.audioTracks[idx].rawTrack); } catch (eDashA) { }
        }
        renderTracksModal();
        window.TizenStream.Remote.focusFirstIn(el('audio-tracks-list'));
    }

    function selectSubtitle(idx) {
        state.selectedSubtitle = idx;
        if (state.engine === 'avplay') {
            try {
                if (idx < 0) {
                    window.webapis.avplay.setSilentSubtitle(true);
                    clearSubtitles();
                } else {
                    window.webapis.avplay.setSilentSubtitle(false);
                    window.webapis.avplay.setSelectTrack('TEXT', idx);
                }
            } catch (e) { }
        } else if (state.hlsInstance) {
            state.hlsInstance.subtitleTrack = idx;
        } else if (state.dashInstance) {
            try {
                if (idx < 0) {
                    state.dashInstance.enableText(false);
                } else {
                    state.dashInstance.enableText(true);
                    state.dashInstance.setTextTrack(idx);
                }
            } catch (eDashS) { }
        }
        renderTracksModal();
        window.TizenStream.Remote.focusFirstIn(el('subtitle-tracks-list'));
    }

    function handleAction(action, targetEl) {
        if (action === 'play-pause') { togglePlayPause(); }
        else if (action === 'rewind') { seekRelative(-CFG.SEEK_STEP_MS); }
        else if (action === 'forward') { seekRelative(CFG.SEEK_STEP_MS); }
        else if (action === 'prev-channel') { switchChannel(-1); }
        else if (action === 'next-channel') { switchChannel(1); }
        else if (action === 'vol-down') { adjustVolume(-1); resetOSDTimer(); }
        else if (action === 'vol-up') { adjustVolume(1); resetOSDTimer(); }
        else if (action === 'quality') { openQualityModal(); }
        else if (action === 'playback-mode') {
            setPlaybackMode(state.playbackMode === 'fluido' ? 'normal' : 'fluido', true);
            resetOSDTimer();
        }
        else if (action === 'close-quality') { closeQualityModal(); }
        else if (action === 'select-quality') {
            applyQualityChoice(targetEl.getAttribute('data-mode'), parseInt(targetEl.getAttribute('data-index'), 10), false);
            closeQualityModal();
        }
        else if (action === 'tracks') { openTracksModal(); }
        else if (action === 'favorite') {
            if (state.currentItem && typeof state.callbacks.onToggleFavorite === 'function') {
                state.callbacks.onToggleFavorite(state.currentItem);
                updateFavoriteUI();
            }
            resetOSDTimer();
        }
        else if (action === 'stop' || action === 'cancel-next-ep') { stopAndClose(); }
        else if (action === 'play-next-ep') { switchChannel(1); }
        else if (action === 'close-tracks') { closeTracksModal(); }
        else if (action === 'select-audio') { selectAudio(parseInt(targetEl.getAttribute('data-index'), 10)); }
        else if (action === 'select-sub') { selectSubtitle(parseInt(targetEl.getAttribute('data-index'), 10)); }
        else if (action === 'select-mirror') { switchToMirrorAt(parseInt(targetEl.getAttribute('data-index'), 10)); }
        else if (action === 'seek-bar') { togglePlayPause(); }
    }

    function handleMediaKey(keyCode) {
        var K = window.TizenStream.Remote.KEYS;
        if (!state.active) { return; }
        if (keyCode === 'osd-activity') { resetOSDTimer(); return; }
        if (typeof keyCode === 'string' && keyCode.indexOf('digit:') === 0) {
            handleNumericDigit(keyCode.substring(6));
            return;
        }
        if (keyCode === K.VOL_UP) { adjustVolume(1); return; }
        if (keyCode === K.VOL_DOWN) { adjustVolume(-1); return; }
        if (keyCode === K.VOL_MUTE) { toggleMute(); return; }

        if (keyCode === K.PLAY) { if (state.isPaused) { togglePlayPause(); } else { showOSD(false); } }
        else if (keyCode === K.PAUSE) { if (!state.isPaused) { togglePlayPause(); } else { showOSD(false); } }
        else if (keyCode === K.PLAY_PAUSE) { togglePlayPause(); }
        else if (keyCode === K.STOP) { stopAndClose(); }
        else if (keyCode === K.REWIND) { seekRelative(-CFG.SEEK_STEP_MS); }
        else if (keyCode === K.FAST_FORWARD) { seekRelative(CFG.SEEK_STEP_MS); }
        else if (keyCode === K.CH_UP || keyCode === K.PAGE_UP) { switchChannel(1); }
        else if (keyCode === K.CH_DOWN || keyCode === K.PAGE_DOWN) { switchChannel(-1); }
        else if (keyCode === K.UP && hasClass(el('player-osd'), 'osd-hidden')) {
            if (state.currentItem && state.currentItem.isLive) { switchChannel(1); }
            else { showOSD(true); }
        } else if (keyCode === K.DOWN && hasClass(el('player-osd'), 'osd-hidden')) {
            if (state.currentItem && state.currentItem.isLive) { switchChannel(-1); }
            else { showOSD(true); }
        } else if (keyCode === K.ENTER || keyCode === K.LEFT || keyCode === K.RIGHT) {
            showOSD(true);
        }
    }

    function handleBack() {
        if (!state.active) { return false; }
        if (!hasClass(el('quality-modal'), 'hidden')) {
            closeQualityModal();
            return true;
        }
        if (!hasClass(el('tracks-modal'), 'hidden')) {
            closeTracksModal();
            return true;
        }
        if (!hasClass(el('next-episode-card'), 'hidden')) {
            stopAndClose();
            return true;
        }
        if (!hasClass(el('player-osd'), 'osd-hidden') && hasClass(el('player-error'), 'hidden')) {
            hideOSD();
            return true;
        }
        stopAndClose();
        return true;
    }

    document.addEventListener('visibilitychange', function () {
        if (!state.active || state.engine !== 'avplay' || !hasAVPlay()) { return; }
        try {
            if (document.hidden) {
                persistProgress(true);
                if (typeof window.webapis.avplay.suspend === 'function') {
                    window.webapis.avplay.suspend();
                }
            } else {
                if (typeof window.webapis.avplay.restore === 'function') {
                    window.webapis.avplay.restore();
                }
            }
        } catch (e) { }
    }, false);

    function checkChannelsWithBackend(channels, onSuccess, onError) {
        var base = normalizeBaseUrl(state.resolverBaseUrl);
        if (!base) {
            if (onError) { onError('Configura la URL del Servidor Resolver en Ajustes.'); }
            return;
        }
        var xhr = new XMLHttpRequest();
        xhr.open('POST', base + '/api/check-channels', true);
        xhr.timeout = 45000;
        xhr.setRequestHeader('Content-Type', 'application/json');
        xhr.onreadystatechange = function () {
            if (xhr.readyState !== 4) { return; }
            if (xhr.status >= 200 && xhr.status < 300) {
                try {
                    onSuccess(JSON.parse(xhr.responseText));
                } catch (e) {
                    if (onError) { onError('Respuesta JSON invalida del verificador.'); }
                }
            } else {
                if (onError) { onError('Error del backend verificador (HTTP ' + (xhr.status || 'sin conexion') + ').'); }
            }
        };
        xhr.ontimeout = function () { if (onError) { onError('Tiempo agotado verificando canales.'); } };
        xhr.onerror = function () { if (onError) { onError('Conecta el backend Python (' + base + ') para verificar canales sin CORS.'); } };
        try {
            xhr.send(JSON.stringify({ channels: channels }));
        } catch (ex) {
            if (onError) { onError(ex.message); }
        }
    }

    function zapToNumber(num) {
        if (!state.active || !state.playlist || state.playlist.length === 0) { return; }
        var targetNum = parseInt(num, 10);
        if (!targetNum || targetNum <= 0) { return; }
        var idx = -1;
        var customId = (window.TizenStream.Storage && typeof window.TizenStream.Storage.findChannelIdByNumber === 'function')
            ? window.TizenStream.Storage.findChannelIdByNumber(targetNum)
            : null;
        var i;
        if (customId) {
            for (i = 0; i < state.playlist.length; i++) {
                if (state.playlist[i] && state.playlist[i].id === customId) { idx = i; break; }
            }
        }
        if (idx === -1 && targetNum >= 1 && targetNum <= state.playlist.length) {
            idx = targetNum - 1;
        }
        if (idx >= 0 && idx !== state.playlistIndex) {
            switchChannel(idx - state.playlistIndex);
        }
    }

    window.TizenStream.Player = {
        init: function (cbs) {
            state.callbacks.onClose = cbs && cbs.onClose ? cbs.onClose : null;
            state.callbacks.onToggleFavorite = cbs && cbs.onToggleFavorite ? cbs.onToggleFavorite : null;
            state.callbacks.isFavorite = cbs && cbs.isFavorite ? cbs.isFavorite : null;
            state.callbacks.onChannelOffline = cbs && cbs.onChannelOffline ? cbs.onChannelOffline : null;

            // Compatibilidad OTA desde WGT v10.3.1: inyectar boton Modo Normal/Fluido en OSD si no existe en HTML base
            if (!el('osd-mode-btn')) {
                var qBtn = el('osd-quality-btn');
                if (qBtn && qBtn.parentNode) {
                    var mBtn = document.createElement('button');
                    mBtn.className = 'osd-btn focusable';
                    mBtn.id = 'osd-mode-btn';
                    mBtn.setAttribute('data-zone', 'player');
                    mBtn.setAttribute('data-action', 'playback-mode');
                    mBtn.innerHTML = '<span class="osd-icon">&#9889;</span><span class="osd-label" id="osd-mode-label">Modo: Normal</span>';
                    qBtn.parentNode.insertBefore(mBtn, qBtn.nextSibling);
                }
            }

            // En navegador de PC (!isTizen), eliminar <object id="av-player"> para evitar el cuadro blanco de complemento no compatible
            if (!hasAVPlay()) {
                addClass(document.body, 'pc-mode');
                var avObj = el('av-player');
                if (avObj && avObj.parentNode) {
                    avObj.parentNode.removeChild(avObj);
                }
            }
        },
        setPreferredLanguage: function (lang) {
            state.preferredLang = (lang === 'es-ES') ? 'es-ES' : 'es-MX';
        },
        setPreferredQuality: function (qual) {
            state.preferredQuality = (qual === 'max' || qual === '720' || qual === '480') ? qual : 'auto';
        },
        setPlaybackMode: function (mode) {
            setPlaybackMode(mode, false);
        },
        getPlaybackMode: function () {
            return state.playbackMode || 'normal';
        },
        getRecoveryStats: function () {
            return {
                playbackMode: state.playbackMode || 'normal',
                freezeRecoveries: state.freezeRecoveryCount || 0
            };
        },
        setResolverUrl: function (url) {
            state.resolverBaseUrl = normalizeBaseUrl(url);
        },
        isEmbedUrl: isEmbedUrl,
        testResolverHealth: testResolverHealth,
        checkChannelsWithBackend: checkChannelsWithBackend,
        play: playItem,
        stop: stopAndClose,
        zapToNumber: zapToNumber,
        isActive: function () { return state.active; },
        getFailoverTimeoutMs: function () { return CFG.FAILOVER_TIMEOUT_MS || 30000; },
        hasAVPlay: hasAVPlay,
        handleAction: handleAction,
        handleMediaKey: handleMediaKey,
        handleBack: handleBack
    };
})(window);
