#!/data/data/com.termux/files/usr/bin/bash
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PORT="${PORT:-8080}"

PORT="$PORT" node "$DIR/server.js" &
SERVER_PID=$!

cleanup() {
    kill "$SERVER_PID" 2>/dev/null || true
}
trap cleanup EXIT INT TERM

echo "Local URL:  http://localhost:$PORT"
echo "OpenAPI:    http://localhost:$PORT/openapi.json"
echo "MCP URL:    http://localhost:$PORT/mcp"
echo "Starting public tunnel..."
if command -v cloudflared >/dev/null 2>&1; then
    cloudflared tunnel --url "http://127.0.0.1:$PORT" --no-autoupdate || ssh -o StrictHostKeyChecking=accept-new -o ServerAliveInterval=30 -R 80:127.0.0.1:"$PORT" nokey@localhost.run
else
    ssh -o StrictHostKeyChecking=accept-new -o ServerAliveInterval=30 -R 80:127.0.0.1:"$PORT" nokey@localhost.run
fi
