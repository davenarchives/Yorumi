import { useEffect, useSyncExternalStore } from 'react';
import { getRuntimePlatform, isNativeMobile, isTauri } from '../platform/runtime';
import { downloadAndInstallAndroidApk, isAndroidDownloadStorageAvailable } from '../platform/nativeDownloadStorage';
import {
    canAutoInstallOnPlatform,
    isNewerVersion,
    resolveUpdateTargetPlatform,
    selectBestReleaseForPlatform,
    type GithubRelease,
} from '../utils/appUpdater';

export interface AppUpdateState {
    updateAvailable: boolean;
    canAutoInstall: boolean;
    currentVersion: string;
    latestVersion: string;
    releaseNotes: string;
    releaseUrl: string;
    downloadUrl: string | null;
    assetName: string | null;
    status: 'idle' | 'downloading' | 'installing' | 'error';
    progress: number;
    error: string | null;
    checkError: string | null;
    isChecking: boolean;
    lastCheckedAt: number | null;
    checkForUpdates: () => Promise<boolean>;
    installUpdate: () => Promise<void>;
    openReleasePage: () => Promise<void>;
}

const RELEASES_LIST_API_URL = 'https://api.github.com/repos/davenarchives/Yorumi/releases?per_page=10';
const RELEASES_LATEST_API_URL = 'https://api.github.com/repos/davenarchives/Yorumi/releases/latest';
const RELEASES_FALLBACK_URL = 'https://github.com/davenarchives/Yorumi/releases/latest';
const FALLBACK_VERSION = '5.1.2';
const CHECK_INTERVAL_MS = 30 * 60 * 1000;

interface StoreSnapshot {
    currentVersion: string;
    latestVersion: string;
    releaseNotes: string;
    releaseUrl: string;
    downloadUrl: string | null;
    assetName: string | null;
    status: 'idle' | 'downloading' | 'installing' | 'error';
    progress: number;
    error: string | null;
    checkError: string | null;
    isChecking: boolean;
    lastCheckedAt: number | null;
}

let snapshot: StoreSnapshot = {
    currentVersion: FALLBACK_VERSION,
    latestVersion: '',
    releaseNotes: '',
    releaseUrl: RELEASES_FALLBACK_URL,
    downloadUrl: null,
    assetName: null,
    status: 'idle',
    progress: 0,
    error: null,
    checkError: null,
    isChecking: false,
    lastCheckedAt: null,
};

const listeners = new Set<() => void>();
let inFlightCheck: Promise<boolean> | null = null;
let schedulerStarted = false;
let tauriProgressBound = false;

const emit = () => {
    listeners.forEach((listener) => listener());
};

const patchSnapshot = (partial: Partial<StoreSnapshot>) => {
    snapshot = { ...snapshot, ...partial };
    emit();
};

const getCurrentTargetPlatform = () => {
    const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
    const maxTouchPoints = typeof navigator !== 'undefined' ? navigator.maxTouchPoints : 0;
    return resolveUpdateTargetPlatform(getRuntimePlatform(), ua, maxTouchPoints);
};

const resolveInstalledVersion = async (): Promise<string> => {
    if (isTauri()) {
        try {
            const { getVersion } = await import('@tauri-apps/api/app');
            const v = await getVersion();
            if (v) return v;
        } catch {
            // Use fallback version
        }
    } else if (isNativeMobile()) {
        try {
            const { App: CapacitorApp } = await import('@capacitor/app');
            const info = await CapacitorApp.getInfo();
            if (info?.version) return info.version;
        } catch {
            // Use fallback version
        }
    }
    return FALLBACK_VERSION;
};

const fetchReleases = async (): Promise<GithubRelease[]> => {
    const headers = { Accept: 'application/vnd.github+json' };
    const listRes = await fetch(RELEASES_LIST_API_URL, { headers, cache: 'no-store' });
    if (listRes.ok) {
        const parsed = (await listRes.json()) as unknown;
        if (Array.isArray(parsed)) {
            return parsed as GithubRelease[];
        }
    }
    const latestRes = await fetch(RELEASES_LATEST_API_URL, { headers, cache: 'no-store' });
    if (!latestRes.ok) {
        throw new Error(`GitHub releases returned HTTP ${latestRes.status}`);
    }
    const latest = (await latestRes.json()) as GithubRelease;
    return latest ? [latest] : [];
};

const checkForUpdatesAction = async (): Promise<boolean> => {
    if (inFlightCheck) return inFlightCheck;

    const run = (async () => {
        patchSnapshot({ isChecking: true, checkError: null });
        try {
            const version = await resolveInstalledVersion();
            patchSnapshot({ currentVersion: version });

            const targetPlatform = getCurrentTargetPlatform();
            if (targetPlatform === 'web') {
                patchSnapshot({
                    latestVersion: '',
                    releaseNotes: '',
                    downloadUrl: null,
                    assetName: null,
                    lastCheckedAt: Date.now(),
                    checkError: null,
                });
                return false;
            }

            const releases = await fetchReleases();
            const selected = selectBestReleaseForPlatform(
                releases,
                version,
                targetPlatform,
                RELEASES_FALLBACK_URL
            );

            if (!selected) {
                patchSnapshot({
                    latestVersion: '',
                    releaseNotes: '',
                    releaseUrl: RELEASES_FALLBACK_URL,
                    downloadUrl: null,
                    assetName: null,
                    lastCheckedAt: Date.now(),
                    checkError: null,
                });
                return false;
            }

            patchSnapshot({
                latestVersion: selected.version,
                releaseNotes: selected.releaseNotes,
                releaseUrl: selected.releaseUrl,
                downloadUrl: selected.downloadUrl,
                assetName: selected.assetName,
                lastCheckedAt: Date.now(),
                checkError: null,
            });
            return true;
        } catch (err) {
            patchSnapshot({
                checkError: err instanceof Error ? err.message : 'Unable to check for updates',
            });
            return false;
        } finally {
            patchSnapshot({ isChecking: false });
            inFlightCheck = null;
        }
    })();

    inFlightCheck = run;
    return run;
};

const openReleasePageAction = async (): Promise<void> => {
    const target = snapshot.releaseUrl || RELEASES_FALLBACK_URL;
    if (isTauri()) {
        try {
            const { openUrl } = await import('@tauri-apps/plugin-opener');
            await openUrl(target);
            return;
        } catch {
            // Fallback below
        }
    }
    window.open(target, '_blank', 'noopener,noreferrer');
};

const installUpdateAction = async (): Promise<void> => {
    if (snapshot.status === 'downloading' || snapshot.status === 'installing') return;

    const targetPlatform = getCurrentTargetPlatform();

    // Android (Tauri Android & Capacitor Android): always download directly and install in-app.
    // Never redirect the primary Download button to the GitHub Releases webpage.
    if (isAndroidDownloadStorageAvailable() || targetPlatform === 'android') {
        let url = snapshot.downloadUrl;
        if (!url) {
            await checkForUpdatesAction();
            url = snapshot.downloadUrl;
        }
        if (!url) {
            patchSnapshot({
                status: 'error',
                error: 'No Android APK is attached to this release yet. Please try again shortly.',
            });
            return;
        }
        patchSnapshot({ status: 'downloading', progress: 0, error: null });
        try {
            const result = await downloadAndInstallAndroidApk(url, (pct) => {
                patchSnapshot({
                    progress: pct,
                    ...(pct >= 100 ? { status: 'installing' as const } : {}),
                });
            });
            if (result?.installed) {
                patchSnapshot({ status: 'installing', progress: 100 });
            } else {
                // Android now owns the confirmation dialog. Unlock controls so cancel/retry works cleanly.
                patchSnapshot({ status: 'idle', progress: 0 });
            }
        } catch (err) {
            patchSnapshot({
                status: 'error',
                error: err instanceof Error ? err.message : String(err),
            });
        }
        return;
    }

    // Desktop (Windows / macOS / Linux on Tauri): always download, install, and restart in-app.
    if (isTauri() && !isNativeMobile()) {
        let url = snapshot.downloadUrl;
        let filename = snapshot.assetName;
        if (!url || !filename) {
            await checkForUpdatesAction();
            url = snapshot.downloadUrl;
            filename = snapshot.assetName;
        }
        if (!url || !filename) {
            patchSnapshot({
                status: 'error',
                error: 'No desktop installer is attached to this release yet. Please try again shortly.',
            });
            return;
        }
        patchSnapshot({ status: 'downloading', progress: 0, error: null });
        try {
            const { invoke } = await import('@tauri-apps/api/core');
            const outcome = await invoke<{ restarting?: boolean } | void>('install_desktop_update', {
                url,
                filename,
            });
            if (outcome && outcome.restarting === false) {
                patchSnapshot({ status: 'idle', progress: 0 });
            } else {
                patchSnapshot({ status: 'installing', progress: 100 });
            }
        } catch (err) {
            patchSnapshot({
                status: 'error',
                error: err instanceof Error ? err.message : String(err),
            });
        }
        return;
    }

    // iOS (sideloaded IPA cannot self-install due to iOS sandbox) or other runtimes.
    await openReleasePageAction();
};

const ensureUpdaterInitialized = () => {
    if (typeof window === 'undefined') return;

    if (!schedulerStarted) {
        schedulerStarted = true;
        window.setTimeout(() => {
            void checkForUpdatesAction();
        }, 3000);
        window.setInterval(() => {
            void checkForUpdatesAction();
        }, CHECK_INTERVAL_MS);
    }

    if (isTauri() && !isNativeMobile() && !tauriProgressBound) {
        tauriProgressBound = true;
        void import('@tauri-apps/api/event').then(({ listen }) => {
            void listen<{ percent?: number }>('update-download-progress', (event) => {
                const pct = Math.max(0, Math.min(100, Number(event.payload?.percent ?? 0)));
                patchSnapshot({
                    progress: pct,
                    ...(pct >= 100 ? { status: 'installing' as const } : {}),
                });
            });
        });
    }
};

const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
};

const getSnapshot = () => snapshot;

export const getAppUpdateSnapshot = (): StoreSnapshot => snapshot;

export function useAppUpdater(): AppUpdateState {
    const state = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

    useEffect(() => {
        ensureUpdaterInitialized();
    }, []);

    const targetPlatform = getCurrentTargetPlatform();
    const canAutoInstall = canAutoInstallOnPlatform(targetPlatform);
    const updateAvailable = Boolean(
        state.latestVersion
        && state.downloadUrl
        && isNewerVersion(state.latestVersion, state.currentVersion)
    );

    return {
        updateAvailable,
        canAutoInstall,
        currentVersion: state.currentVersion,
        latestVersion: state.latestVersion,
        releaseNotes: state.releaseNotes,
        releaseUrl: state.releaseUrl,
        downloadUrl: state.downloadUrl,
        assetName: state.assetName,
        status: state.status,
        progress: state.progress,
        error: state.error,
        checkError: state.checkError,
        isChecking: state.isChecking,
        lastCheckedAt: state.lastCheckedAt,
        checkForUpdates: checkForUpdatesAction,
        installUpdate: installUpdateAction,
        openReleasePage: openReleasePageAction,
    };
}
