import { useState, useEffect } from 'react';
import type { LNReadListItem } from '../types/ln';

import { readLNReadList, toggleNovelInLibrary, STORAGE_EVENT } from '../utils/lnReadList';

export function useLNReadList() {
    const [readList, setReadList] = useState<LNReadListItem[]>(readLNReadList);

    useEffect(() => {
        const reload = () => setReadList(readLNReadList());
        window.addEventListener(STORAGE_EVENT, reload);
        return () => window.removeEventListener(STORAGE_EVENT, reload);
    }, []);

    const toggleLNReadList = (item: Omit<LNReadListItem, 'addedAt'>) => {
        if (!item || !item.id) return;
        try {
            toggleNovelInLibrary(item);
        } catch (e) {
            console.error('Failed to toggle LN read list item:', e);
        }
    };

    const isInLNReadList = (id: string | number) => {
        if (!id || !Array.isArray(readList)) return false;
        return readList.some((p) => Boolean(p && String(p.id) === String(id)));
    };

    return {
        readList,
        toggleLNReadList,
        isInLNReadList,
    };
}
