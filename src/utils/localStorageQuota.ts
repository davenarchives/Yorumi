const VOLATILE_STORAGE_PREFIXES = [
    'yorumi_api_cache_',
    'yorumi_api_cache_v',
    'yorumi_home_cache_',
    'yorumi_logo_cache_',
    'yorumi_stream_cache_',
    'yorumi_anilist_season_chain_',
    'yorumi_ep_cache_',
    'yorumi_tmdb_cache_',
    'yorumi_manga_cache_',
    'yorumi_ln_cache_',
];

// Rebuildable HTTP responses must not crowd out user-managed lists. Keep
// downloaded files, offline library snapshots, history and preferences intact.
const isLibraryKey = (key: string) => ['yorumi_watch_list', 'yorumi_read_list', 'yorumi_ln_read_list_v1'].includes(key);

const isQuotaError = (error: unknown) => {
    if (!error || typeof error !== 'object') return false;
    const record = error as { name?: string; code?: number };
    return (
        record.name === 'QuotaExceededError' ||
        record.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
        record.code === 22 ||
        record.code === 1014
    );
};

const estimateSize = (value: string | null) => (value ? value.length * 2 : 0);

const pruneVolatileLocalStorage = (protectedKey = '') => {
    if (typeof localStorage === 'undefined') return;

    const candidates: Array<{ key: string; size: number }> = [];
    for (let index = 0; index < localStorage.length; index += 1) {
        const key = localStorage.key(index);
        if (!key || key === protectedKey) continue;
        const catalog = (isLibraryKey(protectedKey) || protectedKey.startsWith('yorumi_reading_source_v1:') || protectedKey.startsWith('yorumi_download_library_repaired_v1:')) && key.startsWith('yorumi_offline_v1:') &&
            !key.includes('_content_') && !key.includes('_scraper_details_');
        if (!catalog && !VOLATILE_STORAGE_PREFIXES.some((prefix) => key.startsWith(prefix))) continue;
        candidates.push({ key, size: estimateSize(localStorage.getItem(key)) });
    }

    candidates
        .sort((a, b) => b.size - a.size)
        .slice(0, isLibraryKey(protectedKey) ? 1 : Math.max(1, Math.ceil(candidates.length / 2)))
        .forEach(({ key }) => {
            try {
                localStorage.removeItem(key);
            } catch {
                // Ignore cleanup failures; the caller will still handle the original write.
            }
        });
};

export const setLocalStorageWithCleanup = (key: string, value: string) => {
    try {
        localStorage.setItem(key, value);
        return true;
    } catch (error) {
        if (!isQuotaError(error)) return false;
    }

    do {
        const before = localStorage.length;
        pruneVolatileLocalStorage(key);
        if (localStorage.length >= before) return false;
        try {
            localStorage.setItem(key, value);
            return true;
        } catch (error) {
            if (!isQuotaError(error)) return false;
        }
    } while (isLibraryKey(key));
    return false;
};
