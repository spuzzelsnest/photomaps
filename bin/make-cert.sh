#!/usr/bin/env bash
# Creates a self-signed certificate for the photomaps server in cert/ (npm run cert).
#
# Optional environment variables:
#   CERT_HOSTS            extra names/IPs for the certificate, e.g. "myhost.local,192.168.1.10"
#   HTTPS_KEY_PASSPHRASE  encrypt the private key with this passphrase (AES-256);
#                         the server then needs the same variable at start.
set -euo pipefail

BASE="$(cd "$(dirname "$0")/.." && pwd)"
CERT_DIR="$BASE/cert"

echo "Creating certificate in $CERT_DIR"
mkdir -p "$CERT_DIR"
chmod 700 "$CERT_DIR"

SAN="DNS:localhost,IP:127.0.0.1,IP:::1"
if [ -n "${CERT_HOSTS:-}" ]; then
	IFS=',' read -ra hosts <<< "$CERT_HOSTS"
	for h in "${hosts[@]}"; do
		if [[ "$h" =~ ^[0-9.]+$ || "$h" == *:* ]]; then SAN="$SAN,IP:$h"; else SAN="$SAN,DNS:$h"; fi
	done
fi

if [ -n "${HTTPS_KEY_PASSPHRASE:-}" ]; then
	KEY_OPTS=(-passout env:HTTPS_KEY_PASSPHRASE)
else
	KEY_OPTS=(-noenc)
fi

umask 077
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -sha256 -days 397 \
	"${KEY_OPTS[@]}" \
	-keyout "$CERT_DIR/https.key" -out "$CERT_DIR/https.crt" \
	-subj "/CN=localhost" \
	-addext "subjectAltName=$SAN" \
	-addext "extendedKeyUsage=serverAuth"
chmod 600 "$CERT_DIR/https.key"
chmod 644 "$CERT_DIR/https.crt"
umask 022

echo "Done. Restart the server (npm start) to use HTTPS."
