// Refill a free slot as soon as its item finishes, even when another source is slow.
export async function runDownloadWorkers<T>(
    items: T[], limit: number, work: (item: T, index: number) => Promise<void>, continueOnError = false,
) {
    let cursor = 0;
    let failure: unknown;
    let stopped = false;
    async function worker() {
        while (!stopped && cursor < items.length) {
            const index = cursor++;
            try {
                await work(items[index], index);
            } catch (error) {
                if (!continueOnError && !stopped) {
                    stopped = true;
                    failure = error;
                }
            }
        }
    }
    await Promise.all(Array.from({ length: Math.min(items.length, limit) }, worker));
    if (stopped) throw failure;
}

export async function retryTransfer<T>(work: () => Promise<T>, signal?: AbortSignal) {
    for (let attempt = 0; ; attempt++) {
        signal?.throwIfAborted();
        try {
            return await work();
        } catch (error) {
            signal?.throwIfAborted();
            if (attempt >= 2 || /cancel|no space|insufficient|permission|HTTP 40[0134]|HTTP 429/i.test(String(error))) throw error;
            await new Promise(resolve => setTimeout(resolve, 500 * 2 ** attempt));
        }
    }
}
