import { db, hashPassword, audit } from './db';
import { standardCpuAttributes, computeOverall } from '../shared/attributes';
import type { PositionGroup } from '../shared/constants';

/**
 * Optional demo data for local testing (enable with MCAA_SEED=1).
 * Creates two clearly-labelled demo teams and four demo member accounts with
 * admin-built, locked athletes. Nothing is created if any team already exists.
 */
export function seedIfEmpty() {
  const n = (db.prepare('SELECT COUNT(*) AS n FROM teams').get() as { n: number }).n;
  if (n > 0) return;
  const team = (name: string, abbr: string, p: string, s: string, stadium: string) =>
    Number(db.prepare('INSERT INTO teams (name, abbr, primary_color, secondary_color, alt_color, stadium) VALUES (?, ?, ?, ?, ?, ?)').run(name, abbr, p, s, '#111111', stadium).lastInsertRowid);
  const t1 = team('Demo Creepers', 'CRP', '#2e7d32', '#e8f5e9', 'Demo Block Stadium');
  const t2 = team('Demo Endermen', 'END', '#4a148c', '#e1bee7', 'Demo End Arena');
  const players: [string, number, PositionGroup, PositionGroup | null, number, number][] = [
    ['demo1', t1, 'QB', null, 7, 80],
    ['demo2', t1, 'WR', 'CB', 11, 78],
    ['demo3', t2, 'RB', null, 22, 79],
    ['demo4', t2, 'LB', 'TE', 54, 77],
  ];
  for (const [u, t, pos, sec, num, ovr] of players) {
    const uid = Number(db.prepare("INSERT INTO users (username, password_hash, display_name, role, team_id) VALUES (?, ?, ?, 'member', ?)").run(u, hashPassword('demo1234'), u.toUpperCase(), t).lastInsertRowid);
    const attrs = standardCpuAttributes(pos, ovr);
    if (sec) {
      const s2 = standardCpuAttributes(sec, ovr - 8);
      for (const k of Object.keys(s2) as (keyof typeof s2)[]) attrs[k] = Math.max(attrs[k], s2[k]);
    }
    db.prepare('INSERT INTO athletes (user_id, team_id, name, number, position, secondary, attributes, locked, archetype) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)').run(
      uid, t, `${u.toUpperCase()} Demo`, num, pos, sec, JSON.stringify(attrs), 'Demo');
    void computeOverall;
  }
  audit(null, 'seed_demo', { teams: [t1, t2], users: players.map((p) => p[0]) });
  console.log('Seeded demo teams and demo accounts demo1..demo4 (password demo1234).');
}
