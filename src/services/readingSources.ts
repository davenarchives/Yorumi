import { setLocalStorageWithCleanup } from '../utils/localStorageQuota';
export const sourceLabels = {
    auto: 'Source', mangakatana: 'Zoro', comizy: 'Levi', dex: 'Denji',
    anf: 'Maomao', cool: 'Violet', buddy: 'Klein', bt: 'Chitanda',
};
export type Source = keyof typeof sourceLabels;
export const providers = {
    manga: ['mangakatana', 'comizy', 'dex'],
    ln: ['anf', 'buddy', 'cool', 'bt'],
} as const;
export type Format = keyof typeof providers;

const storageKey = (kind: Format, id: string) => 'yorumi_reading_source_v1:' + kind + ':' + id;
export function preference(kind: Format, id: string): Source {
    const value = localStorage.getItem(storageKey(kind, id));
    if (kind === 'ln' && value === 'nf') return 'cool';
    return providers[kind].find(s => s === value) ?? 'auto';
}
export function chooseSource(kind: Format, id: string, value: Source) {
    setLocalStorageWithCleanup(storageKey(kind, id), value);
}

const failures = new Map<string, number>();
const failureReasons = new Map<Source, string>();
export function sourceFailure(source: Source) {
    return (failures.get(source) || 0) > Date.now() ? failureReasons.get(source) : undefined;
}
const pending = new Map<string, Promise<unknown>>();
const winners = new Map<string, Source>();

// Only two providers can compete per title. Never replace the displayed list
// with a later response, and never automatically cross editions during reading.
export function resolveReading<T extends { chapters: unknown[] }>(
    kind: Format, id: string, choice: Source, load: (source: Source) => Promise<T | null>,
    hint?: Source, timeout = 11000,
): Promise<T | null> {
    const key = kind + ':' + id;
    const requestKey = key + ':' + choice;
    const existing = pending.get(requestKey);
    if (existing) return existing as Promise<T | null>;
    const preferred = winners.get(key) || hint;
    const score = (s: Source) => ((failures.get(s) || 0) > Date.now() ? 2 : 0) + Number(s !== preferred);
    const queue: Source[] = choice === 'auto'
        ? [...providers[kind]].sort((a, b) => score(a) - score(b)) : [choice];
    let settled = false;
    const request = new Promise<T | null>(resolve => {
        const worker = async () => {
            while (!settled && queue.length) {
                const source = queue.shift()!;
                let timer: ReturnType<typeof setTimeout> | undefined;
                try {
                    const result = await Promise.race([
                        load(source),
                        new Promise<never>((_, reject) => {
                            timer = setTimeout(() => reject(Error('Source timed out')), timeout);
                        }),
                    ]);
                    if (result?.chapters.length) {
                        failures.delete(source);
                        if (!settled) {
                            settled = true;
                            if (choice === 'auto') {
                                winners.set(key, source);
                                if (winners.size > 200) winners.delete(winners.keys().next().value!);
                            }
                            resolve(result);
                        }
                    }
                } catch (error) {
                    failureReasons.set(source, String(error).includes('browser verification')
                        ? 'Denji requires browser verification.'
                        : sourceLabels[source] + ' did not respond with a usable list.');
                    failures.set(source, Date.now() + 60_000);
                } finally {
                    clearTimeout(timer);
                }
            }
        };
        void Promise.all([worker(), worker()]).then(() => resolve(null));
    }).finally(() => pending.delete(requestKey));
    pending.set(requestKey, request);
    return request;
}
