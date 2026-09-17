import socket
import threading
import time
import json
import sys
import argparse
from pathlib import Path
from urllib.parse import urlparse

_ROOT_DIR = Path(__file__).resolve().parent.parent
STATUS_FILE = _ROOT_DIR / "data" / "portbeacon_status.json"

# Global state for scanner
scan_state = {
    "is_running": False,
    "target": "",
    "ports": [],
    "current_port_idx": 0,
    "open_ports": {},  # port -> service info
    "delay_ms": 100,
    "thread": None
}
scan_lock = threading.Lock()

COMMON_PORTS = {
    21: "FTP",
    22: "SSH",
    23: "Telnet",
    25: "SMTP",
    53: "DNS",
    80: "HTTP",
    110: "POP3",
    143: "IMAP",
    443: "HTTPS",
    3306: "MySQL",
    3389: "RDP",
    8080: "HTTP-ALT",
    8501: "Streamlit",
    20201: "OpenTelemetry",
    20202: "FluentBit"
}

def clean_target(target):
    """Clean domain or URL to IP or clean hostname."""
    if not target:
        return ""
    target = target.strip()
    if target.startswith("http://") or target.startswith("https://"):
        try:
            parsed = urlparse(target)
            return parsed.hostname or ""
        except:
            pass
    return target

def grab_banner(ip, port):
    """Grab service banner details if possible."""
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            s.settimeout(1.0)
            s.connect((ip, port))
            # Send HTTP request if it is port 80/8080/8501
            if port in (80, 8080, 8501):
                s.sendall(b"HEAD / HTTP/1.0\r\n\r\n")
            elif port == 443:
                # SSL wrapper could be used, but simple connection is standard
                return "HTTPS Service (Secure Connection)"
            
            banner = s.recv(1024).decode('utf-8', errors='ignore').strip()
            if banner:
                lines = [l.strip() for l in banner.split('\n') if l.strip()]
                return lines[0][:100]
    except (socket.timeout, socket.error, OSError, UnicodeDecodeError):
        pass
    except Exception as e:
        # Log unexpected errors during banner grab but don't crash scan
        print(f"[portbeacon] Banner grab error on {ip}:{port}: {e}", flush=True)
    return COMMON_PORTS.get(port, "Unknown Service")

def scan_worker(target, ports, delay_ms):
    global scan_state
    
    try:
        resolved_ip = socket.gethostbyname(target)
    except socket.gaierror as e:
        print(f"[portbeacon] Could not resolve {target}: {e}", flush=True)
        with scan_lock:
            scan_state["is_running"] = False
        return
    except Exception as e:
        print(f"[portbeacon] Resolution error for {target}: {e}", flush=True)
        with scan_lock:
            scan_state["is_running"] = False
        return

    for idx, port in enumerate(ports):
        with scan_lock:
            if not scan_state["is_running"]:
                break
            scan_state["current_port_idx"] = idx
        
        try:
            with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
                s.settimeout(0.4)
                result = s.connect_ex((resolved_ip, port))
                if result == 0:
                    banner = grab_banner(resolved_ip, port)
                    with scan_lock:
                        scan_state["open_ports"][port] = banner
        except (socket.error, OSError):
            pass
        except Exception as e:
            print(f"[portbeacon] Scan error on {resolved_ip}:{port}: {e}", flush=True)

        # Write status every 10 ports
        if idx % 10 == 0:
            _write_status()
            
        # Stealth Scan Delay
        if delay_ms > 0:
            time.sleep(delay_ms / 1000.0)
            
    _write_status()
    with scan_lock:
        scan_state["is_running"] = False
    _write_status()

def _write_status():
    try:
        STATUS_FILE.parent.mkdir(parents=True, exist_ok=True)
        status = get_status()
        STATUS_FILE.write_text(json.dumps(status))
    except Exception:
        pass

def start_scan(target, port_range_str, delay_ms):
    global scan_state
    with scan_lock:
        if scan_state["is_running"]:
            return False
        
    cleaned = clean_target(target)
    if not cleaned:
        return False
    
    try:
        delay_ms = int(delay_ms)
        if delay_ms < 0:
            delay_ms = 0
    except (ValueError, TypeError):
        delay_ms = 100
    
    # Parse ports range
    ports = []
    try:
        if "-" in port_range_str:
            start, end = map(int, port_range_str.split("-"))
            if start < 1 or end > 65535 or start > end:
                raise ValueError("invalid port range")
            ports = list(range(start, end + 1))
        elif "," in port_range_str:
            ports = [int(p.strip()) for p in port_range_str.split(",") if p.strip().isdigit()]
            ports = [p for p in ports if 1 <= p <= 65535]
        else:
            p = int(port_range_str.strip())
            if 1 <= p <= 65535:
                ports = [p]
    except (ValueError, TypeError):
        ports = list(COMMON_PORTS.keys())
        
    if not ports:
        ports = list(COMMON_PORTS.keys())
        
    with scan_lock:
        scan_state["is_running"] = True
        scan_state["target"] = cleaned
        scan_state["ports"] = ports
        scan_state["current_port_idx"] = 0
        scan_state["open_ports"] = {}
        scan_state["delay_ms"] = delay_ms
        
    t = threading.Thread(target=scan_worker, args=(cleaned, ports, delay_ms), daemon=True)
    scan_state["thread"] = t
    t.start()
    return True

def stop_scan():
    global scan_state
    with scan_lock:
        if not scan_state["is_running"]:
            return False
        scan_state["is_running"] = False
    return True

def get_status():
    global scan_state
    with scan_lock:
        total_ports = len(scan_state["ports"])
        progress = 0
        current_port = None
        
        if total_ports > 0:
            idx = scan_state["current_port_idx"]
            progress = int(((idx + 1) / total_ports) * 100)
            if idx < total_ports:
                current_port = scan_state["ports"][idx]

        open_ports_str = {str(k): v for k, v in scan_state["open_ports"].items()}
                
        return {
            "is_running": scan_state["is_running"],
            "target": scan_state["target"],
            "progress": progress,
            "current_port": current_port,
            "total_ports": total_ports,
            "ports": scan_state["ports"],
            "open_ports": open_ports_str
        }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="PortBeacon port scanner")
    parser.add_argument("--target", required=True, help="Target host or IP")
    parser.add_argument("--ports", default="21-1000", help="Port range (e.g. 22-80 or 80,443)")
    parser.add_argument("--delay", type=int, default=100, help="Delay between ports in ms")
    args = parser.parse_args()

    ok = start_scan(args.target, args.ports, args.delay)
    if not ok:
        print(json.dumps({"error": "Failed to start scan or already running"}))
        sys.exit(1)

    print(json.dumps({"started": True, "target": args.target}), flush=True)

    # Wait for scan thread to complete
    if scan_state["thread"]:
        scan_state["thread"].join()

    print(json.dumps({"done": True, **get_status()}), flush=True)
