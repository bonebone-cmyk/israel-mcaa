import { safeLocal, safeSession } from './storage';
import { restoreSession, me, LOCAL, localReady } from './net';
import { h } from './dom';
import { clear } from './dom';
import { loginScreen, homeScreen, profileScreen, teamsScreen, teamScreen, leaderboardScreen, controlsScreen, gameRecordScreen } from './ui/screens';
import { lobbyBrowser, lobbyRoom } from './ui/lobby';
import { adminScreen } from './ui/admin';

export type Route =
  | { name: 'login' }
  | { name: 'home' }
  | { name: 'profile' }
  | { name: 'teams' }
  | { name: 'team'; id: number }
  | { name: 'leaders' }
  | { name: 'controls' }
  | { name: 'browser' }
  | { name: 'lobby'; code: string }
  | { name: 'admin'; tab?: string }
  | { name: 'record'; id: number };

let cleanup: (() => void) | null = null;

export function go(r: Route) {
  if (cleanup) { const c = cleanup; cleanup = null; c(); }
  const app = clear(document.getElementById('app')!);
  if (!me && r.name !== 'login') r = { name: 'login' };
  const setCleanup = (f: () => void) => (cleanup = f);
  switch (r.name) {
    case 'login': loginScreen(app); break;
    case 'home': homeScreen(app); break;
    case 'profile': profileScreen(app); break;
    case 'teams': teamsScreen(app); break;
    case 'team': teamScreen(app, r.id); break;
    case 'leaders': leaderboardScreen(app); break;
    case 'controls': controlsScreen(app); break;
    case 'browser': lobbyBrowser(app, setCleanup); break;
    case 'lobby': lobbyRoom(app, r.code, setCleanup); break;
    case 'admin': adminScreen(app, r.tab); break;
    case 'record': gameRecordScreen(app, r.id); break;
  }
}

async function boot() {
  if (LOCAL) {
    const app = document.getElementById('app')!;
    app.append(h('div', { class: 'login-wrap' }, h('div', { class: 'panel login-box col' }, h('h1', null, '🏈 MCAA Football'), h('div', { class: 'dim' }, 'Starting the game server in this page…'))));
    try {
      const srv = await localReady();
      const badge = h('div', { class: 'edition-badge', title: 'Click to hide', onclick: (e: Event) => (e.currentTarget as HTMLElement).remove() }, srv?.persistent
        ? 'Artifact edition — runs entirely in this browser; your league is saved on this device. Online play between devices: use the Cloudflare version.'
        : 'Artifact edition — this browser blocks storage, so nothing is saved after you close the page. Online play between devices: use the Cloudflare version.');
      document.body.append(badge);
      setTimeout(() => badge.remove(), 8000);
    } catch (e) {
      clear(app).append(h('div', { class: 'login-wrap' }, h('div', { class: 'panel login-box col' }, h('h1', null, 'Could not start'), h('div', null, String((e as Error)?.message ?? e)))));
      return;
    }
  }
  await restoreSession();
  let pending: string | null = null;
  const join = new URLSearchParams(location.search).get('join');
  if (join) safeSession.setItem('mcaa.pendingJoin', join.toUpperCase());
  pending = safeSession.getItem('mcaa.pendingJoin');
  if (!me) return go({ name: 'login' });
  if (pending) {
    safeSession.removeItem('mcaa.pendingJoin');
    history.replaceState(null, '', location.pathname);
    return go({ name: 'lobby', code: pending });
  }
  go({ name: 'home' });
}

boot();
