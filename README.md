# Poker Hands — Parser + API + Web (PokerStars Tournament Histories)

- Watches a folder with PokerStars tournament hand history .txt files and parses new/updated files.
- Stores parsed data in a local database (MySQL).
- Shows simple player stats (VPIP, PFR, 3‑bet, Fold to 3‑bet — by selected street) and a simple diagram of the current table (latest hand) in React.
- This is an educational, proof‑of‑concept project. It reads and processes only PokerStars tournament hand history text files stored on disk.

------

## Requirements
- Node.js 18+
- MySQL 8+ (create a database, e.g. `pokerhands`)

## Project layout
```
server/               # API + live events + watcher + parser + DB migrations
web/                  # React app (Vite)
```

2) Configure environment (`server/.env`):
```env
PORT=3001
HISTORY_DIR=poker-hands-history
DB_HOST=localhost
DB_PORT=3306
DB_USER=root
DB_PASSWORD=your_password
DB_NAME=pokerhands
DB_POOL=10

```
Create the database if it doesn’t exist:
```sql
CREATE DATABASE IF NOT EXISTS pokerhands CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
```

3) Run DB migrations:
```bash
npm run migrate
```

4) Start the dev server:
```bash
npm run dev
```

API (minimal):
- GET `http://localhost:3001/api/health`
- GET `http://localhost:3001/api/tournaments`
- GET `http://localhost:3001/api/tournaments/files` — list of HH files sorted by mtime with detected `tournament_number` and matched `tournament_id` if present
- GET `http://localhost:3001/api/hands?limit=200`
- GET `http://localhost:3001/api/stats/players` — supports query params like `tournament_id`, `tournament_number`, `current_table_only=1`, and `street=PREFLOP|FLOP|TURN|RIVER`

The server watches `HISTORY_DIR` with Chokidar; each new or changed file is parsed and new hands are stored. For every new hand, a `hand:new` event is emitted to connected clients.

## Data and stats (MVP)
The parser ingests tournament hand metadata (table/button, seats/stacks, blinds/antes, per‑street actions, community board, pot/collect lines). The app computes very basic, likely inaccurate aggregates for:
- VPIP (preflop voluntary money put in pot)
- PFR (preflop raise)
- 3‑bet (raise after a raise on the selected street)
- Fold to 3‑bet (player raised, then faced a 3‑bet and folded on the selected street)

Todo: Verify stats calculation: Stats are not verified and most likely calculated incorrectly

## Web app
1) Install and run:
```bash
cd web
npm install
npm run web:dev
npm run electron:dev
```
UI is available at `http://localhost:5173` (default Vite port). It fetches data via HTTP (TanStack Query) and listens for `hand:new` events for live refresh.

```env
VITE_API_URL=http://localhost:3001
```

Notes:
- In Electron, IPC replaces HTTP/Socket.IO; in the browser you use HTTP + Socket.IO.
- HISTORY_DIR and DB config are still read from `server/.env` unless overridden by environment variables.

## License
ISC