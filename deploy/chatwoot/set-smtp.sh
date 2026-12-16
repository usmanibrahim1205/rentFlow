#!/usr/bin/env bash
# Outbound email for the RentFlow support desk through Brevo's SMTP relay.
# Run on the VM as root:  sudo bash /srv/rentflow/chatwoot/set-smtp.sh
# It asks for the Brevo SMTP login and an SMTP key (Brevo → SMTP & API → SMTP keys →
# "Generate a new SMTP key"; a separate key, so RentFlow's transactional email is untouched).
# Nothing is echoed or logged. Sets:
#   - Chatwoot's global SMTP (sign-in, password resets, agent notifications)
#   - the "RentFlow Email" inbox's own SMTP, so replies leave as support@rentflow.software
set -euo pipefail
DIR=/srv/rentflow/chatwoot
ENV_FILE=$DIR/.env
COMPOSE=(docker compose --project-directory "$DIR" -f "$DIR/compose.yml")
[ -f "$ENV_FILE" ] || { echo "missing $ENV_FILE" >&2; exit 1; }

read -r -p "Brevo SMTP login (looks like 1234ab@smtp-brevo.com): " SMTP_LOGIN
read -r -s -p "Brevo SMTP key (hidden): " SMTP_KEY; echo
[ -n "$SMTP_LOGIN" ] && [ -n "$SMTP_KEY" ] || { echo "both values are required" >&2; exit 1; }

cp -a "$ENV_FILE" "$ENV_FILE.bak.$(date +%Y%m%d-%H%M%S)"
set_var() { # name value (value may contain any character but newline)
  local name=$1 value=$2 tmp
  tmp=$(mktemp)
  grep -v "^${name}=" "$ENV_FILE" > "$tmp" || true
  printf '%s=%s\n' "$name" "$value" >> "$tmp"
  cat "$tmp" > "$ENV_FILE"; rm -f "$tmp"
}
set_var SMTP_ADDRESS smtp-relay.brevo.com
set_var SMTP_PORT 587
set_var SMTP_DOMAIN rentflow.software
set_var SMTP_USERNAME "$SMTP_LOGIN"
set_var SMTP_PASSWORD "$SMTP_KEY"
set_var SMTP_AUTHENTICATION login
set_var SMTP_ENABLE_STARTTLS_AUTO true
set_var SMTP_OPENSSL_VERIFY_MODE peer
chmod 600 "$ENV_FILE"

# Inbox-level SMTP (values passed through the environment, never on a command line).
SMTP_LOGIN="$SMTP_LOGIN" SMTP_KEY="$SMTP_KEY" "${COMPOSE[@]}" exec -T \
  -e SMTP_LOGIN -e SMTP_KEY rails bundle exec rails runner '
  ch = Channel::Email.find_by!(email: "support@rentflow.software")
  ch.update!(smtp_enabled: true, smtp_address: "smtp-relay.brevo.com", smtp_port: 587,
             smtp_login: ENV.fetch("SMTP_LOGIN"), smtp_password: ENV.fetch("SMTP_KEY"),
             smtp_domain: "rentflow.software", smtp_enable_starttls_auto: true,
             smtp_authentication: "login", smtp_openssl_verify_mode: "peer")
  puts "inbox smtp: enabled"
' 2>/dev/null | tail -1

"${COMPOSE[@]}" up -d --force-recreate rails sidekiq >/dev/null
echo "Saved. Chatwoot is restarting with outbound email enabled (about a minute)."
