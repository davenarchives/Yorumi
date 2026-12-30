import React, { useCallback, useRef, useState } from 'react';
import { getCachedImage, getDisplayImageUrl, getLocalProxyImageUrl, isProxiedImageUrl } from '../../utils/image';

// Track URLs already decoded in this session so remounted cards paint at opacity-100 on frame 0.
const decodedUrls = new Set<string>();
const MAX_DECODED_URLS = 800;

const rememberDecoded = (url: string) => {
    if (!url) return;
    if (decodedUrls.size >= MAX_DECODED_URLS) {
        const oldest = decodedUrls.values().next().value;
        if (oldest) decodedUrls.delete(oldest);
    }
    decodedUrls.add(url);
};

export interface PosterImageProps {
    src?: string | null;
    fallbackSrc?: string | null;
    alt: string;
    className?: string;
    priority?: boolean;
    draggable?: boolean;
    ariaHidden?: boolean;
    showTitleFallback?: boolean;
}

interface PosterImageInnerProps extends PosterImageProps {
    primaryUrl: string;
    secondaryUrl: string;
    rawPrimary: string;
    rawSecondary: string;
}

const PosterImageInner: React.FC<PosterImageInnerProps> = ({
    primaryUrl,
    secondaryUrl,
    rawPrimary,
    rawSecondary,
    alt,
    className = 'block h-full w-full object-cover',
    priority = false,
    draggable = false,
    ariaHidden = false,
    showTitleFallback = true,
}) => {
    const initial = primaryUrl || secondaryUrl || '';
    const [activeSrc, setActiveSrc] = useState<string>(initial);
    const [failed, setFailed] = useState<boolean>(!initial);
    const [loaded, setLoaded] = useState<boolean>(() => Boolean(initial && decodedUrls.has(initial)));
    const stageRef = useRef<number>(primaryUrl ? 0 : 1);

    const setImgNode = useCallback((node: HTMLImageElement | null) => {
        if (node && node.complete && node.naturalWidth > 0 && activeSrc) {
            rememberDecoded(activeSrc);
            setLoaded(true);
        }
    }, [activeSrc]);

    const handleLoad = useCallback(() => {
        if (activeSrc) rememberDecoded(activeSrc);
        setLoaded(true);
    }, [activeSrc]);

    const handleError = useCallback(() => {
        const current = activeSrc;
        // Stage 0 -> 1: Try secondary fallbackSrc (e.g. poster when banner fails)
        if (stageRef.current < 1 && secondaryUrl && secondaryUrl !== current) {
            stageRef.current = 1;
            setActiveSrc(secondaryUrl);
            setLoaded(decodedUrls.has(secondaryUrl));
            return;
        }
        // Stage 1 -> 2: If direct HTTPS failed, retry once via local Rust/web media proxy
        const unproxiedCandidate = /^https?:\/\//i.test(rawPrimary) && !isProxiedImageUrl(rawPrimary)
            ? rawPrimary
            : (/^https?:\/\//i.test(rawSecondary) && !isProxiedImageUrl(rawSecondary) ? rawSecondary : '');
        if (stageRef.current < 2 && unproxiedCandidate) {
            const proxied = getLocalProxyImageUrl(unproxiedCandidate);
            if (proxied && proxied !== current) {
                stageRef.current = 2;
                setActiveSrc(proxied);
                setLoaded(decodedUrls.has(proxied));
                return;
            }
        }
        // Stage 2 -> 3: Check offline CacheStorage / IDB
        if (stageRef.current < 3) {
            stageRef.current = 3;
            const lookupKey = rawPrimary || rawSecondary || current;
            if (lookupKey) {
                void getCachedImage(lookupKey).then((cached) => {
                    if (cached && cached !== current) {
                        setActiveSrc(cached);
                        setLoaded(true);
                    } else {
                        setFailed(true);
                    }
                });
                return;
            }
        }
        setFailed(true);
    }, [activeSrc, secondaryUrl, rawPrimary, rawSecondary]);

    if (failed || !activeSrc) {
        if (!showTitleFallback || ariaHidden) {
            return <div className="h-full w-full bg-gradient-to-br from-[#191b24] to-[#0e0f15]" aria-hidden="true" />;
        }
        return (
            <div className="flex h-full w-full items-center justify-center bg-gradient-to-br from-[#1a1c26] via-[#13141c] to-[#0d0e14] p-3 text-center">
                <span className="line-clamp-3 text-[11px] font-semibold leading-snug text-white/45">
                    {alt}
                </span>
            </div>
        );
    }

    return (
        <img
            ref={setImgNode}
            src={activeSrc}
            alt={ariaHidden ? '' : alt}
            aria-hidden={ariaHidden || undefined}
            draggable={draggable}
            loading={priority ? 'eager' : 'lazy'}
            fetchPriority={priority ? 'high' : undefined}
            decoding="async"
            referrerPolicy="no-referrer"
            onLoad={handleLoad}
            onError={handleError}
            className={`${className} transition-opacity duration-200 ease-out ${loaded ? 'opacity-100' : 'opacity-0'}`}
        />
    );
};

/**
 * Seamless poster/cover image component:
 * - Routes hotlink-protected CDNs through local Rust/web proxy automatically.
 * - Sets referrerPolicy="no-referrer" and decoding="async".
 * - Paints cached/already-decoded images immediately (0ms, no fade flash); fades uncached images smoothly in.
 * - Recovers via fallbackSrc -> local proxy -> offline CacheStorage -> clean dark fallback (never broken icon).
 */
const PosterImage: React.FC<PosterImageProps> = (props) => {
    const primaryUrl = getDisplayImageUrl(props.src);
    const secondaryUrl = getDisplayImageUrl(props.fallbackSrc);
    const rawPrimary = String(props.src || '').trim();
    const rawSecondary = String(props.fallbackSrc || '').trim();

    return (
        <PosterImageInner
            key={`${primaryUrl}||${secondaryUrl}`}
            {...props}
            primaryUrl={primaryUrl}
            secondaryUrl={secondaryUrl}
            rawPrimary={rawPrimary}
            rawSecondary={rawSecondary}
        />
    );
};

export default React.memo(PosterImage);
