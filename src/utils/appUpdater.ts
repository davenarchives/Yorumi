import type { YorumiPlatform } from '../platform/runtime';

export interface GithubReleaseAsset {
    name: string;
    browser_download_url: string;
}

export interface GithubRelease {
    tag_name?: string;
    name?: string;
    body?: string;
    html_url?: string;
    draft?: boolean;
    prerelease?: boolean;
    assets?: GithubReleaseAsset[];
}

export type UpdateTargetPlatform = 'android' | 'ios' | 'windows' | 'macos' | 'linux' | 'web';

export interface SelectedReleaseUpdate {
    version: string;
    releaseNotes: string;
    releaseUrl: string;
    downloadUrl: string;
    assetName: string;
}

export const parseSemver = (raw: string): [number, number, number] => {
    const cleaned = raw.trim().replace(/^v/i, '').split('-')[0] || '0.0.0';
    const [major = 0, minor = 0, patch = 0] = cleaned
        .split('.')
        .map((n) => Number.parseInt(n, 10) || 0);
    return [major, minor, patch];
};

export const isNewerVersion = (latest: string, current: string): boolean => {
    const [lMaj, lMin, lPat] = parseSemver(latest);
    const [cMaj, cMin, cPat] = parseSemver(current);
    if (lMaj !== cMaj) return lMaj > cMaj;
    if (lMin !== cMin) return lMin > cMin;
    return lPat > cPat;
};

export const resolveUpdateTargetPlatform = (
    runtimePlatform: YorumiPlatform,
    userAgent: string,
    maxTouchPoints = 0
): UpdateTargetPlatform => {
    if (runtimePlatform === 'android') return 'android';
    if (runtimePlatform === 'ios') return 'ios';
    if (runtimePlatform === 'web') return 'web';

    const ua = userAgent.toLowerCase();
    const isIos = /iphone|ipad|ipod/.test(ua) || (ua.includes('mac') && maxTouchPoints > 1);
    if (isIos) return 'ios';
    if (ua.includes('android')) return 'android';
    if (ua.includes('mac')) return 'macos';
    if (ua.includes('linux')) return 'linux';
    return 'windows';
};

export const canAutoInstallOnPlatform = (targetPlatform: UpdateTargetPlatform): boolean =>
    targetPlatform === 'android'
    || targetPlatform === 'windows'
    || targetPlatform === 'macos'
    || targetPlatform === 'linux';

export const pickPlatformAsset = (
    assets: GithubReleaseAsset[],
    targetPlatform: UpdateTargetPlatform
): GithubReleaseAsset | null => {
    if (!assets.length || targetPlatform === 'web') return null;

    if (targetPlatform === 'android') {
        return (
            assets.find((a) => /^yorumi\.apk$/i.test(a.name))
            || assets.find((a) => /\.apk$/i.test(a.name))
            || null
        );
    }
    if (targetPlatform === 'ios') {
        return (
            assets.find((a) => /^yorumi\.ipa$/i.test(a.name))
            || assets.find((a) => /\.ipa$/i.test(a.name))
            || null
        );
    }
    if (targetPlatform === 'macos') {
        return (
            assets.find((a) => /universal\.dmg$/i.test(a.name))
            || assets.find((a) => /^yorumi\.dmg$/i.test(a.name))
            || assets.find((a) => /\.dmg$/i.test(a.name))
            || null
        );
    }
    if (targetPlatform === 'linux') {
        return (
            assets.find((a) => /\.appimage$/i.test(a.name))
            || assets.find((a) => /\.deb$/i.test(a.name))
            || null
        );
    }
    // Windows: prefer NSIS .exe setup (supports silent /S update) over .msi
    return (
        assets.find((a) => /setup\.exe$/i.test(a.name))
        || assets.find((a) => /\.exe$/i.test(a.name) && !/portable/i.test(a.name))
        || assets.find((a) => /\.msi$/i.test(a.name))
        || null
    );
};

/**
 * Picks the newest stable GitHub release that is newer than `currentVersion`
 * AND actually contains a downloadable binary for `targetPlatform`.
 * This prevents advertising releases whose platform build hasn't been uploaded yet
 * (which previously caused tapping Download to fall back to opening GitHub).
 */
export const selectBestReleaseForPlatform = (
    releases: GithubRelease[],
    currentVersion: string,
    targetPlatform: UpdateTargetPlatform,
    fallbackReleaseUrl: string
): SelectedReleaseUpdate | null => {
    if (targetPlatform === 'web') return null;

    let best: SelectedReleaseUpdate | null = null;
    for (const release of releases) {
        if (!release || release.draft || release.prerelease || !release.tag_name) continue;
        const version = release.tag_name.trim().replace(/^v/i, '');
        if (!version || !isNewerVersion(version, currentVersion)) continue;

        const asset = pickPlatformAsset(release.assets || [], targetPlatform);
        if (!asset || !asset.browser_download_url) continue;

        if (!best || isNewerVersion(version, best.version)) {
            best = {
                version,
                releaseNotes: (release.body || '').trim(),
                releaseUrl: release.html_url || fallbackReleaseUrl,
                downloadUrl: asset.browser_download_url,
                assetName: asset.name,
            };
        }
    }

    return best;
};
