#!/usr/bin/env bash
# Phone test of REM with the Phone Camera plugin, as apps of their own next to your REM.
# Needs what a REM release build needs: Android SDK with an NDK, JDK 17 or later, Node, Rust, adb, git.
# Accepts no licence and downloads no SDK part. npm, cargo and Gradle fetch what REM's own files pin.
#   ./rem-phone-test.sh check     what is missing, and is the phone there (changes nothing)
#   ./rem-phone-test.sh hub       start the test hub: RCH v3.0.0-rc.5 and MediaMTX, in a folder of their own
#   ./rem-phone-test.sh build     build the test REM and the plugin
#   ./rem-phone-test.sh install   put both on the phone over USB, and open REM
#   ./rem-phone-test.sh team      add the phone to the Yellow team and allow it to send video
#   ./rem-phone-test.sh status    what the hub sees: the phone, its team, live videos
#   ./rem-phone-test.sh logs      follow the phone's log of REM and the plugin
#   ./rem-phone-test.sh remove    take both test apps off the phone and stop the hub
# DIR=…  test folder    REF=…  what to build (default: PR 435 while it is not in main, else main)
set -euo pipefail
SELF=$(realpath "$0"); HERE=$(dirname "$SELF")
DIR=${DIR:-$HOME/rem-phone-test}; PORT=${PORT:-8000}; RNS_PORT=${RNS_PORT:-4249}
REPO=${REPO:-https://github.com/FreeTAKTeam/reticulum_mobile_emergency_management.git}
SUFFIX=.phonetest; HOST=network.reticulum.emergency$SUFFIX; PLUGIN=org.freetakteam.rem.plugin.phonecamera
TEAM=d6b6e188b910d6bdd24d04b7a7ec5444 # RCH's fixed Yellow team
KIT=${KIT:-$HERE/uas-stream-test.sh}
SDK=${ANDROID_HOME:-${ANDROID_SDK_ROOT:-$HOME/Android/Sdk}}
umask 077; mkdir -p "$DIR/apk"; cd "$DIR"
die() { echo "$*" >&2; exit 1; }
kit() { [ -f "$KIT" ] || die "uas-stream-test.sh must be next to this script"; DIR="$DIR/hub" PORT=$PORT RNS_PORT=$RNS_PORT bash "$KIT" "$@"; }
api() { curl -fsS -m 20 -H "X-API-Key: $(cat hub/run/api-key)" -H 'Content-Type: application/json' "$@"; }
newest() { find "$1" -mindepth 1 -maxdepth 1 -type d 2>/dev/null | sort -V | tail -n 1; }
tool() { local t; t="$(newest "$SDK/build-tools")/$1"; [ -x "$t" ] || die "No $1 in $SDK/build-tools"; echo "$t"; }
adb() { local a; a=$(type -P adb || echo "$SDK/platform-tools/adb"); "$a" "$@"; }
# Under a name of its own it can't replace the REM on the phone.
is_test() { local b; b=$("$(tool aapt)" dump badging "$1"); [[ $b == "package: name='$HOST' "* ]] || die "$1 is not the test REM, so don't install it"; }
phone() {
  local n; n=$(adb devices | awk 'NR>1 && $2=="device"' | wc -l)
  [ "$n" = 1 ] || [ -n "${ANDROID_SERIAL:-}" ] || die "Found $n phones over USB, need 1 (allow USB debugging on it, or set ANDROID_SERIAL)"
}

case "${1:-}" in
check)
  bad=0; say() { printf '%-7s %s\n' "$1" "$2"; [ "$1" = ok ] || bad=1; }
  for t in git node npm cargo rustup java curl python3; do command -v $t >/dev/null && say ok "$t" || say MISSING "$t"; done
  j=$(java -version 2>&1 | sed -n 's/.* version "\([0-9]*\).*/\1/p' | head -1); [ "${j:-0}" -ge 17 ] && say ok "JDK $j" || say MISSING "JDK 17 or later"
  [ -d "$SDK/platforms/android-35" ] && say ok "Android SDK 35 in $SDK" || say MISSING "Android platform 35 in $SDK (set ANDROID_HOME)"
  [ -n "$(newest "$SDK/ndk")" ] && say ok "NDK $(basename "$(newest "$SDK/ndk")")" || say MISSING "an NDK in $SDK/ndk"
  [ -n "$(newest "$SDK/build-tools")" ] && say ok "build tools" || say MISSING "build tools in $SDK"
  if (phone) 2>/dev/null; then
    say ok "phone: $(adb shell getprop ro.product.model | tr -d '\r'), Android $(adb shell getprop ro.build.version.release | tr -d '\r')"
  else say MISSING "one phone over USB with USB debugging"; fi
  [ -f "$KIT" ] && say ok "hub script" || say MISSING "uas-stream-test.sh next to this script"
  exit $bad ;;
hub)
  kit start
  if (phone) 2>/dev/null; then adb reverse tcp:"$RNS_PORT" tcp:"$RNS_PORT" >/dev/null; fi
  echo; echo "In the test REM, add the TCP server 127.0.0.1:$RNS_PORT (it goes over the USB cable)." ;;
build)
  [ -d src/.git ] || git clone -q "$REPO" src
  cd src; git fetch -q origin main
  if [ -z "${REF:-}" ]; then
    REF=origin/main
    if git fetch -q origin pull/435/head:refs/remotes/origin/pr435 && ! git merge-base --is-ancestor origin/pr435 origin/main; then REF=origin/pr435; fi
  fi
  git checkout -q -f --detach "$REF"; echo "Building $(git log -1 --format='%h %s')"
  # REM's Rust core reads Fabric (LXMF-rs) from the folder next to it, at the commit that REM's CI pins.
  fabric=$(sed -n 's/^ *LXMF_RS_REF: *\([0-9a-f]\{40\}\).*/\1/p' .github/workflows/plugins.yml | head -n 1); [ -n "$fabric" ] || die "Can't find the pinned Fabric commit"
  [ -d ../LXMF-rs/.git ] || git clone -q "${FABRIC_REPO:-https://github.com/FreeTAKTeam/LXMF-rs.git}" ../LXMF-rs
  git -C ../LXMF-rs cat-file -e "$fabric" 2>/dev/null || git -C ../LXMF-rs fetch -q origin "$fabric"
  git -C ../LXMF-rs checkout -q --detach "$fabric"; echo "with Fabric ${fabric:0:7}"
  abi=arm64-v8a; if (phone) 2>/dev/null; then abi=$(adb shell getprop ro.product.cpu.abi | tr -d '\r'); fi
  case $abi in
    arm64-v8a) triple=aarch64-linux-android; clang=aarch64-linux-android21-clang ;;
    x86_64) triple=x86_64-linux-android; clang=x86_64-linux-android21-clang ;;
    armeabi-v7a) triple=armv7-linux-androideabi; clang=armv7a-linux-androideabi21-clang ;;
    *) die "No build for a $abi phone" ;;
  esac
  npm ci --no-audit --no-fund
  npm run node-client:build; npm run mobile:build
  (cd apps/mobile && npx cap sync android)
  bin=$(newest "$SDK/ndk")/toolchains/llvm/prebuilt/linux-x86_64/bin; [ -x "$bin/$clang" ] || die "No $clang in $bin"
  # rust-toolchain settings of the repo apply inside it, so the target is added there.
  rustup target add $triple
  low=${triple//-/_}; up=${low^^}
  env "CARGO_TARGET_DIR=$DIR/cargo" "CARGO_TARGET_${up}_LINKER=$bin/$clang" \
    "CARGO_TARGET_${up}_RUSTFLAGS=-C link-arg=-Wl,-z,max-page-size=16384 -C link-arg=-Wl,-z,common-page-size=16384" \
    "CC_$low=$bin/$clang" "AR_$low=$bin/llvm-ar" "RANLIB_$low=$bin/llvm-ranlib" \
    cargo build --locked --manifest-path crates/reticulum_mobile/Cargo.toml --release --target $triple
  libs=apps/mobile/android/app/src/main/jniLibs/$abi; mkdir -p "$libs"
  cp "$DIR/cargo/$triple/release/libreticulum_mobile.so" "$libs/"
  cd apps/mobile/android; export ANDROID_HOME=$SDK
  g=(bash ./gradlew -Pandroid.builder.sdkDownload=false -PabiFilters=$abi -PenableAdbTestControl=true
     -PtestApplicationIdSuffix=$SUFFIX -PremHostPackage=$HOST "-PappVersionName=phone-test-$(git rev-parse --short HEAD)")
  "${g[@]}" :app:assembleDebug
  rem=app/build/outputs/apk/debug/app-debug.apk
  print=$("$(tool apksigner)" verify --print-certs "$rem" | awk '/certificate SHA-256 digest:/ && !n {n=$NF} END {print n}')
  [[ $print =~ ^[0-9A-Fa-f]{64}$ ]] || die "Can't read the certificate of $rem"
  "${g[@]}" "-PremHostFingerprints=$print" :phone-camera-plugin:assembleDebug
  cp "$rem" "$DIR/apk/rem.apk"
  cp "$(git rev-parse --show-toplevel)/plugins/phone-camera/android/build/outputs/apk/debug/phone-camera-plugin-debug.apk" "$DIR/apk/plugin.apk"
  is_test "$DIR/apk/rem.apk"
  echo "Built $DIR/apk/rem.apk and plugin.apk" ;;
install)
  phone; [ -f apk/rem.apk ] && [ -f apk/plugin.apk ] || die "Run build first"
  is_test apk/rem.apk
  adb install -r apk/rem.apk; adb install -r apk/plugin.apk
  adb reverse tcp:"$RNS_PORT" tcp:"$RNS_PORT" >/dev/null
  adb shell monkey -p $HOST -c android.intent.category.LAUNCHER 1 >/dev/null
  echo "The test REM is open. It looks like yours: long-press its icon, App info shows version phone-test-…" ;;
team)
  # The hub takes in new announces about every 30 seconds.
  for _ in $(seq 14); do
    who=$(api http://127.0.0.1:"$PORT"/Identities | python3 -c '
import json,sys
rem=sorted((i for i in json.load(sys.stdin) if i.get("IsRemCapable")), key=lambda i: i["LastSeen"])
print(rem[-1]["Identity"] if rem else "")')
    [ -z "$who" ] || break; sleep 5
  done
  [ -n "$who" ] || die "The hub has not heard the phone yet. In REM: add the TCP server, restart the node, then run this again."
  api -X POST http://127.0.0.1:"$PORT"/api/r3akt/team-members \
    -d "{\"uid\":\"phone-test\",\"team_uid\":\"$TEAM\",\"rns_identity\":\"$who\",\"display_name\":\"Phone test\",\"callsign\":\"PHONE\"}" >/dev/null
  api -X POST http://127.0.0.1:"$PORT"/api/r3akt/rights/batch \
    -d "{\"mission_access_changes\":[],\"grant_changes\":[{\"action\":\"grant\",\"subject_type\":\"team_member\",\"subject_id\":\"phone-test\",\"operation\":\"mission.video.publish\",\"scope_type\":\"global\",\"scope_id\":\"\"}]}" >/dev/null
  echo "$who is in the Yellow team and may send video." ;;
status)
  kit status
  api http://127.0.0.1:"$PORT"/api/r3akt/team-members | python3 -c '
import json,sys
for m in json.load(sys.stdin): print("team:", m["display_name"], m["rns_identity"])' ;;
logs)
  phone; uids=""
  for p in $HOST $PLUGIN; do
    u=$(adb shell dumpsys package $p | sed 's/\r$//' | awk -F'(userId|appId)=' 'NF>1 && !n {split($2,v," "); n=v[1]} END {print n}'); [ -n "$u" ] && uids+="${uids:+,}$u"
  done
  [ -n "$uids" ] || die "The test apps are not on the phone"
  adb logcat --uid="$uids" ;;
remove)
  kit stop; phone; for p in $PLUGIN $HOST; do adb uninstall $p || true; done
  adb reverse --remove tcp:"$RNS_PORT" 2>/dev/null || true
  echo "Your own REM was not touched. The folder $DIR can go." ;;
*) sed -n 2,14p "$SELF" ;;
esac
