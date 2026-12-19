async (mode, root, version) => {
    const seed = mode === 'seed';
    const upgraded = mode === 'verify';
    const assert = (ok, label) => { if (!ok) throw Error(label); };
    const request = q => new Promise((ok, fail) => {
        q.onsuccess = () => ok(q.result);
        q.onerror = () => fail(q.error);
    });
    const prefs = {
        yorumi_title_language: 'jpy',
        yorumi_library_items_per_row_v1: '3',
        yorumi_watch_list: [{id:'al-21',title:'Anime fixture',image:'',status:'watching',addedAt:1234}],
        yorumi_read_list: [{id:'30013',title:'Manga fixture',image:'',status:'reading',addedAt:1235}],
        yorumi_ln_read_list_v1: [{id:'85976',title:'LN fixture',image:'',addedAt:'2026-01-01T00:00:00.000Z'}],
        yorumi_continue_watching: [{animeId:'al-21',episodeNumber:1,episodeId:'episode-1',animeTitle:'Anime fixture',animeImage:'',timestamp:71,lastWatched:1767356000000}],
        yorumi_continue_reading: [{mangaId:'30013',chapterId:'c1',chapterNumber:1,mangaTitle:'Manga fixture',mangaImage:'',pageNumber:4,lastRead:1767356000000}],
        yorumi_ln_continue_reading_v1: [{novelId:'85976',chapterId:'anf:overlord-ln/chapter-1',novelTitle:'LN fixture',scrollProgress:0.42,lastRead:1767356000000}],
        yorumi_episode_history: {'al-21':[1,4]},
        yorumi_chapter_history: {'30013':['c1','c3']},
        yorumi_recent_searches_global_v1: ['Yorumi upgrade fixture'],
    };
    assert(location.origin === (version === '5.0.9' ? 'http://localhost' : 'http://tauri.localhost'), 'wrong origin ' + location.origin);
    for (const [key, data] of Object.entries(prefs)) {
        const expected = typeof data === 'string' ? data : JSON.stringify(data);
        if (seed) localStorage.setItem(key, expected);
        assert(localStorage.getItem(key) === expected, key + ' changed');
    }
    const page = root + '/Manga/upgrade/c1/001.png';
    const file = root + '/Anime/upgrade/1.mp4';
    const novel = root + '/LightNovels/upgrade/1.html';
    const blob = new Blob([new Uint8Array(330123).fill(59)], {type:'application/octet-stream'});
    const stores = [
        // Deliberately omit the optional fileSize. Check playback from Library after the upgrade.
        ['downloads','episodes','animeId',{id:'al-21_ep_1',animeId:'al-21',animeTitle:'Anime fixture',animeImage:'',episodeNumber:1,filePath:file,downloadedAt:1234}],
        ['manga_downloads','chapters','mangaId',{id:'30013_ch_c1',mangaId:'30013',mangaTitle:'Manga fixture',mangaImage:'',chapterId:'c1',chapterTitle:'Chapter 1',downloadedAt:1235,totalPages:1,pages:[{pageNumber:1,imageUrl:'http://127.0.0.1:18765/file?path='+encodeURIComponent(page),filePath:page}]}],
        ['ln_downloads','chapters','novelId',{id:'85976_ch_anf:overlord-ln/chapter-1',novelId:'85976',novelTitle:'LN fixture',novelImage:'',chapterId:'anf:overlord-ln/chapter-1',chapterTitle:'Chapter 1',content:'<p>Saved novel chapter</p>',filePath:novel,downloadedAt:1236}],
        ['offline_history','kv',null,JSON.stringify(prefs.yorumi_episode_history)],
        ['offline_image_store','images',null,blob],
    ];
    for (const [name,table,index,value] of stores) {
        const open = indexedDB.open('yorumi_'+name+'_v1',1);
        open.onupgradeneeded = () => {
            if (!seed) { open.transaction.abort(); return; }
            const store = open.result.createObjectStore(table, index ? {keyPath:'id'} : undefined);
            if (index) {
                store.createIndex(index,index);
                store.createIndex('downloadedAt','downloadedAt');
            }
        };
        const db = await request(open);
        const store = () => db.transaction(table,'readwrite').objectStore(table);
        const key = value.id || (name === 'offline_history' ? 'yorumi_episode_history' : 'https://example.invalid/cover');
        if (seed) await request(index ? store().put(value) : store().put(value,key));
        const saved = await request(store().get(key));
        assert(saved, name + ' missing');
        if (value instanceof Blob) {
            const data = new Uint8Array(await saved.arrayBuffer());
            assert(data.length === value.size && data.every(byte=>byte===59),name+' data');
        } else {
            assert(JSON.stringify(saved) === JSON.stringify(value),name+' metadata');
            if (index) assert(await request(store().index(index).count(value[index])) === 1, name+' duplicates');
        }
        db.close();
    }
    if (upgraded) {
        assert(localStorage.yorumi_tauri_import_v1 === '1', 'no completion marker');
        const media = path => 'http://yorumi-media.localhost/local-file?path='+encodeURIComponent(path);
        const img = new Image();
        img.src = media(page);
        await img.decode();
        assert(img.naturalWidth === 96, 'page decode');
        const video = document.createElement('video');
        video.muted = true;
        await new Promise((ok,fail) => {
            const timer = setTimeout(()=>fail(Error('video timeout')),10000);
            video.onloadeddata = () => { clearTimeout(timer); ok(); };
            video.onerror = () => fail(Error('video '+video.error?.message));
            video.src = media(file);
            video.load();
        });
        assert(video.videoWidth===160 && video.duration>0,'video decode');
    }
    return 'PASS '+mode+' '+location.origin+' '+Object.keys(prefs).length+' keys, 5 stores'+(upgraded?', page and video decoded':'');
}
