#!/usr/bin/env bash
set -euo pipefail

if (($# == 0)); then
  echo 'Usage: ci-install-packages.sh PACKAGE [PACKAGE ...]' >&2
  exit 2
fi

apt_options=(-o Acquire::Retries=2 -o Acquire::http::Timeout=30 -o Acquire::https::Timeout=30)

for attempt in 1 2; do
  if sudo timeout --kill-after=15s 120s apt-get "${apt_options[@]}" update -qq &&
     sudo timeout --kill-after=15s 300s apt-get "${apt_options[@]}" install -y --no-install-recommends --download-only "$@"; then
    sudo apt-get "${apt_options[@]}" install -y --no-install-recommends --no-download "$@"
    exit 0
  fi

  if ((attempt == 1)); then
    echo 'Package download failed; retrying with the Ubuntu archive mirror where applicable.' >&2
    for source in /etc/apt/sources.list /etc/apt/sources.list.d/ubuntu.sources /etc/apt/sources.list.d/ubuntu.list; do
      if sudo grep -qF 'azure.archive.ubuntu.com/ubuntu' "$source" 2>/dev/null; then
        sudo sed -i 's|azure\.archive\.ubuntu\.com/ubuntu|archive.ubuntu.com/ubuntu|g' "$source"
      fi
    done
  fi
done

echo 'Unable to download required CI packages after two attempts.' >&2
exit 1
