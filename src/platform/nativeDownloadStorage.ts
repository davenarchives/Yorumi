import { androidModule, tauriAndroid } from './tauri/android';
import { registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import { getRuntimePlatform } from './runtime';

type NativeProgress = {
    operationId: string;
    progress: number;
    receivedBytes: number;
    totalBytes: number;
};

type NativeDownloadResult = {
    filePath: string;
    fileUrl: string;
    fileSize: number;
    duration?: number;
    isHls?: boolean;
    hlsSegments?: Array<{
        offset: number;
        size: number;
        duration: number;
    }>;
};

type NativeDownloadStoragePlugin = {
    catalog(options: {
        store: string;
        action: 'compare' | 'save' | 'read' | 'delete';
        ids?: IDBValidKey[];
        token?: string;
        id?: string;
        record?: object;
    }): Promise<{ restore: string[]; backup: string[]; record?: { id: string } }>;
    download(options: {
        operationId: string;
        url: string;
        relativePath: string;
        referer?: string;
        hls?: boolean;
        maxHeight?: number;
    }): Promise<NativeDownloadResult>;
    writeText(options: { relativePath: string; content: string }): Promise<NativeDownloadResult>;
    delete(options: { filePath: string }): Promise<void>;
    setPaused(options: { operationId: string; paused: boolean }): Promise<void>;
    cancel(options: { operationId: string }): Promise<void>;
    downloadAndInstallApk(options: { url: string }): Promise<{ installed: boolean }>;
    addListener(eventName: 'progress', listener: (event: NativeProgress) => void): Promise<PluginListenerHandle>;
    addListener(
        eventName: 'updateDownloadProgress',
        listener: (event: { percent?: number; downloaded?: number; total?: number }) => void
    ): Promise<PluginListenerHandle>;
};

let tauriStorageModule: NativeDownloadStoragePlugin | null = null;
let capacitorStorageModule: NativeDownloadStoragePlugin | null = null;

const getNativeDownloadStorage = (): NativeDownloadStoragePlugin => {
    if (tauriAndroid()) {
        tauriStorageModule ??= androidModule<NativeDownloadStoragePlugin>();
        return tauriStorageModule;
    }
    capacitorStorageModule ??= registerPlugin<NativeDownloadStoragePlugin>('NativeDownloadStorage');
    return capacitorStorageModule;
};

export const isAndroidDownloadStorageAvailable = () => getRuntimePlatform() === 'android';

export const nativeCatalog = (options: Parameters<NativeDownloadStoragePlugin['catalog']>[0]) =>
    getNativeDownloadStorage().catalog(options);

export const downloadToNativeStorage = async (
    options: Parameters<NativeDownloadStoragePlugin['download']>[0],
    onProgress?: (progress: NativeProgress) => void
) => {
    const storage = getNativeDownloadStorage();
    let listener: PluginListenerHandle | null = null;
    if (onProgress) {
        listener = await storage.addListener('progress', (event) => {
            if (event.operationId === options.operationId) onProgress(event);
        });
    }
    try {
        return await storage.download(options);
    } finally {
        await listener?.remove();
    }
};

export const writeTextToNativeStorage = (relativePath: string, content: string) =>
    getNativeDownloadStorage().writeText({ relativePath, content });

export const deleteNativeDownload = async (filePath?: string) => {
    if (filePath && isAndroidDownloadStorageAvailable()) {
        await getNativeDownloadStorage().delete({ filePath });
    }
};

export const setNativeDownloadPaused = async (operationId: string, paused: boolean) => {
    if (isAndroidDownloadStorageAvailable()) {
        await getNativeDownloadStorage().setPaused({ operationId, paused });
    }
};

export const cancelNativeDownload = async (operationId: string) => {
    if (isAndroidDownloadStorageAvailable()) {
        await getNativeDownloadStorage().cancel({ operationId });
    }
};

export const downloadAndInstallAndroidApk = async (
    url: string,
    onProgress?: (percent: number) => void
) => {
    if (!isAndroidDownloadStorageAvailable()) {
        throw new Error('Android native installer unavailable');
    }
    const storage = getNativeDownloadStorage();
    let listener: PluginListenerHandle | null = null;
    if (onProgress) {
        listener = await storage.addListener('updateDownloadProgress', (event) => {
            const pct = Number(event?.percent ?? 0);
            onProgress(Math.max(0, Math.min(100, pct)));
        });
    }
    try {
        return await storage.downloadAndInstallApk({ url });
    } finally {
        await listener?.remove();
    }
};
