# MCAA Football

Online, browser-based, multiplayer 2D American football for the **Minecraft Collegiate Athletic Association**.
Retro 16-bit presentation, server-authoritative simulation, one human per athlete, standardized CPU athletes for every open position.

- **Stack:** TypeScript · Phaser 3 · Vite · Node.js (≥ 22.5) · Express 5 · Socket.IO · SQLite (`node:sqlite`, no native build)
- **Architecture:** the server runs the whole game at 20 ticks/s; browsers send only inputs (movement vector, sprint/hold flags, button presses, play calls) and render interpolated snapshots.

See [`DEVELOPMENT.md`](DEVELOPMENT.md) for the feature checklist, roadmap and known limitations.

---

## Install

```bash
git clone <this repo> && cd israel-mcaa
npm install
```

Node **22.5 or newer** is required (built-in SQLite). Node prints an "SQLite is an experimental feature" warning; it is harmless.

## Local development

```bash
npm run dev          # server on :3001 (auto-restarts) + Vite client on :5173
```

Open <http://localhost:5173>. Vite proxies `/api` and `/socket.io` to the server.

On first start the server creates an administrator and prints the credentials:

```
 MCAA Football: initial administrator account created
   username: admin
   password: <random>
```

Set `ADMIN_USERNAME` / `ADMIN_PASSWORD` before the first start to choose them yourself.

### Optional demo data

```bash
MCAA_SEED=1 npm run dev
```

Creates two clearly labelled demo teams (*Demo Creepers*, *Demo Endermen*) and four demo members `demo1`–`demo4` (password `demo1234`) with admin-built, locked athletes. Nothing is seeded if any team already exists. Do not use demo data in a real league database.

### Environment variables

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `3001` | HTTP + Socket.IO port |
| `MCAA_DB` | `data/mcaa.db` | SQLite database file |
| `ADMIN_USERNAME` / `ADMIN_PASSWORD` | `admin` / random | First administrator (only used when no admin exists) |
| `MCAA_SEED` | off | `1` seeds demo teams/accounts into an empty database |
| `MCAA_SERVER` | `http://localhost:3001` | Where the Vite dev server proxies API/socket traffic |
| `MCAA_SIM_SPEED` | `1` | Fast-forwards the simulation (automated tests only — never in production) |

## Testing

```bash
npm run typecheck    # TypeScript (server, client, shared, tests)
npm test             # headless engine test: full CPU-vs-CPU games (GAMES=6 by default)
npm run test:mp      # end-to-end multiplayer test against a real server
```

`test:mp` boots the server on a temporary database, connects a member and a guest on opposing teams through Socket.IO, plays a complete game with live inputs and checks: snapshot streaming, that assignments are never sent to the opponent, duplicate-login kicking, disconnect → CPU takeover → rejoin, invalid/spoofed input being ignored, and that the unofficial result and stats are stored.

## Multiplayer testing by hand

1. `MCAA_SEED=1 npm run dev`
2. Open two different browsers (or one normal + one private window — sessions are per browser profile).
3. Log in as `demo1` in one and `demo3` in the other (or use **Play as guest**).
4. Window A: **Play → Create lobby** (pick the two demo teams). Copy the invite link or code.
5. Window B: open the invite link (or **Join by code**).
6. Each player clicks **Play here** on a different team, B clicks **Ready up**, A clicks **Start game**.
7. Vote for captains, choose gameplans, and play. Open a third window as a spectator if you like.

To test on other machines on your network, run `npm run dev` and browse to `http://<your-ip>:5173`.

## Production deployment

```bash
npm ci
npm run build        # builds the client into dist/
PORT=8080 MCAA_DB=/var/lib/mcaa/mcaa.db npm start
```

The server serves `dist/` and the API/WebSockets from one port. Put it behind a TLS reverse proxy (Caddy, nginx) that forwards WebSocket upgrades for `/socket.io`. Back up the SQLite file (it uses WAL mode; back up `mcaa.db`, `mcaa.db-wal` and `mcaa.db-shm` together or use `sqlite3 .backup`).

Run a single server process: games live in memory, so horizontal scaling is not supported. If the server restarts during an official game, that game is reset to *scheduled* (logged in the event log) and must be replayed.

## Admin setup (first league setup)

1. Log in as the administrator → **Admin**.
2. **Teams:** create each team (name, abbreviation, colors, stadium, optional logo ≤ 200 KB).
3. **Users:** create an account for each member (username, display name, Discord ID, team). The initial password is shown once — send it privately. Mark trusted staff as *Authorized player creator* if they should build athletes. Assign coaches with the *Coaches* column.
4. **Athletes:** create each member's athlete (position, optional two-way position, height/weight, archetype, skin tone, every 1–99 attribute). *Apply template* fills a position-appropriate starting point. Assign the athlete to the member and team, then **Lock** the build. Only locked builds may play in official games. Every attribute change is written to the audit log; builds in a live official game cannot be edited. Bulk import accepts a JSON array.
5. **Settings:** standardized CPU rating (default 75 — identical for every CPU athlete on both teams), absent-athlete policy, guest access, official game clock/overtime/spectator delay.
6. **Games:** schedule official games. An official lobby opens immediately with locked settings; rostered members are auto-seated. After the game the result is **pending** until you approve or reject it. Approved results feed leaderboards and career stats. Export per-game or league stats as CSV/JSON.
7. Coaches set depth charts on their team page (**Teams → team → Depth chart**).

Members can view their athletes on **Profile** but can never create or modify builds. There is no public player builder, skill-point system or self-progression.

## Controls

| Key | Action |
|---|---|
| **W A S D** / arrows | Move |
| **Shift** | Sprint (drains stamina) |
| **Space** | Primary: snap · bullet pass · juke · tackle / swat · punch block · possession catch · kick meter |
| **E** | Secondary: lob pass · handoff/pitch · truck · dive / interception · anchor · aggressive catch |
| **Q** | Special: throw away · spin · hit stick · pancake |
| **R** | Adjust / hold: QB keep · fair catch · hold to protect the ball |
| **1–5** | Select QB target (numbers float over receivers) |
| **Tab** (hold) | Show your assignment |
| **C** | Team chat & quick callouts |
| **V** | Cycle camera (auto, player, QB/wide, coach full-field, follow-ball, sideline) |
| **B** | Box score |

All keys can be rebound on the **Controls** page (saved per browser). Standard gamepads work (left stick, A/X/B/Y, RT sprint, D-pad/LB targets). On touch devices an on-screen stick and buttons appear in game.

**Don't move before the snap** on offense — it's a false start. Defenders may shift but must be onside at the snap. The play clock enforces delay of game (a second consecutive expiry auto-snaps so a game can never stall).

## Game flow

Lobby → captain election → gameplan selection → coin toss → (play selection → pre-snap → live → dead ball) … → halftime → … → overtime (if enabled and tied) → final.

- **Play calling:** coach → starting QB → captain → alternate captain → CPU coordinator. Only the active caller sees the menu; teammates see who is calling. If time runs out the CPU coordinator picks. Opponents never see your call.
- **Captains:** elected per game (one vote each, self-vote allowed, coaches don't vote, runner-up is alternate, random tiebreak; a lone human is captain automatically; no stat bonuses). If both captains are away, the connected athlete with the most votes acts as captain.
- **Coach → captain messages** are private, rate-limited presets or short custom text, delivered only to the active captain's HUD.
- **Disconnects:** your athlete is CPU-controlled immediately; reconnecting (just reload — you are offered a rejoin) returns control at the next dead ball. A newer login for the same account kicks the old window.

## Known limitations

See the full list in [`DEVELOPMENT.md`](DEVELOPMENT.md#known-limitations). The headline items: audibles and pre-snap motion are **not available yet**; Discord login is **not available yet**; there is no voice chat; alternate uniform sets are generated from team colors only; holding / pass interference / other live-ball penalties are not called; games are single-server and in-memory.

## Project layout

```
shared/        constants, attributes & OVR formulas, playbook (formations, routes, plays), network protocol
server/game/   simulation engine (Game.ts), CPU AI (ai.ts), CPU coordinator (coordinator.ts), stats, postgame summary
server/        db.ts (SQLite), api.ts (REST), lobby.ts (lobbies, sockets, rooms), index.ts, seed.ts
client/        main.ts (router), net.ts, input.ts, audio.ts, ui/* (screens, lobby, admin, game HUD), game/* (Phaser scene, sprites)
tests/         sim.test.ts (engine), multiplayer.test.mts (end-to-end)
```
