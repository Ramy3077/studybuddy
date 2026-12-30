import { randomUUID } from 'node:crypto';
import { config } from '../config.js';
import { adminPool, withUser } from '../db/pool.js';
import { signJwt } from './jwt.js';

export interface SessionRow {
  id: string;
  user_agent: string;
  created_at: Date;
  expires_at: Date;
}

/** Start a session: store its row, then sign a token that names it (`jti`). */
export async function createSession(
  user: { id: string; email: string },
  userAgent = '',
  ttlSeconds = config.jwtTtlSeconds,
): Promise<string> {
  const id = randomUUID();
  await adminPool.query(
    `INSERT INTO auth_sessions (id, user_id, user_agent, expires_at)
     VALUES ($1,$2,$3, now() + make_interval(secs => $4))`,
    [id, user.id, userAgent.slice(0, 200), ttlSeconds],
  );
  return signJwt({ sub: user.id, email: user.email, jti: id }, ttlSeconds);
}

/** True while the session row exists and has not expired. Checked on every request. */
export async function isSessionLive(sessionId: string, userId: string): Promise<boolean> {
  const { rowCount } = await adminPool.query(
    'SELECT 1 FROM auth_sessions WHERE id = $1 AND user_id = $2 AND expires_at > now()',
    [sessionId, userId],
  );
  return rowCount === 1;
}

export async function listSessions(userId: string): Promise<SessionRow[]> {
  return withUser(userId, async (db) => {
    const { rows } = await db.query<SessionRow>(
      `SELECT id, user_agent, created_at, expires_at FROM auth_sessions
        WHERE expires_at > now() ORDER BY created_at DESC LIMIT 50`,
    );
    return rows;
  });
}

/** Revoke one session. RLS limits this to the caller's own rows. */
export async function revokeSession(userId: string, sessionId: string): Promise<boolean> {
  return withUser(userId, async (db) => {
    const r = await db.query('DELETE FROM auth_sessions WHERE id = $1', [sessionId]);
    return r.rowCount === 1;
  });
}

/** Sign out everywhere else. Returns how many sessions ended. */
export async function revokeOtherSessions(userId: string, keepId: string): Promise<number> {
  return withUser(userId, async (db) => {
    const r = await db.query('DELETE FROM auth_sessions WHERE id <> $1', [keepId]);
    return r.rowCount ?? 0;
  });
}
