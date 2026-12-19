import type { StreamLink } from '../types/stream';

export type AnimeAudio = 'sub' | 'dub';
const key = 'yorumi_anime_audio_v1';
const listeners = new Set<() => void>();

export const normalizeAudio = (value?: string): AnimeAudio =>
    /\b(dub|dubbed|eng|english)\b/i.test(value || '') ? 'dub' : 'sub';

export function matchesDownloadAudio(stream: StreamLink, audio: AnimeAudio) {
    return !stream.isEmbed && Boolean(stream.directUrl || stream.url) && normalizeAudio(stream.audio) === audio;
}

function initialAudio(): AnimeAudio {
    try { return localStorage.getItem(key) === 'dub' ? 'dub' : 'sub'; }
    catch { return 'sub'; }
}

let preference = initialAudio();
export const getAnimeAudio = () => preference;
export function subscribeAnimeAudio(listener: () => void) {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
}

export function setAnimeAudio(audio: AnimeAudio) {
    if (preference === audio) return;
    preference = audio;
    try { localStorage.setItem(key, audio); } catch { /* Keep the session preference. */ }
    listeners.forEach(listener => listener());
}
