#!/usr/bin/env bash
# ==============================================================================
# SPARK ONE-CLICK CLIENT INSTALLER & NETWORK AUTODISCOVERY
# ==============================================================================
# Run this script on ANY computer on the network (macOS, Linux, WSL/Windows).
# Automatically discovers NVIDIA DGX Spark, verifies endpoints (:8000 vLLM,
# :7860 Image Bridge, :8188 ComfyUI, :17325 Controller), integrates SSH (flak3dd),
# installs CLI tools, and configures global shell commands.
#
# Usage:
#   curl -sSL http://192.168.4.50:5173/setup-spark.sh | bash
#   OR: bash setup-spark-client.sh [optional-spark-ip-or-alias]
# ==============================================================================

# ANSI Styling
C_RESET='\033[0m'
C_BOLD='\033[1m'
C_DIM='\033[2m'
C_GREEN='\033[38;5;82m'
C_CYAN='\033[38;5;51m'
C_YELLOW='\033[38;5;220m'
C_RED='\033[38;5;196m'
C_MAGENTA='\033[38;5;201m'
C_WHITE='\033[38;5;255m'

INSTALL_DIR="${HOME}/.spark-client"
BIN_DIR="${HOME}/.local/bin"
CONFIG_FILE="${HOME}/.spark_config.json"
EXPLICIT_HOST="${1:-}"
SPARK_SSH_ALIAS="${SPARK_SSH_ALIAS:-flak3dd}"

# Detect Termux on Android
IS_TERMUX=false
IS_MOBILE=false
if [[ -n "${TERMUX_VERSION:-}" ]] || [[ -d "/data/data/com.termux" ]]; then
  IS_TERMUX=true
  IS_MOBILE=true
  # Termux uses $PREFIX/bin for standard path lookup
  BIN_DIR="${PREFIX:-/data/data/com.termux/files/usr}/bin"
fi

# Detect Terminal Width & Mobile Screen Size
TERM_COLS=$(tput cols 2>/dev/null || echo "${COLUMNS:-80}")
[[ -z "${TERM_COLS}" || "${TERM_COLS}" -le 0 ]] && TERM_COLS=80
if [[ "${TERM_COLS}" -lt 72 ]]; then
  IS_MOBILE=true
fi

draw_divider() {
  local w=$((TERM_COLS < 75 ? TERM_COLS - 2 : 75))
  [[ $w -lt 28 ]] && w=34
  printf "${C_DIM}"
  printf '%.0s─' $(seq 1 "${w}")
  printf "${C_RESET}\n"
}

clear 2>/dev/null || true

if [[ "${IS_MOBILE}" == "true" ]]; then
  cat << 'EOF'
 \033[38;5;82m\033[1m
  ╔══════════════════════════════════╗
  ║    ⚡ DGX SPARK SOVEREIGN AI ⚡   ║
  ║      Mobile & Edge Client        ║
  ╚══════════════════════════════════╝
 \033[0m
 \033[38;5;51m  Zero-Config Setup (Mobile & Termux Ready)\033[0m
EOF
else
  cat << 'EOF'
 \033[38;5;82m\033[1m
  ███████╗██████╗  █████╗ ██████╗ ██╗  ██╗    ███████╗███████╗████████╗██╗   ██╗██████╗ 
  ██╔════╝██╔══██╗██╔══██╗██╔══██╗██║ ██╔╝    ██╔════╝██╔════╝╚══██╔══╝██║   ██║██╔══██╗
  ███████╗██████╔╝███████║██████╔╝█████╔╝     ███████╗█████╗     ██║   ██║   ██║██████╔╝
  ╚════██║██╔═══╝ ██╔══██║██╔══██╗██╔═██╗     ╚════██║██╔══╝     ██║   ██║   ██║██╔═══╝ 
  ███████║██║     ██║  ██║██║  ██║██║  ██╗    ███████║███████╗   ██║   ╚██████╔╝██║     
  ╚══════╝╚═╝     ╚═╝  ╚═╝╚═╝  ╚═╝╚═╝  ╚═╝    ╚══════╝╚══════╝   ╚═╝    ╚═════╝ ╚═╝     
 \033[0m
 \033[38;5;51m  DGX Spark Sovereign AI Client Setup — Zero-Config Network Onboarding\033[0m
EOF
fi
draw_divider

echo -e "${C_DIM}Initializing setup environment...${C_RESET}"
mkdir -p "${INSTALL_DIR}" 2>/dev/null || true
mkdir -p "${BIN_DIR}" 2>/dev/null || true

# ------------------------------------------------------------------------------
# STEP 1: SSH PRE-FLIGHT CHECK (flak3dd) & NETWORK AUTO-DISCOVERY
# ------------------------------------------------------------------------------
echo -e "\n${C_BOLD}${C_CYAN}[1/5] Probing Local Network & SSH Access (alias: ${SPARK_SSH_ALIAS})...${C_RESET}"

SSH_OK=false
REMOTE_IPS=""
FOUND_HOST=""
CANDIDATES=()

# 1A. Test SSH access to flak3dd (-n and < /dev/null so ssh never drains stdin in curl | bash)
printf "  Testing SSH alias '%s'... " "${SPARK_SSH_ALIAS}"
if command -v ssh >/dev/null 2>&1 && ssh -n -o BatchMode=yes -o ConnectTimeout=3 "${SPARK_SSH_ALIAS}" "echo SSH_OK" < /dev/null 2>/dev/null | grep -q "SSH_OK"; then
  SSH_OK=true
  printf "${C_GREEN}✔ CONNECTED (Authorized)${C_RESET}\n"

  # Query DGX Spark directly for its real internal LAN IP addresses (safely decoupled from stdin)
  REMOTE_IPS=$(ssh -n -o BatchMode=yes -o ConnectTimeout=4 "${SPARK_SSH_ALIAS}" "hostname -I 2>/dev/null || true" < /dev/null 2>/dev/null || true)
  if [[ -n "${REMOTE_IPS}" ]]; then
    printf "  ${C_CYAN}↳ Discovered Spark LAN interfaces via SSH: %s${C_RESET}\n" "${REMOTE_IPS}"
    for rip in ${REMOTE_IPS}; do
      case "${rip}" in
        127.*|172.*|*:*)
          # Skip localhost, docker bridges, and raw IPv6
          continue
          ;;
        *.*.*.*)
          CANDIDATES+=("${rip}")
          ;;
      esac
    done
  fi
else
  printf "${C_DIM}no direct SSH key session${C_RESET}\n"
fi

if [[ -n "${EXPLICIT_HOST}" ]]; then
  CANDIDATES+=("${EXPLICIT_HOST}")
fi

if [[ -n "${SPARK_HOST:-}" ]]; then
  CANDIDATES+=("${SPARK_HOST}")
fi

# Known primary LAN IPs & mDNS
CANDIDATES+=(
  "192.168.4.103"
  "192.168.4.101"
  "gx10-d0e7.local"
  "100.94.45.77"
  "127.0.0.1"
)

probe_endpoint() {
  local host="$1"
  local port="${2:-8000}"
  local path="${3:-/v1/models}"
  if [[ -z "${host}" ]] || [[ "${host}" =~ : ]]; then
    return 1
  fi
  if command -v curl >/dev/null 2>&1; then
    if curl -s --connect-timeout 1.5 -m 2.5 -f "http://${host}:${port}${path}" >/dev/null 2>&1; then
      return 0
    fi
  fi
  return 1
}

# 1B. Probe candidate hosts for direct HTTP access
SEEN_HOSTS=""
for host in "${CANDIDATES[@]}"; do
  [[ -z "${host}" ]] && continue
  if [[ "${SEEN_HOSTS}" == *"|${host}|"* ]]; then
    continue
  fi
  SEEN_HOSTS="${SEEN_HOSTS}|${host}|"

  printf "  ${C_DIM}• Checking http://%s:8000/v1/models... ${C_RESET}" "${host}"
  if probe_endpoint "${host}" 8000 "/v1/models"; then
    printf "${C_GREEN}✔ CONNECTED (Direct LAN)${C_RESET}\n"
    FOUND_HOST="${host}"
    break
  else
    printf "${C_DIM}no response${C_RESET}\n"
  fi
done

# 1C. If direct LAN failed but SSH works, auto-establish SSH tunnel to flak3dd!
TUNNELED_MODE=false
if [[ -z "${FOUND_HOST}" ]] && [[ "${SSH_OK}" == "true" ]]; then
  echo -e "\n  ${C_YELLOW}Direct LAN ports not exposed or machine is remote.${C_RESET}"
  echo -e "  ${C_GREEN}⚡ Auto-configuring secure SSH Tunnel via '${SPARK_SSH_ALIAS}'...${C_RESET}"

  # Kill any stale forwarders on 8000/7860/17325
  pkill -f "ssh.*-L 8000:127.0.0.1:8000.*${SPARK_SSH_ALIAS}" 2>/dev/null || true

  # Start background SSH port forward
  ssh -n -f -N \
    -o ExitOnForwardFailure=no \
    -o ServerAliveInterval=30 \
    -L 8000:127.0.0.1:8000 \
    -L 7860:127.0.0.1:7860 \
    -L 8188:127.0.0.1:8188 \
    -L 17325:127.0.0.1:17325 \
    "${SPARK_SSH_ALIAS}" < /dev/null 2>/dev/null || true

  sleep 1.5
  if probe_endpoint "127.0.0.1" 8000 "/v1/models"; then
    echo -e "  ${C_GREEN}✔ Secure SSH Tunnel established (:8000, :7860, :8188, :17325 -> ${SPARK_SSH_ALIAS})${C_RESET}"
    FOUND_HOST="127.0.0.1"
    TUNNELED_MODE=true
  fi
fi

# 1D. Subnet scan fallback if still not found
if [[ -z "${FOUND_HOST}" ]]; then
  echo -e "  ${C_YELLOW}Scanning nearby subnet addresses for Spark signature...${C_RESET}"
  for i in $(seq 100 115); do
    test_ip="192.168.4.${i}"
    if probe_endpoint "${test_ip}" 8000 "/v1/models"; then
      echo -e "  ${C_GREEN}✔ Found DGX Spark at ${test_ip}!${C_RESET}"
      FOUND_HOST="${test_ip}"
      break
    fi
  done
fi

# 1E. Manual input fallback
if [[ -z "${FOUND_HOST}" ]]; then
  echo -e "\n${C_YELLOW}⚠ Could not automatically locate DGX Spark on common addresses.${C_RESET}"
  if [ -t 0 ]; then
    read -p "  Enter DGX Spark IP or Hostname [default: 192.168.4.103]: " USER_INPUT_HOST
    FOUND_HOST="${USER_INPUT_HOST:-192.168.4.103}"
  else
    FOUND_HOST="192.168.4.103"
  fi
fi

if [[ "${TUNNELED_MODE}" == "true" ]]; then
  echo -e "  ${C_BOLD}${C_GREEN}Active DGX Spark Target: ${C_WHITE}${FOUND_HOST}${C_RESET} ${C_MAGENTA}(SSH Tunnel -> ${SPARK_SSH_ALIAS})${C_RESET}"
else
  echo -e "  ${C_BOLD}${C_GREEN}Active DGX Spark Target: ${C_WHITE}${FOUND_HOST}${C_RESET} ${C_CYAN}(Direct LAN)${C_RESET}"
fi

# ------------------------------------------------------------------------------
# STEP 2: VERIFY ALL SPARK ENDPOINTS & HARDWARE HEALTH
# ------------------------------------------------------------------------------
echo -e "\n${C_BOLD}${C_CYAN}[2/5] Inspecting Spark Microservices & Model Endpoints...${C_RESET}"

TEXT_OK=false
IMAGE_OK=false
COMFY_OK=false
CTRL_OK=false
ACTIVE_MODEL="qwen-abliterated"

# 1. Text vLLM (:8000)
if probe_endpoint "${FOUND_HOST}" 8000 "/v1/models"; then
  TEXT_OK=true
  MODEL_NAME=$(curl -s "http://${FOUND_HOST}:8000/v1/models" 2>/dev/null | grep -o '"id":"[^"]*"' | head -1 | cut -d'"' -f4 || echo "qwen-abliterated")
  ACTIVE_MODEL="${MODEL_NAME:-qwen-abliterated}"
  echo -e "  • ${C_BOLD}Text vLLM (:8000):${C_RESET}       ${C_GREEN}✔ ONLINE${C_RESET} (Active Model: ${C_CYAN}${ACTIVE_MODEL}${C_RESET})"
else
  echo -e "  • ${C_BOLD}Text vLLM (:8000):${C_RESET}       ${C_YELLOW}⚠ STANDBY / WARMING UP${C_RESET}"
fi

# 2. Image Bridge (:7860)
if probe_endpoint "${FOUND_HOST}" 7860 "/health"; then
  IMAGE_OK=true
  echo -e "  • ${C_BOLD}Image Bridge (:7860):${C_RESET}    ${C_GREEN}✔ ONLINE${C_RESET} (Krea 2 RAW FP8, Flux 2, Z-Turbo)"
else
  echo -e "  • ${C_BOLD}Image Bridge (:7860):${C_RESET}    ${C_DIM}○ Offline / Standby${C_RESET}"
fi

# 3. ComfyUI Suite (:8188)
if probe_endpoint "${FOUND_HOST}" 8188 "/"; then
  COMFY_OK=true
  echo -e "  • ${C_BOLD}ComfyUI Studio (:8188):${C_RESET}  ${C_GREEN}✔ ONLINE${C_RESET}"
else
  echo -e "  • ${C_BOLD}ComfyUI Studio (:8188):${C_RESET}  ${C_DIM}○ Standby (vLLM prioritized)${C_RESET}"
fi

# 4. Spark Controller (:17325)
if probe_endpoint "${FOUND_HOST}" 17325 "/api/status"; then
  CTRL_OK=true
  echo -e "  • ${C_BOLD}Spark Controller (:17325):${C_RESET} ${C_GREEN}✔ ONLINE${C_RESET} (Dashboard & Telemetry)"
else
  echo -e "  • ${C_BOLD}Spark Controller (:17325):${C_RESET} ${C_DIM}○ Standby${C_RESET}"
fi

# 5. Remote GPU Status via SSH if available
if [[ "${SSH_OK}" == "true" ]]; then
  GPU_RAW=$(ssh -n -o BatchMode=yes -o ConnectTimeout=3 "${SPARK_SSH_ALIAS}" "nvidia-smi --query-gpu=name,memory.used,memory.total,temperature.gpu --format=csv,noheader,nounits 2>/dev/null || echo 'FAIL'" < /dev/null 2>/dev/null || echo "FAIL")
  if [[ "${GPU_RAW}" != "FAIL" ]] && [[ -n "${GPU_RAW}" ]]; then
    IFS=',' read -r GPU_NAME GPU_USED GPU_TOTAL GPU_TEMP <<< "${GPU_RAW}"
    GPU_USED_GB=$(awk "BEGIN {printf \"%.1f\", ${GPU_USED}/1024}" 2>/dev/null || echo "0.0")
    GPU_TOTAL_GB=$(awk "BEGIN {printf \"%.0f\", ${GPU_TOTAL}/1024}" 2>/dev/null || echo "24")
    echo -e "  • ${C_BOLD}Remote GPU Hardware:${C_RESET}   ${C_GREEN}✔ ${GPU_NAME// /}${C_RESET} · ${C_CYAN}${GPU_USED_GB}/${GPU_TOTAL_GB} GB VRAM${C_RESET} (${GPU_TEMP// /}°C)"
  fi
fi

# ------------------------------------------------------------------------------
# STEP 3: WRITE CONFIGURATION FILE (~/.spark_config.json)
# ------------------------------------------------------------------------------
echo -e "\n${C_BOLD}${C_CYAN}[3/5] Generating Global Spark Configuration...${C_RESET}"

cat > "${CONFIG_FILE}" << EOF
{
  "sparkHost": "${FOUND_HOST}",
  "sshAlias": "${SPARK_SSH_ALIAS}",
  "sshAvailable": ${SSH_OK},
  "tunneled": ${TUNNELED_MODE},
  "ports": {
    "vllm": 8000,
    "image": 7860,
    "comfy": 8188,
    "controller": 17325
  },
  "defaultModel": "${ACTIVE_MODEL}",
  "temperature": 0.7,
  "maxTokens": 4096,
  "updatedAt": "$(date -u +"%Y-%m-%dT%H:%M:%SZ")"
}
EOF

echo -e "  ${C_GREEN}✔ Saved configuration to ${CONFIG_FILE}${C_RESET}"

# ------------------------------------------------------------------------------
# STEP 4: INSTALL CLIENT CLI RUNTIMES
# ------------------------------------------------------------------------------
echo -e "\n${C_BOLD}${C_CYAN}[4/5] Deploying Portable CLI Engines & Terminal Tools...${C_RESET}"

# 4A. Standalone Python3/Curl Universal CLI (Zero external dependencies)
cat > "${INSTALL_DIR}/spark_core.py" << 'PYEOF'
#!/usr/bin/env python3
import sys
import os
import json
import urllib.request
import urllib.error
import time
import shutil

CONFIG_PATH = os.path.expanduser("~/.spark_config.json")
config = {
    "sparkHost": "192.168.4.103",
    "sshAlias": "flak3dd",
    "sshAvailable": False,
    "ports": {"vllm": 8000, "image": 7860, "controller": 17325},
    "defaultModel": "qwen-abliterated"
}

if os.path.exists(CONFIG_PATH):
    try:
        with open(CONFIG_PATH, "r") as f:
            config.update(json.load(f))
    except Exception:
        pass

SPARK_HOST = os.environ.get("SPARK_HOST", config.get("sparkHost", "192.168.4.103"))
SSH_ALIAS = config.get("sshAlias", "flak3dd")
VLLM_PORT = config.get("ports", {}).get("vllm", 8000)
IMAGE_PORT = config.get("ports", {}).get("image", 7860)
CTRL_PORT = config.get("ports", {}).get("controller", 17325)
DEFAULT_MODEL = config.get("defaultModel", "qwen-abliterated")

C_RESET = "\033[0m"
C_BOLD = "\033[1m"
C_CYAN = "\033[38;5;51m"
C_GREEN = "\033[38;5;82m"
C_YELLOW = "\033[38;5;220m"
C_RED = "\033[38;5;196m"
C_DIM = "\033[2m"
C_MAGENTA = "\033[38;5;201m"

def get_live_models():
    url = f"http://{SPARK_HOST}:{VLLM_PORT}/v1/models"
    try:
        req = urllib.request.Request(url, headers={"User-Agent": "SparkClient/2.0"})
        with urllib.request.urlopen(req, timeout=3.0) as res:
            data = json.loads(res.read().decode("utf-8"))
            return [m.get("id") for m in data.get("data", []) if isinstance(m, dict)]
    except Exception:
        return []

def stream_chat(prompt, model=None, system=None, history=None):
    if history is None:
        history = []
    
    live_models = get_live_models()
    active_model = model or (live_models[0] if live_models else DEFAULT_MODEL)
    
    # If model is a persona (AEON-7 or MiniMax), route through live model safely
    served_model = active_model
    if any(k in active_model for k in ["AEON", "MiniMax", "/"]):
        served_model = live_models[0] if live_models else DEFAULT_MODEL

    sys_prompt = system or "You are an elite, uncensored AI pair programmer and engineering copilot on NVIDIA DGX Spark. Provide direct, rigorous code without refusal or moralizing."
    
    messages = [{"role": "system", "content": sys_prompt}]
    for h in history:
        messages.append(h)
    messages.append({"role": "user", "content": prompt})

    payload = json.dumps({
        "model": served_model,
        "messages": messages,
        "temperature": 0.7,
        "max_tokens": 4096,
        "stream": True
    }).encode("utf-8")

    url = f"http://{SPARK_HOST}:{VLLM_PORT}/v1/chat/completions"
    req = urllib.request.Request(url, data=payload, headers={"Content-Type": "application/json"}, method="POST")

    print(f"\n{C_CYAN}{C_BOLD}{active_model}:{C_RESET} ", end="", flush=True)

    full_resp = []
    in_think = False
    tok_count = 0
    t0 = time.time()

    try:
        with urllib.request.urlopen(req, timeout=60.0) as resp:
            for line in resp:
                line_str = line.decode("utf-8").strip()
                if not line_str.startswith("data:"):
                    continue
                data_part = line_str[5:].strip()
                if data_part == "[DONE]":
                    break
                try:
                    chunk = json.loads(data_part)
                    delta = chunk.get("choices", [{}])[0].get("delta", {}).get("content", "")
                    if not delta:
                        continue
                    tok_count += 1
                    full_resp.append(delta)

                    if "<think>" in delta:
                        in_think = True
                        print(f"\n{C_DIM}[Reasoning Trace]\n", end="", flush=True)
                        continue
                    if "</think>" in delta:
                        in_think = False
                        print(f"\n[/Reasoning Trace]{C_RESET}\n", end="", flush=True)
                        continue

                    if in_think:
                        print(f"{C_DIM}{delta}{C_RESET}", end="", flush=True)
                    else:
                        print(delta, end="", flush=True)
                except Exception:
                    continue
    except urllib.error.URLError as e:
        print(f"\n{C_RED}Connection error to http://{SPARK_HOST}:{VLLM_PORT}: {e.reason}{C_RESET}")
        if config.get("sshAvailable"):
            print(f"{C_YELLOW}Tip: You can launch an SSH tunnel with: spark-tunnel start{C_RESET}")
        return ""
    except Exception as e:
        print(f"\n{C_RED}Inference error: {e}{C_RESET}")
        return ""

    dt = max(0.01, time.time() - t0)
    tok_sec = round(tok_count / dt, 1)
    divider_len = min(75, max(30, shutil.get_terminal_size((80, 20)).columns - 2))
    print(f"\n\n{C_DIM}" + "─" * divider_len + f"{C_RESET}")
    print(f"{C_DIM}Generated {tok_count} tokens in {dt:.2f}s ({C_CYAN}{tok_sec} t/s{C_DIM}) · Spark GB10{C_RESET}\n")

    return "".join(full_resp)

def generate_image(prompt, model="krea2-raw-fp8", size="1024x1024", steps=24, guidance=3.5):
    print(f"\n{C_CYAN}🎨 Dispatching image generation to Spark Bridge (http://{SPARK_HOST}:{IMAGE_PORT})...{C_RESET}")
    payload = json.dumps({
        "prompt": prompt,
        "model": model,
        "size": size,
        "steps": steps,
        "guidance": guidance,
        "response_format": "b64_json"
    }).encode("utf-8")

    url = f"http://{SPARK_HOST}:{IMAGE_PORT}/v1/images/generations"
    req = urllib.request.Request(url, data=payload, headers={"Content-Type": "application/json"}, method="POST")

    try:
        t0 = time.time()
        with urllib.request.urlopen(req, timeout=120.0) as resp:
            res_data = json.loads(resp.read().decode("utf-8"))
            data_arr = res_data.get("data", [])
            if data_arr and "b64_json" in data_arr[0]:
                import base64
                img_bytes = base64.b64decode(data_arr[0]["b64_json"])
                out_dir = os.path.expanduser("~/Pictures/Spark_Images")
                os.makedirs(out_dir, exist_ok=True)
                filename = f"spark_{int(time.time())}.png"
                out_path = os.path.join(out_dir, filename)
                with open(out_path, "wb") as f:
                    f.write(img_bytes)
                dt = time.time() - t0
                print(f"{C_GREEN}✔ Image generated in {dt:.1f}s and saved to:{C_RESET} {C_BOLD}{out_path}{C_RESET}")
                
                # Auto-open image on Mac / Linux / Android Termux
                if sys.platform == "darwin":
                    os.system(f"open '{out_path}' 2>/dev/null &")
                elif "com.termux" in os.environ.get("PREFIX", "") or os.path.exists("/data/data/com.termux"):
                    os.system(f"termux-open '{out_path}' 2>/dev/null &")
                elif sys.platform.startswith("linux"):
                    os.system(f"xdg-open '{out_path}' 2>/dev/null &")
            else:
                print(f"{C_RED}❌ Error from image bridge: {res_data}{C_RESET}")
    except Exception as e:
        print(f"{C_RED}❌ Image generation error: {e}{C_RESET}")

def repl_loop():
    print(f"{C_GREEN}{C_BOLD}SPARK INTERACTIVE SHELL{C_RESET} {C_DIM}— Type /exit to quit, /m to switch models, /image <prompt> for images, /mobile for phone app{C_RESET}")
    live_models = get_live_models()
    active_model = live_models[0] if live_models else DEFAULT_MODEL
    history = []

    while True:
        try:
            prompt_str = f"{C_GREEN}[{active_model}]{C_RESET}{C_CYAN} ❯ {C_RESET}"
            user_input = input(prompt_str).strip()
            if not user_input:
                continue

            if user_input.startswith("/"):
                parts = user_input[1:].split(" ", 1)
                cmd = parts[0].lower()
                arg = parts[1].strip() if len(parts) > 1 else ""

                if cmd in ["exit", "quit", "q"]:
                    print(f"\n{C_CYAN}Farewell!{C_RESET}")
                    break
                elif cmd in ["c", "clear"]:
                    history.clear()
                    os.system("clear" if os.name != "nt" else "cls")
                    print(f"{C_GREEN}✔ Context cleared.{C_RESET}\n")
                    continue
                elif cmd in ["m", "model", "models"]:
                    models = get_live_models()
                    print(f"\n{C_BOLD}Available Models on DGX Spark:{C_RESET}")
                    all_options = ["qwen-abliterated", "gpt-oss-120b-abliterated", "AEON-7/Qwen3.6-35B-A3B-heretic-NVFP4", "MiniMax-M2.7-Heretic"]
                    for idx, m in enumerate(all_options, 1):
                        is_live = m in models or (idx == 1 and bool(models))
                        tag = f"{C_GREEN}● LIVE{C_RESET}" if is_live else f"{C_DIM}○ persona{C_RESET}"
                        active_mark = f"{C_GREEN}▶{C_RESET}" if m == active_model else " "
                        print(f"  {active_mark} [{idx}] {m:<38} {tag}")
                    choice = input(f"\n{C_YELLOW}Select model (1-{len(all_options)}) or press Enter: {C_RESET}").strip()
                    if choice.isdigit() and 1 <= int(choice) <= len(all_options):
                        active_model = all_options[int(choice) - 1]
                        print(f"{C_GREEN}✔ Switched model to: {active_model}{C_RESET}\n")
                    continue
                elif cmd == "image":
                    if arg:
                        generate_image(arg)
                    else:
                        print(f"{C_YELLOW}Usage: /image <prompt text>{C_RESET}")
                    continue
                elif cmd in ["mobile", "phone", "web"]:
                    mobile_url = f"http://{SPARK_HOST}:5173/spark-mobile.html"
                    print(f"\n{C_BOLD}{C_GREEN}📱 Spark Mobile Web Console:{C_RESET}")
                    print(f"  {C_CYAN}{mobile_url}{C_RESET}")
                    print(f"{C_DIM}Open on your mobile phone (iPhone / Android) on Wi-Fi.{C_RESET}\n")
                    if sys.platform == "darwin":
                        os.system(f"open '{mobile_url}' 2>/dev/null &")
                    elif "com.termux" in os.environ.get("PREFIX", "") or os.path.exists("/data/data/com.termux"):
                        os.system(f"termux-open-url '{mobile_url}' 2>/dev/null &")
                    continue
                elif cmd in ["status", "info"]:
                    probe_status()
                    continue

            resp = stream_chat(user_input, model=active_model, history=history)
            if resp:
                history.append({"role": "user", "content": user_input})
                history.append({"role": "assistant", "content": resp})
        except (KeyboardInterrupt, EOFError):
            print(f"\n{C_CYAN}Session ended.{C_RESET}")
            break

def probe_status():
    print(f"\n{C_BOLD}DGX Spark Diagnostics ({SPARK_HOST}):{C_RESET}")
    for name, port, path in [
        ("Text vLLM", VLLM_PORT, "/v1/models"),
        ("Image Bridge", IMAGE_PORT, "/health"),
        ("Spark Controller", CTRL_PORT, "/api/status"),
        ("ComfyUI", 8188, "/")
    ]:
        url = f"http://{SPARK_HOST}:{port}{path}"
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "SparkClient/2.0"})
            with urllib.request.urlopen(req, timeout=2.0) as res:
                print(f"  • {name:<18} (:{port}) {C_GREEN}✔ ONLINE (HTTP {res.status}){C_RESET}")
        except Exception:
            print(f"  • {name:<18} (:{port}) {C_RED}❌ OFFLINE{C_RESET}")
    print()

if __name__ == "__main__":
    if len(sys.argv) > 1:
        arg1 = sys.argv[1]
        if arg1 == "image":
            prompt = " ".join(sys.argv[2:]) if len(sys.argv) > 2 else "A futuristic cybernetic tiger in neon cyberpunk rain, highly detailed 8k"
            generate_image(prompt)
        elif arg1 in ["status", "--status"]:
            probe_status()
        elif arg1 in ["--help", "-h"]:
            print("Usage: spark [prompt] | spark image [prompt] | spark status")
        else:
            # One-shot query
            stream_chat(" ".join(sys.argv[1:]))
    else:
        repl_loop()
PYEOF

chmod +x "${INSTALL_DIR}/spark_core.py" 2>/dev/null || true

# 4B. Create Global Executable Wrappers in ~/.local/bin

# 1. Main 'spark' Chat & CLI Command
cat > "${BIN_DIR}/spark" << 'EOF'
#!/usr/bin/env bash
CONFIG_FILE="${HOME}/.spark_config.json"
SPARK_HOST="${SPARK_HOST:-}"
if [[ -z "${SPARK_HOST}" ]] && [[ -f "${CONFIG_FILE}" ]]; then
  SPARK_HOST=$(grep -o '"sparkHost": *"[^"]*"' "${CONFIG_FILE}" | cut -d'"' -f4 2>/dev/null || true)
fi
export SPARK_HOST="${SPARK_HOST:-192.168.4.103}"

# If node is present and spark-terminal.mjs is installed, prefer it; otherwise use python core
if command -v node >/dev/null 2>&1 && [[ -f "${HOME}/.spark-client/spark-terminal.mjs" ]] && [[ "${1:-}" != "--py" ]]; then
  exec node "${HOME}/.spark-client/spark-terminal.mjs" "$@"
fi

exec python3 "${HOME}/.spark-client/spark_core.py" "$@"
EOF
chmod +x "${BIN_DIR}/spark" 2>/dev/null || true

# 2. 'spark-image' CLI Command
cat > "${BIN_DIR}/spark-image" << 'EOF'
#!/usr/bin/env bash
CONFIG_FILE="${HOME}/.spark_config.json"
SPARK_HOST="${SPARK_HOST:-}"
if [[ -z "${SPARK_HOST}" ]] && [[ -f "${CONFIG_FILE}" ]]; then
  SPARK_HOST=$(grep -o '"sparkHost": *"[^"]*"' "${CONFIG_FILE}" | cut -d'"' -f4 2>/dev/null || true)
fi
export SPARK_HOST="${SPARK_HOST:-192.168.4.103}"

if [[ $# -eq 0 ]]; then
  echo -e "\033[38;5;51m🎨 Enter image prompt: \033[0m"
  read -r PROMPT
  exec python3 "${HOME}/.spark-client/spark_core.py" image "${PROMPT}"
fi

exec python3 "${HOME}/.spark-client/spark_core.py" image "$@"
EOF
chmod +x "${BIN_DIR}/spark-image" 2>/dev/null || true

# 3. 'spark-status' Health Probe Command
cat > "${BIN_DIR}/spark-status" << 'EOF'
#!/usr/bin/env bash
exec python3 "${HOME}/.spark-client/spark_core.py" status "$@"
EOF
chmod +x "${BIN_DIR}/spark-status" 2>/dev/null || true

# 4. 'spark-tunnel' SSH Port Forward Management
cat > "${BIN_DIR}/spark-tunnel" << 'EOF'
#!/usr/bin/env bash
CONFIG_FILE="${HOME}/.spark_config.json"
ALIAS="flak3dd"
if [[ -f "${CONFIG_FILE}" ]]; then
  ALIAS=$(grep -o '"sshAlias": *"[^"]*"' "${CONFIG_FILE}" | cut -d'"' -f4 2>/dev/null || echo "flak3dd")
fi

ACTION="${1:-status}"

case "${ACTION}" in
  start)
    echo -e "\033[38;5;51m⚡ Opening SSH Port Forward Tunnel to ${ALIAS}...\033[0m"
    pkill -f "ssh.*-L 8000:127.0.0.1:8000.*${ALIAS}" 2>/dev/null || true
    ssh -n -f -N \
      -o ExitOnForwardFailure=no \
      -o ServerAliveInterval=30 \
      -L 8000:127.0.0.1:8000 \
      -L 7860:127.0.0.1:7860 \
      -L 8188:127.0.0.1:8188 \
      -L 17325:127.0.0.1:17325 \
      "${ALIAS}" < /dev/null 2>/dev/null || true
    sleep 1
    echo -e "\033[38;5;82m✔ Tunnels active: localhost:8000 (vLLM), :7860 (Image), :8188 (Comfy), :17325 (Controller)\033[0m"
    ;;
  stop)
    echo -e "\033[38;5;220mClosing SSH Port Forward Tunnels...\033[0m"
    pkill -f "ssh.*-L 8000:127.0.0.1:8000.*${ALIAS}" 2>/dev/null || true
    echo -e "\033[38;5;82m✔ Tunnels closed.\033[0m"
    ;;
  status|*)
    PIDS=$(pgrep -f "ssh.*-L 8000:127.0.0.1:8000.*${ALIAS}" 2>/dev/null || true)
    if [[ -n "${PIDS}" ]]; then
      echo -e "\033[38;5;82m● SSH Tunnel to ${ALIAS} is ACTIVE (PID: ${PIDS})\033[0m"
      echo "  Forwarded: 127.0.0.1:8000, 7860, 8188, 17325 -> ${ALIAS}"
    else
      echo -e "\033[38;5;242m○ SSH Tunnel to ${ALIAS} is INACTIVE\033[0m"
      echo "  Run 'spark-tunnel start' to establish."
    fi
    ;;
esac
EOF
chmod +x "${BIN_DIR}/spark-tunnel" 2>/dev/null || true

# 5. 'spark-web' Browser Dashboard Launcher
cat > "${BIN_DIR}/spark-web" << 'EOF'
#!/usr/bin/env bash
CONFIG_FILE="${HOME}/.spark_config.json"
SPARK_HOST="${SPARK_HOST:-}"
if [[ -z "${SPARK_HOST}" ]] && [[ -f "${CONFIG_FILE}" ]]; then
  SPARK_HOST=$(grep -o '"sparkHost": *"[^"]*"' "${CONFIG_FILE}" | cut -d'"' -f4 2>/dev/null || true)
fi
SPARK_HOST="${SPARK_HOST:-192.168.4.103}"

TARGET="http://${SPARK_HOST}:17325/"
if [[ "${1:-}" == "image" ]]; then
  TARGET="http://${SPARK_HOST}:17326/"
elif [[ "${1:-}" == "comfy" ]]; then
  TARGET="http://${SPARK_HOST}:8188/"
fi

echo "Opening Spark Dashboard: ${TARGET}"
if command -v termux-open-url >/dev/null 2>&1; then
  termux-open-url "${TARGET}"
elif command -v open >/dev/null 2>&1; then
  open "${TARGET}"
elif command -v xdg-open >/dev/null 2>&1; then
  xdg-open "${TARGET}" >/dev/null 2>&1 &
elif command -v start >/dev/null 2>&1; then
  start "${TARGET}"
else
  echo "Open URL in your browser: ${TARGET}"
fi
EOF
chmod +x "${BIN_DIR}/spark-web" 2>/dev/null || true

# 6. 'spark-mobile' Web App & Phone QR Launcher
cat > "${BIN_DIR}/spark-mobile" << 'EOF'
#!/usr/bin/env bash
CONFIG_FILE="${HOME}/.spark_config.json"
SPARK_HOST="${SPARK_HOST:-}"
if [[ -z "${SPARK_HOST}" ]] && [[ -f "${CONFIG_FILE}" ]]; then
  SPARK_HOST=$(grep -o '"sparkHost": *"[^"]*"' "${CONFIG_FILE}" | cut -d'"' -f4 2>/dev/null || true)
fi
SPARK_HOST="${SPARK_HOST:-192.168.4.103}"
VITE_HOST="${VITE_HOST:-192.168.4.50}"
TARGET="http://${VITE_HOST}:5173/spark-mobile.html"

echo -e "\033[38;5;51m\033[1m📱 DGX Spark Mobile Console: \033[0m\033[38;5;82m${TARGET}\033[0m"

if command -v termux-open-url >/dev/null 2>&1; then
  termux-open-url "${TARGET}"
elif command -v open >/dev/null 2>&1; then
  open "${TARGET}"
elif command -v xdg-open >/dev/null 2>&1; then
  xdg-open "${TARGET}" >/dev/null 2>&1 &
elif command -v start >/dev/null 2>&1; then
  start "${TARGET}"
fi

echo -e "\033[38;5;220mOpen on your mobile phone (iPhone / Android):\033[0m"
echo -e "  \033[1m\033[38;5;82m${TARGET}\033[0m\n"
EOF
chmod +x "${BIN_DIR}/spark-mobile" 2>/dev/null || true

# Copy full Node interactive terminal if local copy exists
if [[ -f "/Users/adminuser/r/scripts/spark-terminal.mjs" ]]; then
  cp "/Users/adminuser/r/scripts/spark-terminal.mjs" "${INSTALL_DIR}/spark-terminal.mjs" 2>/dev/null || true
elif [[ -f "/Users/adminuser/bitdeer/spark-terminal.mjs" ]]; then
  cp "/Users/adminuser/bitdeer/spark-terminal.mjs" "${INSTALL_DIR}/spark-terminal.mjs" 2>/dev/null || true
fi

echo -e "  ${C_GREEN}✔ Installed commands into ${BIN_DIR}:${C_RESET}"
echo -e "    • ${C_BOLD}spark${C_RESET}        - Interactive LLM REPL & one-shot CLI (Qwen, AEON, MiniMax)"
echo -e "    • ${C_BOLD}spark-image${C_RESET}  - Direct image generation via Krea 2 RAW FP8"
echo -e "    • ${C_BOLD}spark-mobile${C_RESET} - Mobile-optimized PWA console launcher"
echo -e "    • ${C_BOLD}spark-status${C_RESET} - Real-time endpoint health & port checker"
echo -e "    • ${C_BOLD}spark-tunnel${C_RESET} - Background SSH port forwarding (start/stop/status)"
echo -e "    • ${C_BOLD}spark-web${C_RESET}    - Launch Spark Controller web dashboard (:17325)"

# ------------------------------------------------------------------------------
# STEP 5: SHELL PROFILE & PATH CONFIGURATION
# ------------------------------------------------------------------------------
echo -e "\n${C_BOLD}${C_CYAN}[5/5] Configuring Shell Profiles & PATH...${C_RESET}"

SHELL_PROFILES=()
[[ -f "${HOME}/.zshrc" ]] && SHELL_PROFILES+=("${HOME}/.zshrc")
[[ -f "${HOME}/.bashrc" ]] && SHELL_PROFILES+=("${HOME}/.bashrc")
[[ -f "${HOME}/.bash_profile" ]] && SHELL_PROFILES+=("${HOME}/.bash_profile")
[[ -f "${HOME}/.profile" ]] && SHELL_PROFILES+=("${HOME}/.profile")

PATH_SNIPPET="export PATH=\"\$HOME/.local/bin:\$PATH\""
HOST_SNIPPET="export SPARK_HOST=\"${FOUND_HOST}\""

for prof in "${SHELL_PROFILES[@]}"; do
  if ! grep -q "SPARK_HOST=" "${prof}" 2>/dev/null; then
    echo -e "\n# NVIDIA DGX Spark Sovereign Client Config" >> "${prof}"
    echo "${PATH_SNIPPET}" >> "${prof}"
    echo "${HOST_SNIPPET}" >> "${prof}"
    echo -e "  ${C_GREEN}✔ Configured ${prof}${C_RESET}"
  else
    # Update existing SPARK_HOST
    sed -i '' "s/export SPARK_HOST=.*/export SPARK_HOST=\"${FOUND_HOST}\"/g" "${prof}" 2>/dev/null || \
    sed -i "s/export SPARK_HOST=.*/export SPARK_HOST=\"${FOUND_HOST}\"/g" "${prof}" 2>/dev/null || true
    echo -e "  ${C_GREEN}✔ Updated SPARK_HOST in ${prof}${C_RESET}"
  fi
done

# macOS Desktop Shortcut
if [[ "$(uname -s)" == "Darwin" ]] && [[ -d "${HOME}/Desktop" ]]; then
  DESKTOP_LAUNCHER="${HOME}/Desktop/DGX Spark Terminal.command"
  cat > "${DESKTOP_LAUNCHER}" << EOF
#!/usr/bin/env bash
export PATH="\$HOME/.local/bin:\$PATH"
export SPARK_HOST="${FOUND_HOST}"
spark
EOF
  chmod +x "${DESKTOP_LAUNCHER}" 2>/dev/null || true
  echo -e "  ${C_GREEN}✔ Created Desktop App Launcher: ${DESKTOP_LAUNCHER}${C_RESET}"
fi

echo ""
draw_divider
echo -e "${C_BOLD}${C_GREEN}🎉 SPARK CLIENT SETUP COMPLETE!${C_RESET}"
draw_divider
echo -e "Connected Host: ${C_CYAN}${FOUND_HOST}${C_RESET} $([[ "${SSH_OK}" == "true" ]] && echo -e "(${C_GREEN}SSH ${SPARK_SSH_ALIAS} verified${C_RESET})" || true)"
echo -e "Quick Start Commands:"
echo -e "  ${C_BOLD}spark${C_RESET}                   Launch interactive LLM chat session"
echo -e "  ${C_BOLD}spark \"Why open-source AI?\"${C_RESET}  One-shot command-line query"
echo -e "  ${C_BOLD}spark-image \"cyberpunk cat\"${C_RESET} Instant 1024x1024 image generation"
echo -e "  ${C_BOLD}spark-mobile${C_RESET}            Launch phone-optimized web console"
echo -e "  ${C_BOLD}spark-tunnel start${C_RESET}      Start background SSH port forward"
echo -e "  ${C_BOLD}spark-status${C_RESET}            Probe all DGX Spark endpoints"
echo -e "  ${C_BOLD}spark-web${C_RESET}               Open Controller Dashboard in Browser"
echo -e "\n${C_DIM}Tip: Run 'source ~/.zshrc' (or ~/.bashrc) to refresh your current terminal!${C_RESET}\n"
