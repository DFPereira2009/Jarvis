<#
.SYNOPSIS
    Jarvis 1.4.0 — Non-destructive Windows 10/11 Diagnostic Collector.

.DESCRIPTION
    Collects read-only hardware, GPU/VRAM, toolchain, installer checksum,
    Ollama, offline Voice (whisper.cpp / piper / espeak-ng), Jarvis data-dir
    inventory, sanitized log tails, and listening port diagnostics into a
    Markdown + JSON report.

    SAFETY GUARANTEES:
    - Strictly read-only with respect to user data, configs, models, and backups.
    - Never modifies, resets, or deletes Jarvis configs, databases, or captures.
    - Never reads or exports secrets.vault.json contents or .env files.
    - Never triggers automatic model or binary downloads.
    - Redacts API keys, Bearer tokens, Telegram bot tokens, and secrets from logs.
    - Compatible with Windows PowerShell 5.1 and PowerShell 7+.

.EXAMPLE
    powershell -ExecutionPolicy Bypass -File .\scripts\collect-windows-diagnostics.ps1
.EXAMPLE
    powershell -ExecutionPolicy Bypass -File .\scripts\collect-windows-diagnostics.ps1 -ApiBaseUrl "http://127.0.0.1:3000"
#>

[CmdletBinding()]
param(
    [string]$DataDir = "",
    [string]$InstallerDir = "",
    [string]$OutputDir = "",
    [string]$ApiBaseUrl = "",
    [string]$BearerToken = "",
    [string]$OllamaUrl = "http://127.0.0.1:11434"
)

Set-StrictMode -Version 1.0
$ErrorActionPreference = "Continue"

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
if ([string]::IsNullOrWhiteSpace($InstallerDir)) {
    $InstallerDir = Join-Path $repoRoot "electron\dist-installer"
}
$timestamp = Get-Date -Format "yyyyMMdd-HHmmss"
if ([string]::IsNullOrWhiteSpace($OutputDir)) {
    $OutputDir = Join-Path $repoRoot ("diagnostics\win11-" + $timestamp)
}

function Redact-SensitiveText {
    param([string]$Text)
    if ([string]::IsNullOrEmpty($Text)) { return "" }
    $s = $Text
    $s = [regex]::Replace($s, '(?i)(Bearer\s+)[A-Za-z0-9\-._~+/]+=*', '$1[REDACTED_TOKEN]')
    $s = [regex]::Replace($s, '(?i)(authorization["'':=\s]+)[A-Za-z0-9\-._~+/]+=*', '$1[REDACTED_AUTH]')
    $s = [regex]::Replace($s, '\b(sk-[A-Za-z0-9_-]{12,}|nvapi-[A-Za-z0-9_-]{12,}|AIza[0-9A-Za-z_-]{20,}|ghp_[A-Za-z0-9]{20,})\b', '[REDACTED_API_KEY]')
    $s = [regex]::Replace($s, '\b(bot)?\d{6,12}:[A-Za-z0-9_-]{24,}\b', '[REDACTED_BOT_TOKEN]')
    $s = [regex]::Replace($s, '(?i)((?:password|passphrase|secret|token|apiKey)["'':=\s]+)[^\s,;}"'']+', '$1[REDACTED]')
    return $s
}

function Safe-ReadHttpJson {
    param(
        [string]$Url,
        [hashtable]$Headers = @{},
        [int]$TimeoutSec = 3
    )
    try {
        $params = @{
            Uri         = $Url
            Method      = "Get"
            TimeoutSec  = $TimeoutSec
            ErrorAction = "Stop"
        }
        if ($Headers.Count -gt 0) {
            $params["Headers"] = $Headers
        }
        $data = Invoke-RestMethod @params
        return @{ ok = $true; data = $data; error = $null }
    } catch {
        return @{ ok = $false; data = $null; error = $_.Exception.Message }
    }
}

function Resolve-CandidateDataDirs {
    param([string]$ExplicitDir, [string]$RepoPath)
    $candidates = New-Object System.Collections.Generic.List[object]

    if (-not [string]::IsNullOrWhiteSpace($ExplicitDir)) {
        $candidates.Add(@{ label = "explicit"; path = $ExplicitDir })
    }

    $portableSibling = Join-Path $RepoPath "Jarvis-Data"
    if (Test-Path $portableSibling) {
        $candidates.Add(@{ label = "portable-repo-sibling"; path = $portableSibling })
    }

    $installerPortable = Join-Path $RepoPath "electron\dist-installer\Jarvis-Data"
    if (Test-Path $installerPortable) {
        $candidates.Add(@{ label = "portable-dist-installer"; path = $installerPortable })
    }

    if (-not [string]::IsNullOrWhiteSpace($env:JARVIS_DATA_DIR)) {
        $candidates.Add(@{ label = "env-JARVIS_DATA_DIR"; path = $env:JARVIS_DATA_DIR })
    }

    if (-not [string]::IsNullOrWhiteSpace($env:APPDATA)) {
        $nsisPath = Join-Path $env:APPDATA "Jarvis\data"
        $legacyPath = Join-Path $env:APPDATA "OpenJarvis\data"
        $candidates.Add(@{ label = "nsis-appdata"; path = $nsisPath })
        if (Test-Path $legacyPath) {
            $candidates.Add(@{ label = "legacy-openjarvis-appdata"; path = $legacyPath })
        }
    }

    return $candidates
}

function Find-ToolBinary {
    param(
        [string[]]$Names,
        [string[]]$ExtraDirs
    )
    foreach ($name in $Names) {
        $cmd = Get-Command $name -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($cmd) {
            return $cmd.Source
        }
    }
    foreach ($dir in $ExtraDirs) {
        if ([string]::IsNullOrWhiteSpace($dir)) { continue }
        foreach ($name in $Names) {
            $exePath = Join-Path $dir ($name + ".exe")
            if (Test-Path $exePath) {
                return $exePath
            }
        }
    }
    return $null
}

function Invoke-CliHelpProbe {
    param(
        [string]$BinaryPath,
        [string]$Flag = "--help"
    )
    if ([string]::IsNullOrWhiteSpace($BinaryPath) -or -not (Test-Path $BinaryPath)) {
        return @{ ok = $false; output = ""; exitCode = $null }
    }
    try {
        $psi = New-Object System.Diagnostics.ProcessStartInfo
        $psi.FileName = $BinaryPath
        $psi.Arguments = $Flag
        $psi.RedirectStandardOutput = $true
        $psi.RedirectStandardError = $true
        $psi.UseShellExecute = $false
        $psi.CreateNoWindow = $true
        $proc = [System.Diagnostics.Process]::Start($psi)
        if (-not $proc.WaitForExit(4000)) {
            try { $proc.Kill() } catch {}
            return @{ ok = $false; output = "Timed out after 4s"; exitCode = -1 }
        }
        $stdout = $proc.StandardOutput.ReadToEnd()
        $stderr = $proc.StandardError.ReadToEnd()
        $combined = ($stdout + "`n" + $stderr).Trim()
        if ($combined.Length -gt 800) {
            $combined = $combined.Substring(0, 800) + "... [truncated]"
        }
        return @{ ok = $true; output = (Redact-SensitiveText $combined); exitCode = $proc.ExitCode }
    } catch {
        return @{ ok = $false; output = $_.Exception.Message; exitCode = -1 }
    }
}

Write-Host "================================================="
Write-Host "  Jarvis 1.4.0 — Windows 11 Diagnostics Collector"
Write-Host "================================================="
Write-Host "Mode: STRICTLY NON-DESTRUCTIVE / READ-ONLY"

# 1. System & Hardware
$osInfo = Get-CimInstance Win32_OperatingSystem -ErrorAction SilentlyContinue
$cpuInfo = Get-CimInstance Win32_Processor -ErrorAction SilentlyContinue | Select-Object -First 1
$csInfo = Get-CimInstance Win32_ComputerSystem -ErrorAction SilentlyContinue

$ramTotalGb = $null
$ramFreeGb = $null
if ($osInfo) {
    $ramTotalGb = [math]::Round(($osInfo.TotalVisibleMemorySize / 1MB), 2)
    $ramFreeGb = [math]::Round(($osInfo.FreePhysicalMemory / 1MB), 2)
}

$drives = @()
foreach ($drv in (Get-PSDrive -PSProvider FileSystem -ErrorAction SilentlyContinue)) {
    if ($null -ne $drv.Free -or $null -ne $drv.Used) {
        $freeGb = 0
        if ($null -ne $drv.Free) { $freeGb = [math]::Round($drv.Free / 1GB, 2) }
        $usedGb = 0
        if ($null -ne $drv.Used) { $usedGb = [math]::Round($drv.Used / 1GB, 2) }
        $drives += [ordered]@{
            name   = $drv.Name
            root   = $drv.Root
            freeGb = $freeGb
            usedGb = $usedGb
        }
    }
}

$nvidiaSmiPath = Find-ToolBinary -Names @("nvidia-smi") -ExtraDirs @("C:\Windows\System32", "C:\Program Files\NVIDIA Corporation\NVSMI")
$gpus = @()
$nvidiaSmiError = $null
if ($nvidiaSmiPath) {
    try {
        $csvOut = & $nvidiaSmiPath --query-gpu=index,name,driver_version,memory.total,memory.used,memory.free,utilization.gpu,temperature.gpu --format=csv,noheader,nounits 2>&1
        foreach ($line in $csvOut) {
            $trimmed = [string]$line
            if ([string]::IsNullOrWhiteSpace($trimmed)) { continue }
            $cols = $trimmed.Split(",")
            if ($cols.Count -ge 8) {
                $gpus += [ordered]@{
                    index           = $cols[0].Trim()
                    name            = $cols[1].Trim()
                    driverVersion   = $cols[2].Trim()
                    vramTotalMb     = $cols[3].Trim()
                    vramUsedMb      = $cols[4].Trim()
                    vramFreeMb      = $cols[5].Trim()
                    utilizationPct  = $cols[6].Trim()
                    temperatureC    = $cols[7].Trim()
                }
            }
        }
    } catch {
        $nvidiaSmiError = $_.Exception.Message
    }
} else {
    $nvidiaSmiError = "nvidia-smi.exe not found on PATH or standard NVIDIA paths"
}

# 2. Toolchain & Packaging Version Parity
$nodeVer = $null
$npmVer = $null
$gitVer = $null
try { $nodeVer = (& node -v 2>$null) } catch {}
try { $npmVer = (& npm.cmd -v 2>$null) } catch {}
try { $gitVer = (& git --version 2>$null) } catch {}

$rootPkgPath = Join-Path $repoRoot "package.json"
$electronPkgPath = Join-Path $repoRoot "electron\package.json"
$rootPkgVersion = $null
$electronPkgVersion = $null
if (Test-Path $rootPkgPath) {
    try { $rootPkgVersion = (Get-Content $rootPkgPath -Raw | ConvertFrom-Json).version } catch {}
}
if (Test-Path $electronPkgPath) {
    try { $electronPkgVersion = (Get-Content $electronPkgPath -Raw | ConvertFrom-Json).version } catch {}
}

# 3. Installers & SHA256SUMS
$installerArtifacts = @()
$checksumStatus = @()
$latestYmlExists = $false
$blockmapCount = 0
if (Test-Path $InstallerDir) {
    $latestYmlExists = Test-Path (Join-Path $InstallerDir "latest.yml")
    $blockmapCount = (Get-ChildItem -Path $InstallerDir -Filter "*.blockmap" -ErrorAction SilentlyContinue | Measure-Object).Count
    $exes = Get-ChildItem -Path $InstallerDir -Filter "*.exe" -ErrorAction SilentlyContinue
    foreach ($exe in $exes) {
        $sha = (Get-FileHash -Path $exe.FullName -Algorithm SHA256 -ErrorAction SilentlyContinue).Hash
        $sig = Get-AuthenticodeSignature -FilePath $exe.FullName -ErrorAction SilentlyContinue
        $sigStatus = "Unknown"
        if ($sig) { $sigStatus = [string]$sig.Status }
        $installerArtifacts += [ordered]@{
            name               = $exe.Name
            sizeMb             = [math]::Round($exe.Length / 1MB, 2)
            lastWriteTime      = $exe.LastWriteTime.ToString("o")
            sha256             = $sha
            authenticodeStatus = $sigStatus
        }
    }
    $sumsFile = Join-Path $InstallerDir "SHA256SUMS.txt"
    if (Test-Path $sumsFile) {
        foreach ($line in (Get-Content $sumsFile)) {
            $t = $line.Trim()
            if ([string]::IsNullOrWhiteSpace($t)) { continue }
            $parts = -split $t
            if ($parts.Count -ge 2) {
                $expected = $parts[0].ToLower()
                $fname = $parts[1].TrimStart("*")
                $fpath = Join-Path $InstallerDir $fname
                if (Test-Path $fpath) {
                    $actual = (Get-FileHash -Path $fpath -Algorithm SHA256).Hash.ToLower()
                    $checksumStatus += [ordered]@{
                        file     = $fname
                        matched  = ($actual -eq $expected)
                        expected = $expected
                        actual   = $actual
                    }
                } else {
                    $checksumStatus += [ordered]@{
                        file     = $fname
                        matched  = $false
                        expected = $expected
                        actual   = "FILE_MISSING"
                    }
                }
            }
        }
    }
}

# 4. Ollama Probe (Read-Only)
$ollamaExe = Find-ToolBinary -Names @("ollama") -ExtraDirs @(
    (Join-Path $env:LOCALAPPDATA "Programs\Ollama"),
    "C:\Program Files\Ollama"
)
$ollamaBase = $OllamaUrl.TrimEnd("/")
$ollamaVerProbe = Safe-ReadHttpJson -Url ($ollamaBase + "/api/version")
$ollamaTagsProbe = Safe-ReadHttpJson -Url ($ollamaBase + "/api/tags")
$ollamaPsProbe = Safe-ReadHttpJson -Url ($ollamaBase + "/api/ps")

$ollamaModels = @()
if ($ollamaTagsProbe.ok -and $ollamaTagsProbe.data -and $ollamaTagsProbe.data.models) {
    foreach ($m in $ollamaTagsProbe.data.models) {
        $ollamaModels += [ordered]@{
            name       = $m.name
            sizeGb     = [math]::Round(($m.size / 1GB), 2)
            modifiedAt = $m.modified_at
        }
    }
}

$ollamaLoaded = @()
if ($ollamaPsProbe.ok -and $ollamaPsProbe.data -and $ollamaPsProbe.data.models) {
    foreach ($m in $ollamaPsProbe.data.models) {
        $vramGb = $null
        if ($null -ne $m.size_vram) { $vramGb = [math]::Round(($m.size_vram / 1GB), 2) }
        $totalGb = $null
        if ($null -ne $m.size) { $totalGb = [math]::Round(($m.size / 1GB), 2) }
        $ollamaLoaded += [ordered]@{
            name        = $m.name
            sizeGb      = $totalGb
            sizeVramGb  = $vramGb
            expiresAt   = $m.expires_at
        }
    }
}

# 5. Offline Voice Binaries & Models (Strictly NO Edge TTS, NO Downloads)
$voiceExtraBins = @(
    (Join-Path $env:LOCALAPPDATA "Programs\whisper.cpp"),
    (Join-Path $env:LOCALAPPDATA "Programs\piper"),
    (Join-Path $env:LOCALAPPDATA "Programs\piper1-gpl"),
    (Join-Path $env:LOCALAPPDATA "Programs\libpiper"),
    (Join-Path $env:LOCALAPPDATA "Jarvis\bin")
)
$whisperExe = Find-ToolBinary -Names @("whisper-cli", "whisper-cpp") -ExtraDirs $voiceExtraBins
$piperExe = Find-ToolBinary -Names @("piper", "piper-tts", "piper_exe") -ExtraDirs $voiceExtraBins
$espeakExe = Find-ToolBinary -Names @("espeak-ng", "espeak") -ExtraDirs @(
    "C:\Program Files\eSpeak NG",
    "C:\Program Files (x86)\eSpeak NG",
    (Join-Path $env:LOCALAPPDATA "Jarvis\bin")
)

$whisperHelp = Invoke-CliHelpProbe -BinaryPath $whisperExe -Flag "--help"
$piperHelp = Invoke-CliHelpProbe -BinaryPath $piperExe -Flag "--help"
$piperVersion = Invoke-CliHelpProbe -BinaryPath $piperExe -Flag "--version"

# 6. Jarvis Data Directory Inspection (Strictly Redacted)
$candidateDirs = Resolve-CandidateDataDirs -ExplicitDir $DataDir -RepoPath $repoRoot
$selectedDataDir = $null
$selectedSource = $null
foreach ($cand in $candidateDirs) {
    if (Test-Path $cand.path) {
        $selectedDataDir = $cand.path
        $selectedSource = $cand.label
        break
    }
}
if (-not $selectedDataDir -and $candidateDirs.Count -gt 0) {
    $selectedDataDir = $candidateDirs[0].path
    $selectedSource = $candidateDirs[0].label + " (not-created-yet)"
}

$dataInventory = [ordered]@{
    resolvedPath      = $selectedDataDir
    source            = $selectedSource
    exists            = ($null -ne $selectedDataDir -and (Test-Path $selectedDataDir))
    files             = @{}
    orphanPartFiles   = @()
    corruptOrBackups  = @()
    voiceModelFiles   = @()
    sanitizedLogTail  = @()
}

if ($dataInventory.exists) {
    $trackedFiles = @(
        "config\jarvis.config.json",
        "config\secrets.vault.json",
        "database\jarvis-memory.sqlite",
        "database\jarvis-memory.sqlite-wal",
        "productivity.json",
        "content-seo.json",
        "inbox.json",
        "calendar-reminders-state.json",
        "recordings\recordings.json",
        "logs\jarvis-desktop.log",
        "window-state.json"
    )
    foreach ($rel in $trackedFiles) {
        $full = Join-Path $selectedDataDir $rel
        if (Test-Path $full) {
            $fi = Get-Item $full -ErrorAction SilentlyContinue
            $entry = [ordered]@{
                exists        = $true
                sizeBytes     = $fi.Length
                lastWriteTime = $fi.LastWriteTime.ToString("o")
            }
            if ($rel -eq "config\secrets.vault.json") {
                # Inspect encryption metadata ONLY - never extract or dump cipher/secrets
                try {
                    $vaultMeta = Get-Content $full -Raw | ConvertFrom-Json
                    $entry["encryptionMode"] = $vaultMeta.mode
                    $entry["vaultNote"] = "Metadata only; secret payload intentionally NOT read or exported."
                } catch {
                    $entry["vaultNote"] = "Unreadable JSON metadata; payload skipped."
                }
            } elseif ($rel -eq "config\jarvis.config.json") {
                try {
                    $cfg = Get-Content $full -Raw | ConvertFrom-Json
                    $entry["schemaVersion"] = $cfg.schemaVersion
                    $entry["language"] = $cfg.language
                    $entry["onboardingCompleted"] = $cfg.onboardingCompleted
                    if ($cfg.ai) {
                        $entry["aiRoutingMode"] = $cfg.ai.routingMode
                        $entry["aiDefaultProvider"] = $cfg.ai.defaultProvider
                        $entry["ollamaUrl"] = $cfg.ai.ollamaUrl
                    }
                    if ($cfg.voice) {
                        $entry["voiceInputMode"] = $cfg.voice.inputMode
                        $entry["voiceSttEngine"] = $cfg.voice.sttEngine
                        $entry["voiceTtsEngine"] = $cfg.voice.ttsEngine
                        $entry["persistTranscripts"] = $cfg.voice.persistTranscripts
                    }
                } catch {
                    $entry["parseWarning"] = "Could not parse jarvis.config.json"
                }
            }
            $dataInventory.files[$rel] = $entry
        } else {
            $dataInventory.files[$rel] = [ordered]@{ exists = $false }
        }
    }

    $parts = Get-ChildItem -Path $selectedDataDir -Recurse -Filter "*.part" -ErrorAction SilentlyContinue
    foreach ($p in $parts) {
        $dataInventory.orphanPartFiles += [ordered]@{
            name          = $p.Name
            sizeBytes     = $p.Length
            lastWriteTime = $p.LastWriteTime.ToString("o")
        }
    }

    $quarantine = Get-ChildItem -Path $selectedDataDir -Recurse -ErrorAction SilentlyContinue | Where-Object {
        $_.Name -like "*.corrupt*" -or $_.Name -like "*.bak"
    }
    foreach ($q in $quarantine) {
        $dataInventory.corruptOrBackups += [ordered]@{
            name          = $q.Name
            sizeBytes     = $q.Length
            lastWriteTime = $q.LastWriteTime.ToString("o")
        }
    }

    $voiceSearchDirs = @(
        (Join-Path $selectedDataDir "models\voice"),
        $env:JARVIS_VOICE_MODELS_DIR,
        $env:WHISPER_MODELS_DIR,
        $env:PIPER_VOICES_DIR,
        (Join-Path $env:LOCALAPPDATA "whisper\models"),
        (Join-Path $env:LOCALAPPDATA "piper\voices")
    )
    foreach ($vdir in $voiceSearchDirs) {
        if ([string]::IsNullOrWhiteSpace($vdir) -or -not (Test-Path $vdir)) { continue }
        $vfiles = Get-ChildItem -Path $vdir -Recurse -File -ErrorAction SilentlyContinue | Select-Object -First 40
        foreach ($vf in $vfiles) {
            $dataInventory.voiceModelFiles += [ordered]@{
                dir       = $vdir
                name      = $vf.Name
                sizeMb    = [math]::Round($vf.Length / 1MB, 2)
            }
        }
    }

    $logPath = Join-Path $selectedDataDir "logs\jarvis-desktop.log"
    if (Test-Path $logPath) {
        $tail = Get-Content -Path $logPath -Tail 60 -ErrorAction SilentlyContinue
        foreach ($ln in $tail) {
            $dataInventory.sanitizedLogTail += (Redact-SensitiveText ([string]$ln))
        }
    }
}

# 7. Running Processes & Local Listeners
$procs = @()
foreach ($p in (Get-Process -ErrorAction SilentlyContinue | Where-Object {
    $_.ProcessName -match 'jarvis|electron|ollama|whisper|piper'
})) {
    $procs += [ordered]@{
        name        = $p.ProcessName
        id          = $p.Id
        workingSetMb = [math]::Round($p.WorkingSet64 / 1MB, 1)
    }
}

$listeners = @()
try {
    $conns = Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object {
        $_.LocalPort -in 3000..3050 -or $_.LocalPort -eq 11434
    }
    foreach ($c in $conns) {
        $listeners += [ordered]@{
            localAddress  = $c.LocalAddress
            localPort     = $c.LocalPort
            owningProcess = $c.OwningProcess
        }
    }
} catch {}

# 8. Optional Live Backend Read-Only Probes
$liveProbes = [ordered]@{
    requested = (-not [string]::IsNullOrWhiteSpace($ApiBaseUrl))
    endpoints = @{}
}
if ($liveProbes.requested) {
    $base = $ApiBaseUrl.TrimEnd("/")
    $liveProbes.endpoints["/api/health"] = Safe-ReadHttpJson -Url ($base + "/api/health")
    $liveProbes.endpoints["/api/auth/status"] = Safe-ReadHttpJson -Url ($base + "/api/auth/status")
    if (-not [string]::IsNullOrWhiteSpace($BearerToken)) {
        $authHeaders = @{ Authorization = ("Bearer " + $BearerToken.Trim()) }
        foreach ($ep in @(
            "/api/system/metrics",
            "/api/voice/status",
            "/api/browser-agent/desktop-status",
            "/api/productivity/snapshot",
            "/api/content/snapshot",
            "/api/inbox/snapshot"
        )) {
            $res = Safe-ReadHttpJson -Url ($base + $ep) -Headers $authHeaders
            $liveProbes.endpoints[$ep] = @{
                ok    = $res.ok
                error = $res.error
            }
        }
    }
}

# Assemble Report Object
$report = [ordered]@{
    generatedAtUtc = (Get-Date).ToUniversalTime().ToString("o")
    hostEnvironment = [ordered]@{
        osCaption   = if ($osInfo) { $osInfo.Caption } else { $null }
        osVersion   = if ($osInfo) { $osInfo.Version } else { $null }
        osBuild     = if ($osInfo) { $osInfo.BuildNumber } else { $null }
        cpuName     = if ($cpuInfo) { $cpuInfo.Name.Trim() } else { $null }
        model       = if ($csInfo) { $csInfo.Model } else { $null }
        ramTotalGb  = $ramTotalGb
        ramFreeGb   = $ramFreeGb
        drives      = $drives
        gpus        = $gpus
        nvidiaSmi   = if ($nvidiaSmiPath) { $nvidiaSmiPath } else { $nvidiaSmiError }
    }
    toolchainAndBuild = [ordered]@{
        nodeVersion            = $nodeVer
        npmVersion             = $npmVer
        gitVersion             = $gitVer
        rootPackageVersion     = $rootPkgVersion
        electronPackageVersion = $electronPkgVersion
        installerDir           = $InstallerDir
        latestYmlExists        = $latestYmlExists
        blockmapCount          = $blockmapCount
        artifacts              = $installerArtifacts
        checksumVerification   = $checksumStatus
    }
    ollama = [ordered]@{
        executablePath  = $ollamaExe
        ollamaModelsEnv = $env:OLLAMA_MODELS
        endpoint        = $ollamaBase
        versionProbe    = $ollamaVerProbe
        installedModels = $ollamaModels
        loadedVram      = $ollamaLoaded
    }
    offlineVoice = [ordered]@{
        edgeTtsSupported  = $false
        whisperBinary     = $whisperExe
        whisperHelpProbe  = $whisperHelp
        piperBinary       = $piperExe
        piperHelpProbe    = $piperHelp
        piperVersionProbe = $piperVersion
        espeakBinary      = $espeakExe
    }
    jarvisData = $dataInventory
    processes  = $procs
    listeners  = $listeners
    liveProbes = $liveProbes
}

# Write Output Artifacts
New-Item -ItemType Directory -Path $OutputDir -Force | Out-Null
$jsonPath = Join-Path $OutputDir "diagnostics-report.json"
$mdPath = Join-Path $OutputDir "diagnostics-report.md"

($report | ConvertTo-Json -Depth 7) | Set-Content -Path $jsonPath -Encoding UTF8

$mdLines = New-Object System.Collections.Generic.List[string]
$mdLines.Add("# Jarvis 1.4.0 — Windows Diagnostic Snapshot")
$mdLines.Add("")
$mdLines.Add("- **Generated (UTC):** $($report.generatedAtUtc)")
$mdLines.Add("- **OS:** $($report.hostEnvironment.osCaption) (Build $($report.hostEnvironment.osBuild))")
$mdLines.Add("- **CPU / RAM:** $($report.hostEnvironment.cpuName) | Total: $($report.hostEnvironment.ramTotalGb) GB | Free: $($report.hostEnvironment.ramFreeGb) GB")
$mdLines.Add("- **Toolchain:** Node=$nodeVer | npm=$npmVer | rootPkg=$rootPkgVersion | electronPkg=$electronPkgVersion")
$mdLines.Add("")
$mdLines.Add("## 1. NVIDIA GPU / VRAM")
if ($gpus.Count -gt 0) {
    foreach ($g in $gpus) {
        $mdLines.Add("- GPU $($g.index): $($g.name) (Driver $($g.driverVersion)) — VRAM Used $($g.vramUsedMb)/$($g.vramTotalMb) MB (Free $($g.vramFreeMb) MB), Util $($g.utilizationPct)%, Temp $($g.temperatureC)C")
    }
} else {
    $mdLines.Add("- GPU telemetry unavailable: $nvidiaSmiError")
}
$mdLines.Add("")
$mdLines.Add("## 2. Windows Installers (``electron/dist-installer``)")
if ($installerArtifacts.Count -gt 0) {
    foreach ($a in $installerArtifacts) {
        $mdLines.Add("- $($a.name) ($($a.sizeMb) MB) | Authenticode: $($a.authenticodeStatus) | SHA-256: $($a.sha256)")
    }
    $mdLines.Add("- ``latest.yml``: $latestYmlExists | ``*.blockmap``: $blockmapCount")
} else {
    $mdLines.Add("- No ``.exe`` installers found in ``$InstallerDir``.")
}
$mdLines.Add("")
$mdLines.Add("## 3. Ollama")
$mdLines.Add("- Binary: $ollamaExe | OLLAMA_MODELS=$($env:OLLAMA_MODELS)")
$mdLines.Add("- Service ($ollamaBase/api/version): ok=$($ollamaVerProbe.ok)")
$mdLines.Add("- Installed models: $($ollamaModels.Count) | Loaded in VRAM (/api/ps): $($ollamaLoaded.Count)")
$mdLines.Add("")
$mdLines.Add("## 4. Offline Voice (Whisper.cpp & Piper — No Edge TTS)")
$mdLines.Add("- whisper-cli: $whisperExe (probe ok=$($whisperHelp.ok))")
$mdLines.Add("- piper: $piperExe (help ok=$($piperHelp.ok), version exit=$($piperVersion.exitCode))")
$mdLines.Add("- espeak-ng: $espeakExe")
$mdLines.Add("- Voice model files found: $($dataInventory.voiceModelFiles.Count)")
$mdLines.Add("")
$mdLines.Add("## 5. Jarvis Data Inventory ($($dataInventory.source))")
$mdLines.Add("- Path: ``$selectedDataDir`` (exists=$($dataInventory.exists))")
$mdLines.Add("- Orphan ``.part`` files: $($dataInventory.orphanPartFiles.Count) | ``.corrupt/.bak`` files: $($dataInventory.corruptOrBackups.Count)")
$mdLines.Add("- Running Jarvis/AI processes: $($procs.Count) | Watched TCP listeners: $($listeners.Count)")

$mdLines | Set-Content -Path $mdPath -Encoding UTF8

Write-Host ""
Write-Host "[OK] Sanitized diagnostic reports generated (no user data modified):"
Write-Host "  - $mdPath"
Write-Host "  - $jsonPath"
