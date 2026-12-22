#!/usr/bin/env bash
#
# One-time setup of a fresh AWS Lightsail Ubuntu 24.04 server for the OkeBill API.
# Run it ON the server as the default "ubuntu" user:
#
#   curl -fsSL https://raw.githubusercontent.com/SmritaPandey/okebill/main/scripts/aws-server-setup.sh -o setup.sh
#   bash setup.sh
#
# It installs Docker, adds 2 GB of swap (image builds need it on a 2 GB box),
# turns on the firewall for SSH and HTTPS only, clones the repository and
# schedules a nightly database backup. It does not start the app: fill in
# ~/okebill/deploy/aws/.env first, then run scripts/deploy-aws.sh.
set -euo pipefail

REPO_URL="${REPO_URL:-https://github.com/SmritaPandey/okebill.git}"
APP_DIR="${APP_DIR:-$HOME/okebill}"

log() { printf '\033[1;32m[setup]\033[0m %s\n' "$*"; }

log "installing Docker"
if ! command -v docker >/dev/null; then
  sudo apt-get update -qq
  sudo apt-get install -y -qq ca-certificates curl git ufw
  sudo install -m 0755 -d /etc/apt/keyrings
  sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo "$VERSION_CODENAME") stable" \
    | sudo tee /etc/apt/sources.list.d/docker.list >/dev/null
  sudo apt-get update -qq
  sudo apt-get install -y -qq docker-ce docker-ce-cli containerd.io docker-compose-plugin
  sudo usermod -aG docker "$USER"
fi

if ! swapon --show | grep -q /swapfile; then
  log "adding 2 GB swap"
  sudo fallocate -l 2G /swapfile
  sudo chmod 600 /swapfile
  sudo mkswap /swapfile >/dev/null
  sudo swapon /swapfile
  echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab >/dev/null
fi

log "firewall: SSH, HTTP, HTTPS only"
sudo ufw allow OpenSSH >/dev/null
sudo ufw allow 80/tcp >/dev/null
sudo ufw allow 443/tcp >/dev/null
sudo ufw --force enable >/dev/null

if [ ! -d "$APP_DIR/.git" ]; then
  log "cloning $REPO_URL"
  git clone --quiet "$REPO_URL" "$APP_DIR"
fi

if [ ! -f "$APP_DIR/deploy/aws/.env" ]; then
  cp "$APP_DIR/deploy/aws/.env.example" "$APP_DIR/deploy/aws/.env"
  chmod 600 "$APP_DIR/deploy/aws/.env"
  log "created deploy/aws/.env from the example: fill it in before deploying"
fi

log "nightly database backup at 02:30 server time (keeps 14 days)"
( crontab -l 2>/dev/null | grep -v backup-db.sh; echo "30 2 * * * $APP_DIR/scripts/backup-db.sh >> $HOME/backup.log 2>&1" ) | crontab -

log "done. Log out and back in once so Docker works without sudo."
