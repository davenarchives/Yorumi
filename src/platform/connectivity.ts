import { isNativeMobile } from './runtime';

declare global {
    interface Window {
        __YORUMI_ONLINE__?: boolean;
    }
}

const listeners = new Set<() => void>();
const browserOnline = () => typeof navigator === 'undefined' || navigator.onLine !== false;
const nativeStatus = () => typeof window === 'undefined' ? undefined : window.__YORUMI_ONLINE__;
let online = nativeStatus() ?? browserOnline();
let probe: AbortController | undefined;
let pendingProbe: Promise<boolean> | undefined;
let retry: number | undefined;
let losingConnection: number | undefined;
let connection = new AbortController();

export const getCurrentOnlineStatus = () => online;

function publish(value: boolean) {
    if (online === value) return;
    online = value;
    if (!online) connection.abort();
    else connection = new AbortController();
    listeners.forEach(notify => notify());
}

function cancelProbe() {
    probe?.abort();
    probe = undefined;
    pendingProbe = undefined;
}

function update(value: boolean) {
    cancelProbe();
    window.clearTimeout(losingConnection);
    window.clearTimeout(retry);
    if (value) {
        publish(true);
        return;
    }
    // Allow the default network to move from Wi-Fi to cellular without redirecting.
    losingConnection = window.setTimeout(() => {
        publish(false);
        if (nativeStatus() === undefined) retry = window.setTimeout(probeOnlineStatus, 4000);
    }, 800);
}

export function probeOnlineStatus(): Promise<boolean> {
    const native = nativeStatus();
    if (native !== undefined || !browserOnline()) {
        update(native ?? false);
        return Promise.resolve(native ?? false);
    }
    if (pendingProbe) return pendingProbe;
    const controller = new AbortController();
    probe = controller;
    const timeout = window.setTimeout(() => controller.abort(), 5000);
    pendingProbe = (async () => {
        try {
            await fetch('https://connectivitycheck.gstatic.com/generate_204', {
                mode: 'no-cors', cache: 'no-store', signal: controller.signal,
            });
            if (probe === controller) update(true);
        } catch {
            if (probe === controller) {
                update(false);
                return false;
            }
        } finally {
            window.clearTimeout(timeout);
        }
        return online;
    })();
    return pendingProbe;
}

function sync() {
    update(nativeStatus() ?? browserOnline());
}

function onNative(event: Event) {
    const value = (event as CustomEvent<{ online?: boolean }>).detail?.online;
    if (typeof value !== 'boolean') return;
    window.__YORUMI_ONLINE__ = value;
    update(value);
}

function onVisibility() {
    if (!document.hidden) sync();
}

export function subscribeConnectivity(notify: () => void) {
    listeners.add(notify);
    if (listeners.size === 1) {
        window.addEventListener('online', sync);
        window.addEventListener('offline', sync);
        window.addEventListener('yorumi-network-change', onNative);
        document.addEventListener('visibilitychange', onVisibility);
        sync();
        if (!isNativeMobile() && browserOnline()) void probeOnlineStatus();
    }
    return () => {
        listeners.delete(notify);
        if (listeners.size) return;
        window.removeEventListener('online', sync);
        window.removeEventListener('offline', sync);
        window.removeEventListener('yorumi-network-change', onNative);
        document.removeEventListener('visibilitychange', onVisibility);
        window.clearTimeout(losingConnection);
        window.clearTimeout(retry);
        cancelProbe();
    };
}

// Capacitor requests may finish after a network switch. Release the caller and
// ignore late results even when the native transport cannot be cancelled.
export async function networkRequest<T>(start: (signal: AbortSignal) => Promise<T>, limit: number): Promise<T> {
    if (!online) throw new DOMException('Offline', 'AbortError');
    const signal = connection.signal;
    const controller = new AbortController();
    const cancel = () => controller.abort();
    signal.addEventListener('abort', cancel, { once: true });
    const timer = window.setTimeout(cancel, limit);
    try {
        return await Promise.race([
            new Promise<never>((_, reject) => {
                controller.signal.addEventListener('abort', () => reject(new DOMException(
                    signal.aborted ? 'Connection changed' : 'Request deadline exceeded',
                    signal.aborted ? 'AbortError' : 'TimeoutError'
                )), { once: true });
            }),
            start(controller.signal),
        ]);
    } finally {
        window.clearTimeout(timer);
        signal.removeEventListener('abort', cancel);
    }
}
