import { setLocalStorageWithCleanup } from './localStorageQuota';
import type { LNReadListItem } from '../types/ln';

const STORAGE_KEY = 'yorumi_ln_read_list_v1';
export const STORAGE_EVENT = 'yorumi-storage-updated';

export const readLNReadList = (): LNReadListItem[] => {
    try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (!raw) return [];
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed.filter((p): p is LNReadListItem => Boolean(p && p.id)) : [];
    } catch {
        return [];
    }
};

export function setLNReadList(items: LNReadListItem[]) {
    if (!setLocalStorageWithCleanup(STORAGE_KEY, JSON.stringify(items))) throw Error('Library storage full');
    window.dispatchEvent(new CustomEvent(STORAGE_EVENT));
}

export function addNovelToLibrary(item: Omit<LNReadListItem, 'addedAt'>) {
    const current = readLNReadList();
    if (!item.id || current.some(entry => String(entry.id) === String(item.id))) return;
    setLNReadList([{ ...item, addedAt: new Date().toISOString() }, ...current]);
}

export function toggleNovelInLibrary(item: Omit<LNReadListItem, 'addedAt'>) {
    const current = readLNReadList();
    const next = current.filter(entry => String(entry.id) !== String(item.id));
    if (current.length === next.length) return addNovelToLibrary(item);
    setLNReadList(next);
}
