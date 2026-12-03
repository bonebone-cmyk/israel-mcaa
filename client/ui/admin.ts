import { api, download, me } from '../net';
import { h, clear, toast } from '../dom';
import { go } from '../main';
import { page } from './screens';
import { ALL_POSITIONS } from '../../shared/constants';
import { ATTRIBUTE_GROUPS, ATTRIBUTE_LABELS, ARCHETYPES, computeOverall, standardCpuAttributes, type Attributes } from '../../shared/attributes';

const TABS_ADMIN = ['users', 'teams', 'athletes', 'games', 'settings', 'audit', 'logs'] as const;
const TABS_CREATOR = ['athletes'] as const;

export function adminScreen(app: HTMLElement, tab?: string) {
  const u = me?.user;
  if (!u || (u.role !== 'admin' && !u.canCreatePlayers)) { page(app, h('div', { class: 'panel' }, 'You do not have permission to view this page.')); return; }
  const tabs: readonly string[] = u.role === 'admin' ? TABS_ADMIN : TABS_CREATOR;
  const cur = tab && tabs.includes(tab) ? tab : tabs[0];
  const body = h('div', null, 'Loading…');
  page(app, h('h1', null, 'Admin dashboard'),
    h('div', { class: 'tabs' }, ...tabs.map((t) => h('button', { class: t === cur ? 'sel' : '', onclick: () => go({ name: 'admin', tab: t }) }, t))),
    body);
  const fail = (e: unknown) => { clear(body).append(h('div', { class: 'panel' }, (e as Error).message)); };
  ({ users, teams, athletes, games, settings, audit, logs } as Record<string, (b: HTMLElement) => Promise<void>>)[cur](body).catch(fail);
}

const err = (e: unknown) => toast((e as Error).message, 'error');

// ------------------------------------------------------------------ users
async function users(body: HTMLElement) {
  const [list, teamList] = await Promise.all([api('/admin/users'), api('/admin/teams')]);
  const teamOpts = (sel: number | null) => [h('option', { value: '' }, '—'), ...teamList.map((t: any) => h('option', { value: t.id, selected: t.id === sel }, t.name))];
  const nu = { username: h('input', { placeholder: 'username' }), displayName: h('input', { placeholder: 'display name' }), discordId: h('input', { placeholder: 'Discord ID (optional)' }), password: h('input', { placeholder: 'initial password (blank = random)' }), team: h('select', null, ...teamOpts(null)), role: h('select', null, h('option', { value: 'member' }, 'member'), h('option', { value: 'admin' }, 'admin')), creator: h('input', { type: 'checkbox' }) };
  const create = async () => {
    try {
      const r = await api('/admin/users', { body: { username: nu.username.value, displayName: nu.displayName.value, discordId: nu.discordId.value, password: nu.password.value || undefined, teamId: Number(nu.team.value) || null, role: nu.role.value, canCreatePlayers: nu.creator.checked } });
      alert(`Account created.\nUsername: ${r.username}\nInitial password: ${r.initialPassword}\n\nShare this privately with the member.`);
      go({ name: 'admin', tab: 'users' });
    } catch (e) { err(e); }
  };
  const patch = async (id: number, body: Record<string, unknown>) => { try { await api(`/admin/users/${id}`, { method: 'PATCH', body }); toast('Saved'); } catch (e) { err(e); } };
  clear(body).append(
    h('div', { class: 'panel col' }, h('h2', null, 'Create account'), h('div', { class: 'row' }, nu.username, nu.displayName, nu.discordId, nu.password),
      h('div', { class: 'row' }, h('span', null, 'Team'), nu.team, h('span', null, 'Role'), nu.role, h('label', { style: 'display:flex;gap:4px;align-items:center;margin:0' }, nu.creator, 'Authorized player creator'), h('button', { class: 'primary', onclick: create }, 'Create'))),
    h('div', { class: 'panel', style: 'margin-top:12px' }, h('h2', null, 'Accounts'), h('div', { class: 'scroll' }, h('table', null,
      h('tr', null, ...['User', 'Display', 'Discord', 'Team', 'Coaches', 'Role', 'Creator', 'Suspended', ''].map((x) => h('th', null, x))),
      ...list.map((x: any) => {
        const disp = h('input', { value: x.displayName, style: 'width:110px', onchange: () => patch(x.id, { displayName: disp.value }) });
        const disc = h('input', { value: x.discordId ?? '', style: 'width:110px', onchange: () => patch(x.id, { discordId: disc.value }) });
        const team = h('select', { onchange: () => patch(x.id, { teamId: Number(team.value) || null }) }, ...teamOpts(x.teamId));
        const coach = h('select', { onchange: () => patch(x.id, { coachTeamId: Number(coach.value) || null }) }, ...teamOpts(x.coachTeamId));
        const role = h('select', { onchange: () => patch(x.id, { role: role.value }) }, h('option', { value: 'member', selected: x.role === 'member' }, 'member'), h('option', { value: 'admin', selected: x.role === 'admin' }, 'admin'));
        const cr = h('input', { type: 'checkbox', checked: x.canCreatePlayers, onchange: () => patch(x.id, { canCreatePlayers: cr.checked }) });
        const su = h('input', { type: 'checkbox', checked: x.suspended, onchange: () => patch(x.id, { suspended: su.checked }) });
        return h('tr', null, h('td', null, x.username), h('td', null, disp), h('td', null, disc), h('td', null, team), h('td', null, coach), h('td', null, role), h('td', null, cr), h('td', null, su),
          h('td', null, h('button', { class: 'small', onclick: () => { const p = prompt(`New password for ${x.username} (6+ characters)`); if (p && p.length >= 6) patch(x.id, { password: p }); } }, 'Reset password')));
      })))));
}

// ------------------------------------------------------------------ teams
async function teams(body: HTMLElement) {
  const list = await api('/admin/teams');
  const editor = h('div');
  const edit = (t: any | null) => {
    const f = {
      name: h('input', { value: t?.name ?? '', placeholder: 'Team name' }), abbr: h('input', { value: t?.abbr ?? '', placeholder: 'ABBR', maxlength: 5, style: 'width:80px' }),
      primary: h('input', { type: 'color', value: t?.primary ?? '#8b0000' }), secondary: h('input', { type: 'color', value: t?.secondary ?? '#ffffff' }), alt: h('input', { type: 'color', value: t?.alt ?? '#222222' }),
      stadium: h('input', { value: t?.stadium ?? '', placeholder: 'Stadium' }), logo: h('input', { type: 'file', accept: 'image/png,image/gif,image/jpeg,image/webp' }),
    };
    let logoData: string | null | undefined = undefined;
    const preview = h('img', { src: t?.logo ?? '', style: 'height:48px;image-rendering:pixelated;display:' + (t?.logo ? 'block' : 'none') });
    f.logo.addEventListener('change', () => {
      const file = (f.logo as HTMLInputElement).files?.[0];
      if (!file) return;
      if (file.size > 200_000) { toast('Logo must be under 200 KB', 'error'); return; }
      const r = new FileReader();
      r.onload = () => { logoData = String(r.result); preview.src = logoData; preview.style.display = 'block'; };
      r.readAsDataURL(file);
    });
    const save = async () => {
      const b: Record<string, unknown> = { name: f.name.value, abbr: f.abbr.value, primary: f.primary.value, secondary: f.secondary.value, alt: f.alt.value, stadium: f.stadium.value };
      if (logoData !== undefined) b.logo = logoData;
      try {
        if (t) await api(`/admin/teams/${t.id}`, { method: 'PATCH', body: b });
        else await api('/admin/teams', { body: b });
        toast('Team saved');
        go({ name: 'admin', tab: 'teams' });
      } catch (e) { err(e); }
    };
    clear(editor).append(h('div', { class: 'panel col', style: 'margin-top:12px' }, h('h2', null, t ? `Edit ${t.name}` : 'New team'),
      h('div', { class: 'row' }, f.name, f.abbr, f.stadium),
      h('div', { class: 'row' }, h('span', null, 'Primary (home jersey/helmet)'), f.primary, h('span', null, 'Secondary (away jersey/trim)'), f.secondary, h('span', null, 'Alternate'), f.alt),
      h('div', { class: 'row' }, h('span', null, 'Logo'), f.logo, preview, t?.logo ? h('button', { class: 'small', onclick: () => { logoData = null; preview.style.display = 'none'; } }, 'Remove logo') : null),
      h('div', { class: 'dim' }, 'Uniforms are generated from these colors: home games use primary jerseys, road games use secondary jerseys. Separate alternate uniform sets are not yet available.'),
      h('div', { class: 'row' }, h('button', { class: 'primary', onclick: save }, 'Save'),
        t ? h('button', { class: t.archived ? 'good' : 'bad', onclick: async () => { try { await api(`/admin/teams/${t.id}`, { method: 'PATCH', body: { archived: !t.archived } }); go({ name: 'admin', tab: 'teams' }); } catch (e) { err(e); } } }, t.archived ? 'Restore' : 'Archive') : null)));
  };
  clear(body).append(h('div', { class: 'row' }, h('button', { class: 'primary', onclick: () => edit(null) }, '+ New team')),
    h('div', { class: 'panel', style: 'margin-top:12px' }, list.length ? h('table', null, h('tr', null, h('th', null, ''), h('th', null, 'Team'), h('th', null, 'Abbr'), h('th', null, 'Stadium'), h('th', null, 'Status'), h('th', null, '')),
      ...list.map((t: any) => h('tr', null, h('td', null, h('span', { class: 'tag', style: `background:${t.primary};width:24px` }, ' '), h('span', { class: 'tag', style: `background:${t.secondary};width:24px` }, ' ')), h('td', null, t.name), h('td', null, t.abbr), h('td', null, t.stadium), h('td', null, t.archived ? 'archived' : 'active'),
        h('td', null, h('button', { class: 'small', onclick: () => edit(t) }, 'Edit'), h('button', { class: 'small', onclick: () => go({ name: 'team', id: t.id }) }, 'Roster / depth'))))) : h('div', { class: 'dim' }, 'No teams yet.')),
    editor);
}

// ------------------------------------------------------------------ athletes (admin + authorized player creators)
async function athletes(body: HTMLElement) {
  const [list, teamList, userList] = await Promise.all([api('/admin/athletes?archived=1'), api('/admin/teams'), api('/admin/users')]);
  const editor = h('div');
  const teamName = (id: number | null) => teamList.find((t: any) => t.id === id)?.abbr ?? 'FA';
  const userName = (id: number | null) => userList.find((u: any) => u.id === id)?.username ?? '—';
  const filter = h('input', { placeholder: 'Filter by name / team / position' }) as HTMLInputElement;
  const table = h('div', { class: 'scroll' });
  const renderTable = () => {
    const q = filter.value.toLowerCase();
    const rows = list.filter((a: any) => !q || `${a.name} ${teamName(a.teamId)} ${a.position}`.toLowerCase().includes(q));
    clear(table).append(h('table', null, h('tr', null, ...['#', 'Name', 'Pos', 'OVR', 'Team', 'Member', 'Status', ''].map((x) => h('th', null, x))),
      ...rows.map((a: any) => h('tr', { style: a.archived ? 'opacity:.5' : '' }, h('td', null, String(a.number)), h('td', null, a.name), h('td', null, a.position + (a.secondary ? `/${a.secondary}` : '')), h('td', null, String(a.overall)),
        h('td', null, teamName(a.teamId)), h('td', null, userName(a.userId)), h('td', null, a.archived ? 'archived' : a.locked ? 'locked' : 'unlocked'),
        h('td', null, h('button', { class: 'small', onclick: () => edit(a) }, 'Edit'),
          h('button', { class: 'small', onclick: async () => { try { await api(`/admin/athletes/${a.id}/duplicate`, { body: {} }); toast('Duplicated'); go({ name: 'admin', tab: 'athletes' }); } catch (e) { err(e); } } }, 'Duplicate'),
          h('button', { class: 'small', onclick: async () => { try { await api(`/admin/athletes/${a.id}`, { method: 'PATCH', body: { locked: !a.locked } }); go({ name: 'admin', tab: 'athletes' }); } catch (e) { err(e); } } }, a.locked ? 'Unlock' : 'Lock'),
          h('button', { class: 'small', onclick: async () => { try { await api(`/admin/athletes/${a.id}`, { method: 'PATCH', body: { archived: !a.archived } }); go({ name: 'admin', tab: 'athletes' }); } catch (e) { err(e); } } }, a.archived ? 'Restore' : 'Archive'))))));
  };
  filter.addEventListener('input', renderTable);
  renderTable();

  const edit = (a: any | null) => {
    const attrs: Attributes = a ? { ...a.attributes } : standardCpuAttributes('WR', 70);
    const f = {
      name: h('input', { value: a?.name ?? '', placeholder: 'Athlete name' }), number: h('input', { type: 'number', min: 0, max: 99, value: a?.number ?? 0, style: 'width:70px' }),
      position: h('select', null, ...ALL_POSITIONS.map((p) => h('option', { value: p, selected: p === (a?.position ?? 'WR') }, p))),
      secondary: h('select', null, h('option', { value: '' }, 'none (one-way)'), ...ALL_POSITIONS.map((p) => h('option', { value: p, selected: p === a?.secondary }, p))),
      height: h('input', { type: 'number', min: 60, max: 90, value: a?.height ?? 72, style: 'width:70px' }), weight: h('input', { type: 'number', min: 140, max: 400, value: a?.weight ?? 200, style: 'width:80px' }),
      archetype: h('input', { value: a?.archetype ?? '', placeholder: 'Archetype', list: 'archetypes' }),
      team: h('select', null, h('option', { value: '' }, 'Free agent'), ...teamList.map((t: any) => h('option', { value: t.id, selected: t.id === a?.teamId }, t.name))),
      user: h('select', null, h('option', { value: '' }, 'Unassigned'), ...userList.map((u: any) => h('option', { value: u.id, selected: u.id === a?.userId }, `${u.username} (${u.displayName})`))),
      skin: h('select', null, ...['auto', 'fair', 'light', 'tan', 'brown', 'dark'].map((s) => h('option', { value: s, selected: s === (a?.appearance?.skin ?? 'auto') }, `Skin: ${s}`))),
    };
    const ovr = h('span', { class: 'ovr' });
    const updOvr = () => {
      const p = (f.position as HTMLSelectElement).value as any;
      const s = (f.secondary as HTMLSelectElement).value as any;
      ovr.textContent = `OVR ${computeOverall(attrs, p)}${s ? ` · ${s} ${computeOverall(attrs, s)}` : ''}`;
    };
    const inputs: Record<string, HTMLInputElement> = {};
    const grid = h('div', { class: 'col' }, ...Object.entries(ATTRIBUTE_GROUPS).map(([g, keys]) => h('div', null, h('h3', { style: 'margin:6px 0 2px' }, g),
      h('div', { class: 'attr-grid' }, ...(keys as readonly string[]).map((k) => {
        const inp = h('input', { type: 'number', min: 1, max: 99, value: attrs[k as keyof Attributes], style: 'width:56px' }) as HTMLInputElement;
        inp.addEventListener('input', () => { attrs[k as keyof Attributes] = Math.max(1, Math.min(99, Math.round(Number(inp.value) || 1))); updOvr(); });
        inputs[k] = inp;
        return h('div', { class: 'attr' }, h('span', null, ATTRIBUTE_LABELS[k as keyof Attributes]), inp);
      })))));
    const tplOvr = h('input', { type: 'number', min: 40, max: 99, value: 75, style: 'width:60px' }) as HTMLInputElement;
    const applyTemplate = () => {
      const t = standardCpuAttributes((f.position as HTMLSelectElement).value as any, Number(tplOvr.value) || 75);
      for (const k of Object.keys(t)) { attrs[k as keyof Attributes] = t[k as keyof Attributes]; if (inputs[k]) inputs[k].value = String(t[k as keyof Attributes]); }
      updOvr();
    };
    f.position.addEventListener('change', updOvr);
    f.secondary.addEventListener('change', updOvr);
    updOvr();
    const save = async () => {
      const b = {
        name: (f.name as HTMLInputElement).value, number: Number((f.number as HTMLInputElement).value), position: (f.position as HTMLSelectElement).value, secondary: (f.secondary as HTMLSelectElement).value || null,
        height: Number((f.height as HTMLInputElement).value), weight: Number((f.weight as HTMLInputElement).value), archetype: (f.archetype as HTMLInputElement).value,
        teamId: Number((f.team as HTMLSelectElement).value) || null, userId: Number((f.user as HTMLSelectElement).value) || null, attributes: attrs, appearance: { skin: (f.skin as HTMLSelectElement).value },
      };
      try {
        if (a) await api(`/admin/athletes/${a.id}`, { method: 'PATCH', body: b });
        else await api('/admin/athletes', { body: b });
        toast('Athlete saved (change recorded in the audit log)');
        go({ name: 'admin', tab: 'athletes' });
      } catch (e) { err(e); }
    };
    const archetypes = h('datalist', { id: 'archetypes' }, ...Object.values(ARCHETYPES).flat().map((x) => h('option', { value: x })));
    clear(editor).append(h('div', { class: 'panel col', style: 'margin-top:12px' },
      h('div', { class: 'row' }, h('h2', { style: 'margin:0' }, a ? `Edit ${a.name}` : 'New athlete'), ovr, a?.locked ? h('span', { class: 'tag on' }, 'locked — unlock to edit') : null),
      h('div', { class: 'row' }, f.name, h('span', null, '#'), f.number, h('span', null, 'Pos'), f.position, h('span', null, 'Two-way'), f.secondary, f.archetype, archetypes),
      h('div', { class: 'row' }, h('span', null, 'Height (in)'), f.height, h('span', null, 'Weight'), f.weight, f.skin, h('span', null, 'Team'), f.team, h('span', null, 'Member'), f.user),
      h('div', { class: 'row' }, h('span', { class: 'dim' }, 'Start from a position template at OVR'), tplOvr, h('button', { class: 'small', onclick: applyTemplate }, 'Apply template')),
      grid,
      h('div', { class: 'row' }, h('button', { class: 'primary', onclick: save }, 'Save athlete'), h('span', { class: 'dim' }, 'Every attribute change is recorded in the audit log. Builds in a live official game cannot be edited.'))));
    editor.scrollIntoView({ behavior: 'smooth' });
  };

  const importBox = h('textarea', { rows: 4, style: 'width:100%', placeholder: '[{"name":"Steve Blocks","number":12,"position":"QB","teamId":1,"userId":3,"attributes":{"throwPower":88}}]' }) as HTMLTextAreaElement;
  const doImport = async () => {
    try {
      const r = await api('/admin/athletes/import', { body: JSON.parse(importBox.value) });
      toast(`Imported ${r.created} athletes${r.errors.length ? `; ${r.errors.length} errors` : ''}`);
      if (r.errors.length) alert(r.errors.join('\n'));
      go({ name: 'admin', tab: 'athletes' });
    } catch (e) { err(e); }
  };
  clear(body).append(
    h('div', { class: 'dim', style: 'margin-bottom:8px' }, 'Only administrators and authorized player creators can create or edit athletes. Members can view their builds but never change them. Unspecified attributes on new athletes start from a 70-OVR position template.'),
    h('div', { class: 'row' }, h('button', { class: 'primary', onclick: () => edit(null) }, '+ New athlete'), filter),
    h('div', { class: 'panel', style: 'margin-top:10px' }, table),
    editor,
    h('div', { class: 'panel col', style: 'margin-top:12px' }, h('h3', null, 'Import athletes (JSON)'), importBox, h('button', { onclick: doImport }, 'Import')),
  );
}

// ------------------------------------------------------------------ games
async function games(body: HTMLElement) {
  const [list, teamList] = await Promise.all([api('/admin/games'), api('/admin/teams')]);
  const home = h('select', null, ...teamList.map((t: any) => h('option', { value: t.id }, t.name))) as HTMLSelectElement;
  const away = h('select', null, ...teamList.map((t: any, i: number) => h('option', { value: t.id, selected: i === 1 }, t.name))) as HTMLSelectElement;
  const when = h('input', { type: 'datetime-local' }) as HTMLInputElement;
  const schedule = async () => {
    try {
      const r = await api('/admin/games', { body: { homeTeamId: Number(home.value), awayTeamId: Number(away.value), scheduledAt: when.value || null } });
      toast(`Official lobby ${r.code} created`);
      go({ name: 'admin', tab: 'games' });
    } catch (e) { err(e); }
  };
  const act = async (id: number, what: 'approve' | 'reject') => { try { await api(`/admin/games/${id}/${what}`, { body: { note: '' } }); toast(`Game ${what}d`); go({ name: 'admin', tab: 'games' }); } catch (e) { err(e); } };
  clear(body).append(
    h('div', { class: 'panel col' }, h('h2', null, 'Schedule an official game'),
      teamList.length >= 2 ? h('div', { class: 'row' }, h('span', null, 'Home'), home, h('span', null, 'Away'), away, h('span', null, 'Scheduled for'), when, h('button', { class: 'primary', onclick: schedule }, 'Create official lobby')) : h('div', { class: 'dim' }, 'Create at least two teams first.'),
      h('div', { class: 'dim' }, 'Official lobbies use the locked league settings (Settings tab), only admit rostered athletes with locked builds and assigned coaches, and produce results that stay pending until approved here.')),
    h('div', { class: 'row', style: 'margin-top:10px' }, h('button', { onclick: () => download('/admin/export/stats.csv', 'mcaa-official-stats.csv').catch(err) }, 'Export all official stats (CSV)'), h('button', { onclick: () => download('/admin/export/stats.json', 'mcaa-official-stats.json').catch(err) }, 'Export (JSON)')),
    h('div', { class: 'panel', style: 'margin-top:10px' }, h('h2', null, 'Games'), list.length ? h('div', { class: 'scroll' }, h('table', null,
      h('tr', null, ...['ID', 'Mode', 'Matchup', 'Score', 'Status', 'Lobby', 'Scheduled', ''].map((x) => h('th', null, x))),
      ...list.map((g: any) => h('tr', null, h('td', null, String(g.id)), h('td', null, g.mode), h('td', null, `${g.home_name} vs ${g.away_name}`), h('td', null, g.home_score === null ? '—' : `${g.home_score}-${g.away_score}`),
        h('td', null, h('span', { class: `tag ${g.status === 'approved' ? 'on' : g.status === 'rejected' ? 'off' : ''}` }, g.status)), h('td', null, g.status === 'scheduled' || g.status === 'live' ? h('button', { class: 'small', onclick: () => go({ name: 'lobby', code: g.lobby_code }) }, g.lobby_code) : g.lobby_code ?? ''),
        h('td', null, g.scheduled_at ?? ''),
        h('td', null,
          g.summary !== null && g.home_score !== null ? h('button', { class: 'small', onclick: () => go({ name: 'record', id: g.id }) }, 'Review') : null,
          g.mode === 'official' && (g.status === 'pending' || g.status === 'rejected') ? h('button', { class: 'small good', onclick: () => act(g.id, 'approve') }, 'Approve') : null,
          g.mode === 'official' && (g.status === 'pending' || g.status === 'approved') ? h('button', { class: 'small bad', onclick: () => act(g.id, 'reject') }, 'Reject') : null,
          g.home_score !== null ? h('button', { class: 'small', onclick: () => download(`/admin/games/${g.id}/export.csv`, `mcaa-game-${g.id}.csv`).catch(err) }, 'CSV') : null,
          g.home_score !== null ? h('button', { class: 'small', onclick: () => download(`/admin/games/${g.id}/export.json`, `mcaa-game-${g.id}.json`).catch(err) }, 'JSON') : null))))) : h('div', { class: 'dim' }, 'No games yet.')));
}

// ------------------------------------------------------------------ settings
async function settings(body: HTMLElement) {
  const s = await api('/admin/settings');
  const fields: [string, string, 'num' | 'bool' | 'policy'][] = [
    ['cpu_ovr', 'Standardized CPU overall rating (applies to every CPU athlete on both teams)', 'num'],
    ['absent_policy', 'Absent athletes in official games', 'policy'],
    ['allow_guests', 'Allow guest accounts (exhibitions & practice only)', 'bool'],
    ['official_quarter_sec', 'Official quarter length (seconds)', 'num'],
    ['official_play_select_sec', 'Official play selection time (seconds)', 'num'],
    ['official_play_clock_sec', 'Official play clock (seconds)', 'num'],
    ['official_spectator_delay_sec', 'Official spectator broadcast delay (seconds)', 'num'],
    ['official_overtime', 'Official overtime enabled', 'bool'],
  ];
  const inputs: Record<string, HTMLInputElement | HTMLSelectElement> = {};
  const rows = fields.map(([k, label, kind]) => {
    let inp: HTMLInputElement | HTMLSelectElement;
    if (kind === 'bool') inp = h('input', { type: 'checkbox', checked: s[k] === '1' });
    else if (kind === 'policy') inp = h('select', null, h('option', { value: 'standard', selected: s[k] === 'standard' }, 'Replace with standardized CPU athlete (default)'), h('option', { value: 'athlete', selected: s[k] === 'athlete' }, "CPU controls the absent athlete's own build"));
    else inp = h('input', { type: 'number', value: s[k], style: 'width:90px' });
    inputs[k] = inp;
    return h('div', { class: 'row' }, h('span', { class: 'grow' }, label), inp);
  });
  const save = async () => {
    const b: Record<string, string> = {};
    for (const [k, , kind] of fields) b[k] = kind === 'bool' ? ((inputs[k] as HTMLInputElement).checked ? '1' : '0') : inputs[k].value;
    try { await api('/admin/settings', { method: 'PATCH', body: b }); toast('Settings saved (recorded in the audit log)'); } catch (e) { err(e); }
  };
  clear(body).append(h('div', { class: 'panel col' }, h('h2', null, 'League rules & settings'), ...rows,
    h('div', { class: 'dim' }, 'Changes apply to games created after saving. Running games are never altered.'),
    h('button', { class: 'primary', onclick: save }, 'Save settings')));
}

// ------------------------------------------------------------------ audit & logs
async function audit(body: HTMLElement) {
  const list = await api('/admin/audit');
  clear(body).append(h('div', { class: 'panel scroll' }, h('table', null, h('tr', null, h('th', null, 'When'), h('th', null, 'Who'), h('th', null, 'Action'), h('th', null, 'Details')),
    ...list.map((x: any) => h('tr', null, h('td', null, x.created_at), h('td', null, x.username ?? 'system'), h('td', null, x.action), h('td', { style: 'font-family:monospace;font-size:11px;word-break:break-all' }, x.details))))));
}
async function logs(body: HTMLElement) {
  const list = await api('/admin/logs');
  clear(body).append(h('div', { class: 'panel scroll' }, h('table', null, h('tr', null, h('th', null, 'When'), h('th', null, 'Lobby'), h('th', null, 'Kind'), h('th', null, 'Event')),
    ...list.map((x: any) => h('tr', null, h('td', null, x.created_at), h('td', null, x.lobby_code ?? ''), h('td', null, x.kind), h('td', null, x.text))))));
}
