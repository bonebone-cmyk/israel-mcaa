import { safeLocal, safeSession } from '../storage';
import { api, getSocket, me, myKey, LOCAL } from '../net';
import { h, clear, toast } from '../dom';
import { go } from '../main';
import { page } from './screens';
import { ALL_POSITIONS, OFFENSE_GAMEPLANS, DEFENSE_GAMEPLANS, FOURTH_DOWN_PHILOSOPHIES } from '../../shared/constants';
import type { LobbyView, ChatMsg } from '../../shared/protocol';
import { GameView } from './game';

// ------------------------------------------------------------------ browser
export function lobbyBrowser(app: HTMLElement, setCleanup: (f: () => void) => void) {
  const sock = getSocket();
  const list = h('div', null, 'Loading lobbies…');
  const code = h('input', { placeholder: 'Lobby code', maxlength: 6, style: 'text-transform:uppercase;width:120px' });
  const name = h('input', { placeholder: 'Lobby name', maxlength: 40 });
  const type = h('select', null, h('option', { value: 'exhibition' }, 'Exhibition (unofficial)'), h('option', { value: 'practice' }, 'Practice / drills'));
  const vis = h('select', null, h('option', { value: 'public' }, 'Public'), h('option', { value: 'private' }, 'Private (code / invite only)'));
  const home = h('select', null, h('option', { value: '' }, 'Generic Home team'));
  const away = h('select', null, h('option', { value: '' }, 'Generic Away team'));
  api('/teams').then((ts: any[]) => { for (const t of ts) { home.append(h('option', { value: t.id }, t.name)); away.append(h('option', { value: t.id }, t.name)); } }).catch(() => {});
  const onList = (ls: any[]) => {
    clear(list).append(ls.length ? h('table', null, h('tr', null, h('th', null, 'Lobby'), h('th', null, 'Type'), h('th', null, 'Teams'), h('th', null, 'Status'), h('th', null, 'Players'), h('th', null, '')),
      ...ls.map((l) => h('tr', null, h('td', null, `${l.name} `, h('span', { class: 'tag' }, l.code)), h('td', null, l.type), h('td', null, `${l.teams[0]} vs ${l.teams[1]}`),
        h('td', null, l.phase === 'ingame' ? `In game${l.score ? ` ${l.score[0]}-${l.score[1]}` : ''}` : l.phase), h('td', null, `${l.players} (+${l.spectators} watching)`),
        h('td', null, h('button', { class: 'small primary', onclick: () => go({ name: 'lobby', code: l.code }) }, l.phase === 'lobby' ? 'Join' : 'Watch / Rejoin'))))) : h('div', { class: 'dim' }, 'No public lobbies right now. Create one!'));
  };
  const onRejoin = (c: string) => { toast(`You are still in game ${c}. Rejoining…`); go({ name: 'lobby', code: c }); };
  sock.on('lobby:list', onList);
  sock.on('lobby:rejoin', onRejoin);
  sock.emit('lobby:browse');
  setCleanup(() => { sock.off('lobby:list', onList); sock.off('lobby:rejoin', onRejoin); });
  const create = () => {
    safeSession.setItem('mcaa.createLobby', JSON.stringify({ name: name.value, type: type.value, visibility: vis.value, homeTeamId: Number(home.value) || undefined, awayTeamId: Number(away.value) || undefined }));
    go({ name: 'lobby', code: '__new__' });
  };
  page(app,
    h('h1', null, 'Play'),
    h('div', { class: 'grid2' },
      h('div', { class: 'panel col' }, h('h2', null, 'Create a lobby'), name, h('div', { class: 'row' }, type, vis), h('div', { class: 'row' }, home, h('span', null, 'vs'), away),
        h('button', { class: 'primary', onclick: create }, 'Create lobby'),
        h('div', { class: 'dim' }, 'Official games are scheduled by league administrators and appear in the list below when open.')),
      h('div', { class: 'panel col' }, h('h2', null, 'Join by code'), h('div', { class: 'row' }, code, h('button', { class: 'primary', onclick: () => code.value && go({ name: 'lobby', code: code.value.toUpperCase() }) }, 'Join')),
        LOCAL ? h('div', { class: 'dim' }, 'Artifact edition: lobbies run on this device only, so other people cannot join from their own devices (online play is unavailable here — use the Cloudflare version).')
          : h('div', { class: 'dim' }, 'Invite links look like ', h('code', null, `${location.origin}/?join=CODE`)))),
    h('div', { class: 'panel', style: 'margin-top:14px' }, h('h2', null, 'Open lobbies'), list),
  );
}

// ------------------------------------------------------------------ lobby room
export function lobbyRoom(app: HTMLElement, code: string, setCleanup: (f: () => void) => void) {
  const sock = getSocket();
  let view: LobbyView | null = null;
  let you: any = null;
  let game: GameView | null = null;
  let myAthletes: any[] = [];
  let leagueTeams: any[] = [];
  let gameplanEndsAt = 0;
  const chatLog = h('div', { class: 'log' });
  const root = h('div');
  app.append(root);

  if (me?.user) api('/me').then((r) => { myAthletes = r.athletes; if (view?.phase === 'lobby') render(); }).catch(() => {});
  api('/teams').then((t) => { leagueTeams = t; if (view?.phase === 'lobby') render(); }).catch(() => {});

  const addChat = (m: ChatMsg & { fromKey?: string; callout?: boolean }) => {
    const line = h('div', { class: `ch-${m.channel}` }, m.channel === 'system' ? `» ${m.text}` : h('span', null, h('b', null, `${m.channel === 'team' ? '[TEAM] ' : ''}${m.from}: `), m.callout ? h('i', null, m.text) : m.text));
    chatLog.append(line);
    while (chatLog.childElementCount > 120) chatLog.firstElementChild?.remove();
    chatLog.scrollTop = chatLog.scrollHeight;
    game?.onChat(m);
  };

  const handlers: Record<string, (...a: any[]) => void> = {
    'lobby:view': (v: LobbyView) => {
      const first = !view;
      view = v;
      if (first && code === '__new__') history.replaceState(null, '', location.pathname);
      if (v.phase === 'ingame' || v.phase === 'post') {
        if (!game) { clear(root); game = new GameView(root, v, () => go({ name: 'home' })); }
        game.onView(v, gameplanEndsAt);
      } else {
        if (game) { game.destroy(); game = null; }
        render();
      }
    },
    'game:you': (y: any) => { you = y; game?.onYou(y); if (view?.phase !== 'ingame' && view?.phase !== 'post') render(); },
    'lobby:error': (e: string) => toast(e, 'error'),
    'lobby:left': () => go({ name: 'browser' }),
    'lobby:gameplanStage': (o: { endsAt: number }) => { gameplanEndsAt = o.endsAt; if (view) game?.onView(view, gameplanEndsAt); },
    'session:kicked': (msg: string) => { toast(msg, 'error'); go({ name: 'home' }); },
    chat: addChat,
    'chat:history': (msgs: ChatMsg[]) => { clear(chatLog); msgs.forEach(addChat); },
    connect: () => sock.emit('lobby:join', view?.code ?? code),
  };
  for (const [ev, fn] of Object.entries(handlers)) sock.on(ev, fn);
  setCleanup(() => {
    for (const [ev, fn] of Object.entries(handlers)) sock.off(ev, fn);
    if (game) { game.destroy(); game = null; }
    if (view && view.phase === 'lobby') sock.emit('lobby:leave');
  });

  if (code === '__new__') {
    const o = JSON.parse(safeSession.getItem('mcaa.createLobby') ?? '{}');
    safeSession.removeItem('mcaa.createLobby');
    sock.emit('lobby:create', o);
  } else sock.emit('lobby:join', code);

  function render() {
    if (!view) return;
    const v = view;
    const meKey = myKey();
    const mine = v.members.find((m) => m.userId === meKey);
    const isHost = v.hostId === meKey;
    const invite = `${location.origin}/?join=${v.code}`;
    clear(root);
    const teamCol = (t: 0 | 1) => {
      const T = v.teams[t];
      const ms = v.members.filter((m) => m.team === t && m.role !== 'spectator');
      return h('div', { class: 'panel col' },
        h('div', { class: 'team-head', style: `background:${T.primary};color:${T.secondary}` }, T.logo ? h('img', { src: T.logo, style: 'height:20px;vertical-align:middle;margin-right:6px;image-rendering:pixelated' }) : null, `${T.name} (${T.abbr})`),
        ...ms.map((m) => h('div', { class: 'member' },
          h('span', { class: 'nm' }, m.name, m.isHost ? h('span', { class: 'tag' }, 'host') : null, m.captain ? h('span', { class: 'tag c' }, m.captain) : null),
          m.role === 'coach' ? h('span', { class: 'tag' }, 'coach') : h('span', { class: 'dim' }, `${m.athleteName ?? '—'} ${m.position ?? ''}${m.secondary ? '/' + m.secondary : ''} ${m.ovr ? `(${m.ovr})` : ''}`),
          m.connected ? (m.ready || m.isHost ? h('span', { class: 'tag on' }, 'ready') : h('span', { class: 'tag' }, 'not ready')) : h('span', { class: 'tag off' }, 'away'))),
        ms.length ? null : h('div', { class: 'dim' }, 'No humans yet — CPU athletes will fill every position.'),
        h('div', { class: 'dim' }, `CPU-filled (base sets): ${v.cpuFill[t].length ? v.cpuFill[t].join(', ') : 'none'}`),
        v.phase === 'lobby' ? h('div', { class: 'row' },
          h('button', { class: 'small', onclick: () => sock.emit('lobby:role', { role: 'athlete', team: t }) }, 'Play here'),
          me?.user ? h('button', { class: 'small', onclick: () => sock.emit('lobby:role', { role: 'coach', team: t }) }, 'Coach here') : null) : null);
    };
    // my seat panel
    const seat = h('div', { class: 'panel col' }, h('h3', null, 'Your seat'));
    if (!mine || mine.role === 'spectator') seat.append(h('div', { class: 'dim' }, 'You are spectating. Choose "Play here" or "Coach here" on a team.'));
    else if (mine.role === 'coach') {
      seat.append(h('div', null, `Coaching ${v.teams[mine.team!].name}. You call plays, manage substitutions and gameplans, and can message your captain privately. You do not control an athlete.`));
      const gp = v.gameplans[mine.team!];
      const sel = (opts: readonly string[], cur: string, key: string) => {
        const s = h('select', { onchange: () => sock.emit('team:gameplan', { team: mine.team, gameplan: { [key]: s.value } }) }, ...opts.map((o) => h('option', { value: o, selected: o === cur }, o)));
        return s;
      };
      seat.append(h('label', null, 'Offensive gameplan'), sel(OFFENSE_GAMEPLANS, gp.offense, 'offense'), h('label', null, 'Defensive gameplan'), sel(DEFENSE_GAMEPLANS, gp.defense, 'defense'), h('label', null, '4th-down philosophy'), sel(FOURTH_DOWN_PHILOSOPHIES, gp.fourthDown, 'fourthDown'),
        h('div', { class: 'dim' }, 'Gameplans shape CPU play calling and CPU teammate tendencies only. They never change ratings.'));
    } else {
      if (me?.guest) {
        const ps = h('select', { onchange: () => sock.emit('lobby:athlete', { guestPos: ps.value }) }, ...ALL_POSITIONS.map((p) => h('option', { value: p, selected: p === mine.position }, p)));
        seat.append(h('label', null, 'Guest position (standardized rating)'), ps);
      } else if (myAthletes.length) {
        const as = h('select', { onchange: () => sock.emit('lobby:athlete', { athleteId: Number(as.value) }) }, ...myAthletes.map((a) => h('option', { value: a.id, selected: a.id === mine.athleteId }, `#${a.number} ${a.name} — ${a.position}${a.secondary ? '/' + a.secondary : ''} (${a.overall})${a.locked ? '' : ' [unlocked]'}`)));
        seat.append(h('label', null, 'Your athlete'), as);
      } else {
        const ps = h('select', { onchange: () => sock.emit('lobby:athlete', { guestPos: ps.value }) }, ...ALL_POSITIONS.map((p) => h('option', { value: p, selected: p === mine.position }, p)));
        seat.append(h('label', null, 'Position (standardized rating — no athlete assigned to you)'), ps,
          h('div', { class: 'dim' }, 'Exhibitions and practice only. Official games need an admin-built athlete.'));
      }
      if (mine.athleteId) seat.append(h('div', { class: 'dim' }, `${mine.secondary ? `Two-way athlete: plays ${mine.position} and ${mine.secondary}. ` : ''}When your position is not on the field you watch from the sideline camera.`));
    }
    if (mine && mine.role !== 'spectator' && !isHost && v.phase === 'lobby') seat.append(h('button', { class: mine.ready ? 'good' : 'primary', onclick: () => sock.emit('lobby:ready', !mine.ready) }, mine.ready ? 'Ready ✓ (click to unready)' : 'Ready up'));
    seat.append(h('button', { class: 'small', onclick: () => sock.emit('lobby:role', { role: 'spectator' }) }, 'Spectate instead'));

    // settings panel
    const s = v.settings;
    const editable = isHost && !v.settingsLocked && v.phase === 'lobby';
    const num = (key: keyof typeof s, label: string, min: number, max: number) => {
      const inp = h('input', { type: 'number', min, max, value: String(s[key]), disabled: !editable, style: 'width:80px', onchange: () => sock.emit('lobby:settings', { settings: { [key]: Number(inp.value) } }) });
      return h('div', { class: 'row' }, h('span', { class: 'grow' }, label), inp);
    };
    const chk = (key: keyof typeof s, label: string) => {
      const inp = h('input', { type: 'checkbox', checked: !!s[key], disabled: !editable, onchange: () => sock.emit('lobby:settings', { settings: { [key]: inp.checked } }) });
      return h('div', { class: 'row' }, h('span', { class: 'grow' }, label), inp);
    };
    const settings = h('div', { class: 'panel col' }, h('h3', null, v.settingsLocked ? 'Settings (locked by league administrators)' : isHost ? 'Settings (host)' : 'Settings'),
      num('quarterLengthSec', 'Quarter length (seconds)', 60, 900), num('playSelectSec', 'Play selection time (s)', 5, 40), num('playClockSec', 'Play clock (s)', 10, 40),
      num('timeoutsPerHalf', 'Timeouts per half', 0, 5), chk('clockRunsBetweenPlays', 'Clock runs between plays'), chk('overtime', 'Overtime'), num('spectatorDelaySec', 'Spectator delay (s)', 0, 120),
      v.type === 'practice' ? h('div', { class: 'row' }, h('span', { class: 'grow' }, 'Drill mode'), (() => {
        const d = h('select', { disabled: !editable, onchange: () => sock.emit('lobby:settings', { settings: { drill: d.value } }) },
          h('option', { value: 'offense', selected: s.drill === 'offense' }, 'Offense drills (your side always has the ball)'), h('option', { value: 'defense', selected: s.drill === 'defense' }, 'Defense drills'));
        return d;
      })()) : null,
      editable && v.type !== 'official' ? h('div', { class: 'row' }, ...[0, 1].map((i) => {
        const sel = h('select', { onchange: () => sock.emit('lobby:settings', { [i === 0 ? 'homeTeamId' : 'awayTeamId']: Number(sel.value) || null }) },
          h('option', { value: '' }, i === 0 ? 'Generic Home' : 'Generic Away'), ...leagueTeams.map((t) => h('option', { value: t.id, selected: v.teams[i].id === t.id }, t.name)));
        return sel;
      })) : null,
      editable ? h('div', { class: 'row' }, h('span', { class: 'grow' }, 'Visibility'), (() => {
        const sel = h('select', { onchange: () => sock.emit('lobby:settings', { visibility: sel.value }) }, h('option', { value: 'public', selected: v.visibility === 'public' }, 'Public'), h('option', { value: 'private', selected: v.visibility === 'private' }, 'Private'));
        return sel;
      })()) : null,
    );

    const chatInput = h('input', { placeholder: 'Message (Enter to send)', maxlength: 200 });
    const chatChannel = h('select', null, h('option', { value: 'lobby' }, 'Lobby'), h('option', { value: 'team' }, 'Team'));
    chatInput.addEventListener('keydown', (e) => { if (e.key === 'Enter' && chatInput.value.trim()) { sock.emit('chat:send', { channel: chatChannel.value, text: chatInput.value }); chatInput.value = ''; } });

    const spectators = v.members.filter((m) => m.role === 'spectator');
    root.append(page2(
      h('div', { class: 'row' },
        h('h1', { style: 'margin:0' }, v.name), h('span', { class: 'tag' }, v.type), h('span', { class: 'tag' }, v.visibility), h('span', { class: 'tag c' }, `CODE ${v.code}`),
        h('span', { class: 'grow' }),
        LOCAL ? h('span', { class: 'tag' }, 'this device only') : h('button', { class: 'small', onclick: () => navigator.clipboard.writeText(invite).then(() => toast('Invite link copied')) }, 'Copy invite link'),
        h('button', { class: 'small bad', onclick: () => sock.emit('lobby:leave') }, 'Leave')),
      v.type === 'official' ? h('div', { class: 'dim' }, 'Official game: only rostered athletes with locked builds and assigned coaches can take part. Absent athletes are replaced by CPU athletes per league policy. Results require administrator approval.') : null,
      v.phase === 'election' ? electionPanel(v, mine, meKey) : null,
      h('div', { class: 'grid3', style: 'margin-top:12px' }, teamCol(0), teamCol(1), h('div', { class: 'col' }, seat,
        isHost || (v.type === 'official' && me?.user?.role === 'admin') ? h('button', { class: 'primary', disabled: v.phase !== 'lobby', onclick: () => sock.emit('lobby:start') }, 'Start game ▶') : h('div', { class: 'dim' }, 'Waiting for the host to start.'))),
      h('div', { class: 'grid2', style: 'margin-top:12px' }, settings,
        h('div', { class: 'panel col' }, h('h3', null, 'Chat'), h('div', { class: 'chat' }, chatLog, h('div', { class: 'row', style: 'margin-top:4px' }, chatChannel, h('span', { class: 'grow' }, chatInput))),
          h('div', { class: 'dim' }, `Spectators: ${spectators.map((m) => m.name).join(', ') || 'none'}`))),
    ));
    chatLog.scrollTop = chatLog.scrollHeight;
  }

  function electionPanel(v: LobbyView, mine: LobbyView['members'][number] | undefined, meKey: string) {
    const left = Math.max(0, Math.ceil(((v.electionEndsAt ?? 0) - Date.now()) / 1000));
    const p = h('div', { class: 'panel', style: 'margin-top:12px;border-color:#f2c14e' }, h('h2', null, `Captain election — ${left}s`));
    if (mine?.role === 'athlete' && mine.team !== null) {
      const mates = v.members.filter((m) => m.team === mine.team && m.role === 'athlete');
      p.append(h('div', null, 'Vote for your team captain (one vote; you may vote for yourself). The runner-up becomes alternate captain. Captains receive no stat bonuses.'),
        h('div', { class: 'row', style: 'margin-top:8px' }, ...mates.map((m) => h('button', { class: you?.vote === m.userId ? 'sel' : '', onclick: () => { sock.emit('lobby:vote', m.userId); toast(`Voted for ${m.name}`); } }, m.userId === meKey ? `${m.name} (you)` : m.name))));
    } else p.append(h('div', { class: 'dim' }, 'Athletes are electing captains. Coaches and spectators do not vote.'));
    setTimeout(() => { if (view === v && v.phase === 'election') render(); }, 1000);
    return p;
  }
}

function page2(...children: (Node | null)[]) {
  return h('div', { class: 'page' }, ...children);
}
