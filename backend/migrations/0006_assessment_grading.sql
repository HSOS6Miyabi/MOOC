ALTER TABLE attempts ADD COLUMN grading_revision integer NOT NULL DEFAULT 1;
ALTER TABLE assessments ADD COLUMN deleted boolean NOT NULL DEFAULT false;
ALTER TABLE assessments ADD COLUMN revision integer NOT NULL DEFAULT 1;
ALTER TABLE attempts ADD COLUMN assessment_revision integer NOT NULL DEFAULT 1;
CREATE INDEX exam_attempt_deadlines ON attempts(deadline) WHERE status='working';
CREATE INDEX jobs_attempt ON jobs((payload->>'attempt_id')) WHERE kind IN ('judge','java_run','quality');
