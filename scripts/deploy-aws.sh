#!/usr/bin/env bash
#
# Deploy the OkeBill API on the AWS server. Runs ON the server, from ~/okebill.
#
#   ./scripts/deploy-aws.sh              # deploy origin/main
#   ./scripts/deploy-aws.sh <ref>        # deploy a branch, tag or commit
#
# Takes a database backup, checks out the ref, rebuilds the API image, waits
# for /health, and goes back to the previous image if the new one fails.
# Database migrations run when the API starts (prisma migrate deploy); a
# rollback restores code, not schema, which is why the backup comes first.
set -euo pipefail

APP_DIR="${APP_DIR:-$HOME/okebill}"
TARGET_REF="${1:-origin/main}"
COMPOSE="docker compose -f $APP_DIR/deploy/aws/docker-compose.yml --env-file $APP_DIR/deploy/aws/.env"
STATE_FILE="$APP_DIR/.deployed-sha"

log() { printf '\033[1;32m[deploy]\033[0m %s\n' "$*"; }
fail() { printf '\033[1;31m[deploy]\033[0m %s\n' "$*" >&2; exit 1; }

cd "$APP_DIR" || fail "no $APP_DIR"
[ -f deploy/aws/.env ] || fail "deploy/aws/.env missing: refusing to deploy without production settings"
grep -qE '^JWT_SECRET=.{32,}' deploy/aws/.env || fail "JWT_SECRET in deploy/aws/.env must be 32+ characters"
grep -qE '^DB_PASSWORD=.{16,}' deploy/aws/.env || fail "DB_PASSWORD in deploy/aws/.env must be 16+ characters"
if grep -qE '^SANDBOX_API_KEY=.+' deploy/aws/.env; then
  grep -qE '^GSP_CREDENTIALS_KEY=.{32,}' deploy/aws/.env || fail "GSP_CREDENTIALS_KEY must be 32+ characters when the GSP is switched on"
fi
[ -z "$(git status --porcelain --untracked-files=no)" ] || fail "tracked files changed on the server; commit or revert them first"

git fetch --prune --quiet origin
TARGET_SHA=$(git rev-parse "$TARGET_REF")
if [ "$TARGET_SHA" = "$(cat "$STATE_FILE" 2>/dev/null)" ] && [ "${FORCE:-0}" != "1" ]; then
  log "already running $TARGET_SHA (FORCE=1 to rebuild)"; exit 0
fi

if $COMPOSE ps --status running db | grep -q db; then
  log "backing up the database first"
  "$APP_DIR/scripts/backup-db.sh"
fi

PREV_SHA=$(git rev-parse HEAD)
PREV_IMAGE=$(docker image inspect okebill-api:latest --format '{{.Id}}' 2>/dev/null || true)
[ -n "$PREV_IMAGE" ] && docker tag okebill-api:latest okebill-api:previous

log "deploying $TARGET_REF ($TARGET_SHA)"
git checkout --quiet --force "$TARGET_SHA"
$COMPOSE build api
$COMPOSE up -d db
$COMPOSE up -d --no-deps api proxy

log "waiting for the API"
for i in $(seq 1 36); do
  if $COMPOSE exec -T api wget -qO- http://localhost:4000/health 2>/dev/null | grep -q '"ok"'; then
    echo "$TARGET_SHA" > "$STATE_FILE"
    docker image prune -f >/dev/null
    log "healthy: $TARGET_SHA"
    exit 0
  fi
  sleep 5
done

log "new API did not become healthy; last log lines:"
$COMPOSE logs --tail 40 api || true
if [ -n "$PREV_IMAGE" ]; then
  log "rolling back to $PREV_SHA"
  git checkout --quiet --force "$PREV_SHA"
  docker tag okebill-api:previous okebill-api:latest
  $COMPOSE up -d --no-deps --no-build --force-recreate api
fi
fail "deploy of $TARGET_SHA failed"
