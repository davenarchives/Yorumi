import { useSyncExternalStore } from 'react';
import { getCurrentOnlineStatus, subscribeConnectivity } from '../platform/connectivity';

export { getCurrentOnlineStatus, probeOnlineStatus } from '../platform/connectivity';

export function useOnlineStatus(): boolean {
    return useSyncExternalStore(subscribeConnectivity, getCurrentOnlineStatus, getCurrentOnlineStatus);
}
