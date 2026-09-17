# ==============================================================================
# SPARK ONE-CLICK CLIENT INSTALLER FOR WINDOWS (PowerShell)
# ==============================================================================
# Run on any Windows machine on the network in PowerShell:
#   irm http://192.168.4.50:5173/setup-spark.ps1 | iex
#   OR:
#   powershell -ExecutionPolicy Bypass -Command "irm http://192.168.4.50:5173/setup-spark.ps1 | iex"
# ==============================================================================

# Enable TLS 1.2 / 1.1 support
[System.Net.ServicePointManager]::SecurityProtocol = [System.Net.SecurityProtocolType]::Tls12 -bor [System.Net.SecurityProtocolType]::Tls11 -bor [System.Net.SecurityProtocolType]::Tls

# Arguments & Parameters (safe for Invoke-Expression)
$ArgHost = if ($args -and $args.Count -gt 0) { [string]$args[0] } else { "" }
$ViteHost = "192.168.4.50"
$DefaultSpark = "192.168.4.103"
$SshAlias = "flak3dd"

# ANSI Escapes for Windows Terminal & Modern PowerShell
$e = [char]27
$C_RESET = "$e[0m"
$C_BOLD  = "$e[1m"
$C_DIM   = "$e[2m"
$C_GREEN = "$e[38;5;82m"
$C_CYAN  = "$e[38;5;51m"
$C_YEL   = "$e[38;5;220m"
$C_RED   = "$e[38;5;196m"
$C_MAG   = "$e[38;5;201m"
$C_WHITE = "$e[38;5;255m"

try { Clear-Host } catch {}
Write-Host ""
Write-Host "${C_GREEN}${C_BOLD}" -NoNewline
Write-Host '  ███████╗██████╗  █████╗ ██████╗ ██╗  ██╗    ███████╗███████╗████████╗██╗   ██╗██████╗ '
Write-Host '  ██╔════╝██╔══██╗██╔══██╗██╔══██╗██║ ██╔╝    ██╔════╝██╔════╝╚══██╔══╝██║   ██║██╔══██╗'
Write-Host '  ███████╗██████╔╝███████║██████╔╝█████╔╝     ███████╗█████╗     ██║   ██║   ██║██████╔╝'
Write-Host '  ╚════██║██╔═══╝ ██╔══██║██╔══██╗██╔═██╗     ╚════██║██╔══╝     ██║   ██║   ██║██╔═══╝ '
Write-Host '  ███████║██║     ██║  ██║██║  ██║██║  ██╗    ███████║███████╗   ██║   ╚██████╔╝██║     '
Write-Host '  ╚══════╝╚═╝     ╚═╝  ╚═╝╚═╝  ╚═╝╚═╝  ╚═╝    ╚══════╝╚══════╝   ╚═╝    ╚═════╝ ╚═╝     '
Write-Host "${C_RESET}"
Write-Host "  ${C_CYAN}${C_BOLD}NVIDIA DGX SPARK SOVEREIGN AI — WINDOWS CLIENT SETUP${C_RESET}"
Write-Host "  ${C_DIM}Zero-Config Autonomous Network Discovery & Microservice Onboarding${C_RESET}"
Write-Host "  ${C_DIM}───────────────────────────────────────────────────────────────────────────────${C_RESET}`n"

# Fast Socket Ping for reliable LAN port probing (immune to proxy & obsolete WebRequest issues)
function Test-SparkPort([string]$hostName, [int]$port, [int]$timeoutMs = 1500) {
    try {
        $tcp = New-Object System.Net.Sockets.TcpClient
        $async = $tcp.BeginConnect($hostName, $port, $null, $null)
        if ($async.AsyncWaitHandle.WaitOne($timeoutMs, $false)) {
            $tcp.EndConnect($async)
            $tcp.Close()
            return $true
        }
        $tcp.Close()
        return $false
    } catch {
        return $false
    }
}

$FoundHost = ""

# ------------------------------------------------------------------------------
# STEP 1: SSH PRE-FLIGHT (flak3dd) & NETWORK AUTO-DISCOVERY
# ------------------------------------------------------------------------------
Write-Host "${C_BOLD}${C_CYAN}[1/5] Probing Local Network & SSH Access...${C_RESET}"

# Check if OpenSSH client is available on Windows
$HasSsh = Get-Command ssh -ErrorAction SilentlyContinue
if ($HasSsh) {
    Write-Host "  • Testing SSH alias '$SshAlias'... " -NoNewline
    try {
        $sshTest = & ssh -o BatchMode=yes -o ConnectTimeout=3 $SshAlias "echo SSH_OK" 2>$null
        if ($sshTest -match "SSH_OK") {
            Write-Host "${C_GREEN}✔ CONNECTED ($SshAlias)${C_RESET}"
            # Fetch active IP from DGX Spark
            $remoteIps = & ssh -o BatchMode=yes -o ConnectTimeout=3 $SshAlias "hostname -I 2>/dev/null" 2>$null
            if ($remoteIps) {
                foreach ($ip in $remoteIps.Split(" `t`n`r")) {
                    $ip = $ip.Trim()
                    if ($ip -match "^192\.168\." -or $ip -match "^100\.") {
                        if (Test-SparkPort $ip 8000) {
                            $FoundHost = $ip
                            Write-Host "  • Locked onto Spark Host via SSH: ${C_GREEN}${FoundHost}${C_RESET}"
                            break
                        }
                    }
                }
            }
        } else {
            Write-Host "${C_DIM}no SSH alias (using LAN probing)${C_RESET}"
        }
    } catch {
        Write-Host "${C_DIM}skipped${C_RESET}"
    }
}

# LAN candidate probing
if ([string]::IsNullOrWhiteSpace($FoundHost)) {
    $Candidates = @("192.168.4.103", "192.168.4.101", "100.94.45.77", "127.0.0.1")
    if (-not [string]::IsNullOrWhiteSpace($ArgHost)) {
        $Candidates = @($ArgHost) + $Candidates
    }

    foreach ($h in $Candidates) {
        Write-Host "  • Testing http://${h}:8000 (vLLM)... " -NoNewline
        if (Test-SparkPort $h 8000) {
            Write-Host "${C_GREEN}✔ CONNECTED (Direct LAN)${C_RESET}"
            $FoundHost = $h
            break
        } else {
            Write-Host "${C_DIM}no response${C_RESET}"
        }
    }
}

# Fallback prompt if not detected automatically
if ([string]::IsNullOrWhiteSpace($FoundHost)) {
    Write-Host "`n  ${C_YEL}Notice: DGX Spark not detected on default LAN addresses.${C_RESET}"
    $userInput = Read-Host "  Enter DGX Spark IP or Hostname [default: $DefaultSpark]"
    $FoundHost = if ([string]::IsNullOrWhiteSpace($userInput)) { $DefaultSpark } else { $userInput.Trim() }
}

# ------------------------------------------------------------------------------
# STEP 2: VERIFY MICROSERVICE ENDPOINTS
# ------------------------------------------------------------------------------
Write-Host "`n${C_BOLD}${C_CYAN}[2/5] Verifying Service Endpoints on ${FoundHost}...${C_RESET}"

$TextOk = Test-SparkPort $FoundHost 8000
if ($TextOk) {
    Write-Host "  • Text vLLM (:8000):       ${C_GREEN}✔ ONLINE (qwen-abliterated)${C_RESET}"
} else {
    Write-Host "  • Text vLLM (:8000):       ${C_YEL}⚠ STANDBY / WARMING UP${C_RESET}"
}

$ImageOk = Test-SparkPort $FoundHost 7860
if ($ImageOk) {
    Write-Host "  • Image Bridge (:7860):    ${C_GREEN}✔ ONLINE (Krea 2 RAW FP8)${C_RESET}"
} else {
    Write-Host "  • Image Bridge (:7860):    ${C_DIM}○ Standby / Offline${C_RESET}"
}

$ComfyOk = Test-SparkPort $FoundHost 8188
if ($ComfyOk) {
    Write-Host "  • ComfyUI (:8188):         ${C_GREEN}✔ ONLINE (Node Canvas Ready)${C_RESET}"
} else {
    Write-Host "  • ComfyUI (:8188):         ${C_DIM}○ Standby${C_RESET}"
}

$CtrlOk = Test-SparkPort $FoundHost 17325
if ($CtrlOk) {
    Write-Host "  • Controller (:17325):     ${C_GREEN}✔ ONLINE (Telemetry Dashboard)${C_RESET}"
} else {
    Write-Host "  • Controller (:17325):     ${C_DIM}○ Standby${C_RESET}"
}

# ------------------------------------------------------------------------------
# STEP 3: GENERATE CONFIGURATION & DIRECTORIES
# ------------------------------------------------------------------------------
Write-Host "`n${C_BOLD}${C_CYAN}[3/5] Initializing Local Client Workspace...${C_RESET}"

$InstallDir = "$env:USERPROFILE\.spark-client"
$BinDir = "$InstallDir\bin"
if (-not (Test-Path $BinDir)) {
    New-Item -ItemType Directory -Force -Path $BinDir | Out-Null
}

$ConfigPath = "$env:USERPROFILE\.spark_config.json"
$ConfigObj = @{
    sparkHost = $FoundHost
    viteHost = $ViteHost
    ports = @{
        vllm = 8000
        image = 7860
        comfy = 8188
        controller = 17325
    }
    defaultModel = "qwen-abliterated"
    updatedAt = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
}
$ConfigJson = $ConfigObj | ConvertTo-Json -Depth 4
[System.IO.File]::WriteAllText($ConfigPath, $ConfigJson, [System.Text.Encoding]::UTF8)
Write-Host "  ${C_GREEN}✔ Configuration saved:${C_RESET} ${C_DIM}$ConfigPath${C_RESET}"

# ------------------------------------------------------------------------------
# STEP 4: DEPLOY ENHANCED CLI REPL RUNTIMES
# ------------------------------------------------------------------------------
Write-Host "`n${C_BOLD}${C_CYAN}[4/5] Deploying Enhanced Windows CLI REPL & Native Commands...${C_RESET}"

# 4A. Enhanced Pure-PowerShell CLI REPL (Stunning Cyberpunk UI, Zero Dependency)
$PsChatScript = @'
# ==============================================================================
# SPARK TERMINAL CLI REPL (PowerShell Native)
# ==============================================================================
[System.Net.ServicePointManager]::SecurityProtocol = [System.Net.SecurityProtocolType]::Tls12 -bor [System.Net.SecurityProtocolType]::Tls

$e = [char]27
$C_RESET = "$e[0m"
$C_BOLD  = "$e[1m"
$C_DIM   = "$e[2m"
$C_GREEN = "$e[38;5;82m"
$C_CYAN  = "$e[38;5;51m"
$C_YEL   = "$e[38;5;220m"
$C_RED   = "$e[38;5;196m"
$C_MAG   = "$e[38;5;201m"
$C_WHITE = "$e[38;5;255m"

$ConfigPath = "$env:USERPROFILE\.spark_config.json"
$SparkHost = "192.168.4.103"
$Port = 8000
$ImagePort = 7860
$Model = "qwen-abliterated"
$ModelName = "Qwen 3.6 35B-A3B"

if (Test-Path $ConfigPath) {
    try {
        $cfg = Get-Content $ConfigPath -Raw | ConvertFrom-Json
        if ($cfg.sparkHost) { $SparkHost = $cfg.sparkHost }
        if ($cfg.ports.vllm) { $Port = $cfg.ports.vllm }
        if ($cfg.ports.image) { $ImagePort = $cfg.ports.image }
        if ($cfg.defaultModel) { $Model = $cfg.defaultModel }
    } catch {}
}

$ModelsCatalog = @(
    @{ id = "qwen-abliterated"; name = "Qwen 3.6 35B-A3B"; tier = "NVFP4 + MTP"; ctx = "65k"; desc = "Flagship uncensored pair-programmer" },
    @{ id = "gpt-oss-120b-abliterated"; name = "GPT-OSS 120B MoE"; tier = "MXFP4 MoE"; ctx = "131k"; desc = "Massive 120B unaligned reasoning MoE" },
    @{ id = "AEON-7/Qwen3.6-35B-A3B-heretic-NVFP4"; name = "AEON-7 Qwen Heretic"; tier = "NVFP4 Heretic"; ctx = "65k"; desc = "Removed alignment boundaries" }
)

$LastResponse = ""

function Show-SparkBanner {
    try { Clear-Host } catch {}
    Write-Host "${C_GREEN}${C_BOLD}" -NoNewline
    Write-Host '  ███████╗██████╗  █████╗ ██████╗ ██╗  ██╗    ████████╗███████╗██████╗ ███╗   ███╗'
    Write-Host '  ██╔════╝██╔══██╗██╔══██╗██╔══██╗██║ ██╔╝    ╚══██╔══╝██╔════╝██╔══██╗████╗ ████║'
    Write-Host '  ███████╗██████╔╝███████║██████╔╝█████╔╝        ██║   █████╗  ██████╔╝██╔████╔██║'
    Write-Host '  ╚════██║██╔═══╝ ██╔══██║██╔══██╗██╔═██╗        ██║   ██╔══╝  ██╔══██╗██║╚██╔╝██║'
    Write-Host '  ███████║██║     ██║  ██║██║  ██║██║  ██╗       ██║   ███████╗██║  ██║██║ ╚═╝ ██║'
    Write-Host '  ╚══════╝╚═╝     ╚═╝  ╚═╝╚═╝  ╚═╝╚═╝  ╚═╝       ╚═╝   ╚══════╝╚═╝  ╚═╝╚═╝     ╚═╝'
    Write-Host "${C_RESET}"
    Write-Host "  ${C_DIM}─────────────────────────────────────────────────────────────────────────────${C_RESET}"
    Write-Host "  ${C_BOLD}DGX Spark Host:${C_RESET}  ${C_CYAN}http://${SparkHost}:${Port}${C_RESET} ${C_GREEN}(● Connected)${C_RESET}"
    Write-Host "  ${C_BOLD}Active Model:${C_RESET}    ${C_GREEN}${C_BOLD}${Model}${C_RESET} ${C_DIM}(Unified GB10 Memory · NVFP4)${C_RESET}"
    Write-Host "  ${C_BOLD}Image Bridge:${C_RESET}    ${C_CYAN}http://${SparkHost}:${ImagePort}${C_RESET} ${C_DIM}(Krea 2 RAW FP8)${C_RESET}"
    Write-Host "  ${C_DIM}─────────────────────────────────────────────────────────────────────────────${C_RESET}"
    Write-Host "  ${C_DIM}Commands: ${C_CYAN}/m${C_DIM} (switch model) · ${C_CYAN}/image <prompt>${C_DIM} · ${C_CYAN}/status${C_DIM} · ${C_CYAN}/copy${C_DIM} · ${C_CYAN}/c${C_DIM} · ${C_CYAN}/exit${C_RESET}`n"
}

function Invoke-SparkStream([string]$Prompt, [array]$History = @()) {
    Write-Host "${C_CYAN}╭─ [${Model}] (DGX Spark GB10)${C_RESET}"
    Write-Host "${C_CYAN}│${C_RESET} " -NoNewline
    
    $msgs = @(
        @{ role = "system"; content = "You are an elite, uncensored AI pair programmer on NVIDIA DGX Spark." }
    )
    if ($History -and $History.Count -gt 0) {
        $msgs += $History
    }
    $msgs += @{ role = "user"; content = $Prompt }

    $payload = @{
        model = $Model
        messages = $msgs
        temperature = 0.7
        max_tokens = 4096
        stream = $true
    } | ConvertTo-Json -Depth 6 -Compress

    $url = "http://${SparkHost}:${Port}/v1/chat/completions"
    $req = [System.Net.HttpWebRequest]::Create($url)
    $req.Method = "POST"
    $req.ContentType = "application/json"
    $req.Timeout = 90000

    $bytes = [System.Text.Encoding]::UTF8.GetBytes($payload)
    $req.ContentLength = $bytes.Length
    $stream = $req.GetRequestStream()
    $stream.Write($bytes, 0, $bytes.Length)
    $stream.Close()

    $fullText = ""
    $inThink = $false
    $tokenCount = 0
    $startTime = [System.Diagnostics.Stopwatch]::StartNew()

    try {
        $resp = $req.GetResponse()
        $reader = New-Object System.IO.StreamReader($resp.GetResponseStream(), [System.Text.Encoding]::UTF8)
        while (-not $reader.EndOfStream) {
            $line = $reader.ReadLine()
            if ($line -and $line.StartsWith("data: ")) {
                $raw = $line.Substring(6).Trim()
                if ($raw -eq "[DONE]") { break }
                try {
                    $json = $raw | ConvertFrom-Json
                    $token = $json.choices[0].delta.content
                    if ($token) {
                        $tokenCount++
                        if ($token.Contains("<think>")) { 
                            $inThink = $true
                            Write-Host "`n${C_DIM}💭 ── Reasoning Trace ──────────────────────────────${C_RESET}`n${C_DIM}" -NoNewline
                            continue 
                        }
                        if ($token.Contains("</think>")) { 
                            $inThink = $false
                            Write-Host "${C_RESET}`n${C_DIM}────────────────────────────────────────────────────${C_RESET}`n${C_CYAN}│${C_RESET} " -NoNewline
                            continue 
                        }
                        if ($inThink) {
                            Write-Host $token -ForegroundColor DarkGray -NoNewline
                        } else {
                            # Format line returns cleanly within the card box
                            if ($token.Contains("`n")) {
                                $tokenFormatted = $token.Replace("`n", "`n${C_CYAN}│${C_RESET} ")
                                Write-Host $tokenFormatted -NoNewline
                            } else {
                                Write-Host $token -NoNewline
                            }
                        }
                        $fullText += $token
                    }
                } catch {}
            }
        }
        $reader.Close()
        $resp.Close()
    } catch {
        Write-Host "`n${C_RED}Error communicating with Spark vLLM: $_${C_RESET}"
    }

    $startTime.Stop()
    $elapsedSec = [Math]::Max(0.1, $startTime.Elapsed.TotalSeconds)
    $tokPerSec = [Math]::Round($tokenCount / $elapsedSec, 1)

    Write-Host "`n${C_CYAN}╰─ [${tokenCount} tokens · ${tokPerSec} tok/s · $([Math]::Round($elapsedSec, 2))s]${C_RESET}`n"
    $script:LastResponse = $fullText
    return $fullText
}

function Show-ModelCatalog {
    Write-Host "`n${C_BOLD}${C_CYAN}╔═══════════════════════════════════════════════════════════════════════════╗${C_RESET}"
    Write-Host "${C_BOLD}${C_CYAN}║                     AVAILABLE LLM INTERCHANGE CATALOG                     ║${C_RESET}"
    Write-Host "${C_BOLD}${C_CYAN}╚═══════════════════════════════════════════════════════════════════════════╝${C_RESET}`n"
    for ($i = 0; $i -lt $ModelsCatalog.Count; $i++) {
        $m = $ModelsCatalog[$i]
        $isActive = ($m.id -eq $Model)
        $marker = if ($isActive) { "${C_GREEN}▶ [ACTIVE]${C_RESET}" } else { "  [$($i + 1)]    " }
        Write-Host "$marker ${C_BOLD}${C_WHITE}$($m.name.PadRight(24))${C_RESET} ${C_YEL}$($m.tier.PadRight(16))${C_RESET} ${C_CYAN}$($m.ctx)${C_RESET}"
        Write-Host "         ${C_DIM}ID: $($m.id) — $($m.desc)${C_RESET}`n"
    }
    Write-Host "  [$($ModelsCatalog.Count + 1)]     ${C_BOLD}Custom Served Model ID...${C_RESET}`n"
    
    $sel = Read-Host "${C_YEL}Select model (1-$($ModelsCatalog.Count + 1)) or Enter to cancel${C_RESET}"
    if ([string]::IsNullOrWhiteSpace($sel)) { return }
    $num = 0
    if ([int]::TryParse($sel, [ref]$num)) {
        if ($num -ge 1 -and $num -le $ModelsCatalog.Count) {
            $script:Model = $ModelsCatalog[$num - 1].id
            Write-Host "${C_GREEN}✔ Switched model to: $($script:Model)${C_RESET}`n"
        } elseif ($num -eq ($ModelsCatalog.Count + 1)) {
            $customId = Read-Host "${C_CYAN}Enter model ID (e.g. gpt-oss-120b)${C_RESET}"
            if (-not [string]::IsNullOrWhiteSpace($customId)) {
                $script:Model = $customId.Trim()
                Write-Host "${C_GREEN}✔ Active model set to: $($script:Model)${C_RESET}`n"
            }
        }
    }
}

# Check argument mode vs REPL mode
$ArgInput = if ($args -and $args.Count -gt 0) { $args -join " " } else { "" }

if (-not [string]::IsNullOrWhiteSpace($ArgInput)) {
    Invoke-SparkStream $ArgInput | Out-Null
    exit
}

Show-SparkBanner
$convHistory = @()

while ($true) {
    $p = Read-Host "${C_GREEN}⚡ [Spark:${Model}]${C_RESET} ❯"
    if ([string]::IsNullOrWhiteSpace($p)) { continue }
    $cleanP = $p.Trim()

    if ($cleanP.ToLower() -in @("exit", "quit", "q", ":q")) {
        Write-Host "${C_DIM}Goodbye!${C_RESET}"
        break
    }
    if ($cleanP -eq "/m" -or $cleanP -eq "/models") {
        Show-ModelCatalog
        continue
    }
    if ($cleanP.StartsWith("/image ")) {
        $imgPrompt = $cleanP.Substring(7).Trim()
        & "$PSScriptRoot\spark-image.ps1" $imgPrompt
        continue
    }
    if ($cleanP -eq "/copy") {
        if (-not [string]::IsNullOrWhiteSpace($script:LastResponse)) {
            Set-Clipboard -Value $script:LastResponse
            Write-Host "${C_GREEN}✔ Copied last response to clipboard!${C_RESET}`n"
        } else {
            Write-Host "${C_YEL}○ No response to copy yet.${C_RESET}`n"
        }
        continue
    }
    if ($cleanP -in @("/c", "/clear")) {
        $convHistory = @()
        Show-SparkBanner
        Write-Host "${C_GREEN}✔ Cleared conversation session.${C_RESET}`n"
        continue
    }
    if ($cleanP -in @("/status", "/sys")) {
        & "$PSScriptRoot\spark-status.ps1"
        continue
    }
    if ($cleanP -in @("/mobile", "/web")) {
        Write-Host "${C_CYAN}Launching mobile web console...${C_RESET}"
        Start-Process "http://${SparkHost}:5173/spark-mobile.html"
        continue
    }

    $reply = Invoke-SparkStream $cleanP $convHistory
    if (-not [string]::IsNullOrWhiteSpace($reply)) {
        $convHistory += @{ role = "user"; content = $cleanP }
        $convHistory += @{ role = "assistant"; content = $reply }
    }
}
'@
[System.IO.File]::WriteAllText("$InstallDir\spark.ps1", $PsChatScript, [System.Text.Encoding]::UTF8)

# 4B. Pure PowerShell Image Generator with Visual Feedback
$PsImageScript = @'
# ==============================================================================
# SPARK KREA 2 RAW IMAGE GENERATOR (PowerShell Native)
# ==============================================================================
$e = [char]27
$C_RESET = "$e[0m"
$C_BOLD  = "$e[1m"
$C_DIM   = "$e[2m"
$C_GREEN = "$e[38;5;82m"
$C_CYAN  = "$e[38;5;51m"
$C_YEL   = "$e[38;5;220m"
$C_RED   = "$e[38;5;196m"

$ConfigPath = "$env:USERPROFILE\.spark_config.json"
$SparkHost = "192.168.4.103"
$Port = 7860
$Model = "krea2-raw-fp8"

if (Test-Path $ConfigPath) {
    try {
        $cfg = Get-Content $ConfigPath -Raw | ConvertFrom-Json
        if ($cfg.sparkHost) { $SparkHost = $cfg.sparkHost }
        if ($cfg.ports.image) { $Port = $cfg.ports.image }
    } catch {}
}

$Prompt = if ($args -and $args.Count -gt 0) { $args -join " " } else { Read-Host "${C_CYAN}Enter image prompt${C_RESET}" }
if ([string]::IsNullOrWhiteSpace($Prompt)) { exit }

Write-Host "`n${C_BOLD}${C_MAG}🎨 [Krea 2 RAW FP8]${C_RESET} Dispatching synthesis job to ${C_CYAN}http://${SparkHost}:${Port}${C_RESET}..."
Write-Host "  ${C_DIM}Prompt: `"$Prompt`"${C_RESET}"
Write-Host "  ${C_YEL}⏳ Generating 1024x1024 raw canvas (24 steps)...${C_RESET} " -NoNewline

$payload = @{
    prompt = $Prompt
    model = $Model
    size = "1024x1024"
    response_format = "b64_json"
} | ConvertTo-Json -Compress

try {
    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    $url = "http://${SparkHost}:${Port}/v1/images/generations"
    $resp = Invoke-RestMethod -Uri $url -Method Post -Body $payload -ContentType "application/json" -TimeoutSec 120
    $sw.Stop()

    $b64 = $resp.data[0].b64_json
    $outDir = "$env:USERPROFILE\Pictures\Spark_Images"
    if (-not (Test-Path $outDir)) { New-Item -ItemType Directory -Force -Path $outDir | Out-Null }
    $ts = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
    $outPath = "$outDir\spark_$ts.png"
    [System.IO.File]::WriteAllBytes($outPath, [System.Convert]::FromBase64String($b64))

    Write-Host "${C_GREEN}DONE ($([Math]::Round($sw.Elapsed.TotalSeconds, 1))s)!${C_RESET}"
    Write-Host "  ${C_GREEN}✔ Saved:${C_RESET} ${C_BOLD}$outPath${C_RESET}"
    Start-Process $outPath
} catch {
    Write-Host "`n${C_RED}Image generation error: $_${C_RESET}"
}
Write-Host ""
'@
[System.IO.File]::WriteAllText("$InstallDir\spark-image.ps1", $PsImageScript, [System.Text.Encoding]::UTF8)

# 4C. Pure PowerShell Status Diagnostic Tool
$PsStatusScript = @'
# ==============================================================================
# SPARK MICROSERVICE HEALTH STATUS (PowerShell Native)
# ==============================================================================
$e = [char]27
$C_RESET = "$e[0m"
$C_BOLD  = "$e[1m"
$C_DIM   = "$e[2m"
$C_GREEN = "$e[38;5;82m"
$C_CYAN  = "$e[38;5;51m"
$C_YEL   = "$e[38;5;220m"
$C_RED   = "$e[38;5;196m"

$ConfigPath = "$env:USERPROFILE\.spark_config.json"
$SparkHost = "192.168.4.103"
if (Test-Path $ConfigPath) {
    try {
        $cfg = Get-Content $ConfigPath -Raw | ConvertFrom-Json
        if ($cfg.sparkHost) { $SparkHost = $cfg.sparkHost }
    } catch {}
}

Write-Host "`n${C_BOLD}${C_CYAN}╔═══════════════════════════════════════════════════════════════════════════╗${C_RESET}"
Write-Host "${C_BOLD}${C_CYAN}║                NVIDIA DGX SPARK MICROSERVICE HEALTH RADAR                 ║${C_RESET}"
Write-Host "${C_BOLD}${C_CYAN}╚═══════════════════════════════════════════════════════════════════════════╝${C_RESET}"

function Probe-Service([string]$h, [int]$p) {
    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    try {
        $tcp = New-Object System.Net.Sockets.TcpClient
        $async = $tcp.BeginConnect($h, $p, $null, $null)
        if ($async.AsyncWaitHandle.WaitOne(1500, $false)) {
            $tcp.EndConnect($async)
            $tcp.Close()
            $sw.Stop()
            return @{ ok = $true; ms = [Math]::Round($sw.Elapsed.TotalMilliseconds) }
        }
        $tcp.Close()
    } catch {}
    return @{ ok = $false; ms = -1 }
}

$vllm = Probe-Service $SparkHost 8000
$img  = Probe-Service $SparkHost 7860
$cmf  = Probe-Service $SparkHost 8188
$ctl  = Probe-Service $SparkHost 17325

Write-Host ("  • Text vLLM (:8000):       " + $(if ($vllm.ok) { "${C_GREEN}✔ ONLINE (${vllm.ms}ms) — qwen-abliterated${C_RESET}" } else { "${C_YEL}⚠ STANDBY${C_RESET}" }))
Write-Host ("  • Image Bridge (:7860):    " + $(if ($img.ok)  { "${C_GREEN}✔ ONLINE (${img.ms}ms) — krea2-raw-fp8${C_RESET}" } else { "${C_DIM}○ Standby${C_RESET}" }))
Write-Host ("  • ComfyUI (:8188):         " + $(if ($cmf.ok)  { "${C_GREEN}✔ ONLINE (${cmf.ms}ms) — Node Canvas Ready${C_RESET}" } else { "${C_DIM}○ Standby${C_RESET}" }))
Write-Host ("  • Controller (:17325):     " + $(if ($ctl.ok)  { "${C_GREEN}✔ ONLINE (${ctl.ms}ms) — Telemetry Hub${C_RESET}" } else { "${C_DIM}○ Standby${C_RESET}" }))
Write-Host "  • Network Route:           ${C_CYAN}Direct LAN (${SparkHost})${C_RESET}`n"
'@
[System.IO.File]::WriteAllText("$InstallDir\spark-status.ps1", $PsStatusScript, [System.Text.Encoding]::UTF8)

# 4D. Python Runtime Core (single-quoted here-string so Python f-strings like {SPARK_HOST} are NEVER eaten!)
$PythonCore = @'
import sys, os, json, urllib.request, time

CONFIG_PATH = os.path.expanduser("~/.spark_config.json")
config = {"sparkHost": "192.168.4.103", "ports": {"vllm": 8000, "image": 7860, "controller": 17325}}
if os.path.exists(CONFIG_PATH):
    try:
        with open(CONFIG_PATH, "r") as f:
            config.update(json.load(f))
    except Exception:
        pass

SPARK_HOST = os.environ.get("SPARK_HOST", config.get("sparkHost", "192.168.4.103"))
VLLM_PORT = config.get("ports", {}).get("vllm", 8000)
IMAGE_PORT = config.get("ports", {}).get("image", 7860)
MODEL_ID = config.get("defaultModel", "qwen-abliterated")

# ANSI terminal colors
C_RESET = "\033[0m"
C_BOLD = "\033[1m"
C_DIM = "\033[2m"
C_GREEN = "\033[38;5;82m"
C_CYAN = "\033[38;5;51m"
C_YELLOW = "\033[38;5;220m"
C_RED = "\033[38;5;196m"
C_MAGENTA = "\033[38;5;201m"

last_response = ""

def print_banner():
    os.system("cls" if os.name == "nt" else "clear")
    print(f"{C_GREEN}{C_BOLD}")
    print("  ███████╗██████╗  █████╗ ██████╗ ██╗  ██╗    ████████╗███████╗██████╗ ███╗   ███╗")
    print("  ██╔════╝██╔══██╗██╔══██╗██╔══██╗██║ ██╔╝    ╚══██╔══╝██╔════╝██╔══██╗████╗ ████║")
    print("  ███████╗██████╔╝███████║██████╔╝█████╔╝        ██║   █████╗  ██████╔╝██╔████╔██║")
    print("  ╚════██║██╔═══╝ ██╔══██║██╔══██╗██╔═██╗        ██║   ██╔══╝  ██╔══██╗██║╚██╔╝██║")
    print("  ███████║██║     ██║  ██║██║  ██║██║  ██╗       ██║   ███████╗██║  ██║██║ ╚═╝ ██║")
    print("  ╚══════╝╚═╝     ╚═╝  ╚═╝╚═╝  ╚═╝╚═╝  ╚═╝       ╚═╝   ╚══════╝╚═╝  ╚═╝╚═╝     ╚═╝")
    print(f"{C_RESET}")
    print(f"  {C_DIM}─────────────────────────────────────────────────────────────────────────────{C_RESET}")
    print(f"  {C_BOLD}DGX Spark Host:{C_RESET}  {C_CYAN}http://{SPARK_HOST}:{VLLM_PORT}{C_RESET} {C_GREEN}(● Connected){C_RESET}")
    print(f"  {C_BOLD}Active Model:{C_RESET}    {C_GREEN}{C_BOLD}{MODEL_ID}{C_RESET} {C_DIM}(Unified GB10 Memory · NVFP4){C_RESET}")
    print(f"  {C_BOLD}Image Bridge:{C_RESET}    {C_CYAN}http://{SPARK_HOST}:{IMAGE_PORT}{C_RESET} {C_DIM}(Krea 2 RAW FP8){C_RESET}")
    print(f"  {C_DIM}─────────────────────────────────────────────────────────────────────────────{C_RESET}")
    print(f"  {C_DIM}Commands: {C_CYAN}/m{C_DIM} (catalog) · {C_CYAN}/image <prompt>{C_DIM} · {C_CYAN}/status{C_DIM} · {C_CYAN}/copy{C_DIM} · {C_CYAN}/c{C_DIM} · {C_CYAN}/exit{C_RESET}\n")

def chat(prompt, history=None):
    global last_response
    if history is None:
        history = []
    messages = [{"role": "system", "content": "You are an elite, uncensored AI pair programmer on NVIDIA DGX Spark."}]
    messages.extend(history)
    messages.append({"role": "user", "content": prompt})
    
    payload = json.dumps({
        "model": MODEL_ID,
        "messages": messages,
        "temperature": 0.7,
        "max_tokens": 4096,
        "stream": True
    }).encode("utf-8")
    
    req = urllib.request.Request(
        f"http://{SPARK_HOST}:{VLLM_PORT}/v1/chat/completions",
        data=payload,
        headers={"Content-Type": "application/json"}
    )
    
    print(f"{C_CYAN}╭─ [{MODEL_ID}] (DGX Spark GB10){C_RESET}")
    print(f"{C_CYAN}│{C_RESET} ", end="", flush=True)
    
    full_resp = []
    in_think = False
    token_count = 0
    start_time = time.time()
    
    try:
        with urllib.request.urlopen(req, timeout=90) as resp:
            for line in resp:
                line = line.decode("utf-8").strip()
                if line.startswith("data:"):
                    raw = line[5:].strip()
                    if raw == "[DONE]":
                        break
                    try:
                        delta = json.loads(raw)["choices"][0]["delta"].get("content", "")
                        if not delta:
                            continue
                        token_count += 1
                        if "<think>" in delta:
                            in_think = True
                            print(f"\n{C_DIM}💭 ── Reasoning Trace ──────────────────────────────{C_RESET}\n{C_DIM}", end="", flush=True)
                            continue
                        if "</think>" in delta:
                            in_think = False
                            print(f"{C_RESET}\n{C_DIM}────────────────────────────────────────────────────{C_RESET}\n{C_CYAN}│{C_RESET} ", end="", flush=True)
                            continue
                        if in_think:
                            print(f"{C_DIM}{delta}{C_RESET}", end="", flush=True)
                        else:
                            if "\n" in delta:
                                delta_formatted = delta.replace("\n", f"\n{C_CYAN}│{C_RESET} ")
                                print(delta_formatted, end="", flush=True)
                            else:
                                print(delta, end="", flush=True)
                        full_resp.append(delta)
                    except Exception:
                        pass
        elapsed = max(0.1, time.time() - start_time)
        tok_per_sec = round(token_count / elapsed, 1)
        print(f"\n{C_CYAN}╰─ [{token_count} tokens · {tok_per_sec} tok/s · {round(elapsed, 2)}s]{C_RESET}\n")
    except Exception as e:
        print(f"\n{C_RED}Error connecting to Spark vLLM: {e}{C_RESET}\n")
        
    last_response = "".join(full_resp)
    return last_response

def image(prompt):
    print(f"\n{C_BOLD}{C_MAGENTA}🎨 [Krea 2 RAW FP8]{C_RESET} Dispatching synthesis job to {C_CYAN}http://{SPARK_HOST}:{IMAGE_PORT}{C_RESET}...")
    print(f"  {C_DIM}Prompt: \"{prompt}\"{C_RESET}")
    print(f"  {C_YELLOW}⏳ Generating 1024x1024 raw canvas (24 steps)...{C_RESET} ", end="", flush=True)
    
    payload = json.dumps({
        "prompt": prompt,
        "model": "krea2-raw-fp8",
        "size": "1024x1024",
        "response_format": "b64_json"
    }).encode("utf-8")
    req = urllib.request.Request(
        f"http://{SPARK_HOST}:{IMAGE_PORT}/v1/images/generations",
        data=payload,
        headers={"Content-Type": "application/json"}
    )
    try:
        t0 = time.time()
        with urllib.request.urlopen(req, timeout=120) as resp:
            data = json.loads(resp.read().decode("utf-8"))
            import base64
            b64 = data["data"][0]["b64_json"]
            out_dir = os.path.expanduser("~/Pictures/Spark_Images")
            os.makedirs(out_dir, exist_ok=True)
            out_path = os.path.join(out_dir, f"spark_{int(time.time())}.png")
            with open(out_path, "wb") as f:
                f.write(base64.b64decode(b64))
            print(f"{C_GREEN}DONE ({round(time.time() - t0, 1)}s)!{C_RESET}")
            print(f"  {C_GREEN}✔ Saved:{C_RESET} {C_BOLD}{out_path}{C_RESET}\n")
            os.system(f'start "" "{out_path}"')
    except Exception as e:
        print(f"\n{C_RED}Image error: {e}{C_RESET}\n")

def copy_to_clipboard(text):
    if not text:
        print(f"{C_YELLOW}○ No text to copy.{C_RESET}\n")
        return
    try:
        import subprocess
        subprocess.run(["clip"], input=text.encode("utf-16"), check=True)
        print(f"{C_GREEN}✔ Copied last response to clipboard!{C_RESET}\n")
    except Exception as e:
        print(f"{C_RED}Clipboard error: {e}{C_RESET}\n")

if __name__ == "__main__":
    if len(sys.argv) > 1:
        if sys.argv[1] == "image":
            image(" ".join(sys.argv[2:]))
        else:
            chat(" ".join(sys.argv[1:]))
    else:
        print_banner()
        history = []
        while True:
            try:
                p = input(f"{C_GREEN}⚡ [Spark:{MODEL_ID}]{C_RESET} ❯ ").strip()
                if not p:
                    continue
                if p.lower() in ["exit", "quit", "q", ":q"]:
                    print(f"{C_DIM}Goodbye!{C_RESET}")
                    break
                if p.startswith("/image "):
                    image(p[7:].strip())
                elif p.lower() == "/copy":
                    copy_to_clipboard(last_response)
                elif p.lower() in ["/c", "/clear"]:
                    history = []
                    print_banner()
                    print(f"{C_GREEN}✔ Cleared conversation session.{C_RESET}\n")
                elif p.lower() in ["/mobile", "/web"]:
                    url = f"http://{SPARK_HOST}:5173/spark-mobile.html"
                    print(f"{C_CYAN}Launching mobile web console: {url}{C_RESET}")
                    os.system(f'start "" "{url}"')
                else:
                    ans = chat(p, history)
                    if ans:
                        history.append({"role": "user", "content": p})
                        history.append({"role": "assistant", "content": ans})
            except (KeyboardInterrupt, EOFError):
                print(f"\n{C_DIM}Session terminated.{C_RESET}")
                break
'@
[System.IO.File]::WriteAllText("$InstallDir\spark_core.py", $PythonCore, [System.Text.Encoding]::UTF8)

# ------------------------------------------------------------------------------
# STEP 5: WINDOWS EXECUTABLES (.bat) WITH ZERO-DEPENDENCY AUTO-DETECTION
# ------------------------------------------------------------------------------

# spark.bat: checks for real working Python; falls back to pure PowerShell
$BatSpark = @'
@echo off
setlocal
set "REAL_PY="
where python >nul 2>&1
if %ERRORLEVEL% equ 0 (
    python -c "import sys; print(sys.version)" >nul 2>&1
    if %ERRORLEVEL% equ 0 set "REAL_PY=python"
)
if not defined REAL_PY (
    where py >nul 2>&1
    if %ERRORLEVEL% equ 0 (
        py -3 -c "import sys; print(sys.version)" >nul 2>&1
        if %ERRORLEVEL% equ 0 set "REAL_PY=py -3"
    )
)

if defined REAL_PY (
    %REAL_PY% "%~dp0..\spark_core.py" %*
) else (
    powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0..\spark.ps1" %*
)
'@
[System.IO.File]::WriteAllText("$BinDir\spark.bat", $BatSpark, [System.Text.Encoding]::ASCII)

# spark-image.bat
$BatImage = @'
@echo off
setlocal
set "REAL_PY="
where python >nul 2>&1
if %ERRORLEVEL% equ 0 (
    python -c "import sys; print(sys.version)" >nul 2>&1
    if %ERRORLEVEL% equ 0 set "REAL_PY=python"
)
if not defined REAL_PY (
    where py >nul 2>&1
    if %ERRORLEVEL% equ 0 (
        py -3 -c "import sys; print(sys.version)" >nul 2>&1
        if %ERRORLEVEL% equ 0 set "REAL_PY=py -3"
    )
)

if defined REAL_PY (
    %REAL_PY% "%~dp0..\spark_core.py" image %*
) else (
    powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0..\spark-image.ps1" %*
)
'@
[System.IO.File]::WriteAllText("$BinDir\spark-image.bat", $BatImage, [System.Text.Encoding]::ASCII)

# spark-status.bat
$BatStatus = "@echo off`r`npowershell.exe -NoProfile -ExecutionPolicy Bypass -File `"%~dp0..\spark-status.ps1`" %*"
[System.IO.File]::WriteAllText("$BinDir\spark-status.bat", $BatStatus, [System.Text.Encoding]::ASCII)

# spark-mobile.bat
$BatMobile = "@echo off`r`nstart http://${ViteHost}:5173/spark-mobile.html"
[System.IO.File]::WriteAllText("$BinDir\spark-mobile.bat", $BatMobile, [System.Text.Encoding]::ASCII)

# spark-web.bat
$BatWeb = "@echo off`r`nstart http://${FoundHost}:17325/"
[System.IO.File]::WriteAllText("$BinDir\spark-web.bat", $BatWeb, [System.Text.Encoding]::ASCII)

# Update Windows User PATH & Current Process PATH
$UserPath = [Environment]::GetEnvironmentVariable("Path", "User")
if ($UserPath -notlike "*$BinDir*") {
    $NewPath = if ([string]::IsNullOrWhiteSpace($UserPath)) { $BinDir } else { "$UserPath;$BinDir" }
    [Environment]::SetEnvironmentVariable("Path", $NewPath, "User")
    Write-Host "  ${C_GREEN}✔ Added $BinDir to Windows User PATH.${C_RESET}"
}
# Make commands immediately available in the current active PowerShell session
if ($env:Path -notlike "*$BinDir*") {
    $env:Path = "$env:Path;$BinDir"
}

Write-Host "`n${C_GREEN}${C_BOLD}================================================================${C_RESET}"
Write-Host "${C_GREEN}${C_BOLD}🎉 SPARK CLIENT SETUP COMPLETE FOR WINDOWS!${C_RESET}"
Write-Host "${C_GREEN}${C_BOLD}================================================================${C_RESET}"
Write-Host "  ${C_BOLD}Connected Host:${C_RESET} ${C_CYAN}$FoundHost${C_RESET}"
Write-Host "`n  ${C_BOLD}Available Commands (ready now in this shell & all new windows):${C_RESET}"
Write-Host "    ${C_GREEN}${C_BOLD}spark${C_RESET}                   - Launch Interactive Cyberpunk CLI REPL"
Write-Host "    ${C_GREEN}${C_BOLD}spark `"Why open AI?`"${C_RESET}    - Instant one-shot query"
Write-Host "    ${C_GREEN}${C_BOLD}spark-image `"cat`"${C_RESET}       - Krea 2 RAW image generation"
Write-Host "    ${C_GREEN}${C_BOLD}spark-status${C_RESET}            - Microservice health radar"
Write-Host "    ${C_GREEN}${C_BOLD}spark-mobile${C_RESET}            - Launch Mobile Web Studio"
Write-Host "    ${C_GREEN}${C_BOLD}spark-web${C_RESET}               - Open Spark Controller Dashboard"
Write-Host "`n  ${C_DIM}Mobile URL: http://${ViteHost}:5173/spark-mobile.html${C_RESET}`n"
