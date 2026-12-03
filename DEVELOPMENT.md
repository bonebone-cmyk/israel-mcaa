# MCAA Football — development checklist & roadmap

Legend: ✅ done and tested · 🟡 partial (see note) · ❌ not available yet (labelled as unavailable in the UI where relevant)

## First playable multiplayer release — acceptance criteria

| Criterion | Status | How it is verified |
|---|---|---|
| Two or more browsers can join the same game | ✅ | `npm run test:mp`; manual two-browser test (README) |
| Players on opposing teams | ✅ | test:mp seats a member and a guest on opposite teams |
| Each human controls only their own athlete | ✅ | server maps socket → user key → athlete; inputs for anyone else are impossible |
| Empty positions filled by standardized CPU athletes | ✅ | `fillSlots` + `standardCpuAttributes(pos, cpu_ovr)` |
| Snap, pass, catch, run, tackle | ✅ | engine + human actions; headless sim + browser test |
| Downs, scoring | ✅ | sim test plays full games incl. OT |
| A complete game | ✅ | sim test (6 CPU games) and test:mp (full human game) |
| Server validates inputs | ✅ | clamped vectors, action whitelist, rate limits, caller checks; test:mp sends spoofed input |
| Disconnect resilience | ✅ | CPU takeover, rejoin prompt, control back at next dead ball; duplicate login kick |
| Final score and basic stats | ✅ | postgame summary, box score, Discord text, DB persistence |

## Feature checklist

### Accounts, permissions, athletes
- ✅ Admin-created accounts (username, display name, Discord ID, team, coach team, roles, suspension)
- ✅ Guest accounts for exhibitions/practice when enabled by admins (cannot play official games)
- ✅ Admin-only / authorized-creator-only athlete builds: create, edit, duplicate, import JSON, assign, lock, archive
- ✅ 1–99 attributes in all requested groups; position-weighted OVR; two-way athletes with secondary OVR
- ✅ Builds locked during live official games; locked builds must be unlocked before editing
- ✅ Audit log records every attribute change (before/after) and every admin action
- ✅ Members view their builds read-only; no builder, points or self-progression exists anywhere
- ✅ Career stats from approved official games; game history
- ❌ Discord OAuth login (labelled unavailable on the login screen)

### Teams
- ✅ Name, abbreviation, logo upload, primary/secondary/alternate colors, stadium, roster, coaches, game history
- ✅ Depth chart (coach or admin) used to order athletes into formation slots
- 🟡 Uniforms: home = primary jerseys, away = secondary jerseys, generated from team colors. Separate alternate uniform designs are not available yet.
- 🟡 Gameplans/tendencies are chosen per game (lobby, gameplan stage, in game). Saved per-team default gameplans are not available yet.

### Lobbies & game modes
- ✅ Create exhibition / practice lobbies; public or private; join by code or invite link; lobby browser
- ✅ Official games scheduled by admins with locked settings and eligibility (rostered, locked build, not suspended, assigned coach)
- ✅ Team/role selection (athlete, coach, spectator), athlete choice, ready-up, CPU-fill preview, host settings
- ✅ Captain election, gameplan selection stage, coin toss
- ✅ Practice drills: offense drill (your side always has the ball from the 35) / defense drill; controls guide on the Controls page
- ✅ Spectator mode with configurable broadcast delay (players' live data is never sent to spectators early)
- ✅ Host/admin can end a game early (result reflects only what was played)
- 🟡 Practice "drills" are full 11-on-11 reps with resets; isolated position drills (e.g. route tree only, kicking range) are not available yet.

### Gameplay & rules
- ✅ State machine: coin toss, play selection, pre-snap, live, dead, halftime, overtime, final
- ✅ Four quarters, game clock, play clock, clock stoppages (incompletions, out of bounds, scores, change of possession, timeouts), halftime, field flip each quarter
- ✅ Kickoffs, onside kicks, touchbacks, punts, fair catches, field goals, extra points, two-point tries, safeties, turnovers on downs
- ✅ Penalties: offsides, delay of game (repeated expiry auto-snaps). False starts are intentionally removed.
- ✅ Overtime: alternating possessions from the opponent 25 (up to 6 periods, then the game ends tied)
- ✅ QB: aimed passing to a spot (Throw Power sets range, short/medium/deep Accuracy sets scatter, plus pressure, running and fatigue); automatic pocket movement driven by Awareness; throw away; handoff, pitch, keep; kneel/spike plays
- ✅ Receivers catch automatically and can call for the ball
- 🟡 Aimed passing needs a mouse or touch screen; gamepad users can only throw the ball away
- ✅ Carrier moves: juke, spin, truck (cooldowns, stamina cost); protect-the-ball hold; stamina system
- ✅ Receivers: routes, possession/aggressive catches, contested catches, drops, YAC
- ✅ Blocking: engagement model, double teams, pulls, leads, screens, punch/anchor/pancake for humans
- ✅ Defense: tackles, dives, hit sticks, shedding, power/finesse rush moves, man/zone/press, swats, interceptions, fumbles
- ✅ Kicking meter (power + accuracy) for human kickers; CPU kickers
- ❌ Audibles and hot routes (not available yet)
- ❌ Pre-snap motion (not available yet)
- ❌ Holding, pass interference, facemask and other live-ball penalties (not called yet)

### Playbook
- ✅ Offense formations: Shotgun, Singleback, I-Form, Pistol, Goal Line; all requested concepts (Inside/Outside Zone, Power, Counter, Draw, Dive, Toss, Slants, Stick, Mesh, Four Verticals, Flood, Curl Flats, Smash, PA Crossers, Screen, QB Sneak, QB Draw)
- ✅ Defense fronts: 4-3, 3-4, 4-2-5, Nickel, Dime, Goal Line; Cover 0/1/2/3/4, Tampa 2, Cover 6, Man Blitz, Zone Blitz, QB Spy, Run Blitz, Prevent
- ✅ Play diagrams in the call menu; each athlete sees only their own assignment pre-snap; coaches see every assignment

### CPU
- ✅ Standardized CPU (league-configurable OVR, identical per position for both teams)
- ✅ Absent policy: standardized CPU replacement (default) or CPU-controlled own build (admin setting, official games)
- ✅ Reaction/recognition delays from awareness and reaction; CPU reads only public information (never the opponent's call)
- ✅ CPU coordinator: situational play calling, 4th-down philosophy, clock management, 2-point logic, gameplan weighting
- ✅ No comeback logic, scripted outcomes, popularity bonuses or hidden boosts

### Communication
- ✅ Lobby chat, team chat, quick callouts, mute per sender, rate limits
- ✅ Private coach → captain messages (presets + short custom text, captain-only HUD)
- ❌ Voice chat (not planned)

### Presentation
- ✅ Programmatic pixel-art athletes (team uniforms, skin tones, run/throw/catch/block/dive/down/celebrate/kick frames)
- ✅ Field with team end zones, midfield logo, yard lines/numbers, hashes, LOS and first-down markers, animated crowd, team benches
- ✅ Broadcast scorebug (teams, score, quarter, clock, down & distance, ball spot, possession, timeouts, play clock)
- ✅ Controlled-athlete marker, captain badges, names/numbers, QB read numbers, assignment overlay, kick meter
- ✅ Cameras: auto, player, QB/wide, coach full-field, follow-ball spectator, sideline
- ✅ Synthesized retro sound effects (whistle, hut, pads, catch, kick, crowd, horn); mute toggle
- ✅ Keyboard rebinding, gamepad, basic touch controls
- ✅ Touch controls: floating joystick, context-labelled action buttons, sprint button, tap-to-aim passing, phone-sized HUD

### Stats & postgame
- ✅ Passing, rushing, receiving (incl. targets, YAC, drops), blocking (won/lost, pancakes, pressures/sacks allowed), defense (solo/assist tackles, TFL, sacks, INT, PBU, FF, FR, pressures, TDs), kicking/punting, returns
- ✅ Team: total/passing/rushing yards, first downs, 3rd/4th down, turnovers, penalties, time of possession, red zone, yards per play
- ✅ CPU stats only as team totals; registered athletes never credited for CPU replacements
- ✅ Postgame: final, quarter scoring, box score, scoring summary, POTG/OPOTG/DPOTG (humans only), significant plays, duration, recap from recorded events, Discord summary
- ✅ Official results pending until approved; leaderboards from approved official games only; CSV/JSON exports

### Admin
- ✅ Teams, logos, colors, coaches, rosters, builds, lock/unlock, schedule games, CPU rating, rules, approve/reject results, exports, audit log, event logs, suspensions
- ✅ Server-side permission checks on every admin route; no way to alter a running game's ratings or outcome

### Networking & anti-cheat
- ✅ Clients send inputs only; server simulates everything
- ✅ Input validation and per-socket rate limits (movement, presses, chat, callouts, coach messages)
- ✅ Duplicate-login prevention; reconnection; private information filtered by team/role rooms (assignments, play menus, captain messages, spectator delay)

## Roadmap

1. **Phase 1 — Engine** ✅ fixed-tick authoritative simulation, rules, playbook, CPU AI, stats, headless tests
2. **Phase 2 — Server** ✅ accounts, admin, lobbies, sockets, privacy rooms, persistence, end-to-end test
3. **Phase 3 — Client** ✅ menus, lobby, play calling, Phaser renderer, HUD, input, audio, postgame, admin dashboard
4. **Phase 4 — Depth (next)** audibles & hot routes, pre-snap motion, live-ball penalties (holding, DPI/OPI), saved team gameplans, alternate uniforms, isolated position drills
5. **Phase 5 — League polish** Discord OAuth & Discord webhook posting of approved results, season standings/schedules page, replay/play-by-play viewer, mobile layout tuning
6. **Phase 6 — Operations** ✅ Cloudflare Workers + Durable Object deployment (free plan, workers.dev link, self-contained upload zip, first-run admin setup); next: persistent game recovery after restart, metrics

## Known limitations

- Audibles, hot routes and pre-snap motion are not implemented.
- Only offsides and delay of game are called.
- Discord login and Discord posting are not implemented (copy the Discord summary from the postgame screen).
- Live games are in memory: a server restart (or a Cloudflare Durable Object restart) cancels running games (official games return to *scheduled*).
- On Cloudflare the whole league runs in one Durable Object (one server); very large simultaneous player counts would need sharding lobbies across objects.
- Balance (CPU vs CPU, from `npm test`): rushing averages under 3 yards per carry (too low) and completion rates run around 70–75% (too high) compared with real football; tuning continues.
- The client bundle is large (~1.3 MB, mostly Phaser); first load on slow connections takes a moment.
