#!/usr/bin/env bash
# Invoke only against a dedicated local nonproduction engine with no running workloads.
set -euo pipefail
umask 077
[[ ${SC_COMPOSE_DISPOSABLE:-} == yes ]] || { echo 'Set SC_COMPOSE_DISPOSABLE=yes only for a dedicated nonproduction daemon.'; exit 64; }
[[ ${DOCKER_HOST:-} == unix:///* ]] && [[ ${DOCKER_HOST:-} != unix:///var/run/docker.sock && ${DOCKER_HOST:-} != unix:///run/docker.sock ]] || { echo 'Supply the custom Unix socket of a dedicated local daemon via DOCKER_HOST.'; exit 64; }
: "${SMARTCOURSE_IMAGE:?Supply verified local site image}" "${SC_LSP_GATEWAY_IMAGE:?Supply verified local gateway image}" "${SC_LSP_WORKER_IMAGE:?Supply verified local worker image}"
export SMARTCOURSE_IMAGE SC_LSP_GATEWAY_IMAGE SC_LSP_WORKER_IMAGE
HERE=$(cd -- "$(dirname -- "$0")" && pwd)
REPO=$(cd -- "$HERE/../.." && pwd)
BASE=$(mktemp -d /tmp/smartcourse-editor-e2e.XXXXXXXX)
export PROJECT=sc-editor-$(python3 -c 'import secrets;print(secrets.token_hex(5))')
mkdir "$BASE/deploy"
cp "$REPO"/{compose.yaml,compose.app.yaml,compose.nginx.yaml} "$BASE/"
cp "$REPO"/deploy/{compose.editor.yaml,nginx.conf} "$BASE/deploy/"
cd "$BASE"
namespace_curl() {
   if [[ -n ${SC_COMPOSE_TEST_NETNS_PID:-} ]]; then
       nsenter --net -t "$SC_COMPOSE_TEST_NETNS_PID" -- curl "$@"
   else
       curl "$@"
   fi
}
export PISTON_URL=http://127.0.0.1:1
export ADMIN_MFA_REQUIRED=false
export NGINX_PORT=${SC_COMPOSE_TEST_PORT:-18081}
export PUBLIC_URL=http://127.0.0.1:$NGINX_PORT
export ALLOWED_ORIGINS=$PUBLIC_URL
export SC_LSP_ORIGINS=$PUBLIC_URL
export POSTGRES_PASSWORD=$(python3 -c 'import secrets;print(secrets.token_hex(24))')
export ADMIN_TOKEN=$(python3 -c 'import secrets;print(secrets.token_urlsafe(40))')
export SC_LSP_WORKER_SECRET=$(python3 -c 'import secrets;print(secrets.token_urlsafe(40))')
export SC_COMPOSE_TEST_ADMIN=$ADMIN_TOKEN SC_COMPOSE_TEST_ORIGIN=$PUBLIC_URL SC_COMPOSE_TEST_TRANSPORT=http://nginx:8080
export COMPOSE_ANSI=never
cp "$HERE/real_auth.py" "$BASE/probe-auth.py"
chmod 0444 "$BASE/probe-auth.py"
compose(){
 docker compose -p "$PROJECT" --env-file /dev/null -f compose.yaml -f compose.app.yaml -f compose.nginx.yaml -f deploy/compose.editor.yaml "$@"
}
for img in "$SMARTCOURSE_IMAGE" "$SC_LSP_GATEWAY_IMAGE" "$SC_LSP_WORKER_IMAGE" timescale/timescaledb:2.29.1-pg18@sha256:373eb0fee9c0f8e0b4b0d4e74c7d0dd463dce05de6b49982701c4b540e94cba0 nginx:alpine; do
 docker image inspect --format '{{index .RepoTags 0}} {{.Id}} {{.Architecture}} {{json .RepoDigests}}' "$img"
done

compose config --quiet
compose config --format json | python3 -c 'import json,sys;c=json.load(sys.stdin);assert c["networks"]["editor"]["internal"];assert c["services"]["api"]["environment"]["SMARTCOURSE_EDITOR_ENABLED"]=="1";assert all(not c["services"][k].get("ports") for k in ("editor-gateway","editor-worker-a","editor-worker-b"));print("PASS official merged Compose config")'
test -z "$(compose ps --all -q)" || { echo 'Refuse to reuse populated project'; exit 2; }
cleanup() {
 ret=$?
 if [ "$ret" != 0 ]; then compose logs --tail=20 api nginx editor-gateway editor-worker-a editor-worker-b || true; fi
 compose down --timeout 15 --volumes
 if [[ $(realpath "$BASE") == /tmp/smartcourse-editor-e2e.* ]]; then rm -rf -- "$BASE"; fi
 return "$ret"
}
trap cleanup EXIT
trap "exit 130" INT TERM
compose up --detach --no-build --pull never --wait --wait-timeout 170 nginx editor-gateway editor-worker-a editor-worker-b
compose ps --all
docker network inspect --format 'editor internal={{.Internal}} driver={{.Driver}}' "${PROJECT}_editor"
test "$(docker network inspect --format '{{.Internal}}' "${PROJECT}_editor")" = true
for svc in editor-gateway editor-worker-a editor-worker-b; do
 id=$(compose ps -q "$svc")
 docker inspect "$id" | python3 -c '
import json,sys
o=json.load(sys.stdin)[0];h=o["HostConfig"];s=sys.argv[1]
assert h["ReadonlyRootfs"] and not h["Privileged"] and not h["PortBindings"] and h["CapDrop"]==["ALL"]
assert "no-new-privileges:true" in h["SecurityOpt"] and h["Init"] and all(k in h["Tmpfs"]["/tmp"] for k in ("nosuid","nodev","noexec"))
assert not any(m["Source"]=="/var/run/docker.sock" for m in o["Mounts"])
gw=(s=="editor-gateway"); project=sys.argv[2]
assert o["Config"]["User"] == ("10003:10003" if gw else "10004:10004")
assert h["Memory"]==(268435456 if gw else 1468006400) and h["NanoCpus"]==(500000000 if gw else 1500000000) and h["PidsLimit"]==(32 if gw else 96)
assert set(o["NetworkSettings"]["Networks"])==({project+"_editor",project+"_default"} if gw else {project+"_editor"})
print(f"PASS {s} runtime inspect: readonly/nonpriv/limits/drop=ALL/no host ports/private memberships")
' "$svc" "$PROJECT"
 docker exec "$id" python -I -c '
import os
s=dict(l.strip().split(":",1) for l in open("/proc/self/status") if ":" in l)
assert int(s["CapEff"].strip(),16)==0 and int(s["CapBnd"].strip(),16)==0 and s["NoNewPrivs"].strip()=="1"
m={x[1]:x[3].split(",") for x in (l.split() for l in open("/proc/mounts"))}
assert "ro" in m["/"] and {"nosuid","nodev","noexec"}.issubset(m["/tmp"])
limits={name:open(f"/sys/fs/cgroup/{name}").read().strip() for name in ("cpu.max","memory.max","pids.max")}
assert limits["memory.max"]!="" and limits["memory.max"]!="max"
print("PASS in-container UID",os.getuid(),limits)
'
done
api_id=$(compose ps -q api)
api_ip=$(docker inspect --format '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$api_id")
for worker in editor-worker-a editor-worker-b; do
 docker exec "$(compose ps -q "$worker")" python -I -c '
import os,socket,sys
routes=[x.split() for x in open("/proc/net/route") if x.strip()]
assert not any(len(row)>1 and row[1]=="00000000" for row in routes[1:])
ipv6_routes = [x.split() for x in open("/proc/net/ipv6_route")]
assert not any(x[1] == "00" and x[0] == "0"*32 and x[-1] != "lo" and int(x[-2],16)&1 for x in ipv6_routes)
try:
    s=socket.create_connection((sys.argv[1],18300),2)
except OSError:
    print("PASS worker no IPv4/IPv6 default egress and no socket to actual API on other network")
else:
    s.close()
    raise AssertionError("analysis worker reached application service")
' "$api_ip"
done


namespace_curl --noproxy '*' -fsS --max-time 12 "http://127.0.0.1:$NGINX_PORT/api/v1/health" >/dev/null
status=$(namespace_curl --noproxy '*' -sS --max-time 12 -o /dev/null -w '%{http_code}' -H "Origin: $PUBLIC_URL" "http://127.0.0.1:$NGINX_PORT/editor-ws/attempts/00000000-0000-0000-0000-000000000000/probe")
test "$status" = 403
for port in 8081 8082; do
 if namespace_curl --noproxy '*' -sS --max-time 2 "http://127.0.0.1:$port/" >/dev/null 2>&1; then echo "Unexpected host port: $port"; exit 1; fi
done
echo 'PASS nginx actual published loopback health and denies no-cookie editor path; 8081/8082 unpublished'
docker run --rm --network "${PROJECT}_default" --read-only --cap-drop ALL --security-opt no-new-privileges:true \
 --env SC_COMPOSE_TEST_ADMIN --env SC_COMPOSE_TEST_ORIGIN --env SC_COMPOSE_TEST_TRANSPORT \
 --mount "type=bind,src=$BASE/probe-auth.py,dst=/probe.py,readonly" "$SC_LSP_GATEWAY_IMAGE" python -I /probe.py
