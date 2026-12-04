#!/usr/bin/env bash
set -euo pipefail

workspace="$(cd "$(dirname "$0")/../.." && pwd)"
export DIFY_MODEL_DIR="$workspace/.local/ollama-models"
export DIFY_PLUGIN_SIGNING_KEY="$workspace/.local/dify-plugin-signing.public.pem"
mkdir -p "$DIFY_MODEL_DIR" "$workspace/.local/real-dify"
cd "$workspace"

# Build the official provider from a pinned public source revision. The ephemeral
# Dify instance trusts only the corresponding locally generated public key.
plugin_revision=a99084b0a442facee1ca1ace0a1c24558d5d5c82
git init -q .local/dify-official-plugins
git -C .local/dify-official-plugins remote add origin https://github.com/langgenius/dify-official-plugins.git
git -C .local/dify-official-plugins sparse-checkout init --cone
git -C .local/dify-official-plugins sparse-checkout set models/ollama
git -C .local/dify-official-plugins fetch --depth 1 --filter=blob:none origin "$plugin_revision"
git -C .local/dify-official-plugins checkout --detach FETCH_HEAD
test "$(git -C .local/dify-official-plugins rev-parse HEAD)" = "$plugin_revision"
printf '%s\n' "$plugin_revision" > .local/real-dify/ollama-plugin-source-commit.txt
curl --fail --location --retry 3 --output .local/dify-plugin-cli \
    https://github.com/langgenius/dify-plugin-daemon/releases/download/0.6.1/dify-plugin-linux-amd64
echo "a8495a4392e377737e7166e1f7afb0b40bc8cc5fa4d44eaa65c08e60c679d7d5  .local/dify-plugin-cli" | sha256sum --check
chmod +x .local/dify-plugin-cli
.local/dify-plugin-cli plugin package .local/dify-official-plugins/models/ollama --output_path .local/ollama.difypkg
(
    umask 077
    .local/dify-plugin-cli signature generate --filename .local/dify-plugin-signing
    .local/dify-plugin-cli signature sign .local/ollama.difypkg --private_key .local/dify-plugin-signing.private.pem --authorized_category community
)
.local/dify-plugin-cli signature verify .local/ollama.signed.difypkg --public_key "$DIFY_PLUGIN_SIGNING_KEY"
chmod 644 "$DIFY_PLUGIN_SIGNING_KEY"
rm -f .local/dify-plugin-signing.private.pem
sha256sum .local/ollama.signed.difypkg > .local/real-dify/ollama-plugin-sha256.txt

git clone --depth 1 --branch "$DIFY_TEST_VERSION" https://github.com/langgenius/dify.git .local/dify
git -C .local/dify rev-parse HEAD > .local/real-dify/dify-source-commit.txt
cd .local/dify/docker
cp .env.example .env
python3 - <<'PY'
import pathlib
import secrets

path = pathlib.Path(".env")
values = {
    "SECRET_KEY": secrets.token_hex(32),
    "INIT_PASSWORD": "",
    "COMPOSE_PROFILES": "postgresql,weaviate",
    "CONSOLE_API_URL": "http://127.0.0.1:18080",
    "CONSOLE_WEB_URL": "http://127.0.0.1:18080",
    "SERVICE_API_URL": "http://127.0.0.1:18080",
    "APP_API_URL": "http://127.0.0.1:18080",
    "APP_WEB_URL": "http://127.0.0.1:18080",
    "SERVER_WORKER_AMOUNT": "1",
    "CELERY_WORKER_AMOUNT": "1",
    "PLUGIN_PYTHON_ENV_INIT_TIMEOUT": "300",
}
lines = path.read_text().splitlines()
keys = set()
for i, line in enumerate(lines):
    key = line.partition("=")[0]
    if key in values:
        lines[i] = key + "=" + values[key]
        keys.add(key)
lines.extend(key + "=" + value for key, value in values.items() if key not in keys)
path.write_text("\n".join(lines) + "\n")
PY
compose=(docker compose -p smartcourse-dify-test -f docker-compose.yaml -f "$workspace/tests/real-dify/compose.override.yaml")
"${compose[@]}" up -d db_postgres redis weaviate ssrf_proxy sandbox api worker plugin_daemon ollama
for i in $(seq 1 180); do
    if curl -fsS --max-time 3 http://127.0.0.1:18080/health >/dev/null &&
       curl -fsS --max-time 3 http://127.0.0.1:11435/api/tags >/dev/null; then
        break
    fi
    if [ "$i" -eq 180 ]; then
        "${compose[@]}" ps
        exit 1
    fi
    sleep 2
done
"${compose[@]}" exec -T ollama ollama pull "$AI_MODEL"
"${compose[@]}" exec -T ollama ollama pull "$DIFY_EMBEDDING_MODEL"
"${compose[@]}" exec -T ollama ollama list
"${compose[@]}" images --format json > "$workspace/.local/real-dify/container-images.json"
"${compose[@]}" ps
