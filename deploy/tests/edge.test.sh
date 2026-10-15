#!/usr/bin/env bash
# Tests the shared edge (deploy/edge/Caddyfile) end to end with two stand-in applications and Caddy's internal CA:
# each host name reaches only its own instance; the staging gate, noindex and robots rules apply to staging only;
# production is public; application security headers win over the edge defaults; HTTP redirects to HTTPS.
# Needs Docker, curl, python3 and free ports 80/443 (uses host networking).
#   deploy/tests/edge.test.sh [caddy image]
set -euo pipefail
SRC="$(cd "$(dirname "$0")/.." && pwd)"
IMG="${1:-caddy:2}"
T="$(mktemp -d)"; PIDS=()
cleanup() { docker rm -f sgk-edge-test >/dev/null 2>&1 || true; for p in "${PIDS[@]}"; do kill "$p" 2>/dev/null || true; done; rm -rf "$T"; }
trap cleanup EXIT
pass=0; fail=0
ok() { echo "  PASS  $*"; pass=$((pass + 1)); }
bad() { echo "  FAIL  $*"; fail=$((fail + 1)); }
expect() { if [ "$2" = "$3" ]; then ok "$1"; else bad "$1 (got '$2', expected '$3')"; fi; }

# Stand-in applications: answer with their own name; /framed sets the API's own X-Frame-Options SAMEORIGIN.
cat > "$T/app.py" <<'EOF'
import sys
from http.server import BaseHTTPRequestHandler, HTTPServer
name, port = sys.argv[1], int(sys.argv[2])
class H(BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200)
        if self.path == '/framed': self.send_header('X-Frame-Options', 'SAMEORIGIN')
        self.send_header('X-Seen-Forwarded-For', self.headers.get('X-Forwarded-For', ''))
        self.end_headers(); self.wfile.write(name.encode())
    def log_message(self, *a): pass
HTTPServer(('127.0.0.1', port), H).serve_forever()
EOF
python3 "$T/app.py" production 13100 & PIDS+=($!)
python3 "$T/app.py" staging 13000 & PIDS+=($!)

# The real edge file, with Caddy's internal CA instead of Let's Encrypt (test only).
sed 's|^\temail {\$ACME_EMAIL}|\tlocal_certs\n\tskip_install_trust|' "$SRC/edge/Caddyfile" > "$T/Caddyfile"
HASH="$(docker run --rm "$IMG" caddy hash-password --plaintext tester-pass)"
docker run -d --name sgk-edge-test --network host -v "$T/Caddyfile:/etc/caddy/Caddyfile:ro" \
  -e PRODUCTION_SITE_ADDRESS=prod.sgk.test -e PRODUCTION_WEB_PORT=13100 \
  -e STAGING_SITE_ADDRESS=staging.sgk.test -e STAGING_WEB_PORT=13000 \
  -e STAGING_GATE_USER=tester -e "STAGING_GATE_HASH=$HASH" "$IMG" >/dev/null
for _ in $(seq 1 40); do curl -sk --noproxy '*' --resolve prod.sgk.test:443:127.0.0.1 -o /dev/null https://prod.sgk.test/ && break; sleep 0.5; done

R=(--resolve prod.sgk.test:443:127.0.0.1 --resolve staging.sgk.test:443:127.0.0.1 --resolve prod.sgk.test:80:127.0.0.1)
get() { curl -sk --noproxy '*' "${R[@]}" --max-time 10 "$@"; }
code() { get -o /dev/null -w '%{http_code}' "$@"; }
hdr() { get -D - -o /dev/null "$1" | tr -d '\r' | grep -i "^$2:" | head -1 | cut -d' ' -f2- || true; }

echo "shared edge"
expect "production page reaches the production instance" "$(get https://prod.sgk.test/login)" production
expect "production is public (no gate)" "$(code https://prod.sgk.test/register)" 200
expect "staging page needs the tester password" "$(code https://staging.sgk.test/login)" 401
expect "staging with the tester password reaches the staging instance" "$(get -u tester:tester-pass https://staging.sgk.test/login)" staging
expect "staging health is reachable without the password" "$(get https://staging.sgk.test/api/v1/health)" staging
expect "staging robots.txt disallows everything" "$(get https://staging.sgk.test/robots.txt | tr '\n' ' ')" "User-agent: * Disallow: / "
expect "production robots.txt comes from the site" "$(get https://prod.sgk.test/robots.txt)" production
expect "staging pages carry noindex" "$(hdr https://staging.sgk.test/api/v1/health X-Robots-Tag)" "noindex, nofollow, noarchive"
expect "production pages carry no noindex" "$(hdr https://prod.sgk.test/login X-Robots-Tag)" ""
expect "no Server header" "$(hdr https://prod.sgk.test/login Server)" ""
expect "edge default X-Frame-Options when the app sets none" "$(hdr https://prod.sgk.test/login X-Frame-Options)" DENY
expect "the application's own X-Frame-Options wins (KYC viewer)" "$(hdr https://prod.sgk.test/framed X-Frame-Options)" SAMEORIGIN
expect "a forged X-Forwarded-For is replaced by the real address" "$(get -D - -o /dev/null -H 'X-Forwarded-For: 6.6.6.6' https://prod.sgk.test/login | tr -d '\r' | grep -i '^x-seen-forwarded-for:' | cut -d' ' -f2-)" 127.0.0.1
expect "plain HTTP redirects to HTTPS" "$(code http://prod.sgk.test/login)" 308

echo "$pass passed, $fail failed"
[ "$fail" = 0 ]
