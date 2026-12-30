import { Browser } from '@capacitor/browser';
import { isNativeMobile, isTauri } from '../platform/runtime';

export const DISCORD_SESSION_KEY = 'yorumi_discord_chat_session_v1';
export const DISCORD_SESSION_EVENT = 'yorumi-discord-session-updated';
const DISCORD_PENDING_AUTH_KEY = 'yorumi_discord_pending_auth_v1';
const DEFAULT_BRIDGE_URL = 'https://yorumibot-1.onrender.com';
const PENDING_AUTH_TTL_MS = 5 * 60 * 1000;

export interface DiscordUser {
    id: string;
    username: string;
    handle?: string;
    avatar?: string;
}

export interface StoredDiscordSession {
    token: string;
    user: DiscordUser;
}

export type DiscordAuthPhase = 'idle' | 'waking' | 'waiting' | 'error';

export interface DiscordAuthSnapshot {
    session: StoredDiscordSession | null;
    phase: DiscordAuthPhase;
    error: string | null;
    authUrl: string | null;
}

interface PendingAuthRecord {
    state: string;
    startedAt: number;
    authUrl: string;
}

export const getDiscordBridgeUrl = (): string => {
    const envUrl = (import.meta.env.VITE_DISCORD_CHAT_BRIDGE_URL as string | undefined)?.trim();
    return (envUrl || DEFAULT_BRIDGE_URL).replace(/\/+$/, '');
};

export const readStoredDiscordSession = (): StoredDiscordSession | null => {
    if (typeof localStorage === 'undefined') return null;
    try {
        const raw = localStorage.getItem(DISCORD_SESSION_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw) as Partial<StoredDiscordSession>;
        if (parsed?.token && parsed?.user?.id && parsed?.user?.username) {
            return parsed as StoredDiscordSession;
        }
        return null;
    } catch {
        return null;
    }
};

const writeStoredDiscordSession = (session: StoredDiscordSession | null): void => {
    try {
        if (session) {
            localStorage.setItem(DISCORD_SESSION_KEY, JSON.stringify(session));
        } else {
            localStorage.removeItem(DISCORD_SESSION_KEY);
        }
        if (typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent(DISCORD_SESSION_EVENT));
        }
    } catch {
        // Best effort
    }
};

const readPendingAuth = (): PendingAuthRecord | null => {
    if (typeof localStorage === 'undefined') return null;
    try {
        const raw = localStorage.getItem(DISCORD_PENDING_AUTH_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw) as Partial<PendingAuthRecord>;
        if (!parsed?.state || typeof parsed.startedAt !== 'number') return null;
        if (Date.now() - parsed.startedAt > PENDING_AUTH_TTL_MS) {
            localStorage.removeItem(DISCORD_PENDING_AUTH_KEY);
            return null;
        }
        return {
            state: parsed.state,
            startedAt: parsed.startedAt,
            authUrl: parsed.authUrl || `${getDiscordBridgeUrl()}/auth/discord/login?state=${encodeURIComponent(parsed.state)}`,
        };
    } catch {
        return null;
    }
};

const writePendingAuth = (record: PendingAuthRecord | null): void => {
    if (typeof localStorage === 'undefined') return;
    try {
        if (record) {
            localStorage.setItem(DISCORD_PENDING_AUTH_KEY, JSON.stringify(record));
        } else {
            localStorage.removeItem(DISCORD_PENDING_AUTH_KEY);
        }
    } catch {
        // Best effort
    }
};

export const openDiscordAuthUrl = async (url: string): Promise<boolean> => {
    if (isTauri()) {
        try {
            const { openUrl } = await import('@tauri-apps/plugin-opener');
            await openUrl(url);
            return true;
        } catch (err) {
            console.warn('[DiscordAuth] Tauri openUrl failed:', err);
        }
    }
    if (isNativeMobile()) {
        try {
            await Browser.open({ url });
            return true;
        } catch (err) {
            console.warn('[DiscordAuth] Capacitor Browser.open failed:', err);
        }
    }
    try {
        const opened = window.open(url, '_blank', 'noopener,noreferrer');
        return Boolean(opened);
    } catch {
        return false;
    }
};

class DiscordAuthService {
    private phase: DiscordAuthPhase = 'idle';
    private error: string | null = null;
    private authUrl: string | null = null;
    private pollTimer: number | null = null;
    private pollInFlight = false;
    private consecutiveErrors = 0;
    private listeners = new Set<() => void>();
    private lifecycleBound = false;
    private snapshotCache: DiscordAuthSnapshot | null = null;

    private emit(): void {
        this.snapshotCache = null;
        this.listeners.forEach((listener) => listener());
    }

    subscribe = (listener: () => void): (() => void) => {
        this.listeners.add(listener);
        this.bindLifecycle();
        return () => {
            this.listeners.delete(listener);
        };
    };

    getSnapshot = (): DiscordAuthSnapshot => {
        if (!this.snapshotCache) {
            this.snapshotCache = {
                session: readStoredDiscordSession(),
                phase: this.phase,
                error: this.error,
                authUrl: this.authUrl,
            };
        }
        return this.snapshotCache;
    };

    private bindLifecycle(): void {
        if (this.lifecycleBound || typeof window === 'undefined') return;
        this.lifecycleBound = true;

        const onSessionUpdated = () => this.emit();
        const onResume = () => {
            if (typeof document !== 'undefined' && document.hidden) return;
            const pending = readPendingAuth();
            if (pending) {
                this.ensurePolling(pending);
                void this.pollOnce(pending);
            }
        };

        window.addEventListener(DISCORD_SESSION_EVENT, onSessionUpdated);
        window.addEventListener('focus', onResume);
        window.addEventListener('online', onResume);
        document.addEventListener('visibilitychange', onResume);
    }

    resumePendingIfAny(): void {
        this.bindLifecycle();
        const pending = readPendingAuth();
        if (!pending) return;
        this.phase = 'waiting';
        this.authUrl = pending.authUrl;
        this.error = null;
        this.emit();
        this.ensurePolling(pending);
        void this.pollOnce(pending);
    }

    cancelSignIn(): void {
        this.stopPolling();
        writePendingAuth(null);
        this.phase = 'idle';
        this.error = null;
        this.authUrl = null;
        this.emit();
    }

    signOut(): void {
        this.stopPolling();
        writePendingAuth(null);
        writeStoredDiscordSession(null);
        this.phase = 'idle';
        this.error = null;
        this.authUrl = null;
        this.emit();
    }

    async startSignIn(): Promise<void> {
        this.bindLifecycle();
        if (this.phase === 'waking' || this.phase === 'waiting') {
            this.cancelSignIn();
            return;
        }

        const bridgeUrl = getDiscordBridgeUrl();
        const state = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
        const authUrl = `${bridgeUrl}/auth/discord/login?state=${encodeURIComponent(state)}`;
        const pending: PendingAuthRecord = { state, startedAt: Date.now(), authUrl };

        this.phase = 'waking';
        this.error = null;
        this.authUrl = authUrl;
        this.consecutiveErrors = 0;
        writePendingAuth(pending);
        this.emit();

        // Quick non-blocking health warm-up so Render wakes up before browser redirects (max 4s)
        try {
            const controller = new AbortController();
            const timer = window.setTimeout(() => controller.abort(), 4000);
            const res = await fetch(`${bridgeUrl}/health`, { signal: controller.signal }).finally(() =>
                window.clearTimeout(timer)
            );
            if (!res.ok) {
                throw new Error(`Discord auth server returned HTTP ${res.status}`);
            }
        } catch {
            // Still proceed to open the browser — Render may finish waking during browser handoff
        }

        if (!readPendingAuth()) return; // Cancelled while waking

        this.phase = 'waiting';
        this.emit();

        const opened = await openDiscordAuthUrl(authUrl);
        if (!opened) {
            this.error = 'Could not open browser automatically. Tap "Open Discord in browser" below.';
            this.emit();
        }

        this.ensurePolling(pending);
    }

    private ensurePolling(pending: PendingAuthRecord): void {
        if (this.pollTimer !== null) return;
        this.pollTimer = window.setInterval(() => {
            const current = readPendingAuth();
            if (!current) {
                this.stopPolling();
                if (this.phase === 'waiting' || this.phase === 'waking') {
                    this.phase = 'error';
                    this.error = 'Discord sign-in timed out. Tap to try again.';
                    this.emit();
                }
                return;
            }
            if (typeof document !== 'undefined' && document.hidden) return;
            void this.pollOnce(current);
        }, 1500);
        void this.pollOnce(pending);
    }

    private stopPolling(): void {
        if (this.pollTimer !== null) {
            window.clearInterval(this.pollTimer);
            this.pollTimer = null;
        }
        this.pollInFlight = false;
    }

    private async pollOnce(pending: PendingAuthRecord): Promise<void> {
        if (this.pollInFlight) return;
        this.pollInFlight = true;
        try {
            const bridgeUrl = getDiscordBridgeUrl();
            const controller = new AbortController();
            const timer = window.setTimeout(() => controller.abort(), 8000);
            const res = await fetch(`${bridgeUrl}/auth/discord/poll?state=${encodeURIComponent(pending.state)}`, {
                signal: controller.signal,
            }).finally(() => window.clearTimeout(timer));

            if (!res.ok) {
                this.consecutiveErrors += 1;
                if (this.consecutiveErrors >= 5) {
                    this.error = `Discord auth server returned HTTP ${res.status}. Still retrying…`;
                    this.emit();
                }
                return;
            }

            this.consecutiveErrors = 0;
            const data = (await res.json()) as {
                ready?: boolean;
                token?: string;
                user?: DiscordUser;
                error?: string;
            };

            if (data.error) {
                this.stopPolling();
                writePendingAuth(null);
                this.phase = 'error';
                this.error = data.error;
                this.emit();
                return;
            }

            if (data.ready && data.token && data.user?.id && data.user?.username) {
                this.stopPolling();
                writePendingAuth(null);
                writeStoredDiscordSession({ token: data.token, user: data.user });
                this.phase = 'idle';
                this.error = null;
                this.authUrl = null;
                this.emit();
            }
        } catch {
            this.consecutiveErrors += 1;
            if (this.consecutiveErrors >= 5) {
                this.error = 'Cannot reach Discord auth server. Check your connection — still retrying…';
                this.emit();
            }
        } finally {
            this.pollInFlight = false;
        }
    }
}

export const discordAuthService = new DiscordAuthService();
