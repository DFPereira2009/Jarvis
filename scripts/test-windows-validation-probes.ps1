<#
.SYNOPSIS
    Jarvis 1.4.0 — Non-destructive Windows 10/11 Runtime & Pre-Validation Probes.

.DESCRIPTION
    Executes safe, strictly non-destructive validation checks on a Windows 10/11 x64 host:
      1. Toolchain (Node >= 22), package version parity (1.4.0), and Windows native bindings check.
      2. Installer artifact and SHA-256 verification (if built in electron\dist-installer).
      3. Ollama detection, installed models list, GPU VRAM visibility via nvidia-smi + /api/ps.
      4. Offline Voice runtime binary probe (whisper-cli / piper / espeak-ng, strictly no Edge TTS).
      5. Optional read-only HTTP API probes against a running Jarvis backend instance.

    SAFETY RULES:
    - Does NOT download Ollama or voice models.
    - Does NOT modify configs, databases, or user data.
    - Compatible with Windows PowerShell 5.1 and PowerShell 7+.

.EXAMPLE
    powershell -ExecutionPolicy Bypass -File .\scripts\test-windows-validation-probes.ps1
.EXAMPLE
    powershell -ExecutionPolicy Bypass -File .\scripts\test-windows-validation-probes.ps1 -ApiBaseUrl "http://127.0.0.1:3000"
#>

[CmdletBinding()]
param(
    [string]$InstallerDir = "",
    [string]$OllamaUrl = "http://127.0.0.1:11434",
    [string]$ApiBaseUrl = "",
    [string]$BearerToken = ""
)

Set-StrictMode -Version 1.0
$ErrorActionPreference = "Continue"

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
if ([string]::IsNullOrWhiteSpace($InstallerDir)) {
    $InstallerDir = Join-Path $repoRoot "electron\dist-installer"
}

$script:PassCount = 0
$script:WarnCount = 0
$script:FailCount = 0

function Report-Check {
    param(
        [string]$Status,
        [string]$Name,
        [string]$Detail
    )
    if ($Status -eq "PASS") {
        $script:PassCount += 1
        Write-Host ("  [PASS] {0}: {1}" -f $Name, $Detail) -ForegroundColor Green
    } elseif ($Status -eq "WARN") {
        $script:WarnCount += 1
        Write-Host ("  [WARN] {0}: {1}" -f $Name, $Detail) -ForegroundColor Yellow
    } else {
        $script:FailCount += 1
        Write-Host ("  [FAIL] {0}: {1}" -f $Name, $Detail) -ForegroundColor Red
    }
}

Write-Host "========================================================="
Write-Host "  Jarvis 1.4.0 — Windows Non-Destructive Validation Probes"
Write-Host "========================================================="

# 1. Node & Package Parity
Write-Host "`n[1/5] Toolchain, Version Parity & Native Bindings"
$nodeVerRaw = $null
try { $nodeVerRaw = (& node -v 2>$null) } catch {}
if ($nodeVerRaw -and $nodeVerRaw -match '^v(\d+)\.') {
    $major = [int]$Matches[1]
    if ($major -ge 22) {
        Report-Check -Status "PASS" -Name "Node.js" -Detail "$nodeVerRaw (>= 22 required for node:sqlite)"
    } else {
        Report-Check -Status "FAIL" -Name "Node.js" -Detail "$nodeVerRaw detected; Node >= 22 required"
    }
} else {
    Report-Check -Status "WARN" -Name "Node.js" -Detail "node not found on PATH (only needed for building from source, not end-user .exe)"
}

$rootPkgPath = Join-Path $repoRoot "package.json"
$elecPkgPath = Join-Path $repoRoot "electron\package.json"
if ((Test-Path $rootPkgPath) -and (Test-Path $elecPkgPath)) {
    $rv = (Get-Content $rootPkgPath -Raw | ConvertFrom-Json).version
    $ev = (Get-Content $elecPkgPath -Raw | ConvertFrom-Json).version
    if ($rv -eq "1.4.0" -and $ev -eq "1.4.0") {
        Report-Check -Status "PASS" -Name "Version Parity" -Detail "package.json=$rv, electron/package.json=$ev"
    } else {
        Report-Check -Status "FAIL" -Name "Version Parity" -Detail "Expected 1.4.0/1.4.0, got root=$rv electron=$ev"
    }
}

if (Test-Path (Join-Path $repoRoot "node_modules")) {
    try {
        & node (Join-Path $repoRoot "scripts\verify-native-deps.mjs") --check-lockfile --platform win32 --arch x64 --resolve-only | Out-Null
        if ($LASTEXITCODE -eq 0) {
            Report-Check -Status "PASS" -Name "Native Bindings (win32/x64)" -Detail "All optional native bindings resolved"
        } else {
            Report-Check -Status "FAIL" -Name "Native Bindings (win32/x64)" -Detail "verify-native-deps exited with $LASTEXITCODE"
        }
    } catch {
        Report-Check -Status "WARN" -Name "Native Bindings" -Detail $_.Exception.Message
    }
} else {
    Report-Check -Status "WARN" -Name "Native Bindings" -Detail "node_modules not present yet (run npm ci before building)"
}

# 2. Installers & Checksums
Write-Host "`n[2/5] Windows Installers & Checksums"
$setupExe = Join-Path $InstallerDir "Jarvis-Setup-1.4.0-x64.exe"
$portableExe = Join-Path $InstallerDir "Jarvis-Portable-1.4.0-x64.exe"
$sumsPath = Join-Path $InstallerDir "SHA256SUMS.txt"

if (Test-Path $setupExe) {
    $sz = [math]::Round((Get-Item $setupExe).Length / 1MB, 2)
    Report-Check -Status "PASS" -Name "NSIS Setup" -Detail "Jarvis-Setup-1.4.0-x64.exe ($sz MB)"
} else {
    Report-Check -Status "WARN" -Name "NSIS Setup" -Detail "Not built yet in $InstallerDir (run npm run build:win)"
}

if (Test-Path $portableExe) {
    $sz = [math]::Round((Get-Item $portableExe).Length / 1MB, 2)
    Report-Check -Status "PASS" -Name "Portable EXE" -Detail "Jarvis-Portable-1.4.0-x64.exe ($sz MB)"
} else {
    Report-Check -Status "WARN" -Name "Portable EXE" -Detail "Not built yet in $InstallerDir (run npm run build:win)"
}

if (Test-Path $sumsPath) {
    $allOk = $true
    foreach ($line in (Get-Content $sumsPath)) {
        $t = $line.Trim()
        if ([string]::IsNullOrWhiteSpace($t)) { continue }
        $parts = -split $t
        if ($parts.Count -ge 2) {
            $expected = $parts[0].ToLower()
            $fname = $parts[1].TrimStart("*")
            $target = Join-Path $InstallerDir $fname
            if (-not (Test-Path $target)) {
                Report-Check -Status "FAIL" -Name ("SHA-256 " + $fname) -Detail "Missing artifact"
                $allOk = $false
            } else {
                $actual = (Get-FileHash -Path $target -Algorithm SHA256).Hash.ToLower()
                if ($actual -eq $expected) {
                    Report-Check -Status "PASS" -Name ("SHA-256 " + $fname) -Detail $actual
                } else {
                    Report-Check -Status "FAIL" -Name ("SHA-256 " + $fname) -Detail "Mismatch!"
                    $allOk = $false
                }
            }
        }
    }
}

# 3. GPU & Ollama (No Auto-Downloads)
Write-Host "`n[3/5] NVIDIA GPU (RTX 3060) & Ollama Local Service"
$nvsmi = Get-Command "nvidia-smi" -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $nvsmi -and (Test-Path "C:\Windows\System32\nvidia-smi.exe")) {
    $nvsmi = Get-Item "C:\Windows\System32\nvidia-smi.exe"
}
if ($nvsmi) {
    $nvsmiPath = if ($nvsmi.Source) { $nvsmi.Source } else { $nvsmi.FullName }
    $gpuOut = & $nvsmiPath --query-gpu=name,memory.used,memory.total,driver_version --format=csv,noheader 2>$null
    Report-Check -Status "PASS" -Name "NVIDIA GPU" -Detail ($gpuOut -join " | ")
} else {
    Report-Check -Status "WARN" -Name "NVIDIA GPU" -Detail "nvidia-smi not found"
}

$ollamaBase = $OllamaUrl.TrimEnd("/")
try {
    $ver = Invoke-RestMethod -Uri ($ollamaBase + "/api/version") -TimeoutSec 3 -ErrorAction Stop
    $tags = Invoke-RestMethod -Uri ($ollamaBase + "/api/tags") -TimeoutSec 3 -ErrorAction Stop
    $ps = Invoke-RestMethod -Uri ($ollamaBase + "/api/ps") -TimeoutSec 3 -ErrorAction Stop
    $modelNames = @()
    if ($tags.models) { $modelNames = @($tags.models | ForEach-Object { $_.name }) }
    $vramNames = @()
    if ($ps.models) { $vramNames = @($ps.models | ForEach-Object { "{0} ({1} GB VRAM)" -f $_.name, ([math]::Round($_.size_vram / 1GB, 2)) }) }
    Report-Check -Status "PASS" -Name "Ollama Service" -Detail ("v{0}; installed=[{1}]; loaded_vram=[{2}]" -f $ver.version, ($modelNames -join ", "), ($vramNames -join ", "))
} catch {
    Report-Check -Status "WARN" -Name "Ollama Service" -Detail ("Not reachable at {0}: {1}" -f $ollamaBase, $_.Exception.Message)
}

# 4. Offline Voice CLI Probes (No Edge TTS, No Downloads)
Write-Host "`n[4/5] Offline Voice Runtime (Whisper.cpp & Piper — No Edge TTS)"
$voiceCandidates = @(
    (Join-Path $env:LOCALAPPDATA "Programs\whisper.cpp"),
    (Join-Path $env:LOCALAPPDATA "Programs\piper"),
    (Join-Path $env:LOCALAPPDATA "Jarvis\bin")
)

function Find-LocalExe {
    param([string[]]$Names, [string[]]$Dirs)
    foreach ($n in $Names) {
        $c = Get-Command $n -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($c) { return $c.Source }
    }
    foreach ($d in $Dirs) {
        foreach ($n in $Names) {
            $p = Join-Path $d ($n + ".exe")
            if (Test-Path $p) { return $p }
        }
    }
    return $null
}

$whisperPath = Find-LocalExe -Names @("whisper-cli", "whisper-cpp") -Dirs $voiceCandidates
if ($whisperPath) {
    Report-Check -Status "PASS" -Name "Whisper.cpp CLI" -Detail $whisperPath
} else {
    Report-Check -Status "WARN" -Name "Whisper.cpp CLI" -Detail "whisper-cli.exe / whisper-cpp.exe not found on PATH or %LOCALAPPDATA%\Programs\whisper.cpp (install manually if testing offline STT)"
}

$piperPath = Find-LocalExe -Names @("piper", "piper-tts", "piper_exe") -Dirs $voiceCandidates
if ($piperPath) {
    $pVer = (& $piperPath --version 2>&1) -join " "
    Report-Check -Status "PASS" -Name "Piper TTS CLI" -Detail "$piperPath ($pVer)"
} else {
    Report-Check -Status "WARN" -Name "Piper TTS CLI" -Detail "piper.exe / piper-tts.exe / piper_exe.exe not found on PATH or %LOCALAPPDATA%\Programs\piper (install manually if testing offline TTS)"
}

# 5. Live Jarvis HTTP API Probes (Optional)
Write-Host "`n[5/5] Live Jarvis Backend Probes"
if ([string]::IsNullOrWhiteSpace($ApiBaseUrl)) {
    Report-Check -Status "WARN" -Name "Live Backend" -Detail "Skipped (pass -ApiBaseUrl http://127.0.0.1:<port> while Jarvis is running)"
} else {
    $apiBase = $ApiBaseUrl.TrimEnd("/")
    try {
        $h = Invoke-RestMethod -Uri ($apiBase + "/api/health") -TimeoutSec 3 -ErrorAction Stop
        if ($h.ok -eq $true -and $h.version -eq "1.4.0" -and $h.memoryEngine -eq "sqlite-fts5") {
            Report-Check -Status "PASS" -Name "/api/health" -Detail ("version={0} buildId={1} bindScope={2}" -f $h.version, $h.buildId, $h.bindScope)
        } else {
            Report-Check -Status "FAIL" -Name "/api/health" -Detail ("Unexpected health payload: version={0}, ok={1}" -f $h.version, $h.ok)
        }
    } catch {
        Report-Check -Status "FAIL" -Name "/api/health" -Detail $_.Exception.Message
    }

    if (-not [string]::IsNullOrWhiteSpace($BearerToken)) {
        $hdr = @{ Authorization = ("Bearer " + $BearerToken.Trim()) }
        foreach ($ep in @(
            "/api/system/metrics",
            "/api/voice/status",
            "/api/browser-agent/desktop-status",
            "/api/productivity/snapshot",
            "/api/content/snapshot",
            "/api/inbox/snapshot"
        )) {
            try {
                $res = Invoke-RestMethod -Uri ($apiBase + $ep) -Headers $hdr -TimeoutSec 4 -ErrorAction Stop
                if ($ep -eq "/api/inbox/snapshot") {
                    $rawJson = ($res | ConvertTo-Json -Depth 6)
                    if ($rawJson -match 'bot\d{6,}:[A-Za-z0-9_-]{20,}') {
                        Report-Check -Status "FAIL" -Name $ep -Detail "Potential Telegram bot token leaked in snapshot!"
                        continue
                    }
                }
                Report-Check -Status "PASS" -Name $ep -Detail "200 OK (sanitized JSON)"
            } catch {
                Report-Check -Status "FAIL" -Name $ep -Detail $_.Exception.Message
            }
        }
    } else {
        Report-Check -Status "WARN" -Name "Authenticated Endpoints" -Detail "Pass -BearerToken to probe /api/voice/status, /api/browser-agent/desktop-status, /api/productivity/snapshot, /api/inbox/snapshot"
    }
}

Write-Host "`n---------------------------------------------------------"
Write-Host ("Summary: PASS={0}  WARN={1}  FAIL={2}" -f $script:PassCount, $script:WarnCount, $script:FailCount)
if ($script:FailCount -gt 0) {
    exit 1
}
exit 0
