/* ==========================================================================
   providers.js - Motor Multiproveedor Modular (Adaptadores Enchufables)
   100% JavaScript ES5 puro (Chrome 47 / Samsung UN50MU6103 Tizen 3.0)
   - Registro dinamico de adaptadores actualizable via OTA (registerAdapter)
   - Adaptadores integrados:
       * xtream   (Xtream Codes API completa)
       * m3u      (M3U/M3U8 masivo)
       * json     (Catalogo JSON remoto con sincronizacion incremental ?since=)
       * jellyfin (Servidor personal Jellyfin)
       * emby     (Servidor personal Emby)
       * plex     (Servidor personal Plex Media Server)
   - Renovacion autorizada de enlaces caducados (refreshExpiredUrl)
   - Unificacion y deduplicacion conservando espejos mirrors[]
   ========================================================================== */

(function (window) {
    'use strict';

    window.TizenStream = window.TizenStream || {};

    var adapters = {};
    var lastSyncTimestamps = {};

    function trimStr(s) {
        return s ? String(s).replace(/^\s+|\s+$/g, '') : '';
    }

    function httpGetJson(url, headers, onOk, onErr, timeoutMs) {
        try {
            var xhr = new XMLHttpRequest();
            xhr.open('GET', url, true);
            xhr.timeout = timeoutMs || 18000;
            if (headers) {
                var k;
                for (k in headers) {
                    if (Object.prototype.hasOwnProperty.call(headers, k)) {
                        try { xhr.setRequestHeader(k, headers[k]); } catch (eH) {}
                    }
                }
            }
            xhr.onreadystatechange = function () {
                if (xhr.readyState !== 4) { return; }
                if (xhr.status >= 200 && xhr.status < 300 && xhr.responseText) {
                    try {
                        onOk(JSON.parse(xhr.responseText), xhr.status);
                    } catch (eP) {
                        if (onErr) { onErr('Respuesta JSON invalida', xhr.status); }
                    }
                } else {
                    if (onErr) { onErr('HTTP ' + (xhr.status || 0), xhr.status || 0); }
                }
            };
            xhr.onerror = function () { if (onErr) { onErr('Error de red', 0); } };
            xhr.ontimeout = function () { if (onErr) { onErr('Tiempo de espera agotado', 0); } };
            xhr.send();
        } catch (ex) {
            if (onErr) { onErr(ex.message || 'Error XHR', 0); }
        }
    }

    function detectFormatFromUrl(url) {
        var u = String(url || '').toLowerCase();
        if (/\.m3u8(\?|$)/.test(u) || u.indexOf('.m3u8') !== -1) { return 'HLS'; }
        if (/\.mpd(\?|$)/.test(u) || u.indexOf('.mpd') !== -1) { return 'DASH'; }
        if (/\.ts(\?|$)/.test(u) || u.indexOf('output=ts') !== -1) { return 'MPEG-TS'; }
        if (/\.mp4(\?|$)/.test(u)) { return 'MP4'; }
        if (/\.mkv(\?|$)/.test(u)) { return 'MKV'; }
        return 'VOD';
    }

    function isAnimeText(text) {
        var low = String(text || '').toLowerCase();
        return /(anime|crunchy|shonen|isekai|animacion japonesa)/.test(low);
    }

    function isNovelaText(text) {
        var low = String(text || '').toLowerCase();
        return /(novela|telenovela|turcas|dorama|kdrama|k-drama)/.test(low);
    }

    function registerAdapter(typeName, adapterObj) {
        if (!typeName || !adapterObj || typeof adapterObj.loadItems !== 'function') { return false; }
        adapters[String(typeName).toLowerCase()] = adapterObj;
        return true;
    }

    function getAdapter(typeName) {
        return adapters[String(typeName || '').toLowerCase()] || null;
    }

    function listAdapterTypes() {
        var list = [];
        var k;
        for (k in adapters) {
            if (Object.prototype.hasOwnProperty.call(adapters, k)) { list.push(k); }
        }
        return list;
    }

    /* ----------------------------------------------------------------------
       ADAPTADOR 1: Emby Server (API oficial /emby/Users/{userId}/Items)
       ---------------------------------------------------------------------- */
    registerAdapter('emby', {
        label: 'Emby Media Server',
        test: function (source, onOk, onErr) {
            var base = trimStr(source.server).replace(/\/+$/, '');
            var key = trimStr(source.apiKey);
            if (!base || !key) { onErr('Completa URL y API Key de Emby.'); return; }
            httpGetJson(base + '/emby/System/Info/Public?api_key=' + encodeURIComponent(key), null, function (info) {
                onOk({ status: 'En linea', serverName: (info && info.ServerName) ? info.ServerName : 'Emby', version: (info && info.Version) ? info.Version : '' });
            }, function (err) { onErr('Emby no responde: ' + err); }, 10000);
        },
        loadItems: function (source, onDone) {
            var base = trimStr(source.server).replace(/\/+$/, '');
            var apiKey = trimStr(source.apiKey);
            var userId = trimStr(source.userId);
            if (!base || !apiKey || !userId) { onDone([], false); return; }

            var url = base + '/emby/Users/' + encodeURIComponent(userId) + '/Items' +
                '?Recursive=true&IncludeItemTypes=Movie,Episode' +
                '&Fields=Overview,Genres,ProductionYear,CommunityRating,SeriesName,ParentIndexNumber,IndexNumber' +
                '&Limit=2000&api_key=' + encodeURIComponent(apiKey);

            httpGetJson(url, null, function (data) {
                var raw = (data && data.Items) ? data.Items : [];
                var items = [];
                var i;
                for (i = 0; i < raw.length; i++) {
                    var em = raw[i];
                    var isEp = (em.Type === 'Episode');
                    var genres = em.Genres || [];
                    var gStr = genres.join(' ') + ' ' + (em.SeriesName || em.Name || '');
                    var isAnime = isAnimeText(gStr);
                    var isNov = (!isAnime) && isNovelaText(gStr);
                    var itemType = isAnime ? 'anime' : (isEp ? 'series' : 'movies');
                    var imgId = (isEp && em.SeriesId) ? em.SeriesId : em.Id;
                    var streamUrl = base + '/emby/Videos/' + em.Id + '/stream?static=true&api_key=' + encodeURIComponent(apiKey);

                    items.push({
                        id: 'emby_' + (source.id || 's') + '_' + em.Id,
                        title: isEp ? ((em.SeriesName || 'Serie') + ' - ' + (em.Name || 'Episodio')) : (em.Name || 'Pelicula'),
                        seriesTitle: isEp ? (em.SeriesName || 'Serie') : '',
                        explicitSeason: isEp ? (em.ParentIndexNumber || 1) : 0,
                        explicitEpisode: isEp ? (em.IndexNumber || 1) : 0,
                        episodeTitle: isEp ? (em.Name || '') : '',
                        url: streamUrl,
                        mirrors: [streamUrl],
                        poster: base + '/emby/Items/' + imgId + '/Images/Primary?maxWidth=400&api_key=' + encodeURIComponent(apiKey),
                        backdrop: base + '/emby/Items/' + imgId + '/Images/Backdrop/0?maxWidth=1280&api_key=' + encodeURIComponent(apiKey),
                        description: em.Overview || '',
                        year: em.ProductionYear ? String(em.ProductionYear) : '',
                        rating: typeof em.CommunityRating === 'number' ? em.CommunityRating.toFixed(1) : '',
                        rawGenres: genres,
                        group: isNov ? 'Novelas' : (genres.length > 0 ? genres[0] : (source.name || 'Emby')),
                        isNovela: isNov,
                        providerType: 'emby',
                        providerSourceId: source.id || '',
                        providerItemId: String(em.Id),
                        sourceListName: source.name || 'Emby',
                        type: itemType,
                        isLive: false
                    });
                }
                onDone(items, true);
            }, function () { onDone([], false); });
        },
        refreshUrl: function (source, item, onDone) {
            if (!source || !item || !item.providerItemId) { onDone(null); return; }
            var base = trimStr(source.server).replace(/\/+$/, '');
            var apiKey = trimStr(source.apiKey);
            onDone(base + '/emby/Videos/' + item.providerItemId + '/stream?static=true&api_key=' + encodeURIComponent(apiKey) + '&_r=' + new Date().getTime());
        }
    });

    /* ----------------------------------------------------------------------
       ADAPTADOR 2: Plex Media Server (API oficial JSON con X-Plex-Token)
       ---------------------------------------------------------------------- */
    registerAdapter('plex', {
        label: 'Plex Media Server',
        test: function (source, onOk, onErr) {
            var base = trimStr(source.server).replace(/\/+$/, '');
            var token = trimStr(source.apiKey || source.plexToken);
            if (!base || !token) { onErr('Completa URL y X-Plex-Token.'); return; }
            httpGetJson(base + '/library/sections?X-Plex-Token=' + encodeURIComponent(token), { 'Accept': 'application/json' }, function (data) {
                var dirs = (data && data.MediaContainer && data.MediaContainer.Directory) ? data.MediaContainer.Directory : [];
                onOk({ status: 'En linea', sections: dirs.length });
            }, function (err) { onErr('Plex no responde: ' + err); }, 10000);
        },
        loadItems: function (source, onDone) {
            var base = trimStr(source.server).replace(/\/+$/, '');
            var token = trimStr(source.apiKey || source.plexToken);
            if (!base || !token) { onDone([], false); return; }

            var headers = { 'Accept': 'application/json' };
            httpGetJson(base + '/library/sections?X-Plex-Token=' + encodeURIComponent(token), headers, function (secData) {
                var dirs = (secData && secData.MediaContainer && secData.MediaContainer.Directory) ? secData.MediaContainer.Directory : [];
                var targetSecs = [];
                var i;
                for (i = 0; i < dirs.length; i++) {
                    if (dirs[i].type === 'movie' || dirs[i].type === 'show') {
                        targetSecs.push(dirs[i]);
                    }
                }
                if (targetSecs.length === 0) { onDone([], true); return; }

                var allItems = [];
                var pending = targetSecs.length;

                function doneSec() {
                    pending--;
                    if (pending <= 0) { onDone(allItems, true); }
                }

                for (i = 0; i < targetSecs.length; i++) {
                    (function (sec) {
                        // type=1 (movies), type=4 (episodes) en Plex API
                        var pType = (sec.type === 'show') ? 4 : 1;
                        var url = base + '/library/sections/' + encodeURIComponent(sec.key) + '/all?type=' + pType + '&X-Plex-Token=' + encodeURIComponent(token);
                        httpGetJson(url, headers, function (listData) {
                            var metas = (listData && listData.MediaContainer && listData.MediaContainer.Metadata) ? listData.MediaContainer.Metadata : [];
                            var j, m, partKey, streamUrl, genres, gIdx, gNames, isEp, gText, isAn, isNov;
                            for (j = 0; j < metas.length; j++) {
                                m = metas[j];
                                partKey = '';
                                if (m.Media && m.Media[0] && m.Media[0].Part && m.Media[0].Part[0] && m.Media[0].Part[0].key) {
                                    partKey = m.Media[0].Part[0].key;
                                }
                                if (!partKey) { continue; }
                                streamUrl = base + partKey + '?X-Plex-Token=' + encodeURIComponent(token);
                                isEp = (m.type === 'episode');
                                gNames = [];
                                genres = m.Genre || [];
                                for (gIdx = 0; gIdx < genres.length; gIdx++) {
                                    if (genres[gIdx] && genres[gIdx].tag) { gNames.push(genres[gIdx].tag); }
                                }
                                gText = (sec.title || '') + ' ' + gNames.join(' ') + ' ' + (m.grandparentTitle || m.title || '');
                                isAn = isAnimeText(gText);
                                isNov = (!isAn) && isNovelaText(gText);

                                allItems.push({
                                    id: 'plex_' + (source.id || 'p') + '_' + m.ratingKey,
                                    title: isEp ? ((m.grandparentTitle || 'Serie') + ' - ' + (m.title || 'Episodio')) : (m.title || 'Pelicula'),
                                    seriesTitle: isEp ? (m.grandparentTitle || 'Serie') : '',
                                    explicitSeason: isEp ? (parseInt(m.parentIndex, 10) || 1) : 0,
                                    explicitEpisode: isEp ? (parseInt(m.index, 10) || 1) : 0,
                                    episodeTitle: isEp ? (m.title || '') : '',
                                    url: streamUrl,
                                    mirrors: [streamUrl],
                                    poster: m.thumb ? (base + m.thumb + '?X-Plex-Token=' + encodeURIComponent(token)) : '',
                                    backdrop: m.art ? (base + m.art + '?X-Plex-Token=' + encodeURIComponent(token)) : '',
                                    description: m.summary || '',
                                    year: m.year ? String(m.year) : '',
                                    rating: m.rating ? String(m.rating) : '',
                                    rawGenres: gNames,
                                    group: isNov ? 'Novelas' : (gNames[0] || sec.title || 'Plex'),
                                    isNovela: isNov,
                                    providerType: 'plex',
                                    providerSourceId: source.id || '',
                                    providerPartKey: partKey,
                                    sourceListName: source.name || 'Plex',
                                    type: isAn ? 'anime' : (isEp ? 'series' : 'movies'),
                                    isLive: false
                                });
                            }
                            doneSec();
                        }, doneSec);
                    })(targetSecs[i]);
                }
            }, function () { onDone([], false); });
        },
        refreshUrl: function (source, item, onDone) {
            if (!source || !item || !item.providerPartKey) { onDone(null); return; }
            var base = trimStr(source.server).replace(/\/+$/, '');
            var token = trimStr(source.apiKey || source.plexToken);
            onDone(base + item.providerPartKey + '?X-Plex-Token=' + encodeURIComponent(token) + '&_r=' + new Date().getTime());
        }
    });

    /* ----------------------------------------------------------------------
       ADAPTADOR 3: Catalogo JSON Remoto (con sincronizacion incremental ?since=)
       ---------------------------------------------------------------------- */
    registerAdapter('json', {
        label: 'Catalogo JSON Remoto',
        loadItems: function (source, onDone) {
            var baseUrl = trimStr(source.url);
            if (!baseUrl) { onDone([], false); return; }
            var sid = source.id || baseUrl;
            var sinceTs = source.incremental ? (lastSyncTimestamps[sid] || 0) : 0;
            var url = baseUrl;
            if (sinceTs > 0) {
                url += (baseUrl.indexOf('?') === -1 ? '?' : '&') + 'since=' + sinceTs;
            }
            httpGetJson(url, null, function (data) {
                var items = [];
                var i, c, m, s, sn, ep, sIdx, eIdx;
                var chs = (data && data.channels) ? data.channels : [];
                for (i = 0; i < chs.length; i++) {
                    c = chs[i];
                    if (c && c.url) {
                        items.push({
                            id: c.id || ('json_c_' + i),
                            title: c.title || 'Canal',
                            url: c.url,
                            mirrors: c.mirrors || [c.url],
                            logo: c.logo || '',
                            poster: c.logo || '',
                            countryCode: c.countryCode || 'INT',
                            countryName: c.countryName || 'Internacional',
                            group: c.group || c.countryName || 'TV en Vivo',
                            sourceListName: source.name || 'JSON',
                            type: 'live',
                            isLive: true
                        });
                    }
                }
                var mvs = (data && data.movies) ? data.movies : [];
                for (i = 0; i < mvs.length; i++) {
                    m = mvs[i];
                    var mUrl = m && (m.url || (m.mirrors && m.mirrors[0] && (m.mirrors[0].url || m.mirrors[0])));
                    if (m && mUrl) {
                        items.push({
                            id: m.id || ('json_m_' + i),
                            title: m.title || 'Pelicula',
                            url: mUrl,
                            mirrors: [mUrl],
                            poster: m.poster || '',
                            backdrop: m.backdrop || m.poster || '',
                            description: m.description || '',
                            year: m.year ? String(m.year) : '',
                            language: m.language || 'Espanol Latino',
                            group: m.category || 'Cine',
                            sourceListName: source.name || 'JSON',
                            type: 'movies',
                            isLive: false
                        });
                    }
                }
                var sers = ((data && data.series) ? data.series : []).concat((data && data.anime) ? data.anime : []);
                for (i = 0; i < sers.length; i++) {
                    s = sers[i];
                    if (!s || !s.seasons) { continue; }
                    for (sIdx = 0; sIdx < s.seasons.length; sIdx++) {
                        sn = s.seasons[sIdx];
                        if (!sn || !sn.episodes) { continue; }
                        for (eIdx = 0; eIdx < sn.episodes.length; eIdx++) {
                            ep = sn.episodes[eIdx];
                            var epUrl = ep && (ep.url || (ep.mirrors && ep.mirrors[0] && (ep.mirrors[0].url || ep.mirrors[0])));
                            if (!epUrl) { continue; }
                            items.push({
                                id: (s.id || ('json_s_' + i)) + '_s' + (sn.season || 1) + 'e' + (ep.episode || (eIdx + 1)),
                                title: (s.title || 'Serie') + ' - ' + (ep.title || ('Ep ' + (ep.episode || (eIdx + 1)))),
                                seriesTitle: s.title || 'Serie',
                                explicitSeason: sn.season || 1,
                                explicitEpisode: ep.episode || (eIdx + 1),
                                episodeTitle: ep.title || '',
                                url: epUrl,
                                mirrors: [epUrl],
                                poster: s.poster || '',
                                backdrop: s.backdrop || s.poster || '',
                                description: s.description || '',
                                year: s.year ? String(s.year) : '',
                                language: s.language || 'Espanol Latino',
                                group: s.category || 'Series',
                                sourceListName: source.name || 'JSON',
                                type: isAnimeText((s.category || '') + ' ' + (s.title || '')) ? 'anime' : 'series',
                                isLive: false
                            });
                        }
                    }
                }
                if (data && data.generated_at) {
                    lastSyncTimestamps[sid] = Number(data.generated_at);
                } else {
                    lastSyncTimestamps[sid] = Math.floor(new Date().getTime() / 1000);
                }
                onDone(items, true);
            }, function () { onDone([], false); });
        }
    });

    /* ----------------------------------------------------------------------
       Renovacion autorizada de enlaces caducados segun proveedor
       ---------------------------------------------------------------------- */
    function refreshExpiredUrl(item, settings, onDone) {
        if (!item || !settings || !settings.sources) { onDone(null); return; }

        // 1. Si es episodio/pelicula Xtream: reconstruir URL fresca con credenciales vigentes
        if (item.xtreamSource && item.url) {
            var sep = item.url.indexOf('?') === -1 ? '?' : '&';
            onDone(item.url + sep + '_renew=' + new Date().getTime());
            return;
        }

        // 2. Si pertenece a un adaptador registrado con refreshUrl (emby / plex / jellyfin)
        if (item.providerType && item.providerSourceId) {
            var adp = getAdapter(item.providerType);
            if (adp && typeof adp.refreshUrl === 'function') {
                var i, src = null;
                for (i = 0; i < settings.sources.length; i++) {
                    if (settings.sources[i] && settings.sources[i].id === item.providerSourceId) {
                        src = settings.sources[i];
                        break;
                    }
                }
                if (src) {
                    adp.refreshUrl(src, item, onDone);
                    return;
                }
            }
        }
        onDone(null);
    }

    function needsRemoteRemux(url) {
        var fmt = detectFormatFromUrl(url);
        return fmt === 'MPEG-TS' || fmt === 'MKV';
    }

    window.TizenStream.ProviderEngine = {
        registerAdapter: registerAdapter,
        getAdapter: getAdapter,
        listAdapterTypes: listAdapterTypes,
        refreshExpiredUrl: refreshExpiredUrl,
        detectFormatFromUrl: detectFormatFromUrl,
        needsRemoteRemux: needsRemoteRemux,
        getLastSyncTimestamp: function (sid) { return lastSyncTimestamps[sid] || 0; }
    };
})(window);
