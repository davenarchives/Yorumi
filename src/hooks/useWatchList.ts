import { useCallback, useSyncExternalStore } from 'react';
import { storage, type WatchListItem } from '../utils/storage';

interface WatchListSnapshot {
    rawKey: string;
    items: WatchListItem[];
    idSet: Set<string>;
}

const getRawWatchListKey = () => {
    try {
        const vault = typeof sessionStorage !== 'undefined' && sessionStorage.getItem('_yrm_vlt_s') === 'unlocked';
        const storageKey = vault ? 'yorumi_vault_watch_list' : 'yorumi_watch_list';
        return `${storageKey}:${localStorage.getItem(storageKey) ?? ''}`;
    } catch {
        return '';
    }
};

let watchListSnapshot: WatchListSnapshot | null = null;
const getWatchListSnapshot = (): WatchListSnapshot => {
    const rawKey = getRawWatchListKey();
    if (watchListSnapshot && watchListSnapshot.rawKey === rawKey) {
        return watchListSnapshot;
    }
    const items = storage.getWatchList();
    watchListSnapshot = {
        rawKey,
        items,
        idSet: new Set(items.map((item) => item.id)),
    };
    return watchListSnapshot;
};

const subscribeWatchList = (listener: () => void) => {
    const handle = () => {
        if (!watchListSnapshot || watchListSnapshot.rawKey !== getRawWatchListKey()) {
            listener();
        }
    };
    window.addEventListener('yorumi-storage-updated', handle);
    window.addEventListener('yorumi-offline-history-restored', handle);
    return () => {
        window.removeEventListener('yorumi-storage-updated', handle);
        window.removeEventListener('yorumi-offline-history-restored', handle);
    };
};

export function useWatchList() {
    const snapshot = useSyncExternalStore(subscribeWatchList, getWatchListSnapshot, getWatchListSnapshot);
    const loading = false;

    const addToWatchList = useCallback((item: Omit<WatchListItem, 'addedAt'>) => {
        storage.addToWatchList(item, item.status || 'watching');
    }, []);

    const removeFromWatchList = useCallback((id: string) => {
        storage.removeFromWatchList(id);
    }, []);

    const isInWatchList = useCallback((id: string) => {
        const normalizedId = String(id || '').trim();
        if (!normalizedId) return false;
        return snapshot.idSet.has(normalizedId);
    }, [snapshot]);

    return {
        watchList: snapshot.items,
        loading,
        addToWatchList,
        removeFromWatchList,
        isInWatchList,
    };
}
