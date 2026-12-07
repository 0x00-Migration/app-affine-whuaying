#!/usr/bin/env bash
# Rebuild runtime/ from upstream — the only file in this repo that is generated.
#
#   runtime/affine-0.27.4.tar.gz.part-*   upstream AFFiNE (server + built SPA), trimmed
#   runtime/postgres-16.16.tar.gz         PostgreSQL 16.16 built from source, relocatable
#   runtime/redis-server                  redis-server 7.2.7, stripped
#   runtime/VERSION.json                  what is inside
#
# Everything is unpacked at first start by server/index.ts into the app's data directory, so
# the repository holds compressed archives and a clean machine needs no packages installed.
#
# Requirements: docker (or skopeo), curl, tar, gzip, python3, a C toolchain + make for PostgreSQL.
set -euo pipefail

AFFINE_VERSION=${AFFINE_VERSION:-0.27.4}
AFFINE_IMAGE=${AFFINE_IMAGE:-ghcr.io/toeverything/affine@sha256:c312116a134184947d98749c8a8e29f4e3bc97f4f2a51c9a3497f9baea2eec2b}
POSTGRES_VERSION=${POSTGRES_VERSION:-16.16}
REDIS_VERSION=${REDIS_VERSION:-7.2.7}

ROOT=$(cd "$(dirname "$0")/.." && pwd)
WORK=${WORK:-$(mktemp -d)}
mkdir -p "$ROOT/runtime" "$WORK"

echo "==> work dir: $WORK"

# ---------------------------------------------------------------- 1. AFFiNE
if [ ! -d "$WORK/affine" ]; then
  echo "==> pulling $AFFINE_IMAGE"
  docker pull "$AFFINE_IMAGE"
  container=$(docker create "$AFFINE_IMAGE")
  docker cp "$container:/app" "$WORK/affine"
  docker rm "$container" >/dev/null
fi

echo "==> trimming the AFFiNE tree"
# static/mobile (55 MB) and static/admin (7.6 MB) are the mobile shell and the admin console;
# static/mobile/assets-manifest.json must stay or the server fails at boot with ENOENT.
rm -rf "$WORK/affine/static/mobile" "$WORK/affine/static/admin"
mkdir -p "$WORK/affine/static/mobile"
printf '{}\n' > "$WORK/affine/static/mobile/assets-manifest.json"
rm -f "$WORK/affine/dist/main.js.map"
# server/index.ts rewrites the CDN base and injects the glue itself; keep the upstream file.
find "$WORK/affine" -type l -delete   # node_modules/.bin shims; only relative symlinks, unused

echo "==> packing AFFiNE (tar + gzip, 60 MB parts so every file stays under GitHub's 100 MB)"
tar -C "$WORK" -cf "$WORK/affine.tar" affine
gzip -9 -c "$WORK/affine.tar" > "$WORK/affine.tar.gz"
rm -f "$ROOT"/runtime/affine-*.tar.gz.part-*
python3 - "$WORK/affine.tar.gz" "$ROOT/runtime" "$AFFINE_VERSION" <<'PY'
import os, sys
src, out, version = sys.argv[1], sys.argv[2], sys.argv[3]
size = 60 * 1024 * 1024
i = 0
with open(src, 'rb') as f:
    while chunk := f.read(size):
        name = f'affine-{version}.tar.gz.part-{i:02d}'
        with open(os.path.join(out, name), 'wb') as g:
            g.write(chunk)
        print('   ', name, len(chunk))
        i += 1
PY

# ---------------------------------------------------------------- 2. PostgreSQL
if [ ! -x "$WORK/pgsql/bin/postgres" ]; then
  echo "==> building PostgreSQL $POSTGRES_VERSION"
  curl -fsSL "https://ftp.postgresql.org/pub/source/v$POSTGRES_VERSION/postgresql-$POSTGRES_VERSION.tar.bz2" |
    tar -xj -C "$WORK"
  (
    cd "$WORK/postgresql-$POSTGRES_VERSION"
    # No optional dependencies: the binaries must run on any Linux x86_64 with nothing installed.
    ./configure --prefix="$WORK/pgsql" --without-readline --without-icu --without-zlib --without-libxml
    make -j"$(nproc)"
    make install
    strip "$WORK/pgsql/bin/"* || true
    strip "$WORK/pgsql/lib/"*.so* || true
  )
fi

echo "==> packing PostgreSQL"
mkdir -p "$WORK/pgroot/postgres"
cp -a "$WORK/pgsql/bin" "$WORK/pgsql/lib" "$WORK/pgsql/share" "$WORK/pgroot/postgres/"
tar -czf "$ROOT/runtime/postgres-$POSTGRES_VERSION.tar.gz" -C "$WORK/pgroot" postgres

# ---------------------------------------------------------------- 3. Redis
if [ ! -x "$WORK/redis-$REDIS_VERSION/src/redis-server" ]; then
  echo "==> building Redis $REDIS_VERSION"
  curl -fsSL "https://download.redis.io/releases/redis-$REDIS_VERSION.tar.gz" | tar -xz -C "$WORK"
  make -C "$WORK/redis-$REDIS_VERSION" -j"$(nproc)" MALLOC=libc redis-server
fi
echo "==> packing redis-server"
strip "$WORK/redis-$REDIS_VERSION/src/redis-server" -o "$ROOT/runtime/redis-server"
chmod 755 "$ROOT/runtime/redis-server"

# ---------------------------------------------------------------- 4. manifest
cat > "$ROOT/runtime/VERSION.json" <<JSON
{
  "affine": "$AFFINE_VERSION",
  "postgres": "$POSTGRES_VERSION",
  "redis": "$REDIS_VERSION",
  "upstream": "https://github.com/toeverything/AFFiNE/tree/v$AFFINE_VERSION",
  "image": "$AFFINE_IMAGE"
}
JSON

echo "==> done"
ls -la "$ROOT/runtime"
