-- Revocable sessions. Every JWT now names a row here (its `jti` claim) and the
-- auth middleware requires that row to exist, so deleting it ends the session
-- at once. There is no "revoked" flag to forget to check: no row, no access.
--
-- Rows are created by the server (owner role) at login. The app role can list
-- and delete its own rows and nothing else, so a client can never mint,
-- extend or resurrect a session.
CREATE TABLE auth_sessions (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  user_agent text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);
CREATE INDEX auth_sessions_user_idx ON auth_sessions (user_id);
CREATE INDEX auth_sessions_expiry_idx ON auth_sessions (expires_at);

GRANT SELECT, DELETE ON auth_sessions TO studybuddy_app;
ALTER TABLE auth_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE auth_sessions FORCE ROW LEVEL SECURITY;
CREATE POLICY sessions_select_own ON auth_sessions
  FOR SELECT USING (user_id = app_current_user_id());
CREATE POLICY sessions_delete_own ON auth_sessions
  FOR DELETE USING (user_id = app_current_user_id());

-- The lexical index checks per request whether a module's sources changed.
CREATE INDEX sources_module_idx ON sources (module_id);
