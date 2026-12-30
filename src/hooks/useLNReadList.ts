import { useCallback, useSyncExternalStore } from 'react';
import type { LNReadListItem } from '../types/ln';
import { readLNReadList, toggleNovelInLibrary, STORAGE_EVENT } from '../utils/lnReadList';

interface LNReadListSnapshot {
    raw: string;
    items: LNReadListItem[];
    idSet: Set<string>;
}

const getRawLNReadList = () => {
    try {
        return localStorage.getItem('yorumi_ln_read_list_v1') ?? '';
    } catch {
        return '';
    }
};

let lnReadListSnapshot: LNReadListSnapshot | null = null;
const getLNReadListSnapshot = (): LNReadListSnapshot => {
    const raw = getRawLNReadList();
    if (lnReadListSnapshot && lnReadListSnapshot.raw === raw) {
        return lnReadListSnapshot;
    }
    const items = readLNReadList();
    lnReadListSnapshot = {
        raw,
        items,
        idSet: new Set(items.filter(Boolean).map((item) => String(item.id))),
    };
    return lnReadListSnapshot;
};

const subscribeLNReadList = (listener: () => void) => {
    const handle = () => {
        if (!lnReadListSnapshot || lnReadListSnapshot.raw !== getRawLNReadList()) {
            listener();
        }
    };
    window.addEventListener(STORAGE_EVENT, handle);
    window.addEventListener('yorumi-offline-history-restored', handle);
    return () => {
        window.removeEventListener(STORAGE_EVENT, handle);
        window.removeEventListener('yorumi-offline-history-restored', handle);
    };
};

export function useLNReadList() {
    const snapshot = useSyncExternalStore(subscribeLNReadList, getLNReadListSnapshot, getLNReadListSnapshot);

    const toggleLNReadList = useCallback((item: Omit<LNReadListItem, 'addedAt'>) => {
        if (!item || !item.id) return;
        try {
            toggleNovelInLibrary(item);
        } catch (e) {
            console.error('Failed to toggle LN read list item:', e);
        }
    }, []);

    const isInLNReadList = useCallback((id: string | number) => {
        if (!id) return false;
        return snapshot.idSet.has(String(id));
    }, [snapshot]);

    return {
        readList: snapshot.items,
        toggleLNReadList,
        isInLNReadList,
    };
}
