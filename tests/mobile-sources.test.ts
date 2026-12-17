import test from 'node:test';
import assert from 'node:assert/strict';
import { novelBinSource } from '../src/platform/sources/novelbin';
import { mangaKatanaSource } from '../src/platform/sources/mangakatana';

test('a valid primary novel probe resolves while the fallback is pending', { timeout: 2000 }, async t => {
    const pending = new Promise<Response>(() => {});
    t.mock.method(globalThis, 'fetch', async (url: string) =>
        url.includes('novelfire.net') ? pending : new Response('<div data-novel-id="21"></div>')
    );
    assert.equal(await novelBinSource.probeByTitles(['Test Series']), 'anf:test-series');
});

test('a stalled primary does not block a valid NovelFire chapter list', { timeout: 2000 }, async t => {
    t.mock.method(globalThis, 'fetch', async (url: string) =>
        url.includes('novelfire.net')
            ? new Response('/book/test-series-ln/chapter-1')
            : new Promise<Response>(() => {})
    );
    assert.equal(await novelBinSource.probeByTitles(['Test Series'], 'light-novel'), 'nf:test-series-ln');
});

test('a blocked host cannot delay the next candidate on the working host', { timeout: 2000 }, async t => {
    const urls: string[] = [];
    t.mock.method(globalThis, 'fetch', async (url: string) => {
        urls.push(url);
        if (url.includes('novelfire.net')) return new Response('', { status: 403 });
        return new Response(url.endsWith('/sample-light-novel.html') ? '<div data-novel-id="3"></div>' : '');
    });
    assert.equal(await novelBinSource.probeByTitles(['Sample'], 'light-novel'), 'anf:sample-light-novel');
    assert.ok(urls.includes('https://novgo.net/sample-ln.html'));
    assert.equal(urls.filter(url => url.includes('novelfire.net')).length, 1);
});

test('accented names use a single folded provider slug', async t => {
    t.mock.method(globalThis, 'fetch', async (url: string) =>
        new Response(url.endsWith('/kampfer-ln.html') ? '<div data-novel-id="3"></div>' : '')
    );
    assert.equal(await novelBinSource.probeByTitles(['K\u00e4mpfer'], 'light-novel'), 'anf:kampfer-ln');
});

test('a web novel mismatch still falls back to the matching light novel', async t => {
    t.mock.method(globalThis, 'fetch', async (url: string) =>
        new Response(url.includes('novelfire.net')
            ? '/book/another-series-ln/chapter-1'
            : '<h1>Another Series (Web Novel)</h1><div data-novel-id="23"></div>')
    );
    assert.equal(await novelBinSource.probeByTitles(['Another Series'], 'light-novel'), 'nf:another-series-ln');
});

test('overlapping manga detail and chapter requests share failures and allow a retry', async t => {
    const transport = t.mock.method(globalThis, 'fetch', async () => new Response(''));
    const id = 'test-series.1';
    const results = await Promise.allSettled([mangaKatanaSource.getDetails(id), mangaKatanaSource.getChapters(id)]);
    assert.ok(results.every(r => r.status === 'rejected'));
    assert.equal(transport.mock.callCount(), 1);
    await assert.rejects(mangaKatanaSource.getDetails(id), /empty details/);
    assert.equal(transport.mock.callCount(), 2);
});

test('Tauri Android dispatches scraper requests through the Rust HTTP commands', async t => {
    const commands: string[] = [];
    const invoke = async (command: string) => {
        commands.push(command);
        return command === 'http_fetch_text' ? 'html' : '{"ok":true}';
    };
    const priorWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
    const priorNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userAgent: 'Android', onLine: true } });
    Object.defineProperty(globalThis, 'window', { configurable: true, value: { __TAURI_INTERNALS__: { invoke }, setTimeout, clearTimeout } });
    t.after(() => {
        if (priorWindow) Object.defineProperty(globalThis, 'window', priorWindow);
        else Reflect.deleteProperty(globalThis, 'window');
        if (priorNavigator) Object.defineProperty(globalThis, 'navigator', priorNavigator);
        else Reflect.deleteProperty(globalThis, 'navigator');
    });
    const { getText, postJson } = await import('../src/platform/nativeHttp');
    assert.equal(await getText('https://example.invalid/list'), 'html');
    assert.deepEqual(await postJson('https://example.invalid/query', {}), { ok: true });
    assert.deepEqual(commands, ['http_fetch_text', 'http_fetch_post']);
});
