#!/bin/sh
#
# Run Happy Trails on a Synology NAS using host networking.
#
# The script is expected to live outside the happy-trails directory that holds
# the application files:
#
#   <parent>/happy-trails.sh
#   <parent>/happy-trails-X.Y.Z.tar.gz          release archive (newest is loaded)
#   <parent>/happy-trails/
#     happy-trails.env.txt                      -> /app/.env
#     artist-allowlist.txt, album-allowlist.txt, series-allowlist.txt } read from /config
#     index/                                     -> /data/index
#       happy-trails-index.sqlite                search index
#       happy-trails-sessions.json               token-only persisted sessions
#
# The whole app directory is mounted read-only at /config so allowlist edits
# are visible to the container as directory changes; the server is pointed at
# /config/artist-allowlist.txt, /config/album-allowlist.txt, and
# /config/series-allowlist.txt.
#
# The two default NAS smart-playlist paths can be overridden on the host with
# HAPPY_TRAILS_SMART_PLAYLIST_FILE and HAPPY_TRAILS_SMART_PLAYLIST_FOLDER.
# Override the env file with HAPPY_TRAILS_ENV_FILE and the index directory
# with HAPPY_TRAILS_DATA_DIR.
#
# No image is built. HAPPY_TRAILS_IMAGE wins when set. Otherwise the newest
# happy-trails-X.Y.Z.tar.gz beside this script is imported with
# `docker load -i` and the resulting happy-trails:vX.Y.Z image is selected.
# When no archive exists, the highest local happy-trails:vX.Y.Z tag is used,
# falling back to happy-trails:latest. The selected image is then tagged
# happy-trails:latest (which removes that tag from any other image) and the
# container runs happy-trails:latest.

set -eu

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
APP_DIR="$SCRIPT_DIR/happy-trails"
ENV_FILE=${HAPPY_TRAILS_ENV_FILE:-"$APP_DIR/happy-trails.env.txt"}
CONTAINER=${HAPPY_TRAILS_CONTAINER:-happy-trails}
DATA_DIR=${HAPPY_TRAILS_DATA_DIR:-"$APP_DIR/index"}

# Print "<version>\t<path>" for the newest happy-trails-X.Y.Z.tar.gz beside
# this script, or nothing when there is no matching archive.
select_release_archive() {
  for archive in "$SCRIPT_DIR"/happy-trails-*.tar.gz; do
    [ -f "$archive" ] || continue
    name=${archive##*/}
    version=${name#happy-trails-}
    version=${version%.tar.gz}
    printf '%s\t%s\n' "$version" "$archive"
  done |
    awk -F '\t' '
      $1 ~ /^[0-9]+\.[0-9]+\.[0-9]+$/ {
        split($1, parts, ".")
        key = sprintf("%09d%09d%09d", parts[1], parts[2], parts[3])
        if (best == "" || key > best) {
          best = key
          version = $1
          archive = $2
        }
      }
      END { if (archive != "") printf "%s\t%s\n", version, archive }
    '
}

# Prefer the highest local happy-trails:vX.Y.Z image, falling back to the
# moving happy-trails:latest tag. Prints nothing when no image is available.
select_local_image() {
  image=$(docker images --format '{{.Repository}} {{.Tag}}' 2>/dev/null |
    awk '
      $1 == "happy-trails" && $2 ~ /^v[0-9]+\.[0-9]+\.[0-9]+$/ {
        split(substr($2, 2), version, ".")
        key = sprintf("%09d%09d%09d", version[1], version[2], version[3])
        if (tag == "" || key > best) { best = key; tag = $2 }
      }
      END { if (tag != "") print "happy-trails:" tag }
    ')
  if [ -n "$image" ]; then
    printf '%s\n' "$image"
  elif docker image inspect happy-trails:latest >/dev/null 2>&1; then
    echo happy-trails:latest
  fi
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
  echo "Using image $IMAGE"
else
  release=$(select_release_archive)
  if [ -n "$release" ]; then
    version=$(printf '%s\n' "$release" | cut -f1)
    archive=$(printf '%s\n' "$release" | cut -f2-)
    echo "Loading $archive"
    docker load -i "$archive"
    IMAGE="happy-trails:v$version"
    if ! docker image inspect "$IMAGE" >/dev/null 2>&1; then
      echo "error: $archive did not provide $IMAGE" >&2
      exit 1
    fi
    echo "Using image $IMAGE"
  else
    IMAGE=$(select_local_image)
    if [ -z "$IMAGE" ]; then
      echo "error: no happy-trails-X.Y.Z.tar.gz found in $SCRIPT_DIR" >&2
      echo "       add a release archive or set HAPPY_TRAILS_IMAGE" >&2
      exit 1
    fi
    echo "Using existing image $IMAGE"
  fi
fi

if ! docker image inspect "$IMAGE" >/dev/null 2>&1; then
  echo "error: image not found: $IMAGE" >&2
  exit 1
fi

# Move the happy-trails:latest tag to the selected image. Docker can only
# attach a tag to one image, so this also removes the label from any other
# image that previously carried happy-trails:latest.
if [ "$IMAGE" != "happy-trails:latest" ]; then
  docker tag "$IMAGE" happy-trails:latest
  echo "Tagged $IMAGE as happy-trails:latest"
fi
IMAGE=happy-trails:latest

mkdir -p "$DATA_DIR"
if [ ! -w "$DATA_DIR" ]; then
  echo "warning: index directory is not writable by the current user: $DATA_DIR" >&2
  echo "         the container runs as UID 1000 and must be able to write there." >&2
fi

# Only bind-mount the default smart-playlist paths when they are actually
# present. Docker otherwise creates a directory at a missing file path.
set -- docker run -d \
  --name "$CONTAINER" \
  --restart unless-stopped \
  --network host \
  -v "$ENV_FILE:/app/.env:ro" \
  -v "$APP_DIR:/config:ro" \
  -v "$DATA_DIR:/data/index" \
  -e "SESSION_STORE_FILE=/data/index/happy-trails-sessions.json"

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

# The allowlists are read from the read-only /config mount. Point the server
# at them explicitly so a relative path in the env file cannot resolve to
# /app instead.
if [ -f "$APP_DIR/artist-allowlist.txt" ] && [ -r "$APP_DIR/artist-allowlist.txt" ]; then
  set -- "$@" -e ARTIST_ALLOWLIST_FILE=/config/artist-allowlist.txt
else
  echo "warning: artist allowlist file not found/readable: $APP_DIR/artist-allowlist.txt" >&2
fi

if [ -f "$APP_DIR/album-allowlist.txt" ] && [ -r "$APP_DIR/album-allowlist.txt" ]; then
  set -- "$@" -e ALBUM_ALLOWLIST_FILE=/config/album-allowlist.txt
else
  echo "warning: album allowlist file not found/readable: $APP_DIR/album-allowlist.txt" >&2
fi

if [ -f "$APP_DIR/series-allowlist.txt" ] && [ -r "$APP_DIR/series-allowlist.txt" ]; then
  set -- "$@" -e SERIES_ALLOWLIST_FILE=/config/series-allowlist.txt
else
  echo "warning: series allowlist file not found/readable: $APP_DIR/series-allowlist.txt" >&2
fi

set -- "$@" "$IMAGE"

# Stop and remove the previous container only after the image is available,
# just before starting the replacement.
if docker container inspect "$CONTAINER" >/dev/null 2>&1; then
  echo "Stopping and removing existing container '$CONTAINER'"
  docker stop "$CONTAINER" >/dev/null 2>&1 || true
  docker rm "$CONTAINER" >/dev/null 2>&1 || true
fi
"$@"

echo "Happy Trails is running as container '$CONTAINER' with host networking."
echo "Check logs with: docker logs -f $CONTAINER"
