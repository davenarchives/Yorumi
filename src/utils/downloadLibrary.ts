import { storage } from './storage';
import { addNovelToLibrary } from './lnReadList';

export function addDownloadedSeries(kind: 'anime' | 'manga' | 'ln', id: string | number, title: string, image: string) {
    const item = { id: String(id).trim(), title, image };
    if (!item.id || /^vault[-:]/i.test(item.id)) return;
    // Library persistence is separate from the completed media transaction.
    try {
        if (kind === 'anime') storage.addToWatchList(item, 'plan_to_watch');
        else if (kind === 'manga') storage.addToReadList(item, 'plan_to_read');
        else addNovelToLibrary(item);
    } catch (error) {
        console.error('Unable to add downloaded series to Library', error);
    }
}
