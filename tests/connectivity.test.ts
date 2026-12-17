import test from 'node:test';
import assert from 'node:assert/strict';
import { getCurrentOnlineStatus, networkRequest, subscribeConnectivity } from '../src/platform/connectivity';

test('one shared monitor ignores stale probes, tolerates handoffs and releases interrupted requests', async t => {
    const win = Object.assign(new EventTarget(), { setTimeout, clearTimeout });
    const doc = new EventTarget();
    Object.assign(globalThis, { window: win, document: doc });
    let failProbe: (reason: Error) => void;
    const fetchMock = t.mock.method(globalThis, 'fetch', () => new Promise((_, reject) => { failProbe = reject; }));
    const changes: boolean[] = [];
    const stop = subscribeConnectivity(() => changes.push(getCurrentOnlineStatus()));
    const other = Array.from({ length: 100 }, () => subscribeConnectivity(() => {}));
    t.after(() => {
        stop();
        other.forEach(unsubscribe => unsubscribe());
        Reflect.deleteProperty(globalThis, 'window');
        Reflect.deleteProperty(globalThis, 'document');
    });
    assert.equal(fetchMock.mock.callCount(), 1);
    const network = (online: boolean) => win.dispatchEvent(new CustomEvent('yorumi-network-change', { detail: { online } }));
    network(false);
    network(true);
    failProbe!(new Error('late probe'));
    await new Promise(resolve => setTimeout(resolve, 850));
    assert.deepEqual(changes, []);

    const stalled = networkRequest(() => new Promise(() => {}), 10000);
    network(false);
    await assert.rejects(stalled, { name: 'AbortError' });
    await assert.rejects(networkRequest(async () => 'unexpected', 100), { name: 'AbortError' });
    network(true);
    assert.equal(await networkRequest(async () => 'resumed', 100), 'resumed');
    await assert.rejects(networkRequest(() => new Promise(() => {}), 25), { name: 'TimeoutError' });
    assert.deepEqual(changes, [false, true]);
});
