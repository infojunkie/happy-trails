# Deployment

## Docker

Build the image (the app, server, and compiled client are all included; `.env`
is deliberately **not** baked into it):

```bash
docker build -t happy-trails .
```

If Docker's embedded DNS is unreliable on the build host, build with
`docker build --network=host -t happy-trails .`.

Run it with the environment file mounted read-only:

```bash
docker run --rm -p 3000:3000 \
  -v happy-trails-index:/data \
  -v "$PWD/.env:/app/.env:ro" \
  -v "$HOME/.pgpass:/home/node/.pgpass:ro" \
  happy-trails
```

Open <http://localhost:3000>.

The `/data` volume holds the persistent SQLite search index and the token-only
session file; the image sets `INDEX_DB_DIR=/data/index` and runs as the
unprivileged `node` user. See [Persistent storage](#persistent-storage) for named
volumes, host bind mounts, and the `:memory:` alternative. Protect the volume
and its backups because the session file contains bearer session/DSM tokens.

If the allowlists are used, mount the directory containing them read-only at
`/config` and point the server at the mounted paths, for example
`-v "$PWD:/config:ro" -e ARTIST_ALLOWLIST_FILE=/config/artist-allowlist.txt
-e SERIES_ALLOWLIST_FILE=/config/series-allowlist.txt`. Mounting the directory
(rather than each file) keeps replacement/atomic-save edits visible to the
container.

### NAS helper script

The script is expected to sit outside the `happy-trails/` directory that holds
the application files, with release archives beside the script:

```text
happy-trails.sh
happy-trails-4.21.0.tar.gz
happy-trails/
  happy-trails.env.txt
  artist-allowlist.txt
  series-allowlist.txt
  index/
```

`happy-trails.sh` runs with host networking and never builds an image. Unless
`HAPPY_TRAILS_IMAGE` is set, it locates the newest
`happy-trails-X.Y.Z.tar.gz` beside the script, imports it with
`docker load -i`, and runs the resulting `happy-trails:vX.Y.Z` image. If no
archive exists it falls back to the newest local image: `happy-trails:latest`
first, otherwise the highest `happy-trails:vX.Y.Z` tag. Set
`HAPPY_TRAILS_IMAGE` to run a specific image without loading an archive:

```bash
./happy-trails.sh
```

It mounts `happy-trails/happy-trails.env.txt` as `/app/.env`, mounts the
whole `happy-trails/` directory read-only at `/config` (the server is pointed
at `/config/artist-allowlist.txt` and `/config/series-allowlist.txt` when
those files exist), persists the index and the token-only session file in
`happy-trails/index` (created automatically; the session file is
`happy-trails/index/happy-trails-sessions.json`), and mounts the default
smart-playlist locations read-only:

- `/etc/mt-daapd.playlist`
- `/volume1/@appdata/AudioStation`

Override the smart-playlist paths with `HAPPY_TRAILS_SMART_PLAYLIST_FILE` and
`HAPPY_TRAILS_SMART_PLAYLIST_FOLDER`. The container is named `happy-trails`;
override that with `HAPPY_TRAILS_CONTAINER`, the index directory with
`HAPPY_TRAILS_DATA_DIR`, or the env file with `HAPPY_TRAILS_ENV_FILE`. Missing
smart-playlist paths are skipped with a warning. The container runs as UID
1000, so `happy-trails/index` must be writable by that user (for example,
`sudo chown -R 1000:1000 happy-trails/index`).

Notes:

- The mounted `.env` is read from `/app/.env`. The container forces
  `HOST=0.0.0.0` and defaults `PORT=3000`, overriding those values in `.env`;
  override the port with `-e PORT=8080` and map `-p 8080:8080`.
- Port fallback is meant for local runs. In a container the published `-p`
  mapping and the health check target the configured `PORT`; if the server
  falls back inside the container, that port is not reachable from the host
  and the health check fails. Make sure the container's `PORT` is free.
- `~/.pgpass` is not part of the image. Either mount it as shown above, or put
  `PGPASSWORD` / `DATABASE_URL` in the mounted `.env`.
- The mounted `.env` must be readable by the container's `node` user (UID
  1000); mode `644` is sufficient. The same applies to a mounted `.pgpass` if
  the host user does not have UID 1000.
- The image runs as the unprivileged `node` user and health-checks
  `/api/status`. The HTTP server starts immediately; `/api/status` reports
  `ready:false` while the first index builds, and data endpoints return `503`
  until it is ready.
- The index volume must be writable by UID 1000. A named volume mounted at
  `/data` inherits the image's ownership; a host bind mount needs its directory
  owned by UID 1000.

## Persistent storage

The SQLite search index and the token-only session store both live in
`INDEX_DB_DIR` (the Docker image sets it to `/data/index`). By default the
session file is `INDEX_DB_DIR/happy-trails-sessions.json`, beside
`happy-trails-index.sqlite`. Index reuse, validation, worker builds, and
sizing are described in [SQLite search index](sqlite-index.md#storage); the
token-only session format is covered in [Configuration](configuration.md) and
[Architecture](architecture.md#sign-in-sessions-and-playback-handoff). Protect
the volume and its backups: the session file contains bearer session/DSM
tokens, though never passwords.

Use a local filesystem directory and mount/provide the containing directory,
never a single `.sqlite` file: the app replaces the file on rebuild. Do not
put it on SMB/NFS; SQLite relies on POSIX locking and local file semantics.
Use a dedicated directory per running server instance. Leave 1–2 GB free for
the index and a rebuild (two files coexist briefly).

### Non-Docker

The default writes to `$TMPDIR/happy-trails-index`. To choose a stable
location:

```bash
mkdir -p /var/lib/happy-trails/index
chmod 700 /var/lib/happy-trails/index
INDEX_DB_DIR=/var/lib/happy-trails/index npm start
```

For the in-memory behavior:

```bash
INDEX_DB_DIR=:memory: npm start
```

The directory must be writable by the user running the server. The startup
sweep deletes stale `happy-trails-index-*` build files but keeps the persistent
`happy-trails-index.sqlite` and the configured build log.

### Docker

The image creates `/data/index`, gives it to the `node` user, and sets
`INDEX_DB_DIR=/data/index`. Mount a volume at `/data` so the index and session
file do not land on the container's writable layer:

```bash
docker run --rm -p 3000:3000 \
  -v happy-trails-index:/data \
  -v "$PWD/.env:/app/.env:ro" \
  -v "$HOME/.pgpass:/home/node/.pgpass:ro" \
  happy-trails
```

A named volume is the least surprising option; Docker manages its ownership,
and it can be removed with `docker volume rm` (Compose prefixes the volume name
with the project). The index survives container restarts and is reused until
the database, code, or configuration changes.

To keep the files on a specific host directory (for example an SSD volume),
use a bind mount. The host directory must be writable by UID 1000:

```bash
sudo mkdir -p /volume1/docker/happy-trails/index
sudo chown -R 1000:1000 /volume1/docker/happy-trails
docker run --rm -p 3000:3000 \
  -v /volume1/docker/happy-trails:/data \
  -v "$PWD/.env:/app/.env:ro" \
  happy-trails
```

Compose:

```yaml
services:
  happy-trails:
    image: happy-trails
    ports: ["3000:3000"]
    env_file: .env
    volumes:
      - happy-trails-index:/data

volumes:
  happy-trails-index:
```

Notes:

- Mount the directory (`/data` or `/data/index`), never a single
  `index.sqlite` file.
- Do **not** use a `tmpfs` mount if you want the memory savings; a tmpfs index
  is an in-memory database with extra steps. Use `INDEX_DB_DIR=:memory:` if
  you want RAM instead of disk.
- Keep the volume on a local disk. Avoid network-backed volume plugins and
  SMB/NFS bind mounts.
- Use one running instance per index directory. The startup sweep removes
  stale `happy-trails-index-*` build files (but keeps the configured build
  log), and two live instances would share and replace the same
  `happy-trails-index.sqlite`.
- Without a persistent volume, the index is rebuilt after every container
  replacement and the session store is lost on restart.

### Build log

Every build appends JSONL diagnostics to `INDEX_BUILD_LOG_FILE` (by default
`happy-trails-index-build.log` beside the index). The log records whether an
existing index was reused or why it was rejected, the rebuild reasons
(database fingerprint and/or allowlist file changes), PostgreSQL and SQLite
phase timings, row counts, FTS rebuild times, progress/resource snapshots, and
errors. It contains no library contents or credentials. The startup sweep never
deletes the configured log, even when its name matches the index build-file
prefix, so the history survives restarts.

## Reverse proxy

### Behind DSM's reverse proxy

When DSM (nginx) terminates TLS and forwards to the app, Express sees the
proxy as the socket peer. Set `TRUST_PROXY` so login rate limiting sees the
real client IP and `mw_session` gets the `Secure` flag. Per-account rate
limiting works either way.

1. **Keep the app port off the LAN.** Bind the published container port to
   loopback so clients must go through the proxy and cannot forge forwarding
   headers themselves:

   ```bash
   docker run --rm -p 127.0.0.1:3000:3000 ...
   ```

   In Container Manager, bind the published port to `localhost`.

2. **Trust exactly one hop:**

   ```dotenv
   TRUST_PROXY=1
   ```

   DSM's reverse proxy normally sends `X-Forwarded-For` (appending the real
   client) and `X-Forwarded-Proto`. You can confirm by temporarily logging
   `req.socket.remoteAddress` and `req.headers['x-forwarded-for']` for one
   request; `req.ip` should be the browser's address, not the Docker gateway.

3. **If the port must be exposed**, use the proxy's address or subnet instead
   of a hop count, so only proxy connections can influence `req.ip`:

   ```bash
   docker network inspect bridge -f '{{(index .IPAM.Config 0).Gateway}}'
   # TRUST_PROXY=172.17.0.1  (or the bridge subnet, e.g. 172.17.0.0/16)
   ```

4. **`TRUST_PROXY=loopback`** is only right when the proxy connects from
   `127.0.0.1` (Docker host networking or the app running directly on DSM).
   With ordinary bridge networking the app sees the bridge gateway, so
   `loopback` silently disables per-IP limiting and cookie `Secure`.

Never use `TRUST_PROXY=true`: with an appending proxy, Express would trust a
client-supplied `X-Forwarded-For` entry. Leave `TRUST_PROXY` unset when the app
is accessed directly.

### On a LAN with Caddy

The repository includes a [`Caddyfile`](../Caddyfile) that serves the app on port
8080 to other devices on the local network. Keep the app on its default
loopback bind:

```dotenv
HOST=127.0.0.1
PORT=3000
TRUST_PROXY=loopback
```

`TRUST_PROXY=loopback` makes Express trust Caddy's forwarding headers when Caddy
runs on the same host. If Caddy runs in a container, use the bridge address or
subnet instead, as described above.

Start the app, then from the repository root:

```bash
caddy run --config Caddyfile
```

Browse to `http://<laptop-lan-ip>:8080`. The Caddyfile forwards Range requests
and disables response buffering for the Audio Station stream. It also disables
Caddy's admin endpoint so the standalone proxy can run alongside a Caddy system
service; remove the `admin off` block if this is your only Caddy instance. The
default block is plain HTTP; sign-in sends DSM credentials, so use it only on a
trusted LAN or uncomment the `tls internal` HTTPS example and trust Caddy's
local CA on the client devices.

If the page works from the laptop but not from other LAN devices, allow the
port through the host firewall. On Ubuntu/Pop!_OS with UFW:

```bash
sudo ufw allow from 192.168.0.0/24 to any port 8080 proto tcp
sudo ufw status verbose
```

Adjust the subnet to match the LAN. If the devices are on a guest Wi-Fi or an
AP with client isolation, they will still be unable to reach the laptop.

If you use the Audio Station fallback with `DSM_FRONTEND_URL=:port`, add the
Caddy origin (for example `http://192.168.1.20:8080`) to
`DSM_FRONTEND_ALLOWED_ORIGINS`.

