-- Where each concept sits in the memory landscape.
--
-- Shared course content, like concepts: worked out by the server from the module's own notes, never from
-- anyone's answers, so there is no user_id. Stored rather than recomputed so that adding a week of notes
-- places the new concepts without moving the ones a student already knows their way around.
--
-- Keyed by dedupe_key, not concept id: re-importing a question bank deletes and recreates concepts, and the
-- place should survive that.
CREATE TABLE concept_places (
  module_id  uuid NOT NULL REFERENCES modules(id) ON DELETE CASCADE,
  dedupe_key text NOT NULL,
  x          real NOT NULL,
  y          real NOT NULL,
  placed_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (module_id, dedupe_key)
);
GRANT SELECT ON concept_places TO studybuddy_app;
ALTER TABLE concept_places ENABLE ROW LEVEL SECURITY;
CREATE POLICY content_read_all ON concept_places FOR SELECT USING (true);
