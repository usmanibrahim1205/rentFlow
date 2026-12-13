#!/usr/bin/env bash
# Creates /srv/rentflow/chatwoot/.env once, with fresh random secrets. Prints no secret.
# Refuses to overwrite an existing file (the secrets encrypt data at rest; losing them loses data).
set -Eeuo pipefail
umask 077
dir="${1:-/srv/rentflow/chatwoot}"
env="$dir/.env"
test ! -e "$env" || { echo "$env exists; not overwriting" >&2; exit 1; }
hex() { openssl rand -hex "$1"; }
cat > "$env" <<EOF
# Chatwoot (RentFlow support desk). Generated $(date -Is). Root-only. Never commit.
FRONTEND_URL=https://support.rentflow.software
FORCE_SSL=false
ENABLE_ACCOUNT_SIGNUP=false
DEFAULT_LOCALE=en
SECRET_KEY_BASE=$(hex 64)
ACTIVE_RECORD_ENCRYPTION_PRIMARY_KEY=$(hex 32)
ACTIVE_RECORD_ENCRYPTION_DETERMINISTIC_KEY=$(hex 32)
ACTIVE_RECORD_ENCRYPTION_KEY_DERIVATION_SALT=$(hex 32)

POSTGRES_HOST=postgres
POSTGRES_PORT=5432
POSTGRES_DATABASE=chatwoot_production
POSTGRES_USERNAME=chatwoot
POSTGRES_PASSWORD=$(hex 24)
REDIS_PASSWORD=$(hex 24)
REDIS_URL=redis://redis:6379
RAILS_MAX_THREADS=5

RAILS_LOG_TO_STDOUT=true
LOG_LEVEL=info
ACTIVE_STORAGE_SERVICE=local
ENABLE_PUSH_RELAY_SERVER=false
DISABLE_TELEMETRY=true

# Outbound support email (filled in by configure-smtp; empty = Chatwoot does not send mail).
MAILER_SENDER_EMAIL=RentFlow Support <support@rentflow.software>
SMTP_DOMAIN=rentflow.software
SMTP_ADDRESS=
SMTP_PORT=587
SMTP_USERNAME=
SMTP_PASSWORD=
SMTP_AUTHENTICATION=login
SMTP_ENABLE_STARTTLS_AUTO=true
SMTP_OPENSSL_VERIFY_MODE=peer

# Inbound support email: the Cloudflare Email Worker for support@rentflow.software POSTs the raw
# message to /rails/action_mailbox/relay/inbound_emails with this password (HTTP Basic).
MAILER_INBOUND_EMAIL_DOMAIN=rentflow.software
RAILS_INBOUND_EMAIL_SERVICE=relay
RAILS_INBOUND_EMAIL_PASSWORD=$(hex 32)
EOF
chmod 600 "$env"
echo "created $env"
