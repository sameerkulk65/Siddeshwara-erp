#!/usr/bin/env bash
# Replaces the database contents with a backup. Usage: DATABASE_URL=... deploy/restore.sh file.dump
set -euo pipefail
: "${DATABASE_URL:?Set DATABASE_URL}"
FILE="${1:?Give the .dump file to restore}"
read -r -p "This OVERWRITES the current database with $FILE. Type RESTORE to continue: " answer
[ "$answer" = "RESTORE" ] || { echo "Cancelled."; exit 1; }
pg_restore --clean --if-exists --no-owner --single-transaction --dbname="$DATABASE_URL" "$FILE"
echo "Restore complete. Restart the API:  pm2 restart erp-api"
