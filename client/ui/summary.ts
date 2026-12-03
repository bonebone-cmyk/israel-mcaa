import { h, toast, fmtClock } from '../dom';

/** Renders a postgame summary (used after games and for stored game records). */
export function renderSummary(s: any): HTMLElement {
  const T = s.teams;
  const qs = s.quarterScores as [number[], number[]];
  const nq = Math.max(qs[0].length, 4);
  const ts = s.teamStats;
  const pct = (a: number, b: number) => (b ? `${a}/${b}` : '0/0');
  const top = (sec: number) => fmtClock(sec);
  const lines = (s.lines as any[]).filter((l) => !l.cpu);
  const cpuLines = (s.lines as any[]).filter((l) => l.cpu);
  const section = (title: string, cols: [string, (x: any) => number | string][], filter: (l: any) => boolean) => {
    const rows = [...lines, ...cpuLines].filter(filter);
    if (!rows.length) return null;
    return h('div', null, h('h3', null, title), h('table', { class: 'box' },
      h('tr', null, h('th', null, 'Player'), ...cols.map(([c]) => h('th', null, c))),
      ...rows.map((l) => h('tr', null, h('td', null, `${l.name} `, h('span', { class: 'tag' }, T[l.team].abbr), l.cpu ? h('span', { class: 'tag' }, 'CPU total') : l.registered ? null : h('span', { class: 'tag' }, 'guest')),
        ...cols.map(([, f]) => h('td', null, String(f(l.s))))))));
  };
  const award = (label: string, a: any) => a ? h('div', null, h('b', null, `${label}: `), `${a.name} (${T[a.team].abbr}) — ${a.line}`) : h('div', { class: 'dim' }, `${label}: not awarded (no human participant recorded stats)`);
  const copy = () => {
    navigator.clipboard.writeText(s.discord).then(() => toast('Discord summary copied'), () => toast('Copy failed — select the text manually', 'error'));
  };
  return h('div', { class: 'col' },
    h('div', { class: 'row', style: 'justify-content:center;gap:30px' },
      h('div', { style: 'text-align:center' }, h('div', { class: 'team-head', style: `background:${T[0].primary}` }, T[0].name), h('div', { class: 'ovr', style: 'font-size:40px' }, s.score[0])),
      h('div', { class: 'dim' }, s.overtime ? 'FINAL / OT' : 'FINAL'),
      h('div', { style: 'text-align:center' }, h('div', { class: 'team-head', style: `background:${T[1].primary}` }, T[1].name), h('div', { class: 'ovr', style: 'font-size:40px' }, s.score[1]))),
    s.status ? h('div', { class: 'dim', style: 'text-align:center' }, s.status === 'pending' ? 'Official result — pending administrator approval.' : s.status === 'unofficial' ? 'Exhibition — unofficial result (not counted in league statistics).' : `Status: ${s.status}`) : null,
    h('table', { class: 'box' },
      h('tr', null, h('th', null, ''), ...Array.from({ length: nq }, (_, i) => h('th', null, i < 4 ? `Q${i + 1}` : 'OT')), h('th', null, 'T')),
      ...[0, 1].map((t) => h('tr', null, h('td', null, T[t].abbr), ...Array.from({ length: nq }, (_, i) => h('td', null, String(qs[t][i] ?? 0))), h('td', null, h('b', null, String(s.score[t])))))),
    h('div', { class: 'panel' }, award('Player of the Game', s.potg), award('Offensive Player of the Game', s.opotg), award('Defensive Player of the Game', s.dpotg)),
    h('p', null, s.recap),
    h('div', { class: 'grid2' },
      h('div', null, h('h3', null, 'Team stats'), h('table', { class: 'box' },
        h('tr', null, h('th', null, ''), h('th', null, T[0].abbr), h('th', null, T[1].abbr)),
        ...([
          ['Total yards', (x: any) => x.totalYds], ['Passing yards', (x: any) => x.passYds], ['Rushing yards', (x: any) => x.rushYds], ['First downs', (x: any) => x.firstDowns],
          ['3rd down', (x: any) => pct(x.thirdConv, x.thirdAtt)], ['4th down', (x: any) => pct(x.fourthConv, x.fourthAtt)], ['Turnovers', (x: any) => x.turnovers],
          ['Penalties', (x: any) => `${x.penalties}-${x.penaltyYds}`], ['Time of possession', (x: any) => top(x.top)], ['Red zone', (x: any) => pct(x.rzScores, x.rzTrips)],
          ['Yards per play', (x: any) => (x.plays ? (x.totalYds / x.plays).toFixed(1) : '0.0')],
        ] as [string, (x: any) => any][]).map(([n, f]) => h('tr', null, h('td', null, n), h('td', null, String(f(ts[0]))), h('td', null, String(f(ts[1]))))))),
      h('div', null, h('h3', null, 'Scoring summary'), s.scoring.length ? h('table', null, ...s.scoring.map((x: any) => h('tr', null, h('td', null, x.q > 4 ? 'OT' : `Q${x.q}`), h('td', null, fmtClock(x.clock)), h('td', null, T[x.team].abbr), h('td', null, x.text), h('td', null, `${x.score[0]}-${x.score[1]}`)))) : h('div', { class: 'dim' }, 'No scoring.'),
        s.bigPlays?.length ? h('div', null, h('h3', { style: 'margin-top:10px' }, 'Significant plays'), h('ul', null, ...s.bigPlays.map((b: string) => h('li', null, b)))) : null)),
    section('Passing', [['C/A', (x) => `${x.passCmp}/${x.passAtt}`], ['Yds', (x) => x.passYds], ['TD', (x) => x.passTD], ['INT', (x) => x.passInt], ['Lng', (x) => x.passLong], ['Sck', (x) => x.sacked]], (l) => l.s.passAtt > 0),
    section('Rushing', [['Car', (x) => x.rushAtt], ['Yds', (x) => x.rushYds], ['Avg', (x) => (x.rushAtt ? (x.rushYds / x.rushAtt).toFixed(1) : '0.0')], ['TD', (x) => x.rushTD], ['Lng', (x) => x.rushLong], ['Fum', (x) => x.fumbles]], (l) => l.s.rushAtt > 0),
    section('Receiving', [['Tgt', (x) => x.targets], ['Rec', (x) => x.rec], ['Yds', (x) => x.recYds], ['TD', (x) => x.recTD], ['YAC', (x) => Math.round(x.yac)], ['Lng', (x) => x.recLong], ['Drop', (x) => x.drops]], (l) => l.s.targets > 0 || l.s.rec > 0),
    section('Blocking', [['Won', (x) => x.blocksWon], ['Lost', (x) => x.blocksLost], ['Pancakes', (x) => x.pancakes], ['Press. allowed', (x) => x.pressuresAllowed], ['Sacks allowed', (x) => x.sacksAllowed]], (l) => l.s.blocksWon + l.s.blocksLost + l.s.pancakes + l.s.sacksAllowed > 0),
    section('Defense', [['Tkl', (x) => x.tackles], ['Solo', (x) => x.soloTackles], ['Ast', (x) => x.assistTackles], ['TFL', (x) => +x.tfl.toFixed(1)], ['Sck', (x) => +x.sacks.toFixed(1)], ['INT', (x) => x.ints], ['PBU', (x) => x.pbu], ['FF', (x) => x.ff], ['FR', (x) => x.fr], ['Press', (x) => x.pressures], ['TD', (x) => x.defTD]], (l) => l.s.tackles + l.s.ints + l.s.pbu + l.s.sacks + l.s.pressures + l.s.ff > 0),
    section('Kicking & punting', [['FG', (x) => `${x.fgm}/${x.fga}`], ['Lng', (x) => x.fgLong], ['XP', (x) => `${x.xpm}/${x.xpa}`], ['Punts', (x) => x.punts], ['Avg', (x) => (x.punts ? (x.puntYds / x.punts).toFixed(1) : '0.0')]], (l) => l.s.fga + l.s.xpa + l.s.punts > 0),
    section('Returns', [['KR', (x) => x.kr], ['KR Yds', (x) => x.krYds], ['PR', (x) => x.pr], ['PR Yds', (x) => x.prYds], ['TD', (x) => x.retTD]], (l) => l.s.kr + l.s.pr > 0),
    h('div', { class: 'dim' }, `Game duration: ${fmtClock(s.durationSec)} real time. CPU stats appear only as team totals ("CPU total") and are never credited to registered athletes.`),
    h('div', null, h('div', { class: 'row' }, h('h3', { style: 'margin:0' }, 'Discord summary'), h('button', { class: 'small', onclick: copy }, 'Copy')), h('pre', { class: 'discord' }, s.discord)),
  );
}
