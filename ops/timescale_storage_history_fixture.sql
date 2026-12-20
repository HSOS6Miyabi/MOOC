\set ON_ERROR_STOP on
CREATE EXTENSION timescaledb;
CREATE TABLE storage_usage_history (
    day date NOT NULL,
    provider_key text NOT NULL,
    asset_count bigint NOT NULL,
    logical_bytes bigint NOT NULL,
    stored_bytes bigint NOT NULL,
    recycled_bytes bigint NOT NULL,
    PRIMARY KEY(day, provider_key)
);
CREATE TABLE storage_usage_current (
    provider_key text NOT NULL,
    asset_count bigint NOT NULL,
    logical_bytes bigint NOT NULL,
    stored_bytes bigint NOT NULL,
    recycled_bytes bigint NOT NULL
);
CREATE ROLE sc_chart_viewer;
GRANT SELECT ON storage_usage_history,storage_usage_current TO sc_chart_viewer;
INSERT INTO storage_usage_history VALUES
    ((now() AT TIME ZONE 'UTC')::date-120,'local',1,1,1,0),
    ((now() AT TIME ZONE 'UTC')::date-89,'local',4,4,4,1),
    ((now() AT TIME ZONE 'UTC')::date,'local',100,100,100,22),
    ((now() AT TIME ZONE 'UTC')::date,'s3',3,3,3,0);
INSERT INTO storage_usage_current VALUES ('local',5,5,5,1),('s3',3,3,3,0);
CREATE TABLE chart_before AS
SELECT to_jsonb(h) AS value FROM (
    SELECT * FROM storage_usage_history WHERE day>=((now() AT TIME ZONE 'UTC')::date-89) AND day<(now() AT TIME ZONE 'UTC')::date
    UNION ALL SELECT (now() AT TIME ZONE 'UTC')::date,* FROM storage_usage_current
) h ORDER BY day,provider_key;
CREATE TABLE storage_before AS SELECT * FROM storage_usage_history;

\ir timescale_storage_history.sql
\ir timescale_storage_history.sql

DO $fixture$
BEGIN
    IF (SELECT count(*) FROM timescaledb_information.hypertables WHERE hypertable_schema='public' AND hypertable_name='storage_usage_history')<>1 THEN
        RAISE EXCEPTION 'Expected storage history hypertable';
    END IF;
    IF EXISTS ((SELECT * FROM storage_usage_history EXCEPT ALL SELECT * FROM storage_before)
       UNION ALL (SELECT * FROM storage_before EXCEPT ALL SELECT * FROM storage_usage_history)) THEN
        RAISE EXCEPTION 'Historical data differs after conversion';
    END IF;
    IF NOT has_table_privilege('sc_chart_viewer','storage_usage_history','SELECT')
       OR has_table_privilege('sc_chart_viewer','storage_usage_history','INSERT') THEN
        RAISE EXCEPTION 'Existing ACL changed';
    END IF;
END
$fixture$;

SET TIME ZONE 'Pacific/Honolulu';
SET ROLE sc_chart_viewer;
SELECT to_jsonb(h) AS value FROM (
    SELECT * FROM storage_usage_history WHERE day>=((now() AT TIME ZONE 'UTC')::date-89) AND day<(now() AT TIME ZONE 'UTC')::date
    UNION ALL SELECT (now() AT TIME ZONE 'UTC')::date,* FROM storage_usage_current
) h ORDER BY day,provider_key;
RESET ROLE;

CREATE TABLE chart_after AS
SELECT to_jsonb(h) AS value FROM (
    SELECT * FROM storage_usage_history WHERE day>=((now() AT TIME ZONE 'UTC')::date-89) AND day<(now() AT TIME ZONE 'UTC')::date
    UNION ALL SELECT (now() AT TIME ZONE 'UTC')::date,* FROM storage_usage_current
) h ORDER BY day,provider_key;
DO $fixture$
BEGIN
    IF (SELECT count(*) FROM chart_after)<>3
       OR EXISTS ((SELECT * FROM chart_after EXCEPT ALL SELECT * FROM chart_before)
          UNION ALL (SELECT * FROM chart_before EXCEPT ALL SELECT * FROM chart_after)) THEN
        RAISE EXCEPTION 'Admin chart changed or duplicates a historic/current day';
    END IF;
END
$fixture$;

INSERT INTO storage_usage_history SELECT (now() AT TIME ZONE 'UTC')::date,* FROM storage_usage_current
ON CONFLICT(day,provider_key) DO UPDATE SET asset_count=EXCLUDED.asset_count,logical_bytes=EXCLUDED.logical_bytes,
stored_bytes=EXCLUDED.stored_bytes,recycled_bytes=EXCLUDED.recycled_bytes;

DO $fixture$
BEGIN
    IF (SELECT count(*) FROM storage_usage_history)<>4 OR
       (SELECT asset_count FROM storage_usage_history WHERE day=(now() AT TIME ZONE 'UTC')::date AND provider_key='local')<>5 THEN
        RAISE EXCEPTION 'Scheduled snapshot no longer upserts by day/provider';
    END IF;
    BEGIN
        INSERT INTO storage_usage_history SELECT * FROM storage_usage_history LIMIT 1;
        RAISE EXCEPTION 'Partitioned primary key did not reject a duplicate';
    EXCEPTION WHEN unique_violation THEN
        NULL;
    END;
END
$fixture$;
