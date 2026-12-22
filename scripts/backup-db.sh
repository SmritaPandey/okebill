#!/usr/bin/env bash
# Dumps the OkeBill database to deploy/aws/backups (kept 14 days).
# Lightsail's automatic server snapshots are a second copy; turn them on in
# the Lightsail console (server > Snapshots > Automatic snapshots).
set -euo pipefail
APP_DIR="${APP_DIR:-$HOME/okebill}"
COMPOSE="docker compose -f $APP_DIR/deploy/aws/docker-compose.yml --env-file $APP_DIR/deploy/aws/.env"
STAMP=$(date +%Y%m%d-%H%M%S)
$COMPOSE exec -T db pg_dump -U okebill -d okebill -Fc -f "/backups/okebill-$STAMP.dump"
find "$APP_DIR/deploy/aws/backups" -name 'okebill-*.dump' -mtime +14 -delete
echo "backup: okebill-$STAMP.dump"
