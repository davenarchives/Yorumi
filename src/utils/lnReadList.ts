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

export function addNovelToLibrary(item: Omit<LNReadListItem, 'addedAt'>) {
    const current = readLNReadList();
    if (!item.id || current.some(entry => String(entry.id) === String(item.id))) return;
    localStorage.setItem(STORAGE_KEY, JSON.stringify([{ ...item, addedAt: new Date().toISOString() }, ...current]));
    window.dispatchEvent(new CustomEvent(STORAGE_EVENT));
}

export function toggleNovelInLibrary(item: Omit<LNReadListItem, 'addedAt'>) {
    const current = readLNReadList();
    const next = current.filter(entry => String(entry.id) !== String(item.id));
    if (current.length === next.length) return addNovelToLibrary(item);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    window.dispatchEvent(new CustomEvent(STORAGE_EVENT));
}
