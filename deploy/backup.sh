#!/usr/bin/env bash
# Database and uploaded files. Usage: DATABASE_URL=... deploy/backup.sh [backup-dir]
set -euo pipefail
: "${DATABASE_URL:?Set DATABASE_URL}"
DIR="${1:-/var/backups/erp}"
APP="$(cd "$(dirname "$0")/.." && pwd)"
STAMP="$(date +%F_%H%M%S)"
umask 077
mkdir -p "$DIR"
pg_dump --format=custom --file="$DIR/erp-$STAMP.dump" "$DATABASE_URL"
if [ -d "$APP/server/uploads" ]; then tar -czf "$DIR/uploads-$STAMP.tar.gz" -C "$APP/server" uploads; fi
find "$DIR" -type f \( -name 'erp-*.dump' -o -name 'uploads-*.tar.gz' \) -mtime +"${RETENTION_DAYS:-14}" -delete
echo "Backup written to $DIR/erp-$STAMP.dump"
