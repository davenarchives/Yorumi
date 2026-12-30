import { useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { useContinueWatching } from '../hooks/useContinueWatching';
import { useDownloads } from '../hooks/useDownloads';
import { useOnlineStatus } from '../hooks/useOnlineStatus';
import { useAppPrefs } from '../utils/appPrefs';
import { isDownloadAnimeIdMatch, isDownloadTitleMatch } from '../services/downloadService';
import { isPlayableAnimeDownload } from '../utils/offlineFiltering';
import { buildAnimeDetailsPath } from '../utils/animeNavigation';
import ContinueWatching from '../features/anime/components/ContinueWatching';
import type { Anime } from '../types/anime';
export default function ContinueWatchingPage() {
    const navigate = useNavigate();
    const isOnline = useOnlineStatus();
    const { downloadedOnly } = useAppPrefs();
    const { downloads } = useDownloads();
    const { continueWatchingList, removeFromHistory } = useContinueWatching();
    const visibleItems = useMemo(() => {
        if (isOnline && !downloadedOnly) return continueWatchingList;
        const playable = downloads.filter(isPlayableAnimeDownload);
        if (playable.length === 0) return [];
        return continueWatchingList.filter((item) =>
            playable.some((d) =>
                isDownloadAnimeIdMatch(d.animeId, item.animeId, Number(item.anilistId || 0) || undefined)
                || isDownloadTitleMatch(d.animeTitle, item.animeTitle)
            )
        );
    }, [continueWatchingList, downloads, downloadedOnly, isOnline]);
    return (
        <div className="min-h-screen bg-[#07090d] pt-24">
            <div className="max-w-[1400px] mx-auto px-4 md:px-8">
                <ContinueWatching
                    items={visibleItems}
                    variant="page"
                    onBack={() => window.history.state?.idx > 0 ? navigate(-1) : navigate('/', { replace: true })}
                    onRemove={(animeId) => removeFromHistory(animeId)}
                    onWatchClick={(anime: Anime, episodeNumber: number, startSeconds?: number) => {
                        const resume = Number.isFinite(startSeconds) ? Math.max(0, Math.floor(startSeconds || 0)) : 0;
                        const path = buildAnimeDetailsPath(anime, { episode: episodeNumber, time: resume });
                        if (path) navigate(path, { state: { anime } });
                    }}
                />
            </div>
        </div>
    );
}
