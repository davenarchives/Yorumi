use futures_util::StreamExt;
use serde::Serialize;
use std::path::PathBuf;
use tauri::Emitter;
use tokio::io::AsyncWriteExt;

#[derive(Debug, Clone, Serialize)]
pub struct UpdateDownloadProgress {
    pub downloaded: u64,
    pub total: u64,
    pub percent: u8,
}

#[derive(Debug, Clone, Serialize)]
pub struct UpdateInstallOutcome {
    pub restarting: bool,
}

fn is_allowed_update_url(url: &str) -> bool {
    url.starts_with("https://github.com/davenarchives/Yorumi/")
        || url.starts_with("https://objects.githubusercontent.com/")
        || url.starts_with("https://release-assets.githubusercontent.com/")
}

fn sanitize_filename(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'))
        .collect();
    if cleaned.is_empty() {
        "Yorumi-Setup.exe".to_string()
    } else {
        cleaned
    }
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
fn shell_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "'\"'\"'"))
}

#[cfg(target_os = "macos")]
fn resolve_macos_app_bundle() -> Option<PathBuf> {
    let mut current = std::env::current_exe().ok()?;
    while let Some(parent) = current.parent() {
        if current.extension().and_then(|e| e.to_str()) == Some("app") {
            return Some(current);
        }
        current = parent.to_path_buf();
    }
    None
}

#[tauri::command]
pub async fn install_desktop_update(
    app: tauri::AppHandle,
    url: String,
    filename: String,
) -> Result<UpdateInstallOutcome, String> {
    if !is_allowed_update_url(&url) {
        return Err("Untrusted update download URL".to_string());
    }

    let safe_name = sanitize_filename(&filename);
    let update_dir: PathBuf = std::env::temp_dir().join("yorumi-updates");
    tokio::fs::create_dir_all(&update_dir)
        .await
        .map_err(|e| format!("Failed to prepare update directory: {e}"))?;
    let target_path = update_dir.join(&safe_name);
    let part_path = update_dir.join(format!("{safe_name}.part"));
    let _ = tokio::fs::remove_file(&part_path).await;

    let client = reqwest::Client::builder()
        .user_agent("Yorumi-Updater/1.0")
        .build()
        .map_err(|e| format!("Failed to build HTTP client: {e}"))?;

    let response = client
        .get(&url)
        .send()
        .await
        .map_err(|e| format!("Failed to download update: {e}"))?;

    if !response.status().is_success() {
        return Err(format!("Update server returned HTTP {}", response.status()));
    }

    let total = response.content_length().unwrap_or(0);
    let mut downloaded: u64 = 0;
    let mut last_percent: u8 = 0;

    let mut file = tokio::fs::File::create(&part_path)
        .await
        .map_err(|e| format!("Failed to create installer file: {e}"))?;

    let mut stream = response.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let bytes = chunk.map_err(|e| format!("Download interrupted: {e}"))?;
        file.write_all(&bytes)
            .await
            .map_err(|e| format!("Failed to write installer: {e}"))?;
        downloaded += bytes.len() as u64;

        let percent = if total > 0 {
            ((downloaded.saturating_mul(100)) / total).min(100) as u8
        } else {
            0
        };
        if percent != last_percent || (total > 0 && downloaded == total) {
            last_percent = percent;
            let _ = app.emit(
                "update-download-progress",
                UpdateDownloadProgress {
                    downloaded,
                    total,
                    percent,
                },
            );
        }
    }

    file.flush()
        .await
        .map_err(|e| format!("Failed to flush installer: {e}"))?;
    drop(file);

    if downloaded == 0 || (total > 0 && downloaded < total) {
        let _ = tokio::fs::remove_file(&part_path).await;
        return Err("Downloaded installer is incomplete. Please try again.".to_string());
    }

    let _ = tokio::fs::remove_file(&target_path).await;
    tokio::fs::rename(&part_path, &target_path)
        .await
        .map_err(|e| format!("Failed to finalize installer file: {e}"))?;

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        const DETACHED_PROCESS: u32 = 0x00000008;

        let current_pid = std::process::id();
        let current_exe = std::env::current_exe()
            .ok()
            .map(|p| p.to_string_lossy().to_string())
            .unwrap_or_default();
        let installer_str = target_path.to_string_lossy().to_string();
        let esc = |s: &str| s.replace('\'', "''");
        let lower = safe_name.to_lowercase();

        // Wait for this exact Yorumi process (and WebView2 file locks) to exit before
        // running the installer. If silent install fails (e.g. UAC/lock), fall back to
        // launching the interactive installer so the update never vanishes silently.
        let silent_block = if lower.ends_with(".msi") {
            format!(
                "$proc = Start-Process -FilePath 'msiexec.exe' -ArgumentList '/i','\"{}\"' ,'/passive' -Wait -PassThru; \
                 if (-not $proc -or $proc.ExitCode -ne 0) {{ \
                   Start-Process -FilePath 'msiexec.exe' -ArgumentList '/i','\"{}\"' ; \
                   exit \
                 }}",
                esc(&installer_str),
                esc(&installer_str),
            )
        } else {
            format!(
                "$proc = Start-Process -FilePath '{}' -ArgumentList '/S' -Wait -PassThru; \
                 if (-not $proc -or $proc.ExitCode -ne 0) {{ \
                   Start-Process -FilePath '{}'; \
                   exit \
                 }}",
                esc(&installer_str),
                esc(&installer_str),
            )
        };

        let relaunch_script = format!(
            "$ErrorActionPreference = 'SilentlyContinue'\r\n\
             $deadline = (Get-Date).AddSeconds(20)\r\n\
             while ((Get-Process -Id {pid} -ErrorAction SilentlyContinue) -and (Get-Date) -lt $deadline) {{\r\n\
               Start-Sleep -Milliseconds 250\r\n\
             }}\r\n\
             Start-Sleep -Milliseconds 1000\r\n\
             try {{\r\n\
               {silent_block}\r\n\
             }} catch {{\r\n\
               Start-Process -FilePath '{installer}'\r\n\
               exit\r\n\
             }}\r\n\
             Start-Sleep -Milliseconds 600\r\n\
             $exe = '{exe}'\r\n\
             if (-not $exe -or -not (Test-Path $exe)) {{\r\n\
               $candidates = @(\r\n\
                 (Join-Path $env:LOCALAPPDATA 'Yorumi\\Yorumi.exe'),\r\n\
                 (Join-Path $env:LOCALAPPDATA 'Programs\\Yorumi\\Yorumi.exe'),\r\n\
                 (Join-Path $env:ProgramFiles 'Yorumi\\Yorumi.exe')\r\n\
               )\r\n\
               $exe = $candidates | Where-Object {{ Test-Path $_ }} | Select-Object -First 1\r\n\
             }}\r\n\
             if ($exe -and (Test-Path $exe)) {{ Start-Process -FilePath $exe }}\r\n",
            pid = current_pid,
            silent_block = silent_block,
            installer = esc(&installer_str),
            exe = esc(&current_exe),
        );

        let script_path = update_dir.join("run-update.ps1");
        tokio::fs::write(&script_path, relaunch_script.as_bytes())
            .await
            .map_err(|e| format!("Failed to write updater helper script: {e}"))?;

        let launched = std::process::Command::new("powershell.exe")
            .args([
                "-NoProfile",
                "-NonInteractive",
                "-ExecutionPolicy",
                "Bypass",
                "-WindowStyle",
                "Hidden",
                "-File",
                &script_path.to_string_lossy(),
            ])
            .creation_flags(CREATE_NO_WINDOW | DETACHED_PROCESS)
            .spawn();

        if launched.is_err() {
            // Fallback: open the interactive installer directly if PowerShell cannot start
            std::process::Command::new(&target_path)
                .spawn()
                .map_err(|e| format!("Failed to launch installer: {e}"))?;
        }

        app.exit(0);
        return Ok(UpdateInstallOutcome { restarting: true });
    }

    #[cfg(target_os = "macos")]
    {
        use std::process::Stdio;
        let lower = safe_name.to_lowercase();
        if lower.ends_with(".dmg") {
            if let Some(app_bundle) = resolve_macos_app_bundle() {
                let pid = std::process::id();
                let dmg_str = target_path.to_string_lossy().to_string();
                let app_str = app_bundle.to_string_lossy().to_string();
                let mount_str = update_dir.join("dmg-mount").to_string_lossy().to_string();
                let script = format!(
                    "#!/bin/sh\n\
                     PID={pid}\n\
                     DMG={dmg}\n\
                     APP={app}\n\
                     MOUNT={mount}\n\
                     i=0\n\
                     while kill -0 \"$PID\" 2>/dev/null && [ \"$i\" -lt 80 ]; do\n\
                       sleep 0.25\n\
                       i=$((i + 1))\n\
                     done\n\
                     sleep 0.5\n\
                     PARENT=$(dirname \"$APP\")\n\
                     if [ ! -w \"$PARENT\" ]; then\n\
                       open \"$DMG\"\n\
                       exit 0\n\
                     fi\n\
                     rm -rf \"$MOUNT\"\n\
                     mkdir -p \"$MOUNT\"\n\
                     if ! hdiutil attach -nobrowse -readonly -mountpoint \"$MOUNT\" \"$DMG\" >/dev/null 2>&1; then\n\
                       open \"$DMG\"\n\
                       exit 0\n\
                     fi\n\
                     SRC=$(find \"$MOUNT\" -maxdepth 1 -name '*.app' | head -n 1)\n\
                     if [ -z \"$SRC\" ]; then\n\
                       hdiutil detach \"$MOUNT\" -quiet >/dev/null 2>&1 || true\n\
                       open \"$DMG\"\n\
                       exit 0\n\
                     fi\n\
                     STAGE=\"${{APP}}.yorumi-new\"\n\
                     BACKUP=\"${{APP}}.yorumi-bak\"\n\
                     rm -rf \"$STAGE\" \"$BACKUP\"\n\
                     if ditto \"$SRC\" \"$STAGE\" >/dev/null 2>&1; then\n\
                       xattr -dr com.apple.quarantine \"$STAGE\" >/dev/null 2>&1 || true\n\
                       if mv \"$APP\" \"$BACKUP\" && mv \"$STAGE\" \"$APP\"; then\n\
                         rm -rf \"$BACKUP\"\n\
                         hdiutil detach \"$MOUNT\" -quiet >/dev/null 2>&1 || true\n\
                         open -n \"$APP\"\n\
                         exit 0\n\
                       fi\n\
                       [ -d \"$BACKUP\" ] && [ ! -d \"$APP\" ] && mv \"$BACKUP\" \"$APP\" || true\n\
                     fi\n\
                     rm -rf \"$STAGE\"\n\
                     hdiutil detach \"$MOUNT\" -quiet >/dev/null 2>&1 || true\n\
                     open \"$DMG\"\n",
                    pid = pid,
                    dmg = shell_quote(&dmg_str),
                    app = shell_quote(&app_str),
                    mount = shell_quote(&mount_str),
                );
                let script_path = update_dir.join("run-update.sh");
                tokio::fs::write(&script_path, script.as_bytes())
                    .await
                    .map_err(|e| format!("Failed to write macOS updater script: {e}"))?;

                let launched = std::process::Command::new("/bin/sh")
                    .args([
                        "-c",
                        &format!("nohup /bin/sh {} >/dev/null 2>&1 &", shell_quote(&script_path.to_string_lossy())),
                    ])
                    .stdin(Stdio::null())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .spawn();

                if launched.is_ok() {
                    app.exit(0);
                    return Ok(UpdateInstallOutcome { restarting: true });
                }
            }
        }

        std::process::Command::new("open")
            .arg(&target_path)
            .spawn()
            .map_err(|e| format!("Failed to open DMG: {e}"))?;
        return Ok(UpdateInstallOutcome { restarting: false });
    }

    #[cfg(target_os = "linux")]
    {
        use std::process::Stdio;
        let lower = safe_name.to_lowercase();
        if lower.ends_with(".appimage") {
            if let Ok(appimage_path) = std::env::var("APPIMAGE") {
                if !appimage_path.trim().is_empty() {
                    let pid = std::process::id();
                    let downloaded_str = target_path.to_string_lossy().to_string();
                    let script = format!(
                        "#!/bin/sh\n\
                         PID={pid}\n\
                         SRC={src}\n\
                         DST={dst}\n\
                         i=0\n\
                         while kill -0 \"$PID\" 2>/dev/null && [ \"$i\" -lt 80 ]; do\n\
                           sleep 0.25\n\
                           i=$((i + 1))\n\
                         done\n\
                         sleep 0.5\n\
                         STAGE=\"${{DST}}.yorumi-new\"\n\
                         if cp -f \"$SRC\" \"$STAGE\" && chmod +x \"$STAGE\" && mv -f \"$STAGE\" \"$DST\"; then\n\
                           rm -f \"$SRC\"\n\
                           nohup \"$DST\" >/dev/null 2>&1 &\n\
                           exit 0\n\
                         fi\n\
                         rm -f \"$STAGE\"\n\
                         chmod +x \"$SRC\" 2>/dev/null || true\n\
                         nohup \"$SRC\" >/dev/null 2>&1 &\n",
                        pid = pid,
                        src = shell_quote(&downloaded_str),
                        dst = shell_quote(&appimage_path),
                    );
                    let script_path = update_dir.join("run-update.sh");
                    tokio::fs::write(&script_path, script.as_bytes())
                        .await
                        .map_err(|e| format!("Failed to write Linux updater script: {e}"))?;

                    let launched = std::process::Command::new("/bin/sh")
                        .args([
                            "-c",
                            &format!("nohup /bin/sh {} >/dev/null 2>&1 &", shell_quote(&script_path.to_string_lossy())),
                        ])
                        .stdin(Stdio::null())
                        .stdout(Stdio::null())
                        .stderr(Stdio::null())
                        .spawn();

                    if launched.is_ok() {
                        app.exit(0);
                        return Ok(UpdateInstallOutcome { restarting: true });
                    }
                }
            }
        }

        std::process::Command::new("xdg-open")
            .arg(&target_path)
            .spawn()
            .map_err(|e| format!("Failed to open update package: {e}"))?;
        return Ok(UpdateInstallOutcome { restarting: false });
    }

    #[allow(unreachable_code)]
    Ok(UpdateInstallOutcome { restarting: false })
}
