-- SQLx runs this in one transaction. Convert at most the singleton seed row;
-- longer histories must be migrated explicitly outside application startup.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
SET LOCAL search_path = pg_catalog, public;

DO $cutover$
DECLARE
    extension_schema name;
    expected_table regclass;
    existing_dimensions integer;
    reachable_rows bigint;
BEGIN
    SELECT n.nspname INTO extension_schema
    FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace
    WHERE e.extname = 'timescaledb';
    IF extension_schema IS NULL THEN
        RAISE EXCEPTION 'TimescaleDB must be provisioned before storage history cutover';
    END IF;
    expected_table := to_regclass('public.storage_usage_history');
    IF expected_table IS NULL THEN
        RAISE EXCEPTION 'Run SmartCourse schema migrations before storage history cutover';
    END IF;
    LOCK TABLE public.storage_usage_history IN ACCESS EXCLUSIVE MODE;

    SELECT num_dimensions INTO existing_dimensions
    FROM timescaledb_information.hypertables
    WHERE hypertable_schema = 'public' AND hypertable_name = 'storage_usage_history';
    IF existing_dimensions IS NOT NULL THEN
        IF existing_dimensions <> 1 OR NOT EXISTS (
            SELECT 1 FROM timescaledb_information.dimensions
            WHERE hypertable_schema = 'public' AND hypertable_name = 'storage_usage_history'
              AND dimension_number = 1 AND column_name = 'day' AND column_type = 'date'::regtype
        ) THEN
            RAISE EXCEPTION 'Storage usage history already has an unexpected partition layout';
        END IF;
    ELSE
        -- Under the table lock, inspect at most two rows: the original
        -- schema migration seeds one daily local row on a default install.
        SELECT count(*) INTO reachable_rows FROM (
            SELECT 1 FROM public.storage_usage_history LIMIT 2
        ) AS bounded;
        IF reachable_rows > 1 THEN
            RAISE EXCEPTION 'Storage usage history has more than one row; stop writers and run ops/timescale_storage_history.sql before retrying SmartCourse migration';
        END IF;
        EXECUTE format(
            'SELECT %I.create_hypertable($1, %I.by_range($2, $3), migrate_data => $4, create_default_indexes => false)',
            extension_schema, extension_schema
        ) USING expected_table, 'day'::name, INTERVAL '30 days', reachable_rows = 1;
    END IF;
END
$cutover$;
