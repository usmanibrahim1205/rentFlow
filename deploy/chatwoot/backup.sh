#!/usr/bin/env bash
# Nightly Chatwoot backup (installed as /etc/cron.d/rentflow-chatwoot-backup).
# Postgres dump (custom format) + the storage volume (attachments, integration file).
# Kept 14 days in /srv/rentflow/backups/chatwoot (root only). Restore: see docs/CHATWOOT-INTEGRATION.md.
set -Eeuo pipefail
umask 077
DIR=/srv/rentflow/chatwoot
OUT=/srv/rentflow/backups/chatwoot
STAMP=$(date +%Y%m%d-%H%M%S)
COMPOSE=(docker compose --project-directory "$DIR" -f "$DIR/compose.yml")
mkdir -p "$OUT"
"${COMPOSE[@]}" exec -T postgres pg_dump -U chatwoot -d chatwoot_production -Fc > "$OUT/db-$STAMP.dump.partial"
mv "$OUT/db-$STAMP.dump.partial" "$OUT/db-$STAMP.dump"
VOL=$(docker volume inspect rentflow-chatwoot_storage_data --format '{{.Mountpoint}}')
tar -C "$VOL" -czf "$OUT/storage-$STAMP.tgz.partial" .
mv "$OUT/storage-$STAMP.tgz.partial" "$OUT/storage-$STAMP.tgz"
cp -p "$DIR/.env" "$OUT/env-$STAMP"
find "$OUT" -maxdepth 1 -type f -mtime +14 -delete
echo "chatwoot backup $STAMP ok: $(du -sh "$OUT/db-$STAMP.dump" | cut -f1) db"
