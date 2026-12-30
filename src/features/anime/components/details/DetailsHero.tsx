import { useEffect, useMemo, useState } from 'react';
import type { Anime } from '../../../../types/anime';
import { getDisplayImageUrl } from '../../../../utils/image';
import { tmdbService } from '../../../../services/tmdbService';
import { isMobileShell } from '../../../../platform/runtime';

interface DetailsHeroProps {
    anime: Anime;
    breadcrumbParent?: string;
}

export default function DetailsHero({ anime }: DetailsHeroProps) {
    const fallbackPoster = anime.images?.jpg?.large_image_url
        || anime.images?.jpg?.image_url
        || anime.anilist_cover_image
        || '';

    const animeKey = `${anime.id || ''}:${anime.mal_id || ''}:${anime.tmdbId || ''}:${anime.title || ''}`;
    const isDesktopViewport = typeof window !== 'undefined' ? window.innerWidth >= 768 : !isMobileShell();

    const cachedOriginal = useMemo(
        () => (isDesktopViewport ? tmdbService.getCachedBackdropForAnime(anime, 'w1280') : null),
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [animeKey, isDesktopViewport]
    );
    const cachedPreview = useMemo(
        () => (isDesktopViewport ? tmdbService.getCachedBackdropForAnime(anime, 'w780') : null),
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [animeKey, isDesktopViewport]
    );
    const cachedTmdbPoster = useMemo(
        () => (!isDesktopViewport ? tmdbService.getCachedPosterForAnime(anime, 'w780') : null),
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [animeKey, isDesktopViewport]
    );

    const [resolvedBackdropState, setResolvedBackdropState] = useState<{ key: string; url: string | null }>({
        key: '',
        url: null,
    });
    const [resolvedPosterState, setResolvedPosterState] = useState<{ key: string; url: string | null }>({
        key: '',
        url: null,
    });
    const [hdLoadedKey, setHdLoadedKey] = useState('');

    useEffect(() => {
        let cancelled = false;
        if (isDesktopViewport) {
            void tmdbService.getBackdropForAnime(anime, 'w1280').then((backdrop) => {
                if (!cancelled && backdrop) {
                    setResolvedBackdropState({ key: animeKey, url: backdrop });
                }
            });
        } else {
            void tmdbService.getPosterForAnime(anime, 'w780').then((posterUrl) => {
                if (!cancelled && posterUrl) {
                    setResolvedPosterState({ key: animeKey, url: posterUrl });
                }
            });
        }
        return () => {
            cancelled = true;
        };
    }, [anime, animeKey, isDesktopViewport]);

    const tmdbBackdrop = (resolvedBackdropState.key === animeKey ? resolvedBackdropState.url : null) || cachedOriginal;
    const rawPrimaryBackdrop = tmdbBackdrop || anime.anilist_banner_image || cachedPreview || fallbackPoster;
    const primaryBackdrop = getDisplayImageUrl(rawPrimaryBackdrop);
    const previewBackdrop = cachedPreview ? getDisplayImageUrl(cachedPreview) : null;

    const baseMobilePoster = getDisplayImageUrl(fallbackPoster);
    const hdMobilePoster = getDisplayImageUrl(
        (resolvedPosterState.key === animeKey ? resolvedPosterState.url : null) || cachedTmdbPoster
    );
    const hdMobileReady = Boolean(hdMobilePoster && hdLoadedKey === `${animeKey}:${hdMobilePoster}`);
    const hdDesktopReady = Boolean(primaryBackdrop && hdLoadedKey === `${animeKey}:${primaryBackdrop}`);

    return (
        <div className="spotlight-track-mask pointer-events-none absolute inset-x-0 top-0 z-0 h-screen min-h-[640px] w-full overflow-hidden select-none">
            {/* Mobile crisp portrait poster backdrop (instant upgraded AniList base + crisp TMDB w780 crossfade) */}
            {baseMobilePoster ? (
                <img
                    src={baseMobilePoster}
                    alt=""
                    aria-hidden="true"
                    loading="eager"
                    fetchPriority="high"
                    decoding="async"
                    referrerPolicy="no-referrer"
                    onError={(e) => { (e.currentTarget as HTMLImageElement).style.opacity = '0'; }}
                    className="md:hidden absolute inset-0 h-full w-full object-cover object-top"
                />
            ) : null}
            {hdMobilePoster && hdMobilePoster !== baseMobilePoster ? (
                <img
                    src={hdMobilePoster}
                    alt=""
                    aria-hidden="true"
                    loading="eager"
                    fetchPriority="high"
                    decoding="async"
                    referrerPolicy="no-referrer"
                    onLoad={() => setHdLoadedKey(`${animeKey}:${hdMobilePoster}`)}
                    onError={(e) => { (e.currentTarget as HTMLImageElement).style.opacity = '0'; }}
                    className={`md:hidden absolute inset-0 h-full w-full object-cover object-top transition-opacity duration-300 ${hdMobileReady ? 'opacity-100' : 'opacity-0'}`}
                />
            ) : null}

            {/* Desktop instant cached w780 preview layer from home cards so transition has zero flicker */}
            {previewBackdrop && previewBackdrop !== primaryBackdrop && (
                <img
                    src={previewBackdrop}
                    alt=""
                    aria-hidden="true"
                    loading="eager"
                    decoding="async"
                    referrerPolicy="no-referrer"
                    onError={(e) => { (e.currentTarget as HTMLImageElement).style.opacity = '0'; }}
                    className="hidden md:block absolute inset-0 h-full w-full object-cover object-center"
                />
            )}

            {primaryBackdrop ? (
                <img
                    src={primaryBackdrop}
                    alt=""
                    aria-hidden="true"
                    loading="eager"
                    fetchPriority="high"
                    decoding="async"
                    referrerPolicy="no-referrer"
                    onLoad={() => setHdLoadedKey(`${animeKey}:${primaryBackdrop}`)}
                    onError={(e) => { (e.currentTarget as HTMLImageElement).style.opacity = '0'; }}
                    className={`hidden md:block absolute inset-0 h-full w-full object-cover object-center transition-opacity duration-300 ${previewBackdrop && previewBackdrop !== primaryBackdrop && !hdDesktopReady ? 'opacity-0' : 'opacity-100'}`}
                />
            ) : null}

            {/* Exact same vignette overlays as SpotlightHero + smooth mobile bottom fade into #070707 */}
            <div className="absolute inset-y-0 left-0 w-full md:w-[65%] bg-gradient-to-r from-[#070707]/85 via-[#070707]/45 to-transparent z-10 pointer-events-none" />
            <div className="absolute inset-x-0 top-0 h-[22%] bg-gradient-to-b from-black/60 to-transparent z-10 pointer-events-none" />
            <div className="absolute inset-y-0 right-0 w-[15%] bg-gradient-to-l from-black/45 to-transparent z-10 pointer-events-none" />
            <div className="md:hidden absolute inset-x-0 bottom-0 h-[55%] bg-gradient-to-t from-[#070707] via-[#070707]/80 to-transparent z-10 pointer-events-none" />
        </div>
    );
}
