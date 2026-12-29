#!/usr/bin/env bash
# Starts a Hoard image in a throwaway container and checks it: healthy, the expected version, and
# every program it needs runs on this machine's processor.
# Usage: check-image.sh <image> <version>
set -euo pipefail

image=${1:?"usage: check-image.sh <image> <version>"}
expected=${2:?"usage: check-image.sh <image> <version>"}

container=$(docker run -d -p 127.0.0.1::3000 "$image")
trap 'docker rm -f -v "$container" >/dev/null' EXIT

state=starting
for _ in $(seq 60); do
  state=$(docker inspect -f '{{.State.Health.Status}}' "$container")
  [ "$state" = healthy ] && break
  sleep 1
done
if [ "$state" != healthy ]; then
  docker logs "$container"
  echo "The image did not become healthy: $state" >&2
  exit 1
fi

actual=$(curl -fsS "http://$(docker port "$container" 3000/tcp)/api/health" | jq -r .version)
if [ "$actual" != "$expected" ]; then
  echo "The image is version $actual, not $expected" >&2
  exit 1
fi

for program in "aria2/aria2c --version" "yt-dlp/yt-dlp --version" "ffmpeg/bin/ffmpeg -version" \
  "quickjs/qjs --version"; do
  # shellcheck disable=SC2086 # The program and its argument are two words.
  version=$(docker exec "$container" /opt/hoard/tools/$program)
  echo "${program%% *}: ${version%%$'\n'*}"
done
echo "$image is healthy, version $actual, on $(docker exec "$container" uname -m)"
