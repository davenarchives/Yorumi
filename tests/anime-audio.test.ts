import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getAnimeAudio, matchesDownloadAudio, normalizeAudio, setAnimeAudio, subscribeAnimeAudio } from '../src/utils/animeAudio';

test('audio selection updates consumers and persists the explicit preference', () => {
    const saved = new Map<string, string>();
    Object.assign(globalThis, {localStorage:{setItem:(k:string,v:string) => saved.set(k,v)}});
    const changes: string[] = [];
    const unsubscribe = subscribeAnimeAudio(() => changes.push(getAnimeAudio()));
    setAnimeAudio('dub');
    setAnimeAudio('dub');
    assert.deepEqual(changes, ['dub']);
    assert.equal(saved.get('yorumi_anime_audio_v1'), 'dub');
    unsubscribe();
    setAnimeAudio('sub');
    assert.equal(changes.length, 1);
});

test('downloads respect audio even when both streams include subtitles', () => {
    const streams = ['sub', 'dub'].map(audio => ({
        quality: 'auto', url: audio + '.m3u8', audio, isHls: true,
        subtitles: [{lang: 'English', url: 'captions.vtt'}],
    }));
    assert.equal(normalizeAudio('English Dub'), 'dub');
    assert.equal(normalizeAudio('Japanese'), 'sub');
    assert.deepEqual(streams.filter(s => matchesDownloadAudio(s, 'dub')), [streams[1]]);
    assert.deepEqual(streams.filter(s => matchesDownloadAudio(s, 'sub')), [streams[0]]);
    assert.equal(matchesDownloadAudio({...streams[1], isEmbed:true}, 'dub'), false);
    assert.equal(matchesDownloadAudio({...streams[1], url:''}, 'dub'), false);
});
