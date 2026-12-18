/* ==========================================================================
   remote.js - Gestor de Control Remoto Samsung Tizen 3.0 y Spatial Navigation
   100% ES5 puro (Chrome 47 / Samsung UN50MU6103)
   ========================================================================== */

(function (window) {
    'use strict';

    window.TizenStream = window.TizenStream || {};

    var KEYS = {
        LEFT: 37,
        UP: 38,
        RIGHT: 39,
        DOWN: 40,
        ENTER: 13,
        RETURN: 10009,
        BACKSPACE: 8,
        ESC: 27,
        PLAY: 415,
        PAUSE: 19,
        PLAY_PAUSE: 10252,
        STOP: 413,
        REWIND: 412,
        FAST_FORWARD: 417,
        CH_UP: 427,
        CH_DOWN: 428,
        VOL_UP: 447,
        VOL_DOWN: 448,
        VOL_MUTE: 449,
        PAGE_UP: 33,
        PAGE_DOWN: 34,
        RED: 403,
        GREEN: 404,
        YELLOW: 405,
        BLUE: 406
    };

    var TIZEN_KEYS = [
        'MediaPlay',
        'MediaPause',
        'MediaPlayPause',
        'MediaStop',
        'MediaRewind',
        'MediaFastForward',
        'ChannelUp',
        'ChannelDown',
        'VolumeUp',
        'VolumeDown',
        'VolumeMute',
        '0', '1', '2', '3', '4', '5', '6', '7', '8', '9',
        'ColorF0Red',
        'ColorF1Green',
        'ColorF2Yellow',
        'ColorF3Blue'
    ];

    var currentEl = null;
    var lastContentEl = null;
    var activeScope = 'app'; // 'app' | 'player' | 'tracks' | 'quality' | 'nextep'
    var handlers = {
        onAction: null,
        onBack: null,
        onMediaKey: null,
        onFocusChange: null
    };

    function isTizenDevice() {
        return typeof window.tizen !== 'undefined' &&
               typeof window.tizen.tvinputdevice !== 'undefined';
    }

    function registerTizenKeys() {
        if (!isTizenDevice()) {
            return;
        }
        var i;
        for (i = 0; i < TIZEN_KEYS.length; i++) {
            try {
                window.tizen.tvinputdevice.registerKey(TIZEN_KEYS[i]);
            } catch (e) {}
        }
    }

    function hasClass(el, cls) {
        if (!el || !el.className) { return false; }
        return (' ' + el.className + ' ').indexOf(' ' + cls + ' ') !== -1;
    }

    function addClass(el, cls) {
        if (!el || hasClass(el, cls)) { return; }
        el.className = (el.className ? el.className + ' ' : '') + cls;
    }

    function removeClass(el, cls) {
        if (!el || !el.className) { return; }
        el.className = (' ' + el.className + ' ').replace(' ' + cls + ' ', ' ').replace(/^\s+|\s+$/g, '');
    }

    function findAncestor(el, className) {
        var node = el;
        while (node && node !== document.body) {
            if (hasClass(node, className)) {
                return node;
            }
            node = node.parentNode;
        }
        return null;
    }

    function isVisibleElement(el) {
        if (!el) { return false; }
        var rect = el.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) {
            return false;
        }
        var node = el;
        while (node && node !== document.body) {
            if (hasClass(node, 'hidden') || hasClass(node, 'osd-hidden')) {
                return false;
            }
            node = node.parentNode;
        }
        return true;
    }

    function getScopeRoot() {
        if (activeScope === 'update') {
            return document.getElementById('update-modal');
        }
        if (activeScope === 'tracks') {
            return document.getElementById('tracks-modal');
        }
        if (activeScope === 'quality') {
            return document.getElementById('quality-modal');
        }
        if (activeScope === 'nextep') {
            return document.getElementById('next-episode-card');
        }
        if (activeScope === 'player') {
            return document.getElementById('player-osd');
        }
        return document.getElementById('app-shell');
    }

    function getFocusableElements(root, zoneFilter) {
        if (!root) { return []; }
        var nodes = root.querySelectorAll('.focusable');
        var list = [];
        var i;
        for (i = 0; i < nodes.length; i++) {
            var el = nodes[i];
            if (zoneFilter && el.getAttribute('data-zone') !== zoneFilter) {
                continue;
            }
            if (isVisibleElement(el)) {
                list.push(el);
            }
        }
        return list;
    }

    function setSidebarExpanded(expanded) {
        var sidebar = document.getElementById('sidebar');
        var scrim = document.getElementById('sidebar-scrim');
        if (sidebar) {
            if (expanded) {
                addClass(sidebar, 'expanded');
            } else {
                removeClass(sidebar, 'expanded');
            }
        }
        if (scrim) {
            if (expanded) {
                addClass(scrim, 'visible');
            } else {
                removeClass(scrim, 'visible');
            }
        }
    }

    // Desplazamiento horizontal suave por GPU (translate3d) manteniendo centrada/visible la tarjeta
    function scrollCarouselForElement(el) {
        var track = findAncestor(el, 'carousel-track') || findAncestor(el, 'episodes-cards-track');
        if (!track) { return; }
        var cards = track.querySelectorAll('.media-card, .episode-card');
        var idx = -1;
        var i;
        for (i = 0; i < cards.length; i++) {
            if (cards[i] === el) {
                idx = i;
                break;
            }
        }
        if (idx === -1) { return; }

        var cardStep = el.offsetWidth + 22;
        var viewportW = 1552;
        var maxOffset = Math.max(0, (cards.length * cardStep) - viewportW + 22);
        var centerOffset = (idx * cardStep) - Math.floor((viewportW - el.offsetWidth) / 2);
        var target = Math.max(0, Math.min(maxOffset, centerOffset));

        track.style.webkitTransform = 'translate3d(' + (-target) + 'px, 0, 0)';
        track.style.transform = 'translate3d(' + (-target) + 'px, 0, 0)';
    }

    function scrollVerticalForElement(el) {
        var vTrack = findAncestor(el, 'vertical-scroll-track');
        if (vTrack) {
            var targetY = 0;
            var hero = findAncestor(el, 'hero-banner') || findAncestor(el, 'details-hero');
            var row = findAncestor(el, 'carousel-row');
            var epRow = findAncestor(el, 'episode-row') || findAncestor(el, 'episode-card');
            var seasons = findAncestor(el, 'seasons-section');

            if (hero) {
                targetY = 0;
            } else if (epRow && seasons) {
                targetY = Math.max(0, seasons.offsetTop + epRow.offsetTop - 260);
            } else if (row) {
                targetY = Math.max(0, row.offsetTop - 110);
            } else {
                targetY = Math.max(0, el.offsetTop - 140);
            }
            var maxScroll = Math.max(0, vTrack.offsetHeight - 910);
            if (targetY > maxScroll) { targetY = maxScroll; }
            vTrack.style.webkitTransform = 'translate3d(0, ' + (-targetY) + 'px, 0)';
            vTrack.style.transform = 'translate3d(0, ' + (-targetY) + 'px, 0)';
            return;
        }

        var gTrack = findAncestor(el, 'grid-track');
        if (gTrack) {
            var gRow = findAncestor(el, 'grid-row') || findAncestor(el, 'load-more-row');
            if (gRow) {
                var gY = Math.max(0, gRow.offsetTop - 28);
                var maxG = Math.max(0, gTrack.offsetHeight - 740);
                if (gY > maxG) { gY = maxG; }
                gTrack.style.webkitTransform = 'translate3d(0, ' + (-gY) + 'px, 0)';
                gTrack.style.transform = 'translate3d(0, ' + (-gY) + 'px, 0)';
            }
        }
    }

    function scrollFilterBarForElement(el) {
        if (!hasClass(el, 'filter-chip')) { return; }
        var bar = findAncestor(el, 'filter-bar') || findAncestor(el, 'country-bar');
        if (!bar) { return; }
        var left = el.offsetLeft - 80;
        bar.scrollLeft = left < 0 ? 0 : left;
    }

    function focusElement(el) {
        if (!el) { return false; }
        if (currentEl && currentEl !== el) {
            removeClass(currentEl, 'focused');
            if (currentEl.tagName === 'INPUT' && typeof currentEl.blur === 'function') {
                currentEl.blur();
            }
        }
        currentEl = el;
        addClass(currentEl, 'focused');

        var zone = currentEl.getAttribute('data-zone');
        if (activeScope === 'app') {
            if (zone === 'sidebar') {
                setSidebarExpanded(true);
            } else {
                setSidebarExpanded(false);
                lastContentEl = currentEl;
            }
        }

        scrollCarouselForElement(currentEl);
        scrollVerticalForElement(currentEl);
        scrollFilterBarForElement(currentEl);

        if (typeof handlers.onFocusChange === 'function') {
            handlers.onFocusChange(currentEl);
        }
        return true;
    }

    function getActiveSidebarElement() {
        return document.querySelector('#sidebar .nav-item.active') ||
               document.querySelector('#sidebar .nav-item');
    }

    function moveInHorizontalRow(direction) {
        if (!currentEl || (direction !== 'left' && direction !== 'right')) {
            return null;
        }
        var parent = currentEl.parentNode;
        if (!parent) { return null; }

        if (hasClass(parent, 'carousel-track') ||
            hasClass(parent, 'episodes-cards-track') ||
            hasClass(parent, 'grid-row') ||
            hasClass(parent, 'filter-bar') ||
            hasClass(parent, 'country-bar') ||
            hasClass(parent, 'season-tabs') ||
            hasClass(parent, 'source-tabs') ||
            hasClass(parent, 'lang-toggle-row') ||
            hasClass(parent, 'public-chips-row') ||
            hasClass(parent, 'servers-chips-row') ||
            hasClass(parent, 'source-item-actions') ||
            hasClass(parent, 'vk-row') ||
            hasClass(parent, 'osd-controls-row') ||
            hasClass(parent, 'hero-actions') ||
            hasClass(parent, 'details-actions') ||
            hasClass(parent, 'next-ep-actions')) {
            var siblings = [];
            var all = parent.querySelectorAll('.focusable');
            var i;
            for (i = 0; i < all.length; i++) {
                if (isVisibleElement(all[i])) {
                    siblings.push(all[i]);
                }
            }
            var idx = siblings.indexOf(currentEl);
            if (idx !== -1) {
                if (direction === 'right' && idx + 1 < siblings.length) {
                    return siblings[idx + 1];
                }
                if (direction === 'left' && idx - 1 >= 0) {
                    return siblings[idx - 1];
                }
            }
        }
        return null;
    }

    function findBestCandidate(direction) {
        if (!currentEl) {
            var all = getFocusableElements(getScopeRoot());
            return all.length > 0 ? all[0] : null;
        }

        var zone = currentEl.getAttribute('data-zone');
        if (activeScope === 'app' && zone === 'sidebar') {
            if (direction === 'right') {
                if (lastContentEl && document.body.contains(lastContentEl) && isVisibleElement(lastContentEl)) {
                    return lastContentEl;
                }
                var mainItems = getFocusableElements(document.getElementById('view-container'));
                return mainItems.length > 0 ? mainItems[0] : null;
            }
            if (direction === 'left') { return null; }
            var sbItems = getFocusableElements(document.getElementById('sidebar'), 'sidebar');
            var si = sbItems.indexOf(currentEl);
            if (direction === 'down' && si >= 0 && si + 1 < sbItems.length) { return sbItems[si + 1]; }
            if (direction === 'up' && si > 0) { return sbItems[si - 1]; }
            return null;
        }

        var direct = moveInHorizontalRow(direction);
        if (direct) { return direct; }

        if (activeScope === 'app' && direction === 'left') {
            var parentRow = currentEl.parentNode;
            if (parentRow && (hasClass(parentRow, 'carousel-track') || hasClass(parentRow, 'episodes-cards-track') || hasClass(parentRow, 'grid-row') ||
                hasClass(parentRow, 'filter-bar') || hasClass(parentRow, 'country-bar') || hasClass(parentRow, 'season-tabs'))) {
                var rowKids = parentRow.querySelectorAll('.focusable');
                if (rowKids.length > 0 && rowKids[0] === currentEl) {
                    return getActiveSidebarElement();
                }
            }
        }

        var searchRoot = (activeScope === 'app') ? document.getElementById('view-container') : getScopeRoot();
        var candidates = getFocusableElements(searchRoot);
        var curRect = currentEl.getBoundingClientRect();
        var curX = curRect.left + (curRect.width / 2);
        var curY = curRect.top + (curRect.height / 2);
        var best = null;
        var bestScore = Infinity;
        var i;

        for (i = 0; i < candidates.length; i++) {
            var cand = candidates[i];
            if (cand === currentEl) { continue; }
            var r = cand.getBoundingClientRect();
            var dx = (r.left + (r.width / 2)) - curX;
            var dy = (r.top + (r.height / 2)) - curY;
            var ok = false;
            var primary = 0;
            var secondary = 0;

            if (direction === 'right' && dx > 10) { ok = true; primary = dx; secondary = Math.abs(dy); }
            else if (direction === 'left' && dx < -10) { ok = true; primary = -dx; secondary = Math.abs(dy); }
            else if (direction === 'down' && dy > 10) { ok = true; primary = dy; secondary = Math.abs(dx); }
            else if (direction === 'up' && dy < -10) { ok = true; primary = -dy; secondary = Math.abs(dx); }

            if (!ok) { continue; }
            var score = primary + (secondary * 2.4);
            if (score < bestScore) {
                bestScore = score;
                best = cand;
            }
        }

        if (!best && activeScope === 'app' && direction === 'left') {
            return getActiveSidebarElement();
        }
        return best;
    }

    function handleKeyDown(e) {
        var keyCode = e.keyCode || e.which;
        var activeTag = document.activeElement ? document.activeElement.tagName : '';
        var isTyping = (activeTag === 'INPUT' || activeTag === 'TEXTAREA');

        if (isTyping) {
            if (keyCode === KEYS.DOWN || keyCode === KEYS.UP) {
                document.activeElement.blur();
            } else if (keyCode === KEYS.ESC || keyCode === KEYS.RETURN) {
                e.preventDefault();
                document.activeElement.blur();
                return;
            } else if (keyCode === KEYS.ENTER) {
                e.preventDefault();
                document.activeElement.blur();
                if (typeof handlers.onAction === 'function' && currentEl) {
                    handlers.onAction(currentEl, 'input-done');
                }
                return;
            } else {
                return;
            }
        }

        if (keyCode === KEYS.RETURN || keyCode === KEYS.ESC || keyCode === KEYS.BACKSPACE) {
            e.preventDefault();
            if (typeof handlers.onBack === 'function') {
                handlers.onBack();
            }
            return;
        }

        if (keyCode === KEYS.PLAY || keyCode === KEYS.PAUSE || keyCode === KEYS.PLAY_PAUSE ||
            keyCode === KEYS.STOP || keyCode === KEYS.REWIND || keyCode === KEYS.FAST_FORWARD ||
            keyCode === KEYS.CH_UP || keyCode === KEYS.CH_DOWN ||
            keyCode === KEYS.VOL_UP || keyCode === KEYS.VOL_DOWN || keyCode === KEYS.VOL_MUTE ||
            keyCode === KEYS.PAGE_UP || keyCode === KEYS.PAGE_DOWN) {
            e.preventDefault();
            if (typeof handlers.onMediaKey === 'function') {
                handlers.onMediaKey(keyCode);
            }
            return;
        }

        // Teclas numericas (0-9) en modo reproductor para salto directo de canal
        if (activeScope === 'player' && keyCode >= 48 && keyCode <= 57 && typeof handlers.onMediaKey === 'function') {
            e.preventDefault();
            handlers.onMediaKey('digit:' + (keyCode - 48));
            return;
        }

        // En modo reproductor: si OSD esta oculto delegar flechas/Enter; si la barra de progreso tiene foco, Izq/Der hacen seek
        if (activeScope === 'player' && typeof handlers.onMediaKey === 'function') {
            var osd = document.getElementById('player-osd');
            if (osd && hasClass(osd, 'osd-hidden')) {
                if (keyCode === KEYS.UP || keyCode === KEYS.DOWN || keyCode === KEYS.LEFT ||
                    keyCode === KEYS.RIGHT || keyCode === KEYS.ENTER) {
                    e.preventDefault();
                    handlers.onMediaKey(keyCode);
                    return;
                }
            } else {
                handlers.onMediaKey('osd-activity');
                if (currentEl && currentEl.getAttribute('data-action') === 'seek-bar') {
                    if (keyCode === KEYS.LEFT) {
                        e.preventDefault();
                        handlers.onMediaKey(KEYS.REWIND);
                        return;
                    }
                    if (keyCode === KEYS.RIGHT) {
                        e.preventDefault();
                        handlers.onMediaKey(KEYS.FAST_FORWARD);
                        return;
                    }
                }
            }
        }

        var dir = null;
        if (keyCode === KEYS.LEFT) { dir = 'left'; }
        else if (keyCode === KEYS.RIGHT) { dir = 'right'; }
        else if (keyCode === KEYS.UP) { dir = 'up'; }
        else if (keyCode === KEYS.DOWN) { dir = 'down'; }

        if (dir) {
            e.preventDefault();
            var next = findBestCandidate(dir);
            if (next) {
                focusElement(next);
            }
            return;
        }

        if (keyCode === KEYS.ENTER) {
            e.preventDefault();
            if (currentEl) {
                if (currentEl.tagName === 'INPUT') {
                    currentEl.focus();
                    return;
                }
                if (typeof handlers.onAction === 'function') {
                    handlers.onAction(currentEl, 'enter');
                }
            }
        }
    }

    function handleMouseClick(e) {
        var target = findAncestor(e.target, 'focusable');
        if (!target) { return; }
        focusElement(target);
        if (target.tagName === 'INPUT') {
            target.focus();
            return;
        }
        if (typeof handlers.onAction === 'function') {
            handlers.onAction(target, 'click');
        }
    }

    window.TizenStream.Remote = {
        KEYS: KEYS,
        isTizenDevice: isTizenDevice,
        init: function (cbs) {
            handlers.onAction = cbs && cbs.onAction ? cbs.onAction : null;
            handlers.onBack = cbs && cbs.onBack ? cbs.onBack : null;
            handlers.onMediaKey = cbs && cbs.onMediaKey ? cbs.onMediaKey : null;
            handlers.onFocusChange = cbs && cbs.onFocusChange ? cbs.onFocusChange : null;
            registerTizenKeys();
            document.addEventListener('keydown', handleKeyDown, false);
            document.addEventListener('click', handleMouseClick, false);
        },
        setScope: function (name) {
            activeScope = name || 'app';
        },
        getScope: function () {
            return activeScope;
        },
        focus: focusElement,
        focusFirstIn: function (container) {
            var list = getFocusableElements(container || getScopeRoot());
            return list.length > 0 ? focusElement(list[0]) : false;
        },
        focusSidebar: function () {
            var el = getActiveSidebarElement();
            return el ? focusElement(el) : false;
        },
        getCurrent: function () {
            return currentEl;
        },
        focusByItemId: function (itemId) {
            if (!itemId) { return false; }
            var node = document.querySelector('#view-container [data-item-id="' + String(itemId).replace(/"/g, '') + '"]');
            return node ? focusElement(node) : false;
        },
        clearLastContent: function () {
            lastContentEl = null;
        }
    };
})(window);
