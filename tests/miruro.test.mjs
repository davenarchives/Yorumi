import assert from 'node:assert/strict';
import test from 'node:test';
import { buildSync } from 'esbuild';
import { createRequire } from 'node:module';

// Exercise the real native and Express adapters with only transport stubbed.
const require = createRequire(import.meta.url);
function bundle(source) {
    const result = buildSync({
        stdin: { contents: source, resolveDir: process.cwd() }, bundle: true,
        format: 'cjs', platform: 'node', write: false,
        external: ['axios', '../nativeHttp', '../localMediaProxy'],
    });
    const mod = { exports: {} };
    const load = name => {
        if (name === 'axios') return { get: async url => ({ status: 200, data: await request(url) }) };
        if (name === '../nativeHttp') return { getText: url => request(url) };
        if (name === '../localMediaProxy') return { createLocalMediaProxyUrl: async (url, ref) => ref + '?' + url };
        return require(name);
    };
    new Function('module','exports','require',result.outputFiles[0].text)(mod, mod.exports, load);
    return mod.exports;
}
const { MiruroScraper, getLocalMiruroStreams, resolveMiruro } = bundle(`
    export * from './backend/src/scraper/miruro';
    export * from './backend/src/scraper/miruro-data';
    export * from './src/platform/sources/miruro';
`);
const root = {type:'data', nodes:[null,{data:[{media:1, episodeNumber:3, sourcesData:4},{id:2},21,1,['Promise',5],7]}]};
const chunk = {type:'chunk',id:7,data:[
    {episodeNumber:1, tracks:2},1,[3,4],{track:5,providers:6},{track:7,providers:8},
    'ssub',[9],'dub',[10],{servers:11,subtitles:12},{servers:13},[14],[15],[16],
    {headers:17,streams:18},{file:19,language:20},{headers:21,streams:22},
    {Referer:23},[24],'https://cdn.example/sub.vtt','English',{Referer:25},[26],
    'https://sub.example/',{format:27,url:28},'https://dub.example/',{format:27,url:29},
    'hls','https://cdn.example/sub.m3u8','https://cdn.example/dub.m3u8',
]};
const request = async url => {
    assert.equal(url, 'https://miruro.cx/watch/21/one-piece/__data.json?ep=1');
    return [root,chunk].map(x => JSON.stringify(x)).join('\n');
};

test('backend keeps audio tracks, distinct referers and subtitles', async () => {
    const stream = await new MiruroScraper().getStream(21,1,{title:'One Piece'});
    assert.equal(stream.source,'miruro');
    assert.equal(stream.m3u8,chunk.data[28]);
    assert.equal(stream.dubM3u8,chunk.data[29]);
    assert.equal(stream.dubReferer,chunk.data[25]);
    assert.equal(stream.subtitles[0].url,chunk.data[19]);
});

test('native player receives Himmel links through the local proxy', async () => {
    const result = await getLocalMiruroStreams(21,1,'One Piece');
    assert.deepEqual(result.map(t => [t.provider,t.audio]),[['himmel','sub'],['himmel','dub']]);
    assert.equal(result[1].url,'https://dub.example/?https://cdn.example/dub.m3u8');
    assert.equal(result[0].subtitles[0].url,'https://sub.example/?https://cdn.example/sub.vtt');
});

test('reject wrong title, episode, blocked and unsafe redirects', async () => {
    const data = await request('https://miruro.cx/watch/21/one-piece/__data.json?ep=1');
    for (const [id,ep,body] of [[20,1,data],[21,2,data],[21,1,'<html>blocked</html>'],
        [21,1,JSON.stringify({type:'redirect',location:'https://other.example/watch/21/one-piece'})]]) {
        assert.deepEqual(await resolveMiruro(id,ep,'One Piece',async () => body),[]);
    }
    assert.deepEqual(await resolveMiruro(21,1,'unknown',async url =>
        url.includes('/unknown/') ? '{"type":"redirect","location":"/watch/21/one-piece?ep=1"}' : data
    ),await resolveMiruro(21,1,'One Piece',request));
});
