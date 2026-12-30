import React, { createContext, useContext, useEffect, useMemo, useState } from 'react';
import { getDeterministicAvatar } from '../utils/avatars';
import { DEFAULT_BANNER_URL, resolveStaticAssetUrl } from '../config/cloudinaryAssets';
import { accountService, type YorumiAccountSession } from '../services/accountService';

type LocalUser = {
    uid: string;
    displayName: string | null;
    username?: string | null;
    bio?: string | null;
    accentColor?: string | null;
    email: string | null;
    emailVerified?: boolean;
    isGuest?: boolean;
    discordUsername?: string | null;
    photoURL?: string | null;
    metadata: {
        creationTime?: string;
    };
};

interface AuthContextType {
    user: LocalUser;
    accountSession: YorumiAccountSession | null;
    avatar: string | null;
    banner: string | null;
    profileCardBackground: string | null;
    isLoading: boolean;
    login: () => Promise<void>;
    logout: () => Promise<void>;
    updateName: (name: string) => Promise<void>;
    updateProfileDetails: (patch: {
        displayName?: string;
        username?: string;
        bio?: string;
        accentColor?: string | null;
    }) => Promise<void>;
    updateAvatar: (path: string) => Promise<void>;
    updateBanner: (path: string) => Promise<void>;
    updateProfileCardBackground: (path: string) => Promise<void>;
}

const LOCAL_USER_KEY = 'yorumi_local_user';
const LOCAL_UID = 'local-desktop-user';

const createDefaultUser = (): LocalUser => ({
    uid: LOCAL_UID,
    displayName: 'Yorumi User',
    username: 'guest',
    bio: '',
    accentColor: null,
    email: null,
    isGuest: true,
    metadata: {
        creationTime: new Date().toISOString()
    }
});

const readLocalUser = () => {
    try {
        const raw = localStorage.getItem(LOCAL_USER_KEY);
        return raw ? { ...createDefaultUser(), ...JSON.parse(raw) } as LocalUser : createDefaultUser();
    } catch {
        return createDefaultUser();
    }
};

const writeLocalUser = (user: LocalUser) => {
    localStorage.setItem(LOCAL_USER_KEY, JSON.stringify(user));
};

const readProfileAsset = (key: string, fallback: string | null) => {
    const stored = localStorage.getItem(`${key}_${LOCAL_UID}`);
    return resolveStaticAssetUrl(stored || '') || stored || fallback;
};

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
    const [localUser, setLocalUser] = useState<LocalUser>(() => readLocalUser());
    const [accountSession, setAccountSession] = useState<YorumiAccountSession | null>(() => accountService.getSession());
    const [avatar, setAvatar] = useState<string | null>(() => readProfileAsset('avatar', getDeterministicAvatar(LOCAL_UID)));
    const [banner, setBanner] = useState<string | null>(() => readProfileAsset('banner', DEFAULT_BANNER_URL));
    const [profileCardBackground, setProfileCardBackground] = useState<string | null>(() => readProfileAsset('profile_card_bg', null));

    useEffect(() => {
        const onSessionChange = () => {
            const next = accountService.getSession();
            setAccountSession(next);
            if (next?.account.avatarUrl) setAvatar(next.account.avatarUrl);
            if (next?.account.bannerUrl) setBanner(next.account.bannerUrl);
        };
        window.addEventListener(accountService.eventName, onSessionChange);
        const initial = accountService.getSession();
        if (initial?.token && typeof navigator !== 'undefined' && navigator.onLine) {
            void accountService.refreshProfile();
        }
        return () => window.removeEventListener(accountService.eventName, onSessionChange);
    }, []);

    const user: LocalUser = useMemo(() => {
        if (accountSession?.account) {
            const acc = accountSession.account;
            return {
                uid: acc.id,
                displayName: acc.displayName,
                username: acc.username,
                bio: acc.bio,
                accentColor: acc.accentColor,
                email: acc.email,
                emailVerified: acc.emailVerified,
                isGuest: false,
                discordUsername: acc.discordUsername,
                photoURL: acc.avatarUrl,
                metadata: { creationTime: acc.createdAt },
            };
        }
        return { ...localUser, isGuest: true };
    }, [accountSession, localUser]);

    const value = useMemo<AuthContextType>(() => ({
        user,
        accountSession,
        avatar: accountSession?.account.avatarUrl || avatar,
        banner: accountSession?.account.bannerUrl || banner,
        profileCardBackground,
        isLoading: false,
        login: async () => undefined,
        logout: async () => {
            await accountService.logout();
            setAccountSession(null);
        },
        updateName: async (name: string) => {
            if (accountSession?.token) {
                await accountService.updateProfile({ displayName: name });
                return;
            }
            const nextUser = { ...localUser, displayName: name };
            setLocalUser(nextUser);
            writeLocalUser(nextUser);
        },
        updateProfileDetails: async (patch) => {
            if (accountSession?.token) {
                await accountService.updateProfile(patch);
                return;
            }
            const nextUser: LocalUser = {
                ...localUser,
                ...(patch.displayName !== undefined ? { displayName: patch.displayName } : {}),
                ...(patch.username !== undefined ? { username: patch.username } : {}),
                ...(patch.bio !== undefined ? { bio: patch.bio } : {}),
                ...(patch.accentColor !== undefined ? { accentColor: patch.accentColor } : {}),
            };
            setLocalUser(nextUser);
            writeLocalUser(nextUser);
        },
        updateAvatar: async (path: string) => {
            setAvatar(path);
            localStorage.setItem(`avatar_${LOCAL_UID}`, path);
            if (accountSession?.token) {
                await accountService.updateProfile({ avatarUrl: path }).catch(() => undefined);
            }
        },
        updateBanner: async (path: string) => {
            setBanner(path);
            localStorage.setItem(`banner_${LOCAL_UID}`, path);
            if (accountSession?.token) {
                await accountService.updateProfile({ bannerUrl: path }).catch(() => undefined);
            }
        },
        updateProfileCardBackground: async (path: string) => {
            setProfileCardBackground(path);
            localStorage.setItem(`profile_card_bg_${LOCAL_UID}`, path);
        }
    }), [accountSession, avatar, banner, localUser, profileCardBackground, user]);

    return (
        <AuthContext.Provider value={value}>
            {children}
        </AuthContext.Provider>
    );
};

export const useAuth = () => {
    const context = useContext(AuthContext);
    if (context === undefined) {
        throw new Error('useAuth must be used within an AuthProvider');
    }
    return context;
};
