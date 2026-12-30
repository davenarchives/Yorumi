import { useCallback, useSyncExternalStore } from 'react';
import { storage, type ReadListItem } from '../utils/storage';

interface ReadListSnapshot {
    rawKey: string;
    items: ReadListItem[];
    idSet: Set<string>;
}

const getRawReadListKey = () => {
    try {
        const vault = typeof sessionStorage !== 'undefined' && sessionStorage.getItem('_yrm_vlt_s') === 'unlocked';
        const storageKey = vault ? 'yorumi_vault_read_list' : 'yorumi_read_list';
        return `${storageKey}:${localStorage.getItem(storageKey) ?? ''}`;
    } catch {
        return '';
    }
};

let readListSnapshot: ReadListSnapshot | null = null;
const getReadListSnapshot = (): ReadListSnapshot => {
    const rawKey = getRawReadListKey();
    if (readListSnapshot && readListSnapshot.rawKey === rawKey) {
        return readListSnapshot;
    }
    const items = storage.getReadList();
    readListSnapshot = {
        rawKey,
        items,
        idSet: new Set(items.map((item) => item.id)),
    };
    return readListSnapshot;
};

const subscribeReadList = (listener: () => void) => {
    const handle = () => {
        if (!readListSnapshot || readListSnapshot.rawKey !== getRawReadListKey()) {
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

export function useReadList() {
    const snapshot = useSyncExternalStore(subscribeReadList, getReadListSnapshot, getReadListSnapshot);
    const loading = false;

    const addToReadList = useCallback((item: Omit<ReadListItem, 'addedAt'>) => {
        storage.addToReadList(item, item.status || 'reading');
    }, []);

    const removeFromReadList = useCallback((id: string) => {
        storage.removeFromReadList(id);
    }, []);

    const isInReadList = useCallback((id: string) => {
        return snapshot.idSet.has(id);
    }, [snapshot]);

    return {
        readList: snapshot.items,
        loading,
        addToReadList,
        removeFromReadList,
        isInReadList,
    };
}
