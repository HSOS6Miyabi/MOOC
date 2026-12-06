ALTER TABLE ai_model_usage
    ADD COLUMN request_group uuid,
    ADD COLUMN retry_of uuid REFERENCES ai_model_usage(id) ON DELETE SET NULL,
    ADD COLUMN job_id uuid,
    ADD COLUMN job_lease uuid,
    ADD COLUMN job_attempt integer,
    ADD COLUMN error_code text,
    ADD COLUMN upstream_status integer CHECK (upstream_status BETWEEN 100 AND 599);

CREATE INDEX ai_model_usage_group ON ai_model_usage(request_group,created_at,id);
CREATE INDEX ai_model_usage_job ON ai_model_usage(job_id,created_at,id);
CREATE INDEX ai_model_usage_status_time ON ai_model_usage(status,created_at DESC,id);
