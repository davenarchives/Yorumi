import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { Check, Heart, Info, Loader2, Play, Plus, Volume2, VolumeX } from 'lucide-react';
import type { Anime } from '../../../types/anime';
import { useTitleLanguage } from '../../../context/TitleLanguageContext';
import { getDisplayTitle } from '../../../utils/titleLanguage';
import { getDisplayImageUrl } from '../../../utils/image';
import { getAnimeDetailsRouteId, getAnimeWatchlistId } from '../../../utils/animeNavigation';
import { tmdbService } from '../../../services/tmdbService';
import { useWatchList } from '../../../hooks/useWatchList';
import { useFavoriteAnime } from '../../../hooks/useFavoriteAnime';
import { getRuntimePlatform } from '../../../platform/runtime';
import AnimeLogoImage from '../../../components/anime/AnimeLogoImage';

const PEEK_OPEN_EVENT = 'yorumi-anime-trailer-peek';

export function openAnimeTrailerPeek(anime: Anime): void {
    if (typeof window === 'undefined' || !anime) return;
    window.dispatchEvent(new CustomEvent<Anime>(PEEK_OPEN_EVENT, { detail: anime }));
}

export default function AnimeTrailerPeekModal() {
    const navigate = useNavigate();
    const { language } = useTitleLanguage();
    const { isInWatchList, addToWatchList, removeFromWatchList } = useWatchList();
    const { isFavorite, addFavorite, removeFavorite } = useFavoriteAnime();

    const [anime, setAnime] = useState<Anime | null>(null);
    const [trailerId, setTrailerId] = useState<string | null>(null);
    const [loadingTrailer, setLoadingTrailer] = useState(false);
    const [trailerFailed, setTrailerFailed] = useState(false);
    const [iframeReady, setIframeReady] = useState(false);
    const [isMuted, setIsMuted] = useState(false);
    const [isPaused, setIsPaused] = useState(false);

    const iframeRef = useRef<HTMLIFrameElement | null>(null);
    const isMutedRef = useRef(isMuted);
    useEffect(() => {
        isMutedRef.current = isMuted;
    }, [isMuted]);

    const close = useCallback(() => {
        setAnime(null);
        setTrailerId(null);
        setLoadingTrailer(false);
        setTrailerFailed(false);
        setIframeReady(false);
        setIsPaused(false);
    }, []);

    // Listen for global long-press peek events from any anime card
    useEffect(() => {
        const onOpen = (e: Event) => {
            const target = (e as CustomEvent<Anime>).detail;
            if (!target) return;
            setAnime(target);
            setTrailerFailed(false);
            setIframeReady(false);
            setIsPaused(false);
            setIsMuted(false);

            const immediateId = target.trailer?.id && (!target.trailer.site || target.trailer.site.toLowerCase() === 'youtube')
                ? target.trailer.id
                : null;
            if (immediateId) {
                setTrailerId(immediateId);
                setLoadingTrailer(false);
            } else {
                setTrailerId(null);
                setLoadingTrailer(true);
            }
        };
        window.addEventListener(PEEK_OPEN_EVENT, onOpen);
        return () => window.removeEventListener(PEEK_OPEN_EVENT, onOpen);
    }, []);

    // Resolve YouTube trailer key on-demand when not already present on the card
    useEffect(() => {
        if (!anime || trailerId) return;
        let cancelled = false;
        void tmdbService.getTrailerKeyForAnime(anime)
            .then((resolved) => {
                if (cancelled) return;
                if (resolved) {
                    setTrailerId(resolved);
                } else {
                    setTrailerFailed(true);
                }
            })
            .catch(() => {
                if (!cancelled) setTrailerFailed(true);
            })
            .finally(() => {
                if (!cancelled) setLoadingTrailer(false);
            });
        return () => {
            cancelled = true;
        };
    }, [anime, trailerId]);

    // Body scroll lock, Escape, and Android hardware Back handling
    useEffect(() => {
        if (!anime) return;
        const prevOverflow = document.body.style.overflow;
        document.body.style.overflow = 'hidden';

        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape') close();
        };
        const onNativeBack = (e: Event) => {
            e.stopImmediatePropagation();
            close();
        };
        window.addEventListener('keydown', onKeyDown);
        window.addEventListener('yorumi-native-back', onNativeBack, true);

        return () => {
            document.body.style.overflow = prevOverflow;
            window.removeEventListener('keydown', onKeyDown);
            window.removeEventListener('yorumi-native-back', onNativeBack, true);
        };
    }, [anime, close]);

    // Listen for YouTube iframe API error / state messages so blocked embeds fall back gracefully
    useEffect(() => {
        if (!anime || !trailerId) return;
        const onMessage = (event: MessageEvent) => {
            if (!iframeRef.current || event.source !== iframeRef.current.contentWindow) return;
            try {
                const payload = typeof event.data === 'string' ? JSON.parse(event.data) : event.data;
                if (payload?.event === 'onError') {
                    setTrailerFailed(true);
                } else if (payload?.event === 'onReady') {
                    setIframeReady(true);
                } else if (payload?.event === 'onStateChange') {
                    if (payload.info === 1) {
                        setIframeReady(true);
                        setIsPaused(false);
                    } else if (payload.info === 2) {
                        setIsPaused(true);
                    }
                }
            } catch {
                // Ignore non-JSON messages
            }
        };
        window.addEventListener('message', onMessage);
        return () => window.removeEventListener('message', onMessage);
    }, [anime, trailerId]);

    const postYtCommand = useCallback((func: string, args: unknown[] = []) => {
        try {
            iframeRef.current?.contentWindow?.postMessage(
                JSON.stringify({ event: 'command', func, args }),
                '*',
            );
        } catch {
            // Ignore cross-origin postMessage errors
        }
    }, []);

    const displayTitle = useMemo(
        () => (anime ? getDisplayTitle(anime as unknown as Record<string, unknown>, language) : ''),
        [anime, language],
    );

    const previewBackdrop = useMemo(() => {
        if (!anime) return '';
        const tmdb = tmdbService.getCachedBackdropForAnime(anime, 'w780');
        return getDisplayImageUrl(
            tmdb ||
            anime.anilist_banner_image ||
            anime.trailer?.thumbnail ||
            anime.images?.jpg?.large_image_url ||
            anime.images?.jpg?.image_url ||
            anime.anilist_cover_image ||
            '',
        );
    }, [anime]);

    if (!anime || typeof document === 'undefined') return null;

    const watchlistId = getAnimeWatchlistId(anime);
    const favoriteId = String(anime.id || anime.mal_id || watchlistId || '');
    const inWatchlist = watchlistId ? isInWatchList(watchlistId) : false;
    const inFavorites = favoriteId ? isFavorite(favoriteId) : false;
    const posterImage = getDisplayImageUrl(
        anime.images?.jpg?.large_image_url || anime.images?.jpg?.image_url || anime.anilist_cover_image || '',
    );

    const embedSrc = trailerId && !trailerFailed
        ? (getRuntimePlatform() === 'ios'
            ? `https://yorumi.cloud/embed.html?v=${encodeURIComponent(trailerId)}`
            : `https://www.youtube-nocookie.com/embed/${encodeURIComponent(trailerId)}?autoplay=1&mute=0&controls=0&playsinline=1&rel=0&modestbranding=1&showinfo=0&disablekb=1&fs=0&iv_load_policy=3&cc_load_policy=0&loop=1&playlist=${encodeURIComponent(trailerId)}&enablejsapi=1${/^https?:\/\//i.test(window.location.origin) ? `&origin=${encodeURIComponent(window.location.origin)}` : ''}`)
        : null;

    const handleOpenDetails = () => {
        const target = anime;
        close();
        const routeId = getAnimeDetailsRouteId(target);
        if (routeId) {
            navigate(`/anime/details/${encodeURIComponent(routeId)}`, { state: { anime: target } });
        }
    };

    const handleToggleWatchlist = () => {
        if (!watchlistId) return;
        if (inWatchlist) {
            removeFromWatchList(watchlistId);
        } else {
            addToWatchList({
                id: watchlistId,
                anilistId: anime.id ? String(anime.id) : undefined,
                malId: anime.mal_id ? String(anime.mal_id) : undefined,
                title: displayTitle,
                image: posterImage || previewBackdrop,
                score: anime.score,
                type: anime.type,
                status: 'watching',
            });
        }
    };

    const handleToggleFavorite = () => {
        if (!favoriteId) return;
        if (inFavorites) {
            void removeFavorite(favoriteId);
        } else {
            void addFavorite({
                id: favoriteId,
                title: displayTitle,
                image: posterImage || previewBackdrop,
                synopsis: anime.synopsis,
            });
        }
    };

    const toggleMute = (e: React.MouseEvent) => {
        e.stopPropagation();
        const nextMuted = !isMuted;
        setIsMuted(nextMuted);
        postYtCommand(nextMuted ? 'mute' : 'unMute');
    };

    const togglePlayPause = () => {
        if (!embedSrc) return;
        const nextPaused = !isPaused;
        setIsPaused(nextPaused);
        postYtCommand(nextPaused ? 'pauseVideo' : 'playVideo');
    };

    return createPortal(
        <div
            role="dialog"
            aria-modal="true"
            aria-label={`${displayTitle} trailer preview`}
            onClick={close}
            className="fixed inset-0 z-[2147483640] flex flex-col items-center justify-center bg-black/78 px-4 backdrop-blur-md select-none animate-in fade-in"
            style={{
                paddingTop: 'max(env(safe-area-inset-top, 0px), 16px)',
                paddingBottom: 'max(env(safe-area-inset-bottom, 0px), 20px)',
            }}
        >
            <div className="flex w-full max-w-[400px] flex-col items-start">
                {/* Full-bleed Rounded Trailer Card with bottom gradient overlay (no separate footer section) */}
                <div
                    onClick={(e) => {
                        e.stopPropagation();
                        togglePlayPause();
                    }}
                    className="yorumi-peek-pop relative aspect-video w-full overflow-hidden rounded-[22px] border border-white/10 bg-black shadow-[0_24px_64px_rgba(0,0,0,0.92)] cursor-pointer"
                >
                    {previewBackdrop && (
                        <img
                            src={previewBackdrop}
                            alt={displayTitle}
                            decoding="async"
                            className="absolute inset-0 h-full w-full object-cover object-center"
                        />
                    )}

                    {embedSrc && (
                        <iframe
                            ref={iframeRef}
                            src={embedSrc}
                            title={`${displayTitle} Trailer`}
                            allow="autoplay; encrypted-media; picture-in-picture"
                            onLoad={(e) => {
                                const win = e.currentTarget.contentWindow;
                                win?.postMessage(JSON.stringify({ event: 'listening' }), '*');
                                for (const evt of ['onReady', 'onStateChange', 'onError']) {
                                    win?.postMessage(JSON.stringify({ event: 'command', func: 'addEventListener', args: [evt] }), '*');
                                }
                                win?.postMessage(JSON.stringify({ event: 'command', func: isMutedRef.current ? 'mute' : 'unMute', args: [] }), '*');
                                win?.postMessage(JSON.stringify({ event: 'command', func: 'playVideo', args: [] }), '*');
                                setIframeReady(true);
                            }}
                            className={`pointer-events-none absolute top-1/2 left-1/2 h-[136%] w-[136%] -translate-x-1/2 -translate-y-1/2 transition-opacity duration-300 ${
                                iframeReady ? 'opacity-100' : 'opacity-0'
                            }`}
                        />
                    )}

                    {/* Top-left loading / no-trailer status pill */}
                    {loadingTrailer && !embedSrc && (
                        <div className="pointer-events-none absolute top-3 left-3 z-10 inline-flex items-center gap-1.5 rounded-full bg-black/65 px-2.5 py-1 text-[11px] font-bold text-white/90">
                            <Loader2 className="h-3 w-3 animate-spin" />
                            <span>Loading trailer...</span>
                        </div>
                    )}
                    {!loadingTrailer && (!embedSrc || trailerFailed) && (
                        <div className="pointer-events-none absolute top-3 left-3 z-10 inline-flex items-center rounded-full bg-black/65 px-2.5 py-1 text-[11px] font-bold text-white/75">
                            No trailer available
                        </div>
                    )}

                    {/* Centered paused Play indicator */}
                    {embedSrc && isPaused && (
                        <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center bg-black/25">
                            <div className="flex h-12 w-12 items-center justify-center rounded-full bg-black/65 text-white shadow-lg">
                                <Play className="h-6 w-6 fill-current ml-0.5" />
                            </div>
                        </div>
                    )}

                    {/* Smooth bottom gradient overlay: Anime Logo (or text title fallback only) + bottom-right Mute toggle */}
                    <div className="pointer-events-none absolute inset-x-0 bottom-0 z-10 flex items-end justify-between gap-3 bg-gradient-to-t from-black/90 via-black/45 to-transparent px-4 pb-3.5 pt-16">
                        <div className="min-w-0 flex-1 flex items-end">
                            <AnimeLogoImage
                                tmdbId={anime.id || anime.mal_id}
                                title={displayTitle}
                                year={anime.year}
                                episodes={anime.latestEpisode || anime.episodes}
                                format={anime.type}
                                anime={anime}
                                preferLogo
                                size="small"
                                className="max-w-[75%] object-contain object-left drop-shadow-[0_2px_6px_rgba(0,0,0,0.85)]"
                                fallbackClassName="w-full truncate text-[15.5px] font-extrabold text-white leading-snug drop-shadow-[0_1px_4px_rgba(0,0,0,0.9)]"
                                style={{ maxHeight: '36px' }}
                            />
                        </div>

                        {embedSrc && !trailerFailed && (
                            <button
                                type="button"
                                onClick={toggleMute}
                                aria-label={isMuted ? 'Unmute trailer' : 'Mute trailer'}
                                className="pointer-events-auto flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-black/65 border border-white/15 text-white active:scale-90 transition-transform cursor-pointer"
                            >
                                {isMuted ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
                            </button>
                        )}
                    </div>
                </div>

                {/* Left-aligned IG-style Floating Action Menu (icons on left, no dividers) */}
                <div
                    onClick={(e) => e.stopPropagation()}
                    className="yorumi-peek-pop mt-3 w-[68%] max-w-[250px] overflow-hidden rounded-[20px] border border-white/10 bg-[#1a1c26]/95 py-1.5 shadow-[0_16px_40px_rgba(0,0,0,0.85)]"
                >
                    <button
                        type="button"
                        onClick={handleOpenDetails}
                        className="flex w-full items-center gap-3.5 px-4 py-3 text-left text-[15px] font-semibold text-white transition-colors hover:bg-white/[0.06] active:bg-white/[0.1] cursor-pointer"
                    >
                        <Info className="h-5 w-5 shrink-0 text-white/90" />
                        <span>Details</span>
                    </button>

                    <button
                        type="button"
                        onClick={handleToggleWatchlist}
                        className="flex w-full items-center gap-3.5 px-4 py-3 text-left text-[15px] font-semibold text-white transition-colors hover:bg-white/[0.06] active:bg-white/[0.1] cursor-pointer"
                    >
                        {inWatchlist ? (
                            <Check className="h-5 w-5 shrink-0 text-[#0596ff] stroke-[2.75]" />
                        ) : (
                            <Plus className="h-5 w-5 shrink-0 text-white/90" />
                        )}
                        <span>{inWatchlist ? 'In Watchlist' : 'Add to Watchlist'}</span>
                    </button>

                    <button
                        type="button"
                        onClick={handleToggleFavorite}
                        className="flex w-full items-center gap-3.5 px-4 py-3 text-left text-[15px] font-semibold text-white transition-colors hover:bg-white/[0.06] active:bg-white/[0.1] cursor-pointer"
                    >
                        <Heart
                            className={`h-5 w-5 shrink-0 ${
                                inFavorites ? 'fill-rose-400 text-rose-400' : 'text-white/90'
                            }`}
                        />
                        <span>{inFavorites ? 'Favorited' : 'Add to Favorites'}</span>
                    </button>
                </div>
            </div>
        </div>,
        document.body,
    );
}
