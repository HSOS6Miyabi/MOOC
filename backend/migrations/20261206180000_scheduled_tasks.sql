CREATE TABLE scheduled_tasks (
    task_key text PRIMARY KEY,
    lock_id integer NOT NULL UNIQUE CHECK (lock_id > 0),
    scope text NOT NULL CHECK (scope IN ('media','api','worker','api_local')),
    manageable boolean NOT NULL,
    default_interval_seconds integer NOT NULL CHECK (default_interval_seconds BETWEEN 1 AND 86400),
    interval_seconds integer CHECK (interval_seconds BETWEEN 1 AND 86400),
    enabled boolean NOT NULL DEFAULT true,
    run_requested boolean NOT NULL DEFAULT false,
    next_run_at timestamptz NOT NULL DEFAULT now(),
    last_started_at timestamptz,
    last_finished_at timestamptz,
    last_success_at timestamptz,
    last_status text NOT NULL DEFAULT 'never' CHECK (last_status IN ('never','running','succeeded','failed')),
    run_count bigint NOT NULL DEFAULT 0,
    CHECK (manageable OR (enabled AND interval_seconds IS NULL AND NOT run_requested))
);

INSERT INTO scheduled_tasks(task_key,lock_id,scope,manageable,default_interval_seconds) VALUES
    ('storage_snapshot',1,'media',true,3600),
    ('storage_deduplication',2,'media',true,30),
    ('teaching_reports',3,'media',true,60),
    ('asset_retention',4,'media',true,60),
    ('expired_uploads',5,'media',true,60),
    ('storage_deletions',6,'media',true,15),
    ('learning_insights',7,'api',true,60),
    ('security_maintenance',8,'api',false,60),
    ('exam_submission',9,'worker',false,2),
    ('job_recovery',10,'worker',false,2),
    ('mail_delivery',11,'api',false,5),
    ('upload_workspaces',12,'api_local',false,15);

CREATE TABLE scheduled_task_runs (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    task_key text NOT NULL REFERENCES scheduled_tasks(task_key) ON DELETE CASCADE,
    started_at timestamptz NOT NULL,
    finished_at timestamptz NOT NULL,
    succeeded boolean NOT NULL
);
CREATE INDEX scheduled_task_runs_recent ON scheduled_task_runs(task_key,id DESC);
