#!/bin/sh
#
# Build (when needed) and run Happy Trails on a Synology NAS using host
# networking.
#
# Expected layout:
#   ./happy-trails.env.txt                 -> /app/.env
#   /etc/mt-daapd.playlist                 -> shared smart-playlist definitions
#   /volume1/@appdata/AudioStation         -> personal smart-playlist definitions
#
# The two default NAS paths can be overridden on the host with
# HAPPY_TRAILS_SMART_PLAYLIST_FILE and HAPPY_TRAILS_SMART_PLAYLIST_FOLDER.
# The persistent SQLite index lives in ./index; override that directory with
# HAPPY_TRAILS_DATA_DIR.
#
# Unless HAPPY_TRAILS_IMAGE is set, the newest available image is used:
# happy-trails:latest when present, otherwise the highest local
# happy-trails:vX.Y.Z tag. If neither exists, the script builds and runs
# happy-trails:local from this directory. Forced builds from source produce
# happy-trails:local when the image was auto-selected, so a released version
# tag is never overwritten.

set -eu

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
ENV_FILE=${HAPPY_TRAILS_ENV_FILE:-"$SCRIPT_DIR/happy-trails.env.txt"}
CONTAINER=${HAPPY_TRAILS_CONTAINER:-happy-trails}
DATA_DIR=${HAPPY_TRAILS_DATA_DIR:-"$SCRIPT_DIR/index"}

# Prefer the moving `latest` tag, then the newest happy-trails:vX.Y.Z image.
# Prints nothing when no tagged image is available.
select_default_image() {
  if docker image inspect happy-trails:latest >/dev/null 2>&1; then
    echo happy-trails:latest
    return 0
  fi
  docker images --format '{{.Repository}} {{.Tag}}' 2>/dev/null |
    awk '
      $1 == "happy-trails" && $2 ~ /^v[0-9]+\.[0-9]+\.[0-9]+$/ {
        split(substr($2, 2), version, ".")
        key = sprintf("%09d%09d%09d", version[1], version[2], version[3])
        if (tag == "" || key > best) { best = key; tag = $2 }
      }
      END { if (tag != "") print "happy-trails:" tag }
    '
}

SHARED_FILE_HOST=${HAPPY_TRAILS_SMART_PLAYLIST_FILE:-/etc/mt-daapd.playlist}
SHARED_FILE_CONTAINER=/etc/mt-daapd.playlist
PERSONAL_ROOT_HOST=${HAPPY_TRAILS_SMART_PLAYLIST_FOLDER:-/volume1/@appdata/AudioStation}
PERSONAL_ROOT_CONTAINER=/volume1/@appdata/AudioStation

if [ ! -f "$ENV_FILE" ]; then
  echo "error: environment file not found: $ENV_FILE" >&2
  exit 1
fi
if [ ! -r "$ENV_FILE" ]; then
  echo "error: environment file is not readable: $ENV_FILE" >&2
  exit 1
fi

if ! command -v docker >/dev/null 2>&1; then
  echo "error: docker is not available in PATH" >&2
  exit 1
fi

if [ -n "${HAPPY_TRAILS_IMAGE:-}" ]; then
  IMAGE=$HAPPY_TRAILS_IMAGE
  BUILD_IMAGE=$IMAGE
else
  IMAGE=$(select_default_image)
  BUILD_IMAGE=happy-trails:local
  [ -n "$IMAGE" ] || IMAGE=$BUILD_IMAGE
fi

mkdir -p "$DATA_DIR"
if [ ! -w "$DATA_DIR" ]; then
  echo "warning: index directory is not writable by the current user: $DATA_DIR" >&2
  echo "         the container runs as UID 1000 and must be able to write there." >&2
fi

if [ "${HAPPY_TRAILS_FORCE_BUILD:-0}" = "1" ] ||
   ! docker image inspect "$IMAGE" >/dev/null 2>&1; then
  # Auto-selected images build as happy-trails:local so a forced build never
  # replaces a released version tag.
  IMAGE=$BUILD_IMAGE
  echo "Building $IMAGE from $SCRIPT_DIR"
  docker build --network host -t "$IMAGE" "$SCRIPT_DIR"
else
  echo "Using existing image $IMAGE"
fi

# Only bind-mount the default smart-playlist paths when they are actually
# present. Docker otherwise creates a directory at a missing file path.
set -- docker run -d \
  --name "$CONTAINER" \
  --restart unless-stopped \
  --network host \
  -v "$ENV_FILE:/app/.env:ro" \
  -v "$DATA_DIR:/data/index"

if [ -f "$SHARED_FILE_HOST" ] && [ -r "$SHARED_FILE_HOST" ]; then
  set -- "$@" -v "$SHARED_FILE_HOST:$SHARED_FILE_CONTAINER:ro"
else
  echo "warning: shared smart-playlist file not found/readable: $SHARED_FILE_HOST" >&2
fi

if [ -d "$PERSONAL_ROOT_HOST" ] && [ -r "$PERSONAL_ROOT_HOST" ] && [ -x "$PERSONAL_ROOT_HOST" ]; then
  set -- "$@" -v "$PERSONAL_ROOT_HOST:$PERSONAL_ROOT_CONTAINER:ro"
else
  echo "warning: personal smart-playlist root not found/readable: $PERSONAL_ROOT_HOST" >&2
fi

set -- "$@" "$IMAGE"

# Replace the previous container only after the image is available.
docker rm -f "$CONTAINER" >/dev/null 2>&1 || true
"$@"

echo "Happy Trails is running as container '$CONTAINER' with host networking."
echo "Check logs with: docker logs -f $CONTAINER"
