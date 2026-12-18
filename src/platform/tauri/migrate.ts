import { isNativeMobile, isTauri } from '../runtime';
import { androidCall, androidListener, tauriAndroid } from './android';

const marker = 'yorumi_tauri_import_v1';
type Part = {text: string; last: boolean};

// Import before loading any module that reads preferences or initializes an empty DB.
// Interrupted copies can be replayed without overwriting newer target data.
export async function migrateMobileData() {
    if (!isTauri() || !isNativeMobile()) return;
    const android = tauriAndroid();
    // Retry iOS previews that marked a partitioned, empty iframe as imported.
    const completed = android ? marker : 'yorumi_ios_import_v2';
    if (localStorage.getItem(completed)) return;
    const ios = android ? undefined : (await import('@tauri-apps/api/core')).invoke;
    const bridge = window as Window & { __yorumiLegacyReceive?: (raw: string) => void };
    let database: IDBDatabase | undefined;
    const blobs = new Map<number, Blob[]>();
    function decode(_key: string, value: unknown) {
        if (value && typeof value === 'object' && '__yorumiBlob' in value &&
            typeof value.__yorumiBlob === 'number' && 'size' in value && 'mime' in value) {
            const blob = new Blob(blobs.get(value.__yorumiBlob) || [], { type: String(value.mime) });
            if (blob.size !== value.size) throw new Error('Incomplete offline file');
            blobs.delete(value.__yorumiBlob);
            return blob;
        }
        return value;
    }
    let table = '';
    let buffer = '';
    let stop: () => void = () => {};
    try {
        await new Promise<void>((resolve, reject) => {
            let timer: number;
            const reset = () => {
                clearTimeout(timer);
                timer = window.setTimeout(() => reject(new Error('The previous library did not respond')), 30000);
            };
            const process = async (part: Part) => {
                clearTimeout(timer);
                buffer += part.text;
                if (part.last) {
                    const item = JSON.parse(buffer, decode);
                    buffer = '';
                    switch (item.type) {
                        case 'setting':
                            if (item.key !== marker && item.key !== completed && localStorage.getItem(item.key) === null) localStorage.setItem(item.key, item.value);
                            break;
                        case 'schema':
                            table = item.store;
                            database = await new Promise<IDBDatabase>((ok, fail) => {
                                const open = indexedDB.open(item.name, item.version);
                                open.onupgradeneeded = () => {
                                    const store = open.result.createObjectStore(table, {keyPath: item.keyPath});
                                    for (const index of item.indexes) store.createIndex(index.name, index.keyPath, index);
                                };
                                open.onblocked = () => fail(new Error('Library storage is in use'));
                                open.onsuccess = () => ok(open.result);
                                open.onerror = () => fail(open.error);
                            });
                            break;
                        case 'blob': {
                            const chunks = blobs.get(item.id) || [];
                            chunks.push(new Blob([Uint8Array.from(atob(item.data), c => c.charCodeAt(0))]));
                            blobs.set(item.id, chunks);
                            break;
                        }
                        case 'record': {
                            if (blobs.size) throw new Error('Incomplete download metadata');
                            if (!database) throw new Error('Missing import table');
                            const tx = database.transaction(table, 'readwrite');
                            const store = tx.objectStore(table);
                            const prior = store.getKey(item.key);
                            prior.onsuccess = () => {
                                if (prior.result !== undefined) return;
                                if (store.keyPath === null) store.add(item.value, item.key);
                                else store.add(item.value);
                            };
                            await new Promise<void>((ok, fail) => {
                                tx.oncomplete = () => ok();
                                tx.onabort = () => fail(tx.error);
                            });
                            break;
                        }
                        case 'close': database?.close(); database = undefined; break;
                        case 'done':
                            if (database || blobs.size) throw new Error('Incomplete library import');
                            localStorage.setItem(completed, '1');
                            resolve();
                            return;
                        default: throw new Error(item.message || 'Unknown migration record');
                    }
                }
                reset();
                if (android) await androidCall('legacyNext');
                else await ios?.('ios_legacy', { action: 1 });
            };
            reset();
            if (ios) {
                bridge.__yorumiLegacyReceive = raw => {
                    try { void process(JSON.parse(raw).data).catch(reject); }
                    catch (error) { reject(error); }
                };
                stop = () => {
                    clearTimeout(timer);
                    delete bridge.__yorumiLegacyReceive;
                    void ios('ios_legacy', { action: 2 }).catch(() => {});
                };
                void ios('ios_legacy', { action: 0 }).catch(reject);
            } else {
                const handler = androidListener('legacy', part => void process(part as Part).catch(reject));
                stop = () => { clearTimeout(timer); void handler.remove(); void androidCall('legacyEnd').catch(() => {}); };
                void androidCall('legacyStart').catch(reject);
            }
        });
    } finally {
        stop();
        database?.close();
    }
}
