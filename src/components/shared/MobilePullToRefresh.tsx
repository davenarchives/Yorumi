import { hasPendingAnimeDownloads } from '../../hooks/useDownloads';
import { useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { RotateCw } from 'lucide-react';
import { cloudSyncService } from '../../services/cloudSyncService';

const TRIGGER_THRESHOLD = 64;
const MAX_PULL = 92;

const hasScrolledAncestor = (target: EventTarget | null): boolean => {
    let el = target instanceof HTMLElement ? target : null;
    while (el && el !== document.body && el !== document.documentElement) {
        // Short-circuit before calling getComputedStyle so normal touches avoid layout/style recalcs
        if (el.scrollTop > 0) {
            const overflowY = window.getComputedStyle(el).overflowY;
            if (overflowY === 'auto' || overflowY === 'scroll') {
                return true;
            }
        }
        el = el.parentElement;
    }
    return false;
};

export default function MobilePullToRefresh({ onRefresh }: { onRefresh: () => Promise<void> }) {
    const location = useLocation();
    const [pullDistance, setPullDistance] = useState(0);
    const [refreshing, setRefreshing] = useState(false);

    const startYRef = useRef<number | null>(null);
    const startXRef = useRef<number | null>(null);
    const activePullRef = useRef(false);
    const pullDistanceRef = useRef(0);
    const refreshingRef = useRef(false);

    const isDisabledRoute =
        location.pathname === '/explore' ||
        location.pathname.startsWith('/anime/details/') ||
        location.pathname.startsWith('/manga/details/') ||
        location.pathname.startsWith('/ln/details/') ||
        location.pathname.startsWith('/manga/read/') ||
        location.pathname.startsWith('/ln/read/') ||
        location.pathname.startsWith('/search') ||
        location.pathname.startsWith('/menu/');

    useEffect(() => {
        if (typeof window === 'undefined' || isDisabledRoute) return;

        const isMobileViewport = () => window.matchMedia('(max-width: 767px)').matches;
        let moveAttached = false;

        const detachMove = () => {
            if (!moveAttached) return;
            moveAttached = false;
            window.removeEventListener('touchmove', onTouchMove);
        };

        const onTouchStart = (e: TouchEvent) => {
            if (!isMobileViewport() || refreshingRef.current || hasPendingAnimeDownloads()) return;
            if (e.target instanceof Element && e.target.closest('.yorumi-player-surface')) return;
            if (e.touches.length !== 1) return;
            if (document.querySelector('[role="dialog"]')) return;
            if (window.scrollY > 2 || hasScrolledAncestor(e.target)) return;

            startYRef.current = e.touches[0].clientY;
            startXRef.current = e.touches[0].clientX;
            activePullRef.current = false;
            if (!moveAttached) {
                moveAttached = true;
                window.addEventListener('touchmove', onTouchMove, { passive: false });
            }
        };

        const onTouchMove = (e: TouchEvent) => {
            if (startYRef.current === null || startXRef.current === null || refreshingRef.current) return;
            if (e.touches.length !== 1) return;

            const deltaY = e.touches[0].clientY - startYRef.current;
            const deltaX = Math.abs(e.touches[0].clientX - startXRef.current);

            if (!activePullRef.current) {
                if (deltaY > 4 && deltaX <= deltaY * 0.45 && window.scrollY <= 1 && e.cancelable) {
                    e.preventDefault();
                }
                if (deltaY < 14) return;
                if (deltaX > deltaY * 0.45 || window.scrollY > 2) {
                    startYRef.current = null;
                    startXRef.current = null;
                    detachMove();
                    return;
                }
                activePullRef.current = true;
            }

            if (deltaY <= 0) {
                pullDistanceRef.current = 0;
                setPullDistance(0);
                return;
            }

            // Prevent Android WebView overscroll stretch while pulling down
            if (e.cancelable) {
                e.preventDefault();
            }

            const damped = Math.min(MAX_PULL, Math.round(deltaY * 0.45));
            pullDistanceRef.current = damped;
            setPullDistance(damped);
        };

        const onTouchEnd = (event: TouchEvent) => {
            detachMove();
            const currentPull = pullDistanceRef.current;
            startYRef.current = null;
            startXRef.current = null;
            activePullRef.current = false;

            if (event.type === 'touchend' && currentPull >= TRIGGER_THRESHOLD && !refreshingRef.current && !hasPendingAnimeDownloads()) {
                refreshingRef.current = true;
                setRefreshing(true);
                setPullDistance(TRIGGER_THRESHOLD);

                // Give fast cache hits time to show the release animation.
                void Promise.all([
                    new Promise(resolve => window.setTimeout(resolve, 360)),
                    Promise.race([
                        Promise.allSettled([cloudSyncService.pullAndMerge(), onRefresh()]),
                        new Promise(resolve => window.setTimeout(resolve, 1800)),
                    ]),
                ]).finally(() => {
                    refreshingRef.current = false;
                    pullDistanceRef.current = 0;
                    setPullDistance(0);
                    setRefreshing(false);
                });
                return;
            }

            pullDistanceRef.current = 0;
            setPullDistance(0);
        };

        window.addEventListener('touchstart', onTouchStart, { passive: true });
        window.addEventListener('touchend', onTouchEnd, { passive: true });
        window.addEventListener('touchcancel', onTouchEnd, { passive: true });

        return () => {
            detachMove();
            window.removeEventListener('touchstart', onTouchStart);
            window.removeEventListener('touchend', onTouchEnd);
            window.removeEventListener('touchcancel', onTouchEnd);
        };
    }, [isDisabledRoute, onRefresh]);

    if (isDisabledRoute) return null;

    const progress = Math.min(1, pullDistance / TRIGGER_THRESHOLD);
    const visible = refreshing || pullDistance > 0;
    const travel = refreshing ? 0 : Math.round(24 * pullDistance / MAX_PULL);

    return (
        <div
            role="status"
            aria-label={refreshing ? 'Refreshing' : 'Pull to refresh'}
            aria-hidden={!visible}
            className="pointer-events-none fixed left-1/2 top-[calc(max(env(safe-area-inset-top,0px),16px)+0.25rem)] z-[2147483605] md:hidden"
            style={{
                transform: `translate3d(-50%, ${travel}px, 0) scale(${visible ? 1 : 0.7})`,
                opacity: visible ? Math.min(1, progress * 3) : 0,
                transition: visible && !refreshing ? 'none' : 'transform 180ms ease-out, opacity 140ms ease-out',
            }}
        >
            <div className="grid size-10 place-items-center rounded-full bg-white text-black shadow-md shadow-black/20">
                {refreshing || progress === 1 ? (
                    <svg className="size-6 animate-spin" viewBox="0 0 24 24" aria-hidden="true">
                        <circle className="yorumi-refresh-arc" cx="12" cy="12" r="9" fill="none"
                            stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeDasharray="40 57" />
                    </svg>
                ) : (
                    <RotateCw className="size-6 text-black/40" strokeWidth={2.4}
                        style={{ transform: `rotate(${Math.round((progress - 1) * 180)}deg)` }} />
                )}
            </div>
        </div>
    );
}
