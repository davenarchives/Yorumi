import { isAndroidDownloadStorageAvailable, nativeCatalog } from '../platform/nativeDownloadStorage';
import { getCachedImage, prefetchImages } from './offlineImageCache';

type RecordKey = { id: string; filePath?: string; pages?: { filePath?: string }[] };

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
    return new Promise((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
}

function commit(db: IDBDatabase, store: string, change: (table: IDBObjectStore) => void) {
    return new Promise<void>((resolve, reject) => {
        const tx = db.transaction(store, 'readwrite');
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error);
        change(tx.objectStore(store));
    });
}

const warn = (error: unknown) => console.warn('Download catalog synchronization failed', error);

export function createDownloadIndex<T extends RecordKey>(
    open: () => Promise<IDBDatabase>, store: string, summarize: (item: T) => T, mirrorNative = true
) {
    let index: Promise<Map<string, T>> | undefined;

    const read = async (id: string): Promise<T | undefined> => {
        const db = await open();
        return requestResult(db.transaction(store).objectStore(store).get(id));
    };

    async function backup(item: T) {
        if (!isAndroidDownloadStorageAvailable()) return;
        if (!mirrorNative) return;
        if (!item.filePath && !item.pages?.[0]?.filePath) return;
        await nativeCatalog({ store, action: 'save', id: item.id, record: item });
    }

    async function reconcile(db: IDBDatabase) {
        const ids = await requestResult(db.transaction(store).objectStore(store).getAllKeys());
        const diff = await nativeCatalog({ action: 'compare', store, ids });
        // Only exchange missing records. Never copy video or page bytes over the bridge.
        for (const token of diff.restore) {
            try {
                const { record } = await nativeCatalog({ store, action: 'read', token });
                if (record) await commit(db, store, table => table.add(record));
            } catch (error) { warn(error); }
        }
        return diff.backup;
    }

    async function migrate(ids: string[]) {
        for (const id of ids) {
            try {
                const item = await read(id);
                if (item) await backup(item);
            } catch (error) { warn(error); }
        }
    }

    async function load() {
        const db = await open();
        const missing = mirrorNative && isAndroidDownloadStorageAvailable() ? await reconcile(db).catch(warn) : [];
        // Backfill old records in the background. Do not delay the first library render.
        if (missing?.length) void migrate(missing).catch(warn);
        return new Promise<Map<string, T>>((resolve, reject) => {
            const result = new Map<string, T>();
            const tx = db.transaction(store);
            const request = tx.objectStore(store).openCursor();
            request.onsuccess = () => {
                const cursor = request.result;
                if (!cursor) return;
                const item = summarize(cursor.value);
                result.set(item.id, item);
                cursor.continue();
            };
            tx.oncomplete = () => resolve(result);
            tx.onabort = () => reject(tx.error);
        });
    }

    function ready() {
        return index ??= load().catch(error => {
            index = undefined;
            throw error;
        });
    }

    return {
        async list() { return Array.from((await ready()).values()); },
        async get(id: string) {
            return (await ready()).has(id) ? read(id) : undefined;
        },
        async save(item: T) {
            const rows = await ready();
            await backup(item).catch(warn);
            await commit(await open(), store, table => table.put(item));
            rows.set(item.id, summarize(item));
        },
        async remove(id: string) {
            const rows = await ready();
            await commit(await open(), store, table => table.delete(id));
            rows.delete(id);
            if (mirrorNative && isAndroidDownloadStorageAvailable()) await nativeCatalog({ store, action: 'delete', id }).catch(warn);
        },
    };
}

export async function downloadCovers(images: string[]) {
    const unique = [...new Set(images.filter(Boolean))];
    const covers = new Map<string, string>();
    for (let i = 0; i < unique.length; i += 4) {
        await Promise.all(unique.slice(i, i + 4).map(async url => {
            const cached = await getCachedImage(url).catch(() => null);
            if (cached) covers.set(url, cached);
        }));
    }
    if (typeof navigator !== 'undefined' && navigator.onLine) {
        void prefetchImages(unique.filter(url => !covers.has(url))).catch(() => undefined);
    }
    return covers;
}
