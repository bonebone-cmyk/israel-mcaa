import { safeLocal, safeSession } from '../storage';
import { api, me, setSession } from '../net';
import { h, toast, clear } from '../dom';
import { go } from '../main';
import { ACTIONS, keyLabel, loadBindings, resetBindings, saveBindings, type Action } from '../input';
import { ATTRIBUTE_GROUPS, ATTRIBUTE_LABELS } from '../../shared/attributes';
import { renderSummary } from './summary';

export function topbar(): HTMLElement {
  const u = me?.user;
  const isCreator = u && (u.role === 'admin' || u.canCreatePlayers);
  return h('div', { class: 'topbar' },
    h('span', { class: 'logo', onclick: () => go({ name: 'home' }) }, '🏈 MCAA FOOTBALL'),
    h('button', { class: 'small', onclick: () => go({ name: 'browser' }) }, 'Play'),
    u ? h('button', { class: 'small', onclick: () => go({ name: 'profile' }) }, 'Profile') : null,
    h('button', { class: 'small', onclick: () => go({ name: 'teams' }) }, 'Teams'),
    h('button', { class: 'small', onclick: () => go({ name: 'leaders' }) }, 'Leaders'),
    h('button', { class: 'small', onclick: () => go({ name: 'controls' }) }, 'Controls'),
    isCreator ? h('button', { class: 'small', onclick: () => go({ name: 'admin' }) }, 'Admin') : null,
    h('span', { class: 'grow' }),
    h('span', { class: 'dim' }, u ? `${u.displayName}${u.role === 'admin' ? ' (admin)' : ''}` : me?.guest?.name),
    h('button', { class: 'small', onclick: logout }, 'Log out'),
  );
}

async function logout() {
  try { await api('/auth/logout', { body: {} }); } catch { /* ignore */ }
  setSession(null);
  go({ name: 'login' });
}

export function page(app: HTMLElement, ...children: (Node | null)[]) {
  app.append(topbar(), h('div', { class: 'page' }, ...children));
}

// ------------------------------------------------------------------ login
export function loginScreen(app: HTMLElement) {
  const user = h('input', { placeholder: 'Username', autocomplete: 'username' });
  const pass = h('input', { placeholder: 'Password', type: 'password', autocomplete: 'current-password' });
  const gname = h('input', { placeholder: 'Guest name', maxlength: 20 });
  const after = () => {
    const pending = safeSession.getItem('mcaa.pendingJoin');
    if (pending) { safeSession.removeItem('mcaa.pendingJoin'); history.replaceState(null, '', location.pathname); go({ name: 'lobby', code: pending }); }
    else go({ name: 'home' });
  };
  const doLogin = async () => {
    try {
      const r = await api('/auth/login', { body: { username: user.value, password: pass.value } });
      setSession({ token: r.token, user: r.user });
      after();
    } catch (e) { toast((e as Error).message, 'error'); }
  };
  const doGuest = async () => {
    try {
      const r = await api('/auth/guest', { body: { name: gname.value } });
      setSession({ token: r.token, guest: r.guest });
      after();
    } catch (e) { toast((e as Error).message, 'error'); }
  };
  pass.addEventListener('keydown', (e) => e.key === 'Enter' && doLogin());
  // quick admin login: just the admin password (username "admin")
  const apass = h('input', { placeholder: 'Admin password', type: 'password', autocomplete: 'current-password' });
  const doAdmin = async () => {
    try {
      const r = await api('/auth/login', { body: { username: 'admin', password: apass.value } });
      setSession({ token: r.token, user: r.user });
      go({ name: 'admin' });
    } catch (e) { toast((e as Error).message, 'error'); }
  };
  apass.addEventListener('keydown', (e) => e.key === 'Enter' && doAdmin());
  // First run on a fresh deployment: no administrator exists yet, so offer to create one.
  const setupSlot = h('div', null);
  api('/setup').then((r: { needsAdmin: boolean }) => {
    if (!r.needsAdmin) return;
    const su = h('input', { placeholder: 'Admin username', autocomplete: 'username' });
    const sd = h('input', { placeholder: 'Display name (optional)', maxlength: 40 });
    const sp = h('input', { placeholder: 'Password (8+ characters)', type: 'password', autocomplete: 'new-password' });
    const sp2 = h('input', { placeholder: 'Repeat password', type: 'password', autocomplete: 'new-password' });
    const create = async () => {
      if (sp.value !== sp2.value) return toast('Passwords do not match', 'error');
      try {
        const res = await api('/setup', { body: { username: su.value, displayName: sd.value, password: sp.value } });
        setSession({ token: res.token, user: res.user });
        toast('Administrator account created');
        go({ name: 'admin' });
      } catch (e) { toast((e as Error).message, 'error'); }
    };
    setupSlot.append(h('div', { class: 'panel col', style: 'border:2px solid #eab308;margin-bottom:10px' },
      h('h3', { style: 'margin:0' }, 'First-time setup'),
      h('div', { class: 'dim' }, 'This league has no administrator yet. Create the admin account now — the first account created here becomes the league administrator, and this form disappears afterwards.'),
      su, sd, sp, sp2, h('button', { class: 'primary', onclick: create }, 'Create administrator account')));
  }).catch(() => { /* server unreachable: the login form shows errors on use */ });
  app.append(h('div', { class: 'login-wrap' }, h('div', { class: 'panel login-box col' }, setupSlot,
    h('h1', null, '🏈 MCAA Football'),
    h('div', { class: 'dim' }, 'Minecraft Collegiate Athletic Association — online multiplayer football.'),
    h('label', null, 'League account (created by your administrators)'), user, pass,
    h('button', { class: 'primary', onclick: doLogin }, 'Log in'),
    h('div', { class: 'dim', style: 'margin-top:8px' }, 'Discord login: unavailable (not yet implemented).'),
    h('hr', { style: 'width:100%;border-color:#2f3a46' }),
    h('label', null, 'Guest (exhibitions & practice only, if enabled by admins)'), gname,
    h('button', { onclick: doGuest }, 'Play as guest'),
    h('hr', { style: 'width:100%;border-color:#2f3a46' }),
    h('label', null, 'Quick admin login'), h('div', { class: 'row' }, apass, h('button', { onclick: doAdmin }, 'Admin')),
  )));
}

// ------------------------------------------------------------------ home
export function homeScreen(app: HTMLElement) {
  const u = me?.user;
  page(app,
    h('h1', null, `Welcome, ${u?.displayName ?? me?.guest?.name}`),
    h('div', { class: 'menu-big' },
      h('button', { class: 'primary', onclick: () => go({ name: 'browser' }) }, '▶ Play / Lobbies'),
      h('button', { onclick: () => go({ name: 'browser' }) }, 'Practice & Drills'),
      u ? h('button', { onclick: () => go({ name: 'profile' }) }, 'My Profile & Athletes') : null,
      h('button', { onclick: () => go({ name: 'teams' }) }, 'Teams & Rosters'),
      h('button', { onclick: () => go({ name: 'leaders' }) }, 'Leaderboards'),
      h('button', { onclick: () => go({ name: 'controls' }) }, 'Controls'),
      u && (u.role === 'admin' || u.canCreatePlayers) ? h('button', { onclick: () => go({ name: 'admin' }) }, 'Admin Dashboard') : null,
    ),
    h('div', { class: 'panel', style: 'margin-top:16px' },
      h('h3', null, 'How it works'),
      h('ul', null,
        h('li', null, 'Each human controls only their own athlete. Every open position is filled by a standardized CPU athlete.'),
        h('li', null, 'Athlete builds are created and managed by league administrators — you can view yours on your profile.'),
        h('li', null, 'Exhibitions are unofficial. Official games are scheduled by administrators and their results require approval.'),
        h('li', null, 'Open the Controls page to see and rebind every key. Gamepads are supported; touch controls appear on touch devices.'),
      )),
  );
}

// ------------------------------------------------------------------ profile
export function attrTable(attrs: Record<string, number>) {
  return h('div', { class: 'col' }, ...Object.entries(ATTRIBUTE_GROUPS).map(([g, keys]) => h('div', null,
    h('h3', { style: 'margin:6px 0 2px' }, g),
    h('div', { class: 'attr-grid' }, ...(keys as readonly string[]).map((k) => h('div', { class: 'attr' }, h('span', null, ATTRIBUTE_LABELS[k as keyof typeof ATTRIBUTE_LABELS]), h('b', null, String(attrs[k]))))))));
}

export function careerTable(c: Record<string, number>, games: number) {
  if (!games) return h('div', { class: 'dim' }, 'No approved official games yet.');
  const items: [string, string][] = [
    ['Games', String(games)], ['Passing', `${c.passCmp}/${c.passAtt}, ${c.passYds} yds, ${c.passTD} TD, ${c.passInt} INT`],
    ['Rushing', `${c.rushAtt} car, ${c.rushYds} yds, ${c.rushTD} TD`], ['Receiving', `${c.rec} rec, ${c.recYds} yds, ${c.recTD} TD`],
    ['Blocking', `${c.pancakes} pancakes, ${c.sacksAllowed} sacks allowed`],
    ['Defense', `${c.tackles} tkl, ${+c.tfl.toFixed(1)} TFL, ${+c.sacks.toFixed(1)} sacks, ${c.ints} INT, ${c.pbu} PBU, ${c.ff} FF`],
    ['Kicking', `${c.fgm}/${c.fga} FG, ${c.xpm}/${c.xpa} XP, ${c.punts} punts`],
  ];
  return h('div', { class: 'kv' }, ...items.flatMap(([k, v]) => [h('span', { class: 'dim' }, k), h('span', null, v)]));
}

export async function profileScreen(app: HTMLElement) {
  const body = h('div', null, 'Loading…');
  page(app, body);
  if (!me?.user) { clear(body).append(h('div', { class: 'panel' }, 'Guests do not have persistent profiles. Ask a league administrator for an account.')); return; }
  try {
    const r = await api('/me');
    const cur = h('input', { type: 'password', placeholder: 'Current password' });
    const nxt = h('input', { type: 'password', placeholder: 'New password (6+ characters)' });
    clear(body).append(
      h('h1', null, r.user.displayName),
      h('div', { class: 'grid2' },
        h('div', { class: 'panel kv' },
          h('span', { class: 'dim' }, 'Username'), h('span', null, r.user.username),
          h('span', { class: 'dim' }, 'Discord'), h('span', null, r.user.discordId ?? '—'),
          h('span', { class: 'dim' }, 'Team'), h('span', null, r.team ? r.team.name : 'Free agent'),
          h('span', { class: 'dim' }, 'Coaching'), h('span', null, r.coachTeam ? r.coachTeam.name : '—'),
          h('span', { class: 'dim' }, 'Permissions'), h('span', null, r.user.role === 'admin' ? 'Administrator' : r.user.canCreatePlayers ? 'Player creator' : 'Member'),
          h('span', { class: 'dim' }, 'Eligibility'), h('span', null, r.eligible ? h('span', { class: 'tag on' }, 'eligible') : h('span', { class: 'tag off' }, 'suspended')),
        ),
        h('div', { class: 'panel col' }, h('h3', null, 'Change password'), cur, nxt, h('button', {
          onclick: async () => {
            try { await api('/auth/password', { body: { current: cur.value, next: nxt.value } }); toast('Password changed'); cur.value = nxt.value = ''; } catch (e) { toast((e as Error).message, 'error'); }
          },
        }, 'Update password'))),
      h('h2', { style: 'margin-top:16px' }, 'My athletes'),
      h('div', { class: 'dim', style: 'margin-bottom:8px' }, 'Builds are managed by league administrators. You can view them but not change them.'),
      r.athletes.length ? '' : h('div', { class: 'panel dim' }, 'No athletes have been assigned to you yet.'),
      ...r.athletes.map((a: any) => h('div', { class: 'panel', style: 'margin-bottom:12px' },
        h('div', { class: 'row' }, h('span', { class: 'ovr' }, a.overall), h('h2', { style: 'margin:0' }, `#${a.number} ${a.name}`),
          h('span', { class: 'tag' }, a.position), a.secondary ? h('span', { class: 'tag' }, `2-way: ${a.secondary} (${a.secondaryOverall})`) : null,
          a.locked ? h('span', { class: 'tag on' }, 'locked') : h('span', { class: 'tag' }, 'unlocked'), h('span', { class: 'dim' }, `${Math.floor(a.height / 12)}'${a.height % 12}" ${a.weight} lbs ${a.archetype ? '· ' + a.archetype : ''}`)),
        h('div', { class: 'grid2', style: 'margin-top:8px' }, attrTable(a.attributes), h('div', null, h('h3', null, 'Career (approved official games)'), careerTable(a.career, a.officialGames))))),
      h('h2', null, 'Game history'),
      r.history.length ? h('table', null, h('tr', null, h('th', null, 'Game'), h('th', null, 'Mode'), h('th', null, 'Result'), h('th', null, 'Status'), h('th', null, '')),
        ...r.history.map((g: any) => h('tr', null, h('td', null, `${g.home_name} vs ${g.away_name}`), h('td', null, g.mode), h('td', null, `${g.home_score ?? '-'}-${g.away_score ?? '-'}`), h('td', null, g.status),
          h('td', null, h('button', { class: 'small', onclick: () => go({ name: 'record', id: g.id }) }, 'View'))))) : h('div', { class: 'dim' }, 'No games yet.'),
    );
  } catch (e) { clear(body).append(h('div', { class: 'panel' }, (e as Error).message)); }
}

// ------------------------------------------------------------------ teams
export async function teamsScreen(app: HTMLElement) {
  const body = h('div', null, 'Loading…');
  page(app, h('h1', null, 'Teams'), body);
  const teams = await api('/teams');
  clear(body).append(teams.length ? h('div', { class: 'menu-big' }, ...teams.map((t: any) => h('button', { style: `background:${t.primary};color:${t.secondary}`, onclick: () => go({ name: 'team', id: t.id }) },
    t.logo ? h('img', { src: t.logo, style: 'height:32px;image-rendering:pixelated;display:block;margin:0 auto 6px' }) : null, `${t.name} (${t.abbr})`))) : h('div', { class: 'panel dim' }, 'No teams yet. Administrators can create teams in the Admin Dashboard.'));
}

export async function teamScreen(app: HTMLElement, id: number) {
  const body = h('div', null, 'Loading…');
  page(app, body);
  try {
    const t = await api(`/teams/${id}`);
    const canCoach = me?.user && (me.user.role === 'admin' || me.user.coachTeamId === id);
    const order: number[] = t.depthChart.filter((x: number) => t.athletes.some((a: any) => a.id === x));
    for (const a of t.athletes) if (!order.includes(a.id)) order.push(a.id);
    const depth = h('div');
    const renderDepth = () => {
      clear(depth).append(...order.map((aid, i) => {
        const a = t.athletes.find((x: any) => x.id === aid);
        return h('div', { class: 'member' }, h('span', { class: 'dim' }, String(i + 1)), h('span', { class: 'nm' }, `#${a.number} ${a.name}`), h('span', { class: 'tag' }, a.position),
          canCoach ? h('button', { class: 'small', disabled: i === 0, onclick: () => { [order[i - 1], order[i]] = [order[i], order[i - 1]]; renderDepth(); } }, '▲') : null,
          canCoach ? h('button', { class: 'small', disabled: i === order.length - 1, onclick: () => { [order[i + 1], order[i]] = [order[i], order[i + 1]]; renderDepth(); } }, '▼') : null);
      }));
    };
    renderDepth();
    clear(body).append(
      h('div', { class: 'row' }, t.logo ? h('img', { src: t.logo, style: 'height:64px;image-rendering:pixelated' }) : null, h('div', null, h('h1', { style: `color:${t.primary}` }, t.name), h('div', { class: 'dim' }, `${t.abbr} · ${t.stadium || 'No stadium set'} · Coaches: ${t.coaches.map((c: any) => c.display_name).join(', ') || 'none'}`))),
      h('div', { class: 'row', style: 'margin:8px 0' }, ...['primary', 'secondary', 'alt'].map((k) => h('span', { class: 'tag', style: `background:${t[k]};color:#000;border-color:#000` }, k))),
      h('div', { class: 'grid2' },
        h('div', { class: 'panel' }, h('h2', null, 'Roster'), t.athletes.length ? h('table', null, h('tr', null, h('th', null, '#'), h('th', null, 'Name'), h('th', null, 'Pos'), h('th', null, 'OVR'), h('th', null, 'Build')),
          ...t.athletes.map((a: any) => h('tr', null, h('td', null, String(a.number)), h('td', null, a.name), h('td', null, a.position + (a.secondary ? `/${a.secondary}` : '')), h('td', null, String(a.overall)), h('td', null, a.locked ? 'locked' : 'unlocked')))) : h('div', { class: 'dim' }, 'No athletes rostered.')),
        h('div', { class: 'panel' }, h('h2', null, 'Depth chart'), h('div', { class: 'dim' }, canCoach ? 'Order determines who takes the field first when several athletes share a position.' : 'Managed by the team coach.'), depth,
          canCoach ? h('button', { class: 'primary', style: 'margin-top:8px', onclick: async () => { try { await api(`/coach/teams/${id}/depth`, { method: 'PUT', body: { order } }); toast('Depth chart saved'); } catch (e) { toast((e as Error).message, 'error'); } } }, 'Save depth chart') : null)),
      h('div', { class: 'panel', style: 'margin-top:14px' }, h('h2', null, 'Recent games'), t.games.length ? h('table', null, ...t.games.map((g: any) => h('tr', null, h('td', null, `${g.home_name} ${g.home_score} - ${g.away_score} ${g.away_name}`), h('td', null, g.mode), h('td', null, g.status), h('td', null, h('button', { class: 'small', onclick: () => go({ name: 'record', id: g.id }) }, 'Box score'))))) : h('div', { class: 'dim' }, 'No games yet.')),
    );
  } catch (e) { clear(body).append(h('div', { class: 'panel' }, (e as Error).message)); }
}

// ------------------------------------------------------------------ leaderboards
export async function leaderboardScreen(app: HTMLElement) {
  const body = h('div', null, 'Loading…');
  page(app, h('h1', null, 'Leaderboards'), h('div', { class: 'dim', style: 'margin-bottom:10px' }, 'Registered athletes only, from administrator-approved official games. CPU athletes never appear here.'), body);
  const r = await api('/leaderboards');
  const cats: [string, string][] = [['passYds', 'Passing yards'], ['passTD', 'Passing TD'], ['rushYds', 'Rushing yards'], ['rushTD', 'Rushing TD'], ['recYds', 'Receiving yards'], ['rec', 'Receptions'], ['tackles', 'Tackles'], ['sacks', 'Sacks'], ['ints', 'Interceptions'], ['fgm', 'Field goals']];
  clear(body).append(h('div', { class: 'grid3' }, ...cats.map(([k, n]) => h('div', { class: 'panel' }, h('h3', null, n),
    r[k].length ? h('table', null, ...r[k].map((x: any, i: number) => h('tr', null, h('td', null, String(i + 1)), h('td', null, `${x.name} `, h('span', { class: 'tag' }, x.team)), h('td', null, h('b', null, String(x.value)))))) : h('div', { class: 'dim' }, 'No data yet.')))));
}

// ------------------------------------------------------------------ controls
export function controlsScreen(app: HTMLElement) {
  const b = loadBindings();
  const list = h('table');
  let waiting: Action | null = null;
  const render = () => {
    clear(list).append(...(Object.keys(ACTIONS) as Action[]).map((a) => h('tr', null, h('td', null, ACTIONS[a]),
      h('td', null, h('button', { class: waiting === a ? 'small sel' : 'small', onclick: () => { waiting = a; render(); } }, waiting === a ? 'Press a key…' : keyLabel(b[a]))))));
  };
  const onKey = (e: KeyboardEvent) => {
    if (!waiting) return;
    e.preventDefault();
    b[waiting] = e.code;
    waiting = null;
    saveBindings(b);
    render();
  };
  window.addEventListener('keydown', onKey);
  const obs = new MutationObserver(() => { if (!document.body.contains(list)) { window.removeEventListener('keydown', onKey); obs.disconnect(); } });
  obs.observe(document.getElementById('app')!, { childList: true });
  render();
  page(app, h('h1', null, 'Controls'),
    h('div', { class: 'grid2' },
      h('div', { class: 'panel' }, h('h3', null, 'Keyboard (click to rebind)'), list, h('button', { style: 'margin-top:8px', onclick: () => { resetBindings(); go({ name: 'controls' }); } }, 'Reset to defaults'),
        h('div', { class: 'dim', style: 'margin-top:6px' }, 'Arrow keys always work for movement as well.')),
      h('div', { class: 'panel' }, h('h3', null, 'What each button does'),
        h('ul', null,
          h('li', null, h('b', null, 'Quarterback: '), 'Space snaps the ball. On pass plays you do not steer: the QB moves in the pocket on his own (smarter with higher Awareness). Press on the field where you want the ball, drag to fine-tune, release to throw. The ring around him is his range (Throw Power); Accuracy, pressure and running decide how close the ball lands to your spot. Q throws it away. On run plays E hands off / pitches, R keeps it.'),
          h('li', null, h('b', null, 'Ball carrier: '), 'Space juke, Q spin, E truck (each has a cooldown and costs stamina). Hold R to protect the ball (fewer fumbles, slightly slower). Shift sprints but drains stamina.'),
          h('li', null, h('b', null, 'Receiver: '), 'Run your route (Tab shows it). Press Space to call for the ball: your QB sees "OPEN!" over you. Catches are automatic; your Catching ratings decide the result.'),
          h('li', null, h('b', null, 'Blocker: '), 'Space punches/engages, E anchors, Q goes for a pancake.'),
          h('li', null, h('b', null, 'Defender: '), 'Space tackle, E dive, Q hit stick. While blocked: Space power move, E finesse move. Near a pass: Space swats, E goes for the interception.'),
          h('li', null, h('b', null, 'Kicker / punter: '), 'Space starts the meter, Space again sets power, Space a third time sets accuracy.'),
          h('li', null, h('b', null, 'Returner: '), 'R signals a fair catch.'),
          h('li', null, h('b', null, 'Everyone: '), 'Tab (hold) shows your assignment, C opens team chat & quick callouts, V cycles the camera, B shows the box score.'),
        ),
        h('h3', null, 'Gamepad (standard mapping)'),
        h('div', null, 'Left stick move · RT/RB sprint · A primary · X secondary · B special · Y adjust/hold · Start camera · Back box score. Aimed passing is not available on a gamepad (needs a mouse or touch); B throws the ball away.'),
        h('h3', { style: 'margin-top:10px' }, 'Touch'),
        h('div', null, 'On phones and tablets: touch anywhere on the left side to steer (push to the edge or hold SPRINT to run faster). The coloured buttons on the right change their labels to match what you can do right now (SNAP, CALL FOR BALL, JUKE, TACKLE...). As QB, the stick disappears in the pocket: tap where you want the ball, drag to adjust, lift to throw. Turn the phone sideways for the best view.'))));
}

// ------------------------------------------------------------------ stored game record
export async function gameRecordScreen(app: HTMLElement, id: number) {
  const body = h('div', null, 'Loading…');
  page(app, body);
  try {
    const g = await api(`/games/${id}`);
    if (!g.summary) { clear(body).append(h('div', { class: 'panel' }, g.note ?? 'No statistics are stored for this game.')); return; }
    g.summary.status = g.status;
    clear(body).append(h('h1', null, `Game #${g.id}`), renderSummary(g.summary));
  } catch (e) { clear(body).append(h('div', { class: 'panel' }, (e as Error).message)); }
}
