# December Calendar & Tasks (PWA + ChatGPT API & MCP)

AMOLED full-screen mobile calendar and task manager synced in real time with ChatGPT via **Custom GPT Actions (OpenAPI 3.1)** and an **MCP Streamable HTTP server**.

## Live Deployment Links
- **Live App (Full-Screen PWA on GitHub Pages):** https://suz41.github.io/december-calendar/
- **API Base (Supabase Edge Function):** https://bfjnyohymxsbxcgfgziy.supabase.co/functions/v1/calendar-api
- **ChatGPT OpenAPI Schema:** https://bfjnyohymxsbxcgfgziy.supabase.co/functions/v1/calendar-api/openapi.json
- **ChatGPT MCP Endpoint:** https://bfjnyohymxsbxcgfgziy.supabase.co/functions/v1/calendar-api/mcp
- **API Health Check:** https://bfjnyohymxsbxcgfgziy.supabase.co/functions/v1/calendar-api/api/health

## Full-Screen on Mobile (No Browser Header)
1. Open https://suz41.github.io/december-calendar/ in Chrome (Android) or Safari (iOS).
2. Tap browser menu → **Add to Home Screen / Install app** to launch full screen with no browser URL bar.
3. In a regular mobile browser tab, tapping the page (or the header fullscreen icon) also activates browser fullscreen mode.

## Connect to ChatGPT

### Option 1: ChatGPT Custom GPT Actions (OpenAPI)
1. In ChatGPT, go to **Explore GPTs → Create → Configure → Actions → Create new action**.
2. Click **Import from URL** and paste:
   ```text
   https://bfjnyohymxsbxcgfgziy.supabase.co/functions/v1/calendar-api/openapi.json
   ```
3. Ask ChatGPT things like:
   - *"Schedule a dentist appointment on Dec 15 at 3:00 PM"*
   - *"Add a high-priority task to buy groceries by Dec 12"*
   - *"What do I have scheduled for December?"*

### Option 2: ChatGPT MCP Connector
1. In ChatGPT **Settings → Connectors / Developer Mode**, add a Streamable HTTP MCP server.
2. Set the server URL to:
   ```text
   https://bfjnyohymxsbxcgfgziy.supabase.co/functions/v1/calendar-api/mcp
   ```
3. ChatGPT can invoke `list_events`, `schedule_event`, `update_event`, `delete_event`, `list_tasks`, `create_task`, `toggle_task`, and `delete_task`.

---

## Local Development / Self-Hosting
Run the zero-dependency Node server locally:
```bash
npm start
```
- Local UI: `http://localhost:8080/`
- Local OpenAPI: `http://localhost:8080/openapi.json`
- Local MCP: `http://localhost:8080/mcp`

To run locally with a public tunnel on Termux:
```bash
./start.sh
```

## Optional API Key Protection
Set `CALENDAR_API_KEY` (via environment variable locally, or `supabase secrets set CALENDAR_API_KEY=...` on Supabase) to require `Authorization: Bearer <key>` or `X-API-Key: <key>` on `/api/*` and `/mcp`:
```bash
CALENDAR_API_KEY="your-secret-key" npm start
```
