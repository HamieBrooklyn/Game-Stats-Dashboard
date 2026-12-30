#!/bin/bash
# Builds the app and puts it on the iPhone that's plugged in, signed with the Apple account in Xcode.
# A free account works too: the app then opens for 7 days, and running this again gives it 7 more.
set -euo pipefail
cd "$(dirname "$0")"
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT

defaults export com.apple.dt.Xcode "$tmp/xcode.plist" 2>/dev/null || true
read -r team free < <(python3 -I - "$tmp/xcode.plist" "${TEAM:-}" <<'PY'
import plistlib, sys
try: saved = plistlib.load(open(sys.argv[1], "rb"))
except Exception: saved = {}
found = {}
for key in ("IDEProvisioningTeamByIdentifier", "IDEProvisioningTeams"):
    for teams in (saved.get(key) or {}).values():
        for t in teams if isinstance(teams, list) else []:
            if t.get("teamID"): found[t["teamID"]] = bool(t.get("isFreeProvisioningTeam"))
want = sys.argv[2]
teams = [t for t in found.items() if not want or t[0] == want]
teams.sort(key=lambda t: t[1])  # a paid one first
print(teams[0][0], "yes" if teams[0][1] else "no") if teams else print("none none")
PY
)
[ "$team" != none ] || { echo "No Apple account in Xcode yet: Xcode > Settings > Accounts, press +, Apple Account."; exit 1; }

xcrun devicectl list devices --timeout 30 --json-output "$tmp/phones.json" > /dev/null
phone=$(python3 -I - "$tmp/phones.json" <<'PY'
import json, sys
for d in json.load(open(sys.argv[1]))["result"]["devices"]:
    h, c = d["hardwareProperties"], d["connectionProperties"]
    if h.get("platform") == "iOS" and h.get("reality") == "physical" and c.get("pairingState") == "paired" and c.get("transportType"):
        print(h["udid"]); break
PY
)
[ -n "$phone" ] || { echo "No iPhone found: plug it in, unlock it and press Trust."; exit 1; }

# A free account keeps the names it uses, so it gets its own: the real one stays free for TestFlight
id=org.pokepon.stats
[ "$free" = no ] || id=$id.$(echo "$team" | tr '[:upper:]' '[:lower:]')

rm -rf build/phone  # (an older build remembers a signing profile that may be gone)
xcodebuild build -quiet -project GameStats.xcodeproj -scheme GameStats -configuration Release -derivedDataPath build/phone \
  -destination "id=$phone" -destination-timeout 60 -allowProvisioningUpdates -allowProvisioningDeviceRegistration \
  DEVELOPMENT_TEAM="$team" STATS_ID="$id"
xcrun devicectl device install app --device "$phone" build/phone/Build/Products/Release-iphoneos/GameStats.app
