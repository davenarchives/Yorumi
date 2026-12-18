import { setLocalStorageWithCleanup } from './localStorageQuota';
import { storage } from './storage';
import { sameSeries, uniqueSeries } from './seriesIdentity';
import { addNovelToLibrary, readLNReadList, setLNReadList } from './lnReadList';

export function addDownloadedSeries(kind: 'anime' | 'manga' | 'ln', id: string | number, title: string, image: string, catalogId?: string | number) {
    const item = { id: String(id).trim(), title, image };
    if (!item.id || /^vault[-:]/i.test(item.id)) return;
    // Library persistence is separate from the completed media transaction.
    try {
        const list = kind === 'anime' ? storage.getWatchList() : kind === 'manga' ? storage.getReadList() : readLNReadList();
        const identity = { ...item, anilistId: catalogId };
        if (list.some(entry => sameSeries(entry, identity))) return;
        if (kind === 'anime') storage.addToWatchList(item, 'plan_to_watch');
        else if (kind === 'manga') storage.addToReadList({ ...item, scraperId: /^\d+$/.test(item.id) ? undefined : item.id, anilistId: Number(catalogId) ? String(catalogId) : undefined }, 'plan_to_read');
        else addNovelToLibrary(item);
    } catch (error) {
        console.error('Unable to add downloaded series to Library', error);
    }
}

// Repair old missing rows once per format. Subsequent removals are intentional.
// Use only completed download metadata, never blobs, page arrays or vault items.
type SavedSeries = { id: string | number; title: string; image: string; downloadedAt: number };
export function repairDownloadedLibrary<T>(kind: 'anime' | 'manga' | 'ln', downloads: T[], describe: (row: T) => SavedSeries) {
    const marker = 'yorumi_download_library_repaired_v1:' + kind;
    if (!downloads.length || localStorage.getItem(marker)) return;
    const current = kind === 'anime' ? storage.getWatchList() : kind === 'manga' ? storage.getReadList() : readLNReadList();
    const records = downloads.map(describe).filter(row => row.id && row.title && !/^vault[-:]/i.test(String(row.id)));
    if (!records.length) return;
    const missing = uniqueSeries([...current, ...records]).filter((row): row is SavedSeries => 'downloadedAt' in row)
        .map(({id, title, image, downloadedAt}) => ({
            id: String(id), title, image: image?.startsWith('data:') ? '' : image || '', addedAt: downloadedAt || Date.now(),
        }));
    if (missing.length) {
        if (kind === 'anime') storage.setWatchList([...storage.getWatchList(), ...missing.map(row => ({ ...row, status: 'plan_to_watch' as const }))]);
        else if (kind === 'manga') storage.setReadList([...storage.getReadList(), ...missing.map(row => ({ ...row, status: 'plan_to_read' as const }))]);
        else setLNReadList([...readLNReadList(), ...missing.map(row => ({ ...row, addedAt: new Date(row.addedAt).toISOString() }))]);
        const saved = kind === 'anime' ? storage.getWatchList() : kind === 'manga' ? storage.getReadList() : readLNReadList();
        if (saved.length < current.length + missing.length) return;
    }
    setLocalStorageWithCleanup(marker, '1');
}
