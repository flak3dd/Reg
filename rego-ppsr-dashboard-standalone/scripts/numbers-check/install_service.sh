#!/usr/bin/env bash
# Install Numbers → Services → "Check" Quick Action
# Important: service must declare TEXT input so it appears on right-click with a selection.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"
AS_SRC="$ROOT/Check.applescript"
WORKFLOWS_DIR="$HOME/Library/Services"
SCRIPTS_DIR="$HOME/Library/Scripts/NumbersCheck"

if [[ ! -f "$AS_SRC" ]]; then
  echo "error: missing $AS_SRC" >&2
  exit 1
fi

mkdir -p "$WORKFLOWS_DIR" "$SCRIPTS_DIR"
chmod +x "$ROOT/check.py"

osacompile -o "$SCRIPTS_DIR/Check.scpt" "$AS_SRC"
cp "$AS_SRC" "$SCRIPTS_DIR/Check.applescript"

cat > "$SCRIPTS_DIR/run_check.sh" <<'EOF'
#!/usr/bin/env bash
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:$PATH"
exec osascript "$HOME/Library/Scripts/NumbersCheck/Check.scpt"
EOF
chmod +x "$SCRIPTS_DIR/run_check.sh"

export NUMBERS_CHECK_ROOT="$ROOT"
python3 <<'PY'
import os
import plistlib
import shutil
import subprocess
import uuid
from copy import deepcopy
from pathlib import Path

home = Path.home()
root = Path(os.environ["NUMBERS_CHECK_ROOT"])
src_wf = home / "Library/Services/Edit PDF Metadata.workflow/Contents/document.wflow"

with src_wf.open("rb") as f:
    doc = plistlib.load(f)

action = deepcopy(doc["actions"][0]["action"])
action["ActionBundlePath"] = "/System/Library/Automator/Run Shell Script.action"
action["ActionName"] = "Run Shell Script"
action["BundleIdentifier"] = "com.apple.RunShellScript"
action["ActionParameters"] = {
    "CheckedForUserDefaultShell": True,
    "COMMAND_STRING": """#!/bin/bash
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:$PATH"
# Selected text may be piped on stdin — ignore; AppleScript reads Numbers cells
cat >/dev/null 2>&1 || true
osascript "$HOME/Library/Scripts/NumbersCheck/Check.scpt"
exit 0
""",
    "inputMethod": 1,
    "shell": "/bin/bash",
    "source": "",
}
action["InputUUID"] = str(uuid.uuid4()).upper()
action["OutputUUID"] = str(uuid.uuid4()).upper()
action["UUID"] = str(uuid.uuid4()).upper()
action["CanShowSelectedItemsWhenRun"] = True
action["CanShowWhenRun"] = True

doc["actions"] = [{"action": action}]
doc["connectors"] = {}

numbers_app = "/Applications/Numbers.app"
# TEXT input is required for contextual (right-click) Services menus
doc["workflowMetaData"] = {
    "applicationBundleID": "com.apple.iWork.Numbers",
    "applicationBundleIDsByPath": {numbers_app: "com.apple.iWork.Numbers"},
    "applicationPath": numbers_app,
    "applicationPaths": [numbers_app],
    "inputTypeIdentifier": "com.apple.Automator.text",
    "outputTypeIdentifier": "com.apple.Automator.nothing",
    "presentationMode": 15,
    "processesInput": False,
    "serviceApplicationBundleID": "com.apple.iWork.Numbers",
    "serviceApplicationPath": numbers_app,
    "serviceInputTypeIdentifier": "com.apple.Automator.text",
    "serviceOutputTypeIdentifier": "com.apple.Automator.nothing",
    "serviceProcessesInput": False,
    "systemImageName": "NSActionTemplate",
    "useAutomaticInputType": False,
    "workflowTypeIdentifier": "com.apple.Automator.servicesMenu",
}

# Single service named "Check" (text types → right-click when cells selected)
info = {
    "CFBundleName": "Check",
    "CFBundleIdentifier": "local.numbers.wa.check",
    "NSServices": [
        {
            "NSBackgroundColorName": "background",
            "NSIconName": "NSActionTemplate",
            "NSMenuItem": {"default": "Check"},
            "NSMessage": "runWorkflowAsService",
            "NSSendTypes": [
                "public.utf8-plain-text",
                "public.plain-text",
                "public.text",
                "NSStringPboardType",
            ],
            "NSRequiredContext": {
                "NSApplicationIdentifier": "com.apple.iWork.Numbers",
            },
        },
    ],
}

for dest in (
    root / "Check.workflow",
    home / "Library/Services/Check.workflow",
    home / "Library/Services/check.workflow",
):
    if dest.exists():
        shutil.rmtree(dest)
    (dest / "Contents").mkdir(parents=True)
    with open(dest / "Contents/document.wflow", "wb") as f:
        plistlib.dump(doc, f, fmt=plistlib.FMT_XML)
    with open(dest / "Contents/Info.plist", "wb") as f:
        plistlib.dump(info, f, fmt=plistlib.FMT_XML)
    print("installed", dest)

subprocess.run(["/System/Library/CoreServices/pbs", "-flush"], check=False)
lsreg = Path(
    "/System/Library/Frameworks/CoreServices.framework/Frameworks/"
    "LaunchServices.framework/Support/lsregister"
)
if lsreg.exists():
    subprocess.run([str(lsreg), "-f", str(home / "Library/Services/Check.workflow")], check=False)
print("services cache flushed")
PY

echo ""
echo "Installed Check service (TEXT input = right-click capable)."
echo ""
echo "Next steps (required once):"
echo "  1. System Settings → Keyboard → Keyboard Shortcuts → Services"
echo "     → under Text (or General), ensure Check is ticked"
echo "  2. Fully quit Numbers (Cmd+Q) and reopen"
echo "  3. Select 2+ cells with text → right-click"
echo "     Look under: Services → Check   (often nested at bottom)"
echo ""
echo "Also available: Numbers menu bar → Services → Check"
echo "Manual: osascript ~/Library/Scripts/NumbersCheck/Check.scpt"
