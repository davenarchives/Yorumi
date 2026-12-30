import { androidModule, tauriAndroid } from './tauri/android';
import { createLocalMediaProxyUrl } from './localMediaProxy';
import { isTauri } from './runtime';
import { API_BASE } from '../config/api';

export interface NormalizedCropRect {
    x: number;      // 0..1
    y: number;      // 0..1
    width: number;  // 0..1
    height: number; // 0..1
}

interface AndroidMediaActions {
    saveImageToGallery(options: { base64: string; mimeType: string; filename: string }): Promise<{ path?: string }>;
    shareImage(options: { base64: string; mimeType: string; filename: string }): Promise<void>;
}

const MAX_CROP_CANVAS_EDGE = 4096;
const blobPrefetchCache = new Map<string, Promise<Blob>>();

const blobToBase64 = (blob: Blob): Promise<string> =>
    new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onloadend = () => {
            const result = typeof reader.result === 'string' ? reader.result : '';
            const comma = result.indexOf(',');
            resolve(comma >= 0 ? result.slice(comma + 1) : result);
        };
        reader.onerror = () => reject(new Error('Failed to encode image data'));
        reader.readAsDataURL(blob);
    });

const normalizeImageMime = (raw?: string): string => {
    const trimmed = (raw || '').split(';')[0].trim().toLowerCase();
    return trimmed.startsWith('image/') ? trimmed : 'image/jpeg';
};

const extFromMime = (mime: string): string => {
    const lower = mime.toLowerCase();
    if (lower.includes('png')) return 'png';
    if (lower.includes('webp')) return 'webp';
    if (lower.includes('gif')) return 'gif';
    return 'jpg';
};

const sanitizeFilenameBase = (raw: string): string =>
    raw
        .replace(/[^a-zA-Z0-9._-]+/g, '_')
        .replace(/^_+|_+$/g, '')
        .slice(0, 72) || 'yorumi_page';

async function loadOriginalImageBlobUncached(imageUrl: string): Promise<Blob> {
    if (!imageUrl) throw new Error('Image URL is empty');
    try {
        const res = await fetch(imageUrl, { cache: 'force-cache' });
        if (res.ok) {
            const blob = await res.blob();
            if (blob.size > 0) return blob;
        }
    } catch {
        // Fall through to local proxy on Tauri if direct fetch hits CORS
    }

    if (isTauri() && /^https?:\/\//i.test(imageUrl) && !imageUrl.includes('yorumi-media.localhost')) {
        const proxied = await createLocalMediaProxyUrl(imageUrl, '');
        const res = await fetch(proxied, { cache: 'force-cache' });
        if (res.ok) {
            const blob = await res.blob();
            if (blob.size > 0) return blob;
        }
    } else if (/^https?:\/\//i.test(imageUrl) && !imageUrl.includes('/scraper/proxy')) {
        try {
            const proxied = `${API_BASE}/scraper/proxy?url=${encodeURIComponent(imageUrl)}`;
            const res = await fetch(proxied, { cache: 'force-cache' });
            if (res.ok) {
                const blob = await res.blob();
                if (blob.size > 0) return blob;
            }
        } catch {
            // Fall through to error
        }
    }

    throw new Error('Unable to load original image bytes');
}

export function clearMangaImagePrefetchCache(): void {
    blobPrefetchCache.clear();
}

export function prefetchMangaImageBlob(imageUrl: string): Promise<Blob> {
    const existing = blobPrefetchCache.get(imageUrl);
    if (existing) return existing;
    const promise = loadOriginalImageBlobUncached(imageUrl).catch((err) => {
        blobPrefetchCache.delete(imageUrl);
        throw err;
    });
    blobPrefetchCache.set(imageUrl, promise);
    if (blobPrefetchCache.size > 16) {
        const oldest = blobPrefetchCache.keys().next().value;
        if (oldest) blobPrefetchCache.delete(oldest);
    }
    return promise;
}

async function fetchOriginalImageBlob(imageUrl: string): Promise<Blob> {
    return prefetchMangaImageBlob(imageUrl);
}

async function cropBlobToRegion(blob: Blob, rect: NormalizedCropRect): Promise<Blob> {
    const objectUrl = URL.createObjectURL(blob);
    try {
        const img = await new Promise<HTMLImageElement>((resolve, reject) => {
            const el = new Image();
            el.onload = () => resolve(el);
            el.onerror = () => reject(new Error('Failed to decode image for cropping'));
            el.src = objectUrl;
        });

        const natW = img.naturalWidth || img.width;
        const natH = img.naturalHeight || img.height;
        if (natW <= 0 || natH <= 0) throw new Error('Invalid image dimensions');

        const sx = Math.max(0, Math.min(natW - 1, Math.round(rect.x * natW)));
        const sy = Math.max(0, Math.min(natH - 1, Math.round(rect.y * natH)));
        const sw = Math.max(1, Math.min(natW - sx, Math.round(rect.width * natW)));
        const sh = Math.max(1, Math.min(natH - sy, Math.round(rect.height * natH)));

        // Preserve original resolution while guarding memory on extreme vertical strips
        const scale = Math.min(1, MAX_CROP_CANVAS_EDGE / Math.max(sw, sh));
        const dw = Math.max(1, Math.round(sw * scale));
        const dh = Math.max(1, Math.round(sh * scale));

        const canvas = document.createElement('canvas');
        canvas.width = dw;
        canvas.height = dh;
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('Canvas context unavailable');
        ctx.drawImage(img, sx, sy, sw, sh, 0, 0, dw, dh);

        const targetMime = blob.type === 'image/png' ? 'image/png' : 'image/jpeg';
        const cropped = await new Promise<Blob | null>((resolve) =>
            canvas.toBlob((b) => resolve(b), targetMime, 0.96)
        );
        if (!cropped) throw new Error('Failed to export cropped panel');
        return cropped;
    } finally {
        URL.revokeObjectURL(objectUrl);
    }
}

const triggerBrowserDownload = (blob: Blob, filename: string) => {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    window.setTimeout(() => URL.revokeObjectURL(url), 4000);
};

export async function saveMangaPageImage(
    imageUrl: string,
    baseName: string,
    cropRect?: NormalizedCropRect,
): Promise<{ savedTo: string }> {
    const originalBlob = await fetchOriginalImageBlob(imageUrl);
    const finalBlob = cropRect ? await cropBlobToRegion(originalBlob, cropRect) : originalBlob;
    const mimeType = normalizeImageMime(finalBlob.type);
    const ext = extFromMime(mimeType);
    const filename = `${sanitizeFilenameBase(baseName)}_${Date.now()}.${ext}`;

    if (tauriAndroid()) {
        const base64 = await blobToBase64(finalBlob);
        const mod = androidModule<AndroidMediaActions>();
        const res = await mod.saveImageToGallery({ base64, mimeType, filename });
        return { savedTo: res?.path || `Pictures/Yorumi/${filename}` };
    }

    triggerBrowserDownload(finalBlob, filename);
    return { savedTo: filename };
}

export async function shareMangaPageImage(
    imageUrl: string,
    baseName: string,
): Promise<void> {
    const blob = await fetchOriginalImageBlob(imageUrl);
    const mimeType = normalizeImageMime(blob.type);
    const ext = extFromMime(mimeType);
    const filename = `${sanitizeFilenameBase(baseName)}.${ext}`;

    if (tauriAndroid()) {
        const base64 = await blobToBase64(blob);
        const mod = androidModule<AndroidMediaActions>();
        await mod.shareImage({ base64, mimeType, filename });
        return;
    }

    const file = new File([blob], filename, { type: mimeType });
    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function' && navigator.canShare?.({ files: [file] })) {
        await navigator.share({ files: [file], title: baseName });
        return;
    }

    triggerBrowserDownload(blob, filename);
}
