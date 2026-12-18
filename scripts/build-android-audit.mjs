import './prepare-tauri-android.mjs';
import {spawnSync} from 'node:child_process';
import {copyFileSync, mkdirSync, existsSync, lstatSync} from 'node:fs';
import {resolve} from 'node:path';

const cli = resolve('node_modules/@tauri-apps/cli/tauri.js');
const build = spawnSync(process.execPath, [cli, 'android','build','--debug','--apk','--target','aarch64'], {encoding:'utf8',maxBuffer:32*1024*1024});
process.stdout.write(build.stdout || '');
if (!build.status && !build.error) process.exit(0);
const output = (build.stderr || '') + (build.stdout || '');
if (process.platform !== 'win32' || !output.includes('SeCreateSymbolicLinkPrivilege') || !output.includes('libyorumi_lib.so')) {
    console.error(build.error || build.stderr);
    process.exit(1);
}
// Windows without Developer Mode can package the same freshly compiled Rust library by copy.
const cwd = resolve('src-tauri/gen/android');
const dest = cwd+'/app/src/main/jniLibs/arm64-v8a';
const lib = dest+'/libyorumi_lib.so';
mkdirSync(dest, {recursive:true});
if (existsSync(lib) && lstatSync(lib).isSymbolicLink()) throw Error('Refusing to overwrite symlink');
copyFileSync(resolve(process.env.CARGO_TARGET_DIR || 'target','aarch64-linux-android/debug/libyorumi_lib.so'), lib);
const strip = resolve(process.env.NDK_HOME,'toolchains/llvm/prebuilt/windows-x86_64/bin/llvm-strip.exe');
if (spawnSync(strip,['--strip-debug',lib]).status !== 0) throw Error('Unable to strip package copy');
const result = spawnSync('gradlew.bat',['assembleArm64Debug','-x','rustBuildArm64Debug','--max-workers=2'],{cwd,stdio:'inherit',shell:true});
process.exit(result.status ?? 1);
