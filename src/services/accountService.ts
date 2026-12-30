import { API_BASE, USES_LOCAL_SOURCES } from '../config/api';

const DEFAULT_ACCOUNT_API_BASE = 'https://yorumibot-1.onrender.com/api/account';

export interface YorumiAccountProfile {
    id: string;
    email: string;
    emailVerified: boolean;
    username: string;
    displayName: string;
    avatarUrl: string | null;
    bannerUrl: string | null;
    bio: string;
    accentColor: string | null;
    discordId: string | null;
    discordUsername: string | null;
    createdAt?: string;
}

export interface YorumiAccountSession {
    token: string;
    account: YorumiAccountProfile;
}

const ACCOUNT_SESSION_KEY = 'yorumi_native_account_session_v1';
const ACCOUNT_SESSION_EVENT = 'yorumi-account-session-updated';

const getAccountApiBase = (): string => {
    const explicit = String(import.meta.env.VITE_ACCOUNT_API_URL || '').trim();
    if (explicit) return explicit.replace(/\/+$/, '');
    if (USES_LOCAL_SOURCES) return DEFAULT_ACCOUNT_API_BASE;
    return `${API_BASE.replace(/\/+$/, '')}/account`;
};

export function readAccountSession(): YorumiAccountSession | null {
    try {
        const raw = localStorage.getItem(ACCOUNT_SESSION_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw) as Partial<YorumiAccountSession>;
        if (!parsed?.token || !parsed?.account?.id) return null;
        return parsed as YorumiAccountSession;
    } catch {
        return null;
    }
}

export function writeAccountSession(session: YorumiAccountSession | null) {
    try {
        if (session) {
            localStorage.setItem(ACCOUNT_SESSION_KEY, JSON.stringify(session));
        } else {
            localStorage.removeItem(ACCOUNT_SESSION_KEY);
        }
    } catch {
        // Ignore quota errors
    }
    if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent(ACCOUNT_SESSION_EVENT, { detail: session }));
    }
}

async function requestAccountJson<T>(
    path: string,
    init: RequestInit = {},
    token?: string,
): Promise<T> {
    const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        ...(init.headers as Record<string, string> | undefined),
    };
    if (token) headers.Authorization = `Bearer ${token}`;

    const res = await fetch(`${getAccountApiBase()}${path}`, {
        ...init,
        headers,
    });
    const payload = await res.json().catch(() => ({}));
    if (!res.ok || payload?.success === false) {
        if (res.status === 401 && token) {
            writeAccountSession(null);
        }
        if (res.status === 404 || res.status === 503) {
            throw new Error(
                payload?.error
                || 'Yorumi email accounts require deploying the updated backend to Render — use Log in with Discord above for instant cloud sync.'
            );
        }
        throw new Error(payload?.error || `Request failed (HTTP ${res.status})`);
    }
    return payload.data as T;
}

export const accountService = {
    eventName: ACCOUNT_SESSION_EVENT,
    getSession: readAccountSession,

    async register(params: {
        email: string;
        password: string;
        username: string;
        displayName: string;
    }): Promise<{ session: YorumiAccountSession; emailSent: boolean }> {
        const data = await requestAccountJson<{
            token: string;
            account: YorumiAccountProfile;
            emailSent: boolean;
        }>('/register', {
            method: 'POST',
            body: JSON.stringify(params),
        });
        const session = { token: data.token, account: data.account };
        writeAccountSession(session);
        return { session, emailSent: Boolean(data.emailSent) };
    },

    async login(identifier: string, password: string): Promise<YorumiAccountSession> {
        const data = await requestAccountJson<{
            token: string;
            account: YorumiAccountProfile;
        }>('/login', {
            method: 'POST',
            body: JSON.stringify({ identifier, password }),
        });
        const session = { token: data.token, account: data.account };
        writeAccountSession(session);
        return session;
    },

    async logout(): Promise<void> {
        const current = readAccountSession();
        writeAccountSession(null);
        if (current?.token) {
            await requestAccountJson('/logout', { method: 'POST' }, current.token).catch(() => undefined);
        }
    },

    async refreshProfile(): Promise<YorumiAccountProfile | null> {
        const current = readAccountSession();
        if (!current?.token) return null;
        try {
            const data = await requestAccountJson<{ account: YorumiAccountProfile }>(
                '/me',
                { method: 'GET' },
                current.token,
            );
            writeAccountSession({ token: current.token, account: data.account });
            return data.account;
        } catch {
            return null;
        }
    },

    async updateProfile(patch: {
        displayName?: string;
        username?: string;
        bio?: string;
        avatarUrl?: string | null;
        bannerUrl?: string | null;
        accentColor?: string | null;
    }): Promise<YorumiAccountProfile> {
        const current = readAccountSession();
        if (!current?.token) throw new Error('Sign in to sync profile changes to your account.');
        const data = await requestAccountJson<{ account: YorumiAccountProfile }>(
            '/profile',
            { method: 'PATCH', body: JSON.stringify(patch) },
            current.token,
        );
        writeAccountSession({ token: current.token, account: data.account });
        return data.account;
    },

    async verifyEmail(code: string): Promise<YorumiAccountProfile> {
        const current = readAccountSession();
        if (!current?.token) throw new Error('Not signed in');
        const data = await requestAccountJson<{ account: YorumiAccountProfile }>(
            '/verify-email',
            { method: 'POST', body: JSON.stringify({ code }) },
            current.token,
        );
        writeAccountSession({ token: current.token, account: data.account });
        return data.account;
    },

    async forgotPassword(email: string): Promise<string> {
        const data = await requestAccountJson<{ message: string }>('/forgot-password', {
            method: 'POST',
            body: JSON.stringify({ email }),
        });
        return data.message;
    },

    async resetPassword(email: string, code: string, newPassword: string): Promise<string> {
        const data = await requestAccountJson<{ message: string }>('/reset-password', {
            method: 'POST',
            body: JSON.stringify({ email, code, newPassword }),
        });
        return data.message;
    },

    async linkDiscord(discordId: string, discordUsername: string): Promise<YorumiAccountProfile> {
        const current = readAccountSession();
        if (!current?.token) throw new Error('Sign in to your Yorumi account first.');
        const data = await requestAccountJson<{ account: YorumiAccountProfile }>(
            '/link-discord',
            { method: 'POST', body: JSON.stringify({ discordId, discordUsername }) },
            current.token,
        );
        writeAccountSession({ token: current.token, account: data.account });
        return data.account;
    },

    async unlinkDiscord(): Promise<YorumiAccountProfile> {
        const current = readAccountSession();
        if (!current?.token) throw new Error('Not signed in');
        const data = await requestAccountJson<{ account: YorumiAccountProfile }>(
            '/link-discord',
            { method: 'DELETE' },
            current.token,
        );
        writeAccountSession({ token: current.token, account: data.account });
        return data.account;
    },
};
