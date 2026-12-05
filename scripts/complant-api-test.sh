#!/usr/bin/env sh
# Name: Complant AI API Test
# Checks the Complant AI OpenAI-compatible chat endpoint.
# Set COMPLANT_API_KEY in your terminal before running this script.

set -eu

API_URL="https://mik-1-10yg.onrender.com/v1/chat/completions"

if [ -z "${COMPLANT_API_KEY:-}" ]; then
  echo "Missing API key."
  echo "Set it first with: export COMPLANT_API_KEY='paste-your-Complant-key-here'"
  exit 1
fi

if ! command -v curl >/dev/null 2>&1; then
  echo "curl is required. Install curl and try again."
  exit 1
fi

echo "Running Complant AI API Test..."
curl --silent --show-error --fail-with-body "$API_URL" \
  -H "Authorization: Bearer $COMPLANT_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"model":"complant-ai","messages":[{"role":"user","content":"Hello"}]}'

echo
