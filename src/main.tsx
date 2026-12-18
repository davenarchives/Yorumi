import { migrateMobileData } from './platform/tauri/migrate';
import { androidCall, tauriAndroid } from './platform/tauri/android';

async function start() {
    const root = document.getElementById('root')!;
    try {
        root.textContent = 'Opening your library...';
        await migrateMobileData();
    } catch (error) {
        console.error('Library import failed', error);
        root.textContent = 'Could not copy your library. Your previous data is still intact. ';
        const retry = document.createElement('button');
        retry.textContent = 'Retry';
        retry.onclick = () => window.location.reload();
        root.append(retry);
        return;
    }
    await import('./bootstrap');
    if (tauriAndroid()) void androidCall('ready');
}

void start();
