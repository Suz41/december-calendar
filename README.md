# December Calendar & Tasks (PWA + ChatGPT API & MCP)

AMOLED mobile calendar and task manager built with zero npm dependencies (`node server.js`), installable as a full-screen PWA, and controllable from ChatGPT via either **Custom GPT Actions (OpenAPI 3.1)** or an **MCP Streamable HTTP Connector**.

## Features
- **Full-Screen Mobile UI:**
  - Installable PWA (`manifest.webmanifest` + `sw.js`) so **Add to Home Screen / Install app** launches without the browser header/URL bar.
  - Automatic Fullscreen API trigger on first tap on mobile browsers plus a header fullscreen toggle button.
- **Live Sync Backend (`server.js`):**
  - Persists events and tasks in `data/calendar-data.json`.
  - Streams changes made by ChatGPT directly to open mobile screens in real time via Server-Sent Events (`/api/stream`).
- **ChatGPT Control (Two Options):**
  - **MCP Connector (`/mcp`):** Streamable HTTP JSON-RPC 2.0 MCP server exposing `list_events`, `schedule_event`, `update_event`, `delete_event`, `list_tasks`, `create_task`, `toggle_task`, `delete_task`.
  - **Custom GPT Actions (`/openapi.json`):** Dynamic OpenAPI 3.1.0 schema covering `/api/state`, `/api/events`, and `/api/tasks`.

## Quick Start
```bash
npm start
```
Server runs on `http://localhost:8080`:
- App UI: `http://localhost:8080/`
- OpenAPI Schema: `http://localhost:8080/openapi.json`
- MCP Endpoint: `http://localhost:8080/mcp`
- Health Check: `http://localhost:8080/api/health`

To expose publicly from Termux:
```bash
./start.sh
```

## Connect to ChatGPT

### Option 1: ChatGPT Custom GPT Actions (OpenAPI)
1. Ensure the server is reachable on a public `https://` URL (via tunnel or hosting on Render / Railway / Fly.io).
2. In ChatGPT, go to **Explore GPTs -> Create -> Configure -> Actions -> Create new action**.
3. Click **Import from URL** and enter:
   `https://<your-public-domain>/openapi.json`
4. Ask ChatGPT things like:
   - *"Schedule a dentist appointment on Dec 15 at 3:00 PM"*
   - *"Add a high-priority task to buy groceries by Dec 12"*
   - *"What do I have scheduled for December?"*

### Option 2: ChatGPT MCP Connector
1. In ChatGPT **Settings -> Connectors / Developer Mode**, add a new MCP server.
2. Set the server URL to:
   `https://<your-public-domain>/mcp`
3. ChatGPT can now invoke the 8 calendar/task MCP tools directly.

## Optional API Key Protection
Set `CALENDAR_API_KEY` before starting the server to require `Authorization: Bearer <key>` (or `X-API-Key: <key>`) on `/api/*` and `/mcp`:
```bash
CALENDAR_API_KEY="your-secret-key" npm start
```
