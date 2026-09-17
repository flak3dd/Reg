# ==============================================================================
# SPARK TERMINAL CLI REPL (PowerShell Native)
# ==============================================================================
# Direct CLI execution without installer:
#   powershell -ExecutionPolicy Bypass -File spark.ps1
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
        $payload = @{ prompt = $imgPrompt; model = "krea2-raw-fp8"; size = "1024x1024"; response_format = "b64_json" } | ConvertTo-Json -Compress
        Write-Host "  ${C_YEL}⏳ Generating image...${C_RESET} " -NoNewline
        try {
            $resp = Invoke-RestMethod -Uri "http://${SparkHost}:${ImagePort}/v1/images/generations" -Method Post -Body $payload -ContentType "application/json" -TimeoutSec 120
            $b64 = $resp.data[0].b64_json
            $outDir = "$env:USERPROFILE\Pictures\Spark_Images"
            if (-not (Test-Path $outDir)) { New-Item -ItemType Directory -Force -Path $outDir | Out-Null }
            $outPath = "$outDir\spark_$([DateTimeOffset]::UtcNow.ToUnixTimeSeconds()).png"
            [System.IO.File]::WriteAllBytes($outPath, [System.Convert]::FromBase64String($b64))
            Write-Host "${C_GREEN}✔ Saved: $outPath${C_RESET}`n"
            Start-Process $outPath
        } catch { Write-Host "${C_RED}Error: $_${C_RESET}`n" }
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
