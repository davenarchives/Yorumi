import { useLayoutEffect, useRef } from 'react';
import { useLocation, useNavigationType } from 'react-router-dom';

const TOP_LEVEL_TAB_PATHS = new Set(['/', '/explore', '/manga', '/ln', '/library']);

export default function ScrollRestoration() {
    const location = useLocation();
    const navigationType = useNavigationType();
    const scrollPositions = useRef<Record<string, number>>({});

    useLayoutEffect(() => {
        const tab = TOP_LEVEL_TAB_PATHS.has(location.pathname);
        const key = tab ? location.pathname : location.key;
        const top = tab || navigationType === 'POP' ? scrollPositions.current[key] ?? 0 : 0;
        const previousAnchor = document.documentElement.style.overflowAnchor;
        if (tab) document.documentElement.style.overflowAnchor = 'none';
        const observer = new ResizeObserver(restore);
        let restoring = true;
        function stop() {
            restoring = false;
            observer.disconnect();
        }
        function restore() {
            if (!restoring) return;
            window.scrollTo({ top, left: 0, behavior: 'instant' });
            if (Math.abs(window.scrollY - top) < 1) stop();
        }
        observer.observe(document.body);
        restore();
        // Never leave restoring active indefinitely if the saved height shrank (e.g. after deleting items)
        const maxRestoreTimer = window.setTimeout(stop, 700);
        const save = () => {
            if (!restoring) scrollPositions.current[key] = window.scrollY;
        };
        const inputs = ['touchstart', 'wheel', 'keydown', 'pointerdown'];
        for (const event of inputs) window.addEventListener(event, stop, { passive: true });
        window.addEventListener('scroll', save, { passive: true });
        return () => {
            window.clearTimeout(maxRestoreTimer);
            stop();
            document.documentElement.style.overflowAnchor = previousAnchor;
            for (const event of inputs) window.removeEventListener(event, stop);
            window.removeEventListener('scroll', save);
        };
    }, [location.key, location.pathname, navigationType]);

    return null;
}
