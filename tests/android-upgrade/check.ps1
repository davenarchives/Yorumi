# Run from the repository root with an empty, offline Android 14 emulator.
# Uses an already signed pair of app APKs. Never run on a user's device.
#Requires -Version 7.3
[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidatePattern('^emulator-\d+$')][string]$Serial,
    [Parameter(Mandatory)][string]$OldApk,
    [Parameter(Mandatory)][string]$NewApk,
    [Parameter(Mandatory)][string]$KeyStore,
    [Parameter(Mandatory)][string]$KeyAlias,
    [string]$BuildToolsVersion = '36.0.0'
)
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$sdk = $env:ANDROID_HOME
$bt = "$sdk/build-tools/$BuildToolsVersion"
$dir = Join-Path ([IO.Path]::GetTempPath()) ('yorumi-fixture-' + [guid]::NewGuid())
$src = $PSScriptRoot
$jar = "$sdk/platforms/android-34/android.jar"
function Get-YorumiSigner([string]$Path) {
    $digest = (& "$bt/apksigner.bat" verify --print-certs $Path | Select-String '^Signer #1 certificate SHA-256 digest:').Line
    if (!$digest) { throw "Could not verify $Path" }
    return $digest
}
function Invoke-YorumiFixture([string]$Mode) {
    adb -s $Serial shell am force-stop com.yorumi.app
    $result = adb -s $Serial shell am instrument -w -r -e mode $Mode com.yorumi.upgradecheck/.Check
    $result
    if (!($result -match "PASS $Mode ") -or !($result -match '^INSTRUMENTATION_CODE: -1')) { throw "Failed $Mode" }
}

if ((adb -s $Serial shell getprop ro.boot.qemu).Trim() -ne '1') { throw 'Requires an emulator' }
if (adb -s $Serial shell pm list packages | Select-String '^package:com.yorumi.(app|upgradecheck)$') { throw 'Use a fresh emulator' }
if (!$env:KEYSTORE_PASSWORD -or !$env:KEY_PASSWORD) { throw 'Missing signing environment variables' }
$signer = Get-YorumiSigner $OldApk
if ($signer -ne (Get-YorumiSigner $NewApk)) { throw 'App signing certificates differ' }
foreach ($path in @($OldApk,$NewApk)) {
    $info = (& "$bt/aapt.exe" dump badging $path)[0]
    if (!$info.StartsWith("package: name='com.yorumi.app' ")) { throw 'Unexpected package' }
}
New-Item -ItemType Directory -Force "$dir/classes","$dir/assets/Anime/upgrade","$dir/assets/Manga/upgrade/c1","$dir/assets/LightNovels/upgrade" |Out-Null;
ffmpeg -loglevel error -y -f lavfi -i color=c=teal:s=160x120:d=2 -vcodec libx264 -pix_fmt yuv420p -movflags +faststart "$dir/assets/Anime/upgrade/1.mp4"
ffmpeg -loglevel error -y -f lavfi -i color=c=red:s=96x120 -frames:v 1 "$dir/assets/Manga/upgrade/c1/001.png"
Set-Content -LiteralPath "$dir/assets/LightNovels/upgrade/1.html" -Value '<p>Saved novel chapter</p>' -Encoding utf8 -NoNewline
Copy-Item -LiteralPath "$src/fixture.js" -Destination "$dir/assets/fixture.js"
javac --release 8 -classpath $jar -d "$dir/classes" "$src/Check.java"
jar cf "$dir/classes.jar" -C "$dir/classes" .
& "$bt/d8.bat" --min-api 24 --lib $jar --output $dir "$dir/classes.jar"
& "$bt/aapt2.exe" link -I $jar --manifest "$src/AndroidManifest.xml" -o "$dir/base.apk"
jar uf "$dir/base.apk" -C $dir classes.dex -C $dir assets
& "$bt/zipalign.exe" -f 4 "$dir/base.apk" "$dir/aligned.apk"

try {
    & "$bt/apksigner.bat" sign --ks $KeyStore --ks-key-alias $KeyAlias --ks-pass env:KEYSTORE_PASSWORD --key-pass env:KEY_PASSWORD --out "$dir/instrument.apk" "$dir/aligned.apk"
    if ($signer -ne (Get-YorumiSigner "$dir/instrument.apk")) { throw 'Instrumentation signing certificate differs' }
    adb -s $Serial shell svc wifi disable
    adb -s $Serial shell svc data disable
    adb -s $Serial shell input keyevent 82
    adb -s $Serial install --no-incremental $OldApk
    adb -s $Serial install --no-incremental "$dir/instrument.apk"
    $installed = $true
    Invoke-YorumiFixture seed
    Invoke-YorumiFixture baseline
    adb -s $Serial install --no-incremental -r $NewApk
    Invoke-YorumiFixture verify
    Invoke-YorumiFixture verify
} finally {
    foreach ($file in @("$dir/instrument.apk","$dir/instrument.apk.idsig")) {
        if (Test-Path -LiteralPath $file) { Remove-Item -LiteralPath $file }
    }
    if ($installed) { adb -s $Serial uninstall com.yorumi.upgradecheck }
}
