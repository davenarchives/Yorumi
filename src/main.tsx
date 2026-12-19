import { migrateMobileData } from './platform/tauri/migrate';
import { androidCall, tauriAndroid } from './platform/tauri/android';

async function start() {
    const root = document.getElementById('root')!;
    const migrationNotice = window.setTimeout(() => {
        root.textContent = 'Restoring your library…';
    }, 800);
    try {
        await migrateMobileData();
    } catch (error) {
        console.error('Library import failed', error);
        root.textContent = 'Could not copy your library. Your previous data is still intact. ';
        const retry = document.createElement('button');
        retry.textContent = 'Retry';
        retry.onclick = () => window.location.reload();
        root.append(retry);
        return;
    } finally {
        window.clearTimeout(migrationNotice);
    }
    await import('./bootstrap');
    if (tauriAndroid()) void androidCall('ready');
}

void start();
