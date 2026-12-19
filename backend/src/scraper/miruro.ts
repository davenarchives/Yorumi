import axios from 'axios';
import type { StreamResponse, VideoSource } from '../api/anime/video-sources';
import { resolveMiruro } from './miruro-data';

export class MiruroScraper implements VideoSource {
    id = 'miruro';

    async getStream(id: number, episode: number, options?: { title?: string; anilistId?: number }): Promise<StreamResponse | null> {
        const [first, dub] = await resolveMiruro(options?.anilistId || id, episode, options?.title || '', async url => {
            const response = await axios.get<string>(url, {
                responseType: 'text', transformResponse: data => data,
                validateStatus: () => true, timeout: 6500, maxRedirects: 0, maxContentLength: 8 * 1024 * 1024,
            });
            if (response.status !== 200) throw new Error('Miruro HTTP ' + response.status);
            return response.data;
        });
        if (!first) return null;
        return {
            source: this.id, episode, title: options?.title,
            m3u8: first.url, audio: first.audio, referer: first.referer,
            subtitles: first.subtitles, dubM3u8: dub?.url, dubReferer: dub?.referer,
        };
    }
}
