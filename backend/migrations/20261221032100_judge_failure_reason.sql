-- Known infrastructure failures from the judge worker (not student verdicts).
-- Do not infer or rewrite legacy failure messages.
ALTER TABLE public.jobs ADD COLUMN judge_failure_reason smallint;
ALTER TABLE public.jobs ADD CONSTRAINT jobs_judge_failure_reason_known
    CHECK (judge_failure_reason IN (1, 2, 3)) NOT VALID;

-- Owner-only operational projection; deliberately no stdout, stderr or payload.
CREATE VIEW public.judge_infrastructure_failures WITH (security_invoker = true) AS
SELECT id, kind, updated_at, CASE judge_failure_reason
    WHEN 1 THEN 'infrastructure_timeout'
    WHEN 2 THEN 'protocol_error'
    WHEN 3 THEN 'unsupported_runtime'
END AS failure_reason
FROM public.jobs
WHERE judge_failure_reason IS NOT NULL AND status = 'failed'
    AND kind IN ('judge', 'java_run', 'teacher_trial');
REVOKE ALL ON public.judge_infrastructure_failures FROM PUBLIC;
