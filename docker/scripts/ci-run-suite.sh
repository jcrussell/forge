#!/bin/bash
# Run the e2e suite in one container, from the host (CI; `make e2e-test` is the local way).
# Usage: ci-run-suite.sh <fedora version> <wayland|x11> <results dir>
# FORGE_E2E_VIRTUAL_MONITORS and PYTEST_MARKER are handed on (start-user-session.sh, run-tests.sh).
set -euo pipefail

FEDORA=$1
SESSION=$2
RESULTS=$PWD/$3
mkdir -p "$RESULTS"

# systemd is PID 1 in the container
POD=$(docker run --rm -td --privileged --cgroupns=host \
    -v /sys/fs/cgroup:/sys/fs/cgroup:rw -e container=docker \
    -v "$RESULTS:/app/e2e-results" "forge-e2e-fedora$FEDORA")
trap 'docker stop "$POD" >/dev/null || true' EXIT
sleep 3

docker exec -e "FORGE_E2E_SESSION=$SESSION" -e "FORGE_E2E_VIRTUAL_MONITORS=${FORGE_E2E_VIRTUAL_MONITORS:-1}" \
    "$POD" /usr/local/bin/start-user-session.sh 99
docker exec "$POD" chown -R gnomeshell:gnomeshell /app/e2e-results
docker exec --user gnomeshell -e DISPLAY=:99 -e "PYTEST_MARKER=${PYTEST_MARKER:-}" "$POD" \
    set-env.sh /app/scripts/run-tests.sh
