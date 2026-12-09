# Creating TreePair Apps

TreePair Apps are isolated, static web bundles (**HTML + CSS + JavaScript**) that run inside TreePair Desktop (`treepair-app://<appId>/`). They let you build custom tools, dashboards, timers, whiteboards, kanban boards, and API integrations that live alongside your workspaces and AI agents—without touching TreePair's source code.

---

## 1. What a TreePair App Is (and Is Not)

- **Apps are visual UIs for the user.** They render inside a sandboxed Electron `<webview>` using standard web technologies (vanilla HTML/CSS/JS or pre-bundled static assets from any frontend build tool).
- **Apps vs. MCP servers & Skills:** MCP servers and Agent Skills extend *AI agents* with tools and instructions. A **TreePair App** is a *screen for the human user* that can optionally connect bidirectionally with AI agents (exposing prompt commands, sending prompts/commands to chat or terminal, or providing declarative MCP tools over its own database).
- **Zero TreePair source dependency:** Everything an app needs is declared in `manifest.json` and accessed through the `window.treepair` bridge injected at runtime.
- **Platform availability:** TreePair Apps run on **TreePair Desktop** (v1).

---

## 2. Scopes & UI Placement

Every app declares a `scope` in `manifest.json`. Scope controls both **where the app appears in TreePair** and **how its storage is isolated**:

| Scope | UI Placement | Lifecycle on Project Switch | Database Isolation | Best For |
| --- | --- | --- | --- | --- |
| `global` | Fixed in the **right sidebar** | Instance stays mounted and preserves in-memory state (timers, audio, etc.) | Shared single DB (`global.sqlite`) | Pomodoro timer, global scratchpad, media/music embed |
| `workspace` | **Center tabs** via `+ > Apps` (supports split screen with chat/terminal) and compact **header badges** | Tabs and data switch automatically to the active project | Separate DB per project (`workspaces/<workspaceId>.sqlite`, where `workspaceId` is the project id) | Excalidraw, project Kanban/tasks, repo dashboards |
| `conversation` | **Center tabs** via `+ > Apps` (requires an active conversation) | Scoped to the active project & conversation context | Separate DB per project (`workspaces/<workspaceId>.sqlite`) | Conversation-linked inspectors, review checklists |

**Placement rule:** `global` apps never open as center tabs, and `workspace` / `conversation` apps never live in the right sidebar. When a `workspace` app calls `treepair.ui.setBadge(count)`, TreePair renders a compact icon badge in the project header; clicking it opens or focuses that app's tab.

---

## 3. Package Structure

A TreePair App is either a **local folder** (ideal for development with live reload) or a **`.zip` archive** (for sharing and installing). `manifest.json` **must sit at the root** of the folder or archive—never wrapped inside an extra top-level folder.

```text
my-app/
├── manifest.json     # Required: app metadata, scope, permissions, optional agent config
├── index.html        # Required (or path set in manifest.entry): must end in .html
├── icon.svg          # Optional: .svg or .png icon shown in sidebar, tabs, and manager
├── styles.css        # Local stylesheet
└── app.js            # External JS (inline <script> is blocked by CSP)
```

### Translations

An app is shown in the language the person chose in TreePair, reported as `ctx.language`. Keep every interface text in `locales/<language>.json` (`en.json` is required, other languages are optional) and load a generated `messages.js` before `app.js`; apps cannot `fetch` their own files because the sandbox blocks network requests. The official apps repository generates `messages.js` from `locales/` (see its `CONTRIBUTING.md`); for a local app you can write the same file by hand:

```js
window.treepairMessages = { en: { start: "Start" }, "pt-BR": { start: "Começar" } };
```

Look the text up by `ctx.language`, then by its base language (`pt`), then by `en`. Do not store translated text in the app database, and use `Intl` for dates and month or weekday names.

### Packaging Constraints
- **Paths:** Forward slashes only (`assets/app.js`), no leading `/`, no `\`, no drive prefixes (`C:`), and no `.` or `..` segments.
- **No symlinks:** Symbolic links are rejected in both `.zip` archives and folder installs.
- **ZIP archive limits:** Standard uncompressed (Store) or Deflate `.zip` only; max **500 files**; max **25 MB** total uncompressed size; no encrypted entries, ZIP64, or multi-disk archives.

---

## 4. `manifest.json` Schema v1 Reference

```json
{
  "schemaVersion": 1,
  "id": "workspace-tasks",
  "name": "Workspace Tasks",
  "shortName": "Tasks",
  "version": "1.0.0",
  "description": "Minimal workspace task checklist app.",
  "scope": "workspace",
  "entry": "index.html",
  "icon": "icon.svg",
  "permissions": {
    "storage": { "kv": true, "sqlite": true },
    "network": { "domains": ["api.example.com"] },
    "embeds": { "domains": ["www.youtube-nocookie.com"] },
    "secrets": [
      {
        "name": "api_token",
        "label": "Example API Token",
        "domains": ["api.example.com"]
      }
    ],
    "chat": { "send": true },
    "terminal": { "send": false },
    "agent": { "promptCommands": true, "tools": true }
  },
  "promptCommands": [
    {
      "id": "summarize-tasks",
      "label": "Summarize Tasks",
      "prefix": "/tasks "
    }
  ],
  "agent": {
    "instructions": "Manages workspace tasks. Use app_workspace_tasks_list_tasks before editing.",
    "tools": [
      {
        "name": "list_tasks",
        "description": "Lists tasks in the current workspace.",
        "readOnly": true,
        "inputSchema": {
          "type": "object",
          "properties": {
            "done": { "type": "boolean" }
          }
        },
        "sql": "SELECT id, title, done FROM tasks WHERE (:done IS NULL OR done = :done) ORDER BY id DESC LIMIT 50"
      }
    ]
  }
}
```

### Top-Level Fields

| Field | Required | Rules & Defaults |
| --- | --- | --- |
| `schemaVersion` | Yes | Must be `1`. |
| `id` | Yes | `^[a-z0-9][a-z0-9-]{1,40}$` (2–41 chars, lowercase letters, digits, hyphens; cannot start with `-`). |
| `name` | Yes | Non-empty string, max 60 characters. |
| `shortName` | No | Non-empty string, max 20 characters. Defaults to `name`. |
| `version` | Yes | Semver string (`^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$`), max 64 chars. |
| `description` | No | String, max 240 characters. Defaults to `""`. |
| `scope` | Yes | `"global"`, `"workspace"`, or `"conversation"`. |
| `entry` | Yes | Relative path ending with `.html`. |
| `icon` | No | Relative path ending with `.svg` or `.png` (or `null`). |
| `permissions` | No | Object declaring capabilities. All omitted permissions default to `false` / `[]`. |
| `promptCommands` | No | Array of `{ id, label, prefix }`. Requires `permissions.agent.promptCommands: true`. |
| `agent` | No | `{ instructions?, tools? }`. Requires `permissions.agent.tools: true`. |

### `permissions` Rules

- **`storage.kv`** (`boolean`): Enables `treepair.kv.*`.
- **`storage.sqlite`** (`boolean`): Enables `treepair.db.*`.
- **`network.domains`** (`string[]`): Qualified lowercase hostnames only (e.g., `"api.github.com"`). Protocols (`https://`), ports, paths, wildcards (`*.example.com`), `localhost`, and IP addresses (`127.0.0.1`) are rejected.
- **`embeds.domains`** (`string[]`): Qualified hostnames allowed in `<iframe>` embeds via CSP `frame-src`. Same hostname validation rules apply.
- **`secrets`** (`Array<{ name, label, domains }>`):
  - `name`: `^[a-z][a-z0-9_]{1,40}$` (unique within the app).
  - `label`: Non-empty string, max 80 chars (displayed in TreePair's native Secrets dialog).
  - `domains`: Non-empty `string[]`. **Every domain listed in a secret's `domains` must also appear in `permissions.network.domains`.**
- **`chat.send`** (`boolean`): Enables `treepair.chat.send(...)`.
- **`terminal.send`** (`boolean`): Enables `treepair.terminal.send(...)`.
- **`agent.promptCommands`** (`boolean`): Required if `promptCommands` is non-empty.
- **`agent.tools`** (`boolean`): Required if `agent.instructions` or `agent.tools` is provided.

### `promptCommands` & `agent` Fields

- Each `promptCommands[i]` requires:
  - `id`: `^[a-z0-9][a-z0-9_-]{1,40}$` (unique).
  - `label`: Non-empty string, max 60 chars.
  - `prefix`: Non-empty string, max 120 chars (inserted into the chat composer when clicked from `+ > Apps`).
- `agent.instructions`: String up to **300 characters**. Keep it to one concise sentence telling AI agents when to use your app's tools.
- Each `agent.tools[i]` requires:
  - `name`: `^[a-z][a-z0-9_]{1,40}$` (unique; exposed to agents as `app_<appId_underscored>_<name>`).
  - `description`: Non-empty string, max 240 chars.
  - `readOnly`: Boolean (defaults to `false`). Set `true` for read queries; `false` triggers live `onDataChange` updates in the open app UI.
  - `inputSchema`: JSON Schema object (defaults to `{ "type": "object", "properties": {} }`).
  - `sql`: Declarative SQL statement (max 4000 chars) executed against the app's SQLite DB using `:param` named bindings from tool arguments.
  - `kvOp`: Optional declarative KV operation object (e.g., `{ "op": "get" | "set" | "delete" | "list", "key": "..." }`).

> **Upgrades & Reloads:** If an app update or dev-mode reload adds *new* permissions (or binds an existing secret to a new domain), TreePair holds the update and asks the user to approve the new permissions first.

---

## 5. `window.treepair` Bridge API Reference

Inside your app, `window.treepair` is exposed via Electron's `contextBridge`. Do not bundle or import any Node.js modules.

### Context & Lifecycle (Always Available)

```ts
type AppContext = {
  appId: string;
  scope: "global" | "workspace" | "conversation";
  workspaceId: string | null;
  theme: "dark" | "light";
  language: string; // the interface language chosen in TreePair, for example "en" or "pt-BR"
};

const ctx = await window.treepair.getContext();
const unsubscribe = window.treepair.onContextChange((nextCtx) => {
  // Runs when workspaceId, theme or language changes
});
```

### UI Badges (Always Available)

```js
// Set a numeric badge (0 or null clears the badge)
await window.treepair.ui.setBadge(3, "3 open tasks");
await window.treepair.ui.setBadge(0);
```

### Key-Value Storage (`permissions.storage.kv: true`)

Stores JSON-serializable values inside a host-managed internal table (`_treepair_kv`). Keys are max 512 chars; serialized values are max **256 KiB** each and share the 50 MB per-database quota.

```js
await window.treepair.kv.set("prefs", { workMinutes: 25, sound: true });
const prefs = await window.treepair.kv.get("prefs"); // null if missing
const keys = await window.treepair.kv.list("item:"); // sorted string[], LIKE wildcards escaped
await window.treepair.kv.delete("prefs");            // boolean
```

### SQLite Storage (`permissions.storage.sqlite: true`)

Each app owns an isolated SQLite database (`global.sqlite` for `global` apps; `workspaces/<workspaceId>.sqlite` for `workspace`/`conversation` apps; the `workspace` scope is per project, shared by all of its spaces). Create and migrate your own schema on startup using `CREATE TABLE IF NOT EXISTS`.

```js
await window.treepair.db.run(
  "CREATE TABLE IF NOT EXISTS sessions (id INTEGER PRIMARY KEY AUTOINCREMENT, label TEXT NOT NULL, minutes INTEGER NOT NULL, created_at TEXT NOT NULL)"
);

const insertRes = await window.treepair.db.run(
  "INSERT INTO sessions (label, minutes, created_at) VALUES (?, ?, ?)",
  ["Deep work", 25, new Date().toISOString()]
);
// insertRes -> { changes: 1, lastInsertRowid: 1 }

const { rows, truncated } = await window.treepair.db.query(
  "SELECT id, label, minutes, created_at FROM sessions ORDER BY id DESC LIMIT 20"
);

// Atomic batch writes (automatic BEGIN / COMMIT / ROLLBACK)
await window.treepair.db.transaction([
  { sql: "UPDATE tasks SET done = 1 WHERE id = :id", params: { id: 42 } },
  { sql: "INSERT INTO audit (action) VALUES (?)", params: ["completed"] }
]);
```

#### SQLite Rules & Quotas
- **Parameterized queries only:** Pass parameters via positional arrays (`?`) or named objects (`:name`). Never interpolate untrusted strings into SQL.
- **Row cap:** `query()` returns at most **1,000 rows** (`truncated: true` if more exist).
- **Disk quota:** **50 MB** total across the `.sqlite`, `-wal`, and `-shm` files.
- **Blocked SQL:** `ATTACH`, `DETACH`, `LOAD_EXTENSION`, `VACUUM INTO`, direct access to `_treepair_kv`, and any `PRAGMA` outside the safe allowlist (`table_info`, `user_version`, `index_list`, `foreign_key_list`).

### Network Proxy & Domain-Bound Secrets (`permissions.network.domains`)

Direct browser `fetch()` and `XMLHttpRequest` are blocked by CSP (`connect-src 'none'`). Always use `window.treepair.fetch(url, options)`:

```js
const res = await window.treepair.fetch("https://api.example.com/v1/tasks", {
  method: "POST",
  headers: {
    "Content-Type": "application/json",
    "Authorization": "Bearer {{secret:api_token}}"
  },
  body: JSON.stringify({ title: "Ship v1" })
});
// res -> { ok: boolean, status: number, statusText: string, headers: Record<string, string>, body: string }
```

- **HTTPS only:** Non-HTTPS URLs and IP literals are rejected.
- **Allowlisted domains only:** Hostname must exactly match an entry in `permissions.network.domains`.
- **Secret injection:** Use `{{secret:SECRET_NAME}}` **only in request headers**. Putting a secret placeholder in the URL or request body throws an error. TreePair resolves the secret from OS-encrypted storage (`safeStorage`) **only if the target hostname is listed in that secret's `domains`**.
- **Redirects & limits:** Cross-domain redirects automatically strip `Authorization` and secret-bearing headers. Max 5 redirects, 15s timeout, 5 MB response body limit, `set-cookie` stripped from response headers.
- **Forbidden request headers:** `host`, `cookie`, `content-length`, `connection`, `keep-alive`, `transfer-encoding`, `upgrade`, `proxy-authorization`, `te`, `trailer`.

### Chat, Terminal & Real-Time Agent Events

```js
// Requires permissions.chat.send: true
await window.treepair.chat.send({
  text: "Review these completed Pomodoro sessions and suggest tomorrow's plan."
});

// Requires permissions.terminal.send: true
await window.treepair.terminal.send({
  command: "npm test\n"
});

// Requires permissions.agent.tools: true
const stopListening = window.treepair.events.onDataChange((event) => {
  // Reload rows from treepair.db / treepair.kv when an agent writes via MCP
  loadData();
});
```

---

## 6. Theming with CSS Variables

TreePair keeps `data-theme="dark"` or `data-theme="light"` updated on `<html>` (`document.documentElement`) and injects these CSS custom properties on `:root`:

| Variable | Role | Recommended Standalone Fallback (Dark) |
| --- | --- | --- |
| `--tp-bg` | App canvas background | `#0b0c0e` |
| `--tp-surface` | Panels, cards, inputs | `#131418` |
| `--tp-text` | Primary text | `#ebebed` |
| `--tp-muted` | Secondary labels & captions | `#999ba3` |
| `--tp-border` | Hairline dividers & borders | `rgba(255, 255, 255, 0.14)` |
| `--tp-accent` | Active / primary action highlight | `#5b7cff` |

Always provide `var(--tp-..., fallback)` in your CSS so your UI matches TreePair's dark/light themes automatically while remaining testable in a regular browser.

---

## 7. Security Model (5 Layers)

1. **WebView Sandbox:** Every app runs in `treepair-app://<appId>/` with `partition="persist:treepair-app-<appId>"`, `contextIsolation=yes`, `nodeIntegration=no`, `sandbox=yes`, `webSecurity=yes`. Cross-origin navigation and `window.open()` popups are blocked.
2. **Dynamic CSP:** TreePair injects:
   ```text
   default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline';
   img-src 'self' data: blob:; media-src 'self' data: blob:; font-src 'self' data:;
   connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none';
   frame-src 'none' (or approved permissions.embeds.domains)
   ```
   Because `script-src` is `'self'`, **never put inline `<script>...</script>` blocks or inline `onclick="..."` handlers in your HTML**. Always load scripts via `<script src="app.js"></script>` and attach listeners in JS.
3. **Unforgeable Host Identity:** The Electron main process tracks `webContents.id -> { appId, workspaceId }` and validates every IPC call against approved manifest permissions. An app cannot spoof another app's ID or touch files outside its root.
4. **Safe SQLite & Path Containment:** Extensions are disabled, dangerous SQL keywords/PRAGMAs are blocked, DBs are capped at 50 MB / 1,000 rows per query, and file resolution verifies `realpathSync` containment.
5. **Domain-Bound Secrets & Anti-SSRF Proxy:** Secrets are encrypted via OS `safeStorage`, entered only in TreePair's native UI, never exposed to app JS, and only injected into headers for bound domains after DNS anti-SSRF checks reject private, loopback, link-local, and multicast IPs (including across redirects).

---

## 8. Bidirectional Agent Integration

Agent integration is **100% optional**:
- **App → Agent:** Declare `promptCommands` (with `permissions.agent.promptCommands: true`) to add one-click shortcuts under `+ > Apps` in the chat composer, or use `chat.send` / `terminal.send` to dispatch actions from buttons in your app.
- **Agent → App:** Declare `agent.instructions` and `agent.tools` (with `permissions.agent.tools: true`). TreePair exposes each tool to AI agent sessions (Claude Code, Codex, OpenCode, Antigravity) through its `/mcp/apps` server as `app_<appId_underscored>_<toolName>`. Declarative SQL/KV tools run even when your app window is closed, and non-`readOnly` tools emit `onDataChange` events so open tabs/panels refresh immediately.

---

## 9. Complete End-to-End Example: Pomodoro Timer (with SQLite History)

Create a folder `pomodoro-timer/` with these four files:

### `manifest.json`
```json
{
  "schemaVersion": 1,
  "id": "pomodoro-timer",
  "name": "Pomodoro Timer",
  "shortName": "Pomodoro",
  "version": "1.0.0",
  "description": "Focus timer with persistent SQLite session history.",
  "scope": "global",
  "entry": "index.html",
  "icon": "icon.svg",
  "permissions": {
    "storage": { "sqlite": true }
  }
}
```

### `icon.svg`
```xml
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
  <circle cx="12" cy="13" r="8"/>
  <path d="M12 9v4l2.5 1.5"/>
  <path d="M9 2h6"/>
</svg>
```

### `index.html`
```html
<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Pomodoro Timer</title>
    <link rel="stylesheet" href="styles.css" />
  </head>
  <body>
    <main class="shell">
      <header class="head">
        <h1>Pomodoro</h1>
        <span id="status" class="muted">Ready</span>
      </header>
      <section class="timer-card">
        <div id="clock" class="clock">25:00</div>
        <input id="label" type="text" maxlength="80" placeholder="What are you focusing on?" />
        <div class="actions">
          <button id="toggle-btn" class="primary" type="button">Start</button>
          <button id="reset-btn" type="button">Reset</button>
          <button id="complete-btn" type="button">Log 25m</button>
        </div>
      </section>
      <section class="history">
        <h2>Recent Sessions</h2>
        <ul id="history-list"></ul>
      </section>
    </main>
    <script src="app.js"></script>
  </body>
</html>
```

### `styles.css`
```css
:root {
  color-scheme: dark light;
}
* { box-sizing: border-box; }
body {
  margin: 0;
  padding: 16px;
  font-family: system-ui, -apple-system, sans-serif;
  background: var(--tp-bg, #0b0c0e);
  color: var(--tp-text, #ebebed);
}
.shell { display: grid; gap: 14px; max-width: 420px; margin: 0 auto; }
.head { display: flex; justify-content: space-between; align-items: baseline; }
.head h1 { margin: 0; font-size: 16px; }
.muted { color: var(--tp-muted, #999ba3); font-size: 12px; }
.timer-card, .history {
  background: var(--tp-surface, #131418);
  border: 1px solid var(--tp-border, rgba(255, 255, 255, 0.14));
  border-radius: 8px;
  padding: 14px;
}
.clock { font-size: 42px; font-weight: 600; font-variant-numeric: tabular-nums; text-align: center; margin-bottom: 12px; }
input {
  width: 100%;
  padding: 8px 10px;
  border-radius: 6px;
  border: 1px solid var(--tp-border, rgba(255, 255, 255, 0.14));
  background: var(--tp-bg, #0b0c0e);
  color: var(--tp-text, #ebebed);
  margin-bottom: 10px;
}
.actions { display: flex; gap: 8px; }
button {
  flex: 1;
  padding: 8px 10px;
  border-radius: 6px;
  border: 1px solid var(--tp-border, rgba(255, 255, 255, 0.14));
  background: transparent;
  color: var(--tp-text, #ebebed);
  cursor: pointer;
}
button.primary { background: var(--tp-accent, #5b7cff); border-color: transparent; color: #fff; font-weight: 600; }
.history h2 { margin: 0 0 10px; font-size: 13px; color: var(--tp-muted, #999ba3); }
#history-list { list-style: none; padding: 0; margin: 0; display: grid; gap: 6px; font-size: 13px; }
#history-list li { display: flex; justify-content: space-between; border-bottom: 1px solid var(--tp-border, rgba(255,255,255,0.08)); padding-bottom: 6px; }
```

### `app.js`
```js
"use strict";

(function () {
  const DURATION_SEC = 25 * 60;
  let remaining = DURATION_SEC;
  let timerId = null;

  const clockEl = document.getElementById("clock");
  const statusEl = document.getElementById("status");
  const labelEl = document.getElementById("label");
  const toggleBtn = document.getElementById("toggle-btn");
  const resetBtn = document.getElementById("reset-btn");
  const completeBtn = document.getElementById("complete-btn");
  const historyList = document.getElementById("history-list");

  function formatTime(sec) {
    const m = String(Math.floor(sec / 60)).padStart(2, "0");
    const s = String(sec % 60).padStart(2, "0");
    return `${m}:${s}`;
  }

  async function updateBadge() {
    if (!window.treepair?.ui) return;
    const mins = timerId ? Math.ceil(remaining / 60) : 0;
    await window.treepair.ui.setBadge(mins, mins ? `${mins}m remaining` : "");
  }

  function renderClock() {
    clockEl.textContent = formatTime(remaining);
    toggleBtn.textContent = timerId ? "Pause" : "Start";
    statusEl.textContent = timerId ? "Focusing" : "Ready";
  }

  async function initDb() {
    await window.treepair.db.run(
      "CREATE TABLE IF NOT EXISTS sessions (id INTEGER PRIMARY KEY AUTOINCREMENT, label TEXT NOT NULL, minutes INTEGER NOT NULL, completed_at TEXT NOT NULL)"
    );
  }

  async function refreshHistory() {
    const { rows } = await window.treepair.db.query(
      "SELECT label, minutes, completed_at FROM sessions ORDER BY id DESC LIMIT 8"
    );
    historyList.innerHTML = "";
    for (const row of rows) {
      const li = document.createElement("li");
      const title = document.createElement("span");
      title.textContent = row.label || "Focus session";
      const meta = document.createElement("span");
      meta.className = "muted";
      meta.textContent = `${row.minutes}m`;
      li.append(title, meta);
      historyList.append(li);
    }
  }

  async function logSession(minutes) {
    const label = labelEl.value.trim() || "Focus session";
    await window.treepair.db.run(
      "INSERT INTO sessions (label, minutes, completed_at) VALUES (?, ?, ?)",
      [label, minutes, new Date().toISOString()]
    );
    await refreshHistory();
  }

  function stopTimer() {
    if (timerId) {
      clearInterval(timerId);
      timerId = null;
    }
    renderClock();
    updateBadge();
  }

  toggleBtn.addEventListener("click", () => {
    if (timerId) {
      stopTimer();
      return;
    }
    timerId = setInterval(async () => {
      remaining -= 1;
      renderClock();
      if (remaining % 60 === 0) updateBadge();
      if (remaining <= 0) {
        stopTimer();
        remaining = DURATION_SEC;
        renderClock();
        await logSession(25);
      }
    }, 1000);
    renderClock();
    updateBadge();
  });

  resetBtn.addEventListener("click", () => {
    stopTimer();
    remaining = DURATION_SEC;
    renderClock();
  });

  completeBtn.addEventListener("click", async () => {
    await logSession(25);
  });

  (async function start() {
    renderClock();
    if (!window.treepair) return;
    await initDb();
    await refreshHistory();
  })();
})();
```

---

## 10. Packaging & Installing in TreePair

### Option A — Dev Mode (Local Folder)
1. Open **Apps** (`/apps`) from TreePair's left sidebar.
2. Click **Install local** and choose your `pomodoro-timer/` folder (with Dev Mode enabled).
3. Review the requested permissions and click **Install**.
4. Edit files on disk and click **Reload** in `/apps` whenever you make changes (manifest changes that add new permissions will prompt for approval).

### Option B — Distributable `.zip` Archive
Make sure `manifest.json` is at the **top level** of the archive (not nested inside `pomodoro-timer/manifest.json`):

```bash
# macOS / Linux
cd pomodoro-timer
zip -r ../pomodoro-timer.zip manifest.json index.html icon.svg styles.css app.js
```

```powershell
# Windows (PowerShell)
Compress-Archive -Path pomodoro-timer\* -DestinationPath pomodoro-timer.zip -Force
```

Then open **Apps** (`/apps`) → **Install local** → select `pomodoro-timer.zip`, review permissions, and confirm. Because `scope` is `"global"`, **Pomodoro** appears in TreePair's right sidebar and keeps ticking across project switches.

## Official apps and community apps

Official apps live in the independent, public `treepair-apps` repository: source in `apps/<id>/`, versioned ZIPs in `packages/`, and a catalog (`manifest.json`) with each version's SHA-256 digest, its permissions, the compatible Desktop version interval and whether the app is installed by default. The TreePair team maintains them. Fixes to an official app arrive as an issue and a pull request in that repository, and its `CONTRIBUTING.md` describes the layout, translations, screenshots and permissions.

A new app of your own is not added there. Publish it in a repository of your own, with the license you choose. A separate community list, generated automatically and checked automatically (not reviewed by the TreePair team), is planned and does not exist yet. Until then, you and the people you share it with install the ZIP with **Install local**.

To check an official package, run `node scripts/validate-apps.mjs` in the `treepair-apps` repository. It checks the final ZIP with the same manifest and archive checks as the TreePair host, and that the ZIP is exactly the app's source.
