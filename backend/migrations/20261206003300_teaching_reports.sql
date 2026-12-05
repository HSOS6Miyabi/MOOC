CREATE TABLE teaching_report_schedules (
    id uuid PRIMARY KEY,
    name text NOT NULL CHECK(char_length(name) BETWEEN 1 AND 200),
    period text NOT NULL CHECK(period IN ('weekly','monthly','semester')),
    class_id uuid REFERENCES classes(id) ON DELETE CASCADE,
    time_zone text NOT NULL,
    next_start date NOT NULL,
    next_end date NOT NULL CHECK(next_end>next_start),
    enabled boolean NOT NULL DEFAULT true,
    created_by uuid NOT NULL REFERENCES users(id),
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX teaching_report_due ON teaching_report_schedules(next_end) WHERE enabled;
CREATE TABLE teaching_reports (
    id uuid PRIMARY KEY,
    schedule_id uuid REFERENCES teaching_report_schedules(id) ON DELETE SET NULL,
    name text NOT NULL,
    period text NOT NULL CHECK(period IN ('weekly','monthly','semester','custom')),
    class_id uuid REFERENCES classes(id) ON DELETE SET NULL,
    time_zone text NOT NULL,
    starts_on date NOT NULL,
    ends_on date NOT NULL CHECK(ends_on>starts_on),
    payload jsonb NOT NULL,
    generated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE(schedule_id,starts_on,ends_on)
);
CREATE INDEX teaching_reports_created ON teaching_reports(generated_at DESC,id);
CREATE INDEX teaching_reports_schedule ON teaching_reports(schedule_id,ends_on DESC);
