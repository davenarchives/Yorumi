import { getRuntimePlatform, isTauri } from '../runtime';

type Port = { postMessage: (data: string) => void; onmessage?: (event: MessageEvent<string>) => void };
type Listener = (data: unknown) => void;
const pending = new Map<number, { resolve: Listener; reject: (error: Error) => void }>();
const events = new Map<string, Set<Listener>>();
let nextId = 0;

export const tauriAndroid = () => isTauri() && getRuntimePlatform() === 'android';

export function setNavigationBarColor(hex: '#121318' | '#000000') {
    if (tauriAndroid()) {
        void androidCall('setNavigationBarColor', { sheet: hex === '#121318' })
            .catch(error => console.warn('Navigation bar color unavailable', error));
        return;
    }
    const legacy = (window as Window & { YorumiNative?: { setNavigationBarColor?: (color: string) => void } }).YorumiNative;
    legacy?.setNavigationBarColor?.(hex);
}

export function androidCall<T = void>(method: string, args: unknown = {}): Promise<T> {
    const port = (window as Window & { YorumiAndroid?: Port }).YorumiAndroid;
    if (!port || !tauriAndroid()) return Promise.reject(new Error('Yorumi needs an updated Android System WebView'));
    port.onmessage ??= event => {
        const reply = JSON.parse(event.data);
        if (reply.event) {
            events.get(reply.event)?.forEach(listener => listener(reply.data));
            return;
        }
        const operation = pending.get(reply.id);
        pending.delete(reply.id);
        if (reply.error) operation?.reject(new Error(reply.error));
        else operation?.resolve(reply.data);
    };
    const id = ++nextId;
    return new Promise<T>((resolve, reject) => {
        pending.set(id, { resolve: data => resolve(data as T), reject });
        try { port.postMessage(JSON.stringify({ method, args, id })); }
        catch (error) { pending.delete(id); reject(error); }
    });
}

export function androidListener(event: string, listener: Listener) {
    const set = events.get(event) ?? new Set<Listener>();
    events.set(event, set);
    set.add(listener);
    return { remove: async () => { set.delete(listener); } };
}

// Match the existing platform interfaces without loading a Capacitor plugin on Tauri.
export function androidModule<T extends object>(): T {
    return new Proxy({} as T, {
        get(_, key) {
            if (key === 'addListener') return async (event: string, fn: Listener) => androidListener(event, fn);
            return (args?: unknown) => androidCall(String(key), args);
        },
    });
}
