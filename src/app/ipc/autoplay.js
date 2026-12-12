(() => {
    const DETAILS_ROUTE_RE = /^#\/(?:metadetails|detail)\/([^/?#]+)\/([^/?#]+)(?:\/([^/?#]+))?/;
    const PLAYER_ROUTE_RE = /^#\/player(?:\/|$)/;
    const READY_DELAY_MS = 150;
    const LOADING_FALLBACK_MS = 3000;

    let enabled = false;
    let hasSyncedInitialState = false;
    let lastHash = window.location.hash || '';
    let autoplayedRouteKey = null;
    let suppressedRouteKey = null;
    let readyTimer = null;
    let fallbackTimer = null;
    let fallbackRouteKey = null;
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

    const clearTimers = () => {
        if (readyTimer !== null) {
            clearTimeout(readyTimer);
            readyTimer = null;
        }
        if (fallbackTimer !== null) {
            clearTimeout(fallbackTimer);
            fallbackTimer = null;
        }
        fallbackRouteKey = null;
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

        clearTimers();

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

    const triggerAutoplay = (expectedRouteKey) => {
        clearTimers();
        handleRouteChange();

        if (!enabled) {
            return;
        }

        const currentKey = parseDetailsRouteKey(lastHash);
        if (!currentKey || currentKey !== expectedRouteKey) {
            return;
        }
        if (currentKey === suppressedRouteKey || currentKey === autoplayedRouteKey) {
            return;
        }

        const state = findStreamsState();
        if (!state || !state.firstStream || !state.firstStream.isConnected) {
            return;
        }

        autoplayedRouteKey = currentKey;
        state.firstStream.click();
    };

    const evaluate = () => {
        handleRouteChange();

        if (!enabled) {
            clearTimers();
            return;
        }

        const routeKey = parseDetailsRouteKey(lastHash);
        if (!routeKey || routeKey === suppressedRouteKey || routeKey === autoplayedRouteKey) {
            clearTimers();
            return;
        }

        const state = findStreamsState();
        if (!state || !state.firstStream) {
            clearTimers();
            return;
        }

        if (!state.isLoading) {
            if (fallbackTimer !== null) {
                clearTimeout(fallbackTimer);
                fallbackTimer = null;
                fallbackRouteKey = null;
            }
            if (readyTimer === null) {
                readyTimer = setTimeout(() => triggerAutoplay(routeKey), READY_DELAY_MS);
            }
        } else {
            if (readyTimer !== null) {
                clearTimeout(readyTimer);
                readyTimer = null;
            }
            if (fallbackTimer === null || fallbackRouteKey !== routeKey) {
                if (fallbackTimer !== null) {
                    clearTimeout(fallbackTimer);
                }
                fallbackRouteKey = routeKey;
                fallbackTimer = setTimeout(() => triggerAutoplay(routeKey), LOADING_FALLBACK_MS);
            }
        }
    };

    const startObserving = () => {
        if (observer !== null || typeof MutationObserver !== 'function') {
            return;
        }
        const target = document.body || document.documentElement;
        if (!target) {
            return;
        }
        observer = new MutationObserver(() => {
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

    document.addEventListener('click', (event) => {
        if (!enabled || !event.isTrusted) {
            return;
        }

        const routeKey = parseDetailsRouteKey(window.location.hash || '');
        if (!routeKey) {
            return;
        }

        const state = findStreamsState();
        if (state && state.panel && event.target instanceof Node && state.panel.contains(event.target)) {
            suppressedRouteKey = routeKey;
            clearTimers();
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
            clearTimers();
            stopObserving();
        }
    };

    console.log('Autoplay script injected');
})();
