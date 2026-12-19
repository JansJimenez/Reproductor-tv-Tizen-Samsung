/* ==========================================================================
   ui.js - Renderizador UI/UX Estilo Cine (Obsidiana + Carmesi) en ES5 puro
   Incluye pestanas lazy-fetch de listas publicas, filtros de idioma VOD,
   paginacion por lotes de 40 tarjetas ("Cargar mas") y ajustes completos.
   100% compatible con Tizen 3.0 / Chrome 47.
   ========================================================================== */

(function (window) {
    'use strict';

    window.TizenStream = window.TizenStream || {};

    var CFG = window.TizenStream.Config;
    var toastTimer = null;

    var VK_ROWS = [
        ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'],
        ['Q', 'W', 'E', 'R', 'T', 'Y', 'U', 'I', 'O', 'P'],
        ['A', 'S', 'D', 'F', 'G', 'H', 'J', 'K', 'L', 'N'],
        ['Z', 'X', 'C', 'V', 'B', 'M', '-', '.', ':', '/'],
        ['ESPACIO', 'BORRAR', 'LIMPIAR']
    ];

    function el(id) {
        return document.getElementById(id);
    }

    function escapeHtml(str) {
        return String(str || '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function setHidden(id, hide) {
        var node = el(id);
        if (!node) { return; }
        var cls = node.className.replace(/\bhidden\b/g, '').replace(/\s+/g, ' ').replace(/^\s+|\s+$/g, '');
        node.className = hide ? (cls + ' hidden') : cls;
    }

    function updateStatusBadges(tmdbActive, epgActive) {
        setHidden('topbar-tmdb', !tmdbActive);
        setHidden('topbar-epg', !epgActive);
    }

    function setTopbar(title, sourceName) {
        var t = el('topbar-title');
        var s = el('topbar-source');
        if (t) { t.textContent = title || CFG.APP_NAME; }
        if (s && sourceName) { s.textContent = sourceName; }
    }

    function setActiveSidebar(section) {
        var items = document.querySelectorAll('#sidebar .nav-item');
        var i;
        for (i = 0; i < items.length; i++) {
            var btn = items[i];
            var sec = btn.getAttribute('data-section');
            var cls = btn.className.replace(/\bactive\b/g, '').replace(/\s+/g, ' ').replace(/^\s+|\s+$/g, '');
            btn.className = (sec === section) ? (cls + ' active') : cls;
        }
    }

    function buildCardHtml(item, isFav, isPoster, listKey, listIndex, progressPct) {
        var isContinueCard = (typeof progressPct === 'number' && progressPct > 0);
        var cardClass = isPoster
            ? 'media-card media-card-poster focusable'
            : (isContinueCard ? 'media-card media-card-continue focusable' : 'media-card focusable');
        var imgClass = item.isLive ? 'card-thumb logo-contain lazy-img' : 'card-thumb lazy-img';
        var srcReal = item.poster || item.logo || '';
        var ph = item.placeholder || window.TizenStream.Metadata.createPlaceholder(item.title, item.type, item.countryCode || 'VOD');

        var isPlayableVod = item.isLive || item.isPlayable || !!(item.url || item.isArchiveVod || (item.mirrors && item.mirrors.length > 0));
        var badgeClass = item.isLive
            ? 'card-badge card-badge-live'
            : (isPlayableVod ? 'card-badge card-badge-playable' : 'card-badge card-badge-catalog');
        var badgeText = item.isLive
            ? (item.isVirtual247 || listKey === 'c247-tab' ? '24/7' : 'EN VIVO')
            : (isPlayableVod
                ? (item.isShowGroup && item.episodesCount ? ('&#9654; ' + item.seasonNumbers.length + 'T · ' + item.episodesCount + 'E') : '&#9654; HD')
                : 'PROXIMAMENTE');

        var countryBadge = (item.isLive && item.countryCode)
            ? '<span class="card-badge-country">' + escapeHtml(item.countryCode) + '</span>'
            : '';

        var mirrorsBadge = '';

        var ratingBadge = (!item.isLive && item.rating)
            ? '<span class="card-badge-rating">&#9733; ' + escapeHtml(item.rating) + '</span>'
            : '';

        var progBar = (typeof progressPct === 'number' && progressPct > 0)
            ? '<div class="continue-progress-track"><div class="continue-progress-fill" style="width:' + progressPct + '%;"></div></div>'
            : '';

        var actionAttr = (typeof progressPct === 'number' && progressPct > 0)
            ? 'resume-item'
            : (listKey === 'c247-tab' ? 'play-247-now' : 'open-item');

        if (isPoster) {
            var yearStr = item.year ? String(item.year) : (item.type === 'anime' ? 'Anime' : (item.type === 'series' ? 'Serie' : 'VOD'));
            var availPill = isPlayableVod
                ? '<span class="poster-avail-pill">Disponible</span>'
                : '<span class="poster-year-txt">Proximamente</span>';
            return (
                '<div class="' + cardClass + '" data-zone="content" data-action="' + actionAttr + '" ' +
                'data-item-id="' + escapeHtml(item.id) + '" data-list-key="' + escapeHtml(listKey || '') + '" data-list-index="' + (listIndex || 0) + '">' +
                    '<div class="card-thumb-wrap">' +
                        '<img class="' + imgClass + '" src="' + ph + '" data-src="' + escapeHtml(srcReal) + '" data-fallback="' + ph + '" alt="' + escapeHtml(item.title) + '">' +
                        '<div class="poster-focus-bar">' +
                            '<div class="poster-focus-title">' + escapeHtml(item.title) + '</div>' +
                            '<div class="poster-meta-row">' +
                                '<span class="poster-year-txt">' + escapeHtml(yearStr) + '</span>' +
                                '<span class="poster-meta-sep">|</span>' +
                                availPill +
                            '</div>' +
                        '</div>' +
                        progBar +
                    '</div>' +
                '</div>'
            );
        }

        var subText = item.category || item.group || '';
        if (typeof progressPct === 'number' && progressPct > 0) {
            subText = progressPct + '% visto';
        } else if (item.isLive && window.TizenStream.EPG) {
            var epg = window.TizenStream.EPG.getNowNext(item);
            if (epg && epg.now) {
                subText = epg.now.title;
            } else if (item.countryName) {
                subText = item.countryName + ' · ' + (item.liveCategory || item.group);
            }
        } else if (item.isShowGroup && item.episodesCount) {
            subText = item.seasonNumbers.length + ' Temp. · ' + item.episodesCount + ' Ep.';
        }

        return (
            '<div class="' + cardClass + '" data-zone="content" data-action="' + actionAttr + '" ' +
            'data-item-id="' + escapeHtml(item.id) + '" data-list-key="' + escapeHtml(listKey || '') + '" data-list-index="' + (listIndex || 0) + '">' +
                '<div class="card-thumb-wrap">' +
                    '<img class="' + imgClass + '" src="' + ph + '" data-src="' + escapeHtml(srcReal) + '" data-fallback="' + ph + '" alt="' + escapeHtml(item.title) + '">' +
                    '<span class="' + badgeClass + '">' + badgeText + '</span>' +
                    countryBadge +
                    mirrorsBadge +
                    ratingBadge +
                    (isFav ? '<span class="card-fav-star">&#9733;</span>' : '') +
                    progBar +
                '</div>' +
                '<div class="card-info">' +
                    '<div class="card-title">' + escapeHtml(item.title) + '</div>' +
                    '<div class="card-sub">' + escapeHtml(subText) + '</div>' +
                '</div>' +
            '</div>'
        );
    }

    function buildCarouselHtml(title, items, favs, isPoster, listKey, isContinueRow) {
        if (!items || items.length === 0) { return ''; }
        var cards = '';
        var i;
        var limit = Math.min(items.length, 28);
        for (i = 0; i < limit; i++) {
            var it = items[i];
            cards += buildCardHtml(it, !!favs[it.id], isPoster, listKey, i, isContinueRow ? it.percent : null);
        }
        return (
            '<section class="carousel-row">' +
                '<div class="carousel-header">' +
                    '<h2 class="carousel-title">' + escapeHtml(title) + '</h2>' +
                    '<span class="carousel-count">' + items.length + ' titulos</span>' +
                '</div>' +
                '<div class="carousel-viewport">' +
                    '<div class="carousel-track">' + cards + '</div>' +
                '</div>' +
            '</section>'
        );
    }

    // Cuadricula paginada por lotes de 40 tarjetas con boton enfocable "Cargar mas"
    function buildPaginatedGridHtml(items, favs, cols, isPoster, listKey, visibleLimit) {
        if (!items || items.length === 0) {
            return (
                '<div class="empty-state">' +
                    '<div class="empty-state-title">Sin contenido disponible</div>' +
                    '<div class="empty-state-desc">Prueba otro filtro, pestana o agrega nuevas fuentes en Ajustes.</div>' +
                '</div>'
            );
        }

        var pageSize = CFG.PAGE_SIZE || 40;
        var limit = Math.min(items.length, visibleLimit || pageSize);
        var html = '';
        var i;
        var c;

        for (i = 0; i < limit; i += cols) {
            html += '<div class="grid-row">';
            for (c = 0; c < cols && (i + c) < limit; c++) {
                var idx = i + c;
                html += buildCardHtml(items[idx], !!favs[items[idx].id], isPoster, listKey, idx, null);
            }
            html += '</div>';
        }

        if (items.length > limit) {
            var remaining = items.length - limit;
            var nextBatch = Math.min(pageSize, remaining);
            html += (
                '<div class="load-more-row">' +
                    '<button class="btn-load-more focusable" id="btn-load-more" data-zone="content" data-action="load-more">' +
                        'Cargar mas (+' + nextBatch + ')  ·  Mostrando ' + limit + ' de ' + items.length +
                    '</button>' +
                '</div>'
            );
        }

        return html;
    }

    function loadVisibleImages() {
        var imgs = document.querySelectorAll('#view-container img.lazy-img');
        var i;
        var winW = window.innerWidth || 1920;
        var winH = window.innerHeight || 1080;
        for (i = 0; i < imgs.length; i++) {
            var img = imgs[i];
            var ds = img.getAttribute('data-src');
            if (!ds || img.getAttribute('data-loaded') === '1') { continue; }
            var r = img.getBoundingClientRect();
            if (r.right >= -300 && r.left <= winW + 500 && r.bottom >= -300 && r.top <= winH + 500) {
                img.setAttribute('data-loaded', '1');
                (function (target, url) {
                    target.onerror = function () {
                        var fb = target.getAttribute('data-fallback');
                        if (fb && target.src !== fb) { target.src = fb; }
                    };
                    target.src = url;
                })(img, ds);
            }
        }
    }

    function buildHeroInnerHtml(heroItem, isFav, heroIdx, heroTotal) {
        var bgUrl = heroItem.backdrop || heroItem.poster || '';
        var bgStyle = bgUrl ? 'background-image:url(\'' + escapeHtml(bgUrl) + '\');' : '';
        var genreStr = (heroItem.genres && heroItem.genres.length) ? heroItem.genres.slice(0, 2).join(' · ') : (heroItem.group || '');
        var langStr = (heroItem.vodLanguages && heroItem.vodLanguages.length) ? heroItem.vodLanguages[0] : '';

        var subParts = [];
        if (heroItem.year) { subParts.push(escapeHtml(heroItem.year)); }
        if (genreStr) { subParts.push(escapeHtml(genreStr)); }
        if (langStr) { subParts.push(escapeHtml(langStr)); }
        if (heroItem.rating) { subParts.push('&#9733; ' + escapeHtml(heroItem.rating)); }

        var rawTitle = String(heroItem.title || '');
        var titleHtml = escapeHtml(rawTitle);
        var colonPos = rawTitle.indexOf(':');
        if (colonPos > 2 && colonPos < rawTitle.length - 2) {
            titleHtml = escapeHtml(rawTitle.substring(0, colonPos)) + '<br><span class="hero-title-accent">' + escapeHtml(rawTitle.substring(colonPos + 1).replace(/^\s+/, '')) + '</span>';
        }

        var dotsHtml = '';
        var totalDots = Math.min(heroTotal || 4, 6);
        var activeDot = (typeof heroIdx === 'number') ? (heroIdx % totalDots) : 0;
        var di;
        for (di = 0; di < totalDots; di++) {
            dotsHtml += '<span class="hero-dot' + (di === activeDot ? ' active' : '') + '"></span>';
        }

        return (
            '<div class="hero-bg" id="hero-bg" style="' + bgStyle + '"></div>' +
            '<div class="hero-mask-side"></div>' +
            '<div class="hero-mask-bottom"></div>' +
            '<div class="hero-content">' +
                '<h1 class="hero-title" id="hero-title">' + titleHtml + '</h1>' +
                '<div class="hero-meta-line">' + subParts.join('<span class="hero-meta-dot">&bull;</span>') + '</div>' +
                '<p class="hero-desc" id="hero-desc">' + escapeHtml(heroItem.description) + '</p>' +
                '<div class="hero-actions">' +
                    '<button class="btn-primary focusable" id="hero-play-btn" data-zone="content" data-action="play-now" data-item-id="' + escapeHtml(heroItem.id) + '">&#9654; Reproducir</button>' +
                    '<button class="btn-secondary focusable" id="hero-details-btn" data-zone="content" data-action="open-item" data-item-id="' + escapeHtml(heroItem.id) + '">Detalles</button>' +
                    '<button class="btn-secondary focusable" id="hero-fav-btn" data-zone="content" data-action="toggle-fav" data-item-id="' + escapeHtml(heroItem.id) + '">' + (isFav ? '&#9733; En Favoritos' : '&#9734; Favorito') + '</button>' +
                '</div>' +
                '<div class="hero-dots">' + dotsHtml + '</div>' +
            '</div>'
        );
    }

    function updateHeroBanner(heroItem, isFav, heroIdx, heroTotal) {
        var heroEl = el('home-hero-banner');
        var bgEl = el('hero-bg');
        if (!heroEl || !heroItem) { return; }
        if (bgEl) { bgEl.className = 'hero-bg fading'; }
        setTimeout(function () {
            if (!el('home-hero-banner')) { return; }
            var hadFocusId = (window.TizenStream.Remote.getCurrent() && window.TizenStream.Remote.getCurrent().id) || '';
            heroEl.innerHTML = buildHeroInnerHtml(heroItem, isFav, heroIdx, heroTotal);
            if (hadFocusId && el(hadFocusId)) {
                window.TizenStream.Remote.focus(el(hadFocusId));
            }
        }, 200);
    }

    function renderHome(catalog, favs, continueList, heroItem, historyList, homeExtras) {
        setTopbar('Inicio', '');
        setActiveSidebar('home');

        var extras = homeExtras || {};
        var seenHome = {};

        function isReadyToPlay(it) {
            return !!(it && (it.isLive || it.isVirtual247 || it.isPlayable || it.url || it.isArchiveVod || (it.mirrors && it.mirrors.length > 0)));
        }

        function takeUniquePlayable(list, maxLen) {
            var out = [];
            var idx;
            var cap = maxLen || 22;
            if (!list || !list.length) { return out; }
            for (idx = 0; idx < list.length && out.length < cap; idx++) {
                var it = list[idx];
                if (!it || !it.id || !isReadyToPlay(it)) { continue; }
                var key = String(it.tmdbId ? ('tmdb_' + (it.type || '') + '_' + it.tmdbId) : it.id);
                if (seenHome[key]) { continue; }
                seenHome[key] = true;
                out.push(it);
            }
            return out;
        }

        // 1. Banner principal grande (solo contenido reproducible)
        var heroHtml = (heroItem && isReadyToPlay(heroItem))
            ? '<section class="hero-banner" id="home-hero-banner">' + buildHeroInnerHtml(heroItem, !!favs[heroItem.id], extras.heroIndex || 0, extras.heroTotal || 4) + '</section>'
            : '';

        var rows = '';

        // 2. Continuar viendo
        if (continueList && continueList.length > 0) {
            rows += buildCarouselHtml('Continuar viendo', continueList.slice(0, 16), favs, false, 'continue', true);
        }

        // 3. Estrenos disponibles
        var estrenos = takeUniquePlayable(extras.estrenos || [], 20);
        if (estrenos.length > 0) {
            rows += buildCarouselHtml('Estrenos disponibles', estrenos, favs, true, 'movies', false);
        }

        // 4. Tendencias
        var trends = takeUniquePlayable(extras.trending || [], 20);
        if (trends.length > 0) {
            rows += buildCarouselHtml('Tendencias', trends, favs, true, 'movies', false);
        }

        // 5. Peliculas populares
        var popMovies = takeUniquePlayable((extras.popularMovies || []).concat(catalog.movies || []), 22);
        if (popMovies.length > 0) {
            rows += buildCarouselHtml('Peliculas populares', popMovies, favs, true, 'movies', false);
        }

        // 6. Series populares
        var popSeries = takeUniquePlayable((extras.popularSeries || []).concat(catalog.series || []), 22);
        if (popSeries.length > 0) {
            rows += buildCarouselHtml('Series populares', popSeries, favs, true, 'series', false);
        }

        // 7. Dragon Ball Universe (solo reproducibles en la home principal)
        var dbUniverse = takeUniquePlayable(extras.dragonBallUniverse || [], 20);
        if (dbUniverse.length > 0) {
            rows += buildCarouselHtml('Dragon Ball Universe', dbUniverse, favs, true, 'movies', false);
        }

        // 8. Series peruanas (solo reproducibles en la home principal)
        var peSeries = takeUniquePlayable(extras.peruvianSeries || [], 20);
        if (peSeries.length > 0) {
            rows += buildCarouselHtml('Series peruanas', peSeries, favs, true, 'series', false);
        }

        // 9. Canales 24/7
        var ch247 = (extras.channels247 && extras.channels247.length > 0) ? extras.channels247.slice(0, 22) : [];
        if (ch247.length > 0) {
            rows += buildCarouselHtml('Canales 24/7', ch247, favs, false, 'c247-tab', false);
        }

        // 10. TV peruana
        var peruLive = (catalog.countries && catalog.countries.PE) ? catalog.countries.PE : [];
        if (peruLive.length > 0) {
            rows += buildCarouselHtml('TV peruana', peruLive.slice(0, 24), favs, false, 'live', false);
        }

        // 11. Anime
        var animeRow = takeUniquePlayable(catalog.anime || [], 22);
        if (animeRow.length > 0) {
            rows += buildCarouselHtml('Anime', animeRow, favs, true, 'anime', false);
        }

        // 12. Recomendados
        var recsRow = takeUniquePlayable(extras.recommendations || [], 20);
        if (recsRow.length > 0) {
            rows += buildCarouselHtml('Recomendados', recsRow, favs, true, 'movies', false);
        }

        // 13. Favoritos recientes
        var favRecent = (extras.recentFavorites && extras.recentFavorites.length > 0) ? extras.recentFavorites.slice(0, 18) : [];
        if (favRecent.length > 0) {
            rows += buildCarouselHtml('Favoritos recientes', favRecent, favs, false, 'favorites', false);
        }

        el('view-container').innerHTML = '<div class="vertical-scroll-track view-fade">' + heroHtml + rows + '</div>';
        loadVisibleImages();
    }

    // Vista TV en Vivo reorganizada (100% Espanol Latino, Peru #1 + 11 categorias)
    function renderLiveView(opts) {
        var activeCat = opts.liveCategory || 'Peru';
        var latamCountry = opts.liveLatamCountry || 'ALL';
        var items = opts.items || [];
        var favs = opts.favs || {};
        var isLoading = !!opts.isLoading;
        var loadingLabel = opts.loadingLabel || 'Cargando canales en Espanol Latino...';
        var visibleLimit = opts.visibleLimit || CFG.PAGE_SIZE;

        setTopbar('TV en Vivo · Espanol Latino', opts.sourceName || 'Peru y Latinoamerica');
        setActiveSidebar('live');

        var catList = opts.availableCategories || CFG.LIVE_CATEGORIES || ['Peru', 'Latinoamerica', 'Noticias', 'Deportes', 'Entretenimiento', 'Peliculas', 'Series', 'Infantil', 'Anime', 'Musica', 'Documentales', '24/7'];
        var catBar = '';
        var i;
        for (i = 0; i < catList.length; i++) {
            var cname = catList[i];
            catBar += '<button class="filter-chip' + (activeCat === cname ? ' active' : '') + ' focusable" data-zone="content" data-action="live-cat" data-cat="' + escapeHtml(cname) + '">' + escapeHtml(cname) + '</button>';
        }

        var subBarHtml = '';
        if (activeCat === 'Latinoamerica') {
            var latamCountries = [
                { code: 'ALL', label: 'Toda Latinoamerica' },
                { code: 'PE', label: 'Peru' },
                { code: 'MX', label: 'Mexico' },
                { code: 'AR', label: 'Argentina' },
                { code: 'CO', label: 'Colombia' },
                { code: 'CL', label: 'Chile' },
                { code: 'EC', label: 'Ecuador' },
                { code: 'BO', label: 'Bolivia' },
                { code: 'VE', label: 'Venezuela' },
                { code: 'UY', label: 'Uruguay' },
                { code: 'PY', label: 'Paraguay' }
            ];
            for (i = 0; i < latamCountries.length; i++) {
                var lc = latamCountries[i];
                subBarHtml += '<button class="filter-chip' + (latamCountry === lc.code ? ' active' : '') + ' focusable" data-zone="content" data-action="live-latam-country" data-country="' + lc.code + '">' + escapeHtml(lc.label) + '</button>';
            }
        }

        var bodyHtml = isLoading
            ? '<div class="inline-loader-banner"><div class="inline-spinner"></div><div class="inline-loader-text">' + escapeHtml(loadingLabel) + '</div></div>'
            : buildPaginatedGridHtml(items, favs, 5, false, 'live-tab', visibleLimit);

        var quickLiveHtml = '';
        var lastCh = (window.TizenStream.Storage && typeof window.TizenStream.Storage.getLastChannel === 'function')
            ? window.TizenStream.Storage.getLastChannel()
            : null;
        var recentChs = (window.TizenStream.Storage && typeof window.TizenStream.Storage.getRecentChannels === 'function')
            ? window.TizenStream.Storage.getRecentChannels()
            : [];
        if (lastCh && lastCh.url) {
            quickLiveHtml += '<button class="filter-chip active focusable" data-zone="content" data-action="resume-last-channel">&#9654; Ultimo canal: ' + escapeHtml(lastCh.title) + '</button>';
        }
        if (recentChs && recentChs.length > 0) {
            var rMax = Math.min(recentChs.length, 4);
            var rIdx;
            for (rIdx = 0; rIdx < rMax; rIdx++) {
                var rc = recentChs[rIdx];
                if (rc && rc.id && (!lastCh || rc.id !== lastCh.id)) {
                    quickLiveHtml += '<button class="filter-chip focusable" data-zone="content" data-action="play-recent-channel" data-recent-idx="' + rIdx + '">' + escapeHtml(rc.title) + '</button>';
                }
            }
        }

        el('view-container').innerHTML = (
            '<div class="category-view view-fade">' +
                '<div class="section-page-header"><h1 class="section-page-title">TV en vivo</h1><span class="section-page-sub">' + escapeHtml(opts.sourceName || 'Espanol Latino') + '</span></div>' +
                '<div class="country-bar">' + catBar + '</div>' +
                (subBarHtml ? ('<div class="filter-bar">' + subBarHtml + '</div>') : '') +
                (quickLiveHtml ? ('<div class="filter-bar">' + quickLiveHtml + '</div>') : '') +
                '<div class="grid-viewport"><div class="grid-track" id="active-grid-track">' + bodyHtml + '</div></div>' +
            '</div>'
        );
        loadVisibleImages();
    }

    // Nuevo apartado dedicado: Futbol y Deportes con 4 sub-pestanas rapidas
    function renderSportsView(opts) {
        var subTab = opts.subTab || 'football'; // 'football' | 'all' | 'latam' | 'intl'
        var items = opts.items || [];
        var counts = opts.counts || { football: 0, all: 0, latam: 0, intl: 0 };
        var favs = opts.favs || {};
        var isLoading = !!opts.isLoading;
        var visibleLimit = opts.visibleLimit || CFG.PAGE_SIZE;

        setTopbar('Futbol y Deportes', 'Hub Deportivo');
        setActiveSidebar('sports');

        var tabsHtml =
            '<button class="filter-chip' + (subTab === 'football' ? ' active' : '') + ' focusable" data-zone="content" data-action="sports-tab" data-tab="football">Solo Futbol (' + counts.football + ')</button>' +
            '<button class="filter-chip' + (subTab === 'all' ? ' active' : '') + ' focusable" data-zone="content" data-action="sports-tab" data-tab="all">Todos los Deportes (' + counts.all + ')</button>' +
            '<button class="filter-chip' + (subTab === 'latam' ? ' active' : '') + ' focusable" data-zone="content" data-action="sports-tab" data-tab="latam">Peru y Latam (' + counts.latam + ')</button>' +
            '<button class="filter-chip' + (subTab === 'intl' ? ' active' : '') + ' focusable" data-zone="content" data-action="sports-tab" data-tab="intl">Internacionales (' + counts.intl + ')</button>';

        var bodyHtml = isLoading
            ? '<div class="inline-loader-banner"><div class="inline-spinner"></div><div class="inline-loader-text">Combinando senales deportivas y servidores espejo...</div></div>'
            : buildPaginatedGridHtml(items, favs, 5, false, 'sports-tab', visibleLimit);

        el('view-container').innerHTML = (
            '<div class="category-view view-fade">' +
                '<div class="filter-bar">' + tabsHtml + '</div>' +
                '<div class="grid-viewport"><div class="grid-track" id="active-grid-track">' + bodyHtml + '</div></div>' +
            '</div>'
        );
        loadVisibleImages();
    }

    // Seccion exclusiva 24/7 (Comedia y clasicos, Animacion y anime, Peliculas 24/7, Series 24/7)
    function render247View(opts) {
        var subTab = opts.subTab || 'all'; // 'all' | 'comedia_clasicos' | 'animacion_anime' | 'peliculas_247' | 'series_247'
        var items = opts.items || [];
        var counts = opts.counts || { all: 0, comedia_clasicos: 0, animacion_anime: 0, peliculas_247: 0, series_247: 0 };
        var favs = opts.favs || {};
        var isLoading = !!opts.isLoading;
        var visibleLimit = opts.visibleLimit || CFG.PAGE_SIZE;

        setTopbar('24/7', 'Programacion Continua');
        setActiveSidebar('channels247');

        var tabsHtml = '<button class="filter-chip' + (subTab === 'all' ? ' active' : '') + ' focusable" data-zone="content" data-action="c247-tab" data-tab="all">Todos 24/7 (' + counts.all + ')</button>';
        if (counts.comedia_clasicos > 0) {
            tabsHtml += '<button class="filter-chip' + (subTab === 'comedia_clasicos' ? ' active' : '') + ' focusable" data-zone="content" data-action="c247-tab" data-tab="comedia_clasicos">Comedia y Clasicos (' + counts.comedia_clasicos + ')</button>';
        }
        if (counts.animacion_anime > 0) {
            tabsHtml += '<button class="filter-chip' + (subTab === 'animacion_anime' ? ' active' : '') + ' focusable" data-zone="content" data-action="c247-tab" data-tab="animacion_anime">Animacion y Anime (' + counts.animacion_anime + ')</button>';
        }
        if (counts.peliculas_247 > 0) {
            tabsHtml += '<button class="filter-chip' + (subTab === 'peliculas_247' ? ' active' : '') + ' focusable" data-zone="content" data-action="c247-tab" data-tab="peliculas_247">Peliculas 24/7 (' + counts.peliculas_247 + ')</button>';
        }
        if (counts.series_247 > 0) {
            tabsHtml += '<button class="filter-chip' + (subTab === 'series_247' ? ' active' : '') + ' focusable" data-zone="content" data-action="c247-tab" data-tab="series_247">Series 24/7 (' + counts.series_247 + ')</button>';
        }

        var bodyHtml = isLoading
            ? '<div class="inline-loader-banner"><div class="inline-spinner"></div><div class="inline-loader-text">Cargando canales 24/7 continuos...</div></div>'
            : buildPaginatedGridHtml(items, favs, 5, false, 'c247-tab', visibleLimit);

        el('view-container').innerHTML = (
            '<div class="category-view view-fade">' +
                '<div class="section-page-header"><h1 class="section-page-title">Canales 24/7</h1><span class="section-page-sub">' + counts.all + ' canales continuos</span></div>' +
                '<div class="filter-bar">' + tabsHtml + '</div>' +
                '<div class="grid-viewport"><div class="grid-track" id="active-grid-track">' + bodyHtml + '</div></div>' +
            '</div>'
        );
        loadVisibleImages();
    }

    function itemHasGenre(item, genre) {
        if (!item || !item.genres) { return false; }
        var target = String(genre).toLowerCase().replace(/[áà]/g, 'a').replace(/[éè]/g, 'e').replace(/[íì]/g, 'i').replace(/[óò]/g, 'o').replace(/[úù]/g, 'u');
        var i;
        for (i = 0; i < item.genres.length; i++) {
            var g = String(item.genres[i]).toLowerCase().replace(/[áà]/g, 'a').replace(/[éè]/g, 'e').replace(/[íì]/g, 'i').replace(/[óò]/g, 'o').replace(/[úù]/g, 'u');
            if (g.indexOf(target) !== -1 || target.indexOf(g) !== -1) { return true; }
        }
        return false;
    }

    function itemHasVodLanguage(item, langLabel) {
        if (!langLabel || langLabel === 'Todos') { return true; }
        if (!item || !item.vodLanguages || item.vodLanguages.length === 0) { return langLabel === 'Latino'; }
        var i;
        for (i = 0; i < item.vodLanguages.length; i++) {
            if (item.vodLanguages[i] === langLabel) { return true; }
        }
        return false;
    }

    // Vista moderna de Peliculas, Series y Anime con pestanas TMDB + Clasicos Archive + Idioma + Paginacion
    function renderVodGridView(opts) {
        var type = opts.type;
        var title = opts.title;
        var items = opts.items || [];
        var activeTab = opts.activeTab || 'trending';
        var activeLang = opts.activeLang || 'Todos';
        var onlyPlayable = !!opts.onlyPlayable;
        var favs = opts.favs || {};
        var visibleLimit = opts.visibleLimit || CFG.PAGE_SIZE;
        var isLoading = !!opts.isLoading;
        var hasMoreRemote = !!opts.hasMoreRemote;
        var tmdbConfigured = !!opts.tmdbConfigured;
        var sourceLabel = opts.sourceName || 'Catalogo';

        setTopbar(title, sourceLabel);
        setActiveSidebar(type);

        var isPoster = (type === 'movies' || type === 'series' || type === 'anime');
        var cols = isPoster ? 6 : 5;
        var tabs = opts.availableTabs || CFG.MODERN_VOD_TABS || [];
        var langs = CFG.VOD_LANGUAGES || [];
        var i;

        var tabBar = '';
        for (i = 0; i < tabs.length; i++) {
            var tb = tabs[i];
            if (tb.onlyMovies && type !== 'movies') { continue; }
            if (tb.onlySeries && type !== 'series') { continue; }
            tabBar += '<button class="filter-chip' + (activeTab === tb.id ? ' active' : '') + ' focusable" data-zone="content" data-action="vod-tab" data-tab="' + escapeHtml(tb.id) + '">' + escapeHtml(tb.label) + '</button>';
        }

        var activeYear = opts.activeYear || 'ALL';
        var years = CFG.VOD_YEARS || [];
        var langBar = '<span class="filter-label-pill">Idioma:</span>';
        for (i = 0; i < langs.length; i++) {
            var lName = langs[i];
            langBar += '<button class="filter-chip' + (activeLang === lName ? ' active' : '') + ' focusable" data-zone="content" data-action="filter-vod-lang" data-lang="' + escapeHtml(lName) + '">' + escapeHtml(lName) + '</button>';
        }
        langBar += '<span class="filter-label-pill">Ano:</span>';
        for (i = 0; i < years.length; i++) {
            var yr = years[i];
            langBar += '<button class="filter-chip' + (activeYear === yr.id ? ' active' : '') + ' focusable" data-zone="content" data-action="filter-vod-year" data-year="' + escapeHtml(yr.id) + '">' + escapeHtml(yr.label) + '</button>';
        }
        if (type === 'movies' && CFG.MOVIE_SORT_OPTIONS && CFG.MOVIE_SORT_OPTIONS.length) {
            var activeSort = opts.activeSort || 'popularidad';
            langBar += '<span class="filter-label-pill">Ordenar:</span>';
            for (i = 0; i < CFG.MOVIE_SORT_OPTIONS.length; i++) {
                var so = CFG.MOVIE_SORT_OPTIONS[i];
                langBar += '<button class="filter-chip' + (activeSort === so.id ? ' active' : '') + ' focusable" data-zone="content" data-action="movie-sort" data-sort="' + escapeHtml(so.id) + '">' + escapeHtml(so.label) + '</button>';
            }
        }

        function matchesVodYear(item, yFilter) {
            if (!yFilter || yFilter === 'ALL') { return true; }
            var y = parseInt(String(item.year || '').substring(0, 4), 10);
            if (!y || isNaN(y)) { return false; }
            if (yFilter === '2020+') { return y >= 2020; }
            if (yFilter === '2000-2019') { return y >= 2000 && y <= 2019; }
            if (yFilter === '1980-1999') { return y >= 1980 && y <= 1999; }
            if (yFilter === 'CLASICOS') { return y < 1980; }
            return true;
        }

        var isUpcomingTab = (activeTab === 'upcoming');
        var filtered = [];
        for (i = 0; i < items.length; i++) {
            var it = items[i];
            var playableOk = isUpcomingTab || it.isPlayable || !!it.url || !!it.isArchiveVod || (it.mirrors && it.mirrors.length > 0);
            if (playableOk && itemHasVodLanguage(it, activeLang) && matchesVodYear(it, activeYear)) {
                filtered.push(it);
            }
        }

        var bannerHtml = '';

        var gridInner = '';
        if (isLoading) {
            gridInner = '<div class="inline-loader-banner"><div class="inline-spinner"></div><div class="inline-loader-text">Cargando catalogo actualizado...</div></div>';
        } else {
            gridInner = buildPaginatedGridHtml(filtered, favs, cols, isPoster, type, visibleLimit);
            if (hasMoreRemote && filtered.length <= visibleLimit) {
                gridInner += (
                    '<div class="load-more-row">' +
                        '<button class="btn-load-more focusable" id="btn-load-more" data-zone="content" data-action="load-more">Cargar mas desde TMDB (+20)</button>' +
                    '</div>'
                );
            }
        }

        el('view-container').innerHTML = (
            '<div class="category-view view-fade">' +
                '<div class="section-page-header"><h1 class="section-page-title">' + escapeHtml(title) + '</h1><span class="section-page-sub">' + filtered.length + ' titulos disponibles</span></div>' +
                '<div class="country-bar">' + tabBar + '</div>' +
                '<div class="filter-bar">' + langBar + '</div>' +
                bannerHtml +
                '<div class="grid-viewport"><div class="grid-track" id="active-grid-track">' + gridInner + '</div></div>' +
            '</div>'
        );
        loadVisibleImages();
        return filtered;
    }

    function renderDetailsView(item, related, isFav, favs, activeSeason, savedProgress) {
        setTopbar(item.type === 'anime' ? 'Anime' : (item.type === 'series' ? 'Serie' : 'Detalles'), null);

        var imgSrc = item.poster || item.logo || item.placeholder;
        var backdropHtml = item.backdrop
            ? '<div class="details-backdrop-img" style="background-image:url(\'' + escapeHtml(item.backdrop) + '\');"></div>'
            : '';

        var badgeTxt = item.isLive ? 'EN VIVO' : (item.type === 'anime' ? 'ANIME' : (item.type === 'series' ? 'SERIE' : 'VOD'));
        var genresTxt = (item.genres && item.genres.length) ? item.genres.join(' · ') : (item.category || item.group);
        var castHtml = (item.cast && item.cast.length)
            ? '<div class="details-cast">Reparto: ' + escapeHtml(item.cast.join(', ')) + '</div>'
            : '';
        var trailerHtml = item.trailerUrl
            ? '<div class="details-cast">Trailer oficial: ' + escapeHtml(item.trailerUrl) + '</div>'
            : '';

        // Programacion diaria EPG para canales en vivo
        var epgScheduleHtml = '';
        if (item.isLive && window.TizenStream.EPG) {
            var chEpg = window.TizenStream.EPG.getNowNext(item);
            if (chEpg && chEpg.schedule && chEpg.schedule.length > 0) {
                var schRows = '';
                var si;
                for (si = 0; si < chEpg.schedule.length; si++) {
                    var sp = chEpg.schedule[si];
                    schRows += '<div class="epg-schedule-row' + (sp.isNow ? ' is-now' : '') + '"><span>' + escapeHtml(sp.timeRange) + ' · ' + escapeHtml(sp.title) + '</span><span>' + (sp.isNow ? 'EN EMISION' : '') + '</span></div>';
                }
                epgScheduleHtml = '<div class="epg-schedule-box"><div class="epg-schedule-title">Programacion del Dia (' + escapeHtml(chEpg.timezone || 'America/Lima') + ')</div>' + schRows + '</div>';
            }
        }

        var itemIsPlayable = !!(item.isLive || item.isPlayable || item.url || item.isArchiveVod || (item.mirrors && item.mirrors.length > 0));
        var hasResume = !!(itemIsPlayable && !item.isLive && !item.isShowGroup && savedProgress && savedProgress.currentMs > 5000);
        var playLabel = 'Reproducir';
        if (item.isShowGroup && itemIsPlayable) {
            playLabel = 'Reproducir T' + (activeSeason || 1) + ' E01';
        }

        var availabilityPill = item.isLive
            ? ''
            : (itemIsPlayable
                ? '<span class="pill-badge pill-badge-playable">&#9654; Disponible</span>'
                : '<span class="pill-badge pill-badge-catalog">Proximamente</span>');

        var catalogNoticeHtml = '';

        var sagasHtml = '';
        if (item.sagas && item.sagas.length > 0) {
            var sgPills = '';
            var sgi;
            for (sgi = 0; sgi < item.sagas.length; sgi++) {
                sgPills += '<span class="saga-pill">' + escapeHtml(item.sagas[sgi]) + '</span>';
            }
            sagasHtml = '<div class="sagas-strip">' + sgPills + '</div>';
        }

        var primaryActionBtn = '';
        if (itemIsPlayable) {
            if (hasResume) {
                primaryActionBtn =
                    '<button class="btn-primary focusable" id="details-play-btn" data-zone="content" data-action="resume-item" data-item-id="' + escapeHtml(item.id) + '">&#9654; Continuar viendo (' + (savedProgress.percent || 0) + '%)</button>' +
                    '<button class="btn-secondary focusable" data-zone="content" data-action="play-now" data-item-id="' + escapeHtml(item.id) + '">&#9654; Reproducir</button>';
            } else {
                primaryActionBtn = '<button class="btn-primary focusable" id="details-play-btn" data-zone="content" data-action="play-now" data-item-id="' + escapeHtml(item.id) + '">&#9654; ' + escapeHtml(playLabel) + '</button>';
            }
        }

        var seasonsHtml = '';
        if (item.isShowGroup && item.seasonNumbers && item.seasonNumbers.length > 0) {
            var selS = item.seasons[String(activeSeason)] ? activeSeason : item.seasonNumbers[0];
            var sTabs = '';
            var s;
            for (s = 0; s < item.seasonNumbers.length; s++) {
                var sn = item.seasonNumbers[s];
                sTabs += '<button class="season-tab' + (sn === selS ? ' active' : '') + ' focusable" data-zone="content" data-action="select-season" data-season="' + sn + '">Temporada ' + sn + '</button>';
            }

            var eps = item.seasons[String(selS)] || [];
            var epCards = '';
            var e;
            for (e = 0; e < eps.length; e++) {
                var ep = eps[e];
                var epPlayable = !!(ep.isPlayable || ep.url || (ep.mirrors && ep.mirrors.length > 0));
                var epThumb = ep.poster || ep.backdrop || item.backdrop || item.poster || item.placeholder;
                var epCode = 'E' + (ep.episodeNumber < 10 ? '0' : '') + (ep.episodeNumber || (e + 1));
                var epProg = (window.TizenStream.Storage && typeof window.TizenStream.Storage.getProgressFor === 'function')
                    ? window.TizenStream.Storage.getProgressFor(ep.id)
                    : null;
                var epPct = epProg ? (epProg.percent || 0) : 0;
                var epWatched = !!(epProg && (epProg.watched || epPct >= 92));
                var epTag = epWatched ? '&#10003; Visto' : (epPct > 0 ? (epPct + '%') : (epPlayable ? 'HD' : 'Pronto'));
                var epProgBar = (epPct > 0 && !epWatched)
                    ? '<div class="continue-progress-track"><div class="continue-progress-fill" style="width:' + epPct + '%;"></div></div>'
                    : '';
                epCards += (
                    '<button class="episode-card focusable" data-zone="content" data-action="' + (epPlayable ? 'play-episode' : 'catalog-only-notice') + '" data-item-id="' + escapeHtml(ep.id) + '" data-season="' + selS + '" data-ep-index="' + e + '">' +
                        '<div class="episode-thumb-box">' +
                            '<img src="' + escapeHtml(epThumb) + '" onerror="this.src=\'' + item.placeholder + '\'" alt="' + escapeHtml(epCode) + '">' +
                            '<span class="episode-dur-tag">' + epTag + '</span>' +
                            epProgBar +
                        '</div>' +
                        '<div class="episode-card-info">' +
                            '<div class="episode-card-code">' + escapeHtml(epCode) + '</div>' +
                            '<div class="episode-card-title">' + escapeHtml(ep.episodeTitle || ep.title) + '</div>' +
                        '</div>' +
                    '</button>'
                );
            }

            seasonsHtml = (
                '<section class="seasons-section">' +
                    '<div class="carousel-header">' +
                        '<h2 class="carousel-title with-accent">Temporadas y episodios</h2>' +
                        '<span class="carousel-count">' + eps.length + ' capitulos</span>' +
                    '</div>' +
                    '<div class="season-tabs">' + sTabs + '</div>' +
                    '<div class="episodes-cards-viewport"><div class="episodes-cards-track">' + epCards + '</div></div>' +
                '</section>'
            );
        }

        var serversHtml = '';
        if (!item.isShowGroup && item.mirrorObjects && item.mirrorObjects.length > 0) {
            var sChips = '';
            var mi;
            for (mi = 0; mi < item.mirrorObjects.length; mi++) {
                var mo = item.mirrorObjects[mi];
                sChips += '<button class="server-chip focusable" data-zone="content" data-action="play-mirror" data-item-id="' + escapeHtml(item.id) + '" data-mirror-index="' + mi + '">' + escapeHtml(mo.server + (mo.lang ? ' · ' + mo.lang : '')) + '</button>';
            }
            serversHtml = (
                '<div class="servers-row-wrap">' +
                    '<div class="servers-row-label">Servidores disponibles (auto-failover activo)</div>' +
                    '<div class="servers-chips-row">' + sChips + '</div>' +
                '</div>'
            );
        }

        var relHtml = (related && related.length)
            ? buildCarouselHtml('Contenido relacionado', related, favs, true, 'related', false)
            : '';

        var langLabel = (item.vodLanguages && item.vodLanguages.length) ? item.vodLanguages[0] : (item.language || 'Original');
        if (langLabel === 'Latino') { langLabel = 'Espanol latino'; }
        var metaLineParts = [];
        if (item.year) { metaLineParts.push(escapeHtml(item.year)); }
        if (genresTxt) { metaLineParts.push(escapeHtml(genresTxt)); }
        var certBadge = '<span class="details-cert-pill">' + escapeHtml(item.format || 'HD') + '</span>';

        el('view-container').innerHTML = (
            '<div class="vertical-scroll-track view-fade">' +
                '<div class="details-hero">' +
                    backdropHtml +
                    '<div class="details-backdrop-mask"></div>' +
                    '<div class="details-top-row">' +
                        '<div class="details-poster-box' + (item.isLive ? ' live-box' : '') + '">' +
                            '<img class="' + (item.isLive ? 'logo-contain' : '') + '" src="' + escapeHtml(imgSrc) + '" onerror="this.src=\'' + item.placeholder + '\'" alt="' + escapeHtml(item.title) + '">' +
                        '</div>' +
                        '<div class="details-meta">' +
                            '<h1 class="details-title">' + escapeHtml(item.title) + '</h1>' +
                            '<div class="details-meta-line">' + metaLineParts.join(' &nbsp;|&nbsp; ') + certBadge + '</div>' +
                            sagasHtml +
                            '<p class="details-desc">' + escapeHtml(item.description) + '</p>' +
                            '<div class="details-status-pills">' +
                                '<span class="detail-lang-pill">&#128266; ' + escapeHtml(langLabel) + '</span>' +
                                (itemIsPlayable ? '<span class="detail-avail-pill">&#10003; Disponible para reproducir</span>' : '<span class="detail-lang-pill">Proximamente</span>') +
                            '</div>' +
                            castHtml +
                            trailerHtml +
                        '</div>' +
                    '</div>' +
                    '<div class="details-actions">' +
                        primaryActionBtn +
                        '<button class="btn-secondary focusable" id="details-fav-btn" data-zone="content" data-action="toggle-fav" data-item-id="' + escapeHtml(item.id) + '">' + (isFav ? '&#9829; En favoritos' : '&#9825; Agregar a favoritos') + '</button>' +
                        '<button class="btn-secondary focusable" data-zone="content" data-action="go-back">Volver</button>' +
                    '</div>' +
                    serversHtml +
                    epgScheduleHtml +
                '</div>' +
                seasonsHtml +
                relHtml +
            '</div>'
        );
        loadVisibleImages();
    }

    function renderSearchView(query, results, favs, visibleLimit, searchScope, recentSearches) {
        setTopbar('Buscador Inteligente', null);
        setActiveSidebar('search');
        var scope = searchScope || 'all';

        var vk = '';
        var r;
        var c;
        for (r = 0; r < VK_ROWS.length; r++) {
            vk += '<div class="vk-row">';
            for (c = 0; c < VK_ROWS[r].length; c++) {
                var k = VK_ROWS[r][c];
                vk += '<button class="vk-key' + (k.length > 1 ? ' vk-key-wide' : '') + ' focusable" data-zone="content" data-action="vk-key" data-key="' + escapeHtml(k) + '">' + escapeHtml(k) + '</button>';
            }
            vk += '</div>';
        }

        var suggestions = (recentSearches && recentSearches.length > 0)
            ? recentSearches.slice(0, 6)
            : ['Peru', 'Noticias', 'Deportes', 'Infantil', 'Sci-Fi', 'Sherlock'];
        var sugHtml = '';
        var si;
        for (si = 0; si < suggestions.length; si++) {
            sugHtml += '<button class="recent-search-chip focusable" data-zone="content" data-action="search-suggest" data-query="' + escapeHtml(suggestions[si]) + '">' + escapeHtml(suggestions[si]) + '</button>';
        }

        var scopeChips =
            '<button class="filter-chip' + (scope === 'all' ? ' active' : '') + ' focusable" data-zone="content" data-action="search-scope" data-scope="all">Todos</button>' +
            '<button class="filter-chip' + (scope === 'playable' ? ' active' : '') + ' focusable" data-zone="content" data-action="search-scope" data-scope="playable">&#9654; Reproducibles</button>' +
            '<button class="filter-chip' + (scope === 'live' ? ' active' : '') + ' focusable" data-zone="content" data-action="search-scope" data-scope="live">TV en Vivo</button>' +
            '<button class="filter-chip' + (scope === 'movies' ? ' active' : '') + ' focusable" data-zone="content" data-action="search-scope" data-scope="movies">Peliculas</button>' +
            '<button class="filter-chip' + (scope === 'series' ? ' active' : '') + ' focusable" data-zone="content" data-action="search-scope" data-scope="series">Series/Anime</button>';

        el('view-container').innerHTML = (
            '<div class="search-view view-fade">' +
                '<div class="search-left">' +
                    '<input id="search-input" class="search-input-box focusable" data-zone="content" data-action="search-input" type="text" placeholder="Buscar canales, peliculas, series, actores o pais..." value="' + escapeHtml(query) + '">' +
                    '<div class="vk-grid">' + vk + '</div>' +
                    '<div class="recent-search-bar">' + sugHtml + '</div>' +
                '</div>' +
                '<div class="search-right">' +
                    '<div class="search-filter-bar">' + scopeChips + '</div>' +
                    '<div class="search-results-header" id="search-results-header">Resultados (' + results.length + ')</div>' +
                    '<div class="grid-viewport"><div class="grid-track" id="search-results-grid">' + buildPaginatedGridHtml(results, favs, 3, false, 'search', visibleLimit) + '</div></div>' +
                '</div>' +
            '</div>'
        );
        loadVisibleImages();
    }

    function updateSearchResults(query, results, favs, visibleLimit) {
        var inp = el('search-input');
        var hdr = el('search-results-header');
        var grid = el('search-results-grid');
        if (inp && inp.value !== query) { inp.value = query; }
        if (hdr) { hdr.textContent = 'Resultados (' + results.length + ')'; }
        if (grid) {
            grid.style.webkitTransform = 'translate3d(0, 0, 0)';
            grid.style.transform = 'translate3d(0, 0, 0)';
            grid.innerHTML = buildPaginatedGridHtml(results, favs, 3, false, 'search', visibleLimit);
            loadVisibleImages();
        }
    }

    function renderFavoritesView(favItems, favs, visibleLimit) {
        setTopbar('Favoritos', null);
        setActiveSidebar('favorites');
        el('view-container').innerHTML = (
            '<div class="category-view view-fade">' +
                '<div class="section-page-header"><h1 class="section-page-title">Favoritos</h1><span class="section-page-sub">' + (favItems ? favItems.length : 0) + ' guardados</span></div>' +
                '<div class="grid-viewport"><div class="grid-track" id="active-grid-track">' + buildPaginatedGridHtml(favItems, favs, 5, false, 'favorites', visibleLimit) + '</div></div>' +
            '</div>'
        );
        loadVisibleImages();
    }

    function renderSimpleCollectionView(sectionId, title, items, favs, visibleLimit, isContinueMode, isLoading) {
        setTopbar(title, null);
        setActiveSidebar(sectionId);
        var body = '';
        if (isLoading) {
            body = '<div class="inline-loader-banner"><div class="inline-spinner"></div><div class="inline-loader-text">Cargando ' + escapeHtml(title) + '...</div></div>';
        } else if (isContinueMode) {
            if (!items || items.length === 0) {
                body = '<div class="empty-state"><div class="empty-state-title">Sin reproducciones pendientes</div><div class="empty-state-desc">Cuando pauses una pelicula o episodio, aparecera aqui para continuar donde lo dejaste.</div></div>';
            } else {
                var i;
                var c;
                for (i = 0; i < items.length; i += 5) {
                    body += '<div class="grid-row">';
                    for (c = 0; c < 5 && (i + c) < items.length; c++) {
                        body += buildCardHtml(items[i + c], !!favs[items[i + c].id], false, 'continue', i + c, items[i + c].percent);
                    }
                    body += '</div>';
                }
            }
        } else {
            var usePoster = (sectionId === 'peruvian_series');
            body = buildPaginatedGridHtml(items, favs, usePoster ? 7 : 5, usePoster, sectionId, visibleLimit);
        }
        el('view-container').innerHTML = (
            '<div class="category-view view-fade">' +
                '<div class="section-page-header"><h1 class="section-page-title">' + escapeHtml(title) + '</h1><span class="section-page-sub">' + (items ? items.length : 0) + ' disponibles</span></div>' +
                '<div class="grid-viewport"><div class="grid-track" id="active-grid-track">' + body + '</div></div>' +
            '</div>'
        );
        loadVisibleImages();
    }

    function renderSettingsView(settings, deviceInfo, catalog, activeTab, resolverStatus, optsDiag) {
        setTopbar('Ajustes', catalog.sourceName);
        setActiveSidebar('settings');

        var tab = activeTab || 'public';
        var rStatus = resolverStatus || { state: 'idle', text: 'Sin verificar' };
        var formBody = '';
        var sources = settings.sources || [];
        var i;

        function buildPublicTogglesBlock(title, groupKey) {
            var defs = CFG.getPublicListsByGroup(groupKey);
            var pubMap = settings.enabledPublicLists || {};
            var chips = '';
            var k;
            for (k = 0; k < defs.length; k++) {
                var d = defs[k];
                var on = !!pubMap[d.id];
                chips += '<button class="pub-toggle-chip' + (on ? ' enabled' : '') + ' focusable" data-zone="content" data-action="toggle-public-list" data-pub-id="' + d.id + '">' + (on ? '&#10003; ' : '') + escapeHtml(d.label) + '</button>';
            }
            return (
                '<div class="public-group-block">' +
                    '<div class="public-group-title">' + escapeHtml(title) + '</div>' +
                    '<div class="public-chips-row">' + chips + '</div>' +
                '</div>'
            );
        }

        function buildSourcesList(filterType) {
            var html = '';
            var count = 0;
            for (i = 0; i < sources.length; i++) {
                var s = sources[i];
                if (filterType && s.type !== filterType) { continue; }
                count++;
                var sub = (window.TizenStream.Storage && typeof window.TizenStream.Storage.maskSourceForDisplay === 'function')
                    ? window.TizenStream.Storage.maskSourceForDisplay(s)
                    : (s.type === 'm3u' ? s.url : (s.server + ' (protegido)'));
                html += (
                    '<div class="source-item-row">' +
                        '<div class="source-item-meta">' +
                            '<div class="source-item-name">' + escapeHtml(s.name) + '</div>' +
                            '<div class="source-item-sub">' + escapeHtml(sub) + '</div>' +
                        '</div>' +
                        '<div class="source-item-actions">' +
                            '<button class="btn-mini focusable" data-zone="content" data-action="sync-source" data-source-id="' + escapeHtml(s.id) + '">Actualizar</button>' +
                            '<button class="btn-mini focusable" data-zone="content" data-action="edit-source" data-source-id="' + escapeHtml(s.id) + '">Editar</button>' +
                            '<button class="btn-mini' + (s.enabled ? ' btn-mini-on' : '') + ' focusable" data-zone="content" data-action="toggle-source" data-source-id="' + escapeHtml(s.id) + '">' + (s.enabled ? 'Activa' : 'Pausada') + '</button>' +
                            '<button class="btn-mini btn-mini-del focusable" data-zone="content" data-action="delete-source" data-source-id="' + escapeHtml(s.id) + '">Eliminar</button>' +
                        '</div>' +
                    '</div>'
                );
            }
            if (count === 0) {
                html = '<div class="source-item-row"><div class="source-item-meta"><div class="source-item-name">Sin fuentes guardadas en esta pestana</div><div class="source-item-sub">Agrega una arriba y pulsa Recargar Catalogo.</div></div></div>';
            }
            return '<div class="sources-list-box">' + html + '</div>';
        }

        var offlineCount = window.TizenStream.Storage ? window.TizenStream.Storage.getOfflineCount() : 0;

        if (tab === 'public') {
            var hideOn = settings.hideOfflineChannels !== false;
            formBody = (
                buildPublicTogglesBlock('Listas Maestras HD / FAST', 'master') +
                buildPublicTogglesBlock('Por Pais (Precarga al inicio)', 'country') +
                buildPublicTogglesBlock('Por Idioma y Canales 24/7', 'category') +
                '<div class="form-actions" style="margin-top:8px;">' +
                    '<button class="btn-primary focusable" data-zone="content" data-action="verify-clean-offline">Verificar y limpiar canales caidos</button>' +
                    '<button class="btn-secondary focusable" data-zone="content" data-action="toggle-hide-offline">Ocultar caidos: ' + (hideOn ? 'SI' : 'NO') + '</button>' +
                    '<button class="btn-secondary focusable" data-zone="content" data-action="reset-offline">Restablecer (' + offlineCount + ')</button>' +
                    '<button class="btn-secondary focusable" data-zone="content" data-action="reload-all">Aplicar</button>' +
                '</div>'
            );
        } else if (tab === 'm3u') {
            formBody = (
                '<div class="form-row-inline">' +
                    '<div class="form-group form-col-sm">' +
                        '<label class="form-label" for="cfg-m3u-name">Nombre Lista M3U</label>' +
                        '<input id="cfg-m3u-name" class="form-input focusable" data-zone="content" type="text" placeholder="Ej: Mi Lista Personal">' +
                    '</div>' +
                    '<div class="form-group form-col-lg">' +
                        '<label class="form-label" for="cfg-m3u-url">URL M3U / M3U8</label>' +
                        '<input id="cfg-m3u-url" class="form-input focusable" data-zone="content" type="text" placeholder="https://ejemplo.com/lista.m3u8">' +
                    '</div>' +
                '</div>' +
                '<div class="form-actions">' +
                    '<button class="btn-primary focusable" data-zone="content" data-action="add-m3u">+ Guardar y Sincronizar M3U</button>' +
                    '<button class="btn-secondary focusable" data-zone="content" data-action="reload-all">Recargar Catalogo</button>' +
                '</div>' +
                buildSourcesList('m3u')
            );
        } else if (tab === 'xtream') {
            formBody = (
                '<div class="form-row-inline">' +
                    '<div class="form-group form-col-sm">' +
                        '<label class="form-label" for="cfg-xt-name">Nombre</label>' +
                        '<input id="cfg-xt-name" class="form-input focusable" data-zone="content" type="text" placeholder="Mi Xtream">' +
                    '</div>' +
                    '<div class="form-group form-col-lg">' +
                        '<label class="form-label" for="cfg-xt-server">Servidor (http://host:puerto)</label>' +
                        '<input id="cfg-xt-server" class="form-input focusable" data-zone="content" type="text" placeholder="http://servidor.com:8080">' +
                    '</div>' +
                '</div>' +
                '<div class="form-row-inline">' +
                    '<div class="form-group form-col-sm">' +
                        '<label class="form-label" for="cfg-xt-user">Usuario</label>' +
                        '<input id="cfg-xt-user" class="form-input focusable" data-zone="content" type="text" placeholder="usuario">' +
                    '</div>' +
                    '<div class="form-group form-col-lg">' +
                        '<label class="form-label" for="cfg-xt-pass">Contrasena</label>' +
                        '<input id="cfg-xt-pass" class="form-input focusable" data-zone="content" type="password" placeholder="contrasena">' +
                    '</div>' +
                '</div>' +
                '<div class="form-actions">' +
                    '<button class="btn-primary focusable" data-zone="content" data-action="add-xtream">+ Guardar y Sincronizar Xtream</button>' +
                    '<button class="btn-secondary focusable" data-zone="content" data-action="test-xtream">Probar Conexion</button>' +
                    '<button class="btn-secondary focusable" data-zone="content" data-action="reload-all">Recargar Catalogo</button>' +
                '</div>' +
                buildSourcesList('xtream')
            );
        } else if (tab === 'jellyfin') {
            formBody = (
                '<div class="form-row-inline">' +
                    '<div class="form-group form-col-sm">' +
                        '<label class="form-label" for="cfg-jf-name">Nombre Servidor</label>' +
                        '<input id="cfg-jf-name" class="form-input focusable" data-zone="content" type="text" placeholder="Jellyfin Casa">' +
                    '</div>' +
                    '<div class="form-group form-col-lg">' +
                        '<label class="form-label" for="cfg-jf-server">URL Local Jellyfin</label>' +
                        '<input id="cfg-jf-server" class="form-input focusable" data-zone="content" type="text" placeholder="http://192.168.1.50:8096">' +
                    '</div>' +
                '</div>' +
                '<div class="form-row-inline">' +
                    '<div class="form-group form-col-sm">' +
                        '<label class="form-label" for="cfg-jf-user">User ID</label>' +
                        '<input id="cfg-jf-user" class="form-input focusable" data-zone="content" type="text" placeholder="ID de usuario Jellyfin">' +
                    '</div>' +
                    '<div class="form-group form-col-lg">' +
                        '<label class="form-label" for="cfg-jf-key">API Key Jellyfin</label>' +
                        '<input id="cfg-jf-key" class="form-input focusable" data-zone="content" type="text" placeholder="Token API Key de Jellyfin">' +
                    '</div>' +
                '</div>' +
                '<div class="form-actions">' +
                    '<button class="btn-primary focusable" data-zone="content" data-action="add-jellyfin">+ Conectar Jellyfin</button>' +
                    '<button class="btn-secondary focusable" data-zone="content" data-action="reload-all">Recargar Catalogo</button>' +
                '</div>' +
                buildSourcesList('jellyfin')
            );
        } else if (tab === 'emby_plex') {
            formBody = (
                '<div class="form-row-inline">' +
                    '<div class="form-group form-col-sm">' +
                        '<label class="form-label" for="cfg-ep-type">Tipo de Proveedor</label>' +
                        '<select id="cfg-ep-type" class="form-input focusable" data-zone="content">' +
                            '<option value="emby">Emby Server</option>' +
                            '<option value="plex">Plex Media Server</option>' +
                            '<option value="json">Catalogo JSON Remoto (Incremental)</option>' +
                        '</select>' +
                    '</div>' +
                    '<div class="form-group form-col-lg">' +
                        '<label class="form-label" for="cfg-ep-name">Nombre</label>' +
                        '<input id="cfg-ep-name" class="form-input focusable" data-zone="content" type="text" placeholder="Ej: Mi Plex / Emby / Catalogo JSON">' +
                    '</div>' +
                '</div>' +
                '<div class="form-row-inline">' +
                    '<div class="form-group form-col-lg">' +
                        '<label class="form-label" for="cfg-ep-server">URL del Servidor o Catalogo JSON</label>' +
                        '<input id="cfg-ep-server" class="form-input focusable" data-zone="content" type="text" placeholder="http://servidor:8096 | :32400 | https://.../catalog.json">' +
                    '</div>' +
                    '<div class="form-group form-col-sm">' +
                        '<label class="form-label" for="cfg-ep-user">User ID (solo Emby)</label>' +
                        '<input id="cfg-ep-user" class="form-input focusable" data-zone="content" type="text" placeholder="Opcional en Plex/JSON">' +
                    '</div>' +
                '</div>' +
                '<div class="form-group">' +
                    '<label class="form-label" for="cfg-ep-token">API Key (Emby) o X-Plex-Token (Plex)</label>' +
                    '<input id="cfg-ep-token" class="form-input focusable" data-zone="content" type="password" placeholder="Token / API Key (se guarda cifrado enc_v2)">' +
                '</div>' +
                '<div class="form-actions">' +
                    '<button class="btn-primary focusable" data-zone="content" data-action="add-universal-provider">+ Guardar y Sincronizar</button>' +
                    '<button class="btn-secondary focusable" data-zone="content" data-action="reload-all">Recargar Catalogo</button>' +
                '</div>' +
                buildSourcesList('emby') + buildSourcesList('plex') + buildSourcesList('json')
            );
        } else if (tab === 'resolver') {
            var stCls = rStatus.state === 'online' ? ' resolver-status-online' :
                        (rStatus.state === 'offline' ? ' resolver-status-offline' : '');
            var bStats = catalog.backendStats;
            var curResUrl = settings.resolverUrl || '';
            var parsedHost = '';
            var parsedPort = '8000';
            var mHp = curResUrl.match(/^https?:\/\/([^/:]+)(?::(\d+))?/i);
            if (mHp) {
                parsedHost = mHp[1] || '';
                parsedPort = mHp[2] || '8000';
            }
            var isTizenDev = window.TizenStream.Remote && window.TizenStream.Remote.isTizenDevice();
            var tvWarnHtml = (isTizenDev && (!parsedHost || parsedHost === '127.0.0.1' || parsedHost === 'localhost'))
                ? '<div class="catalog-only-banner">En el televisor Samsung debes ingresar la IP LAN de tu PC (ejemplo: 192.168.1.50) y puerto 8000. Nunca uses 127.0.0.1 ni localhost en el TV.</div>'
                : '';
            var baseAdminUrl = (curResUrl ? curResUrl.replace(/\/+$/, '') : 'http://<IP_DE_TU_PC>:8000') + '/admin';
            var catInfo = bStats ? ('Catalogo backend: ' + bStats.movies + ' peliculas, ' + bStats.series + ' series, ' + bStats.anime + ' anime') : 'Conecta el backend LAN para sincronizar catalogo y proteger claves API';
            var autoRef = typeof settings.autoRefreshMinutes === 'number' ? settings.autoRefreshMinutes : 60;
            var opMode = settings.operationMode || 'auto';
            var parOn = !!settings.parentalEnabled;
            formBody = (
                '<div class="resolver-status-box">' +
                    '<span class="resolver-status-label">' + escapeHtml(catInfo) + '</span>' +
                    '<span class="resolver-status-pill' + stCls + '" id="resolver-status-pill">' + escapeHtml(rStatus.text) + '</span>' +
                '</div>' +
                tvWarnHtml +
                '<div class="form-label">Modo Operativo Hibrido (Independencia de PC)</div>' +
                '<div class="lang-toggle-row" style="margin-bottom:12px;">' +
                    '<button class="source-tab' + (opMode === 'auto' ? ' active' : '') + ' focusable" data-zone="content" data-action="set-op-mode" data-mode="auto">Automatico</button>' +
                    '<button class="source-tab' + (opMode === 'autonomous' ? ' active' : '') + ' focusable" data-zone="content" data-action="set-op-mode" data-mode="autonomous">Autonomo (Sin PC)</button>' +
                    '<button class="source-tab' + (opMode === 'local' ? ' active' : '') + ' focusable" data-zone="content" data-action="set-op-mode" data-mode="local">Servidor Local</button>' +
                    '<button class="source-tab' + (opMode === 'remote' ? ' active' : '') + ' focusable" data-zone="content" data-action="set-op-mode" data-mode="remote">Nube Remota</button>' +
                '</div>' +
                '<div class="admin-url-box">Panel de Administracion Web (sin reinstalar .wgt): <strong>' + escapeHtml(baseAdminUrl) + '</strong></div>' +
                '<div class="form-row-inline">' +
                    '<div class="form-group form-col-lg">' +
                        '<label class="form-label" for="cfg-backend-ip">IP LAN del Servidor Local (ej: 192.168.1.42)</label>' +
                        '<input id="cfg-backend-ip" class="form-input focusable" data-zone="content" type="text" placeholder="192.168.1.42" value="' + escapeHtml(parsedHost) + '">' +
                    '</div>' +
                    '<div class="form-group form-col-sm">' +
                        '<label class="form-label" for="cfg-backend-port">Puerto</label>' +
                        '<input id="cfg-backend-port" class="form-input focusable" data-zone="content" type="text" placeholder="8000" value="' + escapeHtml(parsedPort) + '">' +
                    '</div>' +
                '</div>' +
                '<div class="form-row-inline">' +
                    '<div class="form-group form-col-lg">' +
                        '<label class="form-label" for="cfg-remote-backend">URL Backend Remoto en Nube (opcional, ej: https://mi-app.onrender.com)</label>' +
                        '<input id="cfg-remote-backend" class="form-input focusable" data-zone="content" type="text" placeholder="https://tu-backend.onrender.com" value="' + escapeHtml(settings.remoteBackendUrl || '') + '">' +
                    '</div>' +
                    '<div class="form-group form-col-lg">' +
                        '<label class="form-label" for="cfg-remote-json">URL Catalogo JSON Autonomo (opcional, sin servidor Python)</label>' +
                        '<input id="cfg-remote-json" class="form-input focusable" data-zone="content" type="text" placeholder="https://.../autonomous_catalog.json" value="' + escapeHtml(settings.remoteCatalogJsonUrl || '') + '">' +
                    '</div>' +
                '</div>' +
                '<div class="form-group hidden">' +
                    '<input id="cfg-resolver-url" type="hidden" value="' + escapeHtml(curResUrl) + '">' +
                '</div>' +
                '<div class="form-label">Control Parental (Oculta contenido Terror/Suspenso/+18)</div>' +
                '<div class="form-row-inline" style="margin-bottom:12px;">' +
                    '<div class="form-group form-col-sm">' +
                        '<input id="cfg-parental-pin" class="form-input focusable" data-zone="content" type="text" placeholder="PIN 4 digitos" value="' + escapeHtml(settings.parentalPin || '0000') + '">' +
                    '</div>' +
                    '<div class="form-group form-col-lg">' +
                        '<button class="btn-secondary focusable" data-zone="content" data-action="toggle-parental">' + (parOn ? 'Control Parental: ACTIVADO (Pulsa para desactivar)' : 'Control Parental: DESACTIVADO (Pulsa para activar)') + '</button>' +
                    '</div>' +
                '</div>' +
                '<div class="form-label">Actualizacion Automatica del Catalogo</div>' +
                '<div class="lang-toggle-row" style="margin-bottom:14px;">' +
                    '<button class="source-tab' + (autoRef === 30 ? ' active' : '') + ' focusable" data-zone="content" data-action="set-auto-refresh" data-minutes="30">30 min</button>' +
                    '<button class="source-tab' + (autoRef === 60 ? ' active' : '') + ' focusable" data-zone="content" data-action="set-auto-refresh" data-minutes="60">60 min</button>' +
                    '<button class="source-tab' + (autoRef === 180 ? ' active' : '') + ' focusable" data-zone="content" data-action="set-auto-refresh" data-minutes="180">3 horas</button>' +
                    '<button class="source-tab' + (autoRef === 0 ? ' active' : '') + ' focusable" data-zone="content" data-action="set-auto-refresh" data-minutes="0">Manual</button>' +
                '</div>' +
                '<div class="form-actions" style="margin-bottom:14px;">' +
                    '<button class="btn-primary focusable" data-zone="content" data-action="save-resolver">Guardar y Sincronizar</button>' +
                    '<button class="btn-secondary focusable" data-zone="content" data-action="sync-ota-now">Sincronizar Catalogo Remoto OTA</button>' +
                    '<button class="btn-secondary focusable" data-zone="content" data-action="test-resolver">Probar Conexion</button>' +
                '</div>' +
                '<div class="form-group">' +
                    '<label class="form-label" for="cfg-test-embed-url">Probar URL de Stream Directo (HLS .m3u8 / DASH .mpd / MP4)</label>' +
                    '<input id="cfg-test-embed-url" class="form-input focusable" data-zone="content" type="text" placeholder="https://.../stream.m3u8 o manifest.mpd" value="">' +
                '</div>' +
                '<div class="form-actions">' +
                    '<button class="btn-primary focusable" data-zone="content" data-action="play-test-embed">&#9654; Reproducir Stream</button>' +
                '</div>'
            );
        } else if (tab === 'diagnostics') {
            var qInfo = (window.TizenStream.Storage && typeof window.TizenStream.Storage.getStorageQuotaInfo === 'function')
                ? window.TizenStream.Storage.getStorageQuotaInfo()
                : { usedKb: 0, maxKb: 5120, percent: 0, keysCount: 0 };
            var diagObj = (optsDiag && typeof optsDiag === 'object') ? optsDiag : {};
            var epTotalCount = 0;
            var sPool = (catalog.series || []).concat(catalog.anime || []);
            var si2;
            for (si2 = 0; si2 < sPool.length; si2++) { epTotalCount += (sPool[si2].episodesCount || 0); }
            var avReady = !!(window.TizenStream.Player && typeof window.TizenStream.Player.hasAVPlay === 'function' && window.TizenStream.Player.hasAVPlay());
            var otaSt = (window.TizenStream.UpdateManager && typeof window.TizenStream.UpdateManager.getStatus === 'function')
                ? window.TizenStream.UpdateManager.getStatus()
                : { wgtVersion: CFG.APP_VERSION, otaContentVersion: CFG.OTA_CONTENT_VERSION || '2026.12.18.1', latestContentVersion: CFG.OTA_CONTENT_VERSION || '2026.12.18.1', status: 'idle', lastError: '', signatureAlgorithm: 'RSASSA-PKCS1-v1_5-SHA256' };
            var otaStatusTxt = otaSt.status === 'available' ? 'Actualizacion OTA pendiente (' + otaSt.latestContentVersion + ')' :
                               (otaSt.status === 'wgt_required' ? 'Requiere nuevo paquete WGT' :
                               (otaSt.status === 'up_to_date' ? 'Al dia' :
                               (otaSt.status === 'checking' ? 'Buscando...' :
                               (otaSt.status === 'updated' ? 'Contenido actualizado (' + otaSt.otaContentVersion + ')' :
                               (otaSt.status === 'rolled_back' ? 'Restaurado tras error' :
                               (otaSt.status === 'error' ? (otaSt.lastError || 'Error de red') : 'Verificacion automatica cada 6h'))))));
            var otaRt = window.TizenStream.OtaRuntime || null;
            var otaExecTxt = (otaRt && otaRt.version)
                ? (otaRt.version + ' (Ranura ' + String(otaRt.slot || otaSt.activeSlot || 'A').toUpperCase() + ')')
                : ('Fabrica WGT v' + otaSt.wgtVersion + ' (sin parche OTA activo)');
            var renderUrlDisp = settings.remoteBackendUrl || 'No configurado';
            var renderConnTxt = diagObj.remoteStatus || (settings.remoteBackendUrl ? 'Listo (' + renderUrlDisp + ')' : 'No configurado');
            if (diagObj.remoteLatencyMs) { renderConnTxt += ' · ' + diagObj.remoteLatencyMs + ' ms'; }
            var lastSyncDisp = 'Nunca';
            if (diagObj.lastSyncAt) {
                try {
                    var sd = new Date(diagObj.lastSyncAt);
                    var p2 = function (n) { return (n < 10 ? '0' : '') + n; };
                    lastSyncDisp = p2(sd.getDate()) + '/' + p2(sd.getMonth() + 1) + '/' + sd.getFullYear() + ' ' +
                                   p2(sd.getHours()) + ':' + p2(sd.getMinutes()) + ':' + p2(sd.getSeconds());
                } catch (eSd) { lastSyncDisp = String(diagObj.lastSyncAt); }
            }
            var localCntVal = (typeof diagObj.localTitlesCount === 'number') ? diagObj.localTitlesCount : (catalog.live.length + catalog.movies.length + catalog.series.length + (catalog.anime ? catalog.anime.length : 0));
            var remoteCntVal = (typeof diagObj.remoteTitlesCount === 'number') ? diagObj.remoteTitlesCount : 0;
            var newCntVal = (typeof diagObj.newTitlesAdded === 'number') ? diagObj.newTitlesAdded : 0;
            var syncErrDisp = diagObj.lastSyncError ? diagObj.lastSyncError : 'Ninguno';
            formBody = (
                '<div class="info-row"><span class="info-key">Version OTA ejecutada</span><span class="info-val" id="diag-ota-executed">' + escapeHtml(otaExecTxt) + '</span></div>' +
                '<div class="info-row"><span class="info-key">Estado conexion Render</span><span class="info-val" id="diag-render-status">' + escapeHtml(renderConnTxt) + '</span></div>' +
                '<div class="info-row"><span class="info-key">Titulos locales</span><span class="info-val" id="diag-local-count">' + localCntVal + '</span></div>' +
                '<div class="info-row"><span class="info-key">Titulos remotos (Render)</span><span class="info-val" id="diag-remote-count">' + remoteCntVal + '</span></div>' +
                '<div class="info-row"><span class="info-key">Titulos nuevos incorporados</span><span class="info-val" id="diag-new-count">+' + newCntVal + '</span></div>' +
                '<div class="info-row"><span class="info-key">Ultima sincronizacion</span><span class="info-val" id="diag-last-sync">' + escapeHtml(lastSyncDisp) + '</span></div>' +
                '<div class="info-row"><span class="info-key">Errores de conexion / proceso</span><span class="info-val" id="diag-sync-errors">' + escapeHtml(syncErrDisp) + '</span></div>' +
                '<div class="info-row"><span class="info-key">Catalogo cargado</span><span class="info-val">' + catalog.movies.length + ' pel. · ' + catalog.series.length + ' ser. · ' + (catalog.anime ? catalog.anime.length : 0) + ' anime (' + epTotalCount + ' eps) · ' + catalog.live.length + ' TV</span></div>' +
                '<div class="info-row"><span class="info-key">Modo operativo / Backend local</span><span class="info-val">' + escapeHtml(settings.operationMode || 'auto') + ' · ' + escapeHtml(diagObj.localStatus || rStatus.text || 'Sin probar') + (diagObj.localLatencyMs ? (' (' + diagObj.localLatencyMs + ' ms)') : '') + '</span></div>' +
                '<div class="info-row"><span class="info-key">Cache localStorage</span><span class="info-val">' + qInfo.usedKb + ' KB / ' + qInfo.maxKb + ' KB (' + qInfo.percent + '%, ' + qInfo.keysCount + ' claves)</span></div>' +
                '<div class="info-row"><span class="info-key">Samsung AVPlay / Paquete WGT</span><span class="info-val" id="diag-installed-ver">' + (avReady ? 'AVPlay Hardware' : 'HTML5/HLS.js') + ' · TizenStream TV v' + escapeHtml(otaSt.wgtVersion) + '</span></div>' +
                '<div class="info-row"><span class="info-key">Bootstrap A/B y Firma OTA</span><span class="info-val" id="diag-ab-slot">Ranura ' + escapeHtml(String(otaSt.activeSlot || 'factory').toUpperCase()) + ' (respaldo: ' + escapeHtml(String(otaSt.lastGoodSlot || 'factory').toUpperCase()) + ' · ' + escapeHtml(otaSt.storageBackend || 'factory') + ') · ' + escapeHtml(otaStatusTxt) + '</span></div>' +
                '<div class="form-actions" style="margin-top:18px;">' +
                    '<button class="btn-primary focusable" id="btn-sync-catalog-now" data-zone="content" data-action="sync-catalog-now">Sincronizar catalogo ahora</button>' +
                    '<button class="btn-secondary focusable" id="btn-check-updates-diag" data-zone="content" data-action="check-updates">Buscar actualizaciones</button>' +
                    '<button class="btn-secondary focusable" data-zone="content" data-action="run-diagnostics">Probar conectividad</button>' +
                    '<button class="btn-secondary focusable" data-zone="content" data-action="export-diagnostics">Exportar informe tecnico</button>' +
                '</div>' +
                (diagObj.exportedReport ? ('<div class="settings-hint" style="margin-top:12px;word-break:break-all;">' + escapeHtml(diagObj.exportedReport) + '</div>') : '')
            );
        } else {
            var lang = settings.preferredLang || 'es-MX';
            var qual = settings.preferredQuality || 'auto';
            var epgPresets = CFG.EPG_PRESETS || [];
            var epgPresetBtns = '';
            var epIdx;
            for (epIdx = 0; epIdx < epgPresets.length; epIdx++) {
                epgPresetBtns += '<button class="pub-toggle-chip focusable" data-zone="content" data-action="apply-epg-preset" data-epg-url="' + escapeHtml(epgPresets[epIdx].url) + '">' + escapeHtml(epgPresets[epIdx].label) + '</button>';
            }

            var tzList = CFG.TIMEZONE_OPTIONS || [];
            var curTz = settings.timezone || CFG.DEFAULT_TIMEZONE || 'America/Lima';
            var tzBtns = '';
            var tzi;
            for (tzi = 0; tzi < tzList.length && tzi < 6; tzi++) {
                tzBtns += '<button class="pub-toggle-chip' + (curTz === tzList[tzi].id ? ' enabled' : '') + ' focusable" data-zone="content" data-action="set-timezone" data-tz="' + escapeHtml(tzList[tzi].id) + '">' + escapeHtml(tzList[tzi].label) + '</button>';
            }

            formBody = (
                '<div class="form-label">Idioma Preferido (TMDB + Pista de Audio Automatica)</div>' +
                '<div class="lang-toggle-row" style="margin-bottom:14px;">' +
                    '<button class="source-tab' + (lang === 'es-MX' ? ' active' : '') + ' focusable" data-zone="content" data-action="set-preferred-lang" data-lang="es-MX">Espanol Latino (es-MX)</button>' +
                    '<button class="source-tab' + (lang === 'es-ES' ? ' active' : '') + ' focusable" data-zone="content" data-action="set-preferred-lang" data-lang="es-ES">Espanol Espana (es-ES)</button>' +
                '</div>' +
                '<div class="form-label">Zona Horaria EPG (Predeterminada: America/Lima)</div>' +
                '<div class="public-chips-row" style="margin-bottom:12px;">' + tzBtns + '</div>' +
                '<div class="form-label">Modo de Reproduccion (Estabilidad Smart TV 2017)</div>' +
                '<div class="lang-toggle-row" style="margin-bottom:14px;">' +
                    '<button class="source-tab' + ((settings.playbackMode || 'normal') === 'normal' ? ' active' : '') + ' focusable" data-zone="content" data-action="set-playback-mode" data-mode="normal">Modo Normal (Adaptativo)</button>' +
                    '<button class="source-tab' + (settings.playbackMode === 'fluido' ? ' active' : '') + ' focusable" data-zone="content" data-action="set-playback-mode" data-mode="fluido">Modo Fluido (720p · Bajo RAM)</button>' +
                '</div>' +
                '<div class="form-label">Calidad de Video Preferida (Aplicada automaticamente al reproducir)</div>' +
                '<div class="lang-toggle-row" style="margin-bottom:14px;">' +
                    '<button class="source-tab' + (qual === 'max' ? ' active' : '') + ' focusable" data-zone="content" data-action="set-preferred-quality" data-quality="max">Maxima</button>' +
                    '<button class="source-tab' + (qual === 'auto' ? ' active' : '') + ' focusable" data-zone="content" data-action="set-preferred-quality" data-quality="auto">Auto</button>' +
                    '<button class="source-tab' + (qual === '720' ? ' active' : '') + ' focusable" data-zone="content" data-action="set-preferred-quality" data-quality="720">720p</button>' +
                    '<button class="source-tab' + (qual === '480' ? ' active' : '') + ' focusable" data-zone="content" data-action="set-preferred-quality" data-quality="480">480p</button>' +
                '</div>' +
                '<div class="form-label">Seccion +18 (Oculta por defecto · Protegida por PIN Parental)</div>' +
                '<div class="form-group" style="margin-bottom:14px;">' +
                    '<input id="cfg-adult18-pin" class="form-input focusable" data-zone="content" type="password" maxlength="4" placeholder="PIN actual (predeterminado: 0000)" value="">' +
                    '<div class="form-actions" style="margin-top:8px;">' +
                        '<button class="btn-secondary focusable" id="btn-toggle-adult18" data-zone="content" data-action="toggle-adult18-visibility">' + (settings.adultSectionVisible ? 'Ocultar seccion +18' : 'Mostrar seccion +18 (requiere PIN)') + '</button>' +
                    '</div>' +
                '</div>' +
                '<div class="form-group">' +
                    '<label class="form-label" for="cfg-tmdb-key">TMDB API Key v3 (Opcional - Posters HD y Sinopsis)</label>' +
                    '<input id="cfg-tmdb-key" class="form-input focusable" data-zone="content" type="text" placeholder="Pega tu API Key de api.themoviedb.org" value="' + escapeHtml(settings.tmdbApiKey || '') + '">' +
                '</div>' +
                '<div class="form-label">Presets Rapidos Guia EPG XMLTV</div>' +
                '<div class="public-chips-row">' + epgPresetBtns + '</div>' +
                '<div class="form-group">' +
                    '<label class="form-label" for="cfg-epg-url">URL Guia EPG XMLTV (personalizada o preset)</label>' +
                    '<input id="cfg-epg-url" class="form-input focusable" data-zone="content" type="text" placeholder="https://ejemplo.com/guia.xml" value="' + escapeHtml(settings.epgUrl || '') + '">' +
                '</div>' +
                '<div class="form-actions">' +
                    '<button class="btn-primary focusable" data-zone="content" data-action="save-meta-epg">Guardar y Aplicar</button>' +
                    '<button class="btn-secondary focusable" data-zone="content" data-action="clear-tmdb-cache">Limpiar Cache TMDB</button>' +
                    '<button class="btn-danger focusable" data-zone="content" data-action="clear-history">Borrar Historial y Favs</button>' +
                '</div>'
            );
        }

        var epgStats = window.TizenStream.EPG.getStats();
        var langDisplay = (settings.preferredLang === 'es-ES') ? 'Espanol Espana (es-ES)' : 'Espanol Latino (es-MX)';
        var qualDisplay = settings.preferredQuality === 'max' ? 'Maxima' :
                          (settings.preferredQuality === '720' ? '720p' :
                          (settings.preferredQuality === '480' ? '480p' : 'Auto'));

        el('view-container').innerHTML = (
            '<div class="settings-view view-fade">' +
                '<div class="section-page-header"><h1 class="section-page-title">Configuracion</h1><span class="version-badge-subtle">v' + CFG.APP_VERSION + ' · Samsung UN50MU6103</span></div>' +
                '<div class="settings-layout">' +
                    '<div class="settings-panel">' +
                        '<div class="settings-section-title">Configuracion de Fuentes e Idioma</div>' +
                        '<div class="source-tabs">' +
                            '<button class="source-tab' + (tab === 'public' ? ' active' : '') + ' focusable" data-zone="content" data-action="settings-tab" data-tab="public">Catalogo</button>' +
                            '<button class="source-tab' + (tab === 'm3u' ? ' active' : '') + ' focusable" data-zone="content" data-action="settings-tab" data-tab="m3u">M3U</button>' +
                            '<button class="source-tab' + (tab === 'xtream' ? ' active' : '') + ' focusable" data-zone="content" data-action="settings-tab" data-tab="xtream">Xtream</button>' +
                            '<button class="source-tab' + (tab === 'jellyfin' ? ' active' : '') + ' focusable" data-zone="content" data-action="settings-tab" data-tab="jellyfin">Jellyfin</button>' +
                            '<button class="source-tab' + (tab === 'emby_plex' ? ' active' : '') + ' focusable" data-zone="content" data-action="settings-tab" data-tab="emby_plex">Emby / Plex / JSON</button>' +
                            '<button class="source-tab' + (tab === 'resolver' ? ' active' : '') + ' focusable" data-zone="content" data-action="settings-tab" data-tab="resolver">Resolver / Proxy</button>' +
                            '<button class="source-tab' + (tab === 'meta' ? ' active' : '') + ' focusable" data-zone="content" data-action="settings-tab" data-tab="meta">Idioma / TMDB</button>' +
                            '<button class="source-tab' + (tab === 'diagnostics' ? ' active' : '') + ' focusable" data-zone="content" data-action="settings-tab" data-tab="diagnostics">Diagnostico</button>' +
                        '</div>' +
                        formBody +
                    '</div>' +
                    '<div class="settings-side">' +
                        '<div class="settings-section-title">Informacion del Sistema</div>' +
                        (function () {
                            var oSt = (window.TizenStream.UpdateManager && typeof window.TizenStream.UpdateManager.getStatus === 'function')
                                ? window.TizenStream.UpdateManager.getStatus()
                                : { wgtVersion: CFG.APP_VERSION, otaContentVersion: CFG.OTA_CONTENT_VERSION || '2026.12.18.1', latestContentVersion: CFG.OTA_CONTENT_VERSION || '2026.12.18.1' };
                            return (
                                '<div class="info-row"><span class="info-key">Paquete WGT</span><span class="info-val">v' + escapeHtml(oSt.wgtVersion) + '</span></div>' +
                                '<div class="info-row"><span class="info-key">Contenido OTA</span><span class="info-val">' + escapeHtml(oSt.otaContentVersion) + '</span></div>' +
                                '<div class="info-row"><span class="info-key">Ultimo OTA disponible</span><span class="info-val">' + escapeHtml(oSt.latestContentVersion) + '</span></div>' +
                                '<div class="form-actions" style="margin:10px 0 14px 0;"><button class="btn-secondary focusable" id="btn-check-updates-side" data-zone="content" data-action="check-updates">Buscar actualizaciones</button></div>'
                            );
                        })() +
                        '<div class="info-row"><span class="info-key">Hardware</span><span class="info-val">' + escapeHtml(deviceInfo.platform) + '</span></div>' +
                        '<div class="info-row"><span class="info-key">Motor Video</span><span class="info-val">' + escapeHtml(deviceInfo.engine) + '</span></div>' +
                        '<div class="info-row"><span class="info-key">Idioma Audio/UI</span><span class="info-val">' + escapeHtml(langDisplay) + '</span></div>' +
                        '<div class="info-row"><span class="info-key">Calidad Preferida</span><span class="info-val">' + escapeHtml(qualDisplay) + '</span></div>' +
                        '<div class="info-row"><span class="info-key">TV en Vivo</span><span class="info-val">' + catalog.live.length + ' (' + (catalog.deduplicatedCount || 0) + ' dup. unidos)</span></div>' +
                        '<div class="info-row"><span class="info-key">Peliculas / Series</span><span class="info-val">' + catalog.movies.length + ' / ' + catalog.series.length + '</span></div>' +
                        '<div class="info-row"><span class="info-key">TMDB API</span><span class="info-val">' + (window.TizenStream.Metadata && window.TizenStream.Metadata.isBackendProtected() ? 'Protegida en Backend' : (settings.tmdbApiKey ? 'Clave local' : 'No configurada')) + '</span></div>' +
                        '<div class="info-row"><span class="info-key">Backend / Modo</span><span class="info-val">' + escapeHtml((settings.operationMode === 'autonomous' ? 'Autonomo TV' : (rStatus.state === 'online' ? 'En linea' : 'Autonomo (Respaldo)'))) + '</span></div>' +
                        '<div class="info-row"><span class="info-key">Control Parental</span><span class="info-val">' + (settings.parentalEnabled ? 'Activado' : 'Desactivado') + '</span></div>' +
                        (function () {
                            var rm = (window.TizenStream.Storage && typeof window.TizenStream.Storage.getRemoteSyncMeta === 'function')
                                ? window.TizenStream.Storage.getRemoteSyncMeta()
                                : null;
                            if (!rm || !rm.syncedAt) {
                                return '<div class="info-row"><span class="info-key">Ultima Sync OTA</span><span class="info-val">Pendiente</span></div>';
                            }
                            var dt = new Date(rm.syncedAt);
                            var hh = (dt.getHours() < 10 ? '0' : '') + dt.getHours();
                            var mm = (dt.getMinutes() < 10 ? '0' : '') + dt.getMinutes();
                            return '<div class="info-row"><span class="info-key">Ultima Sync OTA</span><span class="info-val">' + hh + ':' + mm + ' (' + (rm.itemsCount || 0) + ' items)</span></div>';
                        })() +
                        '<div class="info-row"><span class="info-key">Guia EPG</span><span class="info-val">' + (epgStats.loaded ? (epgStats.programmes + ' prog.') : 'Opcional XMLTV') + '</span></div>' +
                        (function () {
                            var errs = (window.TizenStream.Storage && typeof window.TizenStream.Storage.getPlaybackErrors === 'function')
                                ? window.TizenStream.Storage.getPlaybackErrors()
                                : [];
                            var htmlE = '<div class="info-row"><span class="info-key">Errores reproduccion</span><span class="info-val">' + errs.length + ' reg.</span></div>';
                            if (errs.length > 0) {
                                htmlE += '<div class="settings-hint" style="margin-top:8px;">Ultimo error: ' + escapeHtml(errs[0].title + ' (' + errs[0].code + '): ' + errs[0].message) + '</div>' +
                                    '<div class="form-actions" style="margin-top:8px;"><button class="btn-secondary focusable" data-zone="content" data-action="clear-playback-errors">Limpiar registro de errores</button></div>';
                            }
                            return htmlE;
                        })() +
                        '<div class="settings-hint">TizenStream TV funciona de forma autonoma con catalogo remoto verificado y actualizacion automatica.</div>' +
                    '</div>' +
                '</div>' +
            '</div>'
        );
    }

    function renderNovelasView(origin, items, favs, visibleLimit) {
        setTopbar('Novelas', origin + ' · ' + (items ? items.length : 0) + ' titulos');
        setActiveSidebar('novelas');
        var origins = CFG.NOVELA_ORIGINS || ['Todas', 'Peruanas', 'Mexicanas', 'Colombianas', 'Turcas', 'Otras'];
        var bar = '';
        var i;
        for (i = 0; i < origins.length; i++) {
            var oName = origins[i];
            bar += '<button class="filter-chip' + (origin === oName ? ' active' : '') + ' focusable" data-zone="content" data-action="novela-origin" data-origin="' + escapeHtml(oName) + '">' + escapeHtml(oName) + '</button>';
        }
        var slice = (items || []).slice(0, visibleLimit || CFG.PAGE_SIZE);
        var gridHtml = '';
        if (slice.length === 0) {
            gridHtml = '<div class="empty-state">No hay novelas reproducibles disponibles en la categoria ' + escapeHtml(origin) + '. Puedes incorporar proveedores autorizados desde Configuracion.</div>';
        } else {
            gridHtml = '<div class="grid-track" id="active-grid-track">';
            for (i = 0; i < slice.length; i++) {
                gridHtml += buildCard(slice[i], { isFavorite: !!favs[slice[i].id], isPoster: true, rowIndex: Math.floor(i / 6), colIndex: i % 6 });
            }
            gridHtml += '</div>';
        }
        el('view-container').innerHTML = (
            '<div class="section-view view-fade">' +
                '<div class="section-page-header"><h1 class="section-page-title">Novelas</h1><span class="version-badge-subtle">' + escapeHtml(origin) + ' · ' + (items ? items.length : 0) + '</span></div>' +
                '<div class="filter-bar">' + bar + '</div>' +
                gridHtml +
            '</div>'
        );
        loadVisibleImages();
    }

    function renderAdult18View(unlocked, items, favs, visibleLimit) {
        setTopbar('+18', unlocked ? ((items ? items.length : 0) + ' titulos') : 'Protegido por PIN');
        setActiveSidebar('adult18');
        if (!unlocked) {
            el('view-container').innerHTML = (
                '<div class="section-view view-fade">' +
                    '<div class="section-page-header"><h1 class="section-page-title">+18 · Acceso Protegido</h1></div>' +
                    '<div class="settings-panel" style="max-width:620px;margin:28px auto;">' +
                        '<div class="settings-section-title">Control Parental Obligatorio</div>' +
                        '<div class="settings-hint" style="margin-bottom:16px;">Ingresa tu PIN de 4 digitos para acceder al contenido exclusivamente para adultos (+18).</div>' +
                        '<div class="form-group">' +
                            '<label class="form-label" for="adult18-pin-input">PIN Parental (predeterminado: 0000)</label>' +
                            '<input id="adult18-pin-input" class="form-input focusable" data-zone="content" type="password" maxlength="4" placeholder="****" value="">' +
                        '</div>' +
                        '<div class="form-actions">' +
                            '<button class="btn-primary focusable" id="btn-unlock-adult18" data-zone="content" data-action="unlock-adult18-pin">Desbloquear +18</button>' +
                        '</div>' +
                    '</div>' +
                '</div>'
            );
            return;
        }
        var slice = (items || []).slice(0, visibleLimit || CFG.PAGE_SIZE);
        var gridHtml = '';
        var i;
        if (slice.length === 0) {
            gridHtml = '<div class="empty-state">No hay contenido +18 disponible en el catalogo actual.</div>';
        } else {
            gridHtml = '<div class="grid-track" id="active-grid-track">';
            for (i = 0; i < slice.length; i++) {
                gridHtml += buildCard(slice[i], { isFavorite: !!favs[slice[i].id], isPoster: !slice[i].isLive, rowIndex: Math.floor(i / 6), colIndex: i % 6 });
            }
            gridHtml += '</div>';
        }
        el('view-container').innerHTML = (
            '<div class="section-view view-fade">' +
                '<div class="section-page-header"><h1 class="section-page-title">+18 (Solo Adultos)</h1><button class="btn-secondary focusable" data-zone="content" data-action="lock-adult18">Bloquear ahora</button></div>' +
                gridHtml +
            '</div>'
        );
        loadVisibleImages();
    }

    function showGlobalLoader(txt) {
        var lbl = el('global-loader-text');
        if (lbl) { lbl.textContent = txt || 'Cargando...'; }
        setHidden('global-loader', false);
    }

    function hideGlobalLoader() {
        setHidden('global-loader', true);
    }

    function showToast(msg) {
        var t = el('toast');
        if (!t) { return; }
        t.textContent = msg;
        t.className = 'toast';
        if (toastTimer) { clearTimeout(toastTimer); }
        toastTimer = setTimeout(function () {
            t.className = 'toast toast-hidden';
        }, 3200);
    }

    window.TizenStream.UI = {
        renderHome: renderHome,
        updateHeroBanner: updateHeroBanner,
        renderLiveView: renderLiveView,
        renderSportsView: renderSportsView,
        render247View: render247View,
        renderVodGridView: renderVodGridView,
        renderDetailsView: renderDetailsView,
        renderSearchView: renderSearchView,
        updateSearchResults: updateSearchResults,
        renderFavoritesView: renderFavoritesView,
        renderSimpleCollectionView: renderSimpleCollectionView,
        renderNovelasView: renderNovelasView,
        renderAdult18View: renderAdult18View,
        renderSettingsView: renderSettingsView,
        updateStatusBadges: updateStatusBadges,
        loadVisibleImages: loadVisibleImages,
        showGlobalLoader: showGlobalLoader,
        hideGlobalLoader: hideGlobalLoader,
        showToast: showToast
    };
})(window);
