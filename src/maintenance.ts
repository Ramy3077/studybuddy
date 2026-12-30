import { adminPool } from './db/pool.js';

export const GUEST_EMAIL_DOMAIN = 'guest.studybuddy.invalid';
export const GUEST_MAX_AGE_DAYS = 3;
const EVERY_MS = 60 * 60_000;

/**
 * Delete expired guest accounts (their progress, exams and sessions cascade)
 * and expired sessions. Plain idempotent deletes, so several instances running
 * it at the same time is harmless and no lock or job queue is needed.
 */
export async function cleanupExpired(): Promise<{ guests: number; sessions: number }> {
  const guests = await adminPool.query(
    `DELETE FROM profiles WHERE email LIKE $1 AND created_at < now() - make_interval(days => $2)`,
    [`%@${GUEST_EMAIL_DOMAIN}`, GUEST_MAX_AGE_DAYS],
  );
  const sessions = await adminPool.query('DELETE FROM auth_sessions WHERE expires_at <= now()');
  return { guests: guests.rowCount ?? 0, sessions: sessions.rowCount ?? 0 };
}

/** Run the cleanup now and then hourly for the life of the process. Returns a stop function. */
export function startMaintenance(log: (m: string) => void = console.log, everyMs = EVERY_MS): () => void {
  const run = () =>
    cleanupExpired()
      .then(({ guests, sessions }) => {
        if (guests || sessions) log(`cleanup: removed ${guests} expired guest(s), ${sessions} expired session(s)`);
      })
      // A failed sweep must never take the server down; the next one retries.
      .catch((e) => console.error('cleanup failed:', (e as Error).message));
  void run();
  const timer = setInterval(run, everyMs);
  timer.unref();
  return () => clearInterval(timer);
}
