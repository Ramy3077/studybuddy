import { describe, it, expect, afterAll } from 'vitest';
import { createApp } from '../src/server/app.js';
import { adminPool, withUser } from '../src/db/pool.js';
import { createSession } from '../src/auth/sessions.js';
import { signJwt, verifyJwt } from '../src/auth/jwt.js';
import { cleanupExpired, GUEST_EMAIL_DOMAIN, startMaintenance } from '../src/maintenance.js';
import { createUser, deleteUser } from './helpers.js';

const app = createApp();
const users: string[] = [];
afterAll(async () => {
  for (const id of users) await deleteUser(id);
});

async function user() {
  const u = await createUser();
  users.push(u.id);
  return u;
}
const call = (token: string, path: string, method = 'GET') =>
  app.request(path, { method, headers: { authorization: `Bearer ${token}` } });

describe('revocable sessions', () => {
  it('signing out kills the token immediately, although the JWT itself is still valid', async () => {
    const u = await user();
    expect((await call(u.token, '/api/me')).status).toBe(200);
    expect((await call(u.token, '/api/auth/logout', 'POST')).status).toBe(200);
    expect(verifyJwt(u.token)).not.toBeNull(); // signature + expiry still fine
    expect((await call(u.token, '/api/me')).status).toBe(401);
  });

  it('one device can sign the others out and stays signed in', async () => {
    const u = await user();
    const phone = await createSession(u, 'Phone');
    const list = (await (await call(u.token, '/api/sessions')).json()) as { sessions: { id: string; user_agent: string; current: boolean }[] };
    expect(list.sessions).toHaveLength(2);
    expect(list.sessions.filter((s) => s.current)).toHaveLength(1);
    expect(await (await call(u.token, '/api/sessions', 'DELETE')).json()).toEqual({ revoked: 1 });
    expect((await call(phone, '/api/me')).status).toBe(401);
    expect((await call(u.token, '/api/me')).status).toBe(200);
  });

  it("another user's session can be neither seen nor revoked", async () => {
    const a = await user();
    const b = await user();
    const bSession = verifyJwt(b.token)!.jti;
    const seen = (await (await call(a.token, '/api/sessions')).json()) as { sessions: { id: string }[] };
    expect(seen.sessions.map((s) => s.id)).not.toContain(bSession);
    expect((await call(a.token, `/api/sessions/${bSession}`, 'DELETE')).status).toBe(404);
    expect((await call(b.token, '/api/me')).status).toBe(200);
  });

  it('the app role can not mint, extend or move a session', async () => {
    const u = await user();
    await expect(
      withUser(u.id, (db) => db.query(`INSERT INTO auth_sessions (user_id, expires_at) VALUES ($1, now() + interval '1 day')`, [u.id])),
    ).rejects.toThrow(/permission denied/);
    await expect(
      withUser(u.id, (db) => db.query(`UPDATE auth_sessions SET expires_at = now() + interval '1 year'`)),
    ).rejects.toThrow(/permission denied/);
  });

  it('refuses a session used with a different user id, an unknown session, and a token with no jti', async () => {
    const a = await user();
    const b = await user();
    const jti = verifyJwt(b.token)!.jti;
    for (const t of [
      signJwt({ sub: a.id, email: a.email, jti }),
      signJwt({ sub: a.id, email: a.email, jti: '00000000-0000-4000-8000-000000000000' }),
      signJwt({ sub: a.id, email: a.email } as Parameters<typeof signJwt>[0]),
    ]) {
      expect((await call(t, '/api/me')).status).toBe(401);
    }
  });
});

describe('scheduled cleanup', () => {
  it('removes expired guests and sessions, and only those', async () => {
    const mk = async (email: string, days: number) => {
      const { rows } = await adminPool.query<{ id: string }>(
        `INSERT INTO profiles (email, password_hash, display_name, created_at)
         VALUES ($1,'x','G', now() - make_interval(days => $2)) RETURNING id`,
        [email, days],
      );
      users.push(rows[0]!.id);
      return rows[0]!.id;
    };
    const tag = Date.now().toString(36);
    const oldGuest = await mk(`old-${tag}@${GUEST_EMAIL_DOMAIN}`, 4);
    const newGuest = await mk(`new-${tag}@${GUEST_EMAIL_DOMAIN}`, 1);
    const oldReal = await mk(`old-${tag}@studybuddy.test`, 400);
    const live = verifyJwt(await createSession({ id: oldReal, email: 'x' }))!.jti;
    const dead = verifyJwt(await createSession({ id: oldReal, email: 'x' }))!.jti;
    await adminPool.query(`UPDATE auth_sessions SET expires_at = now() - interval '1 minute' WHERE id = $1`, [dead]);

    await cleanupExpired();

    const left = await adminPool.query('SELECT id FROM profiles WHERE id = ANY($1)', [[oldGuest, newGuest, oldReal]]);
    expect(left.rows.map((r) => r.id).sort()).toEqual([newGuest, oldReal].sort());
    const sess = await adminPool.query('SELECT id FROM auth_sessions WHERE id = ANY($1)', [[live, dead]]);
    expect(sess.rows.map((r) => r.id)).toEqual([live]);
  });

  it('runs again on a schedule without a restart', async () => {
    const logs: string[] = [];
    const stop = startMaintenance((m) => logs.push(m), 50);
    try {
      await new Promise((r) => setTimeout(r, 20)); // let the immediate run pass
      const { rows } = await adminPool.query<{ id: string }>(
        `INSERT INTO profiles (email, password_hash, display_name, created_at)
         VALUES ($1,'x','G', now() - interval '9 days') RETURNING id`,
        [`sched-${Date.now()}@${GUEST_EMAIL_DOMAIN}`],
      );
      users.push(rows[0]!.id);
      await expect
        .poll(async () => (await adminPool.query('SELECT 1 FROM profiles WHERE id = $1', [rows[0]!.id])).rowCount, { timeout: 3000 })
        .toBe(0);
    } finally {
      stop();
    }
  });

  it('nobody can sign up with an address the guest cleanup would delete', async () => {
    const res = await app.request('/api/auth/signup', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: `Real@${GUEST_EMAIL_DOMAIN.toUpperCase()}`, password: 'password1', display_name: 'Real' }),
    });
    expect(res.status).toBe(400);
  });
});
