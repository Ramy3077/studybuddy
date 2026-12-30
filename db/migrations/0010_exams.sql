-- Exam readiness and mock exams.

-- ===========================================================================
-- exam_plans: the student's own exam date, one per module.
-- ===========================================================================
-- A preference, not a score, so the app role may write it (own rows, and only
-- for a module the user is enrolled in).
CREATE TABLE exam_plans (
  user_id    uuid NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  module_id  uuid NOT NULL REFERENCES modules(id) ON DELETE CASCADE,
  exam_date  date NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, module_id)
);
GRANT SELECT, INSERT, UPDATE, DELETE ON exam_plans TO studybuddy_app;
ALTER TABLE exam_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE exam_plans FORCE ROW LEVEL SECURITY;
CREATE POLICY exam_plans_select_own ON exam_plans
  FOR SELECT USING (user_id = app_current_user_id());
CREATE POLICY exam_plans_insert_own ON exam_plans
  FOR INSERT WITH CHECK (
    user_id = app_current_user_id()
    AND EXISTS (SELECT 1 FROM module_enrollments e
                 WHERE e.user_id = app_current_user_id() AND e.module_id = exam_plans.module_id));
CREATE POLICY exam_plans_update_own ON exam_plans
  FOR UPDATE USING (user_id = app_current_user_id())
  WITH CHECK (user_id = app_current_user_id());
CREATE POLICY exam_plans_delete_own ON exam_plans
  FOR DELETE USING (user_id = app_current_user_id());

-- ===========================================================================
-- mock_exams / mock_exam_items: a timed paper and its answers.
-- ===========================================================================
-- Like attempts, these carry grades and a deadline, so the app role can only
-- read its own rows. The server writes them. is_correct stays NULL until the
-- paper is submitted, so reading an open paper reveals nothing.
CREATE TABLE mock_exams (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      uuid NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  module_id    uuid NOT NULL REFERENCES modules(id) ON DELETE CASCADE,
  started_at   timestamptz NOT NULL DEFAULT now(),
  deadline     timestamptz NOT NULL,
  submitted_at timestamptz,
  UNIQUE (id, user_id)
);
CREATE INDEX mock_exams_user_idx ON mock_exams (user_id, module_id, started_at DESC);
-- At most one open paper per user and module, even if Start is clicked twice.
CREATE UNIQUE INDEX mock_exams_one_open ON mock_exams (user_id, module_id) WHERE submitted_at IS NULL;

CREATE TABLE mock_exam_items (
  exam_id     uuid NOT NULL,
  user_id     uuid NOT NULL,
  position    int  NOT NULL,
  question_id uuid NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  answer      text NOT NULL DEFAULT '',
  is_correct  boolean,
  feedback    text NOT NULL DEFAULT '',
  PRIMARY KEY (exam_id, position),
  UNIQUE (exam_id, question_id),
  -- The composite key keeps an item's owner equal to its paper's owner.
  FOREIGN KEY (exam_id, user_id) REFERENCES mock_exams (id, user_id) ON DELETE CASCADE
);
CREATE INDEX mock_exam_items_question_idx ON mock_exam_items (question_id);

GRANT SELECT ON mock_exams, mock_exam_items TO studybuddy_app;
ALTER TABLE mock_exams ENABLE ROW LEVEL SECURITY;
ALTER TABLE mock_exams FORCE ROW LEVEL SECURITY;
ALTER TABLE mock_exam_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE mock_exam_items FORCE ROW LEVEL SECURITY;
CREATE POLICY mock_exams_select_own ON mock_exams
  FOR SELECT USING (user_id = app_current_user_id());
CREATE POLICY mock_items_select_own ON mock_exam_items
  FOR SELECT USING (user_id = app_current_user_id());
