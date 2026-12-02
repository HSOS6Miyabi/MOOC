#!/usr/bin/env bash
set -euo pipefail

REVISION="${REVISION:-580c7621d0f460bbc1e53487ad5abadb15ac4e58}"
LIBVPX_VERSION="${LIBVPX_VERSION:-v1.15.2}"
RUNTIME_THREADS="${RUNTIME_THREADS:-4}"
JOBS="${JOBS:-4}"
OUTPUT_PATH="${OUTPUT_PATH:-frontend/vendor/ffmpeg-core-mt}"

[[ "$REVISION" =~ ^[A-Za-z0-9._-]+$ ]] || { echo "Invalid revision" >&2; exit 2; }
[[ "$LIBVPX_VERSION" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "Invalid libvpx version" >&2; exit 2; }
[[ "$RUNTIME_THREADS" =~ ^[0-9]+$ ]] && (( RUNTIME_THREADS >= 1 && RUNTIME_THREADS <= 16 )) || { echo "RUNTIME_THREADS must be 1..16" >&2; exit 2; }
[[ "$JOBS" =~ ^[0-9]+$ ]] && (( JOBS >= 1 && JOBS <= 16 )) || { echo "JOBS must be 1..16" >&2; exit 2; }

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
SOURCE="$ROOT/.local/wasm-source-$REVISION-$LIBVPX_VERSION"
ARTIFACTS="$ROOT/.local/wasm-output-$REVISION-$LIBVPX_VERSION"
OUTPUT="$ROOT/$OUTPUT_PATH"

if [[ ! -d "$SOURCE/.git" ]]; then
  rm -rf "$SOURCE"
  mkdir -p "$(dirname "$SOURCE")"
  git -c core.autocrlf=false clone --filter=blob:none --no-checkout https://github.com/ffmpegwasm/ffmpeg.wasm.git "$SOURCE"
fi
git -c core.autocrlf=false -C "$SOURCE" fetch --depth=1 origin "$REVISION"
git -c core.autocrlf=false -C "$SOURCE" checkout --detach "$REVISION"
git -C "$SOURCE" reset --hard "$REVISION"
git -C "$SOURCE" clean -ffd

python3 - "$SOURCE/build/ffmpeg-wasm.sh" "$RUNTIME_THREADS" <<'PY'
from pathlib import Path
import re, sys
path = Path(sys.argv[1])
threads = sys.argv[2]
text = path.read_text()
text, count = re.subn(r"-sPTHREAD_POOL_SIZE=\d+", f"-sPTHREAD_POOL_SIZE={threads}", text)
if count != 1:
    raise SystemExit(f"Expected one pthread-pool setting, found {count}")
path.write_text(text.replace("\r\n", "\n"))
PY

python3 - "$SOURCE/Dockerfile" "$LIBVPX_VERSION" <<'PY'
from pathlib import Path
import re, sys
path = Path(sys.argv[1])
version = sys.argv[2]
text = path.read_text()
text = re.sub(r"(?m)^#\s*syntax=docker/dockerfile-upstream:master-labs\s*\n", "", text)
text, version_count = re.subn(r"ENV LIBVPX_BRANCH=[^\s]+", f"ENV LIBVPX_BRANCH={version}", text)
text, source_count = re.subn(
    r"ADD https://github\.com/ffmpegwasm/libvpx\.git#\$LIBVPX_BRANCH /src",
    "ADD https://github.com/webmproject/libvpx.git#$LIBVPX_BRANCH /src",
    text,
)
if version_count != 1 or source_count != 1:
    raise SystemExit(f"Unexpected libvpx Dockerfile layout: version={version_count}, source={source_count}")
path.write_text(text.replace("\r\n", "\n"))
PY

rm -rf "$ARTIFACTS"
mkdir -p "$ARTIFACTS" "$OUTPUT"
FLAGS="-O3 -msimd128 -sUSE_PTHREADS -pthread"
LINK_FLAGS="$FLAGS -sSTACK_SIZE=5MB -sDEFAULT_PTHREAD_STACK_SIZE=5MB -sPTHREAD_POOL_SIZE_STRICT=2"

docker buildx build \
  --target exportor \
  --progress plain \
  --output "type=local,dest=$ARTIFACTS" \
  --build-arg FFMPEG_MT=yes \
  --build-arg MAKE_JOBS="$JOBS" \
  --build-arg "EXTRA_CFLAGS=$FLAGS" \
  --build-arg "EXTRA_LDFLAGS=$LINK_FLAGS" \
  "$SOURCE"

RUNTIME=""
for candidate in "$ARTIFACTS/esm" "$ARTIFACTS/dist/esm"; do
  if [[ -f "$candidate/ffmpeg-core.wasm" ]]; then
    RUNTIME="$candidate"
    break
  fi
done
[[ -n "$RUNTIME" ]] || { echo "No ESM runtime was exported" >&2; find "$ARTIFACTS" -maxdepth 3 -type f -print >&2; exit 1; }

for name in ffmpeg-core.js ffmpeg-core.wasm ffmpeg-core.worker.js; do
  [[ -s "$RUNTIME/$name" ]] || { echo "Missing runtime file: $name" >&2; exit 1; }
  cp "$RUNTIME/$name" "$OUTPUT/$name"
done
[[ -f "$SOURCE/LICENSE" ]] && cp "$SOURCE/LICENSE" "$OUTPUT/LICENSE.ffmpeg-wasm"

python3 - "$OUTPUT/ffmpeg-core.js" "$RUNTIME_THREADS" <<'PY'
from pathlib import Path
import sys
text = Path(sys.argv[1]).read_text()
threads = sys.argv[2]
needle = f"pthreadPoolSize={threads}"
if needle not in text:
    raise SystemExit(f"Runtime does not contain {needle}")
if "getNewWorker:function(){if(PThread.unusedWorkers.length==0){return}" not in text:
    raise SystemExit("Runtime does not use bounded pthread allocation")
PY

cat >"$OUTPUT/build.json" <<EOF
{
  "upstream": "https://github.com/ffmpegwasm/ffmpeg.wasm",
  "revision": "$REVISION",
  "libvpx_upstream": "https://github.com/webmproject/libvpx",
  "libvpx_version": "$LIBVPX_VERSION",
  "runtime": "core-mt",
  "stack": "5MB",
  "pthread_stack": "5MB",
  "pool": $RUNTIME_THREADS,
  "logical_cores": $RUNTIME_THREADS,
  "cflags": "$FLAGS",
  "ldflags": "$LINK_FLAGS"
}
EOF

sha256sum "$OUTPUT/ffmpeg-core.js" "$OUTPUT/ffmpeg-core.wasm" "$OUTPUT/ffmpeg-core.worker.js"
