#!/usr/bin/env bash
set -euo pipefail

workspace="$(cd "$(dirname "$0")/../.." && pwd)"
export DIFY_MODEL_DIR="$workspace/.local/ollama-models"
mkdir -p "$DIFY_MODEL_DIR" "$workspace/.local/real-dify"
cd "$workspace"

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
