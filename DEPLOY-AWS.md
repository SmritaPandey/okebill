# OkeBill API on AWS (Lightsail, Mumbai)

The web app stays on Vercel. The API, its Postgres database and an HTTPS proxy
(Caddy) run together on one AWS Lightsail server, the same way QS Assets runs.

| Part | What | Cost |
|---|---|---|
| Server | Lightsail Linux, 2 GB RAM, ap-south-1 | $12 a month |
| Database | Postgres 16 in Docker on the same server | included |
| Backups | nightly `pg_dump` (14 days) + Lightsail automatic snapshots | about $1–2 a month |
| Static IP | attached to the server | free while attached |

Files: `deploy/aws/` (compose file, Caddyfile, `.env.example`),
`scripts/aws-server-setup.sh`, `scripts/deploy-aws.sh`, `scripts/backup-db.sh`,
`.github/workflows/deploy-aws.yml`.

## One-time setup (account owner)

1. **Lightsail server.** In the AWS console open Lightsail, choose region Mumbai
   (ap-south-1), create an instance: Linux, Ubuntu 24.04 LTS, the $12 / 2 GB plan.
   Under Networking, create a static IP and attach it. Open port 443 (HTTPS) in
   the instance firewall; 22 and 80 are open by default.
2. **Turn on automatic snapshots** for the instance (Snapshots tab).
3. **DNS.** Add an `A` record `api.okebill.com` → the static IP where okebill.com's
   DNS is managed. Caddy gets the HTTPS certificate once this resolves.
4. **Prepare the server.** Connect with the browser SSH button and run:

       curl -fsSL https://raw.githubusercontent.com/SmritaPandey/okebill/main/scripts/aws-server-setup.sh -o setup.sh
       bash setup.sh

   Then fill in `~/okebill/deploy/aws/.env` with `nano` (see `.env.example`).
   Copy the values that Railway has today; make new random values for
   `DB_PASSWORD`, `JWT_SECRET` only if this is a fresh start (a new JWT_SECRET
   signs everyone out once), and for `GSP_CREDENTIALS_KEY`.
5. **Automatic deploys from GitHub** (optional). On the server run
   `ssh-keygen -t ed25519 -f ~/.ssh/github_deploy -N ''` and
   `cat ~/.ssh/github_deploy.pub >> ~/.ssh/authorized_keys`. In GitHub →
   okebill → Settings → Secrets and variables → Actions, add the secret
   `AWS_SSH_KEY` (the contents of `~/.ssh/github_deploy`), the variable
   `AWS_HOST` (the static IP), and, to deploy on every merge to main, the
   variable `AWS_DEPLOY_ENABLED` = `true`. Until then, deploys run only by hand
   from the Actions tab.

## Moving the data from Railway (at go-live)

Done once, in a quiet hour, after a backup:

    # on the AWS server; RAILWAY_DATABASE_URL is the public URL from Railway
    docker run --rm postgres:16-alpine pg_dump "$RAILWAY_DATABASE_URL" -Fc > ~/railway.dump
    cd ~/okebill/deploy/aws && docker compose up -d db
    docker compose exec -T db pg_restore -U okebill -d okebill --no-owner --clean --if-exists < ~/railway.dump
    cd ~/okebill && ./scripts/deploy-aws.sh

Then point the Vercel project's `VITE_API_URL` at `https://api.okebill.com`,
redeploy the web app, check sign-in, invoices and POS, and only then switch
Railway off.

## Deploying

- By hand on the server: `cd ~/okebill && ./scripts/deploy-aws.sh` (or a ref).
- From GitHub: Actions → "Deploy API to AWS" → Run workflow.

The script backs up the database, rebuilds the API, waits for `/health` and
rolls back to the previous image if the new one fails. Migrations run as the
API starts; a rollback restores code, not schema.

## Migrations note

`20250623_add_expenses_and_credit_notes` is dated before the init migration,
and several tables (delivery challans, purchases, staff, attendance, stock
transfers) were once added with `prisma db push` and had no migration. So a
fresh database could not be built from migrations. `20261222100000_catch_up_schema`
creates whatever is missing with `IF NOT EXISTS`. Checked: a fresh database,
a database at main's migrations, and one at main's migrations plus `db push`
all end exactly at the current schema.
