/* ==========================================================================
   metadata.js - Enriquecimiento TMDB API v3 + Generador de Tarjetas Elegantes
   Usa cache en TizenStream.Storage (localStorage) y XMLHttpRequest en ES5 puro.
   Sin API Key genera SVG con iniciales y gradientes obsidiana/carmesi consistentes.
   100% compatible con Tizen 3.0 / Chrome 47.
   ========================================================================== */

(function (window) {
    'use strict';

    window.TizenStream = window.TizenStream || {};

    var TMDB_BASE = 'https://api.themoviedb.org/3';
    var IMG_POSTER = 'https://image.tmdb.org/t/p/w500';
    var IMG_BACKDROP = 'https://image.tmdb.org/t/p/w1280';

    var config = {
        apiKey: '',
        language: 'es-MX',
        backendUrl: '',
        backendTmdbEnabled: false
    };

    function useBackendProxy() {
        return !!(config.backendTmdbEnabled && config.backendUrl);
    }

    function canQueryTmdb() {
        return useBackendProxy() || !!config.apiKey;
    }

    var memoryCache = {};
    var discoverCache = {};
    var inFlight = {};
    var activeDiscoverXhr = null;

    var TMDB_GENRE_NAMES = {
        28: 'Accion', 12: 'Aventura', 16: 'Animacion', 35: 'Comedia',
        80: 'Crimen', 99: 'Documental', 18: 'Drama', 10751: 'Familiar',
        14: 'Fantasia', 36: 'Historia', 27: 'Terror', 10402: 'Musica',
        9648: 'Misterio', 10749: 'Romance', 878: 'Ciencia Ficcion',
        53: 'Suspenso', 10752: 'Belica', 37: 'Western',
        10759: 'Accion', 10765: 'Ciencia Ficcion'
    };

    function trimStr(str) {
        if (!str) {
            return '';
        }
        return String(str).replace(/^\s+|\s+$/g, '');
    }

    function escapeSvg(text) {
        return String(text || '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    // Genera tarjeta SVG elegante (aspecto poster o 16:9) con iniciales y gradiente oscuro
    function createPlaceholder(title, type, tag) {
        var isPoster = (type === 'movies' || type === 'anime');
        var w = isPoster ? 300 : 400;
        var h = isPoster ? 450 : 240;
        var g1 = '#1C2230';
        var g2 = '#0B0D12';
        var accent = '#E50914';
        var label = tag || (type === 'live' ? 'TV EN VIVO' : (type === 'anime' ? 'ANIME' : (type === 'series' ? 'SERIE' : 'VOD')));

        if (type === 'series') {
            g1 = '#1A2433';
            accent = '#E50914';
        } else if (type === 'anime') {
            g1 = '#25182B';
            accent = '#E50914';
        } else if (type === 'movies') {
            g1 = '#1E1A26';
            accent = '#E50914';
        }

        var clean = trimStr(title || 'TizenStream');
        var words = clean.replace(/[^a-zA-Z0-9\s]/g, '').split(/\s+/);
        var initials = '';
        if (words.length >= 2 && words[0] && words[1]) {
            initials = (words[0].charAt(0) + words[1].charAt(0)).toUpperCase();
        } else {
            initials = clean.replace(/[^a-zA-Z0-9]/g, '').substring(0, 2).toUpperCase() || 'TS';
        }

        var shortTitle = clean.substring(0, isPoster ? 18 : 22);
        var cx = Math.floor(w / 2);
        var cy = isPoster ? 185 : 92;
        var r = isPoster ? 52 : 42;
        var titleY = isPoster ? 295 : 172;
        var tagY = isPoster ? 330 : 204;

        var svg =
            '<svg xmlns="http://www.w3.org/2000/svg" width="' + w + '" height="' + h + '" viewBox="0 0 ' + w + ' ' + h + '">' +
            '<defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">' +
            '<stop offset="0%" stop-color="' + g1 + '"/>' +
            '<stop offset="100%" stop-color="' + g2 + '"/>' +
            '</linearGradient></defs>' +
            '<rect width="' + w + '" height="' + h + '" fill="url(#bg)"/>' +
            '<circle cx="' + cx + '" cy="' + cy + '" r="' + r + '" fill="' + accent + '" fill-opacity="0.18" stroke="' + accent + '" stroke-width="2.5"/>' +
            '<text x="' + cx + '" y="' + (cy + 13) + '" fill="#FFFFFF" font-family="Helvetica, Arial, sans-serif" font-size="34" font-weight="bold" text-anchor="middle">' + escapeSvg(initials) + '</text>' +
            '<text x="' + cx + '" y="' + titleY + '" fill="#E2E8F0" font-family="Helvetica, Arial, sans-serif" font-size="19" font-weight="bold" text-anchor="middle">' + escapeSvg(shortTitle) + '</text>' +
            '<text x="' + cx + '" y="' + tagY + '" fill="#64748B" font-family="Helvetica, Arial, sans-serif" font-size="13" font-weight="bold" letter-spacing="1.5" text-anchor="middle">' + escapeSvg(label) + '</text>' +
            '</svg>';

        return 'data:image/svg+xml;charset=UTF-8,' + encodeURIComponent(svg);
    }

    function xhrJson(url, onOk, onErr) {
        var xhr = new XMLHttpRequest();
        xhr.open('GET', url, true);
        xhr.timeout = 10000;
        xhr.onreadystatechange = function () {
            if (xhr.readyState === 4) {
                if (xhr.status >= 200 && xhr.status < 300) {
                    try {
                        onOk(JSON.parse(xhr.responseText));
                    } catch (e) {
                        onErr('JSON invalido');
                    }
                } else {
                    onErr('HTTP ' + xhr.status);
                }
            }
        };
        xhr.ontimeout = function () { onErr('Timeout'); };
        xhr.onerror = function () { onErr('Error de red'); };
        try { xhr.send(null); } catch (e) { onErr(e.message); }
        return xhr;
    }

    function abortActiveDiscover() {
        if (activeDiscoverXhr) {
            try { activeDiscoverXhr.abort(); } catch (e) {}
            activeDiscoverXhr = null;
        }
    }

    function cleanSearchTitle(raw) {
        var s = String(raw || '');
        var ym = s.match(/[\(\[](19\d{2}|20\d{2})[\)\]]/);
        var year = ym ? ym[1] : '';
        var q = s
            .replace(/\[[^\]]*\]/g, ' ')
            .replace(/\((?:19\d{2}|20\d{2}|HD|FHD|4K|LATINO|ESP|SUB|DUAL)\)/gi, ' ')
            .replace(/\b(?:S\d{1,2}\s*E\d{1,2}|T\d{1,2}\s*E\d{1,2}|\d{1,2}x\d{1,2}|Temporada\s*\d+|Cap(?:itulo)?\.?\s*\d+)\b.*$/i, ' ')
            .replace(/\b(?:1080p|720p|4K|HD|FHD|LATINO|SUBTITULADO)\b/gi, ' ')
            .replace(/[-|:_]+/g, ' ')
            .replace(/\s+/g, ' ');
        return {
            query: trimStr(q) || trimStr(s),
            year: year
        };
    }

    function applyMeta(item, meta) {
        if (!item || !meta) { return; }
        item.tmdbEnriched = true;
        if (meta.poster) { item.poster = meta.poster; }
        if (meta.backdrop) { item.backdrop = meta.backdrop; }
        if (meta.overview) { item.description = meta.overview; }
        if (meta.year) { item.year = meta.year; }
        if (meta.rating) { item.rating = meta.rating; }
        if (meta.runtime) { item.runtime = meta.runtime; }
        if (meta.trailerUrl) { item.trailerUrl = meta.trailerUrl; }
        if (meta.genres && meta.genres.length) { item.genres = meta.genres; }
        if (meta.cast && meta.cast.length) { item.cast = meta.cast; }
    }

    function extractTrailerUrl(detailObj) {
        var vids = (detailObj && detailObj.videos && detailObj.videos.results) ? detailObj.videos.results : [];
        var i;
        for (i = 0; i < vids.length; i++) {
            if (vids[i] && vids[i].site === 'YouTube' && vids[i].key && (vids[i].type === 'Trailer' || vids[i].type === 'Teaser')) {
                return 'https://www.youtube.com/watch?v=' + vids[i].key;
            }
        }
        return '';
    }

    function fetchDetail(mediaType, tmdbId, basic, onDone) {
        var url = useBackendProxy()
            ? (config.backendUrl + '/api/tmdb/detail?media_type=' + encodeURIComponent(mediaType) +
               '&tmdb_id=' + encodeURIComponent(String(tmdbId)) +
               '&lang=' + encodeURIComponent(config.language))
            : (TMDB_BASE + '/' + mediaType + '/' + tmdbId +
               '?api_key=' + encodeURIComponent(config.apiKey) +
               '&language=' + encodeURIComponent(config.language) +
               '&append_to_response=credits,videos');

        xhrJson(url, function (d) {
            var genres = [];
            var cast = [];
            var i;
            if (d && d.genres) {
                for (i = 0; i < d.genres.length && i < 4; i++) {
                    if (d.genres[i] && d.genres[i].name) { genres.push(d.genres[i].name); }
                }
            }
            if (d && d.credits && d.credits.cast) {
                for (i = 0; i < d.credits.cast.length && i < 6; i++) {
                    if (d.credits.cast[i] && d.credits.cast[i].name) { cast.push(d.credits.cast[i].name); }
                }
            }
            var dt = (d && (d.release_date || d.first_air_date)) || (basic && (basic.release_date || basic.first_air_date)) || '';
            var vote = (d && typeof d.vote_average === 'number') ? d.vote_average :
                       (basic && typeof basic.vote_average === 'number' ? basic.vote_average : 0);
            var rt = (d && typeof d.runtime === 'number' && d.runtime > 0) ? d.runtime :
                     (d && d.episode_run_time && d.episode_run_time.length ? d.episode_run_time[0] : 0);

            onDone({
                poster: (d && d.poster_path) ? (IMG_POSTER + d.poster_path) : (basic && basic.poster_path ? IMG_POSTER + basic.poster_path : ''),
                backdrop: (d && d.backdrop_path) ? (IMG_BACKDROP + d.backdrop_path) : (basic && basic.backdrop_path ? IMG_BACKDROP + basic.backdrop_path : ''),
                overview: trimStr((d && d.overview) || (basic && basic.overview) || ''),
                year: dt ? dt.substring(0, 4) : '',
                rating: vote > 0 ? vote.toFixed(1) : '',
                runtime: rt || 0,
                trailerUrl: extractTrailerUrl(d),
                genres: genres,
                cast: cast
            });
        }, function () {
            var dt = (basic && (basic.release_date || basic.first_air_date)) || '';
            var vote = (basic && typeof basic.vote_average === 'number') ? basic.vote_average : 0;
            onDone({
                poster: basic && basic.poster_path ? (IMG_POSTER + basic.poster_path) : '',
                backdrop: basic && basic.backdrop_path ? (IMG_BACKDROP + basic.backdrop_path) : '',
                overview: trimStr((basic && basic.overview) || ''),
                year: dt ? dt.substring(0, 4) : '',
                rating: vote > 0 ? vote.toFixed(1) : '',
                genres: [],
                cast: []
            });
        });
    }

    function enrichItem(item, onDone) {
        if (!item || item.isLive || !canQueryTmdb()) {
            if (onDone) { onDone(false, item); }
            return;
        }
        var mediaType = (item.type === 'movies') ? 'movie' : 'tv';
        var parsed = cleanSearchTitle(item.seriesTitle || item.title);
        if (!parsed.query) {
            if (onDone) { onDone(false, item); }
            return;
        }
        var key = config.language + '|' + mediaType + '|' + parsed.query.toLowerCase();

        if (Object.prototype.hasOwnProperty.call(memoryCache, key)) {
            if (memoryCache[key]) {
                applyMeta(item, memoryCache[key]);
                if (onDone) { onDone(true, item); }
            } else if (onDone) {
                onDone(false, item);
            }
            return;
        }

        if (inFlight[key]) {
            inFlight[key].push(function (meta) {
                if (meta) { applyMeta(item, meta); }
                if (onDone) { onDone(!!meta, item); }
            });
            return;
        }

        inFlight[key] = [function (meta) {
            if (meta) { applyMeta(item, meta); }
            if (onDone) { onDone(!!meta, item); }
        }];

        function resolveAll(meta) {
            var list = inFlight[key] || [];
            delete inFlight[key];
            var i;
            for (i = 0; i < list.length; i++) {
                list[i](meta);
            }
        }

        var searchUrl = useBackendProxy()
            ? (config.backendUrl + '/api/tmdb/search?media_type=' + encodeURIComponent(mediaType) +
               '&lang=' + encodeURIComponent(config.language) +
               '&query=' + encodeURIComponent(parsed.query) +
               (parsed.year && mediaType === 'movie' ? ('&year=' + encodeURIComponent(parsed.year)) : ''))
            : (TMDB_BASE + '/search/' + mediaType +
               '?api_key=' + encodeURIComponent(config.apiKey) +
               '&language=' + encodeURIComponent(config.language) +
               '&query=' + encodeURIComponent(parsed.query) +
               (parsed.year && mediaType === 'movie' ? ('&year=' + encodeURIComponent(parsed.year)) : ''));

        xhrJson(searchUrl, function (data) {
            if (!data || !data.results || data.results.length === 0) {
                memoryCache[key] = null;
                window.TizenStream.Storage.saveTmdbCache(memoryCache);
                resolveAll(null);
                return;
            }
            fetchDetail(mediaType, data.results[0].id, data.results[0], function (meta) {
                memoryCache[key] = meta;
                window.TizenStream.Storage.saveTmdbCache(memoryCache);
                resolveAll(meta);
            });
        }, function () {
            resolveAll(null);
        });
    }

    function enrichBatch(items, limit, onDone) {
        if (!canQueryTmdb() || !items || items.length === 0) {
            if (onDone) { onDone(0); }
            return;
        }
        var queue = [];
        var i;
        var cap = Math.min(items.length, limit || 12);
        for (i = 0; i < items.length && queue.length < cap; i++) {
            if (items[i] && !items[i].isLive && !items[i].tmdbEnriched) {
                queue.push(items[i]);
            }
        }
        if (queue.length === 0) {
            if (onDone) { onDone(0); }
            return;
        }

        var idx = 0;
        var updated = 0;
        function step() {
            if (idx >= queue.length) {
                if (onDone) { onDone(updated); }
                return;
            }
            var cur = queue[idx++];
            enrichItem(cur, function (ok) {
                if (ok) { updated++; }
                setTimeout(step, 110);
            });
        }
        step();
    }

    function testKey(apiKey, lang, onOk, onErr) {
        var clean = trimStr(apiKey);
        if (!clean) {
            onErr('Ingresa tu TMDB API Key v3.');
            return;
        }
        xhrJson(TMDB_BASE + '/configuration?api_key=' + encodeURIComponent(clean), function (data) {
            if (data && data.images) {
                onOk('TMDB conectado correctamente (' + (lang || 'es-MX') + ').');
            } else {
                onErr('Respuesta invalida de TMDB.');
            }
        }, function (e) {
            onErr('TMDB API Key invalida (' + e + ').');
        });
    }

    function mapGenreIds(ids) {
        var out = [];
        var i;
        if (!ids || !ids.length) { return out; }
        for (i = 0; i < ids.length && out.length < 3; i++) {
            var name = TMDB_GENRE_NAMES[ids[i]];
            if (name && out.indexOf(name) === -1) { out.push(name); }
        }
        return out;
    }

    function buildTmdbCatalogItem(raw, mediaType, forceAnime) {
        var isTv = (mediaType === 'tv');
        var itemType = forceAnime ? 'anime' : (isTv ? 'series' : 'movies');
        var title = trimStr(raw.title || raw.name || 'Sin Titulo');
        var dt = raw.release_date || raw.first_air_date || '';
        var genres = mapGenreIds(raw.genre_ids);
        if (genres.length === 0) { genres = ['Estrenos']; }
        var prefLangLabel = (config.language === 'es-ES') ? 'Espana' : 'Latino';

        return {
            id: 'tmdb_' + itemType + '_' + raw.id,
            tmdbId: raw.id,
            tmdbEnriched: true,
            isTmdbItem: true,
            isPlayable: false,
            catalogOnly: true,
            playableSourceLabel: 'Solo catalogo (TMDB)',
            isShowGroup: isTv,
            type: itemType,
            isLive: false,
            title: title,
            seriesTitle: isTv ? title : '',
            year: dt ? dt.substring(0, 4) : '',
            rating: (typeof raw.vote_average === 'number' && raw.vote_average > 0) ? raw.vote_average.toFixed(1) : '',
            poster: raw.poster_path ? (IMG_POSTER + raw.poster_path) : '',
            backdrop: raw.backdrop_path ? (IMG_BACKDROP + raw.backdrop_path) : '',
            placeholder: createPlaceholder(title, itemType, isTv ? (forceAnime ? 'ANIME' : 'SERIE') : 'CATALOGO'),
            description: trimStr(raw.overview) || 'Ficha informativa desde TMDB.',
            group: genres[0] || 'TMDB',
            genres: genres,
            vodLanguages: [prefLangLabel],
            sourceListName: 'TMDB',
            format: 'CATALOGO',
            url: '',
            mirrors: [],
            mirrorObjects: [],
            cast: [],
            seasons: isTv ? {} : null,
            seasonNumbers: isTv ? [1] : null,
            episodesCount: 0
        };
    }

    // Descubre Peliculas, Series o Anime modernos (Tendencias, Estrenos, Popularidad, Generos)
    // Prioriza el proxy protegido del backend (/api/tmdb/discover) para no exponer claves API
    function fetchDiscoverCatalog(sectionType, tabId, page, onSuccess, onError) {
        if (!canQueryTmdb()) {
            if (onError) { onError('NO_API_KEY'); }
            return;
        }
        var p = page || 1;
        var forceAnime = (sectionType === 'anime');
        var mediaType = (sectionType === 'movies') ? 'movie' : 'tv';
        var cacheKey = (useBackendProxy() ? 'bk|' : 'dir|') + config.language + '|' + sectionType + '|' + tabId + '|' + p;

        if (discoverCache[cacheKey]) {
            onSuccess(discoverCache[cacheKey]);
            return;
        }

        var regionCode = (window.TizenStream.Config && window.TizenStream.Config.TMDB_REGION) || 'PE';
        var url = '';
        if (useBackendProxy()) {
            url = config.backendUrl + '/api/tmdb/discover' +
                '?section=' + encodeURIComponent(sectionType) +
                '&tab=' + encodeURIComponent(tabId || 'trending') +
                '&page=' + p +
                '&lang=' + encodeURIComponent(config.language) +
                '&region=' + encodeURIComponent(regionCode);
        } else if (forceAnime) {
            var animeGenres = '16';
            if (tabId && tabId !== 'trending' && tabId !== 'now_playing' && tabId !== 'popular' && tabId !== '16') {
                var tvMapA = { '28': '10759', '878': '10765', '27': '9648', '53': '80' };
                animeGenres = '16,' + (tvMapA[tabId] || tabId);
            }
            var aSort = (tabId === 'now_playing') ? 'first_air_date.desc' : 'popularity.desc';
            url = TMDB_BASE + '/discover/tv?api_key=' + encodeURIComponent(config.apiKey) +
                '&language=' + encodeURIComponent(config.language) +
                '&sort_by=' + aSort + '&with_genres=' + encodeURIComponent(animeGenres) +
                '&with_original_language=ja&page=' + p;
        } else if (tabId === 'trending') {
            url = TMDB_BASE + '/trending/' + mediaType + '/week?api_key=' + encodeURIComponent(config.apiKey) +
                '&language=' + encodeURIComponent(config.language) + '&page=' + p;
        } else if (tabId === 'now_playing') {
            var npPath = (mediaType === 'movie') ? '/movie/now_playing' : '/tv/on_the_air';
            url = TMDB_BASE + npPath + '?api_key=' + encodeURIComponent(config.apiKey) +
                '&language=' + encodeURIComponent(config.language) +
                (mediaType === 'movie' ? ('&region=' + encodeURIComponent(regionCode)) : '') + '&page=' + p;
        } else if (tabId === 'popular') {
            url = TMDB_BASE + '/' + mediaType + '/popular?api_key=' + encodeURIComponent(config.apiKey) +
                '&language=' + encodeURIComponent(config.language) +
                (mediaType === 'movie' ? ('&region=' + encodeURIComponent(regionCode)) : '') + '&page=' + p;
        } else if (tabId === 'korean') {
            url = TMDB_BASE + '/discover/' + mediaType + '?api_key=' + encodeURIComponent(config.apiKey) +
                '&language=' + encodeURIComponent(config.language) + '&sort_by=popularity.desc&with_original_language=ko&page=' + p;
        } else if (tabId === 'latam') {
            url = TMDB_BASE + '/discover/' + mediaType + '?api_key=' + encodeURIComponent(config.apiKey) +
                '&language=' + encodeURIComponent(config.language) + '&sort_by=popularity.desc&with_original_language=es&page=' + p;
        } else if (tabId === 'international') {
            url = TMDB_BASE + '/discover/' + mediaType + '?api_key=' + encodeURIComponent(config.apiKey) +
                '&language=' + encodeURIComponent(config.language) + '&sort_by=vote_average.desc&vote_count.gte=150&page=' + p;
        } else {
            var tvGenreMap = { '28': '10759', '12': '10759', '878': '10765', '27': '9648', '35': '35', '53': '80', '16': '16', '18': '18', '99': '99', '10751': '10751', '10749': '10749' };
            var gId = (mediaType === 'tv') ? (tvGenreMap[tabId] || tabId) : tabId;
            url = TMDB_BASE + '/discover/' + mediaType + '?api_key=' + encodeURIComponent(config.apiKey) +
                '&language=' + encodeURIComponent(config.language) +
                '&sort_by=popularity.desc&with_genres=' + encodeURIComponent(gId) + '&page=' + p;
        }

        abortActiveDiscover();
        activeDiscoverXhr = xhrJson(url, function (data) {
            activeDiscoverXhr = null;
            var rawList = (data && data.results) ? data.results : [];
            var items = [];
            var i;
            for (i = 0; i < rawList.length; i++) {
                if (rawList[i] && rawList[i].id) {
                    items.push(buildTmdbCatalogItem(rawList[i], mediaType, forceAnime));
                }
            }
            var res = {
                items: items,
                page: p,
                totalPages: (data && data.total_pages) ? Math.min(data.total_pages, 20) : p
            };
            discoverCache[cacheKey] = res;
            onSuccess(res);
        }, function (err) {
            if (onError) { onError(err); }
        });
    }

    // Busqueda global en TMDB (peliculas y series simultaneamente)
    function searchGlobal(query, page, onSuccess, onError) {
        var clean = trimStr(query);
        if (!clean || !canQueryTmdb()) {
            if (onSuccess) { onSuccess([]); }
            return;
        }
        var p = page || 1;
        var url = useBackendProxy()
            ? (config.backendUrl + '/api/tmdb/search?media_type=multi&query=' + encodeURIComponent(clean) +
               '&page=' + p + '&lang=' + encodeURIComponent(config.language))
            : (TMDB_BASE + '/search/multi?api_key=' + encodeURIComponent(config.apiKey) +
               '&language=' + encodeURIComponent(config.language) +
               '&include_adult=false&query=' + encodeURIComponent(clean) + '&page=' + p);

        xhrJson(url, function (data) {
            var raw = (data && data.results) ? data.results : [];
            var items = [];
            var i;
            for (i = 0; i < raw.length && items.length < 24; i++) {
                var r = raw[i];
                if (!r || !r.id || (r.media_type !== 'movie' && r.media_type !== 'tv')) { continue; }
                var isAnime = (r.media_type === 'tv' && r.original_language === 'ja' && r.genre_ids && r.genre_ids.indexOf(16) !== -1);
                items.push(buildTmdbCatalogItem(r, r.media_type, isAnime));
            }
            if (onSuccess) { onSuccess(items); }
        }, function (err) {
            if (onError) { onError(err); }
        });
    }

    // Carga temporadas y episodios reales de una Serie/Anime TMDB (via backend protegido si esta activo)
    function fetchTvShowEpisodes(showItem, seasonNumber, onSuccess, onError) {
        if (!canQueryTmdb() || !showItem || !showItem.tmdbId) {
            if (onError) { onError('Falta TMDB configurado o tmdbId'); }
            return;
        }
        var tmdbId = showItem.tmdbId;
        var targetSeason = seasonNumber || 1;

        function loadSeasonEpisodes(sNum) {
            var sUrl = useBackendProxy()
                ? (config.backendUrl + '/api/tmdb/season?tmdb_id=' + encodeURIComponent(String(tmdbId)) +
                   '&season=' + sNum + '&lang=' + encodeURIComponent(config.language))
                : (TMDB_BASE + '/tv/' + tmdbId + '/season/' + sNum +
                   '?api_key=' + encodeURIComponent(config.apiKey) +
                   '&language=' + encodeURIComponent(config.language));

            xhrJson(sUrl, function (sData) {
                var rawEps = (sData && sData.episodes) ? sData.episodes : [];
                var eps = [];
                var i;
                for (i = 0; i < rawEps.length; i++) {
                    var ep = rawEps[i];
                    var epNum = ep.episode_number || (i + 1);
                    eps.push({
                        id: showItem.id + '_s' + sNum + 'e' + epNum,
                        tmdbId: tmdbId,
                        isTmdbItem: true,
                        isPlayable: false,
                        catalogOnly: true,
                        playableSourceLabel: 'Solo catalogo (TMDB)',
                        type: showItem.type,
                        isLive: false,
                        title: showItem.title + ' - T' + sNum + ' E' + (epNum < 10 ? '0' : '') + epNum,
                        seriesTitle: showItem.title,
                        seasonNumber: sNum,
                        episodeNumber: epNum,
                        episodeLabel: 'T' + sNum + ' E' + (epNum < 10 ? '0' : '') + epNum,
                        episodeTitle: trimStr(ep.name) || ('Episodio ' + epNum),
                        poster: showItem.poster,
                        backdrop: showItem.backdrop,
                        placeholder: showItem.placeholder,
                        group: showItem.group,
                        year: showItem.year,
                        format: 'CATALOGO',
                        url: '',
                        mirrors: [],
                        mirrorObjects: []
                    });
                }
                showItem.seasons = showItem.seasons || {};
                showItem.seasons[String(sNum)] = eps;
                showItem.episodesCount = eps.length;
                onSuccess(showItem, sNum);
            }, function (err) {
                if (onError) { onError(err); }
            });
        }

        if (showItem.tmdbSeasonsLoaded) {
            if (showItem.seasons && showItem.seasons[String(targetSeason)] && showItem.seasons[String(targetSeason)].length > 0) {
                onSuccess(showItem, targetSeason);
                return;
            }
            loadSeasonEpisodes(targetSeason);
            return;
        }

        var tvUrl = useBackendProxy()
            ? (config.backendUrl + '/api/tmdb/detail?media_type=tv&tmdb_id=' + encodeURIComponent(String(tmdbId)) +
               '&lang=' + encodeURIComponent(config.language))
            : (TMDB_BASE + '/tv/' + tmdbId +
               '?api_key=' + encodeURIComponent(config.apiKey) +
               '&language=' + encodeURIComponent(config.language) +
               '&append_to_response=credits');

        xhrJson(tvUrl, function (detail) {
            var nums = [];
            var i;
            if (detail && detail.seasons && detail.seasons.length) {
                for (i = 0; i < detail.seasons.length; i++) {
                    var sn = detail.seasons[i].season_number;
                    if (sn && sn > 0) { nums.push(sn); }
                }
            }
            if (nums.length === 0) { nums.push(1); }
            showItem.seasonNumbers = nums;
            showItem.tmdbSeasonsLoaded = true;

            if (detail && detail.credits && detail.credits.cast) {
                var cast = [];
                for (i = 0; i < detail.credits.cast.length && i < 5; i++) {
                    if (detail.credits.cast[i] && detail.credits.cast[i].name) {
                        cast.push(detail.credits.cast[i].name);
                    }
                }
                showItem.cast = cast;
            }
            var firstToLoad = (nums.indexOf(targetSeason) !== -1) ? targetSeason : nums[0];
            loadSeasonEpisodes(firstToLoad);
        }, function (err) {
            if (onError) { onError(err); }
        });
    }

    // Catalogo gratuito sin API Key desde TVmaze (series, temporadas, episodios y reparto)
    function fetchTvmazeSeries(page, query, onSuccess, onError) {
        var q = trimStr(query);
        var p = page || 0;
        var url = config.backendUrl
            ? (config.backendUrl + '/api/tvmaze/shows?page=' + p + (q ? ('&q=' + encodeURIComponent(q)) : ''))
            : (q ? ('https://api.tvmaze.com/search/shows?q=' + encodeURIComponent(q)) : ('https://api.tvmaze.com/shows?page=' + p));

        xhrJson(url, function (data) {
            var raw = (data && data.items) ? data.items : (Object.prototype.toString.call(data) === '[object Array]' ? data : []);
            var items = [];
            var i;
            for (i = 0; i < raw.length && items.length < 36; i++) {
                var entry = raw[i];
                var sh = (entry && entry.show) ? entry.show : entry;
                if (!sh) { continue; }
                var tid = sh.tvmaze_id || sh.id;
                var title = trimStr(sh.title || sh.name || 'Serie');
                var poster = sh.poster || (sh.image && (sh.image.original || sh.image.medium)) || '';
                var genres = (sh.genres && sh.genres.length) ? sh.genres : ['Drama'];
                var isAni = !!sh.is_anime || (genres.indexOf('Anime') !== -1);
                var sum = String(sh.synopsis || sh.summary || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
                items.push({
                    id: sh.id && String(sh.id).indexOf('tvmaze_') === 0 ? sh.id : ('tvmaze_tv_' + tid),
                    tvmazeId: tid,
                    isTvmazeItem: true,
                    isTmdbItem: false,
                    isPlayable: false,
                    catalogOnly: true,
                    playableSourceLabel: 'Solo catalogo (TVmaze)',
                    isShowGroup: true,
                    type: isAni ? 'anime' : 'series',
                    isLive: false,
                    title: title,
                    seriesTitle: title,
                    year: sh.year || (sh.premiered ? String(sh.premiered).substring(0, 4) : ''),
                    rating: sh.rating && typeof sh.rating === 'string' ? sh.rating : (sh.rating && sh.rating.average ? String(sh.rating.average) : ''),
                    poster: poster,
                    backdrop: sh.backdrop || poster,
                    placeholder: createPlaceholder(title, isAni ? 'anime' : 'series', 'CATALOGO'),
                    description: trimStr(sum) || 'Informacion de serie provista por TVmaze.',
                    group: genres[0] || 'Series',
                    genres: genres,
                    vodLanguages: ['Ingles', 'Subtitulado'],
                    sourceListName: 'TVmaze',
                    format: 'CATALOGO',
                    url: '',
                    mirrors: [],
                    mirrorObjects: [],
                    cast: [],
                    seasons: {},
                    seasonNumbers: [1],
                    episodesCount: 0
                });
            }
            if (onSuccess) { onSuccess(items); }
        }, function (err) {
            if (onError) { onError(err); }
        });
    }

    function fetchTvmazeEpisodes(showItem, onSuccess, onError) {
        if (!showItem || !showItem.tvmazeId) {
            if (onError) { onError('Sin tvmazeId'); }
            return;
        }
        var url = config.backendUrl
            ? (config.backendUrl + '/api/tvmaze/episodes?tvmaze_id=' + encodeURIComponent(String(showItem.tvmazeId)))
            : ('https://api.tvmaze.com/shows/' + encodeURIComponent(String(showItem.tvmazeId)) + '/episodes');

        xhrJson(url, function (data) {
            var seasons = {};
            var nums = [];
            var total = 0;
            if (data && data.seasons) {
                var sk;
                for (sk in data.seasons) {
                    if (Object.prototype.hasOwnProperty.call(data.seasons, sk)) {
                        var sn = parseInt(sk, 10) || 1;
                        nums.push(sn);
                        var rawList = data.seasons[sk] || [];
                        seasons[String(sn)] = [];
                        var j;
                        for (j = 0; j < rawList.length; j++) {
                            var ep = rawList[j];
                            var en = ep.episode || (j + 1);
                            seasons[String(sn)].push({
                                id: showItem.id + '_s' + sn + 'e' + en,
                                isPlayable: false,
                                catalogOnly: true,
                                type: showItem.type,
                                isLive: false,
                                title: showItem.title + ' - T' + sn + ' E' + (en < 10 ? '0' : '') + en,
                                seriesTitle: showItem.title,
                                seasonNumber: sn,
                                episodeNumber: en,
                                episodeLabel: 'T' + sn + ' E' + (en < 10 ? '0' : '') + en,
                                episodeTitle: ep.title || ('Episodio ' + en),
                                poster: ep.still_url || showItem.poster,
                                backdrop: showItem.backdrop,
                                placeholder: showItem.placeholder,
                                group: showItem.group,
                                year: showItem.year,
                                format: 'CATALOGO',
                                url: '',
                                mirrors: [],
                                mirrorObjects: []
                            });
                            total++;
                        }
                    }
                }
                if (data.cast && data.cast.length) { showItem.cast = data.cast; }
            } else if (Object.prototype.toString.call(data) === '[object Array]') {
                var k;
                for (k = 0; k < data.length; k++) {
                    var eObj = data[k];
                    var sN = eObj.season || 1;
                    var eN = eObj.number || (k + 1);
                    if (!seasons[String(sN)]) { seasons[String(sN)] = []; nums.push(sN); }
                    seasons[String(sN)].push({
                        id: showItem.id + '_s' + sN + 'e' + eN,
                        isPlayable: false,
                        catalogOnly: true,
                        type: showItem.type,
                        isLive: false,
                        title: showItem.title + ' - T' + sN + ' E' + (eN < 10 ? '0' : '') + eN,
                        seriesTitle: showItem.title,
                        seasonNumber: sN,
                        episodeNumber: eN,
                        episodeLabel: 'T' + sN + ' E' + (eN < 10 ? '0' : '') + eN,
                        episodeTitle: eObj.name || ('Episodio ' + eN),
                        poster: (eObj.image && eObj.image.medium) || showItem.poster,
                        backdrop: showItem.backdrop,
                        placeholder: showItem.placeholder,
                        group: showItem.group,
                        year: showItem.year,
                        format: 'CATALOGO',
                        url: '',
                        mirrors: [],
                        mirrorObjects: []
                    });
                    total++;
                }
            }
            nums.sort(function (a, b) { return a - b; });
            showItem.seasons = seasons;
            showItem.seasonNumbers = nums.length ? nums : [1];
            showItem.episodesCount = total;
            showItem.tvmazeLoaded = true;
            if (onSuccess) { onSuccess(showItem, showItem.seasonNumbers[0]); }
        }, function (err) {
            if (onError) { onError(err); }
        });
    }

    function enrichWithOmdb(item, onDone) {
        if (!item || !config.backendUrl || item.omdbEnriched) {
            if (onDone) { onDone(false, item); }
            return;
        }
        var url = config.backendUrl + '/api/omdb/enrich?title=' + encodeURIComponent(item.seriesTitle || item.title) +
            (item.year ? ('&year=' + encodeURIComponent(String(item.year))) : '');
        xhrJson(url, function (res) {
            if (res && res.ok && res.data) {
                item.omdbEnriched = true;
                if (res.data.rating && !item.rating) { item.rating = res.data.rating; }
                if (res.data.runtime_min && !item.runtime) { item.runtime = res.data.runtime_min; }
                if (res.data.actors && res.data.actors.length && (!item.cast || !item.cast.length)) { item.cast = res.data.actors; }
                if (onDone) { onDone(true, item); }
            } else if (onDone) {
                onDone(false, item);
            }
        }, function () {
            if (onDone) { onDone(false, item); }
        });
    }

    memoryCache = window.TizenStream.Storage.getTmdbCache();

    window.TizenStream.Metadata = {
        configure: function (apiKey, lang) {
            config.apiKey = trimStr(apiKey);
            config.language = (lang === 'es-ES') ? 'es-ES' : 'es-MX';
        },
        configureBackend: function (backendUrl, enabled) {
            config.backendUrl = trimStr(backendUrl).replace(/\/+$/, '');
            config.backendTmdbEnabled = !!(enabled && config.backendUrl);
        },
        isConfigured: function () { return canQueryTmdb(); },
        isBackendProtected: function () { return useBackendProxy(); },
        createPlaceholder: createPlaceholder,
        enrichItem: enrichItem,
        enrichBatch: enrichBatch,
        enrichWithOmdb: enrichWithOmdb,
        fetchDiscoverCatalog: fetchDiscoverCatalog,
        fetchTvmazeSeries: fetchTvmazeSeries,
        fetchTvmazeEpisodes: fetchTvmazeEpisodes,
        abortActiveDiscover: abortActiveDiscover,
        searchGlobal: searchGlobal,
        fetchTvShowEpisodes: fetchTvShowEpisodes,
        testKey: testKey,
        clearCache: function () {
            memoryCache = {};
            discoverCache = {};
            window.TizenStream.Storage.clearTmdbCache();
        }
    };
})(window);
