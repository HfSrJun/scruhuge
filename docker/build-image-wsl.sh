#!/bin/bash
# Build both Scruhuge images and save linux/amd64 tars into releases/.
#
#   WEB_IMAGE / COLLECTOR_IMAGE override the local tags.
#   PUSH=1 with PUSH_NAMESPACE publishes both, e.g.
#     PUSH=1 PUSH_NAMESPACE=<hub-user> bash docker/build-image-wsl.sh
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive

WEB_IMAGE="${WEB_IMAGE:-scruhuge-web:local}"
COLLECTOR_IMAGE="${COLLECTOR_IMAGE:-scruhuge-collector:local}"
PUSH="${PUSH:-0}"
PUSH_NAMESPACE="${PUSH_NAMESPACE:-}"

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT_ROOT="$ROOT"
if [ "$(basename "$ROOT")" = "code" ] && [ -d "$ROOT/../notes" ]; then
  OUT_ROOT="$(cd "$ROOT/.." && pwd)"
fi
RELEASES_DIR="$OUT_ROOT/releases"
cd "$ROOT"

if ! command -v docker >/dev/null 2>&1; then
  apt-get update
  apt-get install -y docker.io
fi
mkdir -p /etc/docker
python3 - <<'PY'
from pathlib import Path
p = Path('/etc/docker/daemon.json')
if not p.exists():
    p.write_text('{"registry-mirrors":["https://docker.m.daocloud.io","https://docker.1ms.run"]}\n')
PY
service docker start || true
if ! docker info >/dev/null 2>&1; then
  dockerd >/tmp/dockerd.log 2>&1 &
  for i in $(seq 1 20); do docker info >/dev/null 2>&1 && break; sleep 1; done
fi

push_target() {
  # Echo the registry target for an image, or nothing when push is off.
  if [ "$PUSH" = "1" ] && [ -n "$PUSH_NAMESPACE" ]; then
    printf '%s/%s:latest' "$PUSH_NAMESPACE" "$1"
  fi
}

save_image() {
  local tag="$1" tar_name="$2" short="$3"
  mkdir -p "$RELEASES_DIR"
  docker save -o "$RELEASES_DIR/$tar_name" "$tag"
  local target
  target="$(push_target "$short")"
  if [ -n "$target" ]; then
    docker tag "$tag" "$target"
    docker push "$target"
  fi
  ls -lh "$RELEASES_DIR/$tar_name"
}

docker build --platform linux/amd64 -f docker/Dockerfile -t "$WEB_IMAGE" .
save_image "$WEB_IMAGE" scruhuge-web-linux-amd64.tar scruhuge-web

docker build --platform linux/amd64 -f docker/Dockerfile.collector -t "$COLLECTOR_IMAGE" .
save_image "$COLLECTOR_IMAGE" scruhuge-collector-linux-amd64.tar scruhuge-collector
