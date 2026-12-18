import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildSync } from 'esbuild';
import puppeteer from 'puppeteer-core';
import { createRequire } from 'node:module';

// Optional WebKit run uses an external Playwright install and a persistent
// profile, since ephemeral WebKit contexts may disable IndexedDB blob writes.
const webkitPath = process.env.YORUMI_WEBKIT_PLAYWRIGHT;

// Exercise real Chrome IndexedDB and separate origins with a simulated Android
// WebMessage transport. Never read a device profile or a real user's library.
test('v5.0.9 storage survives interruption, retry and a second launch', async t => {
    const browser = webkitPath
        ? await createRequire(import.meta.url)(webkitPath).webkit.launchPersistentContext('', { headless: true, userAgent: 'iPhone' })
        : await puppeteer.launch({ channel: 'chrome', headless: true });
    t.after(() => browser.close());
    const open = async () => {
        const server = createServer((_, res) => {
            res.setHeader('Content-Type', 'text/html');
            res.end('<!doctype html><body></body>');
        });
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
        t.after(() => server.close());
        const page = await browser.newPage();
        await page.goto('http://127.0.0.1:' + server.address().port);
        return page;
    };
    const source = await open();
    const target = await open();
    const legacy = readFileSync('src-tauri/mobile/legacy.html', 'utf8').split('<script>')[1].split('</script>')[0];
    const bundle = buildSync({ entryPoints: ['src/platform/tauri/migrate.ts'], bundle: true,
        format: 'iife', globalName: 'upgrade', write: false }).outputFiles[0].text;
    const settings = {
        yorumi_ln_read_list_v1: '[{"id":"85976"}]', yorumi_read_list: '[{"id":"30013"}]',
        yorumi_continue_watching: '[{"episodeNumber":5}]', yorumi_theme: 'dark',
        yorumi_watch_list: '[{"id":"21"}]', yorumi_history: 'x'.repeat(260000),
    };
    const stores = { downloads: 'episodes', manga_downloads: 'chapters', ln_downloads: 'chapters',
        offline_history: 'kv', offline_image_store: 'images' };
    const snapshot = async (page, seed = false) => page.evaluate(async ([names, create, prefs]) => {
        if (create) Object.assign(localStorage, prefs);
        const req = r => new Promise((ok, fail) => {
            r.onerror = () => fail(r.error);
            r.onsuccess = () => ok(r.result);
        });
        const result = [];
        for (const [kind, name] of Object.entries(names)) {
            const open = indexedDB.open('yorumi_' + kind + '_v1', 1);
            const inline = !kind.startsWith('offline_');
            if (create) open.onupgradeneeded = () => {
                const store = open.result.createObjectStore(name, inline ? { keyPath: 'id' } : undefined);
                if (inline) store.createIndex('downloadedAt', 'downloadedAt');
            };
            const db = await req(open);
            const table = () => db.transaction(name, 'readwrite').objectStore(name);
            if (create) {
                const blob = new Blob([new Uint8Array(300123).fill(67)], {type: 'image/png'});
                const data = { id: 'sample', downloadedAt: 55, filePath: 'Download/Yorumi/test', content: 'chapter',
                    videoBlob: blob, pages: [{blob}, {blob}] };
                if (inline) await req(table().add(data));
                else await req(table().add(kind === 'offline_image_store' ? blob : { position: 123 }, 'sample'));
            }
            const saved = await req(table().get('sample'));
            if (inline) {
                const blobs = [saved.videoBlob, ...saved.pages.map(p => p.blob)];
                for (const blob of blobs) {
                    const bytes = new Uint8Array(await blob.arrayBuffer());
                    if (bytes.length !== 300123 || !bytes.every(b => b === 67)) throw Error('Blob mismatch');
                }
                result.push([saved.content, saved.filePath, await req(table().index('downloadedAt').count(55))]);
            } else result.push(saved.size || saved.position);
            db.close();
        }
        return result;
    }, [stores, seed, settings]);
    const expected = await snapshot(source, true);
    if (!webkitPath) await target.setUserAgent('Android');
    await target.addScriptTag({ content: bundle });
    let interrupt = true;
    await source.exposeFunction('deliver', async raw => {
        if (interrupt && raw.includes('blob')) {
            interrupt = false;
            raw = JSON.stringify({event:'legacy',data:{text:'{"type":"error","message":"interrupted"}',last:true}});
        }
        await target.evaluate(data => {
            if (window.__yorumiLegacyReceive) window.__yorumiLegacyReceive(data);
            else window.YorumiAndroid.onmessage({data});
        }, raw);
    });
    await source.evaluate(ios => {
        const writer = {postMessage: window.deliver};
        if (ios) window.webkit = {messageHandlers:{LegacyWriter:writer}};
        else window.LegacyWriter = writer;
    }, !!webkitPath);
    await target.exposeFunction('transport', async raw => {
        const { id, method } = JSON.parse(raw);
        if (method === 'legacyStart') await source.addScriptTag({content:legacy});
        if (method === 'legacyNext') await source.evaluate(() => { window.nextRecord(); });
        if (!webkitPath) await target.evaluate(id => window.YorumiAndroid.onmessage({data:JSON.stringify({id})}), id);
    });
    await target.evaluate(() => {
        window.__TAURI_INTERNALS__ = {invoke: (command, {action}) => {
            if (command !== 'ios_legacy') throw Error('Unexpected command');
            return window.transport(JSON.stringify({method:['legacyStart','legacyNext','legacyEnd'][action]}));
        }};
        window.YorumiAndroid = { postMessage: window.transport };
    });
    const run = () => target.evaluate(() => window.upgrade.migrateMobileData());
    await assert.rejects(run, /interrupted/);
    const marker = webkitPath ? 'yorumi_ios_import_v2' : 'yorumi_tauri_import_v1';
    assert.equal(await target.evaluate(key => localStorage[key], marker), undefined);
    await target.evaluate(() => { localStorage.yorumi_theme = 'newer'; });
    await run();
    await run();
    assert.deepEqual(await snapshot(target), expected);
    assert.deepEqual(await snapshot(source), expected);
    assert.deepEqual(await target.evaluate(() => ({...localStorage})), {...settings, yorumi_theme:'newer', [marker]:'1'});
});
