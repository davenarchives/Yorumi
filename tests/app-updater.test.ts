import test from 'node:test';
import assert from 'node:assert/strict';
import {
    canAutoInstallOnPlatform,
    isNewerVersion,
    pickPlatformAsset,
    resolveUpdateTargetPlatform,
    selectBestReleaseForPlatform,
    type GithubRelease,
} from '../src/utils/appUpdater.ts';

const FALLBACK_URL = 'https://github.com/davenarchives/Yorumi/releases/latest';

test('semver comparison handles v-prefixes, prerelease suffixes, and multi-digit patches', () => {
    assert.equal(isNewerVersion('v5.1.2', '5.1.1'), true);
    assert.equal(isNewerVersion('5.1.10', '5.1.2'), true);
    assert.equal(isNewerVersion('5.1.2', '5.1.2'), false);
    assert.equal(isNewerVersion('5.1.1', '5.1.2'), false);
    assert.equal(isNewerVersion('v5.2.0-beta.1', '5.1.9'), true);
});

test('resolveUpdateTargetPlatform prefers runtimePlatform and handles iPadOS desktop UA', () => {
    assert.equal(resolveUpdateTargetPlatform('android', 'Mozilla/5.0 (X11; Linux x86_64)'), 'android');
    assert.equal(resolveUpdateTargetPlatform('ios', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 5), 'ios');
    assert.equal(resolveUpdateTargetPlatform('tauri', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)'), 'windows');
    assert.equal(resolveUpdateTargetPlatform('tauri', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 0), 'macos');
    assert.equal(resolveUpdateTargetPlatform('tauri', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 5), 'ios');
    assert.equal(resolveUpdateTargetPlatform('tauri', 'Mozilla/5.0 (X11; Linux x86_64)'), 'linux');
    assert.equal(resolveUpdateTargetPlatform('web', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)'), 'web');
});

test('Android skips a newer GitHub release that has no APK instead of falling back to GitHub', () => {
    const releases: GithubRelease[] = [
        {
            tag_name: 'v5.1.2',
            html_url: 'https://github.com/davenarchives/Yorumi/releases/tag/v5.1.2',
            body: 'Desktop-only release so far',
            assets: [
                { name: 'Yorumi_5.1.2_x64-setup.exe', browser_download_url: 'https://github.com/davenarchives/Yorumi/releases/download/v5.1.2/Yorumi_5.1.2_x64-setup.exe' },
                { name: 'Yorumi_5.1.2_universal.dmg', browser_download_url: 'https://github.com/davenarchives/Yorumi/releases/download/v5.1.2/Yorumi_5.1.2_universal.dmg' },
                { name: 'Yorumi.AppImage', browser_download_url: 'https://github.com/davenarchives/Yorumi/releases/download/v5.1.2/Yorumi.AppImage' },
            ],
        },
        {
            tag_name: 'v5.1.1',
            html_url: 'https://github.com/davenarchives/Yorumi/releases/tag/v5.1.1',
            body: 'Includes signed APK',
            assets: [
                { name: 'Yorumi.apk', browser_download_url: 'https://github.com/davenarchives/Yorumi/releases/download/v5.1.1/Yorumi.apk' },
                { name: 'Yorumi_5.1.1_x64-setup.exe', browser_download_url: 'https://github.com/davenarchives/Yorumi/releases/download/v5.1.1/Yorumi_5.1.1_x64-setup.exe' },
            ],
        },
    ];

    // Android already on 5.1.1 must NOT be prompted for 5.1.2 until Yorumi.apk exists
    assert.equal(selectBestReleaseForPlatform(releases, '5.1.1', 'android', FALLBACK_URL), null);

    // Android on 5.0.9 should be offered 5.1.1 with its direct APK URL (never 5.1.2 with null URL)
    const fromOlderAndroid = selectBestReleaseForPlatform(releases, '5.0.9', 'android', FALLBACK_URL);
    assert.ok(fromOlderAndroid);
    assert.equal(fromOlderAndroid.version, '5.1.1');
    assert.equal(fromOlderAndroid.assetName, 'Yorumi.apk');
    assert.equal(
        fromOlderAndroid.downloadUrl,
        'https://github.com/davenarchives/Yorumi/releases/download/v5.1.1/Yorumi.apk'
    );

    // Desktop platforms DO receive v5.1.2 because their installers are attached
    const windows = selectBestReleaseForPlatform(releases, '5.1.1', 'windows', FALLBACK_URL);
    assert.equal(windows?.version, '5.1.2');
    assert.equal(windows?.assetName, 'Yorumi_5.1.2_x64-setup.exe');

    const macos = selectBestReleaseForPlatform(releases, '5.1.1', 'macos', FALLBACK_URL);
    assert.equal(macos?.version, '5.1.2');
    assert.equal(macos?.assetName, 'Yorumi_5.1.2_universal.dmg');

    const linux = selectBestReleaseForPlatform(releases, '5.1.1', 'linux', FALLBACK_URL);
    assert.equal(linux?.version, '5.1.2');
    assert.equal(linux?.assetName, 'Yorumi.AppImage');

    // iOS receives nothing because neither release has an .ipa
    assert.equal(selectBestReleaseForPlatform(releases, '5.0.9', 'ios', FALLBACK_URL), null);

    // Web never advertises binary installers
    assert.equal(selectBestReleaseForPlatform(releases, '5.0.9', 'web', FALLBACK_URL), null);
});

test('Android immediately selects v5.1.2 once Yorumi.apk is attached and ignores drafts/prereleases', () => {
    const releases: GithubRelease[] = [
        {
            tag_name: 'v5.1.3',
            draft: true,
            assets: [{ name: 'Yorumi.apk', browser_download_url: 'https://github.com/davenarchives/Yorumi/releases/download/v5.1.3/Yorumi.apk' }],
        },
        {
            tag_name: 'v5.1.3-rc1',
            prerelease: true,
            assets: [{ name: 'Yorumi.apk', browser_download_url: 'https://github.com/davenarchives/Yorumi/releases/download/v5.1.3-rc1/Yorumi.apk' }],
        },
        {
            tag_name: 'v5.1.2',
            html_url: 'https://github.com/davenarchives/Yorumi/releases/tag/v5.1.2',
            body: 'Full v5.1.2 release',
            assets: [
                { name: 'Yorumi.apk', browser_download_url: 'https://github.com/davenarchives/Yorumi/releases/download/v5.1.2/Yorumi.apk' },
            ],
        },
    ];

    const selected = selectBestReleaseForPlatform(releases, '5.1.1', 'android', FALLBACK_URL);
    assert.ok(selected);
    assert.equal(selected.version, '5.1.2');
    assert.equal(selected.downloadUrl, 'https://github.com/davenarchives/Yorumi/releases/download/v5.1.2/Yorumi.apk');
});

test('pickPlatformAsset prefers expected installer types and auto-install capability flags are accurate', () => {
    const winAssets = [
        { name: 'Yorumi_5.1.2_x64_en-US.msi', browser_download_url: 'https://example.com/a.msi' },
        { name: 'Yorumi.exe', browser_download_url: 'https://example.com/Yorumi.exe' },
        { name: 'Yorumi_5.1.2_x64-setup.exe', browser_download_url: 'https://example.com/setup.exe' },
    ];
    assert.equal(pickPlatformAsset(winAssets, 'windows')?.name, 'Yorumi_5.1.2_x64-setup.exe');

    const linuxAssets = [
        { name: 'Yorumi_5.1.2_amd64.deb', browser_download_url: 'https://example.com/a.deb' },
        { name: 'Yorumi_5.1.2_amd64.AppImage', browser_download_url: 'https://example.com/a.AppImage' },
    ];
    assert.equal(pickPlatformAsset(linuxAssets, 'linux')?.name, 'Yorumi_5.1.2_amd64.AppImage');

    assert.equal(canAutoInstallOnPlatform('android'), true);
    assert.equal(canAutoInstallOnPlatform('windows'), true);
    assert.equal(canAutoInstallOnPlatform('macos'), true);
    assert.equal(canAutoInstallOnPlatform('linux'), true);
    assert.equal(canAutoInstallOnPlatform('ios'), false);
    assert.equal(canAutoInstallOnPlatform('web'), false);
});
