-- Coarse app lifecycle only; no provider/test details and no backfill.
ALTER TABLE jobs ADD COLUMN judge_phase smallint;
ALTER TABLE jobs ADD CONSTRAINT jobs_judge_phase_check
    CHECK (judge_phase IS NULL OR (kind IN ('judge','java_run') AND judge_phase IN (1,2))) NOT VALID;
