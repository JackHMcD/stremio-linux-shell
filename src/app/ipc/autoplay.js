(() => {
    const DETAILS_ROUTE_RE = /^#\/(?:metadetails|detail)\/([^/?#]+)\/([^/?#]+)(?:\/([^/?#]+))?/;
    const PLAYER_ROUTE_RE = /^#\/player(?:\/|$)/;
    const AUTOPLAY_DELAY_MS = 5000;
    const TICK_INTERVAL_MS = 100;
    const STYLE_ID = 'stremio-autoplay-styles';

    const OVERLAY_CSS = `
        [data-stremio-autoplay-active="true"] > :not([data-stremio-autoplay-overlay="true"]) {
            visibility: hidden !important;
            pointer-events: none !important;
        }
        [data-stremio-autoplay-overlay="true"] {
            position: absolute;
            inset: 0;
            z-index: 20;
            display: flex;
            flex-direction: column;
            align-items: center;
            justify-content: center;
            gap: 1rem;
            padding: 2rem 1.5rem;
            border-radius: inherit;
            background: var(--overlay-background-color, rgba(16, 15, 28, 0.92));
            backdrop-filter: blur(12px);
            color: var(--foreground-color-primary, #ffffff);
            text-align: center;
            box-sizing: border-box;
        }
        [data-stremio-autoplay-overlay="true"] .stremio-autoplay-title {
            font-size: 1.05rem;
            font-weight: 600;
            line-height: 1.4;
        }
        [data-stremio-autoplay-overlay="true"] .stremio-autoplay-subtitle {
            font-size: 0.875rem;
            color: var(--foreground-color-secondary, rgba(255, 255, 255, 0.72));
            line-height: 1.4;
        }
        [data-stremio-autoplay-overlay="true"] .stremio-autoplay-track {
            width: min(16rem, 100%);
            height: 4px;
            border-radius: 999px;
            background: rgba(255, 255, 255, 0.14);
            overflow: hidden;
        }
        [data-stremio-autoplay-overlay="true"] .stremio-autoplay-bar {
            height: 100%;
            width: 0%;
            border-radius: inherit;
            background: var(--action-background-color, #7b5bf5);
            transition: width 100ms linear;
        }
        [data-stremio-autoplay-overlay="true"] .stremio-autoplay-cancel {
            margin-top: 0.5rem;
            display: inline-flex;
            align-items: center;
            gap: 0.5rem;
            padding: 0.625rem 1.125rem;
            border: 1px solid rgba(255, 255, 255, 0.16);
            border-radius: 999px;
            background: var(--surface-background-color, rgba(255, 255, 255, 0.1));
            color: var(--foreground-color-primary, #ffffff);
            font: inherit;
            font-size: 0.875rem;
            font-weight: 600;
            cursor: pointer;
            transition: background-color 150ms ease, border-color 150ms ease;
        }
        [data-stremio-autoplay-overlay="true"] .stremio-autoplay-cancel:hover,
        [data-stremio-autoplay-overlay="true"] .stremio-autoplay-cancel:focus-visible {
            background: rgba(255, 255, 255, 0.18);
            border-color: rgba(255, 255, 255, 0.32);
            outline: none;
        }
        [data-stremio-autoplay-overlay="true"] .stremio-autoplay-kbd {
            padding: 0.1rem 0.4rem;
            border-radius: 4px;
            background: rgba(255, 255, 255, 0.14);
            font-size: 0.75rem;
            font-weight: 500;
            opacity: 0.9;
        }
    `;

    let enabled = false;
    let hasSyncedInitialState = false;
    let lastHash = window.location.hash || '';
    let autoplayedRouteKey = null;
    let suppressedRouteKey = null;

    let activeRouteKey = null;
    let countdownStartAt = 0;
    let countdownEndAt = 0;
    let countdownTimer = null;
    let tickInterval = null;
    let waitingForFirstStream = false;

    let overlayPanel = null;
    let overlayEl = null;
    let overlayTitleEl = null;
    let overlaySubtitleEl = null;
    let overlayBarEl = null;

    let observer = null;

    const parseDetailsRouteKey = (hash) => {
        const match = DETAILS_ROUTE_RE.exec(hash || '');
        if (!match) {
            return null;
        }
        return `${match[1]}/${match[2]}/${match[3] || ''}`;
    };

    const isPlayerRoute = (hash) => PLAYER_ROUTE_RE.test(hash || '');

    const hasClassPrefix = (element, prefix) => {
        if (!element || !element.classList) {
            return false;
        }
        for (const cls of element.classList) {
            if (cls.startsWith(prefix)) {
                return true;
            }
        }
        return false;
    };

    const isElementHidden = (element) => {
        if (!element) {
            return true;
        }
        if (element.hidden || element.getAttribute('aria-hidden') === 'true') {
            return true;
        }
        if (hasClassPrefix(element, 'hidden-')) {
            return true;
        }
        if (typeof window.getComputedStyle === 'function') {
            const style = window.getComputedStyle(element);
            if (style && (style.display === 'none' || style.visibility === 'hidden')) {
                return true;
            }
        }
        return false;
    };

    const ensureStyles = () => {
        if (!document.head || document.getElementById(STYLE_ID)) {
            return;
        }
        const style = document.createElement('style');
        style.id = STYLE_ID;
        style.textContent = OVERLAY_CSS;
        document.head.appendChild(style);
    };

    const hideOverlay = () => {
        if (overlayEl && overlayEl.parentElement) {
            overlayEl.parentElement.removeChild(overlayEl);
        }
        if (overlayPanel) {
            overlayPanel.removeAttribute('data-stremio-autoplay-active');
        }
        overlayPanel = null;
    };

    const clearCountdown = () => {
        if (countdownTimer !== null) {
            clearTimeout(countdownTimer);
            countdownTimer = null;
        }
        if (tickInterval !== null) {
            clearInterval(tickInterval);
            tickInterval = null;
        }
        activeRouteKey = null;
        countdownStartAt = 0;
        countdownEndAt = 0;
        waitingForFirstStream = false;
        hideOverlay();
    };

    const cancelAutoplayForCurrentRoute = () => {
        const routeKey = activeRouteKey || parseDetailsRouteKey(window.location.hash || '');
        if (routeKey) {
            suppressedRouteKey = routeKey;
        }
        clearCountdown();
    };

    const createOverlayElement = () => {
        if (overlayEl) {
            return overlayEl;
        }

        const container = document.createElement('div');
        container.setAttribute('data-stremio-autoplay-overlay', 'true');
        container.setAttribute('role', 'status');
        container.setAttribute('aria-live', 'polite');

        const title = document.createElement('div');
        title.className = 'stremio-autoplay-title';
        title.textContent = 'Loading streams…';

        const subtitle = document.createElement('div');
        subtitle.className = 'stremio-autoplay-subtitle';

        const track = document.createElement('div');
        track.className = 'stremio-autoplay-track';

        const bar = document.createElement('div');
        bar.className = 'stremio-autoplay-bar';
        track.appendChild(bar);

        const cancelBtn = document.createElement('button');
        cancelBtn.type = 'button';
        cancelBtn.className = 'stremio-autoplay-cancel';
        cancelBtn.textContent = 'Choose stream manually ';

        const kbd = document.createElement('span');
        kbd.className = 'stremio-autoplay-kbd';
        kbd.textContent = 'Esc';
        cancelBtn.appendChild(kbd);

        cancelBtn.addEventListener('click', (event) => {
            event.preventDefault();
            event.stopPropagation();
            cancelAutoplayForCurrentRoute();
        });

        container.appendChild(title);
        container.appendChild(subtitle);
        container.appendChild(track);
        container.appendChild(cancelBtn);

        overlayEl = container;
        overlayTitleEl = title;
        overlaySubtitleEl = subtitle;
        overlayBarEl = bar;
        return container;
    };

    const updateOverlayUI = (state) => {
        if (!overlayEl || !overlayTitleEl || !overlaySubtitleEl || !overlayBarEl) {
            return;
        }

        const now = Date.now();
        const remainingMs = Math.max(0, countdownEndAt - now);
        const elapsedMs = Math.max(0, now - countdownStartAt);
        const progress = Math.min(100, (elapsedMs / AUTOPLAY_DELAY_MS) * 100);

        if (waitingForFirstStream || remainingMs === 0) {
            overlayTitleEl.textContent = 'Waiting for streams…';
            overlaySubtitleEl.textContent = 'Will play the first stream as soon as it loads';
            overlayBarEl.style.width = '100%';
            return;
        }

        const secondsLeft = Math.max(1, Math.ceil(remainingMs / 1000));
        overlayTitleEl.textContent = state && state.firstStream
            ? 'Autoplaying first stream…'
            : 'Loading streams…';
        overlaySubtitleEl.textContent = `Selecting first stream in ${secondsLeft}s`;
        overlayBarEl.style.width = `${progress.toFixed(1)}%`;
    };

    const showOverlay = (panel, state) => {
        ensureStyles();
        const el = createOverlayElement();

        if (overlayPanel && overlayPanel !== panel) {
            overlayPanel.removeAttribute('data-stremio-autoplay-active');
        }

        overlayPanel = panel;
        panel.setAttribute('data-stremio-autoplay-active', 'true');
        if (el.parentElement !== panel) {
            panel.appendChild(el);
        }

        updateOverlayUI(state);
    };

    const getActiveRouteRoot = () => {
        const routeContainers = document.querySelectorAll('.routes-container > .route-container');
        if (routeContainers.length > 0) {
            return routeContainers[routeContainers.length - 1];
        }
        return document;
    };

    const isPlayableStreamAnchor = (anchor, classPrefix) => {
        if (!anchor || anchor.tagName !== 'A') {
            return false;
        }
        if (!hasClassPrefix(anchor, classPrefix) || hasClassPrefix(anchor, 'stream-placeholder-')) {
            return false;
        }
        if (anchor.classList.contains('disabled') || anchor.getAttribute('aria-disabled') === 'true') {
            return false;
        }
        const href = anchor.getAttribute('href');
        if (!href || href === '#/addons') {
            return false;
        }
        if (anchor.getAttribute('target') === '_blank') {
            return false;
        }
        return true;
    };

    const isInsideLiveView = (element) => {
        let current = element;
        while (current && current !== document) {
            if (hasClassPrefix(current, 'live-')) {
                return true;
            }
            current = current.parentElement;
        }
        return false;
    };

    const findStreamsState = () => {
        const root = getActiveRouteRoot();

        // Stremio Web v6+: <section class="streams-XXXXX panel-YYYYY">
        const sections = root.querySelectorAll('section[class*="streams-"]');
        for (const panel of sections) {
            if (!hasClassPrefix(panel, 'streams-') || isElementHidden(panel) || isInsideLiveView(panel)) {
                continue;
            }

            let isLoading = false;
            const statusNodes = panel.querySelectorAll('[class*="loading-line-"]');
            for (const node of statusNodes) {
                if (hasClassPrefix(node, 'loading-line-')) {
                    if (node.getAttribute('aria-hidden') !== 'true' || hasClassPrefix(node, 'active-')) {
                        isLoading = true;
                    }
                    break;
                }
            }

            let firstStream = null;
            const anchors = panel.querySelectorAll('a[class*="stream-"]');
            for (const anchor of anchors) {
                if (isPlayableStreamAnchor(anchor, 'stream-')) {
                    firstStream = anchor;
                    break;
                }
            }

            return { panel, firstStream, isLoading };
        }

        // Legacy Stremio Web fallback: streams-list-container -> streams-container -> stream-container
        const legacyContainers = root.querySelectorAll('[class*="streams-list-container-"]');
        for (const panel of legacyContainers) {
            if (!hasClassPrefix(panel, 'streams-list-container-') || isElementHidden(panel)) {
                continue;
            }

            const isLoading = panel.querySelector('[class*="placeholder"]') !== null;
            let firstStream = null;
            const anchors = panel.querySelectorAll('a[class*="stream-container-"]');
            for (const anchor of anchors) {
                if (isPlayableStreamAnchor(anchor, 'stream-container-')) {
                    firstStream = anchor;
                    break;
                }
            }

            return { panel, firstStream, isLoading };
        }

        return null;
    };

    const handleRouteChange = () => {
        const currentHash = window.location.hash || '';
        if (currentHash === lastHash) {
            return false;
        }

        const prevHash = lastHash;
        lastHash = currentHash;

        const prevKey = parseDetailsRouteKey(prevHash);
        const currentKey = parseDetailsRouteKey(currentHash);

        clearCountdown();

        if (currentKey !== null) {
            if (isPlayerRoute(prevHash)) {
                suppressedRouteKey = currentKey;
            } else if (currentKey !== prevKey) {
                suppressedRouteKey = null;
                autoplayedRouteKey = null;
            }
        } else if (!isPlayerRoute(currentHash)) {
            suppressedRouteKey = null;
            autoplayedRouteKey = null;
        }

        return true;
    };

    const selectFirstStream = (expectedRouteKey) => {
        handleRouteChange();

        if (!enabled) {
            clearCountdown();
            return;
        }

        const currentKey = parseDetailsRouteKey(lastHash);
        if (!currentKey || currentKey !== expectedRouteKey) {
            clearCountdown();
            return;
        }
        if (currentKey === suppressedRouteKey || currentKey === autoplayedRouteKey) {
            clearCountdown();
            return;
        }

        const state = findStreamsState();
        if (!state) {
            clearCountdown();
            return;
        }

        if (state.firstStream && state.firstStream.isConnected) {
            const targetStream = state.firstStream;
            autoplayedRouteKey = currentKey;
            clearCountdown();
            targetStream.click();
            return;
        }

        if (!state.isLoading && !state.firstStream) {
            clearCountdown();
            return;
        }

        // Countdown finished before any stream loaded; keep waiting and play the first one that arrives.
        waitingForFirstStream = true;
        if (tickInterval !== null) {
            clearInterval(tickInterval);
            tickInterval = null;
        }
        countdownTimer = null;
        showOverlay(state.panel, state);
    };

    const startCountdown = (routeKey, state) => {
        clearCountdown();
        activeRouteKey = routeKey;
        countdownStartAt = Date.now();
        countdownEndAt = countdownStartAt + AUTOPLAY_DELAY_MS;
        waitingForFirstStream = false;

        showOverlay(state.panel, state);

        countdownTimer = setTimeout(() => {
            selectFirstStream(routeKey);
        }, AUTOPLAY_DELAY_MS);

        tickInterval = setInterval(() => {
            if (!enabled || activeRouteKey !== routeKey) {
                clearCountdown();
                return;
            }
            const currentState = findStreamsState();
            if (!currentState) {
                clearCountdown();
                return;
            }
            if (!currentState.isLoading && !currentState.firstStream) {
                clearCountdown();
                return;
            }
            showOverlay(currentState.panel, currentState);
        }, TICK_INTERVAL_MS);
    };

    const evaluate = () => {
        handleRouteChange();

        if (!enabled) {
            clearCountdown();
            return;
        }

        const routeKey = parseDetailsRouteKey(lastHash);
        if (!routeKey || routeKey === suppressedRouteKey || routeKey === autoplayedRouteKey) {
            clearCountdown();
            return;
        }

        const state = findStreamsState();
        if (!state) {
            clearCountdown();
            return;
        }

        if (!state.isLoading && !state.firstStream) {
            clearCountdown();
            return;
        }

        if (activeRouteKey !== routeKey) {
            if (state.isLoading || state.firstStream) {
                startCountdown(routeKey, state);
            }
            return;
        }

        if (waitingForFirstStream) {
            if (state.firstStream && state.firstStream.isConnected) {
                selectFirstStream(routeKey);
            } else {
                showOverlay(state.panel, state);
            }
            return;
        }

        showOverlay(state.panel, state);
    };

    const isMutationOnlyInsideOverlay = (records) => {
        if (!overlayEl || !records || records.length === 0) {
            return false;
        }
        for (const record of records) {
            const target = record.target;
            if (!target) {
                return false;
            }
            if (target === overlayPanel && record.type === 'attributes' && record.attributeName === 'data-stremio-autoplay-active') {
                continue;
            }
            if (overlayEl.contains(target)) {
                continue;
            }
            return false;
        }
        return true;
    };

    const startObserving = () => {
        if (observer !== null || typeof MutationObserver !== 'function') {
            return;
        }
        const target = document.body || document.documentElement;
        if (!target) {
            return;
        }
        observer = new MutationObserver((records) => {
            if (isMutationOnlyInsideOverlay(records)) {
                return;
            }
            evaluate();
        });
        observer.observe(target, {
            childList: true,
            subtree: true,
            attributes: true,
            attributeFilter: ['class', 'aria-hidden', 'href', 'hidden'],
        });
    };

    const stopObserving = () => {
        if (observer !== null) {
            observer.disconnect();
            observer = null;
        }
    };

    const onNavigation = () => {
        handleRouteChange();
        if (enabled) {
            evaluate();
        }
    };

    const wrapHistoryMethod = (methodName) => {
        const original = window.history && window.history[methodName];
        if (typeof original !== 'function') {
            return;
        }
        window.history[methodName] = function (...args) {
            const result = original.apply(this, args);
            onNavigation();
            return result;
        };
    };

    wrapHistoryMethod('pushState');
    wrapHistoryMethod('replaceState');
    window.addEventListener('hashchange', onNavigation);
    window.addEventListener('popstate', onNavigation);

    document.addEventListener('keydown', (event) => {
        if (!enabled || activeRouteKey === null) {
            return;
        }
        if (event.key === 'Escape') {
            event.preventDefault();
            event.stopImmediatePropagation();
            cancelAutoplayForCurrentRoute();
        }
    }, true);

    document.addEventListener('click', (event) => {
        if (!enabled || !event.isTrusted) {
            return;
        }

        if (overlayEl && event.target instanceof Node && overlayEl.contains(event.target)) {
            return;
        }

        const routeKey = parseDetailsRouteKey(window.location.hash || '');
        if (!routeKey) {
            return;
        }

        const state = findStreamsState();
        if (state && state.panel && event.target instanceof Node && state.panel.contains(event.target)) {
            suppressedRouteKey = routeKey;
            clearCountdown();
        }
    }, true);

    const onDomReady = () => {
        if (enabled) {
            startObserving();
            evaluate();
        }
    };

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', onDomReady, { once: true });
    }

    globalThis.__setAutoplayFirstStream = (nextEnabled) => {
        const next = Boolean(nextEnabled);
        const wasInitialSync = !hasSyncedInitialState;
        hasSyncedInitialState = true;

        if (next === enabled) {
            if (enabled && observer === null && document.readyState !== 'loading') {
                startObserving();
                evaluate();
            }
            return;
        }

        enabled = next;

        if (enabled) {
            handleRouteChange();
            if (!wasInitialSync) {
                const currentKey = parseDetailsRouteKey(lastHash);
                if (currentKey !== null) {
                    suppressedRouteKey = currentKey;
                }
            }
            if (document.readyState !== 'loading') {
                startObserving();
                evaluate();
            }
        } else {
            clearCountdown();
            stopObserving();
        }
    };

    console.log('Autoplay script injected');
})();
