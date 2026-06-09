#!/bin/bash
# ─────────────────────────────────────────────────────────────
# Signing Server — Route Tester
# Usage: bash test-routes.sh [BASE_URL] [DOC_ID] [RECIPIENT_ID]
# ─────────────────────────────────────────────────────────────

BASE="${1:-http://localhost:4000}"
DOC_ID="${2:-123.pdf}"
RECIPIENT_ID="${3:-test@example.com}"

GREEN='\033[0;32m'
RED='\033[0;31m'
YELLOW='\033[1;33m'
NC='\033[0m'

pass=0
fail=0

check() {
  local label="$1"
  local status="$2"
  local body="$3"
  local expected="${4:-200}"

  if [ "$status" = "$expected" ]; then
    echo -e "${GREEN}✓${NC} [$status] $label"
    ((pass++))
  else
    echo -e "${RED}✗${NC} [$status] $label"
    echo -e "  ${YELLOW}→${NC} $body"
    ((fail++))
  fi
}

echo ""
echo "Testing: $BASE"
echo "─────────────────────────────────────────────────────────"

# ── Health ────────────────────────────────────────────────────
resp=$(curl -s -o /tmp/sr_body -w "%{http_code}" "$BASE/health")
check "GET /health" "$resp" "$(cat /tmp/sr_body)"

# ── Config ────────────────────────────────────────────────────
resp=$(curl -s -o /tmp/sr_body -w "%{http_code}" "$BASE/api/config")
check "GET /api/config" "$resp" "$(cat /tmp/sr_body)"

# ── System Docs ───────────────────────────────────────────────
resp=$(curl -s -o /tmp/sr_body -w "%{http_code}" "$BASE/api/system-docs")
check "GET /api/system-docs" "$resp" "$(cat /tmp/sr_body)"

# ── Recipients ────────────────────────────────────────────────
resp=$(curl -s -o /tmp/sr_body -w "%{http_code}" "$BASE/api/recipients")
check "GET /api/recipients" "$resp" "$(cat /tmp/sr_body)"

# ── Messages ──────────────────────────────────────────────────
resp=$(curl -s -o /tmp/sr_body -w "%{http_code}" \
  "$BASE/api/messages?recipientId=$RECIPIENT_ID")
check "GET /api/messages?recipientId=$RECIPIENT_ID" "$resp" "$(cat /tmp/sr_body)"

# ── Batches ───────────────────────────────────────────────────
resp=$(curl -s -o /tmp/sr_body -w "%{http_code}" \
  "$BASE/api/batches?recipientId=$RECIPIENT_ID")
check "GET /api/batches?recipientId=$RECIPIENT_ID" "$resp" "$(cat /tmp/sr_body)"

# ── Push Token ────────────────────────────────────────────────
resp=$(curl -s -o /tmp/sr_body -w "%{http_code}" -X POST \
  -H "Content-Type: application/json" \
  -d "{\"recipientId\":\"$RECIPIENT_ID\",\"token\":\"test-token-123\"}" \
  "$BASE/api/push-token")
check "POST /api/push-token" "$resp" "$(cat /tmp/sr_body)"

# ── Prepare (QR) ──────────────────────────────────────────────
resp=$(curl -s -o /tmp/sr_body -w "%{http_code}" \
  "$BASE/api/prepare?docId=$DOC_ID")
body=$(cat /tmp/sr_body)
check "GET /api/prepare?docId=$DOC_ID" "$resp" "$body"

# Extract token from prepare response for poll/status
TOKEN=$(echo "$body" | grep -o '"token":"[^"]*"' | head -1 | cut -d'"' -f4)

# ── Status ────────────────────────────────────────────────────
resp=$(curl -s -o /tmp/sr_body -w "%{http_code}" \
  "$BASE/api/status?docId=$DOC_ID")
check "GET /api/status?docId=$DOC_ID" "$resp" "$(cat /tmp/sr_body)"

# ── Document Info ─────────────────────────────────────────────
resp=$(curl -s -o /tmp/sr_body -w "%{http_code}" \
  "$BASE/api/document-info?docId=$DOC_ID")
check "GET /api/document-info?docId=$DOC_ID" "$resp" "$(cat /tmp/sr_body)"

# ── Verify ────────────────────────────────────────────────────
resp=$(curl -s -o /tmp/sr_body -w "%{http_code}" \
  "$BASE/api/verify?docId=$DOC_ID")
check "GET /api/verify?docId=$DOC_ID" "$resp" "$(cat /tmp/sr_body)"

# ── Poll (only if token was found) ────────────────────────────
if [ -n "$TOKEN" ]; then
  resp=$(curl -s -o /tmp/sr_body -w "%{http_code}" --max-time 5 \
    "$BASE/api/poll?token=$TOKEN")
  check "GET /api/poll?token=..." "$resp" "$(cat /tmp/sr_body)"
else
  echo -e "${YELLOW}~${NC} GET /api/poll — skipped (no token from prepare)"
fi

# ─────────────────────────────────────────────────────────────
echo ""
echo "─────────────────────────────────────────────────────────"
echo -e "  ${GREEN}Passed: $pass${NC}   ${RED}Failed: $fail${NC}"
echo ""
