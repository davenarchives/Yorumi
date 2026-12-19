import { resolveMiruro } from '../../../backend/src/scraper/miruro-data';
import type { StreamLink } from '../../types/stream';
import { getText } from '../nativeHttp';
import { createLocalMediaProxyUrl } from '../localMediaProxy';

export async function getLocalMiruroStreams(id: number, episode: number, title: string): Promise<StreamLink[]> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        const tracks = await Promise.race([
            resolveMiruro(id, episode, title, url => getText(url, {}, { probe: true })),
            new Promise<never>((_, reject) => {
                timer = setTimeout(() => reject(new Error('Miruro timed out')), 8000);
            }),
        ]);
        return await Promise.all(tracks.map(async track => {
            const url = await createLocalMediaProxyUrl(track.url, track.referer);
            const subtitles = await Promise.all(track.subtitles.map(async sub => ({
                ...sub, url: await createLocalMediaProxyUrl(sub.url, track.referer),
            })));
            return { quality: 'auto', audio: track.audio, provider: 'himmel', server: 'Himmel',
                url, directUrl: url, isHls: true, isEmbed: false, subtitles };
        }));
    } catch (error) {
        console.warn('[Miruro] Episode lookup failed', error);
        return [];
    } finally {
        clearTimeout(timer);
    }
}
