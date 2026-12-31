// Reproduce the Android project after 'tauri android init' on any host.
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
const app = 'src-tauri/gen/android/app';
if (!existsSync(app + '/build.gradle.kts')) {
  execFileSync(process.execPath, [resolve('node_modules/@tauri-apps/cli/tauri.js'), 'android', 'init', '--ci', '--skip-targets-install'], {stdio:'inherit'});
}
const main = app + '/src/main';
const original = 'android/app/src/main';
const pkg = '/java/com/yorumi/app';
const read = path => readFileSync(path, 'utf8');
const put = (path, content) => writeFileSync(path, content);
const java = main + pkg;
mkdirSync(java, {recursive:true});
cpSync('src-tauri/mobile/android', java, {recursive:true});
for (const name of ['DownloadNotificationService', 'UpdateInstalledReceiver']) {
  copyFileSync(original + pkg + '/' + name + '.java', java + '/' + name + '.java');
}
// Share the Android media, catalog, installer and notification implementations
// with the upgrade baseline. Only the lifecycle and call adapter are different.
for (const name of ['NativeDownloadStoragePlugin', 'DownloadNotificationPlugin']) {
  const source = read(original + pkg + '/' + name + '.java')
    .replace(/^import com\.getcapacitor\..*$/gm, '')
    .replace(/^\s*@(CapacitorPlugin|PluginMethod).*$/gm, '')
    .replace('extends Plugin {', 'extends NativeModule {')
    .replaceAll('LocalMediaProxyPlugin.getFileUrl(', 'localMediaUrl(')
    .replaceAll('JSArray', 'org.json.JSONArray')
    .replace('JSObject record = call.getObject', 'JSONObject record = call.getObject');
  if (!source.includes('extends NativeModule {') || source.includes('com.getcapacitor')) throw new Error('Unexpected Android module ' + name);
  put(java + '/' + name + '.java', source);
}
for (const icon of ['ic_stat_download', 'ic_stat_download_done']) {
  mkdirSync(main + '/res/drawable', {recursive:true});
  copyFileSync(original + '/res/drawable/' + icon + '.xml', main + '/res/drawable/' + icon + '.xml');
}
for (const kind of ['mipmap-mdpi','mipmap-hdpi','mipmap-xhdpi','mipmap-xxhdpi','mipmap-xxxhdpi','mipmap-anydpi-v26','drawable-v24']) {
  if (existsSync(original + '/res/' + kind)) cpSync(original + '/res/' + kind, main + '/res/' + kind, {recursive:true});
}
for (const path of ['drawable/ic_launcher_background.xml','values/ic_launcher_background.xml','drawable/ic_launcher_foreground.xml']) {
  if (existsSync(original + '/res/' + path)) copyFileSync(original + '/res/' + path, main + '/res/' + path);
}
const manifestPath = main + '/AndroidManifest.xml';
let manifest = read(manifestPath);
if (!manifest.includes('DownloadNotificationService')) {
  manifest = manifest.replace('<application', ['ACCESS_NETWORK_STATE','REQUEST_INSTALL_PACKAGES','UPDATE_PACKAGES_WITHOUT_USER_ACTION','POST_NOTIFICATIONS','FOREGROUND_SERVICE','FOREGROUND_SERVICE_DATA_SYNC','WAKE_LOCK'].map(p => '<uses-permission android:name="android.permission.'+p+'" />').join('\n    ')+'\n    <application')
    .replace('android:launchMode="singleTask"', 'android:supportsPictureInPicture="true" android:launchMode="singleTask"')
    .replace('</application>', `<service android:name=".DownloadNotificationService" android:exported="false" android:foregroundServiceType="dataSync"/>
        <receiver android:name=".UpdateInstalledReceiver" android:exported="false">
            <intent-filter><action android:name="android.intent.action.MY_PACKAGE_REPLACED"/></intent-filter>
        </receiver>
    </application>`);
  put(manifestPath, manifest);
} else if (!manifest.includes('UPDATE_PACKAGES_WITHOUT_USER_ACTION')) {
  manifest = manifest.replace(
    '<uses-permission android:name="android.permission.REQUEST_INSTALL_PACKAGES" />',
    '<uses-permission android:name="android.permission.REQUEST_INSTALL_PACKAGES" />\n    <uses-permission android:name="android.permission.UPDATE_PACKAGES_WITHOUT_USER_ACTION" />'
  );
  put(manifestPath, manifest);
}
const gradle = app + '/build.gradle.kts';
const build = read(gradle);
if (!build.includes('com.squareup.okhttp3')) put(gradle, build
  .replace('dependencies {','dependencies {\n    implementation("com.squareup.okhttp3:okhttp:4.12.0")'));
mkdirSync(app+'/src/debug/res/values',{recursive:true});
put(app+'/src/debug/res/values/strings.xml','<resources><string name="app_name">Yorumi Audit</string><string name="main_activity_title">Yorumi Audit</string></resources>');


mkdirSync(main + '/assets', {recursive:true});
copyFileSync('src-tauri/mobile/legacy.html', main + '/assets/legacy.html');
