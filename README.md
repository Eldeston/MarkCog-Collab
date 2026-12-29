# MarkCog Collab — AI-Powered Offline-First Project Management PWA

Mobile Application Development (UCA / FEUC) — Final Assessment (Task 1, due **15 January 2027**).

> Built from the preparation workshops (`Activity 1`–`5`: Express, MongoDB, IndexedDB, Service Worker, Profile/Auth) and aligned with the **Deliverable 1 Project Proposal** (`../Mobile%20Development%20Deliverable%201.md`) and Figma prototypes (`../assets/Stylesheet.png`, `../assets/Phone%20Layout.png`, `../assets/Desktop%20Layout.png`).

## Proposal Feature Mapping (Baseline Status)

| Proposal Area | Baseline Implementation |
| --- | --- |
| **Responsive UI (Desktop & Mobile)** | Left blue sidebar rail on desktop, floating bottom pill bar on mobile (`Home`, `Dashboard`, `Shared`, `Agents`, `Account`), light/dark theme toggle matching Figma stylesheet (`#007bff`, `#cce6ff`, `#041e3a`). |
| **Kanban Project Management** | Project overview cards with milestone progress %, nested column previews, full board detail view, create/delete boards, add columns, add/toggle/delete tasks. |
| **Offline-First Storage & Sync** | IndexedDB (`MarkCogCollabDB` with `projects`, `syncQueue`, `meta` stores) + queued mutations + automatic two-way sync via `POST /api/sync/:email` when back online. |
| **PWA Installability & Airplane Mode** | `public/manifest.json`, SVG app icon (`public/icons/icon.svg`), and `public/sw.js` pre-caching the full app shell with offline navigation fallback. |
| **Account Management & Auth** | `public/auth.html` + `POST /api/auth/signup` / `POST /api/auth/login` with salted `scrypt` password hashing (Node built-in `crypto`, zero extra dependencies) and `GET`/`PUT /api/profile/:email`. |
| **AI Planning Agents** | `POST /api/ai/plan` calling Google Gemini (`GEMINI_API_KEY` server-side only) with an offline-capable local rule-based planner fallback, plus saving generated plans directly as Kanban boards. |
| **Search & Organization** | Instant offline search across projects & tasks + workspace filtering (`Personal`, `Academic`, `Team`). |

## Project Structure

```text
MarkCog-Collab/
├── app.js                  # Express 5 + MongoDB REST API, sync & Gemini AI route
├── package.json            # Dependencies: dotenv, express, mongodb
├── .env.example            # Environment variable template
└── public/
    ├── index.html          # Main SPA shell (Home, Dashboard, Shared, Agents, Account)
    ├── auth.html           # Login / Sign-up page
    ├── manifest.json       # Web App Manifest
    ├── sw.js               # Service Worker for offline app-shell caching
    ├── icons/icon.svg      # Vector app icon
    ├── css/style.css       # Figma-matched responsive styles + dark mode
    └── js/
        ├── register-sw.js  # Service Worker registration
        ├── indexed-db.js   # Local-first IndexedDB wrapper + sync queue
        ├── api.js          # REST client + batch sync helper
        ├── auth.js         # Sign-in / sign-up controller
        └── app.js          # Main SPA controller & Kanban interactions
```

## Local Setup

1. Copy `.env.example` to `.env` and set your values:
   - `PORT=3000`
   - `MONGODB_URI=mongodb://127.0.0.1:27017`
   - `DB_NAME=markcog_collab`
   - `GEMINI_API_KEY=` *(optional — without it, the local rule-based planner handles AI plan generation)*
2. Install dependencies:
   ```bash
   npm install
   ```
3. Start the server:
   ```bash
   npm start
   ```
   *(If MongoDB isn't running locally, the server still starts in offline-capable mode so IndexedDB and the Service Worker can be tested right away.)*

## Final Submission Checklist (Task 1)

- [ ] Verify installability via `manifest.json` and Service Worker (`sw.js`) in Chrome DevTools → Application.
- [ ] Test full **Airplane Mode / Offline** flow: load `/`, navigate tabs, create/edit boards & tasks, reload offline, then reconnect and confirm sync.
- [ ] Record the required **Video Demonstration**.
- [ ] Confirm all dependencies are listed in `package.json`.
- [ ] **Delete `node_modules/`** before zipping (must stay under 512 MB).
