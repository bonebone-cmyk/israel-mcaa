import { restoreSession, me } from './net';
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
  await restoreSession();
  const join = new URLSearchParams(location.search).get('join');
  if (join) sessionStorage.setItem('mcaa.pendingJoin', join.toUpperCase());
  if (!me) return go({ name: 'login' });
  const pending = sessionStorage.getItem('mcaa.pendingJoin');
  if (pending) {
    sessionStorage.removeItem('mcaa.pendingJoin');
    history.replaceState(null, '', location.pathname);
    return go({ name: 'lobby', code: pending });
  }
  go({ name: 'home' });
}

boot();
