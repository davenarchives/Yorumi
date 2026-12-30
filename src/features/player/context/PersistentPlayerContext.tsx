import { createContext, lazy, Suspense, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useLocation, useNavigate } from 'react-router-dom';
import type { VideoPlayerProps } from '../components/VideoPlayer';
import { isMobileShell } from '../../../platform/runtime';

const VideoPlayer = lazy(() => import('../components/VideoPlayer'));
import { arePlayerAnimeIdsEquivalent } from '../../../utils/playerIdentity';
import { SHOW_EPISODES_TAB_EVENT } from '../playerEvents';

type PersistentPlayerContextValue = {
    registerPlayer: (props: VideoPlayerProps, watchUrl: string, watchState?: any) => void;
    setInlinePlayerElement: (element: HTMLElement | null) => void;
};

const PersistentPlayerContext = createContext<PersistentPlayerContextValue | null>(null);

const MINI_PLAYER_WIDTH = 'min(480px, calc(100vw - 32px))';
const MINI_PLAYER_MARGIN = 24;

type MiniPosition = {
    x: number;
    y: number;
};

const getMiniSize = () => {
    const width = isMobileShell() ? Math.min(220, window.innerWidth - 32) : Math.min(480, Math.max(320, window.innerWidth - 32));
    return {
        width,
        height: width * 9 / 16,
    };
};

const clampMiniPosition = (position: MiniPosition, width: number, height: number): MiniPosition => ({
    x: Math.min(Math.max(16, position.x), Math.max(16, window.innerWidth - width - 16)),
    y: Math.min(Math.max(16, position.y), Math.max(16, window.innerHeight - height - 16)),
});

export function PersistentPlayerProvider({ children }: { children: ReactNode }) {
    const location = useLocation();
    const navigate = useNavigate();
    const [playerProps, setPlayerProps] = useState<VideoPlayerProps | null>(null);
    const [watchUrl, setWatchUrl] = useState('');
    const [watchState, setWatchState] = useState<any>(null);
    const [inlineElement, setInlineElement] = useState<HTMLElement | null>(null);
    const [inlineRect, setInlineRect] = useState<{ left: number; top: number; width: number; height: number } | null>(null);
    const [isClosed, setIsClosed] = useState(false);
    const [miniPosition, setMiniPosition] = useState<MiniPosition | null>(null);
    const [miniSize, setMiniSize] = useState(() => getMiniSize());
    const watchUrlRef = useRef('');
    const watchStateRef = useRef<any>(null);
    const lastPlaybackTimeRef = useRef<{ session?: string; time: number }>({ time: 0 });
    const dragRef = useRef<{
        pointerId: number;
        offsetX: number;
        offsetY: number;
        width: number;
        height: number;
    } | null>(null);

    const isWatchRoute = location.pathname.startsWith('/anime/details') || location.pathname.startsWith('/explore');
    const hasPlayer = Boolean(playerProps && (playerProps.streamUrl || playerProps.isLoading || playerProps.isServerSwitching || playerProps.streamExhausted));
    const isInlineMounted = Boolean(isWatchRoute && inlineElement && document.body.contains(inlineElement));

    useLayoutEffect(() => {
        if (!isInlineMounted || !inlineElement) {
            setInlineRect(null);
            return;
        }

        let rafId: number | null = null;
        const measureRect = () => {
            rafId = null;
            if (!inlineElement || !document.body.contains(inlineElement)) return;
            const rect = inlineElement.getBoundingClientRect();
            if (rect.width > 0 && rect.height > 0) {
                const next = {
                    left: rect.left + window.scrollX,
                    top: rect.top + window.scrollY,
                    width: rect.width,
                    height: rect.height,
                };
                setInlineRect((prev) => {
                    if (
                        prev
                        && Math.abs(prev.left - next.left) < 0.5
                        && Math.abs(prev.top - next.top) < 0.5
                        && Math.abs(prev.width - next.width) < 0.5
                        && Math.abs(prev.height - next.height) < 0.5
                    ) {
                        return prev;
                    }
                    return next;
                });
            } else {
                // Inline slot is hidden (e.g. Cast / More like this tab is active): drop to the mini player.
                setInlineRect((prev) => (prev === null ? prev : null));
            }
        };

        const scheduleUpdateRect = () => {
            if (rafId !== null) return;
            rafId = window.requestAnimationFrame(measureRect);
        };

        measureRect();

        window.addEventListener('resize', scheduleUpdateRect, { passive: true });
        window.addEventListener('scroll', scheduleUpdateRect, { passive: true, capture: true });

        const resizeObserver = new ResizeObserver(scheduleUpdateRect);
        resizeObserver.observe(inlineElement);

        return () => {
            if (rafId !== null) window.cancelAnimationFrame(rafId);
            window.removeEventListener('resize', scheduleUpdateRect);
            window.removeEventListener('scroll', scheduleUpdateRect, true);
            resizeObserver.disconnect();
        };
    }, [isInlineMounted, inlineElement]);

    // On desktop the inline slot only counts while it is actually visible; native mobile keeps its previous behavior.
    const isInlineAvailable = Boolean(isInlineMounted && inlineRect);
    const isInlineMode = Boolean(isInlineAvailable && inlineRect);
    const shouldShowInlinePlayer = Boolean(hasPlayer && !isClosed && isInlineAvailable);
    const shouldShowMiniPlayer = Boolean(!isMobileShell() && hasPlayer && !isClosed && !isInlineAvailable && playerProps?.streamUrl);
    const shouldRenderPlayer = shouldShowMiniPlayer || shouldShowInlinePlayer;

    const effectivePlayerProps = useMemo(() => {
        if (!playerProps) return null;
        const sameSessionTime = lastPlaybackTimeRef.current.session === playerProps.episodeSession
            ? lastPlaybackTimeRef.current.time
            : 0;

        const effectiveStartAt = (playerProps.startAtSeconds && playerProps.startAtSeconds > sameSessionTime)
            ? playerProps.startAtSeconds
            : (sameSessionTime > 0 ? sameSessionTime : playerProps.startAtSeconds);

        return {
            ...playerProps,
            startAtSeconds: effectiveStartAt,
            onProgress: (progress: { currentTime: number; duration: number; ended?: boolean }) => {
                if (progress.currentTime > 0) {
                    lastPlaybackTimeRef.current = {
                        session: playerProps.episodeSession,
                        time: progress.currentTime,
                    };
                }
                playerProps.onProgress?.(progress);
            },
        };
    }, [playerProps]);

    useEffect(() => {
        const handleResize = () => {
            const nextSize = getMiniSize();
            setMiniSize(nextSize);
            setMiniPosition((currentPosition) => (
                currentPosition ? clampMiniPosition(currentPosition, nextSize.width, nextSize.height) : currentPosition
            ));
        };

        window.addEventListener('resize', handleResize);
        return () => window.removeEventListener('resize', handleResize);
    }, []);

    useEffect(() => {
        if (!shouldShowMiniPlayer || miniPosition) return;
        const frameId = window.requestAnimationFrame(() => {
            setMiniPosition({
                x: window.innerWidth - miniSize.width - MINI_PLAYER_MARGIN,
                y: window.innerHeight - miniSize.height - (isMobileShell() ? 96 : MINI_PLAYER_MARGIN),
            });
        });
        return () => window.cancelAnimationFrame(frameId);
    }, [miniPosition, miniSize.height, miniSize.width, shouldShowMiniPlayer]);

    const registerPlayer = useCallback((props: VideoPlayerProps, nextWatchUrl: string, nextWatchState?: any) => {
        watchUrlRef.current = nextWatchUrl;
        setWatchUrl(nextWatchUrl);
        if (nextWatchState !== undefined) {
            watchStateRef.current = nextWatchState;
            setWatchState(nextWatchState);
        }
        setPlayerProps((currentProps) => {
            if (!currentProps) return props;

            const currentEpNum = Number(currentProps.episodeNumber);
            const incomingEpNum = Number(props.episodeNumber);

            const cleanA = (currentProps.animeTitle || '').trim().toLowerCase();
            const cleanB = (props.animeTitle || '').trim().toLowerCase();
            const hasBothAnimeIds = Boolean(currentProps.animeId && props.animeId);
            const titleMatches = Boolean(!hasBothAnimeIds && cleanA && cleanB && cleanA === cleanB);

            const isSameAnime = Boolean(
                arePlayerAnimeIdsEquivalent(currentProps.animeId, props.animeId) ||
                titleMatches
            );

            const isSameEpisode = Boolean(
                isSameAnime && (
                    (currentProps.episodeSession && props.episodeSession && currentProps.episodeSession === props.episodeSession) ||
                    (Number.isFinite(currentEpNum) && Number.isFinite(incomingEpNum) && currentEpNum === incomingEpNum)
                )
            );

            if (!isSameEpisode) {
                lastPlaybackTimeRef.current = { time: 0 };
                return props;
            }

            const streamSelectionChanged = (
                currentProps.selectedAudio !== props.selectedAudio ||
                currentProps.selectedServer !== props.selectedServer ||
                currentProps.selectedStreamIndex !== props.selectedStreamIndex
            );

            if (isSameEpisode && currentProps.streamUrl && !streamSelectionChanged) {
                if (props.streamUrl && props.streamUrl !== currentProps.streamUrl && !props.isLoading) {
                    return props;
                }

                return {
                    ...props,
                    streamUrl: currentProps.streamUrl,
                    episodeSession: currentProps.episodeSession || props.episodeSession,
                    isHls: currentProps.isHls,
                    subtitles: currentProps.subtitles,
                    isLoading: false,
                    hasPlayableSource: currentProps.hasPlayableSource,
                    streamExhausted: false,
                };
            }

            return props;
        });
        setIsClosed(false);
    }, []);

    const handleMiniClose = useCallback(() => {
        setIsClosed(true);
        setPlayerProps(null);
    }, []);

    const handleMiniExpand = useCallback(() => {
        // Already on the details page with the inline slot hidden behind another tab: switch back to Episodes.
        if (isInlineMounted && inlineElement) {
            window.dispatchEvent(new Event(SHOW_EPISODES_TAB_EVENT));
            window.requestAnimationFrame(() => {
                inlineElement.scrollIntoView({ behavior: 'smooth', block: 'center' });
            });
            return;
        }
        const targetUrl = watchUrlRef.current || watchUrl;
        const targetState = watchStateRef.current || watchState;
        if (targetUrl) {
            navigate(targetUrl, { state: targetState });
        }
    }, [inlineElement, isInlineMounted, navigate, watchUrl, watchState]);

    const handleMiniPointerDown = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
        if (!shouldShowMiniPlayer || event.button !== 0) return;

        const target = event.target as HTMLElement | null;
        if (target?.closest('button, input, select, textarea, a')) return;

        const rect = event.currentTarget.getBoundingClientRect();
        dragRef.current = {
            pointerId: event.pointerId,
            offsetX: event.clientX - rect.left,
            offsetY: event.clientY - rect.top,
            width: rect.width,
            height: rect.height,
        };
        event.currentTarget.setPointerCapture(event.pointerId);
    }, [shouldShowMiniPlayer]);

    const handleMiniPointerMove = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
        const drag = dragRef.current;
        if (!drag || drag.pointerId !== event.pointerId) return;

        setMiniPosition(clampMiniPosition({
            x: event.clientX - drag.offsetX,
            y: event.clientY - drag.offsetY,
        }, drag.width, drag.height));
    }, []);

    const handleMiniPointerUp = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
        if (dragRef.current?.pointerId !== event.pointerId) return;
        dragRef.current = null;
        event.currentTarget.releasePointerCapture(event.pointerId);
    }, []);

    const contextValue = useMemo<PersistentPlayerContextValue>(() => ({
        registerPlayer,
        setInlinePlayerElement: setInlineElement,
    }), [registerPlayer]);

    const containerStyle: React.CSSProperties | undefined = shouldRenderPlayer
        ? (isInlineMode && inlineRect
            ? {
                position: 'absolute',
                left: `${inlineRect.left}px`,
                top: `${inlineRect.top}px`,
                width: `${inlineRect.width}px`,
                height: `${inlineRect.height}px`,
                zIndex: effectivePlayerProps?.mobilePageLayout ? 2147483630 : 40,
                borderRadius: effectivePlayerProps?.mobilePageLayout ? 0 : '1rem',
                overflow: 'hidden',
            }
            : (miniPosition
                ? {
                    position: 'fixed',
                    left: `${miniPosition.x}px`,
                    top: `${miniPosition.y}px`,
                    width: `${miniSize.width}px`,
                    height: `${miniSize.height}px`,
                    zIndex: 2147483646,
                    borderRadius: '0.75rem',
                    overflow: 'hidden',
                }
                : {
                    position: 'fixed',
                    bottom: isMobileShell() ? 'calc(6rem + env(safe-area-inset-bottom, 0px))' : '24px',
                    right: '24px',
                    width: MINI_PLAYER_WIDTH,
                    aspectRatio: '16 / 9',
                    zIndex: 2147483646,
                    borderRadius: '0.75rem',
                    overflow: 'hidden',
                }))
        : undefined;

    return (
        <PersistentPlayerContext.Provider value={contextValue}>
            {children}
            {shouldRenderPlayer && effectivePlayerProps && containerStyle && createPortal(
                <div
                    className={`persistent-player-surface bg-black transition-[border-radius] duration-200 ease-out ${
                        isInlineMode ? 'absolute z-40 shadow-none' : 'fixed cursor-grab active:cursor-grabbing z-[2147483646] shadow-2xl shadow-black/80'
                    }`}
                    style={containerStyle}
                    onPointerDown={!isInlineMode ? handleMiniPointerDown : undefined}
                    onPointerMove={!isInlineMode ? handleMiniPointerMove : undefined}
                    onPointerUp={!isInlineMode ? handleMiniPointerUp : undefined}
                    onPointerCancel={!isInlineMode ? handleMiniPointerUp : undefined}
                >
                    <Suspense fallback={<div className="h-full w-full bg-black" />}>
                        <VideoPlayer
                            {...effectivePlayerProps}
                            displayMode={isInlineMode ? 'full' : 'mini'}
                            onMiniClose={handleMiniClose}
                            onMiniExpand={handleMiniExpand}
                        />
                    </Suspense>
                </div>,
                document.body
            )}
        </PersistentPlayerContext.Provider>
    );
}

export function usePersistentPlayer() {
    const context = useContext(PersistentPlayerContext);
    if (!context) {
        throw new Error('usePersistentPlayer must be used within PersistentPlayerProvider');
    }
    return context;
}
