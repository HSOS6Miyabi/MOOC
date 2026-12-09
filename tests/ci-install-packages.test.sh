#!/usr/bin/env bash
set -euo pipefail

root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
mkdir "$tmp/bin"
cat > "$tmp/bin/sudo" <<'MOCK'
#!/usr/bin/env bash
set -euo pipefail
printf '%s\n' "$*" >> "$TEST_LOG"
case "$1" in
  grep) [[ "$*" == *ubuntu.sources ]] ;;
  sed) ;;
  timeout)
    if [[ "$*" == *--download-only* ]]; then
      count=$(grep -c -- --download-only "$TEST_LOG")
      if [[ "$TEST_MODE" == always-fail || ( "$TEST_MODE" == retry && "$count" == 1 ) ]]; then
        exit 124
      fi
    fi
    ;;
  apt-get) [[ "$TEST_MODE" != install-fail ]] ;;
  *) exit 99 ;;
esac
MOCK
chmod +x "$tmp/bin/sudo"
export PATH="$tmp/bin:$PATH"
export TEST_LOG="$tmp/log"

run_case() {
  export TEST_MODE="$1"
  : > "$TEST_LOG"
  bash "$root/scripts/ci-install-packages.sh" ffmpeg
}
count_calls() { grep -c -- "$1" "$TEST_LOG" || true; }

run_case success
[[ $(count_calls --download-only) == 1 && $(count_calls --no-download) == 1 && $(count_calls 'sed -i') == 0 ]]
run_case retry
[[ $(count_calls --download-only) == 2 && $(count_calls --no-download) == 1 && $(count_calls 'sed -i') == 1 ]]
if run_case always-fail; then exit 1; fi
[[ $(count_calls --download-only) == 2 && $(count_calls --no-download) == 0 ]]
if run_case install-fail; then exit 1; fi
[[ $(count_calls --download-only) == 1 && $(count_calls --no-download) == 1 ]]
if bash "$root/scripts/ci-install-packages.sh"; then exit 1; fi
printf 'CI package installation: 5 cases passed\n'
