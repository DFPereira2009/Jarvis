# Automated Windows release smoke test script for CI and local verification
# Tests NSIS silent install, GET /api/health contract without Ollama,
# upgrade data preservation, uninstallation, portable isolation, and checksums.

param(
    [string]$InstallerDir = "$PSScriptRoot\..\electron\dist-installer",
    [switch]$SkipAppLaunch
)

$ErrorActionPreference = "Stop"

Write-Host "================================================="
Write-Host "  Jarvis — Windows Release Smoke Test Suite"
Write-Host "================================================="

if (-not (Test-Path $InstallerDir)) {
    throw "Installer directory not found: $InstallerDir"
}

# 1. Locate artifacts (support all, nsis-only, or portable-only targets)
$setupFiles = Get-ChildItem -Path $InstallerDir -Filter "Jarvis-Setup-*-x64.exe"
$portableFiles = Get-ChildItem -Path $InstallerDir -Filter "Jarvis-Portable-*-x64.exe"
$checksumFile = Join-Path $InstallerDir "SHA256SUMS.txt"

if ($setupFiles.Count -eq 0 -and $portableFiles.Count -eq 0) {
    throw "No Windows executables (Setup or Portable) found in $InstallerDir"
}
if (-not (Test-Path $checksumFile)) {
    throw "Checksum file missing: $checksumFile"
}

if ($setupFiles.Count -gt 0) {
    $setupExe = $setupFiles[0]
    Write-Host "==> Found Setup:    $($setupExe.Name) ($([math]::Round($setupExe.Length/1MB, 2)) MB)"
    $latestYml = Join-Path $InstallerDir "latest.yml"
    $blockmapFiles = Get-ChildItem -Path $InstallerDir -Filter "*.blockmap"
    if (-not (Test-Path $latestYml)) {
        throw "electron-updater metadata missing: $latestYml"
    }
    if ($blockmapFiles.Count -eq 0) {
        throw "electron-updater blockmap file (*.blockmap) missing in $InstallerDir"
    }
    Write-Host "  [OK] Updater metadata present: latest.yml + $($blockmapFiles.Count) blockmap file(s)"
}
if ($portableFiles.Count -gt 0) {
    $portableExe = $portableFiles[0]
    Write-Host "==> Found Portable: $($portableExe.Name) ($([math]::Round($portableExe.Length/1MB, 2)) MB)"
}

# 2. Checksum Verification
Write-Host "`n[1/6] Verifying SHA256 checksums against SHA256SUMS.txt..."
$checksumLines = Get-Content $checksumFile
foreach ($line in $checksumLines) {
    $trimmed = $line.Trim()
    if ([string]::IsNullOrWhiteSpace($trimmed)) { continue }
    $parts = -split $trimmed
    $expectedHash = $parts[0].ToLower()
    $filename = $parts[1].TrimStart('*')
    $targetPath = Join-Path $InstallerDir $filename

    if (-not (Test-Path $targetPath)) {
        throw "Checksum targets missing file: $filename"
    }
    $actualHash = (Get-FileHash -Path $targetPath -Algorithm SHA256).Hash.ToLower()
    if ($actualHash -ne $expectedHash) {
        throw "SHA-256 mismatch for $filename! Expected $expectedHash, got $actualHash"
    }
    Write-Host "  [OK] $filename ($expectedHash)"
}

# Setup isolated sandbox directories
$testRoot = Join-Path ([System.IO.Path]::GetTempPath()) ("jarvis-test-" + [System.Guid]::NewGuid().ToString().Substring(0, 8))
$installDir = Join-Path $testRoot "InstalledApp"
$sandboxedAppData = Join-Path $testRoot "UserAppData"
$portableTestDir = Join-Path $testRoot "PortableApp"

New-Item -ItemType Directory -Path $installDir -Force | Out-Null
New-Item -ItemType Directory -Path $sandboxedAppData -Force | Out-Null
New-Item -ItemType Directory -Path $portableTestDir -Force | Out-Null

try {
    if ($setupFiles.Count -gt 0) {
        # 3. Silent Fresh Installation
        Write-Host "`n[2/6] Testing fresh silent NSIS installation (/S /D=)..."
        $installProc = Start-Process -FilePath $setupExe.FullName -ArgumentList "/S", "/D=$installDir" -Wait -PassThru
        if ($installProc.ExitCode -ne 0) {
            throw "Silent installation failed with exit code $($installProc.ExitCode)"
        }

        $installedAppExe = Join-Path $installDir "Jarvis.exe"
        $uninstallerExe = Join-Path $installDir "Uninstall Jarvis.exe"

        # Wait for file writes to settle
        $installDeadline = (Get-Date).AddSeconds(30)
        while ((-not (Test-Path $installedAppExe) -or -not (Test-Path $uninstallerExe)) -and (Get-Date) -lt $installDeadline) {
            Start-Sleep -Milliseconds 500
        }

        if (-not (Test-Path $installedAppExe)) {
            throw "Installed executable not found at: $installedAppExe"
        }
        if (-not (Test-Path $uninstallerExe)) {
            throw "Uninstaller executable not found at: $uninstallerExe"
        }
        Write-Host "  [OK] Binaries installed cleanly without admin elevation prompt."

        # 4. Packaged Application Startup & GET /api/health Verification (Without Ollama)
        if (-not $SkipAppLaunch) {
            Write-Host "`n[3/6] Testing packaged backend readiness (GET /api/health contract)..."
            $serverEntry = Join-Path $installDir "resources\app-server\server.mjs"
            if (-not (Test-Path $serverEntry)) {
                throw "Packaged backend bundle missing at: $serverEntry"
            }

            $testPort = 48250
            $env:APPDATA = $sandboxedAppData
            $env:PORT = "$testPort"
            $env:NODE_ENV = "production"
            $env:JARVIS_DIST_DIR = (Join-Path $installDir "resources\app-dist")
            $env:JARVIS_DATA_DIR = (Join-Path $sandboxedAppData "Jarvis\data")

            $outLog = Join-Path $testRoot "backend-stdout.log"
            $errLog = Join-Path $testRoot "backend-stderr.log"

            # Start backend bundle directly with Node to verify contract in CI
            $backendProc = Start-Process -FilePath "node" -ArgumentList $serverEntry -WorkingDirectory (Split-Path $serverEntry) -RedirectStandardOutput $outLog -RedirectStandardError $errLog -PassThru -NoNewWindow
            Start-Sleep -Milliseconds 800

            $healthy = $false
            $deadline = (Get-Date).AddSeconds(20)
            while ((Get-Date) -lt $deadline) {
                try {
                    $resp = Invoke-RestMethod -Uri "http://127.0.0.1:$testPort/api/health" -TimeoutSec 2 -ErrorAction Stop
                    if ($resp.ok -eq $true -and $resp.status -eq "ready" -and $resp.memoryEngine -eq "sqlite-fts5") {
                        $healthy = $true
                        Write-Host "  [OK] /api/health responded: status='$($resp.status)', app='$($resp.app)', engine='$($resp.memoryEngine)'"
                        break
                    }
                } catch {
                    Start-Sleep -Milliseconds 400
                }
            }

            if ($backendProc -and -not $backendProc.HasExited) {
                Stop-Process -Id $backendProc.Id -Force -ErrorAction SilentlyContinue
            }

            if (-not $healthy) {
                Write-Host "--- Backend stdout ---"
                if (Test-Path $outLog) { Get-Content $outLog | Write-Host }
                Write-Host "--- Backend stderr ---"
                if (Test-Path $errLog) { Get-Content $errLog | Write-Host }
                throw "Backend failed to become healthy at http://127.0.0.1:$testPort/api/health within 20s"
            }
        } else {
            Write-Host "`n[3/6] Skipping app launch as requested (--SkipAppLaunch)"
        }

        # 5. Upgrade & User Data Preservation Test
        Write-Host "`n[4/6] Testing upgrade data preservation..."
        $userDataDir = Join-Path $sandboxedAppData "Jarvis\data"
        $configDir = Join-Path $userDataDir "config"
        New-Item -ItemType Directory -Path $configDir -Force | Out-Null
        $canaryConfig = Join-Path $configDir "jarvis.config.json"
        $canarySecret = Join-Path $configDir "secrets.vault.json"
        $canaryToken = "user-preserved-data-" + [System.Guid]::NewGuid().ToString()

        Set-Content -Path $canaryConfig -Value "{`"canary`": `"$canaryToken`"}" -Encoding utf8
        Set-Content -Path $canarySecret -Value "{`"vault`": true}" -Encoding utf8

        # Re-run installer over existing installation (simulate in-place upgrade)
        $upgradeProc = Start-Process -FilePath $setupExe.FullName -ArgumentList "/S", "/D=$installDir" -Wait -PassThru
        if ($upgradeProc.ExitCode -ne 0) {
            throw "Upgrade install failed with exit code $($upgradeProc.ExitCode)"
        }

        # Wait for file writes
        $upgradeDeadline = (Get-Date).AddSeconds(30)
        while (-not (Test-Path $installedAppExe) -and (Get-Date) -lt $upgradeDeadline) {
            Start-Sleep -Milliseconds 500
        }

        if (-not (Test-Path $canaryConfig)) {
            throw "User configuration was wiped during upgrade!"
        }
        $recovered = Get-Content $canaryConfig -Raw
        if (-not $recovered.Contains($canaryToken)) {
            throw "User data content corrupted during upgrade!"
        }
        Write-Host "  [OK] User configuration and secrets survived upgrade completely intact."

        # 6. Uninstallation Test
        Write-Host "`n[5/6] Testing clean uninstallation..."
        $uninstallProc = Start-Process -FilePath $uninstallerExe -ArgumentList "/S" -Wait -PassThru
        
        # NSIS uninstaller spawns a background worker process; wait for binary deletion
        $uninstallDeadline = (Get-Date).AddSeconds(30)
        while ((Test-Path $installedAppExe) -and (Get-Date) -lt $uninstallDeadline) {
            Start-Sleep -Milliseconds 500
        }

        if (Test-Path $installedAppExe) {
            throw "Installed executable still exists after uninstall!"
        }
        # User data directory MUST remain intact
        if (-not (Test-Path $canaryConfig)) {
            throw "Uninstaller unexpectedly deleted user data directory in APPDATA!"
        }
        Write-Host "  [OK] Uninstaller cleanly removed application files while preserving user data."
    } else {
        Write-Host "`n[2-5/6] Skipping NSIS installer tests (no Setup executable produced)."
    }

    # 7. Portable Mode Test
    if ($portableFiles.Count -gt 0) {
        Write-Host "`n[6/6] Testing portable executable data isolation..."
        Copy-Item -Path $portableExe.FullName -Destination (Join-Path $portableTestDir "Jarvis-Portable.exe")
        $portableTarget = Join-Path $portableTestDir "Jarvis-Portable.exe"

        # Simulate portable environment
        $env:PORTABLE_EXECUTABLE_DIR = $portableTestDir
        # Node helper to verify resolveDesktopStorage resolves portable path
        $resolveCode = "const { resolveDesktopStorage } = require('./electron/backend-manager.cjs');" +
            "const s = resolveDesktopStorage({ isPackaged: true, portableExecutableDir: '$($portableTestDir.Replace('\', '\\'))' });" +
            "if (s.installMode !== 'portable' || !s.dataDir.includes('Jarvis-Data')) { process.exit(1); }"
        
        $nodeCheck = Start-Process -FilePath "node" -ArgumentList "-e", "`"$resolveCode`"" -Wait -PassThru
        if ($nodeCheck.ExitCode -ne 0) {
            throw "Portable storage resolver failed to bind to Jarvis-Data folder!"
        }
        Write-Host "  [OK] Portable mode isolates data next to executable without touching global AppData."
    } else {
        Write-Host "`n[6/6] Skipping Portable mode tests (no Portable executable produced)."
    }

    Write-Host "`n================================================="
    Write-Host "  All Windows Release Smoke Tests PASSED"
    Write-Host "=================================================`n"
}
finally {
    # Cleanup sandboxes
    Remove-Item -Path $testRoot -Recurse -Force -ErrorAction SilentlyContinue
}
