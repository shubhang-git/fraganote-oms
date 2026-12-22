#!/bin/sh
# Database and uploaded files, one pair a day, kept for 14 days. Written to a temporary name first,
# so a half-finished backup is never mistaken for a good one.
set -eu
DIR=${BACKUP_DIR:-/backups}; FILES=${FILES_DIR:-/files}; NAME=$(date +%Y-%m-%d-%H%M)
mkdir -p "$DIR"
pg_dump --format=custom --no-owner --file "$DIR/.$NAME.partial"
pg_restore --list "$DIR/.$NAME.partial" > /dev/null
mv "$DIR/.$NAME.partial" "$DIR/$NAME.dump"
[ -d "$FILES" ] && tar -czf "$DIR/$NAME-files.tar.gz" -C "$FILES" .
find "$DIR" -name '*.dump' -mtime +14 -delete
find "$DIR" -name '*-files.tar.gz' -mtime +14 -delete
echo "backup $NAME done"
