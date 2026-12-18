/* ==========================================================================
   storage.js - Capa unificada de persistencia localStorage en ES5 puro
   Gestiona: Catalogo publico, Fuentes (M3U, Xtream, Jellyfin), Idioma preferido,
   Canales caidos con expiracion de 12h, EPG, TMDB, Favoritos y Continuar viendo.
   100% compatible con Tizen 3.0 / Chrome 47.
   ========================================================================== */

(function (window) {
    'use strict';

    window.TizenStream = window.TizenStream || {};

    var CFG = window.TizenStream.Config;
    var KEYS = CFG.STORAGE_KEYS;
    var MAX_PROGRESS_ITEMS = 20;
    var MAX_HISTORY_ITEMS = 30;
    var MAX_TMDB_CACHE = 140;

    function readJson(key, fallback) {
        try {
            var raw = window.localStorage.getItem(key);
            if (!raw) { return fallback; }
            var parsed = JSON.parse(raw);
            return parsed !== null && typeof parsed !== 'undefined' ? parsed : fallback;
        } catch (e) {
            return fallback;
        }
    }

    function writeJson(key, value) {
        try {
            window.localStorage.setItem(key, JSON.stringify(value));
            return true;
        } catch (e) {
            return false;
        }
    }

    function getDefaultPublicMap() {
        var map = {};
        var list = CFG.PUBLIC_LIST_CATALOG || [];
        var i;
        for (i = 0; i < list.length; i++) {
            map[list[i].id] = !!list[i].defaultEnabled;
        }
        return map;
    }

    function isTizenUA() {
        var ua = (typeof navigator !== 'undefined' && navigator.userAgent) ? navigator.userAgent : '';
        return ua.indexOf('Tizen') !== -1;
    }

    function isLoopbackUrl(u) {
        var s = String(u || '').toLowerCase();
        return s.indexOf('127.0.0.1') !== -1 || s.indexOf('localhost') !== -1;
    }

    function getDefaultSettings() {
        return {
            includeDefaultOpen: true,
            hideOfflineChannels: true,
            enabledPublicLists: getDefaultPublicMap(),
            sources: [],
            epgUrl: '',
            tmdbApiKey: '',
            // En televisor Samsung fisico nunca usar 127.0.0.1/localhost por defecto
            resolverUrl: isTizenUA() ? '' : (CFG.DEFAULT_RESOLVER_URL || 'http://127.0.0.1:8000'),
            operationMode: 'auto', // 'auto' | 'autonomous' | 'local' | 'remote'
            remoteBackendUrl: '',
            remoteCatalogJsonUrl: '',
            parentalEnabled: false,
            parentalPin: '0000',
            preferredLang: 'es-MX',
            tmdbLang: 'es-MX',
            preferredQuality: 'auto', // 'max' | 'auto' | '720' | '480'
            timezone: CFG.DEFAULT_TIMEZONE || 'America/Lima',
            autoRefreshMinutes: 60,
            autoCheckChannels: false
        };
    }

    function getSettings() {
        var defaults = getDefaultSettings();
        var saved = readJson(KEYS.SETTINGS, null);
        if (!saved || typeof saved !== 'object') {
            return defaults;
        }

        var pubMap = getDefaultPublicMap();
        if (saved.enabledPublicLists && typeof saved.enabledPublicLists === 'object') {
            var k;
            for (k in saved.enabledPublicLists) {
                if (Object.prototype.hasOwnProperty.call(saved.enabledPublicLists, k)) {
                    pubMap[k] = !!saved.enabledPublicLists[k];
                }
            }
        }

        var cleanSources = [];
        var rawSources = Object.prototype.toString.call(saved.sources) === '[object Array]' ? saved.sources : [];
        var i;
        for (i = 0; i < rawSources.length; i++) {
            if (rawSources[i] && rawSources[i].id !== 'src_default_pe') {
                cleanSources.push(rawSources[i]);
            }
        }

        var lang = (saved.preferredLang === 'es-ES' || saved.tmdbLang === 'es-ES') ? 'es-ES' : 'es-MX';
        var qual = (saved.preferredQuality === 'max' || saved.preferredQuality === '720' || saved.preferredQuality === '480')
            ? saved.preferredQuality
            : 'auto';

        var savedResolver = typeof saved.resolverUrl === 'string' ? saved.resolverUrl : defaults.resolverUrl;
        if (isTizenUA() && isLoopbackUrl(savedResolver)) {
            savedResolver = '';
        }

        var opMode = (saved.operationMode === 'autonomous' || saved.operationMode === 'local' || saved.operationMode === 'remote')
            ? saved.operationMode
            : 'auto';

        return {
            includeDefaultOpen: typeof saved.includeDefaultOpen === 'boolean' ? saved.includeDefaultOpen : true,
            hideOfflineChannels: typeof saved.hideOfflineChannels === 'boolean' ? saved.hideOfflineChannels : true,
            enabledPublicLists: pubMap,
            sources: cleanSources,
            epgUrl: saved.epgUrl || '',
            tmdbApiKey: saved.tmdbApiKey || '',
            resolverUrl: savedResolver,
            operationMode: opMode,
            remoteBackendUrl: typeof saved.remoteBackendUrl === 'string' ? saved.remoteBackendUrl : '',
            remoteCatalogJsonUrl: typeof saved.remoteCatalogJsonUrl === 'string' ? saved.remoteCatalogJsonUrl : '',
            parentalEnabled: !!saved.parentalEnabled,
            parentalPin: (saved.parentalPin && /^\d{4}$/.test(String(saved.parentalPin))) ? String(saved.parentalPin) : '0000',
            preferredLang: lang,
            tmdbLang: lang,
            preferredQuality: qual,
            timezone: saved.timezone || CFG.DEFAULT_TIMEZONE || 'America/Lima',
            autoRefreshMinutes: typeof saved.autoRefreshMinutes === 'number' ? saved.autoRefreshMinutes : 60,
            autoCheckChannels: typeof saved.autoCheckChannels === 'boolean' ? saved.autoCheckChannels : false
        };
    }

    function saveSettings(settings) {
        if (settings) {
            settings.tmdbLang = settings.preferredLang === 'es-ES' ? 'es-ES' : 'es-MX';
            settings.preferredLang = settings.tmdbLang;
        }
        return writeJson(KEYS.SETTINGS, settings);
    }

    // --- Canales caidos con expiracion automatica de 12 horas ---

    function getOfflineMap() {
        var map = readJson(KEYS.OFFLINE_CHANNELS, {});
        if (!map || typeof map !== 'object') { return {}; }
        var now = new Date().getTime();
        var changed = false;
        var k;
        for (k in map) {
            if (Object.prototype.hasOwnProperty.call(map, k)) {
                if (!map[k] || map[k] < now) {
                    delete map[k];
                    changed = true;
                }
            }
        }
        if (changed) {
            writeJson(KEYS.OFFLINE_CHANNELS, map);
        }
        return map;
    }

    function markChannelOffline(channelKey) {
        if (!channelKey) { return; }
        var map = getOfflineMap();
        map[String(channelKey)] = new Date().getTime() + (CFG.OFFLINE_TTL_MS || (12 * 3600 * 1000));
        writeJson(KEYS.OFFLINE_CHANNELS, map);
    }

    function isChannelOffline(channelKey) {
        if (!channelKey) { return false; }
        var map = getOfflineMap();
        var exp = map[String(channelKey)];
        return !!(exp && exp > new Date().getTime());
    }

    function getOfflineCount() {
        var map = getOfflineMap();
        var count = 0;
        var k;
        for (k in map) {
            if (Object.prototype.hasOwnProperty.call(map, k)) { count++; }
        }
        return count;
    }

    function clearOfflineChannels() {
        return writeJson(KEYS.OFFLINE_CHANNELS, {});
    }

    // Limpieza automatica unica en v3.0 para rehabilitar todos los canales tras integrar world_ip_tv + Proxy
    (function resetLegacyCorsOfflineOnce() {
        try {
            var flagKey = 'ts_offline_proxy_reset_v2';
            if (!window.localStorage.getItem(flagKey)) {
                writeJson(KEYS.OFFLINE_CHANNELS, {});
                window.localStorage.setItem(flagKey, '1');
            }
        } catch (e) {}
    })();

    // --- Favoritos ---

    function getFavorites() {
        var favs = readJson(KEYS.FAVORITES, {});
        return (favs && typeof favs === 'object') ? favs : {};
    }

    function saveFavorites(favMap) {
        return writeJson(KEYS.FAVORITES, favMap || {});
    }

    function clearFavorites() {
        return writeJson(KEYS.FAVORITES, {});
    }

    // --- Continuar viendo ---

    function getProgressMap() {
        var map = readJson(KEYS.PROGRESS, {});
        return (map && typeof map === 'object') ? map : {};
    }

    function saveProgress(item, currentMs, durationMs) {
        if (!item || item.isLive || !durationMs || durationMs <= 0) { return; }
        var map = getProgressMap();
        var pct = Math.round((currentMs / durationMs) * 100);

        if (pct >= 94) {
            if (map[item.id]) {
                delete map[item.id];
                writeJson(KEYS.PROGRESS, map);
            }
            return;
        }
        if (currentMs < 5000) { return; }

        map[item.id] = {
            id: item.id,
            title: item.episodeLabel ? (item.seriesTitle + ' ' + item.episodeLabel) : item.title,
            seriesTitle: item.seriesTitle || '',
            episodeLabel: item.episodeLabel || '',
            group: item.group || '',
            type: item.type || 'movies',
            poster: item.poster || item.logo || '',
            backdrop: item.backdrop || '',
            url: item.url,
            archiveId: item.archiveId || '',
            isArchiveVod: !!item.isArchiveVod,
            format: item.format || 'VOD',
            currentMs: Math.floor(currentMs),
            durationMs: Math.floor(durationMs),
            percent: Math.min(99, Math.max(1, pct)),
            updatedAt: new Date().getTime()
        };

        var list = [];
        var k;
        for (k in map) {
            if (Object.prototype.hasOwnProperty.call(map, k)) { list.push(map[k]); }
        }
        if (list.length > MAX_PROGRESS_ITEMS) {
            list.sort(function (a, b) { return (b.updatedAt || 0) - (a.updatedAt || 0); });
            var trimmed = {};
            var i;
            for (i = 0; i < MAX_PROGRESS_ITEMS; i++) { trimmed[list[i].id] = list[i]; }
            map = trimmed;
        }
        writeJson(KEYS.PROGRESS, map);
    }

    function getProgressFor(itemId) {
        var map = getProgressMap();
        return map[itemId] || null;
    }

    function getContinueWatchingList() {
        var map = getProgressMap();
        var arr = [];
        var k;
        for (k in map) {
            if (Object.prototype.hasOwnProperty.call(map, k)) { arr.push(map[k]); }
        }
        arr.sort(function (a, b) { return (b.updatedAt || 0) - (a.updatedAt || 0); });
        return arr;
    }

    function clearProgress() {
        return writeJson(KEYS.PROGRESS, {});
    }

    // --- Historial de reproduccion (TV en Vivo + VOD, ultimos 30) ---

    function getHistoryList() {
        var list = readJson(KEYS.HISTORY, []);
        return Object.prototype.toString.call(list) === '[object Array]' ? list : [];
    }

    function addToHistory(item) {
        if (!item || !item.id) { return; }
        var list = getHistoryList();
        var filtered = [];
        var i;
        for (i = 0; i < list.length; i++) {
            if (list[i] && list[i].id !== item.id) {
                filtered.push(list[i]);
            }
        }
        filtered.unshift({
            id: item.id,
            title: item.episodeLabel ? (item.seriesTitle + ' ' + item.episodeLabel) : item.title,
            seriesTitle: item.seriesTitle || '',
            episodeLabel: item.episodeLabel || '',
            group: item.group || '',
            category: item.category || item.group || '',
            type: item.type || (item.isLive ? 'live' : 'movies'),
            isLive: !!item.isLive,
            isPlayable: true,
            countryCode: item.countryCode || '',
            countryName: item.countryName || '',
            poster: item.poster || item.logo || '',
            logo: item.logo || '',
            backdrop: item.backdrop || '',
            url: item.url || '',
            mirrors: item.mirrors ? item.mirrors.slice(0, 4) : (item.url ? [item.url] : []),
            archiveId: item.archiveId || '',
            isArchiveVod: !!item.isArchiveVod,
            format: item.format || (item.isLive ? 'HLS' : 'VOD'),
            watchedAt: new Date().getTime()
        });
        if (filtered.length > MAX_HISTORY_ITEMS) {
            filtered = filtered.slice(0, MAX_HISTORY_ITEMS);
        }
        writeJson(KEYS.HISTORY, filtered);
    }

    function clearHistory() {
        return writeJson(KEYS.HISTORY, []);
    }

    // --- Busquedas recientes (Buscador Inteligente) ---

    function getRecentSearches() {
        var arr = readJson(KEYS.RECENT_SEARCHES, []);
        return Object.prototype.toString.call(arr) === '[object Array]' ? arr : [];
    }

    function addRecentSearch(query) {
        var clean = String(query || '').replace(/^\s+|\s+$/g, '');
        if (!clean || clean.length < 2) { return; }
        var list = getRecentSearches();
        var out = [clean];
        var i;
        for (i = 0; i < list.length && out.length < 10; i++) {
            if (String(list[i]).toLowerCase() !== clean.toLowerCase()) {
                out.push(list[i]);
            }
        }
        writeJson(KEYS.RECENT_SEARCHES, out);
    }

    function clearRecentSearches() {
        return writeJson(KEYS.RECENT_SEARCHES, []);
    }

    // --- Cache TMDB ---

    function getTmdbCache() {
        var cache = readJson(KEYS.TMDB_CACHE, {});
        return (cache && typeof cache === 'object') ? cache : {};
    }

    function saveTmdbCache(cacheObj) {
        var keys = [];
        var k;
        for (k in cacheObj) {
            if (Object.prototype.hasOwnProperty.call(cacheObj, k)) { keys.push(k); }
        }
        if (keys.length > MAX_TMDB_CACHE) {
            var removeCount = keys.length - MAX_TMDB_CACHE;
            var i;
            for (i = 0; i < removeCount; i++) { delete cacheObj[keys[i]]; }
        }
        return writeJson(KEYS.TMDB_CACHE, cacheObj);
    }

    function clearTmdbCache() {
        try { window.localStorage.removeItem(KEYS.TMDB_CACHE); } catch (e) {}
    }

    // --- Cache local del ultimo catalogo valido (respaldo si el backend cae temporalmente) ---

    function saveCatalogCache(items) {
        if (!items || !items.length) { return false; }
        var slim = [];
        var i;
        for (i = 0; i < items.length && slim.length < 90; i++) {
            var it = items[i];
            if (!it || !it.url) { continue; }
            slim.push({
                id: it.id,
                title: it.title,
                url: it.url,
                mirrors: it.mirrors ? it.mirrors.slice(0, 3) : [it.url],
                type: it.type,
                group: it.group,
                country: it.countryCode || '',
                logo: it.logo || it.poster || '',
                year: it.year || '',
                license: it.license || ''
            });
        }
        return writeJson(KEYS.CATALOG_CACHE, { savedAt: new Date().getTime(), items: slim });
    }

    function getCatalogCache() {
        var obj = readJson(KEYS.CATALOG_CACHE, null);
        return (obj && obj.items && obj.items.length) ? obj : null;
    }

    /* ----------------------------------------------------------------------
       TV EN VIVO AVANZADA (v6.0): ULTIMO CANAL, RECIENTES, NUMERACION Y ERRORES
       ---------------------------------------------------------------------- */

    function saveLastChannel(ch) {
        if (!ch || !ch.id) { return; }
        writeJson(KEYS.LAST_CHANNEL, {
            id: ch.id,
            title: ch.title || 'Canal',
            url: ch.url || '',
            mirrors: ch.mirrors || [],
            logo: ch.logo || ch.poster || '',
            countryCode: ch.countryCode || '',
            countryName: ch.countryName || '',
            group: ch.group || 'TV en Vivo',
            isLive: true,
            savedAt: Date.now()
        });
    }

    function getLastChannel() {
        return readJson(KEYS.LAST_CHANNEL, null);
    }

    function getRecentChannels() {
        var list = readJson(KEYS.RECENT_CHANNELS, []);
        return Object.prototype.toString.call(list) === '[object Array]' ? list : [];
    }

    function addRecentChannel(ch) {
        if (!ch || !ch.id) { return; }
        var list = getRecentChannels();
        var filtered = [];
        var i;
        for (i = 0; i < list.length; i++) {
            if (list[i] && list[i].id !== ch.id) {
                filtered.push(list[i]);
            }
        }
        filtered.unshift({
            id: ch.id,
            title: ch.title || 'Canal',
            url: ch.url || '',
            mirrors: ch.mirrors || [],
            logo: ch.logo || ch.poster || '',
            countryCode: ch.countryCode || '',
            countryName: ch.countryName || '',
            group: ch.group || 'TV en Vivo',
            isLive: true,
            watchedAt: Date.now()
        });
        if (filtered.length > 15) {
            filtered = filtered.slice(0, 15);
        }
        writeJson(KEYS.RECENT_CHANNELS, filtered);
    }

    function getChannelNumbers() {
        var map = readJson(KEYS.CHANNEL_NUMBERS, {});
        return (map && typeof map === 'object') ? map : {};
    }

    function setChannelNumber(channelId, num) {
        if (!channelId) { return false; }
        var map = getChannelNumbers();
        var n = parseInt(num, 10);
        if (!n || n <= 0) {
            delete map[channelId];
        } else {
            map[channelId] = n;
        }
        return writeJson(KEYS.CHANNEL_NUMBERS, map);
    }

    function findChannelIdByNumber(num) {
        var target = parseInt(num, 10);
        if (!target || target <= 0) { return null; }
        var map = getChannelNumbers();
        var k;
        for (k in map) {
            if (Object.prototype.hasOwnProperty.call(map, k) && parseInt(map[k], 10) === target) {
                return k;
            }
        }
        return null;
    }

    function getPlaybackErrors() {
        var list = readJson(KEYS.PLAYBACK_ERRORS, []);
        return Object.prototype.toString.call(list) === '[object Array]' ? list : [];
    }

    function addPlaybackError(entry) {
        if (!entry) { return; }
        var list = getPlaybackErrors();
        list.unshift({
            time: Date.now(),
            title: String(entry.title || 'Desconocido'),
            engine: String(entry.engine || 'avplay'),
            code: String(entry.code || 'ERR'),
            message: String(entry.message || '').slice(0, 180),
            url: String(entry.url || '').slice(0, 220)
        });
        if (list.length > 30) {
            list = list.slice(0, 30);
        }
        writeJson(KEYS.PLAYBACK_ERRORS, list);
    }

    function clearPlaybackErrors() {
        writeJson(KEYS.PLAYBACK_ERRORS, []);
    }

    function saveTmdbHighlights(hl) {
        if (!hl || typeof hl !== 'object') { return false; }
        return writeJson(KEYS.TMDB_HIGHLIGHTS, hl);
    }

    function getTmdbHighlights() {
        return readJson(KEYS.TMDB_HIGHLIGHTS, null);
    }

    function saveRemoteSyncMeta(meta) {
        if (!meta || typeof meta !== 'object') { return false; }
        return writeJson(KEYS.REMOTE_SYNC_META, meta);
    }

    function getRemoteSyncMeta() {
        return readJson(KEYS.REMOTE_SYNC_META, null);
    }

    function removeProgress(itemId) {
        if (!itemId) { return; }
        var map = readJson(KEYS.PROGRESS, {});
        if (map && map[itemId]) {
            delete map[itemId];
            writeJson(KEYS.PROGRESS, map);
        }
    }

    function markAsWatched(item) {
        if (!item || !item.id) { return; }
        var map = readJson(KEYS.PROGRESS, {});
        map[item.id] = {
            id: item.id,
            title: item.title || '',
            type: item.type || 'movies',
            poster: item.poster || item.logo || '',
            currentMs: 1000,
            durationMs: 1000,
            percent: 100,
            watched: true,
            updatedAt: new Date().getTime()
        };
        writeJson(KEYS.PROGRESS, map);
    }

    function removeHistoryItem(itemId) {
        if (!itemId) { return; }
        var list = getHistoryList();
        var next = [];
        var i;
        for (i = 0; i < list.length; i++) {
            if (list[i] && list[i].id !== itemId) { next.push(list[i]); }
        }
        writeJson(KEYS.HISTORY, next);
    }

    function getStorageQuotaInfo() {
        var totalChars = 0;
        var keysCount = 0;
        try {
            var i;
            for (i = 0; i < window.localStorage.length; i++) {
                var k = window.localStorage.key(i);
                var v = window.localStorage.getItem(k) || '';
                totalChars += (k ? k.length : 0) + v.length;
                keysCount++;
            }
        } catch (e) {}
        var approxKb = Math.round((totalChars * 2) / 1024);
        var maxKb = 5120; // 5 MB estimado en Chromium 47 / Tizen 3.0
        return {
            keysCount: keysCount,
            usedKb: approxKb,
            maxKb: maxKb,
            percent: Math.min(100, Math.round((approxKb * 100) / maxKb))
        };
    }

    function exportUserBundle() {
        return JSON.stringify({
            version: CFG.APP_VERSION || '7.0.0',
            exportedAt: new Date().getTime(),
            favorites: getFavorites(),
            history: getHistoryList(),
            channelNumbers: getChannelNumbers(),
            recentChannels: getRecentChannels(),
            lastChannel: getLastChannel()
        });
    }

    function importUserBundle(rawJson) {
        try {
            var data = JSON.parse(rawJson);
            if (!data || typeof data !== 'object') { return false; }
            if (data.favorites && typeof data.favorites === 'object') { saveFavorites(data.favorites); }
            if (Object.prototype.toString.call(data.history) === '[object Array]') { writeJson(KEYS.HISTORY, data.history.slice(0, MAX_HISTORY_ITEMS)); }
            if (data.channelNumbers && typeof data.channelNumbers === 'object') { writeJson(KEYS.CHANNEL_NUMBERS, data.channelNumbers); }
            if (Object.prototype.toString.call(data.recentChannels) === '[object Array]') { writeJson(KEYS.RECENT_CHANNELS, data.recentChannels.slice(0, 15)); }
            if (data.lastChannel && data.lastChannel.id) { saveLastChannel(data.lastChannel); }
            return true;
        } catch (e) {
            return false;
        }
    }

    window.TizenStream.Storage = {
        getDefaultSettings: getDefaultSettings,
        getSettings: getSettings,
        saveSettings: saveSettings,
        markChannelOffline: markChannelOffline,
        isChannelOffline: isChannelOffline,
        getOfflineCount: getOfflineCount,
        clearOfflineChannels: clearOfflineChannels,
        getFavorites: getFavorites,
        saveFavorites: saveFavorites,
        clearFavorites: clearFavorites,
        saveProgress: saveProgress,
        getProgressFor: getProgressFor,
        getContinueWatchingList: getContinueWatchingList,
        removeProgress: removeProgress,
        markAsWatched: markAsWatched,
        clearProgress: clearProgress,
        getHistoryList: getHistoryList,
        addToHistory: addToHistory,
        removeHistoryItem: removeHistoryItem,
        clearHistory: clearHistory,
        getStorageQuotaInfo: getStorageQuotaInfo,
        getRecentSearches: getRecentSearches,
        addRecentSearch: addRecentSearch,
        clearRecentSearches: clearRecentSearches,
        getTmdbCache: getTmdbCache,
        saveTmdbCache: saveTmdbCache,
        clearTmdbCache: clearTmdbCache,
        saveCatalogCache: saveCatalogCache,
        getCatalogCache: getCatalogCache,
        saveLastChannel: saveLastChannel,
        getLastChannel: getLastChannel,
        getRecentChannels: getRecentChannels,
        addRecentChannel: addRecentChannel,
        getChannelNumbers: getChannelNumbers,
        setChannelNumber: setChannelNumber,
        findChannelIdByNumber: findChannelIdByNumber,
        getPlaybackErrors: getPlaybackErrors,
        addPlaybackError: addPlaybackError,
        clearPlaybackErrors: clearPlaybackErrors,
        exportUserBundle: exportUserBundle,
        importUserBundle: importUserBundle,
        saveTmdbHighlights: saveTmdbHighlights,
        getTmdbHighlights: getTmdbHighlights,
        saveRemoteSyncMeta: saveRemoteSyncMeta,
        getRemoteSyncMeta: getRemoteSyncMeta
    };
})(window);
