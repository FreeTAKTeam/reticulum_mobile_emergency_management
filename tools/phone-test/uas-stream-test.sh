#!/usr/bin/env bash
# UAS streaming test: RCH v3.0.0-rc.5 and MediaMTX 1.23.0 in one folder of their own.
# Installs nothing on the system, needs no root, and joins no Reticulum network.
#   ./uas-stream-test.sh start     download, check, start, add one drone video, print its address
#   ./uas-stream-test.sh selftest  send a test picture to that address for 12 s (needs ffmpeg)
#   ./uas-stream-test.sh status    is the video live, and with which tracks
#   ./uas-stream-test.sh stop      stop the three programs (the folder stays)
# LAN_IP=…  the address the phone reaches (guessed if unset)   DIR=…  the test folder
# PORT, ZMQ, API_PORT move local ports that are already taken.
set -euo pipefail; SELF=$(realpath "$0")
DIR=${DIR:-$HOME/uas-stream-test}; PORT=${PORT:-8000}; ZMQ=${ZMQ:-9100}; API_PORT=${API_PORT:-9997}
RNS_PORT=${RNS_PORT:-4249}
LAN_IP=${LAN_IP:-$(ip -4 route get 192.0.2.1 2>/dev/null | sed -n 's/.* src \([0-9.]*\).*/\1/p' | head -1 || true)}
RCH=rch-rust-full-linux-amd64-v3.0.0-rc.5.tar.gz
RCH_SHA=764eb6b8899e635a0be9ac65fae85c78a3e34926998306f397fd184417718088
MTX=mediamtx_v1.23.0_linux_amd64.tar.gz
MTX_SHA=cd82c51ba450f2a495a54e3a2780c63cfe06fc2686ef453171b71759f1c30bbc
umask 077; mkdir -p "$DIR/dl" "$DIR/run"; cd "$DIR"
api() { curl -fsS -m 20 -H "X-API-Key: $(cat run/api-key)" -H 'Content-Type: application/json' "$@"; }
get() { [ -f "dl/$2" ] || curl -fSL --progress-bar -o "dl/$2" "$1/$2"; echo "$3  dl/$2" | sha256sum -c -; }
run() { local n=$1; shift; (cd run; setsid nohup "$@" >"$n.log" 2>&1 </dev/null & echo $! >"$n.pid"); }
alive() { [ -f "run/$1.pid" ] && kill -0 "$(cat "run/$1.pid")" 2>/dev/null; }
wait_for() { for _ in $(seq 40); do "$@" >/dev/null 2>&1 && return 0; sleep 0.5; done; echo "No answer: see $DIR/run/*.log" >&2; return 1; }

case "${1:-}" in
start)
  [ -n "$LAN_IP" ] || { echo "Set LAN_IP to this machine's Wi-Fi address" >&2; exit 1; }
  for n in reticulumd rch mediamtx; do alive $n && { echo "$n already runs: stop first" >&2; exit 1; }; done
  for p in "$PORT" "$ZMQ" $((ZMQ+1)) "$API_PORT" "$RNS_PORT" 1935 8889 8189; do
    [ -z "$(ss -Hlntu "sport = :$p")" ] || { echo "Port $p is already in use" >&2; exit 1; }; done
  get https://github.com/FreeTAKTeam/Reticulum-Community-Hub/releases/download/v3.0.0-rc.5 $RCH $RCH_SHA
  get https://github.com/bluenviron/mediamtx/releases/download/v1.23.0 $MTX $MTX_SHA
  [ -d rch ] || { mkdir rch.tmp mtx; tar xzf dl/$RCH -C rch.tmp; tar xzf dl/$MTX -C mtx; mv rch.tmp rch; }
  [ -f run/api-key ] || head -c 24 /dev/urandom | base64 | tr -dc A-Za-z0-9 >run/api-key
  cat >run/reticulumd.toml <<T
[reticulum]
share_instance = false
discover_interfaces = false
[[interfaces]]
type = "tcp_server"
name = "local test only"
enabled = true
host = "127.0.0.1"
port = $RNS_PORT
T
  cat >run/config.ini <<T
[hub]
name = UAS test
display_name = UAS test
[video]
api_url = http://127.0.0.1:$API_PORT
webrtc_url = http://127.0.0.1:8889
publish_url = rtmp://$LAN_IP:1935
T
  cat >run/mediamtx.yml <<T
authMethod: http
authHTTPAddress: http://127.0.0.1:$PORT/internal/video/access
api: yes
apiAddress: 127.0.0.1:$API_PORT
rtmp: yes
rtmpAddress: :1935
webrtc: yes
webrtcAddress: 127.0.0.1:8889
srt: no
hls: no
rtsp: no
moq: no
paths: {}
T
  B=$DIR/rch/bin
  run reticulumd "$B/reticulumd" --config reticulumd.toml --identity hub-identity --db reticulum.db \
    --rpc-unix "$DIR/run/r.sock" --zmq-rpc-command tcp://127.0.0.1:"$ZMQ" --zmq-durable-broker
  sleep 2
  R3AKT_KEY=$(cat run/api-key)
  run rch "$B/r3akt-rch-server" --bind 127.0.0.1:"$PORT" --db-path rch.db --config-path config.ini \
    --reticulum-config-path reticulumd.toml --lxmf-zmq-command tcp://127.0.0.1:"$ZMQ" \
    --lxmf-zmq-response tcp://127.0.0.1:$((ZMQ+1)) --api-key "$R3AKT_KEY" --ui-dist-path "$DIR/rch/ui"
  wait_for api http://127.0.0.1:"$PORT"/Status
  run mediamtx "$DIR/mtx/mediamtx" mediamtx.yml
  if [ ! -f run/video.json ]; then
    T=d6b6e188b910d6bdd24d04b7a7ec5444 # RCH's fixed Yellow team: videos take only the colour teams
    api -X POST http://127.0.0.1:"$PORT"/api/r3akt/teams -d "{\"uid\":\"$T\",\"team_name\":\"Yellow\",\"color\":\"YELLOW\"}" >/dev/null
    api -X POST http://127.0.0.1:"$PORT"/Video/Streams -d "{\"name\":\"UAS drone\",\"teamUid\":\"$T\",\"device\":\"drone\"}" >run/video.json.tmp
    mv run/video.json.tmp run/video.json
  fi
  sleep 4
  U=$(python3 -c 'import json;print(json.load(open("run/video.json"))["publish"]["url"])')
  echo; echo "RCH:              http://127.0.0.1:$PORT   key: $R3AKT_KEY"
  echo "UAS VIDEO SERVER: $U"
  if command -v qrencode >/dev/null; then qrencode -t ANSIUTF8 "$U"; fi
  echo "The phone needs TCP 1935 on $LAN_IP (check the firewall)." ;;
selftest)
  U=$(python3 -c 'import json;print(json.load(open("run/video.json"))["publish"]["url"])')
  timeout 12 ffmpeg -v error -re -f lavfi -i testsrc2=size=480x360:rate=30 -c:v libx264 -profile:v baseline \
    -pix_fmt yuv420p -g 30 -b:v 300k -f flv "$U" & F=$!
  sleep 8; bash "$SELF" status; wait $F || true ;;
status)
  for n in reticulumd rch mediamtx; do alive $n && echo "$n runs" || echo "$n is stopped"; done
  api http://127.0.0.1:"$PORT"/Video/Streams | python3 -c '
import json,sys
for s in json.load(sys.stdin)["items"]: print(s["name"], "| live:", s.get("live"), "|", s.get("media"))' ;;
stop) for n in mediamtx rch reticulumd; do alive $n && kill "$(cat "run/$n.pid")" && echo "stopped $n"; 
    for _ in $(seq 40); do alive $n || break; sleep 0.25; done; rm -f "run/$n.pid"; done ;;
*) sed -n 2,9p "$SELF" ;;
esac
