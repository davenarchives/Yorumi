import AnimeAudioPicker from '../../../../components/ui/AnimeAudioPicker';
import { getAnimeAudio, matchesDownloadAudio, setAnimeAudio, subscribeAnimeAudio } from '../../../../utils/animeAudio';
import { isNativeDesktop } from '../../../../platform/runtime';
import { memo, useSyncExternalStore, useState, useCallback, useEffect, useMemo, useRef } from 'react';
import { ArrowUpDown, Check, ChevronDown, Download, FolderOpen, Play } from 'lucide-react';
import type { Episode, Anime } from '../../../../types/anime';
import type { StreamLink } from '../../../../types/stream';
import { getPreferredStreamServer, STREAM_SERVER_OPTIONS } from '../../../../hooks/useStreams';
import { getDownloadEpisodeNumbers, getEpisodeWatchKey, getPlaybackEpisodeNumber } from '../../../../utils/episodeWatchKey';
import { runDownloadWorkers } from '../../../../services/downloadWorkers';
import { reserveEpisodes, useDownloads } from '../../../../hooks/useDownloads';
import { useOnlineStatus } from '../../../../hooks/useOnlineStatus';
import { downloadService } from '../../../../services/downloadService';
import { cacheImage, getCachedImage } from '../../../../services/offlineImageCache';
import { getStreamData } from '../../../../utils/streamUtils';
import { USES_LOCAL_SOURCES } from '../../../../config/api';
import { filterReleasedEpisodes } from '../../../../utils/animeAiring';
import type { AnimeEpisodeSegment } from '../../../../utils/animeEpisodeMapping';
import DownloadActionButton from '../../../../components/ui/DownloadActionButton';
import BatchDownloadMenu, { selectItemsForBatchDownload, type BatchDownloadMode } from '../../../../components/shared/BatchDownloadMenu';

export type NormalizedEpisode = Episode & {
    title: string;
    overview?: string;
    thumbnail?: string;
    airDate?: string | null;
    tmdbSeason?: number;
    tmdbEpisode?: number;
    playbackEpisodeNumber?: number;
};

export interface SeasonChip {
    id: number;
    label: string;
    title: string;
    isActive: boolean;
    source?: 'anilist' | 'tmdb' | 'mapping';
    tmdbSeasonNumber?: number;
    offset?: number;
    count?: number;
    anime?: Anime;
    anilistId?: number;
    isVirtual?: boolean;
    segments?: AnimeEpisodeSegment[];
}

const getCompactSeasonLabel = (season: SeasonChip, _animeTitle: string) => {
    if (season.source === 'mapping') return season.label;
    if (season.source === 'tmdb' && season.tmdbSeasonNumber) {
        const arcTitle = String(season.title || '')
            .replace(/^season\s*\d+\s*[:\-–—]\s*/i, '')
            .trim();
        if (arcTitle && !/^season\s*\d+$/i.test(arcTitle)) return arcTitle;
        return `Season ${season.tmdbSeasonNumber}`;
    }

    if (/^season\s+\d+/i.test(String(season.label || '').trim())) {
        return season.label;
    }
    const title = String(season.title || season.label || '').trim();
    const seasonMatch = title.match(/\bseason\s*(\d+)\b/i) || title.match(/\b(\d+)(?:st|nd|rd|th)\s*season\b/i);
    const courMatch = title.match(/\bcour\s*(\d+)\b/i) || title.match(/\b(\d+)(?:st|nd|rd|th)\s*cour\b/i);
    const partMatch = title.match(/\bpart\s*(\d+)\b/i) || title.match(/\b(\d+)(?:st|nd|rd|th)\s*part\b/i);
    const explicitUnits = [
        seasonMatch ? `Season ${seasonMatch[1]}` : '',
        courMatch ? `Cour ${courMatch[1]}` : '',
        partMatch ? `Part ${partMatch[1]}` : '',
    ].filter(Boolean);

    if (explicitUnits.length > 0) return explicitUnits.join(' ');
    return title || season.label;
};

const formatEpisodeAirDate = (airDate?: string | null): string | null => {
    if (!airDate) return null;
    const parsed = new Date(airDate);
    if (Number.isNaN(parsed.getTime())) return null;
    return parsed.toLocaleDateString('en-US', {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
    });
};

const formatEpisodeDuration = (epDuration?: string, animeDuration?: string, isMovie?: boolean): string => {
    const raw = epDuration || animeDuration || '';
    const match = raw.match(/(\d+)\s*(?:min|m\b)/i) || raw.match(/^(\d+)$/);
    if (match) {
        return `${match[1]} min`;
    }
    return isMovie ? '110 min' : '24 min';
};

type ThumbnailProps = { src?: string; fallback?: string; priority?: boolean };

const sharedThumbCallbacks = new WeakMap<Element, () => void>();
let sharedThumbObserver: IntersectionObserver | null = null;
const getSharedThumbObserver = (): IntersectionObserver | null => {
    if (typeof window === 'undefined' || !window.IntersectionObserver) return null;
    if (!sharedThumbObserver) {
        sharedThumbObserver = new IntersectionObserver(
            (entries) => {
                for (const entry of entries) {
                    if (!entry.isIntersecting) continue;
                    const cb = sharedThumbCallbacks.get(entry.target);
                    if (cb) {
                        sharedThumbCallbacks.delete(entry.target);
                        sharedThumbObserver?.unobserve(entry.target);
                        cb();
                    }
                }
            },
            { rootMargin: '180px' }
        );
    }
    return sharedThumbObserver;
};

function EpisodeThumbnail(props: ThumbnailProps) {
    const slot = useRef<HTMLDivElement>(null);
    const [visible, setVisible] = useState(() => Boolean(props.priority) || !window.IntersectionObserver);
    useEffect(() => {
        const el = slot.current;
        if (visible || !el) return;
        const observer = getSharedThumbObserver();
        if (!observer) {
            setVisible(true);
            return;
        }
        sharedThumbCallbacks.set(el, () => setVisible(true));
        observer.observe(el);
        return () => {
            sharedThumbCallbacks.delete(el);
            observer.unobserve(el);
        };
    }, [visible]);
    if (!visible) return <div ref={slot} className="h-full w-full bg-[#0d0d0d]" />;
    return <VisibleThumbnail {...props} />;
}

function VisibleThumbnail({ src, fallback, priority = false }: ThumbnailProps) {
    const isOnline = useOnlineStatus();
    const [failed, setFailed] = useState(false);
    const [useFallback, setUseFallback] = useState(false);
    const [loaded, setLoaded] = useState(false);
    const [cachedSrc, setCachedSrc] = useState<string | null>(null);
    const [cachedFallback, setCachedFallback] = useState<string | null>(null);

    // Online: let the browser HTTP cache load network thumbnails directly (avoids 2x fetch & blob-swap flicker).
    // Offline: hydrate from our persisted CacheStorage/IndexedDB offline image store.
    useEffect(() => {
        let cancelled = false;
        setFailed(false);
        setUseFallback(false);
        setLoaded(false);
        setCachedSrc(null);
        setCachedFallback(null);

        if (isOnline) return;

        if (src) {
            void getCachedImage(src).then((hit) => {
                if (!cancelled && hit) {
                    setCachedSrc(hit);
                    setLoaded(true);
                }
            });
        }

        if (fallback) {
            void getCachedImage(fallback).then((hit) => {
                if (!cancelled && hit) {
                    setCachedFallback(hit);
                }
            });
        }

        return () => {
            cancelled = true;
        };
    }, [src, fallback, isOnline]);

    const resolvedFallback = cachedFallback || fallback;
    const displaySrc = cachedSrc || (useFallback ? resolvedFallback : (src || resolvedFallback));

    if (!displaySrc || failed) {
        return <div className="h-full w-full bg-[#0d0d0d]" />;
    }

    const showSeparateFallback = Boolean(resolvedFallback && !cachedSrc && displaySrc !== resolvedFallback);

    return (
        <div className="relative h-full w-full bg-[#0d0d0d]">
            {showSeparateFallback && (
                <img src={resolvedFallback} alt="" className="absolute inset-0 h-full w-full object-cover" aria-hidden="true" />
            )}
            <img
                src={displaySrc}
                alt=""
                className={`absolute inset-0 h-full w-full object-cover transition-opacity duration-200 ${showSeparateFallback && !loaded ? 'opacity-0' : 'opacity-100'}`}
                loading={priority ? 'eager' : 'lazy'}
                fetchPriority={priority ? 'high' : 'auto'}
                decoding="async"
                onLoad={() => setLoaded(true)}
                onError={() => {
                    if (!cachedSrc && src) {
                        void getCachedImage(src).then(async (hit) => {
                            if (hit && hit !== src) {
                                setCachedSrc(hit);
                                setLoaded(true);
                                return;
                            }
                            if (resolvedFallback && resolvedFallback !== displaySrc) {
                                if (!useFallback) {
                                    setUseFallback(true);
                                    return;
                                }
                            }
                            setFailed(true);
                        });
                    } else if (!useFallback && resolvedFallback && displaySrc !== resolvedFallback) {
                        setUseFallback(true);
                    } else {
                        setFailed(true);
                    }
                }}
            />
        </div>
    );
}

interface DetailsEpisodeGridProps {
    episodes: NormalizedEpisode[];
    watchedEpisodes: Set<string>;
    activeEpParam: string | null;
    seasonChips?: SeasonChip[];
    isLoading?: boolean;
    skeletonCount?: number;
    fallbackCoverImage?: string;
    animeId?: string;
    animeTitle?: string;
    animeImage?: string;
    animeDuration?: string;
    scraperSession?: string;
    anilistId?: number;
    malId?: number;
    altTitles?: string[];
    onSeasonClick?: (season: SeasonChip) => void;
    onEpisodeClick: (ep: NormalizedEpisode) => void;
    isMovie?: boolean;
}

type EpisodeCardProps = {
    episode: NormalizedEpisode;
    isWatched: boolean;
    isActive: boolean;
    isHighlighted: boolean;
    fallbackCoverImage?: string;
    animeDuration?: string;
    onEpisodeClick: (ep: NormalizedEpisode) => void;
    onDownload: (ep: NormalizedEpisode) => void;
    onCancelDownload: (epNum: number) => void;
    onDeleteDownload: (epNum: number) => void;
    isDownloaded: boolean;
    downloadProgress?: number;
    isDownloading: boolean;
    isResolvingDownload: boolean;
    downloadError?: string;
    hideEpisodeNumber?: boolean;
    isMovie?: boolean;
    prioritizeThumbnail?: boolean;
};

const EpisodeCard = memo(function EpisodeCard({
    episode,
    isWatched,
    isActive,
    isHighlighted,
    fallbackCoverImage,
    animeDuration,
    onEpisodeClick,
    onDownload,
    onCancelDownload,
    onDeleteDownload,
    isDownloaded,
    downloadProgress = 0,
    isDownloading,
    isResolvingDownload,
    downloadError,
    hideEpisodeNumber = false,
    isMovie = false,
    prioritizeThumbnail = false,
}: EpisodeCardProps) {
    const cleanTitle = episode.title ? episode.title.split('<note-split>')[0].trim() : '';
    const displayTitle = cleanTitle || `Episode ${episode.episodeNumber}`;
    const thumbnail = episode.thumbnail || episode.snapshot || fallbackCoverImage;
    const epNum = getPlaybackEpisodeNumber(episode) || Number(episode.episodeNumber || 1);
    const formattedDate = formatEpisodeAirDate(episode.airDate);
    const formattedDuration = formatEpisodeDuration(episode.duration, animeDuration, isMovie);

    return (
        <div
            key={episode.session || episode.episodeNumber}
            onClick={() => onEpisodeClick(episode)}
            className="yorumi-episode-card group relative flex flex-row items-start gap-3 text-left cursor-pointer select-none sm:flex-col sm:gap-0"
            title={displayTitle}
        >
            {/* 16:9 Landscape Thumbnail Box */}
            <div
                className={`relative aspect-video w-[42%] shrink-0 sm:w-full overflow-hidden rounded-[10px] sm:rounded-[14px] bg-[#0d0d0d] transition-transform duration-200 group-hover:scale-[1.015] ${
                    isHighlighted ? 'ring-2 ring-white' : ''
                }`}
            >
                <EpisodeThumbnail
                    key={`${thumbnail || ''}:${fallbackCoverImage || ''}`}
                    src={thumbnail}
                    fallback={fallbackCoverImage}
                    priority={prioritizeThumbnail}
                />

                {/* Top-Left Episode Number Pill */}
                {!hideEpisodeNumber && (
                    <div className="pointer-events-none absolute top-2.5 left-2.5 z-10 inline-flex h-[24px] min-w-[26px] items-center justify-center rounded-full bg-black/75 px-2 text-[12px] font-extrabold leading-none text-white">
                        {episode.episodeNumber}
                    </div>
                )}

                {/* Top-Right Watched & Desktop Download Controls */}
                <div
                    className="absolute top-2.5 right-2.5 z-10 flex items-center gap-1.5"
                    onClick={(e) => e.stopPropagation()}
                >
                    <div className="hidden sm:flex">
                        <DownloadActionButton
                            state={isResolvingDownload ? 'queued' : isDownloading ? 'downloading' : isDownloaded ? 'downloaded' : 'available'}
                            progress={Math.max(1, downloadProgress)}
                            error={downloadError}
                            disabled={isDownloading || isResolvingDownload}
                            onDownload={() => onDownload(episode)}
                            onCancel={() => onCancelDownload(epNum)}
                            onDelete={() => onDeleteDownload(epNum)}
                            iconClassName="h-6 w-6"
                            buttonClassName={`flex h-7 w-7 items-center justify-center bg-transparent transition-opacity border-0 outline-none focus:outline-none cursor-pointer ${
                                downloadError
                                    ? 'text-red-400 opacity-100'
                                    : isDownloaded || isDownloading || isResolvingDownload
                                    ? 'text-white opacity-100'
                                    : 'text-white/90 opacity-0 group-hover:opacity-100 hover:text-white'
                            }`}
                            title={
                                downloadError
                                    ? downloadError
                                    : isDownloaded
                                    ? 'Downloaded (Click to delete)'
                                    : isDownloading
                                    ? `Downloading ${downloadProgress}%`
                                    : isResolvingDownload
                                    ? 'Resolving stream...'
                                    : 'Download episode'
                            }
                        />
                    </div>

                    {/* Top-Right Watched Circle (shown on thumbnail for both mobile & desktop) */}
                    <div
                        className={`pointer-events-none flex h-6 w-6 items-center justify-center rounded-full transition-colors ${
                            isWatched
                                ? 'bg-emerald-500 text-black'
                                : 'bg-black/65 text-transparent'
                        }`}
                    >
                        <Check className="h-3.5 w-3.5 stroke-[3]" />
                    </div>
                </div>

                {/* Playing / Hover Overlay */}
                {isActive ? (
                    <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/55">
                        <div className="flex items-center gap-1.5 text-xs font-extrabold tracking-wider text-white">
                            <Play className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
                            Now Playing
                        </div>
                    </div>
                ) : (
                    <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/30 opacity-0 transition-opacity duration-200 group-hover:opacity-100">
                        <div className="flex h-11 w-11 items-center justify-center rounded-full bg-black/70 text-white">
                            <svg className="h-5 w-5 fill-current translate-x-0.5" viewBox="0 0 24 24">
                                <path d="M8 5v14l11-7z" />
                            </svg>
                        </div>
                    </div>
                )}
            </div>

            {/* Episode Title + Air Date & Duration */}
            <div className="min-w-0 flex-1 sm:mt-2.5 flex flex-col">
                <h4
                    className={`line-clamp-2 pr-8 sm:pr-0 text-[15px] font-extrabold leading-[1.3] transition-colors ${
                        isWatched ? 'text-white/70' : 'text-white group-hover:text-white/90'
                    }`}
                >
                    {displayTitle}
                </h4>
                <div className="mt-1 flex min-w-0 items-center gap-2 overflow-hidden whitespace-nowrap text-[12px] sm:text-[13px] font-semibold text-white/50">
                    {formattedDate && <span className="shrink-0">{formattedDate}</span>}
                    <span className="shrink-0">{formattedDuration}</span>
                </div>
            </div>
            {/* Mobile Right-Side Download Button */}
            <div className="absolute right-0 top-0 z-10 sm:hidden">
                <DownloadActionButton
                    state={isResolvingDownload ? 'queued' : isDownloading ? 'downloading' : isDownloaded ? 'downloaded' : 'available'}
                    progress={Math.max(1, downloadProgress)}
                    error={downloadError}
                    disabled={isDownloading || isResolvingDownload}
                    onDownload={() => onDownload(episode)}
                    onCancel={() => onCancelDownload(epNum)}
                    onDelete={() => onDeleteDownload(epNum)}
                    iconClassName="h-6 w-6"
                    buttonClassName={`flex h-10 w-10 items-center justify-center rounded-full bg-transparent border-0 outline-none focus:outline-none active:scale-90 transition-transform touch-manipulation ${
                        downloadError
                            ? 'text-red-400'
                            : isDownloaded || isDownloading || isResolvingDownload
                            ? 'text-white'
                            : 'text-white/85'
                    }`}
                    ariaLabel={
                        downloadError
                            ? downloadError
                            : isDownloaded
                            ? 'Downloaded for offline (Tap to delete)'
                            : isDownloading
                            ? `Downloading ${downloadProgress}%`
                            : isResolvingDownload
                            ? 'Resolving stream...'
                            : 'Download episode'
                    }
                />
            </div>
        </div>
    );
});

const EpisodeCardSkeleton = () => (
    <div className="flex flex-col animate-pulse">
        <div className="aspect-video w-full rounded-[14px] bg-white/[0.06]" />
        <div className="mt-2.5 h-4 w-3/4 rounded bg-white/[0.08]" />
        <div className="mt-1.5 h-3.5 w-1/2 rounded bg-white/[0.05]" />
    </div>
);

export default function DetailsEpisodeGrid({
    episodes,
    watchedEpisodes,
    activeEpParam,
    seasonChips = [],
    isLoading = false,
    skeletonCount = 12,
    fallbackCoverImage,
    animeId = '',
    animeTitle = '',
    animeImage = '',
    animeDuration,
    scraperSession = '',
    anilistId,
    malId,
    altTitles = [],
    onSeasonClick,
    onEpisodeClick,
    isMovie = false,
}: DetailsEpisodeGridProps) {
    const { isEpisodeDownloaded, getDownloadProgress, startDownload, cancelDownload, deleteDownload } = useDownloads();
    const [resolvingEpisodes, setResolvingEpisodes] = useState<Set<number>>(new Set());
    const audio = useSyncExternalStore(subscribeAnimeAudio, getAnimeAudio);
    const [downloadErrors, setDownloadErrors] = useState<Map<number, string>>(new Map());
    const [descending, setDescending] = useState(false);
    const [toolbarDownloadMenuOpen, setToolbarDownloadMenuOpen] = useState(false);
    const [mobileGrid, setMobileGrid] = useState(false);
    const [episodeSearch, setEpisodeSearch] = useState('');
    const [seasonMenuOpen, setSeasonMenuOpen] = useState(false);
    const seasonMenuRef = useRef<HTMLDivElement | null>(null);
    const isDesktopApp = isNativeDesktop();

    useEffect(() => {
        if (!seasonMenuOpen) return;
        const handleClickOutside = (event: MouseEvent) => {
            if (seasonMenuRef.current && !seasonMenuRef.current.contains(event.target as Node)) {
                setSeasonMenuOpen(false);
            }
        };
        document.addEventListener('mousedown', handleClickOutside);
        return () => document.removeEventListener('mousedown', handleClickOutside);
    }, [seasonMenuOpen]);

    const reserve = useCallback((episodes: NormalizedEpisode[]) => reserveEpisodes(
        animeId, animeTitle || 'Anime', animeImage || fallbackCoverImage || '',
        (animeId ? episodes : []).map(ep => ({ number: getPlaybackEpisodeNumber(ep) || Number(ep.episodeNumber || 1), title: ep.title })),
    ), [animeId, animeTitle, animeImage, fallbackCoverImage]);

    const handleDownloadEpisode = useCallback(
        async (ep: NormalizedEpisode, reservation = reserve([ep])) => {
            const epNum = getPlaybackEpisodeNumber(ep) || Number(ep.episodeNumber || 1);
            if (!animeId || !epNum || !reservation(epNum, 'check')) return;

            setDownloadErrors((prev) => {
                const next = new Map(prev);
                next.delete(epNum);
                return next;
            });
            setResolvingEpisodes((prev) => new Set(prev).add(epNum));
            try {
                const preferredProvider = getPreferredStreamServer();
                const providers = USES_LOCAL_SOURCES
                    ? preferredProvider === 'himmel' ? ['himmel', 'frieren'] : [preferredProvider, 'himmel']
                    : [
                        preferredProvider,
                        ...STREAM_SERVER_OPTIONS.map(({ key }) => key).filter((key) => key !== preferredProvider),
                    ];

                const rankDownloadCandidates = (streams: StreamLink[]): StreamLink[] => {
                    const playable = streams.filter(s => matchesDownloadAudio(s, audio));
                    const downloadable = playable.filter(
                        (s) => s.isHls || Boolean(s.url && (s.url.includes('.m3u8') || s.url.includes('.mp4') || s.url.includes('/api/scraper/proxy')))
                    );
                    const withSubs = downloadable.filter((s) => s.subtitles && s.subtitles.length > 0);
                    const withoutSubs = downloadable.filter((s) => !s.subtitles || s.subtitles.length === 0);
                    const rest = playable.filter((s) => !downloadable.includes(s));
                    return [...withSubs, ...withoutSubs, ...rest];
                };

                const seenUrls = new Set<string>();
                const candidates: StreamLink[] = [];
                const resolveProvider = async (provider: string) => {
                    const streams = await getStreamData(ep, scraperSession || animeTitle, {
                        title: animeTitle, titles: altTitles, anilistId, malId, provider,
                    });
                    return rankDownloadCandidates(streams || []);
                };
                // Keep the preferred server first. Avoid waiting on a second native
                // source when the first already has the requested audio.
                const results = USES_LOCAL_SOURCES
                    ? await Promise.allSettled([resolveProvider(providers[0])])
                    : await Promise.allSettled(providers.map(resolveProvider));
                if (USES_LOCAL_SOURCES && (results[0].status === 'rejected' || !results[0].value.length)) {
                    results.push(...await Promise.allSettled([resolveProvider(providers[1])]));
                }
                for (const result of results) {
                    if (result.status !== 'fulfilled') continue;
                    for (const stream of result.value) {
                        const primaryUrl = String(stream.directUrl || stream.url || '').trim();
                        if (!primaryUrl || seenUrls.has(primaryUrl)) continue;
                        seenUrls.add(primaryUrl);
                        candidates.push(stream);
                    }
                }

                // Prefer candidates with soft subtitles first, preserving provider priority order within each tier
                candidates.sort((a, b) => {
                    const aSub = a.subtitles && a.subtitles.length > 0 ? 1 : 0;
                    const bSub = b.subtitles && b.subtitles.length > 0 ? 1 : 0;
                    return bSub - aSub;
                });

                if (candidates.length === 0) {
                    throw new Error(`${audio === 'dub' ? 'Dub' : 'Sub'} unavailable for this episode. Try another audio option.`);
                }

                // Persist episode thumbnail & title for offline viewing and cache image bytes
                const epThumbUrl = ep.thumbnail || ep.snapshot || fallbackCoverImage;
                downloadService.saveOfflineEpisodeThumbnail(animeId, animeTitle || 'Anime', epNum, {
                    title: ep.title,
                    thumbnail: epThumbUrl,
                    overview: ep.overview,
                    airDate: ep.airDate || undefined,
                });
                if (epThumbUrl) void cacheImage(epThumbUrl).catch(() => undefined);

                if (!reservation(epNum, 'claim')) return;
                let lastError: unknown = null;
                let succeeded = false;
                for (const candidate of candidates.slice(0, 4)) {
                    const streamDownloadUrl = String(candidate.directUrl || candidate.url || '');
                    try {
                        await startDownload({
                            animeId,
                            animeTitle: animeTitle || 'Anime',
                            animeImage: animeImage || fallbackCoverImage || '',
                            episodeNumber: epNum,
                            episodeTitle: ep.title,
                            streamUrl: streamDownloadUrl,
                            referer: candidate.referer,
                            isHls: candidate.isHls,
                            quality: candidate.quality,
                            audio,
                            subtitles: candidate.subtitles,
                        });
                        succeeded = true;
                        break;
                    } catch (candidateErr) {
                        lastError = candidateErr;
                        console.warn(`[Download] Candidate failed for ep ${epNum}, trying next server:`, candidateErr);
                    }
                }

                if (!succeeded) {
                    throw lastError instanceof Error ? lastError : new Error('All download servers failed for this episode');
                }
            } catch (err) {
                console.error(`Failed to download episode ${epNum}:`, err);
                const message = err instanceof Error ? err.message : 'Download failed';
                reservation(epNum, 'fail', message);
                setDownloadErrors((prev) => new Map(prev).set(epNum, message));
                window.setTimeout(() => {
                    setDownloadErrors((prev) => {
                        if (prev.get(epNum) !== message) return prev;
                        const next = new Map(prev);
                        next.delete(epNum);
                        return next;
                    });
                }, 10_000);
            } finally {
                setResolvingEpisodes((prev) => {
                    const next = new Set(prev);
                    next.delete(epNum);
                    return next;
                });
            }
        },
        [animeId, animeTitle, animeImage, fallbackCoverImage, scraperSession, anilistId, malId, altTitles, startDownload, reserve, audio]
    );

    const releasedEpisodes = useMemo(
        () => filterReleasedEpisodes(episodes),
        [episodes]
    );

    const watchedCount = useMemo(() => {
        return releasedEpisodes.reduce((acc, ep) => {
            const key = getEpisodeWatchKey(ep);
            return watchedEpisodes.has(key) ? acc + 1 : acc;
        }, 0);
    }, [releasedEpisodes, watchedEpisodes]);

    const handleDownloadByMode = useCallback(async (mode: BatchDownloadMode) => {
        const unwatchedUndownloaded = releasedEpisodes.filter((ep) => {
            const watchKey = getEpisodeWatchKey(ep);
            if (watchedEpisodes.has(watchKey)) return false;
            const epNum = getPlaybackEpisodeNumber(ep) || Number(ep.episodeNumber || 1);
            const activeNumbers = getDownloadEpisodeNumbers(ep);
            const downloaded = isEpisodeDownloaded(animeId, epNum, animeTitle, anilistId, activeNumbers);
            const progress = getDownloadProgress(animeId, epNum, anilistId, activeNumbers, animeTitle);
            const isDownloading = progress?.status === 'queued' || progress?.status === 'downloading' || progress?.status === 'paused' || progress?.status === 'saving';
            const isResolving = resolvingEpisodes.has(epNum);
            return !downloaded && !isDownloading && !isResolving;
        });

        const episodesToDownload = selectItemsForBatchDownload(unwatchedUndownloaded, mode);
        if (!animeId || episodesToDownload.length === 0) return;

        const reservation = reserve(episodesToDownload);
        await runDownloadWorkers(episodesToDownload, 2, ep => handleDownloadEpisode(ep, reservation));
    }, [
        releasedEpisodes,
        watchedEpisodes,
        animeId,
        animeTitle,
        anilistId,
        isEpisodeDownloaded,
        getDownloadProgress,
        resolvingEpisodes,
        handleDownloadEpisode,
        reserve,
    ]);

    const handleOpenFolder = useCallback(() => {
        downloadService.openDownloadsFolder('Anime');
    }, []);

    useEffect(() => {
        const toggleSort = () => setDescending((value) => !value);
        const toggleView = () => setMobileGrid((value) => !value);
        const downloadAll = () => { void handleDownloadByMode('unread'); };
        const downloadByMode = (event: Event) => {
            const mode = (event as CustomEvent<BatchDownloadMode>).detail || 'unread';
            void handleDownloadByMode(mode);
        };
        window.addEventListener('yorumi:anime:toggle-sort', toggleSort);
        window.addEventListener('yorumi:anime:toggle-view', toggleView);
        window.addEventListener('yorumi:anime:download-all', downloadAll);
        window.addEventListener('yorumi:anime:download-mode', downloadByMode);
        return () => {
            window.removeEventListener('yorumi:anime:toggle-sort', toggleSort);
            window.removeEventListener('yorumi:anime:toggle-view', toggleView);
            window.removeEventListener('yorumi:anime:download-all', downloadAll);
            window.removeEventListener('yorumi:anime:download-mode', downloadByMode);
        };
    }, [handleDownloadByMode]);

    const displayedEpisodes = useMemo(() => {
        const ordered = descending ? [...releasedEpisodes].reverse() : releasedEpisodes;
        const query = episodeSearch.trim().toLowerCase();
        if (!query) return ordered;
        return ordered.filter((ep) => {
            const epNum = String(ep.episodeNumber || '');
            const title = String(ep.title || '').toLowerCase();
            return epNum.includes(query) || title.includes(query);
        });
    }, [descending, episodeSearch, releasedEpisodes]);

    const activeSeasonChip = useMemo(
        () => seasonChips.find((chip) => chip.isActive) || seasonChips[0] || null,
        [seasonChips]
    );
    const compactSeasonLabel = activeSeasonChip ? getCompactSeasonLabel(activeSeasonChip, animeTitle) : '';
    const arcLabel = compactSeasonLabel.split(/[:：]\s+/).at(-1)?.trim();
    const activeSeasonLabel = seasonChips.length <= 1 && !/\b(?:season|cour|part)\s*\d+\b/i.test(compactSeasonLabel)
        ? `Season ${activeSeasonChip?.tmdbSeasonNumber || 1}`
        : arcLabel || compactSeasonLabel || 'Season 1';

    const handleCancelDownload = useCallback((num: number) => {
        setResolvingEpisodes((prev) => {
            const next = new Set(prev);
            next.delete(num);
            return next;
        });
        cancelDownload(animeId, num, animeTitle);
    }, [animeId, animeTitle, cancelDownload]);

    const handleDeleteDownload = useCallback((num: number) => {
        deleteDownload(animeId, num);
    }, [animeId, deleteDownload]);

    return (
        <div className="pt-1">
            {isMovie && <div className="mb-4 flex justify-end"><AnimeAudioPicker value={audio} onChange={setAnimeAudio} /></div>}
            {downloadErrors.size > 0 && (
                <p role="status" className="mb-3 text-sm text-red-300">
                    {Array.from(downloadErrors.values()).at(-1)}
                </p>
            )}
            {/* Episode Toolbar: Season Dropdown + Search Episodes + Oldest/Newest Sort + Watched Count */}
            {!isMovie && (
                <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
                    <div className="flex w-full flex-wrap items-center gap-2.5 sm:w-auto">
                        {/* Season Dropdown Pill */}
                        <div className="flex w-full min-w-0 items-center justify-between gap-2 sm:w-auto">
                            <div ref={seasonMenuRef} className="relative min-w-0 flex-1 sm:flex-none">
                                {seasonChips.length > 1 ? <button
                                    type="button"
                                    aria-expanded={seasonMenuOpen}
                                    aria-label={`Choose season: ${compactSeasonLabel}`}
                                    onClick={() => setSeasonMenuOpen((prev) => !prev)}
                                    className={`flex h-10 w-full sm:w-auto items-center justify-between gap-2 rounded-full bg-white/[0.10] px-4 text-[14px] font-bold text-white transition-colors border-0 outline-none focus:outline-none ${
                                        seasonChips.length > 1 ? 'hover:bg-white/[0.15] cursor-pointer' : 'cursor-default'
                                    }`}
                                >
                                    <span className="min-w-0 max-w-[180px] truncate">{activeSeasonLabel}</span>
                                    <ChevronDown
                                        className={`h-4 w-4 shrink-0 text-white/75 transition-transform duration-200 ${
                                            seasonMenuOpen ? 'rotate-180' : ''
                                        }`}
                                    />
                                </button> : (
                                    <span className="block h-10 truncate px-4 text-[14px] font-bold leading-10 text-white">
                                        {activeSeasonLabel}
                                    </span>
                                )}

                                {seasonMenuOpen && seasonChips.length > 1 && (
                                    <div className="absolute inset-x-0 top-full z-30 mt-2 max-h-[min(45dvh,18rem)] overflow-y-auto overscroll-contain rounded-2xl border border-white/10 bg-[#161616]/95 p-1.5 shadow-2xl backdrop-blur-xl">
                                        {seasonChips.map((season) => (
                                            <button
                                                key={season.id}
                                                type="button"
                                                aria-current={season.isActive ? 'true' : undefined}
                                                onClick={() => {
                                                    setSeasonMenuOpen(false);
                                                    onSeasonClick?.(season);
                                                }}
                                                className={`flex w-full items-center justify-between gap-3 rounded-xl px-3.5 py-2.5 text-left text-[13.5px] font-bold transition-colors border-0 outline-none focus:outline-none cursor-pointer ${
                                                    season.isActive
                                                        ? 'bg-white/[0.14] text-white'
                                                        : 'text-white/75 hover:bg-white/[0.08] hover:text-white'
                                                }`}
                                            >
                                                <span className="min-w-0 whitespace-normal [overflow-wrap:anywhere]">{getCompactSeasonLabel(season, animeTitle)}</span>
                                            </button>
                                        ))}
                                    </div>
                                )}
                            </div>
                            <AnimeAudioPicker value={audio} onChange={setAnimeAudio} />
                        </div>

                        {/* Search Episodes Pill Input */}
                        <input
                            type="text"
                            value={episodeSearch}
                            onChange={(e) => setEpisodeSearch(e.target.value)}
                            placeholder="Search episodes"
                            className="h-10 min-w-0 flex-1 sm:flex-none sm:w-60 md:w-64 rounded-full bg-white/[0.10] px-4 text-[14px] font-semibold text-white placeholder-white/50 transition-colors focus:bg-white/[0.15] border-0 outline-none focus:outline-none"
                        />

                        {/* Sort Oldest / Newest Pill */}
                        <button
                            type="button"
                            onClick={() => setDescending((value) => !value)}
                            className="flex h-10 items-center gap-1.5 rounded-full bg-white/[0.10] px-4 text-[14px] font-bold text-white transition-colors hover:bg-white/[0.15] border-0 outline-none focus:outline-none cursor-pointer"
                            title={descending ? 'Sorted newest first' : 'Sorted oldest first'}
                        >
                            <ArrowUpDown className="h-3.5 w-3.5 text-white/80" />
                            <span>{descending ? 'Newest' : 'Oldest'}</span>
                        </button>

                        {/* Batch Download & Desktop Folder Actions */}
                        {releasedEpisodes.length > 0 && (
                            <div className="flex items-center gap-2">
                                <div className="relative">
                                    <button
                                        type="button"
                                        onClick={() => setToolbarDownloadMenuOpen((open) => !open)}
                                        className="flex h-10 w-10 items-center justify-center rounded-full bg-white/[0.10] text-white/80 transition-colors hover:bg-white/[0.15] hover:text-white border-0 outline-none focus:outline-none cursor-pointer"
                                        title="Download episodes"
                                        aria-label="Download episodes"
                                    >
                                        <Download className="h-4 w-4" />
                                    </button>
                                    <BatchDownloadMenu
                                        isOpen={toolbarDownloadMenuOpen}
                                        onClose={() => setToolbarDownloadMenuOpen(false)}
                                        unit="episode"
                                        placement="bottom-right"
                                        onSelect={(mode) => { void handleDownloadByMode(mode); }}
                                    />
                                </div>
                                {isDesktopApp && (
                                    <button
                                        type="button"
                                        onClick={handleOpenFolder}
                                        className="flex h-10 w-10 items-center justify-center rounded-full bg-white/[0.10] text-white/80 transition-colors hover:bg-white/[0.15] hover:text-white border-0 outline-none focus:outline-none cursor-pointer"
                                        title="Open downloads folder"
                                        aria-label="Open downloads folder"
                                    >
                                        <FolderOpen className="h-4 w-4" />
                                    </button>
                                )}
                            </div>
                        )}
                    </div>

                    {/* Right Watched Counter */}
                    {releasedEpisodes.length > 0 && (
                        <div className="text-[14px] font-bold text-white/75">
                            {watchedCount}/{releasedEpisodes.length} watched
                        </div>
                    )}
                </div>
            )}

            {/* Episode Cards Grid */}
            <div>
                <div
                    className={`grid ${
                        mobileGrid
                            ? 'grid-cols-5 gap-2 sm:grid-cols-6 md:grid-cols-8 lg:grid-cols-10'
                            : 'grid-cols-1 gap-x-5 gap-y-4 sm:gap-y-7 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4'
                    }`}
                >
                    {isLoading ? (
                        Array.from({ length: skeletonCount }).map((_, index) => (
                            <EpisodeCardSkeleton key={`episode-skeleton-${index}`} />
                        ))
                    ) : displayedEpisodes.length > 0 ? (
                        displayedEpisodes.map((ep, index) => {
                            const epNum = getPlaybackEpisodeNumber(ep) || Number(ep.episodeNumber || 1);
                            const watchedKey = getEpisodeWatchKey(ep);
                            const isWatched = watchedEpisodes.has(watchedKey);
                            const activeNumbers = [
                                String(ep.episodeNumber),
                                ep.playbackEpisodeNumber ? String(ep.playbackEpisodeNumber) : '',
                                ep._tmdbAbsolute ? String(ep._tmdbAbsolute) : '',
                            ].filter(Boolean);
                            const isActive = Boolean(activeEpParam && activeNumbers.includes(activeEpParam));
                            const isHighlighted = isActive || (!activeEpParam && index === 0);

                            const isDownloaded = isEpisodeDownloaded(
                                animeId,
                                epNum,
                                animeTitle,
                                anilistId,
                                getDownloadEpisodeNumbers(ep)
                            );
                            const progressInfo = getDownloadProgress(
                                animeId,
                                epNum,
                                anilistId,
                                getDownloadEpisodeNumbers(ep),
                                animeTitle
                            );
                            const isDownloading =
                                progressInfo?.status === 'queued' ||
                                progressInfo?.status === 'downloading' ||
                                progressInfo?.status === 'paused' ||
                                progressInfo?.status === 'saving';
                            const downloadError =
                                downloadErrors.get(epNum) ||
                                (progressInfo?.status === 'error' ? progressInfo.error || 'Download failed' : undefined);
                            const isResolving = resolvingEpisodes.has(epNum) && !isDownloading && !isDownloaded;

                            if (mobileGrid) {
                                return (
                                    <button
                                        key={`${ep.tmdbSeason || 'ep'}-${ep.tmdbEpisode || ep.episodeNumber}-${ep.playbackEpisodeNumber || ''}`}
                                        type="button"
                                        onClick={() => onEpisodeClick(ep)}
                                        className={`aspect-square rounded-lg text-sm font-bold transition-colors active:scale-95 border-0 outline-none focus:outline-none ${
                                            isActive
                                                ? 'bg-white text-black'
                                                : isWatched
                                                ? 'bg-emerald-500/20 text-emerald-300'
                                                : 'bg-[#1a1a1a] text-gray-200'
                                        }`}
                                        title={ep.title || `Episode ${epNum}`}
                                    >
                                        {epNum}
                                    </button>
                                );
                            }

                            return (
                                <EpisodeCard
                                    key={`${animeId}-${ep.tmdbSeason || 'ep'}-${ep.tmdbEpisode || ep.episodeNumber}-${ep.playbackEpisodeNumber || ''}`}
                                    episode={ep}
                                    isWatched={isWatched}
                                    isActive={isActive}
                                    isHighlighted={isHighlighted}
                                    fallbackCoverImage={fallbackCoverImage}
                                    animeDuration={animeDuration}
                                    onEpisodeClick={onEpisodeClick}
                                    onDownload={handleDownloadEpisode}
                                    onCancelDownload={handleCancelDownload}
                                    onDeleteDownload={handleDeleteDownload}
                                    isDownloaded={isDownloaded}
                                    downloadProgress={progressInfo?.progress || 0}
                                    isDownloading={isDownloading}
                                    isResolvingDownload={isResolving}
                                    downloadError={downloadError}
                                    hideEpisodeNumber={isMovie}
                                    isMovie={isMovie}
                                    prioritizeThumbnail={index < 12}
                                />
                            );
                        })
                    ) : (
                        <div className="col-span-full py-8 text-center text-sm font-semibold text-white/50">
                            No episodes found.
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
}
