/* ==========================================================================
   app.js - Orquestador Principal de TizenStream TV v2.1 (window.TizenStream)
   Gestiona carga bajo demanda (lazy-fetch), paginacion de 40 tarjetas,
   idioma preferido (es-MX/es-ES), catalogo publico y fuentes locales.
   100% ES5 puro (Chrome 47 / Samsung UN50MU6103 Tizen 3.0)
   ========================================================================== */

(function (window) {
    'use strict';

    window.TizenStream = window.TizenStream || {};

    var CFG = window.TizenStream.Config;
    var Store = window.TizenStream.Storage;
    var Parser = window.TizenStream.Parser;
    var Meta = window.TizenStream.Metadata;
    var EPG = window.TizenStream.EPG;
    var Remote = window.TizenStream.Remote;
    var Player = window.TizenStream.Player;
    var UI = window.TizenStream.UI;
    var Updater = window.TizenStream.UpdateManager;

    var state = {
        catalog: null,
        itemsById: {},
        liveGroup: 'country',
        liveTabId: 'pe',
        liveCategory: 'Peru',
        liveLatamCountry: 'ALL',
        liveTabItems: [],
        liveLoading: false,
        liveLoadingLabel: '',
        dragonBallSeries: [],
        dragonBallMovies: [],
        sportsSubTab: 'football',
        sportsAllItems: [],
        sportsFilteredItems: [],
        sportsLoading: false,
        c247SubTab: 'all', // 'all' | 'anime' | 'comedy' | 'series_cine'
        c247AllItems: [],
        c247FilteredItems: [],
        c247Loading: false,
        vodTab: 'popular',
        vodPage: 1,
        vodTotalPages: 1,
        vodItems: [],
        vodLoading: false,
        onlyPlayableVod: true,
        activeVodYear: 'ALL',
        adminSources: [],
        autoRefreshTimer: null,
        checkedLiveTabs: {},
        searchScope: 'all',
        searchTmdbItems: [],
        searchDebounceTimer: null,
        lastFocusedItemId: '',
        kidsItems: [],
        kidsLoading: false,
        heroPool: [],
        heroIndex: 0,
        heroTimer: null,
        currentSection: 'home',
        previousSection: 'home',
        activeGroup: 'ALL',
        activeVodLang: 'Todos',
        movieSort: 'popularidad',
        novelaOrigin: 'Todas',
        adult18Items: [],
        adultPinUnlocked: false,
        visibleCount: CFG.PAGE_SIZE,
        activeSeason: 1,
        settingsTab: 'public',
        resolverStatus: { state: 'idle', text: 'Sin verificar' },
        diagInfo: {},
        currentDetailItem: null,
        searchQuery: '',
        searchResults: [],
        favorites: {},
        settings: null,
        exitPromptTime: 0
    };

    function trimStr(s) {
        return s ? String(s).replace(/^\s+|\s+$/g, '') : '';
    }

    function isBlockedByParental(item) {
        if (!state.settings || !state.settings.parentalEnabled || !item) { return false; }
        var txt = (String(item.title || '') + ' ' + String(item.group || '') + ' ' + String(item.category || '') + ' ' + String(item.liveCategory || '')).toLowerCase();
        return /(terror|horror|suspenso|thriller|adult|nsfw|\+18|xxx|crimen|noir)/.test(txt);
    }

    function applyParentalFilter(list) {
        if (!list || !state.settings || !state.settings.parentalEnabled) { return list || []; }
        var out = [];
        var i;
        for (i = 0; i < list.length; i++) {
            if (!isBlockedByParental(list[i])) { out.push(list[i]); }
        }
        return out;
    }

    function formatSyncTimestamp(ts) {
        if (!ts) { return 'Nunca'; }
        try {
            var d = new Date(ts);
            var pad = function (n) { return (n < 10 ? '0' : '') + n; };
            return pad(d.getDate()) + '/' + pad(d.getMonth() + 1) + '/' + d.getFullYear() + ' ' +
                   pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
        } catch (e) {
            return String(ts);
        }
    }

    function refreshActiveViewIfIdle() {
        if (Player.isActive() || state.currentSection === 'details') { return; }
        var cur = Remote.getCurrent();
        var inSidebar = cur && cur.getAttribute('data-zone') === 'sidebar';
        if (state.currentSection === 'settings') {
            UI.renderSettingsView(state.settings, getDeviceInfo(), state.catalog, state.settingsTab, state.resolverStatus, state.diagInfo);
            return;
        }
        if (state.currentSection === 'live') {
            loadLiveCategory(state.liveCategory || 'Peru', state.liveLatamCountry || 'ALL', false);
            return;
        }
        rerenderView(inSidebar);
    }

    function ingestCatalogDataObject(rawPayload, baseTarget, isRemoteHttp) {
        var data = (rawPayload && rawPayload.data && (rawPayload.data.channels || rawPayload.data.movies || rawPayload.data.series))
            ? rawPayload.data
            : rawPayload;
        if (!data || (!data.channels && !data.movies && !data.series && !data.anime)) {
            return { ok: false, count: 0, newAdded: 0, isNewer: false, error: 'Formato JSON de catalogo invalido' };
        }
        var prevMeta = (typeof Store.getRemoteSyncMeta === 'function') ? Store.getRemoteSyncMeta() : null;
        var incomingGen = Number(data.generated_at || (rawPayload && rawPayload.server_time) || 0);
        var isNewer = !prevMeta || !incomingGen || incomingGen > Number(prevMeta.generatedAt || 0);
        var rawItems = [];
        var i, j, k;
        var disabledMap = {};
        if (data.disabled_ids && data.disabled_ids.length) {
            for (i = 0; i < data.disabled_ids.length; i++) {
                if (data.disabled_ids[i]) { disabledMap[String(data.disabled_ids[i])] = true; }
            }
        }
        var chs = data.channels || [];
        for (i = 0; i < chs.length; i++) {
            var c = chs[i];
            if (c && c.url && c.enabled !== 0 && c.enabled !== false && !c.disabled && !c.isAdult && !disabledMap[String(c.id || '')]) {
                rawItems.push({
                    id: c.id,
                    title: c.title,
                    url: c.url,
                    mirrors: c.mirrors || [c.url],
                    logo: c.logo || '',
                    poster: c.logo || '',
                    countryCode: c.countryCode || 'INT',
                    countryName: c.countryName || 'Internacional',
                    liveCategory: c.liveCategory || 'General',
                    group: c.countryName || 'TV en Vivo',
                    type: 'live',
                    isLive: true,
                    validationState: c.validationState || 'spec_compatible',
                    stabilityScore: c.stabilityScore || 85
                });
            }
        }
        var mvs = data.movies || [];
        for (j = 0; j < mvs.length; j++) {
            var m = mvs[j];
            if (m && m.mirrors && m.mirrors.length && m.enabled !== 0 && m.enabled !== false && !m.disabled && !m.isAdult && !disabledMap[String(m.id || '')]) {
                rawItems.push({
                    id: m.id,
                    tmdbId: m.tmdb_id || null,
                    title: m.title,
                    year: m.year || '',
                    poster: m.poster || '',
                    backdrop: m.backdrop || m.poster || '',
                    description: m.description || '',
                    group: m.category || 'Cine',
                    language: m.language || 'Idioma Original',
                    url: m.mirrors[0].url,
                    mirrors: [m.mirrors[0].url],
                    mirrorObjects: m.mirrors,
                    type: 'movies',
                    isLive: false
                });
            }
        }
        var sersMain = data.series || [];
        var sersAnime = data.anime || [];
        var sTypeIdx, sList, sTargetType, sIdx, epIdx;
        for (sTypeIdx = 0; sTypeIdx < 2; sTypeIdx++) {
            sList = (sTypeIdx === 0) ? sersMain : sersAnime;
            sTargetType = (sTypeIdx === 0) ? 'series' : 'anime';
            for (k = 0; k < sList.length; k++) {
                var sr = sList[k];
                if (!sr || !sr.seasons || !sr.seasons.length || sr.enabled === 0 || sr.enabled === false || sr.disabled || sr.isAdult || disabledMap[String(sr.id || '')]) { continue; }
                for (sIdx = 0; sIdx < sr.seasons.length; sIdx++) {
                    var sea = sr.seasons[sIdx];
                    var sNum = parseInt(sea.season, 10) || (sIdx + 1);
                    var eps = sea.episodes || [];
                    for (epIdx = 0; epIdx < eps.length; epIdx++) {
                        var ep = eps[epIdx];
                        var epUrl = (ep && ep.mirrors && ep.mirrors[0]) ? ep.mirrors[0].url : '';
                        if (!epUrl) { continue; }
                        var epNum = parseInt(ep.episode, 10) || (epIdx + 1);
                        rawItems.push({
                            id: sr.id + '_s' + sNum + 'e' + epNum,
                            tmdbId: sr.tmdb_id || null,
                            title: sr.title,
                            seriesTitle: sr.title,
                            explicitSeason: sNum,
                            explicitEpisode: epNum,
                            episodeTitle: ep.title || ('Episodio ' + epNum),
                            year: sr.year || '',
                            poster: sr.poster || '',
                            backdrop: sr.backdrop || sr.poster || '',
                            description: sr.description || '',
                            group: sr.category || (sTargetType === 'anime' ? 'Anime' : 'Series'),
                            language: sr.language || 'Idioma Original',
                            url: epUrl,
                            mirrors: [epUrl],
                            mirrorObjects: ep.mirrors || [],
                            type: sTargetType,
                            isLive: false
                        });
                    }
                }
            }
        }
        if (data.channels247 && data.channels247.length) {
            state.autonomous247 = data.channels247;
        }
        if (data.peruvianSeries && data.peruvianSeries.length) {
            state.peruvianSeries = data.peruvianSeries;
        }
        if (data.prioritySeries && data.prioritySeries.length) {
            state.prioritySeries = data.prioritySeries;
        }
        if (data.dragonBallUniverse) {
            state.dragonBallSeries = data.dragonBallUniverse.series || [];
            state.dragonBallMovies = data.dragonBallUniverse.movies || [];
        }
        if (data.adult18 && data.adult18.length) {
            var aList = [];
            var aiIdx;
            for (aiIdx = 0; aiIdx < data.adult18.length; aiIdx++) {
                var aRaw = data.adult18[aiIdx];
                if (!aRaw) { continue; }
                var aUrl = aRaw.url || (aRaw.mirrors && aRaw.mirrors[0] && (aRaw.mirrors[0].url || aRaw.mirrors[0])) || '';
                if (!aUrl) { continue; }
                aList.push({
                    id: aRaw.id || ('adult_' + aiIdx),
                    title: aRaw.title || 'Contenido +18',
                    year: aRaw.year || '',
                    poster: aRaw.poster || aRaw.logo || '',
                    backdrop: aRaw.backdrop || aRaw.poster || '',
                    description: aRaw.description || 'Contenido exclusivamente para adultos (+18).',
                    group: '+18',
                    language: aRaw.language || 'Espanol',
                    url: aUrl,
                    mirrors: [aUrl],
                    mirrorObjects: aRaw.mirrors || [],
                    type: aRaw.isLive ? 'live' : 'movies',
                    isLive: !!aRaw.isLive,
                    isAdult: true,
                    isPlayable: true
                });
            }
            state.adult18Items = aList;
        }
        if (data.tmdbHighlights && data.tmdbHighlights.ok) {
            state.tmdbHighlights = data.tmdbHighlights;
            if (typeof Store.saveTmdbHighlights === 'function') {
                Store.saveTmdbHighlights(data.tmdbHighlights);
            }
        }
        if (rawItems.length === 0) {
            return { ok: false, count: 0, newAdded: 0, isNewer: false, error: 'Catalogo recibido sin registros reproducibles' };
        }

        // Contar titulos unicos (canales + peliculas + series/anime agrupadas) para diagnostico real
        var incomingUnique = chs.length + mvs.length + sersMain.length + sersAnime.length;
        var localBase = (state.autonomousItems && state.autonomousItems.length > 0) ? state.autonomousItems : [];
        var finalItems = rawItems;
        var newAdded = 0;

        if (!isRemoteHttp) {
            state.diagInfo.localTitlesCount = incomingUnique;
            state.autonomousItems = rawItems.slice(0);
        } else {
            state.diagInfo.remoteTitlesCount = incomingUnique;
            // Fusion real por union: incorpora TODOS los registros remotos nuevos sin perder los locales
            var localIdMap = {};
            var rIdx;
            for (rIdx = 0; rIdx < localBase.length; rIdx++) {
                if (localBase[rIdx] && localBase[rIdx].id) {
                    localIdMap[localBase[rIdx].id] = true;
                }
            }
            var seenM = {};
            var mergedR = [];
            for (rIdx = 0; rIdx < rawItems.length; rIdx++) {
                var rIt = rawItems[rIdx];
                if (rIt && rIt.id && !seenM[rIt.id]) {
                    seenM[rIt.id] = true;
                    mergedR.push(rIt);
                    if (!localIdMap[rIt.id]) { newAdded++; }
                }
            }
            for (rIdx = 0; rIdx < localBase.length; rIdx++) {
                var lIt = localBase[rIdx];
                if (lIt && lIt.id && !seenM[lIt.id] && !disabledMap[String(lIt.id)] && lIt.enabled !== 0 && lIt.enabled !== false) {
                    seenM[lIt.id] = true;
                    mergedR.push(lIt);
                }
            }
            finalItems = mergedR;
            state.autonomousItems = finalItems.slice(0);
            state.diagInfo.newTitlesAdded = newAdded;
            state.diagInfo.lastSyncAt = new Date().getTime();
            state.diagInfo.lastSyncError = '';
        }

        indexCatalog(Parser.buildCatalog(applyParentalFilter(finalItems), isRemoteHttp ? 'Catalogo Remoto Render + Autonomo' : 'Catalogo Autonomo Verificado'));
        if (typeof Store.saveCatalogCache === 'function') { Store.saveCatalogCache(finalItems); }
        if (typeof Store.saveRemoteSyncMeta === 'function') {
            Store.saveRemoteSyncMeta({
                syncedAt: new Date().getTime(),
                generatedAt: incomingGen || new Date().getTime(),
                source: isRemoteHttp ? baseTarget : 'autonomous_bundle',
                itemsCount: incomingUnique,
                localTitlesCount: state.diagInfo.localTitlesCount || incomingUnique,
                remoteTitlesCount: state.diagInfo.remoteTitlesCount || 0,
                newTitlesAdded: state.diagInfo.newTitlesAdded || 0,
                version: data.version || CFG.APP_VERSION || '10.3.5'
            });
        }
        refreshBadges();
        return { ok: true, count: incomingUnique, newAdded: newAdded, isNewer: isNewer, error: '' };
    }

    function loadAutonomousCatalogJson(jsonUrl, onDone, bustCache) {
        var baseTarget = trimStr(jsonUrl) || CFG.AUTONOMOUS_CATALOG_URL || 'data/autonomous_catalog.json';
        var isRemoteHttp = /^https?:\/\//i.test(baseTarget);
        var target = baseTarget;
        if (isRemoteHttp && bustCache) {
            var sep = baseTarget.indexOf('?') === -1 ? '?' : '&';
            target = baseTarget + sep + '_ts=' + new Date().getTime();
        }
        var coldStartTimer = null;
        var t0 = new Date().getTime();
        if (isRemoteHttp) {
            state.diagInfo.remoteStatus = 'Conectando...';
            state.diagInfo.lastSyncError = '';
        }
        try {
            var xhr = new XMLHttpRequest();
            xhr.open('GET', target, true);
            xhr.timeout = isRemoteHttp ? (CFG.REMOTE_COLD_START_TIMEOUT_MS || 120000) : 12000;
            if (isRemoteHttp && typeof UI !== 'undefined' && UI && typeof UI.showToast === 'function') {
                coldStartTimer = setTimeout(function () {
                    if (xhr && xhr.readyState !== 4 && !Player.isActive()) {
                        state.diagInfo.remoteStatus = 'Iniciando servidor remoto...';
                        UI.showToast('Iniciando servidor remoto...');
                        if (state.currentSection === 'settings' && state.settingsTab === 'diagnostics') {
                            UI.renderSettingsView(state.settings, getDeviceInfo(), state.catalog, 'diagnostics', state.resolverStatus, state.diagInfo);
                        }
                    }
                }, 2500);
            }
            xhr.onreadystatechange = function () {
                if (xhr.readyState !== 4) { return; }
                if (coldStartTimer) { clearTimeout(coldStartTimer); coldStartTimer = null; }
                var dt = new Date().getTime() - t0;
                if (xhr.status >= 200 && xhr.status < 300 || (xhr.status === 0 && xhr.responseText)) {
                    try {
                        var parsed = JSON.parse(xhr.responseText);
                        var res = ingestCatalogDataObject(parsed, baseTarget, isRemoteHttp);
                        if (res.ok) {
                            if (isRemoteHttp) {
                                state.diagInfo.remoteStatus = 'En linea (HTTP ' + (xhr.status || 200) + ')';
                                state.diagInfo.remoteLatencyMs = dt;
                                state.diagInfo.lastSyncError = '';
                            }
                            if (onDone) { onDone(true, res.count, res.isNewer, res.newAdded); }
                            return;
                        }
                        if (isRemoteHttp) {
                            state.diagInfo.remoteStatus = 'Error de procesamiento';
                            state.diagInfo.lastSyncError = res.error || 'Respuesta sin datos';
                        }
                    } catch (e) {
                        if (isRemoteHttp) {
                            state.diagInfo.remoteStatus = 'Error JSON';
                            state.diagInfo.lastSyncError = 'JSON invalido: ' + (e && e.message ? e.message : String(e));
                        }
                    }
                } else if (isRemoteHttp) {
                    state.diagInfo.remoteStatus = 'Desconectado (HTTP ' + (xhr.status || 0) + ')';
                    state.diagInfo.remoteLatencyMs = dt;
                    state.diagInfo.lastSyncError = 'HTTP ' + (xhr.status || 0) + ' al consultar ' + baseTarget;
                }
                if (onDone) { onDone(false, 0, false, 0); }
            };
            xhr.ontimeout = function () {
                if (coldStartTimer) { clearTimeout(coldStartTimer); coldStartTimer = null; }
                if (isRemoteHttp) {
                    state.diagInfo.remoteStatus = 'Timeout (>120s)';
                    state.diagInfo.lastSyncError = 'Timeout de conexion con servidor remoto (' + baseTarget + ')';
                }
                if (onDone) { onDone(false, 0, false, 0); }
            };
            xhr.onerror = function () {
                if (coldStartTimer) { clearTimeout(coldStartTimer); coldStartTimer = null; }
                if (isRemoteHttp) {
                    state.diagInfo.remoteStatus = 'Sin conexion';
                    state.diagInfo.lastSyncError = 'Error de red/TLS/CORS con ' + baseTarget;
                }
                if (onDone) { onDone(false, 0, false, 0); }
            };
            xhr.send(null);
        } catch (ex) {
            if (coldStartTimer) { clearTimeout(coldStartTimer); coldStartTimer = null; }
            if (isRemoteHttp) {
                state.diagInfo.remoteStatus = 'Error XHR';
                state.diagInfo.lastSyncError = 'Excepcion XHR: ' + (ex && ex.message ? ex.message : String(ex));
            }
            if (onDone) { onDone(false, 0, false, 0); }
        }
    }

    function resolveActiveBackendUrl() {
        var mode = (state.settings && state.settings.operationMode) || 'auto';
        if (mode === 'autonomous') { return ''; }
        if (mode === 'remote') { return trimStr(state.settings.remoteBackendUrl); }
        if (mode === 'local') { return trimStr(state.settings.resolverUrl); }
        if (Remote.isTizenDevice()) {
            return trimStr(state.settings.remoteBackendUrl) || trimStr(state.settings.resolverUrl);
        }
        return trimStr(state.settings.resolverUrl) || trimStr(state.settings.remoteBackendUrl);
    }

    function registerItems(list) {
        if (!list) { return; }
        var i;
        for (i = 0; i < list.length; i++) {
            if (list[i] && list[i].id) {
                state.itemsById[list[i].id] = list[i];
            }
        }
    }

    function indexCatalog(catalog) {
        state.catalog = catalog;
        state.itemsById = {};
        registerItems(catalog.all);
        if (catalog.playableById) {
            var k;
            for (k in catalog.playableById) {
                if (Object.prototype.hasOwnProperty.call(catalog.playableById, k)) {
                    state.itemsById[k] = catalog.playableById[k];
                }
            }
        }
        // Registrar tambien cualquier pestana publica ya en cache RAM
        var i;
        for (i = 0; i < CFG.PUBLIC_LIST_CATALOG.length; i++) {
            var cached = Parser.getCachedPublicTab(CFG.PUBLIC_LIST_CATALOG[i].id);
            if (cached) { registerItems(cached); }
        }

        var heroCandidates = (catalog.movies || []).concat(catalog.series || [], catalog.anime || []);
        var goodHero = [];
        var fallbackHero = [];
        for (i = 0; i < heroCandidates.length; i++) {
            var hc = heroCandidates[i];
            if (!hc || (!hc.url && !(hc.mirrors && hc.mirrors.length))) { continue; }
            var img = hc.backdrop || hc.poster || '';
            var isNiceImg = img && img.indexOf('wikimedia.org') === -1 && img.indexOf('data:image') !== 0;
            if (isNiceImg) {
                goodHero.push(hc);
            } else {
                fallbackHero.push(hc);
            }
        }
        goodHero.sort(function (a, b) {
            var la = (a.vodLanguages && a.vodLanguages[0] === 'Latino') ? 0 : 1;
            var lb = (b.vodLanguages && b.vodLanguages[0] === 'Latino') ? 0 : 1;
            if (la !== lb) { return la - lb; }
            var ta = (a.backdrop && a.backdrop.indexOf('tmdb.org') !== -1) ? 0 : 1;
            var tb = (b.backdrop && b.backdrop.indexOf('tmdb.org') !== -1) ? 0 : 1;
            if (ta !== tb) { return ta - tb; }
            return (parseFloat(b.rating) || 0) - (parseFloat(a.rating) || 0);
        });
        state.heroPool = goodHero.slice(0, 8).concat(fallbackHero.slice(0, 4)).slice(0, 8);
        if (state.heroPool.length === 0 && catalog.live.length > 0) {
            state.heroPool = catalog.live.slice(0, 4);
        }
        state.heroIndex = 0;
    }

    function resetEnrichmentFlags() {
        var k;
        for (k in state.itemsById) {
            if (Object.prototype.hasOwnProperty.call(state.itemsById, k)) {
                state.itemsById[k].tmdbEnriched = false;
            }
        }
    }

    function startHeroRotation() {
        stopHeroRotation();
        if (state.heroPool.length <= 1) { return; }
        state.heroTimer = setInterval(function () {
            if (state.currentSection !== 'home' || Player.isActive()) { return; }
            state.heroIndex = (state.heroIndex + 1) % state.heroPool.length;
            var nextHero = state.heroPool[state.heroIndex];
            if (nextHero) {
                UI.updateHeroBanner(nextHero, !!state.favorites[nextHero.id], state.heroIndex, state.heroPool.length);
            }
        }, CFG.HERO_ROTATE_MS || 9000);
    }

    function stopHeroRotation() {
        if (state.heroTimer) {
            clearInterval(state.heroTimer);
            state.heroTimer = null;
        }
    }

    function isAdultHiddenItem(item) {
        if (state.adultPinUnlocked || !item) { return false; }
        return !!(item.isAdult || String(item.group || '') === '+18' || String(item.category || '') === '+18');
    }

    function filterAdultSafeList(list) {
        if (!list || !list.length) { return []; }
        if (state.adultPinUnlocked) { return list; }
        var out = [];
        var i;
        for (i = 0; i < list.length; i++) {
            if (list[i] && !isAdultHiddenItem(list[i])) { out.push(list[i]); }
        }
        return out;
    }

    function getFavoriteItems() {
        var out = [];
        var seen = {};
        var k;
        for (k in state.favorites) {
            if (Object.prototype.hasOwnProperty.call(state.favorites, k) && state.favorites[k]) {
                var it = state.itemsById[k];
                if (it && !seen[it.id] && !isAdultHiddenItem(it)) {
                    seen[it.id] = true;
                    out.push(it);
                }
            }
        }
        return out;
    }

    function toggleFavorite(item) {
        if (!item || !item.id) { return false; }
        if (state.favorites[item.id]) {
            delete state.favorites[item.id];
            Store.saveFavorites(state.favorites);
            UI.showToast('Eliminado de Favoritos: ' + item.title);
            return false;
        }
        state.favorites[item.id] = true;
        Store.saveFavorites(state.favorites);
        UI.showToast('Guardado en Favoritos: ' + item.title);
        return true;
    }

    function isFavorite(itemId) {
        return !!state.favorites[itemId];
    }

    function getDeviceInfo() {
        return {
            platform: Remote.isTizenDevice() ? 'Samsung Smart TV (Tizen 3.0)' : 'Navegador Escritorio (PC)',
            engine: Player.hasAVPlay() ? 'Samsung AVPlay Nativo' : 'HTML5 Video + HLS.js'
        };
    }

    function refreshBadges() {
        UI.updateStatusBadges(Meta.isConfigured(), EPG.isLoaded());
    }

    function enrichFeaturedBatch() {
        if (!Meta.isConfigured() || !state.catalog) { return; }
        var pool = state.heroPool.concat(state.catalog.movies, state.catalog.anime, state.catalog.series);
        Meta.enrichBatch(pool, 14, function (updated) {
            if (updated > 0 && (state.currentSection === 'home' || state.currentSection === 'movies' ||
                                state.currentSection === 'series' || state.currentSection === 'anime')) {
                var cur = Remote.getCurrent();
                var inSidebar = cur && cur.getAttribute('data-zone') === 'sidebar';
                rerenderView(inSidebar);
            }
        });
    }

    function loadConfiguredEPG(silent) {
        var url = trimStr(state.settings.epgUrl);
        EPG.loadFromUrl(url, function (res) {
            refreshBadges();
            if (!silent && url) {
                UI.showToast('EPG cargada: ' + res.programmes + ' programas');
            }
        }, function (err) {
            refreshBadges();
            if (!silent) { UI.showToast(err); }
        }, state.settings.resolverUrl);
    }

    function normalizeMatchTitle(str) {
        return String(str || '')
            .toLowerCase()
            .replace(/[áàäâ]/g, 'a').replace(/[éèëê]/g, 'e').replace(/[íìïî]/g, 'i')
            .replace(/[óòöô]/g, 'o').replace(/[úùüû]/g, 'u').replace(/ñ/g, 'n')
            .replace(/\(\d{4}\)/g, '')
            .replace(/\[[^\]]*\]/g, '')
            .replace(/[^a-z0-9]+/g, '');
    }

    // Cruza resultados de TMDB contra fuentes autorizadas/locales/dominio publico para diferenciar
    // con precision que titulos tienen reproduccion disponible vs solo informacion de catalogo.
    function reconcileTmdbWithPlayable(tmdbItems) {
        if (!tmdbItems || !tmdbItems.length || !state.catalog) { return tmdbItems || []; }
        var pool = (state.catalog.movies || []).concat(state.catalog.series || [], state.catalog.anime || []);
        var byTmdbId = {};
        var byTitle = {};
        var i;
        for (i = 0; i < pool.length; i++) {
            var p = pool[i];
            if (!p || (!p.url && !p.isArchiveVod && !(p.mirrors && p.mirrors.length))) { continue; }
            if (p.tmdbId) { byTmdbId[String(p.tmdbId)] = p; }
            var nk = normalizeMatchTitle(p.seriesTitle || p.title);
            if (nk && !byTitle[nk]) { byTitle[nk] = p; }
        }

        for (i = 0; i < tmdbItems.length; i++) {
            var it = tmdbItems[i];
            if (!it || !it.isTmdbItem) { continue; }
            var match = (it.tmdbId && byTmdbId[String(it.tmdbId)]) || byTitle[normalizeMatchTitle(it.seriesTitle || it.title)];
            if (match) {
                it.isPlayable = true;
                it.catalogOnly = false;
                it.url = match.url || '';
                it.mirrors = match.mirrors ? match.mirrors.slice(0) : (match.url ? [match.url] : []);
                it.mirrorObjects = match.mirrorObjects ? match.mirrorObjects.slice(0) : [];
                it.format = match.format || 'VOD';
                it.playableSourceLabel = match.playableSourceLabel || match.sourceListName || 'Autorizado';
                it.license = match.license || '';
                if (match.isShowGroup && match.seasons) {
                    it.seasons = match.seasons;
                    it.seasonNumbers = match.seasonNumbers ? match.seasonNumbers.slice(0) : [1];
                    it.episodesCount = match.episodesCount || 0;
                    it.tmdbSeasonsLoaded = true;
                }
            } else {
                it.isPlayable = false;
                it.catalogOnly = true;
                it.availabilityState = 'metadata_only';
                it.playableSourceLabel = 'Proximamente';
            }
        }
        return tmdbItems;
    }

    // Sincronizacion remota OTA automatica (al abrir la app y periodicamente sin depender de la PC)
    function runOtaRemoteSync(showToastNotice, onFinished) {
        if (Player.isActive()) {
            if (onFinished) { onFinished(false); }
            return;
        }
        var remBackend = trimStr(state.settings && state.settings.remoteBackendUrl).replace(/\/+$/, '');
        var remJson = trimStr(state.settings && state.settings.remoteCatalogJsonUrl);
        var mode = (state.settings && state.settings.operationMode) || 'auto';

        // 1. Si hay backend remoto en nube configurado, sincronizar catalogo completo (/api/v1/sync/incremental?since=0)
        if (remBackend && mode !== 'local') {
            var syncEndpoint = remBackend + '/api/v1/sync/incremental?since=0&max_channels=2500&max_movies=500&max_series=300';
            loadAutonomousCatalogJson(syncEndpoint, function (okRem, cntRem, isNewer, newAdded) {
                if (okRem) {
                    state.resolverStatus = { state: 'online', text: 'Nube Remota Activa (' + cntRem + ')' };
                    Player.setResolverUrl(remBackend);
                    Meta.configureBackend(remBackend, true);
                    refreshBadges();
                    if (showToastNotice || isNewer || newAdded > 0) {
                        UI.showToast('Catalogo sincronizado: ' + cntRem + ' remotos (+' + (newAdded || 0) + ' nuevos)');
                    }
                    refreshActiveViewIfIdle();
                    if (onFinished) { onFinished(true); }
                    return;
                }
                // Si fallo nube remota, intentar JSON remoto o fuentes directas
                if (remJson) {
                    loadAutonomousCatalogJson(remJson, function (okJ, cntJ, newerJ, newJ) {
                        if (okJ && (showToastNotice || newerJ)) {
                            UI.showToast('Catalogo JSON remoto actualizado (' + cntJ + ', +' + (newJ || 0) + ' nuevos)');
                        }
                        if (okJ) { refreshActiveViewIfIdle(); }
                        if (onFinished) { onFinished(!!okJ); }
                    }, true);
                    return;
                }
                if (showToastNotice) {
                    UI.showToast('Error al sincronizar: ' + (state.diagInfo.lastSyncError || state.diagInfo.remoteStatus || 'Sin conexion'));
                }
                refreshActiveViewIfIdle();
                if (onFinished) { onFinished(false); }
            }, true);
            return;
        }

        // 2. Si hay URL de catalogo JSON remoto (ej. GitHub Pages 24/7 sin PC), actualizar OTA
        if (remJson) {
            loadAutonomousCatalogJson(remJson, function (okJson, cntJson, isNewer, newJ) {
                if (okJson) {
                    state.resolverStatus = { state: 'online', text: 'OTA JSON Remoto (' + cntJson + ')' };
                    if (showToastNotice || isNewer) {
                        UI.showToast('Catalogo remoto OTA actualizado (' + cntJson + ' titulos)');
                    }
                    refreshActiveViewIfIdle();
                }
                if (onFinished) { onFinished(!!okJson); }
            }, true);
        }

        // 3. Sincronizar tambien fuentes publicas HTTPS directas (iptv-org Peru / Archive) y backend local si esta encendido
        if (mode !== 'autonomous') {
            reloadAllSources(false);
            if (onFinished && !remJson) { onFinished(true); }
        } else if (showToastNotice && !remJson) {
            // En modo autonomo sin JSON remoto, refrescar listas abiertas directas y catalogo local
            loadAutonomousCatalogJson(CFG.AUTONOMOUS_CATALOG_URL, function (okA, cntA) {
                if (okA) {
                    UI.showToast('Catalogo autonomo verificado (' + cntA + ' titulos)');
                    refreshActiveViewIfIdle();
                }
                if (onFinished) { onFinished(!!okA); }
            }, false);
        } else if (onFinished && !remJson) {
            onFinished(false);
        }
    }

    function startAutoRefreshTimer() {
        if (state.autoRefreshTimer) {
            clearInterval(state.autoRefreshTimer);
            state.autoRefreshTimer = null;
        }
        var mins = state.settings && typeof state.settings.autoRefreshMinutes === 'number' ? state.settings.autoRefreshMinutes : 60;
        if (!mins || mins <= 0) { return; }
        state.autoRefreshTimer = setInterval(function () {
            if (Player.isActive()) { return; }
            runOtaRemoteSync(false);
        }, mins * 60 * 1000);
    }

    function autoVerifyLiveBatch(tabId, items) {
        if (!tabId || state.checkedLiveTabs[tabId]) { return; }
        if (!state.settings || state.settings.hideOfflineChannels === false) { return; }
        if (!trimStr(state.settings.resolverUrl) || state.resolverStatus.state !== 'online') { return; }
        if (!items || items.length === 0) { return; }

        state.checkedLiveTabs[tabId] = true;
        var batch = [];
        var i;
        for (i = 0; i < items.length && batch.length < 25; i++) {
            var ch = items[i];
            if (ch && ch.isLive && ch.url && !Store.isChannelOffline(ch.mirrorKey || ch.id)) {
                batch.push({ key: ch.mirrorKey || ch.id, url: ch.url });
            }
        }
        if (batch.length === 0) { return; }

        Player.checkChannelsWithBackend(batch, function (res) {
            var dead = (res && res.dead) ? res.dead : [];
            if (dead.length === 0) { return; }
            var d;
            for (d = 0; d < dead.length; d++) {
                Store.markChannelOffline(dead[d]);
            }
            if (!Player.isActive() && state.currentSection === 'live' && state.liveTabId === tabId) {
                renderLiveSection(false);
            }
        }, function () {});
    }

    // Carga bajo demanda (lazy-fetch) de la pestana seleccionada en TV en Vivo
    function loadLiveTab(tabId, focusTabChip) {
        state.liveTabId = tabId;
        state.visibleCount = CFG.PAGE_SIZE;

        if (state.liveGroup === 'custom' || tabId === 'custom_all') {
            state.liveLoading = false;
            state.liveTabItems = (state.catalog && state.catalog.customLive && state.catalog.customLive.length > 0)
                ? state.catalog.customLive
                : (state.catalog ? state.catalog.live : []);
            renderLiveSection(focusTabChip);
            return;
        }

        var cached = Parser.getCachedPublicTab(tabId);
        if (cached) {
            registerItems(cached);
            state.liveLoading = false;
            state.liveTabItems = cached;
            renderLiveSection(focusTabChip);
            return;
        }

        var def = CFG.findPublicListById(tabId);
        state.liveLoading = true;
        state.liveLoadingLabel = 'Descargando canales de ' + (def ? def.label : tabId) + '...';
        state.liveTabItems = [];
        renderLiveSection(focusTabChip);

        Parser.loadPublicTab(tabId, function (items) {
            registerItems(items);
            if (state.currentSection === 'live' && state.liveTabId === tabId) {
                state.liveLoading = false;
                state.liveTabItems = items;
                renderLiveSection(focusTabChip);
                autoVerifyLiveBatch(tabId, items);
            }
        }, function (errMsg) {
            if (state.currentSection === 'live' && state.liveTabId === tabId) {
                state.liveLoading = false;
                state.liveTabItems = [];
                renderLiveSection(focusTabChip);
                UI.showToast(errMsg || 'Error al descargar esta lista publica.');
            }
        });
    }

    function filterHealthyChannels(items) {
        if (!items || items.length === 0) { return []; }
        if (!state.settings || state.settings.hideOfflineChannels === false) {
            return items;
        }
        var out = [];
        var i;
        for (i = 0; i < items.length; i++) {
            var it = items[i];
            if (!it) { continue; }
            if (it.isLive && Store.isChannelOffline(it.mirrorKey || it.id)) {
                continue;
            }
            out.push(it);
        }
        return out;
    }

    var LATAM_COUNTRY_CODES = {
        PE: true, MX: true, AR: true, CO: true, CL: true, EC: true, BO: true,
        VE: true, UY: true, PY: true, CR: true, PA: true, DO: true, GT: true,
        HN: true, SV: true, NI: true, CU: true, PR: true, LATAM: true
    };

    function isLatinoLiveChannel(ch) {
        if (!ch) { return false; }
        var cc = String(ch.countryCode || '').toUpperCase();
        if (LATAM_COUNTRY_CODES[cc] || cc === 'ES') { return true; }
        var lang = String(ch.language || '').toLowerCase();
        if (lang === 'spa' || lang === 'es' || lang === 'es-419' || lang === 'es-es' || lang.indexOf('latino') !== -1 || lang.indexOf('espanol') !== -1) {
            return true;
        }
        return false;
    }

    function normalizeLiveCat(str) {
        return String(str || '').toLowerCase()
            .replace(/[áàäâ]/g, 'a').replace(/[éèëê]/g, 'e').replace(/[íìïî]/g, 'i')
            .replace(/[óòöô]/g, 'o').replace(/[úùüû]/g, 'u').replace(/ñ/g, 'n');
    }

    function filterLiveByCategory(allLive, catName, latamCountry) {
        var healthy = filterHealthyChannels(allLive || []);
        var out = [];
        var seen = {};
        var i;
        var normCat = normalizeLiveCat(catName);

        for (i = 0; i < healthy.length; i++) {
            var ch = healthy[i];
            if (!ch || !ch.id || seen[ch.id]) { continue; }
            if (catName !== 'Mis Listas' && !isLatinoLiveChannel(ch)) { continue; }

            var cc = String(ch.countryCode || '').toUpperCase();
            var lc = normalizeLiveCat((ch.liveCategory || '') + ' ' + (ch.group || '') + ' ' + (ch.title || ''));
            var ok = false;

            if (catName === 'Mis Listas') {
                ok = true;
            } else if (normCat === 'peru') {
                ok = (cc === 'PE');
            } else if (normCat === 'latinoamerica') {
                ok = (latamCountry === 'ALL' || !latamCountry) ? !!LATAM_COUNTRY_CODES[cc] : (cc === String(latamCountry).toUpperCase());
            } else if (normCat === 'espana') {
                ok = (cc === 'ES');
            } else if (normCat === 'deportes') {
                ok = (lc.indexOf('deport') !== -1 || lc.indexOf('sport') !== -1 || lc.indexOf('futbol') !== -1 || lc.indexOf('gol') !== -1 || lc.indexOf('espn') !== -1);
            } else if (normCat === 'noticias') {
                ok = (lc.indexOf('notic') !== -1 || lc.indexOf('news') !== -1 || lc.indexOf('canal n') !== -1 || lc.indexOf('rpp') !== -1 || lc.indexOf('exitosa') !== -1 || lc.indexOf('24 horas') !== -1);
            } else if (normCat === 'peliculas') {
                ok = (lc.indexOf('cine') !== -1 || lc.indexOf('pelic') !== -1 || lc.indexOf('movie') !== -1 || lc.indexOf('film') !== -1);
            } else if (normCat === 'series') {
                ok = (lc.indexOf('serie') !== -1 || lc.indexOf('novela') !== -1 || lc.indexOf('drama') !== -1);
            } else if (normCat === 'entretenimiento') {
                ok = (lc.indexOf('entreten') !== -1 || lc.indexOf('entertain') !== -1 || lc.indexOf('varied') !== -1 || lc.indexOf('general') !== -1 || lc.indexOf('tv abierta') !== -1 || lc.indexOf('nacional') !== -1);
            } else if (normCat === 'infantil') {
                ok = (lc.indexOf('infant') !== -1 || lc.indexOf('kids') !== -1 || lc.indexOf('nino') !== -1 || lc.indexOf('animac') !== -1 || lc.indexOf('cartoon') !== -1);
            } else if (normCat === 'anime') {
                ok = (lc.indexOf('anime') !== -1 || lc.indexOf('dragon ball') !== -1 || lc.indexOf('naruto') !== -1 || lc.indexOf('one piece') !== -1 || lc.indexOf('caballeros') !== -1 || lc.indexOf('pokemon') !== -1 || lc.indexOf('animac') !== -1);
            } else if (normCat === 'documentales') {
                ok = (lc.indexOf('document') !== -1 || lc.indexOf('histori') !== -1 || lc.indexOf('ciencia') !== -1 || lc.indexOf('cultur') !== -1 || lc.indexOf('educa') !== -1);
            } else if (normCat === 'musica') {
                ok = (lc.indexOf('music') !== -1 || lc.indexOf('radio') !== -1 || lc.indexOf('hits') !== -1 || lc.indexOf('rock') !== -1 || lc.indexOf('cumbia') !== -1 || lc.indexOf('salsa') !== -1);
            } else if (normCat === '24/7') {
                ok = (lc.indexOf('24/7') !== -1 || lc.indexOf('24h') !== -1 || lc.indexOf('pluto') !== -1 || lc.indexOf('maraton') !== -1);
            } else {
                ok = true;
            }

            if (ok) {
                seen[ch.id] = true;
                out.push(ch);
            }
        }

        // Priorizar siempre: 1) Peru, 2) Latinoamerica, 3) Espana
        out.sort(function (a, b) {
            var pa = (a.countryCode === 'PE') ? 0 : (a.countryCode === 'ES' ? 2 : 1);
            var pb = (b.countryCode === 'PE') ? 0 : (b.countryCode === 'ES' ? 2 : 1);
            if (pa !== pb) { return pa - pb; }
            return (b.stabilityScore || 0) - (a.stabilityScore || 0);
        });
        return out;
    }

    function loadLiveCategory(catName, latamCountry, focusTabChip) {
        state.liveCategory = catName || 'Peru';
        state.liveLatamCountry = latamCountry || 'ALL';
        state.visibleCount = CFG.PAGE_SIZE;

        if (state.liveCategory === '24/7') {
            var b247 = compute247Buckets();
            state.liveLoading = false;
            state.liveTabItems = b247.all || [];
            renderLiveSection(focusTabChip);
            return;
        }

        var baseLive = (state.catalog && state.catalog.live) ? state.catalog.live : [];
        if (state.liveCategory === 'Mis Listas') {
            state.liveLoading = false;
            state.liveTabItems = (state.catalog && state.catalog.customLive && state.catalog.customLive.length > 0)
                ? state.catalog.customLive
                : baseLive;
            renderLiveSection(focusTabChip);
            return;
        }

        var filtered = filterLiveByCategory(baseLive, state.liveCategory, state.liveLatamCountry);
        if (filtered.length > 0 || state.liveCategory === 'Peru') {
            state.liveLoading = false;
            state.liveTabItems = filtered;
            renderLiveSection(focusTabChip);
            return;
        }

        // Lazy-fetch solo si la categoria/pais latino no tiene suficientes canales en memoria
        var lazyId = null;
        if (state.liveCategory === 'Latinoamerica' && state.liveLatamCountry && state.liveLatamCountry !== 'ALL') {
            lazyId = String(state.liveLatamCountry).toLowerCase();
        } else if (state.liveCategory === 'Deportes') { lazyId = 'cat_sports'; }
        else if (state.liveCategory === 'Noticias') { lazyId = 'cat_news'; }
        else if (state.liveCategory === 'Peliculas') { lazyId = 'cat_movies'; }
        else if (state.liveCategory === 'Series') { lazyId = 'cat_series'; }
        else if (state.liveCategory === 'Infantil') { lazyId = 'cat_kids'; }
        else if (state.liveCategory === 'Documentales') { lazyId = 'cat_documentary'; }
        else if (state.liveCategory === 'Musica') { lazyId = 'cat_music'; }

        if (!lazyId || !CFG.findPublicListById(lazyId)) {
            state.liveLoading = false;
            state.liveTabItems = filtered;
            renderLiveSection(focusTabChip);
            return;
        }

        var cached = Parser.getCachedPublicTab(lazyId);
        if (cached) {
            registerItems(cached);
            state.liveLoading = false;
            state.liveTabItems = filterLiveByCategory(baseLive.concat(cached), state.liveCategory, state.liveLatamCountry);
            renderLiveSection(focusTabChip);
            return;
        }

        state.liveLoading = true;
        state.liveLoadingLabel = 'Cargando ' + state.liveCategory + ' (Espanol Latino)...';
        state.liveTabItems = [];
        renderLiveSection(focusTabChip);

        Parser.loadPublicTab(lazyId, function (items) {
            registerItems(items);
            if (state.currentSection === 'live') {
                state.liveLoading = false;
                state.liveTabItems = filterLiveByCategory(baseLive.concat(items || []), state.liveCategory, state.liveLatamCountry);
                renderLiveSection(focusTabChip);
            }
        }, function () {
            if (state.currentSection === 'live') {
                state.liveLoading = false;
                state.liveTabItems = filtered;
                renderLiveSection(focusTabChip);
            }
        });
    }

    function getNonEmptyLiveCategories() {
        var allLive = (state.catalog && state.catalog.live) ? state.catalog.live : [];
        var cats = CFG.LIVE_CATEGORIES || [];
        var out = [];
        var i;
        for (i = 0; i < cats.length; i++) {
            var c = cats[i];
            if (c === '24/7') {
                var b247 = compute247Buckets();
                if (b247.all && b247.all.length > 0) { out.push(c); }
            } else if (filterLiveByCategory(allLive, c, 'ALL').length > 0) {
                out.push(c);
            }
        }
        return out.length > 0 ? out : ['Peru'];
    }

    function renderLiveSection(focusTabChip) {
        var visibleLive = filterHealthyChannels(state.liveTabItems);
        var srcName = 'Espanol Latino · ' + (state.liveCategory || 'Peru') + ' (' + visibleLive.length + ')';
        UI.renderLiveView({
            liveCategory: state.liveCategory || 'Peru',
            liveLatamCountry: state.liveLatamCountry || 'ALL',
            availableCategories: getNonEmptyLiveCategories(),
            items: visibleLive,
            favs: state.favorites,
            isLoading: state.liveLoading,
            loadingLabel: state.liveLoadingLabel,
            visibleLimit: state.visibleCount,
            sourceName: srcName
        });

        if (focusTabChip) {
            var activeTab = document.querySelector('#view-container .country-bar .filter-chip.active') ||
                            document.querySelector('#view-container .filter-bar .filter-chip.active');
            Remote.focus(activeTab || document.querySelector('#view-container .focusable'));
        } else {
            var firstCard = document.querySelector('#active-grid-track .media-card');
            Remote.focus(firstCard || document.querySelector('#view-container .country-bar .filter-chip.active') || document.querySelector('#view-container .focusable'));
        }
    }

    function computeSportsBuckets() {
        var healthy = filterHealthyChannels(state.sportsAllItems);
        var buckets = { football: [], all: healthy, latam: [], intl: [] };
        var i;
        for (i = 0; i < healthy.length; i++) {
            var ch = healthy[i];
            if (ch.isFootball || Parser.isFootballChannel(ch)) {
                buckets.football.push(ch);
            }
            if (ch.isLatamSports || Parser.isLatamSportsChannel(ch)) {
                buckets.latam.push(ch);
            } else {
                buckets.intl.push(ch);
            }
        }
        return buckets;
    }

    function renderSportsSection(focusSubTab) {
        var buckets = computeSportsBuckets();
        state.sportsFilteredItems = buckets[state.sportsSubTab] || buckets.all;
        UI.renderSportsView({
            subTab: state.sportsSubTab,
            items: state.sportsFilteredItems,
            counts: {
                football: buckets.football.length,
                all: buckets.all.length,
                latam: buckets.latam.length,
                intl: buckets.intl.length
            },
            favs: state.favorites,
            isLoading: state.sportsLoading,
            visibleLimit: state.visibleCount
        });

        if (focusSubTab) {
            var aTab = document.querySelector('#view-container .filter-bar .filter-chip.active');
            Remote.focus(aTab || document.querySelector('#view-container .focusable'));
        } else {
            var firstCard = document.querySelector('#active-grid-track .media-card');
            Remote.focus(firstCard || document.querySelector('#view-container .filter-bar .filter-chip.active') || document.querySelector('#view-container .focusable'));
        }
    }

    function openSportsHub(keepSidebar) {
        state.visibleCount = CFG.PAGE_SIZE;
        state.sportsLoading = true;
        renderSportsSection(false);
        if (keepSidebar) { Remote.focusSidebar(); }

        Parser.loadSportsHub(state.catalog, function (mergedSports) {
            registerItems(mergedSports);
            state.sportsAllItems = mergedSports;
            state.sportsLoading = false;
            if (state.currentSection === 'sports') {
                renderSportsSection(false);
                if (keepSidebar) { Remote.focusSidebar(); }
            }
        }, function () {
            state.sportsLoading = false;
            if (state.currentSection === 'sports') {
                renderSportsSection(false);
            }
        });
    }

    function computeVirtual247Now(ch) {
        if (!ch || !ch.playlistItems || ch.playlistItems.length === 0) { return null; }
        var nowSec = Math.floor(new Date().getTime() / 1000);
        var totalCycle = 0;
        var i;
        for (i = 0; i < ch.playlistItems.length; i++) {
            totalCycle += Math.max(300, parseInt(ch.playlistItems[i].duration_sec, 10) || 3600);
        }
        var pos = totalCycle > 0 ? (nowSec % totalCycle) : 0;
        var acc = 0;
        var idx = 0;
        var seekSec = 0;
        for (i = 0; i < ch.playlistItems.length; i++) {
            var d = Math.max(300, parseInt(ch.playlistItems[i].duration_sec, 10) || 3600);
            if (pos < acc + d) {
                idx = i;
                seekSec = pos - acc;
                break;
            }
            acc += d;
        }
        var cur = ch.playlistItems[idx];
        var nxt = ch.playlistItems[(idx + 1) % ch.playlistItems.length];
        return {
            index: idx,
            seekMs: seekSec * 1000,
            current: cur,
            next: nxt
        };
    }

    function compute247Buckets() {
        var combined = [];
        var seen = {};
        var i;
        var auto247 = state.autonomous247 || [];
        for (i = 0; i < auto247.length; i++) {
            var a = auto247[i];
            if (!a || !a.id || seen[a.id]) { continue; }
            seen[a.id] = true;
            var vNow = a.isVirtual247 ? computeVirtual247Now(a) : null;
            var obj = {
                id: a.id,
                title: a.title,
                url: (vNow && vNow.current && vNow.current.url) ? vNow.current.url : a.url,
                mirrors: a.mirrors || [a.url],
                logo: a.logo || '',
                poster: a.logo || '',
                countryCode: a.countryCode || 'PE',
                countryName: a.isVirtual247 ? '24/7 Continuo' : '24/7 Latino',
                liveCategory: a.subCategory || 'peliculas_247',
                subCategory: a.subCategory || 'peliculas_247',
                group: (vNow && vNow.current) ? ('Ahora: ' + vNow.current.title) : '24/7',
                type: 'live',
                isLive: !a.isVirtual247,
                isVirtual247: !!a.isVirtual247,
                playlistItems: a.playlistItems || null,
                placeholder: Meta.createPlaceholder(a.title, 'live', '24/7')
            };
            state.itemsById[obj.id] = obj;
            combined.push(obj);
        }
        var healthy = filterHealthyChannels(state.c247AllItems || []);
        for (i = 0; i < healthy.length; i++) {
            if (healthy[i] && healthy[i].id && !seen[healthy[i].id]) {
                seen[healthy[i].id] = true;
                combined.push(healthy[i]);
            }
        }
        var buckets = { all: combined, comedia_clasicos: [], animacion_anime: [], peliculas_247: [], series_247: [] };
        for (i = 0; i < combined.length; i++) {
            var ch = combined[i];
            var sc = ch.subCategory || '';
            if (sc === 'comedia_clasicos' || (!sc && (ch.isComedy247 || Parser.isComedy247Channel(ch)))) {
                buckets.comedia_clasicos.push(ch);
            } else if (sc === 'animacion_anime' || (!sc && (ch.isAnime247 || Parser.isAnime247Channel(ch)))) {
                buckets.animacion_anime.push(ch);
            } else if (sc === 'series_247') {
                buckets.series_247.push(ch);
            } else {
                buckets.peliculas_247.push(ch);
            }
        }
        return buckets;
    }

    function render247Section(focusSubTab) {
        var buckets = compute247Buckets();
        state.c247FilteredItems = buckets[state.c247SubTab] || buckets.all;
        UI.render247View({
            subTab: state.c247SubTab,
            items: state.c247FilteredItems,
            counts: {
                all: buckets.all.length,
                comedia_clasicos: buckets.comedia_clasicos.length,
                animacion_anime: buckets.animacion_anime.length,
                peliculas_247: buckets.peliculas_247.length,
                series_247: buckets.series_247.length
            },
            favs: state.favorites,
            isLoading: state.c247Loading,
            visibleLimit: state.visibleCount
        });

        if (focusSubTab) {
            var aTab = document.querySelector('#view-container .filter-bar .filter-chip.active');
            Remote.focus(aTab || document.querySelector('#view-container .focusable'));
        } else {
            var firstCard = document.querySelector('#active-grid-track .media-card');
            Remote.focus(firstCard || document.querySelector('#view-container .filter-bar .filter-chip.active') || document.querySelector('#view-container .focusable'));
        }
    }

    function open247Hub(keepSidebar) {
        state.visibleCount = CFG.PAGE_SIZE;
        state.c247Loading = true;
        render247Section(false);
        if (keepSidebar) { Remote.focusSidebar(); }

        Parser.load247Hub(state.catalog, function (merged247) {
            registerItems(merged247);
            state.c247AllItems = merged247;
            state.c247Loading = false;
            if (state.currentSection === 'channels247') {
                render247Section(false);
                if (keepSidebar) { Remote.focusSidebar(); }
            }
        }, function () {
            state.c247Loading = false;
            if (state.currentSection === 'channels247') {
                render247Section(false);
            }
        });
    }

    function getPlaylistForKey(listKey, fallbackItem) {
        if (listKey === 'c247-tab' && state.c247FilteredItems.length > 0) {
            return filterHealthyChannels(state.c247FilteredItems);
        }
        if (listKey === 'sports-tab' && state.sportsFilteredItems.length > 0) {
            return filterHealthyChannels(state.sportsFilteredItems);
        }
        if (listKey === 'live-tab' && state.liveTabItems.length > 0) {
            return filterHealthyChannels(state.liveTabItems);
        }
        if (!state.catalog) { return fallbackItem ? [fallbackItem] : []; }
        if (listKey === 'favorites') { return filterHealthyChannels(getFavoriteItems()); }
        if (listKey === 'search') { return filterHealthyChannels(state.searchResults); }
        if (listKey === 'live' || listKey === 'movies' || listKey === 'series' || listKey === 'anime') {
            return filterHealthyChannels(state.catalog[listKey]);
        }
        if (fallbackItem && state.catalog[fallbackItem.type]) {
            return filterHealthyChannels(state.catalog[fallbackItem.type]);
        }
        return filterHealthyChannels(state.catalog.all);
    }

    function getRelatedItems(item) {
        if (!state.catalog || !item) { return []; }
        var pool = (item.isLive && state.liveTabItems.length > 1) ? state.liveTabItems : (state.catalog[item.type] || state.catalog.all);
        var out = [];
        var i;
        for (i = 0; i < pool.length && out.length < 12; i++) {
            if (pool[i].id !== item.id && !isAdultHiddenItem(pool[i])) { out.push(pool[i]); }
        }
        return out;
    }

    // Distancia de Levenshtein ES5 para tolerancia a errores ortograficos en el Buscador Inteligente
    function levenshtein(a, b) {
        var m = a.length;
        var n = b.length;
        if (m === 0) { return n; }
        if (n === 0) { return m; }
        var prev = [];
        var curr = [];
        var i;
        var j;
        for (j = 0; j <= n; j++) { prev[j] = j; }
        for (i = 1; i <= m; i++) {
            curr[0] = i;
            for (j = 1; j <= n; j++) {
                var cost = (a.charAt(i - 1) === b.charAt(j - 1)) ? 0 : 1;
                curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
            }
            var tmp = prev;
            prev = curr;
            curr = tmp;
        }
        return prev[n];
    }

    function fuzzyMatches(haystack, query) {
        if (!query) { return true; }
        if (haystack.indexOf(query) !== -1) { return true; }
        if (query.length < 4) { return false; }
        var words = haystack.split(/[^a-z0-9]+/);
        var maxDist = query.length >= 6 ? 2 : 1;
        var i;
        for (i = 0; i < words.length; i++) {
            var w = words[i];
            if (w.length >= 3 && Math.abs(w.length - query.length) <= maxDist) {
                if (levenshtein(w, query) <= maxDist) { return true; }
            }
        }
        return false;
    }

    function filterSearch(query) {
        var q = trimStr(query).toLowerCase();
        var scope = state.searchScope || 'all';
        var pool = [];
        var seen = {};
        var k;
        for (k in state.itemsById) {
            if (Object.prototype.hasOwnProperty.call(state.itemsById, k)) {
                var it = state.itemsById[k];
                if (it && !seen[it.id] && !isAdultHiddenItem(it)) {
                    seen[it.id] = true;
                    pool.push(it);
                }
            }
        }
        var t;
        for (t = 0; t < state.searchTmdbItems.length; t++) {
            var tm = state.searchTmdbItems[t];
            if (tm && !seen[tm.id]) {
                seen[tm.id] = true;
                pool.push(tm);
            }
        }

        var res = [];
        var i;
        for (i = 0; i < pool.length; i++) {
            var item = pool[i];
            if (!item) { continue; }
            // Experiencia principal autonoma: solo mostrar contenido realmente reproducible en el buscador
            var isItemPlayable = !!(item.isLive || item.isVirtual247 || item.isPlayable || item.url || item.isArchiveVod || (item.mirrors && item.mirrors.length > 0));
            if (!isItemPlayable) { continue; }
            if (scope === 'live' && !item.isLive) { continue; }
            if (scope === 'movies' && item.type !== 'movies') { continue; }
            if (scope === 'series' && item.type !== 'series' && item.type !== 'anime') { continue; }
            if (!q) {
                if (!item.episodeLabel) { res.push(item); }
                continue;
            }
            var hay = (
                (item.title || '') + ' ' +
                (item.episodeTitle || '') + ' ' +
                (item.group || '') + ' ' +
                (item.countryName || '') + ' ' +
                (item.category || '') + ' ' +
                (item.genres ? item.genres.join(' ') : '') + ' ' +
                (item.cast ? item.cast.join(' ') : '')
            ).toLowerCase();
            if (fuzzyMatches(hay, q)) { res.push(item); }
        }
        var healthy = filterHealthyChannels(res);
        // Priorizar siempre contenido reproducible y espanol
        healthy.sort(function (a, b) {
            var pa = (a.isLive || a.isPlayable || a.url || a.isArchiveVod) ? 0 : 1;
            var pb = (b.isLive || b.isPlayable || b.url || b.isArchiveVod) ? 0 : 1;
            if (pa !== pb) { return pa - pb; }
            var sa = (a.countryCode === 'PE' || a.language === 'spa') ? 0 : 1;
            var sb = (b.countryCode === 'PE' || b.language === 'spa') ? 0 : 1;
            return sa - sb;
        });
        return q ? healthy : healthy.slice(0, 60);
    }

    function triggerGlobalTmdbSearch(query) {
        if (state.searchDebounceTimer) {
            clearTimeout(state.searchDebounceTimer);
            state.searchDebounceTimer = null;
        }
        var clean = trimStr(query);
        if (!clean || clean.length < 2) {
            state.searchTmdbItems = [];
            return;
        }
        state.searchDebounceTimer = setTimeout(function () {
            Store.addRecentSearch(clean);
            if (Meta.isConfigured()) {
                Meta.searchGlobal(clean, 1, function (tmdbRes) {
                    var reconciled = reconcileTmdbWithPlayable(tmdbRes || []);
                    registerItems(reconciled);
                    state.searchTmdbItems = reconciled;
                    if (state.currentSection === 'search' && trimStr(state.searchQuery) === clean) {
                        state.searchResults = filterSearch(state.searchQuery);
                        UI.updateSearchResults(state.searchQuery, state.searchResults, state.favorites, state.visibleCount);
                    }
                });
            } else {
                // Respaldo gratuito sin clave con TVmaze para buscar series globalmente
                Meta.fetchTvmazeSeries(0, clean, function (tvRes) {
                    var rec = reconcileTmdbWithPlayable(tvRes || []);
                    registerItems(rec);
                    state.searchTmdbItems = rec;
                    if (state.currentSection === 'search' && trimStr(state.searchQuery) === clean) {
                        state.searchResults = filterSearch(state.searchQuery);
                        UI.updateSearchResults(state.searchQuery, state.searchResults, state.favorites, state.visibleCount);
                    }
                });
            }
        }, 420);
    }

    function getVodSectionTitle(sec) {
        if (sec === 'movies') { return 'Peliculas'; }
        if (sec === 'series') { return 'Series'; }
        if (sec === 'anime') { return 'Anime'; }
        return 'Catalogo';
    }

    function filterLocalVodByTab(section, tabId) {
        var base = (state.catalog && state.catalog[section]) ? state.catalog[section] : [];
        if (section === 'series' && base.length === 0 && state.catalog && state.catalog.anime && state.catalog.anime.length > 0) {
            base = state.catalog.anime;
        }
        if (tabId === 'trending' || tabId === 'popular' || tabId === 'now_playing') { return base; }
        var tabDef = null;
        var i;
        for (i = 0; i < CFG.MODERN_VOD_TABS.length; i++) {
            if (CFG.MODERN_VOD_TABS[i].id === tabId) { tabDef = CFG.MODERN_VOD_TABS[i]; break; }
        }
        if (!tabDef) { return base; }
        var target = String(tabDef.label).toLowerCase()
            .replace(/[áà]/g, 'a').replace(/[éè]/g, 'e').replace(/[íì]/g, 'i').replace(/[óò]/g, 'o').replace(/[úù]/g, 'u');
        var out = [];
        for (i = 0; i < base.length; i++) {
            var hay = ((base[i].genres ? base[i].genres.join(' ') : '') + ' ' + (base[i].group || '')).toLowerCase()
                .replace(/[áà]/g, 'a').replace(/[éè]/g, 'e').replace(/[íì]/g, 'i').replace(/[óò]/g, 'o').replace(/[úù]/g, 'u');
            if (hay.indexOf(target) !== -1) { out.push(base[i]); }
        }
        return out.length > 0 ? out : base;
    }

    function buildAutonomousHighlightItems(section, tabId) {
        if (!state.tmdbHighlights) { return []; }
        var srcList = [];
        if (section === 'movies') {
            if (tabId === 'now_playing') { srcList = state.tmdbHighlights.now_playing_movies || []; }
            else if (tabId === 'popular') { srcList = state.tmdbHighlights.popular_movies || []; }
            else { srcList = state.tmdbHighlights.trending_movies || []; }
        } else if (section === 'series') {
            srcList = state.tmdbHighlights.popular_series || [];
        }
        var out = [];
        var i;
        for (i = 0; i < srcList.length; i++) {
            var h = srcList[i];
            if (!h || !h.tmdb_id) { continue; }
            var isTv = (h.media_type === 'tv' || section === 'series');
            out.push({
                id: 'tmdb_hl_' + (isTv ? 'tv_' : 'mv_') + h.tmdb_id,
                tmdbId: h.tmdb_id,
                tmdbEnriched: true,
                isTmdbItem: true,
                isPlayable: false,
                catalogOnly: true,
                availabilityState: 'metadata_only',
                playableSourceLabel: 'Proximamente',
                isShowGroup: isTv,
                type: isTv ? 'series' : 'movies',
                isLive: false,
                title: h.title || 'Sin Titulo',
                seriesTitle: isTv ? (h.title || '') : '',
                year: h.year || '',
                rating: h.rating ? String(h.rating) : '',
                poster: h.poster || '',
                backdrop: h.backdrop || h.poster || '',
                placeholder: Meta.createPlaceholder(h.title || 'TMDB', isTv ? 'series' : 'movies', 'TMDB'),
                description: h.synopsis || 'Informacion TMDB en espanol latino (es-MX / PE).',
                group: tabId === 'now_playing' ? 'Estrenos PE' : (tabId === 'popular' ? 'Populares' : 'Tendencias'),
                genres: [tabId === 'now_playing' ? 'Estrenos' : 'Tendencias'],
                vodLanguages: ['Latino'],
                sourceListName: 'TMDB (es-MX / PE)',
                format: 'CATALOGO',
                url: '',
                mirrors: [],
                mirrorObjects: [],
                cast: [],
                seasons: isTv ? {} : null,
                seasonNumbers: isTv ? [1] : null,
                episodesCount: 0
            });
        }
        return reconcileTmdbWithPlayable(out);
    }

    function getNonEmptyVodTabs(sec) {
        var tabs = CFG.MODERN_VOD_TABS || [];
        var out = [];
        var i;
        for (i = 0; i < tabs.length; i++) {
            var tb = tabs[i];
            if (tb.onlyMovies && sec !== 'movies') { continue; }
            if (tb.onlySeries && sec !== 'series') { continue; }
            if (tb.id === 'popular' || tb.id === 'now_playing' || tb.id === 'trending') {
                out.push(tb);
            } else if (tb.id === 'dragon_ball') {
                var dbPlay = filterOnlyPlayable(buildDragonBallSeriesCards()).concat(filterOnlyPlayable(buildDragonBallMovieCards()));
                if (dbPlay.length > 0) { out.push(tb); }
            } else if (tb.id === 'dragon_ball_movies') {
                if (filterOnlyPlayable(buildDragonBallMovieCards()).length > 0) { out.push(tb); }
            } else {
                var base = (state.catalog && state.catalog[sec]) ? state.catalog[sec] : [];
                var target = String(tb.label).toLowerCase()
                    .replace(/[áà]/g, 'a').replace(/[éè]/g, 'e').replace(/[íì]/g, 'i').replace(/[óò]/g, 'o').replace(/[úù]/g, 'u');
                var hasAny = false;
                var j;
                for (j = 0; j < base.length; j++) {
                    var hay = ((base[j].genres ? base[j].genres.join(' ') : '') + ' ' + (base[j].group || '')).toLowerCase()
                        .replace(/[áà]/g, 'a').replace(/[éè]/g, 'e').replace(/[íì]/g, 'i').replace(/[óò]/g, 'o').replace(/[úù]/g, 'u');
                    if (hay.indexOf(target) !== -1) { hasAny = true; break; }
                }
                if (hasAny) { out.push(tb); }
            }
        }
        return out;
    }

    function syncAdultSidebarVisibility() {
        var btn = document.getElementById('nav-adult18-btn');
        if (!btn) { return; }
        var show = !!(state.settings && state.settings.adultSectionVisible);
        if (show) {
            btn.className = btn.className.replace(/\bhidden\b/g, '').replace(/\s+/g, ' ').replace(/^\s+|\s+$/g, '');
        } else if (btn.className.indexOf('hidden') === -1) {
            btn.className += ' hidden';
        }
    }

    function sortMovieList(list, sortKey) {
        var arr = (list || []).slice(0);
        if (sortKey === 'anio') {
            arr.sort(function (a, b) {
                return (parseInt(String(b.year || '0').substring(0, 4), 10) || 0) - (parseInt(String(a.year || '0').substring(0, 4), 10) || 0);
            });
        } else if (sortKey === 'titulo') {
            arr.sort(function (a, b) {
                return String(a.title || '').toLowerCase().localeCompare(String(b.title || '').toLowerCase());
            });
        } else if (sortKey === 'recientes') {
            arr.reverse();
        } else {
            arr.sort(function (a, b) {
                return (parseFloat(b.rating) || 0) - (parseFloat(a.rating) || 0);
            });
        }
        return arr;
    }

    function getNovelasByOrigin(origin) {
        var allS = (state.catalog && state.catalog.series) ? state.catalog.series : [];
        var out = [];
        var i;
        for (i = 0; i < allS.length; i++) {
            var it = allS[i];
            if (!it || it.isLive || it.isAdult) { continue; }
            var gTxt = String(it.group || '') + ' ' + String(it.novelaOrigin || '');
            if (gTxt.toLowerCase().indexOf('novela') === -1 && !it.novelaOrigin) { continue; }
            if (origin === 'Todas' || gTxt.toLowerCase().indexOf(String(origin).toLowerCase()) !== -1) {
                out.push(it);
            }
        }
        return out;
    }

    function renderVodSection(focusTabChip, focusCardIdx) {
        var sec = state.currentSection;
        var displayItems = (sec === 'movies') ? sortMovieList(state.vodItems, state.movieSort || 'popularidad') : state.vodItems;
        UI.renderVodGridView({
            type: sec,
            title: getVodSectionTitle(sec),
            items: displayItems,
            availableTabs: getNonEmptyVodTabs(sec),
            activeTab: state.vodTab,
            activeLang: state.activeVodLang,
            activeYear: state.activeVodYear,
            activeSort: state.movieSort || 'popularidad',
            onlyPlayable: state.vodTab !== 'upcoming',
            favs: state.favorites,
            visibleLimit: state.visibleCount,
            isLoading: state.vodLoading,
            hasMoreRemote: false,
            tmdbConfigured: true,
            sourceName: ''
        });

        if (typeof focusCardIdx === 'number') {
            focusCardAt(focusCardIdx);
        } else if (focusTabChip) {
            var activeChip = document.querySelector('#view-container .country-bar .filter-chip.active');
            Remote.focus(activeChip || document.querySelector('#view-container .focusable'));
        } else {
            var firstCard = document.querySelector('#active-grid-track .media-card');
            Remote.focus(firstCard || document.querySelector('#view-container .focusable'));
        }
    }

    function buildCuratedSeriesCards(rawList, groupLabel) {
        var out = [];
        var i;
        for (i = 0; i < (rawList || []).length; i++) {
            var s = rawList[i];
            if (!s || !s.tmdb_id) { continue; }
            var linkedLocal = (s.local_id || s.local_series_id) ? state.itemsById[s.local_id || s.local_series_id] : null;
            if (linkedLocal && linkedLocal.isPlayable !== false) {
                out.push(linkedLocal);
                continue;
            }
            out.push({
                id: 'cur_tv_' + s.tmdb_id,
                tmdbId: s.tmdb_id,
                tmdbEnriched: true,
                isTmdbItem: true,
                isPlayable: false,
                catalogOnly: true,
                playableSourceLabel: 'Pendiente de fuente autorizada',
                isShowGroup: true,
                type: 'series',
                isLive: false,
                title: s.title || s.requested_title || 'Serie',
                seriesTitle: s.title || s.requested_title || 'Serie',
                year: s.year_range || s.year || '',
                rating: s.rating ? String(s.rating) : '',
                poster: s.poster || '',
                backdrop: s.backdrop || s.poster || '',
                placeholder: Meta.createPlaceholder(s.title || 'Serie', 'series', groupLabel),
                description: (s.synopsis || 'Ficha TMDB en espanol latino.') + (s.seasons_count ? (' (' + s.seasons_count + ' temp., ' + (s.episodes_count || '?') + ' eps.)') : ''),
                group: groupLabel,
                genres: s.genres && s.genres.length ? s.genres : [groupLabel],
                vodLanguages: ['Latino'],
                sourceListName: 'TMDB (' + groupLabel + ')',
                format: 'CATALOGO',
                url: '',
                mirrors: [],
                mirrorObjects: [],
                cast: [],
                seasons: {},
                seasonNumbers: [1],
                episodesCount: s.episodes_count || 0
            });
        }
        return reconcileTmdbWithPlayable(out);
    }

    function buildDragonBallSeriesCards() {
        var raw = state.dragonBallSeries || [];
        var out = [];
        var i;
        for (i = 0; i < raw.length; i++) {
            var s = raw[i];
            if (!s) { continue; }
            var linkedLocal = (s.local_id || s.local_series_id) ? state.itemsById[s.local_id || s.local_series_id] : null;
            if (linkedLocal && linkedLocal.isPlayable !== false) {
                linkedLocal.sagas = s.sagas || linkedLocal.sagas || [];
                out.push(linkedLocal);
                continue;
            }
            var tmdbNum = s.tmdb_id || (99000 + i);
            out.push({
                id: 'db_tv_' + tmdbNum,
                tmdbId: s.tmdb_id || null,
                tmdbEnriched: true,
                isTmdbItem: true,
                isPlayable: false,
                catalogOnly: true,
                availabilityState: 'metadata_only',
                playableSourceLabel: 'Proximamente',
                isShowGroup: true,
                type: 'series',
                isLive: false,
                title: s.title || s.requested_title || 'Dragon Ball',
                seriesTitle: s.title || s.requested_title || 'Dragon Ball',
                year: s.year_range || s.year || '',
                rating: s.rating ? String(s.rating) : '',
                poster: s.poster || '',
                backdrop: s.backdrop || s.poster || '',
                placeholder: Meta.createPlaceholder(s.title || 'Dragon Ball', 'series', 'Dragon Ball'),
                description: (s.synopsis || 'Saga oficial de Dragon Ball Universe.') + (s.episodes_count ? (' (' + (s.seasons_count || 1) + ' temp., ' + s.episodes_count + ' eps.)') : ''),
                group: 'Dragon Ball Universe',
                genres: s.genres && s.genres.length ? s.genres : ['Anime', 'Accion', 'Aventura'],
                sagas: s.sagas || [],
                vodLanguages: ['Latino'],
                sourceListName: 'Dragon Ball Universe (TMDB)',
                format: 'CATALOGO',
                url: '',
                mirrors: [],
                mirrorObjects: [],
                cast: [],
                seasons: {},
                seasonNumbers: [1],
                episodesCount: s.episodes_count || 0
            });
        }
        return reconcileTmdbWithPlayable(out);
    }

    function buildDragonBallMovieCards() {
        var raw = state.dragonBallMovies || [];
        var out = [];
        var i;
        for (i = 0; i < raw.length; i++) {
            var m = raw[i];
            if (!m) { continue; }
            var linkedLocal = (m.local_id || m.local_movie_id) ? state.itemsById[m.local_id || m.local_movie_id] : null;
            if (linkedLocal && linkedLocal.isPlayable !== false) {
                if (m.poster) { linkedLocal.poster = m.poster; }
                if (m.backdrop) { linkedLocal.backdrop = m.backdrop; }
                if (m.title) { linkedLocal.title = m.title; }
                if (m.synopsis) { linkedLocal.description = m.synopsis; }
                if (m.year) { linkedLocal.year = String(m.year); }
                if (m.rating) { linkedLocal.rating = String(m.rating); }
                linkedLocal.vodLanguages = ['Latino'];
                out.push(linkedLocal);
                continue;
            }
            var tmdbNum = m.tmdb_id || (98000 + i);
            out.push({
                id: 'db_mv_' + tmdbNum,
                tmdbId: m.tmdb_id || null,
                tmdbEnriched: true,
                isTmdbItem: true,
                isPlayable: false,
                catalogOnly: true,
                availabilityState: 'metadata_only',
                playableSourceLabel: 'Proximamente',
                isShowGroup: false,
                type: 'movies',
                isLive: false,
                title: m.title || m.requested_title || 'Dragon Ball',
                year: m.year ? String(m.year) : '',
                runtime: m.runtime || '',
                rating: m.rating ? String(m.rating) : '',
                poster: m.poster || '',
                backdrop: m.backdrop || m.poster || '',
                placeholder: Meta.createPlaceholder(m.title || 'Dragon Ball', 'movies', m.era || 'Dragon Ball'),
                description: m.synopsis || 'Pelicula / Especial oficial de Dragon Ball.',
                group: 'Dragon Ball · ' + (m.era || 'Peliculas'),
                genres: m.genres && m.genres.length ? m.genres : ['Animacion', 'Accion'],
                vodLanguages: ['Latino'],
                sourceListName: 'Dragon Ball Peliculas (TMDB)',
                format: 'CATALOGO',
                url: '',
                mirrors: [],
                mirrorObjects: [],
                cast: []
            });
        }
        return reconcileTmdbWithPlayable(out);
    }

    function isItemActuallyPlayable(it) {
        return !!(it && (it.isLive || it.isVirtual247 || it.isPlayable || it.url || it.isArchiveVod || (it.mirrors && it.mirrors.length > 0)));
    }

    function filterOnlyPlayable(list) {
        var out = [];
        var i;
        for (i = 0; i < (list || []).length; i++) {
            if (isItemActuallyPlayable(list[i])) { out.push(list[i]); }
        }
        return out;
    }

    function buildHomeExtras() {
        var allMovies = filterOnlyPlayable((state.catalog && state.catalog.movies) ? state.catalog.movies : []);
        var allSeries = filterOnlyPlayable((state.catalog && state.catalog.series) ? state.catalog.series : []);

        // Estrenos disponibles: peliculas reproducibles mas recientes
        var recentPlayable = allMovies.slice(0).sort(function (a, b) {
            return (parseInt(b.year, 10) || 0) - (parseInt(a.year, 10) || 0);
        });

        // Tendencias: reproducibles mejor valoradas o en espanol
        var trendingPlayable = allMovies.slice(0).sort(function (a, b) {
            var ra = parseFloat(a.rating) || 0;
            var rb = parseFloat(b.rating) || 0;
            if (rb !== ra) { return rb - ra; }
            return (parseInt(b.year, 10) || 0) - (parseInt(a.year, 10) || 0);
        });

        // Dragon Ball Universe (SOLO reproducibles en la home principal)
        var dbSeriesPlayable = filterOnlyPlayable(buildDragonBallSeriesCards());
        var dbMoviesPlayable = filterOnlyPlayable(buildDragonBallMovieCards());
        var b247 = compute247Buckets();
        var db247 = [];
        var i;
        for (i = 0; i < (b247.all || []).length; i++) {
            if (String(b247.all[i].title || '').toLowerCase().indexOf('dragon ball') !== -1) {
                db247.push(b247.all[i]);
            }
        }
        var dbUniversePlayable = dbSeriesPlayable.concat(dbMoviesPlayable, db247);

        // Series peruanas (SOLO reproducibles en la home principal)
        var peSeriesPlayable = filterOnlyPlayable(buildCuratedSeriesCards(state.peruvianSeries || [], 'Series Peruanas'));

        registerItems(dbUniversePlayable);
        registerItems(peSeriesPlayable);

        var recs = allMovies.slice(10, 26).concat(allSeries.slice(6, 16));
        var recentFavs = filterOnlyPlayable(getFavoriteItems());

        return {
            heroIndex: state.heroIndex || 0,
            heroTotal: state.heroPool ? state.heroPool.length : 4,
            estrenos: recentPlayable.slice(0, 20),
            trending: trendingPlayable.slice(0, 20),
            popularMovies: allMovies.slice(0, 22),
            popularSeries: allSeries.slice(0, 22),
            dragonBallUniverse: dbUniversePlayable,
            peruvianSeries: peSeriesPlayable,
            channels247: b247.all || [],
            recommendations: recs,
            recentFavorites: recentFavs
        };
    }

    function loadVodTab(section, tabId, appendPage, focusTabChip) {
        state.vodTab = tabId || 'popular';
        if (!appendPage) {
            state.vodPage = 1;
            state.vodTotalPages = 1;
            state.visibleCount = CFG.PAGE_SIZE;
        }

        // Pestana secundaria "Proximamente": conserva registros metadata_only fuera de la experiencia principal
        if (state.vodTab === 'upcoming') {
            var upList = [];
            if (section === 'movies') {
                upList = buildDragonBallMovieCards().concat(buildAutonomousHighlightItems('movies', 'now_playing'), buildAutonomousHighlightItems('movies', 'popular'));
            } else {
                upList = buildDragonBallSeriesCards().concat(
                    buildCuratedSeriesCards(state.peruvianSeries || [], 'Series Peruanas'),
                    buildCuratedSeriesCards(state.prioritySeries || [], 'Series Destacadas'),
                    buildAutonomousHighlightItems('series', 'popular')
                );
            }
            var onlyMeta = [];
            var uiIdx;
            for (uiIdx = 0; uiIdx < upList.length; uiIdx++) {
                if (!isItemActuallyPlayable(upList[uiIdx])) { onlyMeta.push(upList[uiIdx]); }
            }
            registerItems(onlyMeta);
            state.vodLoading = false;
            state.vodItems = onlyMeta;
            renderVodSection(focusTabChip);
            return;
        }

        // Coleccion especial Dragon Ball Universe (Series + Peliculas reproducibles de Dragon Ball)
        if (section === 'series' && state.vodTab === 'dragon_ball') {
            var dbSer = filterOnlyPlayable(buildDragonBallSeriesCards()).concat(filterOnlyPlayable(buildDragonBallMovieCards()));
            registerItems(dbSer);
            state.vodLoading = false;
            state.vodItems = dbSer;
            renderVodSection(focusTabChip);
            return;
        }

        // Coleccion especial Peliculas y Especiales de Dragon Ball: solo reproducibles
        if (section === 'movies' && state.vodTab === 'dragon_ball_movies') {
            var dbMov = filterOnlyPlayable(buildDragonBallMovieCards());
            registerItems(dbMov);
            state.vodLoading = false;
            state.vodItems = dbMov;
            renderVodSection(focusTabChip);
            return;
        }

        // Todas las demas pestanas de Peliculas, Series y Anime muestran exclusivamente contenido reproducible
        var localPlayable = filterOnlyPlayable(filterLocalVodByTab(section, state.vodTab));
        if (state.vodTab === 'now_playing') {
            localPlayable = localPlayable.slice(0).sort(function (a, b) {
                return (parseInt(b.year, 10) || 0) - (parseInt(a.year, 10) || 0);
            });
        } else if (state.vodTab === 'trending') {
            localPlayable = localPlayable.slice(0).sort(function (a, b) {
                return (parseFloat(b.rating) || 0) - (parseFloat(a.rating) || 0);
            });
        }
        state.vodLoading = false;
        state.vodItems = localPlayable;
        renderVodSection(focusTabChip);
    }

    function openKidsSection(keepSidebar) {
        state.visibleCount = CFG.PAGE_SIZE;
        var localKids = [];
        if (state.catalog) {
            var pool = (state.catalog.movies || []).concat(state.catalog.anime || [], state.catalog.series || []);
            var i;
            for (i = 0; i < pool.length; i++) {
                var h = ((pool[i].genres ? pool[i].genres.join(' ') : '') + ' ' + (pool[i].group || '') + ' ' + (pool[i].title || '')).toLowerCase();
                if (h.indexOf('infantil') !== -1 || h.indexOf('animac') !== -1 || h.indexOf('kids') !== -1 || h.indexOf('bunny') !== -1) {
                    localKids.push(pool[i]);
                }
            }
        }
        state.kidsItems = localKids;
        state.kidsLoading = true;
        UI.renderSimpleCollectionView('kids', 'Infantil', state.kidsItems, state.favorites, state.visibleCount, false, true);
        if (keepSidebar) { Remote.focusSidebar(); }

        Parser.loadPublicTab('cat_kids', function (kidsCh) {
            registerItems(kidsCh);
            state.kidsItems = localKids.concat(filterHealthyChannels(kidsCh || []));
            state.kidsLoading = false;
            if (state.currentSection === 'kids') {
                UI.renderSimpleCollectionView('kids', 'Infantil', state.kidsItems, state.favorites, state.visibleCount, false, false);
                if (keepSidebar) { Remote.focusSidebar(); }
                else { Remote.focusFirstIn(document.getElementById('view-container')); }
            }
        }, function () {
            state.kidsLoading = false;
            if (state.currentSection === 'kids') {
                UI.renderSimpleCollectionView('kids', 'Infantil', state.kidsItems, state.favorites, state.visibleCount, false, false);
                if (keepSidebar) { Remote.focusSidebar(); }
                else { Remote.focusFirstIn(document.getElementById('view-container')); }
            }
        });
    }

    function rerenderView(keepSidebar, focusCardIndex) {
        var sec = state.currentSection;
        if (sec === 'home') {
            var hero = state.heroPool[state.heroIndex] || state.catalog.all[0] || null;
            var filteredHomeCatalog = {
                sourceName: state.catalog.sourceName,
                live: filterHealthyChannels(state.catalog.live),
                countries: { PE: filterHealthyChannels(state.catalog.countries.PE || []) },
                movies: state.catalog.movies,
                series: state.catalog.series,
                anime: state.catalog.anime
            };
            var homeExtras = buildHomeExtras();
            UI.renderHome(filteredHomeCatalog, state.favorites, filterAdultSafeList(Store.getContinueWatchingList()), hero, filterAdultSafeList(Store.getHistoryList()), homeExtras);
            startHeroRotation();
        } else {
            stopHeroRotation();
            if (sec === 'live') {
                renderLiveSection(false);
                if (typeof focusCardIndex === 'number') {
                    focusCardAt(focusCardIndex);
                    return;
                }
                if (keepSidebar) { Remote.focusSidebar(); }
                return;
            } else if (sec === 'peruvian_series') {
                // Exclusivamente series, novelas y producciones peruanas autenticas (nunca canales TV en vivo ni 24/7)
                var peList = filterOnlyPlayable(buildCuratedSeriesCards(state.peruvianSeries || [], 'Series Peruanas'));
                var peFiltered = [];
                var pei;
                for (pei = 0; pei < peList.length; pei++) {
                    if (peList[pei] && !peList[pei].isLive && !peList[pei].isAdult) {
                        peFiltered.push(peList[pei]);
                    }
                }
                registerItems(peFiltered);
                UI.renderSimpleCollectionView('peruvian_series', 'Series peruanas', peFiltered, state.favorites, state.visibleCount, false, false);
            } else if (sec === 'novelas') {
                var novList = getNovelasByOrigin(state.novelaOrigin || 'Todas');
                registerItems(novList);
                UI.renderNovelasView(state.novelaOrigin || 'Todas', novList, state.favorites, state.visibleCount);
            } else if (sec === 'adult18') {
                if (state.adultPinUnlocked) {
                    registerItems(state.adult18Items || []);
                }
                UI.renderAdult18View(state.adultPinUnlocked, state.adult18Items || [], state.favorites, state.visibleCount);
            } else if (sec === 'sports') {
                renderSportsSection(false);
                if (typeof focusCardIndex === 'number') {
                    focusCardAt(focusCardIndex);
                    return;
                }
                if (keepSidebar) { Remote.focusSidebar(); }
                return;
            } else if (sec === 'channels247') {
                render247Section(false);
                if (typeof focusCardIndex === 'number') {
                    focusCardAt(focusCardIndex);
                    return;
                }
                if (keepSidebar) { Remote.focusSidebar(); }
                return;
            } else if (sec === 'movies' || sec === 'series' || sec === 'anime') {
                renderVodSection(false, focusCardIndex);
                if (keepSidebar) { Remote.focusSidebar(); }
                return;
            } else if (sec === 'kids') {
                UI.renderSimpleCollectionView('kids', 'Infantil', state.kidsItems, state.favorites, state.visibleCount, false, state.kidsLoading);
            } else if (sec === 'continue') {
                var cList = filterAdultSafeList(Store.getContinueWatchingList());
                registerItems(cList);
                UI.renderSimpleCollectionView('continue', 'Continuar viendo', cList, state.favorites, state.visibleCount, true, false);
            } else if (sec === 'history') {
                var hList = filterAdultSafeList(Store.getHistoryList());
                registerItems(hList);
                UI.renderSimpleCollectionView('history', 'Historial de reproduccion', hList, state.favorites, state.visibleCount, false, false);
            } else if (sec === 'search') {
                state.searchResults = filterSearch(state.searchQuery);
                UI.renderSearchView(state.searchQuery, state.searchResults, state.favorites, state.visibleCount, state.searchScope, Store.getRecentSearches());
                bindSearchInput();
            } else if (sec === 'favorites') {
                UI.renderFavoritesView(getFavoriteItems(), state.favorites, state.visibleCount);
            } else if (sec === 'settings') {
                state.settings = Store.getSettings();
                UI.renderSettingsView(state.settings, getDeviceInfo(), state.catalog, state.settingsTab, state.resolverStatus, state.diagInfo);
            } else if (sec === 'details' && state.currentDetailItem) {
                var prog = Store.getProgressFor(state.currentDetailItem.id);
                UI.renderDetailsView(state.currentDetailItem, getRelatedItems(state.currentDetailItem), isFavorite(state.currentDetailItem.id), state.favorites, state.activeSeason, prog);
            }
        }

        if (typeof focusCardIndex === 'number') {
            focusCardAt(focusCardIndex);
            return;
        }
        if (keepSidebar) {
            Remote.focusSidebar();
        } else if (!Remote.focusFirstIn(document.getElementById('view-container'))) {
            Remote.focusSidebar();
        }
    }

    function focusCardAt(idx) {
        var cards = document.querySelectorAll('#view-container .media-card');
        if (cards && cards.length > 0) {
            var target = cards[Math.min(idx, cards.length - 1)];
            Remote.focus(target);
        }
    }

    function navigateTo(section, keepSidebar) {
        if (section !== 'details') {
            state.previousSection = section;
            state.currentDetailItem = null;
        }
        state.currentSection = section;
        state.activeGroup = 'ALL';
        state.activeVodLang = 'Todos';
        state.visibleCount = CFG.PAGE_SIZE;
        Remote.clearLastContent();

        if (section === 'live') {
            stopHeroRotation();
            loadLiveCategory(state.liveCategory || 'Peru', state.liveLatamCountry || 'ALL', false);
            if (keepSidebar) { Remote.focusSidebar(); }
            return;
        }
        if (section === 'peruvian_series') {
            stopHeroRotation();
            rerenderView(keepSidebar);
            return;
        }
        if (section === 'sports') {
            stopHeroRotation();
            openSportsHub(keepSidebar);
            return;
        }
        if (section === 'channels247') {
            stopHeroRotation();
            open247Hub(keepSidebar);
            return;
        }
        if (section === 'kids') {
            stopHeroRotation();
            openKidsSection(keepSidebar);
            return;
        }
        if (section === 'movies' || section === 'series' || section === 'anime') {
            stopHeroRotation();
            loadVodTab(section, 'popular', false, false);
            if (keepSidebar) { Remote.focusSidebar(); }
            return;
        }

        rerenderView(keepSidebar);
    }

    function openDetails(item) {
        if (!item) { return; }
        stopHeroRotation();
        state.lastFocusedItemId = item.id || '';
        if (state.currentSection !== 'details') {
            state.previousSection = state.currentSection;
        }
        state.currentSection = 'details';
        state.currentDetailItem = item;
        state.activeSeason = (item.seasonNumbers && item.seasonNumbers.length > 0) ? item.seasonNumbers[0] : 1;
        Remote.clearLastContent();

        var prog = Store.getProgressFor(item.id);
        UI.renderDetailsView(item, getRelatedItems(item), isFavorite(item.id), state.favorites, state.activeSeason, prog);
        Remote.focus(document.getElementById('details-play-btn') || document.querySelector('#view-container .focusable'));

        // Si es una Serie de TVmaze (gratuita sin API key), cargar temporadas y episodios reales
        if (item.isTvmazeItem && item.isShowGroup && !item.tvmazeLoaded) {
            Meta.fetchTvmazeEpisodes(item, function (updatedShow, loadedSeason) {
                if (updatedShow.seasons && updatedShow.seasons[String(loadedSeason)]) {
                    registerItems(updatedShow.seasons[String(loadedSeason)]);
                }
                if (state.currentSection === 'details' && state.currentDetailItem && state.currentDetailItem.id === updatedShow.id) {
                    state.activeSeason = loadedSeason;
                    UI.renderDetailsView(updatedShow, getRelatedItems(updatedShow), isFavorite(updatedShow.id), state.favorites, state.activeSeason, Store.getProgressFor(updatedShow.id));
                    Remote.focus(document.getElementById('details-play-btn') || document.querySelector('#view-container .focusable'));
                }
            });
            return;
        }

        // Si es una Serie/Anime/Novela de proveedor Xtream Codes, cargar temporadas y episodios reales bajo demanda
        if (item.isXtreamSeries && typeof Parser.fetchXtreamSeriesInfo === 'function') {
            Parser.fetchXtreamSeriesInfo(item, function (okXt, updatedShow) {
                if (okXt && updatedShow && updatedShow.seasons) {
                    var snKey;
                    for (snKey in updatedShow.seasons) {
                        if (Object.prototype.hasOwnProperty.call(updatedShow.seasons, snKey)) {
                            registerItems(updatedShow.seasons[snKey]);
                        }
                    }
                    if (state.currentSection === 'details' && state.currentDetailItem && state.currentDetailItem.id === updatedShow.id) {
                        state.activeSeason = (updatedShow.seasonNumbers && updatedShow.seasonNumbers.length) ? updatedShow.seasonNumbers[0] : 1;
                        UI.renderDetailsView(updatedShow, getRelatedItems(updatedShow), isFavorite(updatedShow.id), state.favorites, state.activeSeason, Store.getProgressFor(updatedShow.id));
                        Remote.focus(document.getElementById('details-play-btn') || document.querySelector('#view-container .focusable'));
                    }
                }
            });
            return;
        }

        // Si es una Pelicula de proveedor Xtream Codes sin sinopsis completa, cargar get_vod_info
        if (item.xtreamVodId && !item.description && typeof Parser.fetchXtreamVodInfo === 'function') {
            Parser.fetchXtreamVodInfo(item, function (okVod) {
                if (okVod && state.currentSection === 'details' && state.currentDetailItem && state.currentDetailItem.id === item.id) {
                    UI.renderDetailsView(item, getRelatedItems(item), isFavorite(item.id), state.favorites, state.activeSeason, Store.getProgressFor(item.id));
                    Remote.focus(document.getElementById('details-play-btn') || document.querySelector('#view-container .focusable'));
                }
            });
        }

        // Enriquecimiento opcional con OMDb via backend (IMDb rating, duracion, reparto)
        if (!item.isLive && !item.omdbEnriched) {
            Meta.enrichWithOmdb(item, function (okOmdb) {
                if (okOmdb && state.currentSection === 'details' && state.currentDetailItem && state.currentDetailItem.id === item.id) {
                    UI.renderDetailsView(item, getRelatedItems(item), isFavorite(item.id), state.favorites, state.activeSeason, Store.getProgressFor(item.id));
                    Remote.focus(document.getElementById('details-play-btn') || document.querySelector('#view-container .focusable'));
                }
            });
        }

        // Si es una Serie/Anime descubierta via TMDB, cargar sus Temporadas y Episodios reales automaticamente
        if (item.isTmdbItem && item.isShowGroup && Meta.isConfigured()) {
            Meta.fetchTvShowEpisodes(item, state.activeSeason, function (updatedShow, loadedSeason) {
                if (updatedShow.seasons && updatedShow.seasons[String(loadedSeason)]) {
                    registerItems(updatedShow.seasons[String(loadedSeason)]);
                }
                if (state.currentSection === 'details' && state.currentDetailItem && state.currentDetailItem.id === updatedShow.id) {
                    state.activeSeason = loadedSeason;
                    UI.renderDetailsView(updatedShow, getRelatedItems(updatedShow), isFavorite(updatedShow.id), state.favorites, state.activeSeason, Store.getProgressFor(updatedShow.id));
                    Remote.focus(document.getElementById('details-play-btn') || document.querySelector('#view-container .focusable'));
                }
            });
            return;
        }

        if (!item.isLive && !item.tmdbEnriched && Meta.isConfigured()) {
            Meta.enrichItem(item, function (ok) {
                if (ok && state.currentSection === 'details' && state.currentDetailItem && state.currentDetailItem.id === item.id) {
                    UI.renderDetailsView(item, getRelatedItems(item), isFavorite(item.id), state.favorites, state.activeSeason, Store.getProgressFor(item.id));
                    Remote.focus(document.getElementById('details-play-btn'));
                }
            });
        }
    }

    function playContent(item, listKey, resumeMs) {
        if (!item) { return; }
        stopHeroRotation();

        // Canal Virtual 24/7 Continuo: calcular episodio/pelicula correspondiente a la hora actual + offset exacto
        if (item.isVirtual247 && item.playlistItems && item.playlistItems.length > 0) {
            var vSched = computeVirtual247Now(item);
            if (vSched && vSched.current && vSched.current.url) {
                var vPlaylist = [];
                var vi;
                for (vi = 0; vi < item.playlistItems.length; vi++) {
                    var vp = item.playlistItems[vi];
                    vPlaylist.push({
                        id: item.id + '_p' + vi,
                        title: item.title + ' — ' + (vp.title || 'En Emision'),
                        group: '24/7 Continuo',
                        url: vp.url,
                        mirrors: [vp.url],
                        poster: vp.poster || item.poster || '',
                        isLive: false,
                        type: 'movies'
                    });
                }
                UI.showToast('24/7 En Emision: ' + vSched.current.title);
                Player.play(vPlaylist[vSched.index], vPlaylist, vSched.index, vSched.seekMs);
                return;
            }
        }

        // Resolver URL MP4 bajo demanda para peliculas de Internet Archive
        if (item.isArchiveVod && !item.url) {
            UI.showGlobalLoader('Resolviendo pelicula MP4 (Internet Archive)...');
            Parser.resolveArchiveMp4(item, function (resolvedItem) {
                UI.hideGlobalLoader();
                Player.play(resolvedItem, [resolvedItem], 0, resumeMs);
            }, function (errMsg) {
                UI.hideGlobalLoader();
                UI.showToast(errMsg || 'No se pudo obtener el stream MP4.');
            });
            return;
        }

        if (item.isShowGroup && item.seasons) {
            var sKey = String(state.activeSeason || (item.seasonNumbers[0] || 1));
            var eps = item.seasons[sKey] || item.seasons[String(item.seasonNumbers[0])] || [];
            if (eps.length > 0) {
                Player.play(eps[0], eps, 0);
                return;
            }
        }

        var rawList = getPlaylistForKey(listKey, item);
        var playable = [];
        var idx = 0;
        var i;
        for (i = 0; i < rawList.length; i++) {
            if (!rawList[i].isShowGroup) {
                if (rawList[i].id === item.id) { idx = playable.length; }
                playable.push(rawList[i]);
            }
        }
        if (playable.length === 0) { playable = [item]; idx = 0; }
        Player.play(item, playable, idx, resumeMs);
    }

    function bindSearchInput() {
        var inp = document.getElementById('search-input');
        if (!inp) { return; }
        inp.addEventListener('input', function () {
            state.searchQuery = inp.value || '';
            state.visibleCount = CFG.PAGE_SIZE;
            state.searchResults = filterSearch(state.searchQuery);
            UI.updateSearchResults(state.searchQuery, state.searchResults, state.favorites, state.visibleCount);
            triggerGlobalTmdbSearch(state.searchQuery);
        }, false);
    }

    function reloadAllSources(showSpinner) {
        if (showSpinner) {
            UI.showGlobalLoader('Sincronizando fuentes autorizadas y Panel Admin...');
        }

        function runLoad(adminSourcesList) {
            Parser.loadAllSources(state.settings, function (catalog) {
                if (showSpinner) { UI.hideGlobalLoader(); }
                // Conservar y fusionar los titulos verificados del catalogo autonomo/OTA (para que sin PC nunca se pierdan VOD/Series)
                if (state.autonomousItems && state.autonomousItems.length > 0 && catalog && catalog.all) {
                    var seenIds = {};
                    var mergedAll = [];
                    var mi;
                    for (mi = 0; mi < catalog.all.length; mi++) {
                        if (catalog.all[mi] && catalog.all[mi].id && !seenIds[catalog.all[mi].id]) {
                            seenIds[catalog.all[mi].id] = true;
                            mergedAll.push(catalog.all[mi]);
                        }
                    }
                    for (mi = 0; mi < state.autonomousItems.length; mi++) {
                        var ai = state.autonomousItems[mi];
                        if (ai && ai.id && !seenIds[ai.id]) {
                            seenIds[ai.id] = true;
                            mergedAll.push(ai);
                        }
                    }
                    catalog = Parser.buildCatalog(applyParentalFilter(mergedAll), catalog.sourceName || 'Catalogo Hibrido OTA');
                }
                indexCatalog(catalog);
                if (catalog && catalog.all && catalog.all.length > 0 && typeof Store.saveCatalogCache === 'function') {
                    Store.saveCatalogCache(catalog.all);
                }
                refreshBadges();
                var cur = Remote.getCurrent();
                var inSidebar = cur && cur.getAttribute('data-zone') === 'sidebar';
                if (!Player.isActive() && state.currentSection !== 'details') {
                    if (state.currentSection === 'live') {
                        loadLiveCategory(state.liveCategory || 'Peru', state.liveLatamCountry || 'ALL', false);
                    } else {
                        rerenderView(inSidebar);
                    }
                }
                if (showSpinner) {
                    UI.showToast('Catalogo sincronizado: ' + catalog.live.length + ' canales (' + (catalog.deduplicatedCount || 0) + ' duplicados unidos)');
                }
                enrichFeaturedBatch();
            }, adminSourcesList);
        }

        var rUrl = trimStr(state.settings.resolverUrl);
        if (!rUrl) {
            Meta.configureBackend('', false);
            runLoad([]);
            return;
        }

        Parser.loadClientConfig(rUrl, function (clientCfg) {
            state.adminSources = (clientCfg && clientCfg.admin_sources) ? clientCfg.admin_sources : [];
            state.resolverStatus = { state: 'online', text: clientCfg.tmdb_configured ? 'En linea · TMDB Protegida' : 'En linea' };
            Meta.configureBackend(rUrl, !!(clientCfg && clientCfg.tmdb_configured));
            if (clientCfg && clientCfg.epg_url && !trimStr(state.settings.epgUrl)) {
                state.settings.epgUrl = clientCfg.epg_url;
                loadConfiguredEPG(true);
            }
            if (clientCfg && typeof clientCfg.auto_refresh_minutes === 'number' && clientCfg.auto_refresh_minutes !== state.settings.autoRefreshMinutes) {
                state.settings.autoRefreshMinutes = clientCfg.auto_refresh_minutes;
                startAutoRefreshTimer();
            }
            refreshBadges();
            runLoad(state.adminSources);
        }, function () {
            state.resolverStatus = { state: 'offline', text: 'Desconectado (usando cache local)' };
            Meta.configureBackend(rUrl, false);
            runLoad(state.adminSources || []);
        });
    }

    function handleAction(el) {
        if (!el) { return; }
        var zone = el.getAttribute('data-zone');
        var action = el.getAttribute('data-action');

        if (zone === 'update') {
            if (Updater) {
                if (action === 'update-accept') {
                    Updater.applyUpdate(null, function () {
                        if (state.currentSection === 'settings') {
                            UI.renderSettingsView(state.settings, getDeviceInfo(), state.catalog, state.settingsTab, state.resolverStatus, state.diagInfo);
                        }
                    });
                } else if (action === 'update-later') {
                    Updater.postponeUpdate();
                }
            }
            return;
        }
        if (zone === 'player' || zone === 'tracks' || zone === 'quality' || zone === 'nextep') {
            Player.handleAction(action, el);
            return;
        }
        if (zone === 'sidebar') {
            var sec = el.getAttribute('data-section');
            if (sec) { navigateTo(sec, false); }
            return;
        }

        if (action === 'load-more') {
            if ((state.currentSection === 'movies' || state.currentSection === 'series' || state.currentSection === 'anime') &&
                Meta.isConfigured() && state.vodTab !== 'archive' && state.vodItems.length <= state.visibleCount &&
                state.vodPage < state.vodTotalPages) {
                state.vodPage++;
                loadVodTab(state.currentSection, state.vodTab, true, false);
                return;
            }
            var prevCount = state.visibleCount;
            state.visibleCount += CFG.PAGE_SIZE;
            rerenderView(false, prevCount);
            return;
        }

        if (action === 'vod-tab') {
            var vTab = el.getAttribute('data-tab') || 'trending';
            loadVodTab(state.currentSection, vTab, false, true);
            return;
        }

        if (action === 'goto-tmdb-settings') {
            state.settingsTab = 'meta';
            navigateTo('settings', false);
            return;
        }

        if (action === 'goto-admin-settings') {
            state.settingsTab = 'resolver';
            navigateTo('settings', false);
            return;
        }

        if (action === 'catalog-only-notice') {
            UI.showToast('Este titulo estara disponible proximamente.');
            return;
        }

        if (action === 'filter-vod-year') {
            state.activeVodYear = el.getAttribute('data-year') || 'ALL';
            state.visibleCount = CFG.PAGE_SIZE;
            renderVodSection(false);
            Remote.focus(document.querySelector('#view-container [data-action="filter-vod-year"].active') || document.querySelector('#view-container .focusable'));
            return;
        }

        if (action === 'toggle-vod-playable') {
            state.onlyPlayableVod = !state.onlyPlayableVod;
            state.visibleCount = CFG.PAGE_SIZE;
            renderVodSection(false);
            Remote.focus(document.querySelector('#view-container [data-action="toggle-vod-playable"]') || document.querySelector('#view-container .focusable'));
            return;
        }

        if (action === 'search-suggest') {
            state.searchQuery = el.getAttribute('data-query') || '';
            state.visibleCount = CFG.PAGE_SIZE;
            state.searchResults = filterSearch(state.searchQuery);
            UI.updateSearchResults(state.searchQuery, state.searchResults, state.favorites, state.visibleCount);
            triggerGlobalTmdbSearch(state.searchQuery);
            return;
        }

        if (action === 'set-timezone') {
            var newTz = el.getAttribute('data-tz') || CFG.DEFAULT_TIMEZONE || 'America/Lima';
            state.settings.timezone = newTz;
            Store.saveSettings(state.settings);
            EPG.setTimezone(newTz);
            UI.showToast('Zona horaria EPG: ' + newTz);
            UI.renderSettingsView(state.settings, getDeviceInfo(), state.catalog, 'meta', state.resolverStatus);
            Remote.focus(document.querySelector('#view-container [data-tz="' + newTz + '"]') || document.querySelector('#view-container .focusable'));
            return;
        }

        if (action === 'search-scope') {
            state.searchScope = el.getAttribute('data-scope') || 'all';
            state.visibleCount = CFG.PAGE_SIZE;
            state.searchResults = filterSearch(state.searchQuery);
            UI.renderSearchView(state.searchQuery, state.searchResults, state.favorites, state.visibleCount, state.searchScope, Store.getRecentSearches());
            bindSearchInput();
            Remote.focus(document.querySelector('#view-container .search-filter-bar .filter-chip.active') || document.querySelector('#view-container .focusable'));
            return;
        }

        if (action === 'set-auto-refresh') {
            var mins = parseInt(el.getAttribute('data-minutes'), 10);
            state.settings.autoRefreshMinutes = isNaN(mins) ? 60 : Math.max(0, mins);
            Store.saveSettings(state.settings);
            startAutoRefreshTimer();
            UI.showToast(state.settings.autoRefreshMinutes > 0 ? ('Auto-actualizacion: cada ' + state.settings.autoRefreshMinutes + ' min') : 'Auto-actualizacion: Manual');
            UI.renderSettingsView(state.settings, getDeviceInfo(), state.catalog, 'resolver', state.resolverStatus);
            Remote.focus(document.querySelector('#view-container [data-action="set-auto-refresh"].active') || document.querySelector('#view-container .focusable'));
            return;
        }

        if (action === 'live-cat') {
            var cat = el.getAttribute('data-cat') || 'Peru';
            loadLiveCategory(cat, cat === 'Latinoamerica' ? state.liveLatamCountry : 'ALL', true);
            return;
        }

        if (action === 'live-latam-country') {
            var cc = el.getAttribute('data-country') || 'ALL';
            loadLiveCategory('Latinoamerica', cc, true);
            return;
        }

        if (action === 'live-group') {
            var grp = el.getAttribute('data-group') || 'country';
            state.liveGroup = grp;
            if (grp === 'custom') {
                loadLiveTab('custom_all', true);
            } else {
                var defs = CFG.getPublicListsByGroup(grp);
                var firstId = defs.length > 0 ? defs[0].id : 'pe';
                loadLiveTab(firstId, true);
            }
            return;
        }

        if (action === 'live-tab') {
            var tId = el.getAttribute('data-tab') || 'pe';
            loadLiveTab(tId, true);
            return;
        }

        if (action === 'sports-tab') {
            state.sportsSubTab = el.getAttribute('data-tab') || 'football';
            state.visibleCount = CFG.PAGE_SIZE;
            renderSportsSection(true);
            return;
        }

        if (action === 'c247-tab') {
            state.c247SubTab = el.getAttribute('data-tab') || 'all';
            state.visibleCount = CFG.PAGE_SIZE;
            render247Section(true);
            return;
        }

        if (action === 'play-247-now') {
            var ch247 = state.itemsById[el.getAttribute('data-item-id')];
            if (ch247) {
                playContent(ch247, 'c247-tab');
            }
            return;
        }

        if (action === 'resume-item') {
            var rId = el.getAttribute('data-item-id');
            var saved = Store.getProgressFor(rId);
            var item = state.itemsById[rId] || saved;
            if (item) { playContent(item, item.type, saved ? saved.currentMs : 0); }
            return;
        }

        if (action === 'open-item') {
            var it = state.itemsById[el.getAttribute('data-item-id')];
            var lk = el.getAttribute('data-list-key');
            if (it) {
                if (state.currentSection === 'details' && state.currentDetailItem && it.id === state.currentDetailItem.id) {
                    playContent(it, lk);
                } else {
                    openDetails(it);
                }
            }
            return;
        }

        if (action === 'play-now') {
            var pIt = state.itemsById[el.getAttribute('data-item-id')];
            if (pIt) {
                var targetKey = state.currentSection === 'live' || state.previousSection === 'live' ? 'live-tab' :
                                (state.currentSection === 'sports' || state.previousSection === 'sports' ? 'sports-tab' : pIt.type);
                playContent(pIt, targetKey);
            }
            return;
        }

        if (action === 'play-mirror') {
            var mIt = state.itemsById[el.getAttribute('data-item-id')];
            var mIdx = parseInt(el.getAttribute('data-mirror-index'), 10) || 0;
            if (mIt) {
                stopHeroRotation();
                Player.play(mIt, [mIt], 0, 0, mIdx);
            }
            return;
        }

        if (action === 'select-season') {
            state.activeSeason = parseInt(el.getAttribute('data-season'), 10) || 1;
            if (state.currentDetailItem) {
                if (state.currentDetailItem.isTmdbItem && state.currentDetailItem.isShowGroup && Meta.isConfigured()) {
                    Meta.fetchTvShowEpisodes(state.currentDetailItem, state.activeSeason, function (updatedShow, sNum) {
                        if (updatedShow.seasons && updatedShow.seasons[String(sNum)]) {
                            registerItems(updatedShow.seasons[String(sNum)]);
                        }
                        if (state.currentSection === 'details' && state.currentDetailItem && state.currentDetailItem.id === updatedShow.id) {
                            UI.renderDetailsView(updatedShow, getRelatedItems(updatedShow), isFavorite(updatedShow.id), state.favorites, sNum, Store.getProgressFor(updatedShow.id));
                            Remote.focus(document.querySelector('#view-container .season-tab.active') || document.querySelector('#view-container .focusable'));
                        }
                    });
                    return;
                }
                UI.renderDetailsView(state.currentDetailItem, getRelatedItems(state.currentDetailItem), isFavorite(state.currentDetailItem.id), state.favorites, state.activeSeason, Store.getProgressFor(state.currentDetailItem.id));
                Remote.focus(document.querySelector('#view-container .season-tab.active') || document.querySelector('#view-container .focusable'));
            }
            return;
        }

        if (action === 'play-episode') {
            var ep = state.itemsById[el.getAttribute('data-item-id')];
            var sKey = String(el.getAttribute('data-season') || state.activeSeason || 1);
            var epIdx = parseInt(el.getAttribute('data-ep-index'), 10) || 0;
            if (ep && state.currentDetailItem && state.currentDetailItem.seasons && state.currentDetailItem.seasons[sKey]) {
                stopHeroRotation();
                Player.play(ep, state.currentDetailItem.seasons[sKey], epIdx);
            } else if (ep) {
                stopHeroRotation();
                Player.play(ep, [ep], 0);
            }
            return;
        }

        if (action === 'toggle-fav') {
            var fIt = state.itemsById[el.getAttribute('data-item-id')];
            if (fIt) {
                var nowFav = toggleFavorite(fIt);
                el.innerHTML = nowFav ? '&#9733; En Favoritos' : '&#9734; Favorito';
            }
            return;
        }

        if (action === 'go-back') { handleBack(); return; }

        if (action === 'filter-vod-lang') {
            state.activeVodLang = el.getAttribute('data-lang') || 'Todos';
            state.visibleCount = CFG.PAGE_SIZE;
            renderVodSection(false);
            Remote.focus(document.querySelector('#view-container .filter-bar .filter-chip.active') || document.querySelector('#view-container .focusable'));
            return;
        }

        if (action === 'vk-key') {
            var k = el.getAttribute('data-key');
            if (k === 'ESPACIO') { state.searchQuery += ' '; }
            else if (k === 'BORRAR') { state.searchQuery = state.searchQuery.slice(0, -1); }
            else if (k === 'LIMPIAR') { state.searchQuery = ''; state.searchTmdbItems = []; }
            else { state.searchQuery += k.toLowerCase(); }
            state.visibleCount = CFG.PAGE_SIZE;
            state.searchResults = filterSearch(state.searchQuery);
            UI.updateSearchResults(state.searchQuery, state.searchResults, state.favorites, state.visibleCount);
            triggerGlobalTmdbSearch(state.searchQuery);
            return;
        }

        // --- AJUSTES (Catalogo Publico, M3U, Xtream, Jellyfin, Resolver, Idioma/TMDB/EPG) ---
        if (action === 'settings-tab') {
            state.settingsTab = el.getAttribute('data-tab') || 'public';
            UI.renderSettingsView(state.settings, getDeviceInfo(), state.catalog, state.settingsTab, state.resolverStatus, state.diagInfo);
            Remote.focus(document.querySelector('#view-container .source-tab.active'));
            return;
        }

        if (action === 'sync-catalog-now') {
            UI.showToast('Sincronizando catalogo ahora...');
            state.diagInfo.remoteStatus = 'Sincronizando...';
            state.diagInfo.lastSyncError = '';
            if (state.currentSection === 'settings' && state.settingsTab === 'diagnostics') {
                UI.renderSettingsView(state.settings, getDeviceInfo(), state.catalog, 'diagnostics', state.resolverStatus, state.diagInfo);
            }
            runOtaRemoteSync(true, function () {
                if (state.currentSection === 'settings' && state.settingsTab === 'diagnostics') {
                    UI.renderSettingsView(state.settings, getDeviceInfo(), state.catalog, 'diagnostics', state.resolverStatus, state.diagInfo);
                    Remote.focus(document.getElementById('btn-sync-catalog-now') || document.querySelector('#view-container .focusable'));
                }
            });
            return;
        }

        if (action === 'run-diagnostics') {
            var localBase = trimStr(state.settings.resolverUrl);
            var remoteBase = trimStr(state.settings.remoteBackendUrl);
            state.diagInfo.localStatus = localBase ? 'Probando...' : 'No configurado';
            state.diagInfo.remoteStatus = remoteBase ? 'Probando...' : 'No configurado';
            state.diagInfo.localLatencyMs = 0;
            state.diagInfo.remoteLatencyMs = 0;
            UI.renderSettingsView(state.settings, getDeviceInfo(), state.catalog, 'diagnostics', state.resolverStatus, state.diagInfo);

            function probeDiag(baseUrl, keyPrefix) {
                if (!baseUrl) { return; }
                var t0 = new Date().getTime();
                var xhr = new XMLHttpRequest();
                xhr.open('GET', baseUrl.replace(/\/+$/, '') + '/api/v1/diagnostics', true);
                xhr.timeout = 5000;
                xhr.onreadystatechange = function () {
                    if (xhr.readyState !== 4) { return; }
                    var dt = new Date().getTime() - t0;
                    state.diagInfo[keyPrefix + 'LatencyMs'] = dt;
                    state.diagInfo[keyPrefix + 'Status'] = (xhr.status >= 200 && xhr.status < 300) ? 'En linea' : ('Desconectado (HTTP ' + (xhr.status || 0) + ')');
                    if (state.currentSection === 'settings' && state.settingsTab === 'diagnostics') {
                        UI.renderSettingsView(state.settings, getDeviceInfo(), state.catalog, 'diagnostics', state.resolverStatus, state.diagInfo);
                        Remote.focus(document.querySelector('#view-container [data-action="run-diagnostics"]') || document.querySelector('#view-container .focusable'));
                    }
                };
                xhr.ontimeout = function () {
                    state.diagInfo[keyPrefix + 'Status'] = 'Timeout (>5s)';
                    if (state.currentSection === 'settings' && state.settingsTab === 'diagnostics') {
                        UI.renderSettingsView(state.settings, getDeviceInfo(), state.catalog, 'diagnostics', state.resolverStatus, state.diagInfo);
                    }
                };
                xhr.onerror = function () {
                    state.diagInfo[keyPrefix + 'Status'] = 'Sin conexion';
                    if (state.currentSection === 'settings' && state.settingsTab === 'diagnostics') {
                        UI.renderSettingsView(state.settings, getDeviceInfo(), state.catalog, 'diagnostics', state.resolverStatus, state.diagInfo);
                    }
                };
                try { xhr.send(null); } catch (e) {}
            }
            probeDiag(localBase, 'local');
            probeDiag(remoteBase, 'remote');
            UI.showToast('Prueba de conectividad ejecutada');
            return;
        }

        if (action === 'export-diagnostics') {
            var qMeta = (typeof Store.getStorageQuotaInfo === 'function') ? Store.getStorageQuotaInfo() : {};
            var reportObj = {
                app: CFG.APP_NAME,
                version: CFG.APP_VERSION,
                mode: state.settings.operationMode || 'auto',
                device: getDeviceInfo(),
                counts: {
                    live: state.catalog ? state.catalog.live.length : 0,
                    movies: state.catalog ? state.catalog.movies.length : 0,
                    series: state.catalog ? state.catalog.series.length : 0,
                    anime: state.catalog ? state.catalog.anime.length : 0
                },
                cache: qMeta,
                connectivity: {
                    localStatus: state.diagInfo.localStatus || 'Sin probar',
                    localLatencyMs: state.diagInfo.localLatencyMs || 0,
                    remoteStatus: state.diagInfo.remoteStatus || 'No configurado',
                    remoteLatencyMs: state.diagInfo.remoteLatencyMs || 0
                }
            };
            state.diagInfo.exportedReport = JSON.stringify(reportObj);
            UI.renderSettingsView(state.settings, getDeviceInfo(), state.catalog, 'diagnostics', state.resolverStatus, state.diagInfo);
            Remote.focus(document.querySelector('#view-container [data-action="export-diagnostics"]') || document.querySelector('#view-container .focusable'));
            UI.showToast('Informe tecnico generado (sin secretos)');
            return;
        }

        function readBackendUrlFromForm() {
            var ipEl = document.getElementById('cfg-backend-ip');
            var portEl = document.getElementById('cfg-backend-port');
            if (ipEl) {
                var host = trimStr(ipEl.value).replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
                var port = trimStr(portEl ? portEl.value : '8000').replace(/[^0-9]/g, '') || '8000';
                if (!host) { return ''; }
                if (Remote.isTizenDevice() && (host.toLowerCase() === 'localhost' || host === '127.0.0.1')) {
                    UI.showToast('En el televisor usa la IP LAN de tu PC (ej: 192.168.1.50), no 127.0.0.1.');
                    return '';
                }
                return 'http://' + host + ':' + port;
            }
            var rInp = document.getElementById('cfg-resolver-url');
            return trimStr(rInp ? rInp.value : '');
        }

        if (action === 'save-resolver') {
            var newUrl = readBackendUrlFromForm();
            var remEl = document.getElementById('cfg-remote-backend');
            var rJsonEl = document.getElementById('cfg-remote-json');
            state.settings.resolverUrl = newUrl;
            if (remEl) {
                state.settings.remoteBackendUrl = trimStr(remEl.value);
                state.settings.remoteBackendDisabled = !state.settings.remoteBackendUrl;
            }
            if (rJsonEl) { state.settings.remoteCatalogJsonUrl = trimStr(rJsonEl.value); }
            Store.saveSettings(state.settings);
            Player.setResolverUrl(resolveActiveBackendUrl());
            UI.showToast('Configuracion hibrida guardada. Sincronizando...');
            if (state.settings.operationMode === 'autonomous') {
                loadAutonomousCatalogJson(state.settings.remoteCatalogJsonUrl, function (ok, cnt) {
                    UI.showToast(ok ? ('Catalogo autonomo cargado: ' + cnt + ' items') : 'Usando catalogo autonomo local');
                });
            } else {
                reloadAllSources(true);
            }
            return;
        }

        if (action === 'test-resolver') {
            var testUrl = readBackendUrlFromForm();
            if (testUrl) {
                state.settings.resolverUrl = testUrl;
                Store.saveSettings(state.settings);
                Player.setResolverUrl(state.settings.resolverUrl);
            }
            state.resolverStatus = { state: 'idle', text: 'Probando /api/health...' };
            UI.renderSettingsView(state.settings, getDeviceInfo(), state.catalog, 'resolver', state.resolverStatus);
            Remote.focus(document.querySelector('#view-container [data-action="test-resolver"]') || document.querySelector('#view-container .focusable'));

            Player.testResolverHealth(state.settings.resolverUrl, function (okMsg) {
                state.resolverStatus = { state: 'online', text: okMsg };
                UI.showToast('Backend conectado: ' + okMsg);
                if (state.currentSection === 'settings' && state.settingsTab === 'resolver') {
                    UI.renderSettingsView(state.settings, getDeviceInfo(), state.catalog, 'resolver', state.resolverStatus);
                    Remote.focus(document.querySelector('#view-container [data-action="test-resolver"]') || document.querySelector('#view-container .focusable'));
                }
            }, function (errMsg) {
                state.resolverStatus = { state: 'offline', text: errMsg };
                UI.showToast('Backend desconectado: ' + errMsg);
                if (state.currentSection === 'settings' && state.settingsTab === 'resolver') {
                    UI.renderSettingsView(state.settings, getDeviceInfo(), state.catalog, 'resolver', state.resolverStatus);
                    Remote.focus(document.querySelector('#view-container [data-action="test-resolver"]') || document.querySelector('#view-container .focusable'));
                }
            });
            return;
        }

        if (action === 'play-test-embed') {
            var rUrlInp = document.getElementById('cfg-resolver-url');
            var embInp = document.getElementById('cfg-test-embed-url');
            if (rUrlInp) {
                state.settings.resolverUrl = trimStr(rUrlInp.value);
                Store.saveSettings(state.settings);
                Player.setResolverUrl(state.settings.resolverUrl);
            }
            var embedUrl = trimStr(embInp ? embInp.value : '');
            if (!embedUrl) {
                UI.showToast('Pega primero una URL embed (Streamwish, Vidhide, Filemoon, etc.).');
                return;
            }
            var testItem = {
                id: 'embed_test_' + new Date().getTime(),
                title: 'Reproduccion Embed',
                group: 'Resolver Proxy',
                type: 'movies',
                isLive: false,
                format: 'VOD',
                url: embedUrl,
                mirrors: [embedUrl]
            };
            stopHeroRotation();
            Player.play(testItem, [testItem], 0, 0);
            return;
        }

        if (action === 'import-embed-page') {
            var ruInp = document.getElementById('cfg-resolver-url');
            var pgInp = document.getElementById('cfg-test-embed-url');
            if (ruInp) {
                state.settings.resolverUrl = trimStr(ruInp.value);
                Store.saveSettings(state.settings);
                Player.setResolverUrl(state.settings.resolverUrl);
            }
            var pageUrl = trimStr(pgInp ? pgInp.value : '');
            if (!pageUrl) {
                UI.showToast('Ingresa la URL de una pagina con servidores Streamwish/Vidhide/Filemoon.');
                return;
            }
            UI.showGlobalLoader('Extrayendo servidores con BeautifulSoup4...');
            Parser.importPageToBackend(state.settings.resolverUrl, {
                url: pageUrl,
                section: 'movies',
                language: state.settings.preferredLang === 'es-ES' ? 'Espana' : 'Latino'
            }, function (res) {
                UI.hideGlobalLoader();
                UI.showToast('Importado "' + (res.item ? res.item.title : 'Titulo') + '" (' + (res.mirrors_found || 0) + ' servidores)');
                reloadAllSources(true);
            }, function (errMsg) {
                UI.hideGlobalLoader();
                UI.showToast(errMsg || 'No se pudo importar la pagina.');
            });
            return;
        }

        if (action === 'import-category-page') {
            var rcInp = document.getElementById('cfg-resolver-url');
            var catUrlInp = document.getElementById('cfg-test-embed-url');
            if (rcInp) {
                state.settings.resolverUrl = trimStr(rcInp.value);
                Store.saveSettings(state.settings);
                Player.setResolverUrl(state.settings.resolverUrl);
            }
            var catUrl = trimStr(catUrlInp ? catUrlInp.value : '');
            if (!catUrl) {
                UI.showToast('Ingresa la URL de una pagina de categoria para importar hasta 25 fichas.');
                return;
            }
            UI.showGlobalLoader('Importando categoria completa con BeautifulSoup4 (hasta 25 fichas)...');
            Parser.importCategoryToBackend(state.settings.resolverUrl, {
                url: catUrl,
                section: 'movies',
                language: state.settings.preferredLang === 'es-ES' ? 'Espana' : 'Latino',
                max_items: 25
            }, function (res) {
                UI.hideGlobalLoader();
                UI.showToast('Categoria importada: ' + (res.imported_count || 0) + ' titulos guardados en catalog.json');
                reloadAllSources(true);
            }, function (errMsg) {
                UI.hideGlobalLoader();
                UI.showToast(errMsg || 'No se pudo importar la categoria.');
            });
            return;
        }

        if (action === 'toggle-public-list') {
            var pid = el.getAttribute('data-pub-id');
            if (pid) {
                state.settings.enabledPublicLists[pid] = !state.settings.enabledPublicLists[pid];
                Store.saveSettings(state.settings);
                UI.renderSettingsView(state.settings, getDeviceInfo(), state.catalog, 'public');
                var btn = document.querySelector('#view-container [data-pub-id="' + pid + '"]');
                Remote.focus(btn || document.querySelector('#view-container .focusable'));
            }
            return;
        }

        if (action === 'toggle-hide-offline') {
            state.settings.hideOfflineChannels = !state.settings.hideOfflineChannels;
            Store.saveSettings(state.settings);
            UI.showToast('Ocultar canales caidos: ' + (state.settings.hideOfflineChannels ? 'Activado' : 'Desactivado'));
            UI.renderSettingsView(state.settings, getDeviceInfo(), state.catalog, 'public');
            Remote.focus(document.querySelector('#view-container [data-action="toggle-hide-offline"]') || document.querySelector('#view-container .focusable'));
            return;
        }

        if (action === 'set-op-mode') {
            var newMode = el.getAttribute('data-mode') || 'auto';
            state.settings.operationMode = newMode;
            Store.saveSettings(state.settings);
            var activeUrl = resolveActiveBackendUrl();
            Player.setResolverUrl(activeUrl);
            if (newMode === 'autonomous') {
                state.resolverStatus = { state: 'offline', text: 'Modo Autonomo (Sin PC)' };
                loadAutonomousCatalogJson(state.settings.remoteCatalogJsonUrl, function (ok, cnt) {
                    UI.showToast(ok ? ('Modo Autonomo activo: ' + cnt + ' titulos verificados') : 'Modo Autonomo activo con cache local');
                    UI.renderSettingsView(state.settings, getDeviceInfo(), state.catalog, 'resolver', state.resolverStatus);
                    Remote.focusFirstIn(document.getElementById('view-container'));
                });
            } else {
                UI.showToast('Modo cambiado a: ' + newMode);
                reloadAllSources(false);
                UI.renderSettingsView(state.settings, getDeviceInfo(), state.catalog, 'resolver', state.resolverStatus);
                Remote.focusFirstIn(document.getElementById('view-container'));
            }
            return;
        }

        if (action === 'toggle-parental') {
            var pinInp = document.getElementById('cfg-parental-pin');
            var pinVal = pinInp ? trimStr(pinInp.value) : '';
            if (pinVal && /^\d{4}$/.test(pinVal)) {
                state.settings.parentalPin = pinVal;
            }
            state.settings.parentalEnabled = !state.settings.parentalEnabled;
            Store.saveSettings(state.settings);
            UI.showToast(state.settings.parentalEnabled ? 'Control Parental ACTIVADO (PIN ' + state.settings.parentalPin + ')' : 'Control Parental DESACTIVADO');
            UI.renderSettingsView(state.settings, getDeviceInfo(), state.catalog, 'resolver', state.resolverStatus);
            Remote.focusFirstIn(document.getElementById('view-container'));
            return;
        }

        if (action === 'sync-ota-now') {
            UI.showToast('Sincronizando catalogo remoto OTA...');
            runOtaRemoteSync(true);
            return;
        }

        if (action === 'check-updates') {
            if (Updater && typeof Updater.checkForUpdates === 'function') {
                UI.showToast('Buscando actualizaciones disponibles...');
                Updater.checkForUpdates({
                    manual: true,
                    onDone: function () {
                        if (state.currentSection === 'settings' && !Updater.isModalOpen()) {
                            UI.renderSettingsView(state.settings, getDeviceInfo(), state.catalog, state.settingsTab, state.resolverStatus, state.diagInfo);
                            Remote.focus(document.querySelector('#view-container [data-action="check-updates"]') || document.querySelector('#view-container .focusable'));
                        }
                    }
                });
            }
            return;
        }

        if (action === 'resume-last-channel') {
            var lastCh = Store.getLastChannel();
            if (lastCh && lastCh.url) {
                Player.play(lastCh, [lastCh], 0);
            } else {
                UI.showToast('Aun no hay un ultimo canal guardado');
            }
            return;
        }

        if (action === 'play-recent-channel') {
            var rIdx = parseInt(el.getAttribute('data-recent-idx'), 10);
            var recList = Store.getRecentChannels();
            if (recList && recList[rIdx] && recList[rIdx].url) {
                Player.play(recList[rIdx], recList, rIdx);
            }
            return;
        }

        if (action === 'clear-playback-errors') {
            Store.clearPlaybackErrors();
            UI.showToast('Registro de errores de reproduccion limpiado');
            UI.renderSettingsView(state.settings, getDeviceInfo(), state.catalog, 'public', state.resolverStatus);
            Remote.focus(document.querySelector('#view-container .focusable'));
            return;
        }

        if (action === 'reset-offline') {
            Store.clearOfflineChannels();
            UI.showToast('Lista de canales caidos restablecida');
            UI.renderSettingsView(state.settings, getDeviceInfo(), state.catalog, 'public', state.resolverStatus);
            Remote.focus(document.querySelector('#view-container [data-action="reset-offline"]') || document.querySelector('#view-container .focusable'));
            return;
        }

        if (action === 'verify-clean-offline') {
            var pool = (state.liveTabItems && state.liveTabItems.length > 0)
                ? state.liveTabItems
                : (state.catalog ? state.catalog.live : []);
            var batch = [];
            var ci;
            for (ci = 0; ci < pool.length && batch.length < 80; ci++) {
                var ch = pool[ci];
                if (ch && ch.isLive && ch.url) {
                    batch.push({
                        key: ch.mirrorKey || ch.id,
                        url: ch.url
                    });
                }
            }
            if (batch.length === 0) {
                UI.showToast('No hay canales de TV en vivo cargados para verificar.');
                return;
            }
            UI.showGlobalLoader('Verificando ' + batch.length + ' canales en el backend (sin CORS)...');
            Player.checkChannelsWithBackend(batch, function (res) {
                UI.hideGlobalLoader();
                var deadList = (res && res.dead) ? res.dead : [];
                var di;
                for (di = 0; di < deadList.length; di++) {
                    Store.markChannelOffline(deadList[di]);
                }
                state.settings.hideOfflineChannels = true;
                Store.saveSettings(state.settings);
                UI.showToast('Verificados ' + (res.checked || batch.length) + ': ' + (res.alive_count || 0) + ' activos, ' + deadList.length + ' caidos ocultados');
                UI.renderSettingsView(state.settings, getDeviceInfo(), state.catalog, 'public', state.resolverStatus);
                Remote.focus(document.querySelector('#view-container [data-action="verify-clean-offline"]') || document.querySelector('#view-container .focusable'));
            }, function (errMsg) {
                UI.hideGlobalLoader();
                UI.showToast(errMsg || 'Inicia el backend Python para verificar canales.');
            });
            return;
        }

        if (action === 'apply-epg-preset') {
            var presetUrl = el.getAttribute('data-epg-url') || '';
            var epgBox = document.getElementById('cfg-epg-url');
            if (epgBox) { epgBox.value = presetUrl; }
            state.settings.epgUrl = presetUrl;
            Store.saveSettings(state.settings);
            UI.showToast('Cargando guia EPG...');
            loadConfiguredEPG(false);
            return;
        }

        if (action === 'add-m3u') {
            var mn = trimStr(document.getElementById('cfg-m3u-name').value) || ('Lista M3U #' + (state.settings.sources.length + 1));
            var mu = trimStr(document.getElementById('cfg-m3u-url').value);
            if (!mu) { UI.showToast('Ingresa una URL M3U/M3U8 valida.'); return; }
            var editM3uId = state.editingSourceId || '';
            var updatedM3u = false;
            var mi;
            if (editM3uId) {
                for (mi = 0; mi < state.settings.sources.length; mi++) {
                    if (state.settings.sources[mi].id === editM3uId && state.settings.sources[mi].type === 'm3u') {
                        state.settings.sources[mi].name = mn;
                        state.settings.sources[mi].url = mu;
                        updatedM3u = true;
                        break;
                    }
                }
            }
            if (!updatedM3u) {
                state.settings.sources.push({ id: 'src_m3u_' + new Date().getTime(), type: 'm3u', name: mn, url: mu, enabled: true });
            }
            state.editingSourceId = '';
            Store.saveSettings(state.settings);
            UI.showToast((updatedM3u ? 'Lista M3U actualizada: ' : 'Lista M3U guardada (protegida): ') + mn + '. Sincronizando...');
            UI.renderSettingsView(state.settings, getDeviceInfo(), state.catalog, 'm3u');
            Remote.focusFirstIn(document.getElementById('view-container'));
            reloadAllSources(true);
            return;
        }

        if (action === 'test-xtream') {
            var txs = trimStr(document.getElementById('cfg-xt-server').value);
            var txu = trimStr(document.getElementById('cfg-xt-user').value);
            var txp = trimStr(document.getElementById('cfg-xt-pass').value);
            UI.showToast('Verificando cuenta Xtream...');
            Parser.testXtreamAccount(txs, txu, txp, function (info) {
                UI.showToast('Xtream OK: ' + info.status + ' · Expira: ' + info.expDate + ' · Conex: ' + info.activeCons + '/' + info.maxCons);
            }, function (errMsg) {
                UI.showToast(errMsg || 'Error conectando a Xtream.');
            });
            return;
        }

        if (action === 'add-xtream') {
            var xn = trimStr(document.getElementById('cfg-xt-name').value) || 'Xtream Codes';
            var xs = trimStr(document.getElementById('cfg-xt-server').value);
            var xu = trimStr(document.getElementById('cfg-xt-user').value);
            var xp = trimStr(document.getElementById('cfg-xt-pass').value);
            var editXtId = state.editingSourceId || '';
            var updatedXt = false;
            var xi;
            if (editXtId) {
                for (xi = 0; xi < state.settings.sources.length; xi++) {
                    if (state.settings.sources[xi].id === editXtId && state.settings.sources[xi].type === 'xtream') {
                        if (!xs) { UI.showToast('Completa la URL del servidor Xtream.'); return; }
                        state.settings.sources[xi].name = xn;
                        state.settings.sources[xi].server = xs;
                        if (xu) { state.settings.sources[xi].user = xu; }
                        if (xp) { state.settings.sources[xi].pass = xp; }
                        updatedXt = true;
                        break;
                    }
                }
            }
            if (!updatedXt) {
                if (!xs || !xu || !xp) { UI.showToast('Completa servidor, usuario y contrasena.'); return; }
                state.settings.sources.push({ id: 'src_xt_' + new Date().getTime(), type: 'xtream', name: xn, server: xs, user: xu, pass: xp, enabled: true });
            }
            state.editingSourceId = '';
            Store.saveSettings(state.settings);
            UI.showToast((updatedXt ? 'Xtream actualizado: ' : 'Xtream guardado (cifrado): ') + xn + '. Sincronizando...');
            UI.renderSettingsView(state.settings, getDeviceInfo(), state.catalog, 'xtream');
            Remote.focusFirstIn(document.getElementById('view-container'));
            reloadAllSources(true);
            return;
        }

        if (action === 'sync-source') {
            UI.showToast('Sincronizando proveedor...');
            reloadAllSources(true);
            return;
        }

        if (action === 'edit-source') {
            var eid = el.getAttribute('data-source-id');
            var esrc = null;
            var ei;
            for (ei = 0; ei < state.settings.sources.length; ei++) {
                if (state.settings.sources[ei].id === eid) { esrc = state.settings.sources[ei]; break; }
            }
            if (!esrc) { return; }
            state.editingSourceId = esrc.id;
            if (esrc.type === 'xtream') {
                var nEl = document.getElementById('cfg-xt-name');
                var sEl = document.getElementById('cfg-xt-server');
                var uEl = document.getElementById('cfg-xt-user');
                var pEl = document.getElementById('cfg-xt-pass');
                if (nEl) { nEl.value = esrc.name || ''; }
                if (sEl) { sEl.value = esrc.server || ''; }
                if (uEl) { uEl.value = ''; uEl.placeholder = 'Dejar vacio para conservar usuario'; }
                if (pEl) { pEl.value = ''; pEl.placeholder = 'Dejar vacio para conservar contrasena'; }
                if (nEl) { Remote.focus(nEl); }
            } else if (esrc.type === 'm3u') {
                var mnEl = document.getElementById('cfg-m3u-name');
                var muEl = document.getElementById('cfg-m3u-url');
                if (mnEl) { mnEl.value = esrc.name || ''; }
                if (muEl) { muEl.value = esrc.url || ''; }
                if (mnEl) { Remote.focus(mnEl); }
            }
            UI.showToast('Editando proveedor "' + esrc.name + '". Modifica y pulsa Guardar.');
            return;
        }

        if (action === 'add-universal-provider') {
            var epType = document.getElementById('cfg-ep-type') ? trimStr(document.getElementById('cfg-ep-type').value) : 'emby';
            var epName = trimStr(document.getElementById('cfg-ep-name').value) || epType.toUpperCase();
            var epSrv = trimStr(document.getElementById('cfg-ep-server').value);
            var epUsr = trimStr(document.getElementById('cfg-ep-user').value);
            var epTok = trimStr(document.getElementById('cfg-ep-token').value);
            if (!epSrv) { UI.showToast('Ingresa la URL del servidor o catalogo JSON.'); return; }
            if (epType === 'json') {
                state.settings.sources.push({ id: 'src_json_' + new Date().getTime(), type: 'json', name: epName, url: epSrv, incremental: true, enabled: true });
            } else if (epType === 'plex') {
                if (!epTok) { UI.showToast('Ingresa tu X-Plex-Token.'); return; }
                state.settings.sources.push({ id: 'src_plex_' + new Date().getTime(), type: 'plex', name: epName, server: epSrv, apiKey: epTok, plexToken: epTok, enabled: true });
            } else {
                if (!epUsr || !epTok) { UI.showToast('Completa User ID y API Key de Emby.'); return; }
                state.settings.sources.push({ id: 'src_emby_' + new Date().getTime(), type: 'emby', name: epName, server: epSrv, userId: epUsr, apiKey: epTok, enabled: true });
            }
            Store.saveSettings(state.settings);
            UI.showToast('Proveedor ' + epType.toUpperCase() + ' guardado (cifrado enc_v2). Sincronizando...');
            UI.renderSettingsView(state.settings, getDeviceInfo(), state.catalog, 'emby_plex');
            Remote.focusFirstIn(document.getElementById('view-container'));
            reloadAllSources(true);
            return;
        }

        if (action === 'add-jellyfin') {
            var jn = trimStr(document.getElementById('cfg-jf-name').value) || 'Jellyfin Local';
            var js = trimStr(document.getElementById('cfg-jf-server').value);
            var ju = trimStr(document.getElementById('cfg-jf-user').value);
            var jk = trimStr(document.getElementById('cfg-jf-key').value);
            if (!js || !ju || !jk) { UI.showToast('Completa URL local, User ID y API Key de Jellyfin.'); return; }
            state.settings.sources.push({ id: 'src_jf_' + new Date().getTime(), type: 'jellyfin', name: jn, server: js, userId: ju, apiKey: jk, enabled: true });
            Store.saveSettings(state.settings);
            UI.showToast('Servidor Jellyfin guardado: ' + jn);
            UI.renderSettingsView(state.settings, getDeviceInfo(), state.catalog, 'jellyfin');
            Remote.focusFirstIn(document.getElementById('view-container'));
            return;
        }

        if (action === 'toggle-source') {
            var sid = el.getAttribute('data-source-id');
            var i;
            for (i = 0; i < state.settings.sources.length; i++) {
                if (state.settings.sources[i].id === sid) {
                    state.settings.sources[i].enabled = !state.settings.sources[i].enabled;
                    break;
                }
            }
            Store.saveSettings(state.settings);
            UI.renderSettingsView(state.settings, getDeviceInfo(), state.catalog, state.settingsTab);
            Remote.focusFirstIn(document.getElementById('view-container'));
            return;
        }

        if (action === 'delete-source') {
            var did = el.getAttribute('data-source-id');
            var j;
            for (j = 0; j < state.settings.sources.length; j++) {
                if (state.settings.sources[j].id === did) {
                    state.settings.sources.splice(j, 1);
                    break;
                }
            }
            Store.saveSettings(state.settings);
            UI.showToast('Fuente eliminada');
            UI.renderSettingsView(state.settings, getDeviceInfo(), state.catalog, state.settingsTab);
            Remote.focusFirstIn(document.getElementById('view-container'));
            return;
        }

        if (action === 'reload-all') {
            reloadAllSources(true);
            return;
        }

        if (action === 'restore-defaults') {
            var defs = Store.getDefaultSettings();
            state.settings.enabledPublicLists = defs.enabledPublicLists;
            Store.saveSettings(state.settings);
            Parser.clearPublicCache();
            reloadAllSources(true);
            UI.renderSettingsView(state.settings, getDeviceInfo(), state.catalog, 'public');
            Remote.focusFirstIn(document.getElementById('view-container'));
            return;
        }

        if (action === 'set-preferred-lang') {
            var tkInp = document.getElementById('cfg-tmdb-key');
            var epInp = document.getElementById('cfg-epg-url');
            if (tkInp) { state.settings.tmdbApiKey = trimStr(tkInp.value); }
            if (epInp) { state.settings.epgUrl = trimStr(epInp.value); }
            var newLang = (el.getAttribute('data-lang') === 'es-ES') ? 'es-ES' : 'es-MX';
            state.settings.preferredLang = newLang;
            state.settings.tmdbLang = newLang;
            Store.saveSettings(state.settings);

            // Actualizar idioma en TMDB, limpiar cache para recargar sinopsis/titulos y actualizar reproductor
            Meta.clearCache();
            Meta.configure(state.settings.tmdbApiKey, newLang);
            Player.setPreferredLanguage(newLang);
            resetEnrichmentFlags();

            UI.showToast('Idioma preferido: ' + (newLang === 'es-ES' ? 'Espanol Espana (es-ES)' : 'Espanol Latino (es-MX)'));
            if (Meta.isConfigured()) {
                enrichFeaturedBatch();
            }
            UI.renderSettingsView(state.settings, getDeviceInfo(), state.catalog, 'meta', state.resolverStatus);
            Remote.focus(document.querySelector('#view-container .lang-toggle-row .source-tab.active'));
            return;
        }

        if (action === 'movie-sort') {
            state.movieSort = el.getAttribute('data-sort') || 'popularidad';
            renderVodSection(false);
            Remote.focus(document.querySelector('#view-container [data-action="movie-sort"][data-sort="' + state.movieSort + '"]'));
            return;
        }

        if (action === 'novela-origin') {
            state.novelaOrigin = el.getAttribute('data-origin') || 'Todas';
            rerenderView(false);
            Remote.focus(document.querySelector('#view-container [data-action="novela-origin"][data-origin="' + state.novelaOrigin + '"]'));
            return;
        }

        if (action === 'toggle-adult18-visibility') {
            var pinInp = document.getElementById('cfg-adult18-pin');
            var enteredPin = pinInp ? trimStr(pinInp.value) : '';
            var expectedPin = (state.settings && state.settings.parentalPin) ? String(state.settings.parentalPin) : '0000';
            if (!state.settings.adultSectionVisible && enteredPin !== expectedPin) {
                UI.showToast('PIN parental incorrecto (predeterminado: 0000).');
                return;
            }
            state.settings.adultSectionVisible = !state.settings.adultSectionVisible;
            if (!state.settings.adultSectionVisible) { state.adultPinUnlocked = false; }
            Store.saveSettings(state.settings);
            syncAdultSidebarVisibility();
            UI.renderSettingsView(state.settings, getDeviceInfo(), state.catalog, state.settingsTab, state.resolverStatus, state.diagInfo);
            UI.showToast(state.settings.adultSectionVisible ? 'Seccion +18 habilitada en el menu lateral (protegida por PIN).' : 'Seccion +18 ocultada.');
            return;
        }

        if (action === 'unlock-adult18-pin') {
            var aPinEl = document.getElementById('adult18-pin-input');
            var aPin = aPinEl ? trimStr(aPinEl.value) : '';
            var validPin = (state.settings && state.settings.parentalPin) ? String(state.settings.parentalPin) : '0000';
            if (aPin !== validPin) {
                UI.showToast('PIN incorrecto. Acceso denegado.');
                return;
            }
            state.adultPinUnlocked = true;
            rerenderView(false);
            UI.showToast('Acceso +18 desbloqueado para esta sesion.');
            return;
        }

        if (action === 'lock-adult18') {
            state.adultPinUnlocked = false;
            rerenderView(false);
            UI.showToast('Seccion +18 bloqueada.');
            return;
        }

        if (action === 'set-playback-mode') {
            var newPm = el.getAttribute('data-mode') === 'fluido' ? 'fluido' : 'normal';
            state.settings.playbackMode = newPm;
            Store.saveSettings(state.settings);
            if (typeof Player.setPlaybackMode === 'function') { Player.setPlaybackMode(newPm); }
            UI.renderSettingsView(state.settings, getDeviceInfo(), state.catalog, state.settingsTab, state.resolverStatus, state.diagInfo);
            Remote.focus(document.querySelector('#view-container [data-action="set-playback-mode"][data-mode="' + newPm + '"]'));
            UI.showToast(newPm === 'fluido' ? 'Modo Fluido activado (720p · bajo RAM)' : 'Modo Normal activado');
            return;
        }

        if (action === 'set-preferred-quality') {
            var qVal = el.getAttribute('data-quality') || 'auto';
            state.settings.preferredQuality = (qVal === 'max' || qVal === '720' || qVal === '480') ? qVal : 'auto';
            Store.saveSettings(state.settings);
            Player.setPreferredQuality(state.settings.preferredQuality);
        if (typeof Player.setPlaybackMode === 'function') {
            Player.setPlaybackMode(state.settings.playbackMode || 'normal');
        }
        syncAdultSidebarVisibility();
            UI.showToast('Calidad preferida: ' + (qVal === 'max' ? 'Maxima' : (qVal === 'auto' ? 'Auto' : qVal + 'p')));
            UI.renderSettingsView(state.settings, getDeviceInfo(), state.catalog, 'meta', state.resolverStatus);
            Remote.focus(document.querySelector('#view-container [data-quality="' + state.settings.preferredQuality + '"]') || document.querySelector('#view-container .focusable'));
            return;
        }

        if (action === 'save-meta-epg') {
            state.settings.tmdbApiKey = trimStr(document.getElementById('cfg-tmdb-key').value);
            state.settings.epgUrl = trimStr(document.getElementById('cfg-epg-url').value);
            Store.saveSettings(state.settings);
            Meta.configure(state.settings.tmdbApiKey, state.settings.preferredLang);
            Player.setPreferredLanguage(state.settings.preferredLang);
            refreshBadges();

            if (state.settings.tmdbApiKey) {
                Meta.testKey(state.settings.tmdbApiKey, state.settings.preferredLang, function (msg) {
                    UI.showToast(msg);
                    enrichFeaturedBatch();
                }, function (err) {
                    UI.showToast(err);
                });
            } else {
                UI.showToast('Configuracion guardada.');
            }
            loadConfiguredEPG(false);
            UI.renderSettingsView(state.settings, getDeviceInfo(), state.catalog, 'meta');
            Remote.focusFirstIn(document.getElementById('view-container'));
            return;
        }

        if (action === 'clear-tmdb-cache') {
            Meta.clearCache();
            resetEnrichmentFlags();
            UI.showToast('Cache TMDB eliminada');
            return;
        }

        if (action === 'clear-history') {
            state.favorites = {};
            Store.clearFavorites();
            Store.clearProgress();
            Store.clearHistory();
            UI.showToast('Favoritos e historial borrados');
            return;
        }
    }

    function handleBack() {
        if (Updater && typeof Updater.isModalOpen === 'function' && Updater.isModalOpen()) {
            Updater.postponeUpdate();
            return;
        }
        if (Player.isActive()) {
            Player.handleBack();
            return;
        }
        if (state.currentSection === 'details') {
            var restoreId = state.lastFocusedItemId;
            var prevSec = state.previousSection || 'home';
            state.currentSection = prevSec;
            state.currentDetailItem = null;
            rerenderView(false);
            if (restoreId) {
                Remote.focusByItemId(restoreId);
            }
            return;
        }
        var cur = Remote.getCurrent();
        if (cur && cur.getAttribute('data-zone') !== 'sidebar') {
            Remote.focusSidebar();
            return;
        }
        if (state.currentSection !== 'home') {
            navigateTo('home', true);
            return;
        }

        var now = new Date().getTime();
        if (now - state.exitPromptTime < 2500) {
            try {
                if (typeof window.tizen !== 'undefined' && window.tizen.application) {
                    window.tizen.application.getCurrentApplication().exit();
                }
            } catch (e) {}
        } else {
            state.exitPromptTime = now;
            UI.showToast('Pulsa VOLVER otra vez para salir de TizenStream TV');
        }
    }

    function updateClock() {
        var elClock = document.getElementById('topbar-clock');
        if (!elClock) { return; }
        var d = new Date();
        elClock.textContent = (d.getHours() < 10 ? '0' : '') + d.getHours() + ':' + (d.getMinutes() < 10 ? '0' : '') + d.getMinutes();
    }

    function applyViewportScale() {
        var vp = document.getElementById('tv-viewport');
        if (!vp) { return; }
        var w = window.innerWidth || CFG.CANVAS_WIDTH;
        var h = window.innerHeight || CFG.CANVAS_HEIGHT;
        if (w === CFG.CANVAS_WIDTH && h === CFG.CANVAS_HEIGHT) {
            vp.style.webkitTransform = 'none';
            vp.style.transform = 'none';
            vp.style.left = '0px';
            vp.style.top = '0px';
            return;
        }
        var scale = Math.min(w / CFG.CANVAS_WIDTH, h / CFG.CANVAS_HEIGHT);
        vp.style.left = Math.floor((w - (CFG.CANVAS_WIDTH * scale)) / 2) + 'px';
        vp.style.top = Math.floor((h - (CFG.CANVAS_HEIGHT * scale)) / 2) + 'px';
        vp.style.webkitTransform = 'scale(' + scale + ')';
        vp.style.transform = 'scale(' + scale + ')';
    }

    function bootstrap() {
        state.settings = Store.getSettings();
        state.favorites = Store.getFavorites();

        Meta.configure(state.settings.tmdbApiKey, state.settings.preferredLang);
        EPG.setTimezone(state.settings.timezone || CFG.DEFAULT_TIMEZONE || 'America/Lima');
        Player.setPreferredLanguage(state.settings.preferredLang);
        Player.setPreferredQuality(state.settings.preferredQuality);
        if (typeof Player.setPlaybackMode === 'function') {
            Player.setPlaybackMode(state.settings.playbackMode || 'normal');
        }
        syncAdultSidebarVisibility();
        Player.setResolverUrl(state.settings.resolverUrl);

        applyViewportScale();
        window.addEventListener('resize', applyViewportScale, false);

        var envEl = document.getElementById('env-indicator');
        if (envEl) {
            envEl.textContent = Remote.isTizenDevice() ? 'TIZEN' : 'PC';
        }

        updateClock();
        setInterval(updateClock, 15000);

        Player.init({
            onClose: function () {
                if (state.currentSection === 'details' && state.currentDetailItem) {
                    UI.renderDetailsView(state.currentDetailItem, getRelatedItems(state.currentDetailItem), isFavorite(state.currentDetailItem.id), state.favorites, state.activeSeason, Store.getProgressFor(state.currentDetailItem.id));
                    Remote.focus(document.getElementById('details-play-btn') || document.querySelector('#view-container .focusable'));
                } else {
                    rerenderView(false);
                }
                if (Updater && typeof Updater.onPlaybackEnded === 'function') {
                    Updater.onPlaybackEnded();
                }
            },
            onToggleFavorite: toggleFavorite,
            isFavorite: isFavorite,
            onChannelOffline: function (item) {
                if (item && state.settings.hideOfflineChannels) {
                    UI.showToast('Canal marcado como caido (12h): ' + item.title);
                }
            }
        });

        Remote.init({
            onAction: handleAction,
            onBack: handleBack,
            onMediaKey: function (keyCode) { Player.handleMediaKey(keyCode); },
            onFocusChange: function () { UI.loadVisibleImages(); }
        });

        refreshBadges();

        // En Modo Autonomo o arranque sin PC: restaurar TMDB highlights + ultimo catalogo en cache local al instante
        var savedHl = typeof Store.getTmdbHighlights === 'function' ? Store.getTmdbHighlights() : null;
        if (savedHl && savedHl.ok) {
            state.tmdbHighlights = savedHl;
        }
        var cachedSnap = typeof Store.getCatalogCache === 'function' ? Store.getCatalogCache() : null;
        if (cachedSnap && cachedSnap.items && cachedSnap.items.length > 0) {
            indexCatalog(Parser.buildCatalog(applyParentalFilter(cachedSnap.items), 'Cache Local'));
        } else {
            indexCatalog(Parser.getOfflineFallbackCatalog());
        }
        navigateTo('home', false);

        var savedSyncMeta = (typeof Store.getRemoteSyncMeta === 'function') ? Store.getRemoteSyncMeta() : null;
        if (savedSyncMeta) {
            if (savedSyncMeta.syncedAt) { state.diagInfo.lastSyncAt = savedSyncMeta.syncedAt; }
            if (savedSyncMeta.localTitlesCount) { state.diagInfo.localTitlesCount = savedSyncMeta.localTitlesCount; }
            if (savedSyncMeta.remoteTitlesCount) { state.diagInfo.remoteTitlesCount = savedSyncMeta.remoteTitlesCount; }
            if (typeof savedSyncMeta.newTitlesAdded === 'number') { state.diagInfo.newTitlesAdded = savedSyncMeta.newTitlesAdded; }
        }

        var effBackend = resolveActiveBackendUrl();
        Player.setResolverUrl(effBackend);
        // 1) Priorizar el catalogo incluido en el bundle OTA A/B activo (si existe) para no quedar congelado en el WGT v10.3.1
        var otaBundleCatalog = (window.TizenStream.OtaRuntime && window.TizenStream.OtaRuntime.catalog) ? window.TizenStream.OtaRuntime.catalog : null;
        if (otaBundleCatalog && (otaBundleCatalog.channels || otaBundleCatalog.movies || otaBundleCatalog.series)) {
            var otaIng = ingestCatalogDataObject(otaBundleCatalog, 'ota_bundle_catalog', false);
            if (otaIng.ok && !Player.isActive() && state.currentSection === 'home') { rerenderView(false); }
            runOtaRemoteSync(false);
        } else {
            // Fallback al catalogo autonomo empaquetado en el WGT
            loadAutonomousCatalogJson(CFG.AUTONOMOUS_CATALOG_URL, function (ok) {
                if (ok && !Player.isActive() && state.currentSection === 'home') { rerenderView(false); }
                // Tras arranque instantaneo, lanzar sincronizacion remota automatica contra Render
                runOtaRemoteSync(false);
            }, false);
        }
        startAutoRefreshTimer();

        // Reconexion automatica al backend (Local o Remoto) cada 45s si no esta en modo autonomo forzado
        setInterval(function () {
            if (state.settings && state.settings.operationMode === 'autonomous') { return; }
            var rUrl = resolveActiveBackendUrl();
            if (!rUrl || state.resolverStatus.state === 'online' || Player.isActive()) { return; }
            Player.testResolverHealth(rUrl, function (okMsg) {
                state.resolverStatus = { state: 'online', text: okMsg };
                Player.setResolverUrl(rUrl);
                UI.showToast('Conexion con el servidor backend restaurada.');
                reloadAllSources(false);
            }, function () {});
        }, 45000);

        if (state.settings.epgUrl) {
            loadConfiguredEPG(true);
        }

        if (Updater && typeof Updater.init === 'function') {
            Updater.init({
                manifestUrl: CFG.OTA_MANIFEST_URL || 'https://raw.githubusercontent.com/JansJimenez/Reproductor-tv-Tizen-Samsung/main/version.json',
                isPlaying: function () { return Player.isActive(); },
                onApplyCatalog: function (parsedData) {
                    if (parsedData && (parsedData.channels || parsedData.movies || parsedData.series)) {
                        var rawItems = [];
                        var chs = parsedData.channels || [];
                        var mvs = parsedData.movies || [];
                        var i;
                        for (i = 0; i < chs.length; i++) {
                            if (chs[i] && chs[i].url) {
                                rawItems.push({
                                    id: chs[i].id,
                                    title: chs[i].title,
                                    url: chs[i].url,
                                    mirrors: chs[i].mirrors || [chs[i].url],
                                    logo: chs[i].logo || '',
                                    poster: chs[i].logo || '',
                                    countryCode: chs[i].countryCode || 'INT',
                                    countryName: chs[i].countryName || 'Internacional',
                                    liveCategory: chs[i].liveCategory || 'General',
                                    group: chs[i].countryName || 'TV en Vivo',
                                    type: 'live',
                                    isLive: true
                                });
                            }
                        }
                        for (i = 0; i < mvs.length; i++) {
                            if (mvs[i] && mvs[i].mirrors && mvs[i].mirrors.length) {
                                rawItems.push({
                                    id: mvs[i].id,
                                    title: mvs[i].title,
                                    year: mvs[i].year || '',
                                    poster: mvs[i].poster || '',
                                    backdrop: mvs[i].backdrop || mvs[i].poster || '',
                                    description: mvs[i].description || '',
                                    group: mvs[i].category || 'Cine',
                                    language: mvs[i].language || 'Espanol Latino',
                                    url: mvs[i].mirrors[0].url,
                                    mirrors: [mvs[i].mirrors[0].url],
                                    mirrorObjects: mvs[i].mirrors,
                                    type: 'movies',
                                    isLive: false
                                });
                            }
                        }
                        if (rawItems.length > 0) {
                            indexCatalog(Parser.buildCatalog(applyParentalFilter(rawItems), 'Actualizacion OTA'));
                            if (typeof Store.saveCatalogCache === 'function') {
                                Store.saveCatalogCache(rawItems);
                            }
                            if (!Player.isActive() && state.currentSection !== 'details') {
                                rerenderView(false);
                            }
                        }
                    }
                },
                onModalOpen: function () {
                    Remote.setScope('update');
                    Remote.focus(document.getElementById('update-accept-btn'));
                },
                onModalClose: function () {
                    Remote.setScope('app');
                    Remote.focusFirstIn(document.getElementById('view-container'));
                },
                onStatusChange: function () {
                    if (state.currentSection === 'settings' && !Updater.isModalOpen()) {
                        UI.renderSettingsView(state.settings, getDeviceInfo(), state.catalog, state.settingsTab, state.resolverStatus, state.diagInfo);
                    }
                },
                onToast: UI.showToast
            });
        }

        // Mostrar claramente la version OTA ejecutada en la pantalla principal (sidebar)
        var verBadge = document.getElementById('sidebar-version-txt');
        if (verBadge && window.TizenStream.OtaRuntime && window.TizenStream.OtaRuntime.version) {
            verBadge.textContent = 'OTA ' + window.TizenStream.OtaRuntime.version + ' (' + String(window.TizenStream.OtaRuntime.slot || 'A').toUpperCase() + ')';
        }

        // Confirmar arranque saludable al Bootstrap Loader A/B (resetea watchdog anti-brick)
        if (window.TizenStream.BootstrapLoader && typeof window.TizenStream.BootstrapLoader.confirmBootHealthy === 'function') {
            window.TizenStream.BootstrapLoader.confirmBootHealthy();
        }
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', bootstrap, false);
    } else {
        bootstrap();
    }
})(window);
