"""Test-only PostgreSQL notification fixture, no application, real users or mail.

Requires a newly created, loopback-only CI DB with pg_stat_statements preloaded.
Accepts the actual candidate migration through --migration. This checks the
migration and a synthetic blocked-listener consumer, not the app's dispatcher.
"""
import argparse
import json
import math
import os
from pathlib import Path
import statistics
import time
import uuid
from datetime import datetime, timedelta, timezone

CHANNEL = 'smartcourse_job_event_v1'
POLICY = 'security_job_alert_policy'


def p95(values):
    assert values
    return sorted(values)[math.ceil(len(values) * .95) - 1]


def run():
    import psycopg
    from psycopg.conninfo import conninfo_to_dict

    parser = argparse.ArgumentParser()
    parser.add_argument('--migration', required=True, type=Path)
    parser.add_argument('--idle-seconds', type=int, default=125)
    args = parser.parse_args()
    assert 121 <= args.idle_seconds <= 180, 'real idle covers two old 60s windows'
    dsn = os.environ['SC_FAILED_JOB_FIXTURE_DSN']
    parts = conninfo_to_dict(dsn)
    # Refuse every database except the explicitly named fresh loopback fixture.
    assert parts.get('host') == '127.0.0.1' and not parts.get('hostaddr')
    assert parts.get('dbname') == 'sc_failed_job_fixture'
    assert parts.get('user') == 'sc_fixture'
    assert parts.get('port', '').isdigit()
    migration = args.migration.read_text(encoding='utf-8')
    assert migration.strip().startswith('-- Notify only')
    assert 'smartcourse_failed_job_alert_events' in migration

    def connect():
        return psycopg.connect(dsn, autocommit=True, connect_timeout=5)

    with connect() as writer, connect() as observer:
        db, user = observer.execute('SELECT current_database(),current_user').fetchone()
        assert (db, user) == ('sc_failed_job_fixture', 'sc_fixture')
        assert 'pg_stat_statements' in observer.execute('SHOW shared_preload_libraries').fetchone()[0]
        tables = observer.execute("SELECT count(*) FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE'").fetchone()[0]
        assert tables == 0, 'fixture requires a fresh empty database; never overwrite it'
        writer.execute('CREATE EXTENSION IF NOT EXISTS pg_stat_statements')
        writer.execute('CREATE TABLE public.jobs(id uuid PRIMARY KEY,status text NOT NULL,updated_at timestamptz NOT NULL)')
        writer.execute('CREATE TABLE public.jobs_baseline(LIKE public.jobs INCLUDING ALL)')
        writer.execute('CREATE TABLE public.system_settings(key text PRIMARY KEY,value jsonb NOT NULL)')
        # Deliberately only a test adapter. No application identities or routing.
        writer.execute("""CREATE FUNCTION public.smartcourse_signal_scope(scope text, object_id uuid) RETURNS void LANGUAGE sql AS $$ SELECT pg_notify('smartcourse_job_event_v1',scope||':'||object_id::text) $$""")
        writer.execute(migration, prepare=False)
        cursor = datetime.now(timezone.utc) - timedelta(minutes=10)
        def listen():
            c = connect()
            c.execute('LISTEN ' + CHANNEL)
            return c
        def events(c, timeout, stop=50):
            return [n.payload for n in c.notifies(timeout=timeout, stop_after=stop)]
        def failure(j):
            return 'security_job_failed:' + str(j)
        def insert(conn, j, status='failed', when=None):
            conn.execute('INSERT INTO public.jobs (id,status,updated_at) VALUES (%s,%s,%s)', (j,status,when or datetime.now(timezone.utc)))
        def compensate(conn):
            return [r[0] for r in conn.execute('SELECT id FROM public.jobs WHERE status = %s AND updated_at >= %s ORDER BY id', ('failed',cursor)).fetchall()]
        def pgstat(pattern):
            observer.execute('SELECT pg_stat_clear_snapshot()')
            x=observer.execute("""SELECT coalesce(sum(calls),0),coalesce(sum(total_exec_time),0),coalesce(sum(wal_bytes),0) FROM pg_stat_statements WHERE dbid=(SELECT oid FROM pg_database WHERE datname=current_database()) AND query ILIKE %s""", (pattern,)).fetchone()
            return int(x[0]), float(x[1]), int(x[2])
        report={}
        with listen() as listener:
            rolled=uuid.uuid4()
            with writer.transaction(force_rollback=True):
                insert(writer,rolled)
                assert events(listener,.2)==[], 'not visible until commit'
            assert events(listener,.2)==[], 'rolled-back event not delivered'
            assert rolled not in compensate(observer)
            good=uuid.uuid4()
            with writer.transaction():
                insert(writer,good)
                assert events(listener,.2)==[]
            assert events(listener,2,1)==[failure(good)]
            assert events(listener,.2)==[]
            writer.execute('UPDATE public.jobs SET updated_at=updated_at WHERE id=%s',(good,))
            assert events(listener,.2)==[], 'unchanged row does not notify'
            other=uuid.uuid4();insert(writer,other,'completed')
            assert events(listener,.2)==[], 'ordinary completed job does not notify'
            writer.execute('UPDATE public.jobs SET status=%s WHERE id=%s',('failed',other))
            assert events(listener,2,1)==[failure(other)]
            assert events(listener,.2)==[]
            writer.execute("INSERT INTO public.system_settings VALUES ('security', '{\"alerts_enabled\":false}')")
            assert events(listener,.2)==[]
            writer.execute("UPDATE public.system_settings SET value='{\"alerts_enabled\":true}' WHERE key='security'")
            assert events(listener,2,1)==[POLICY]
            assert events(listener,.2)==[]
            # Notifications are transaction-level; identical payloads coalesce.
            dup=uuid.uuid4()
            with writer.transaction():
                insert(writer,dup)
                writer.execute("UPDATE public.jobs SET updated_at=updated_at+interval '1 second' WHERE id=%s",(dup,))
            assert events(listener,2,1)==[failure(dup)]
            assert events(listener,.2)==[]
            report['commit_rollback_duplicate_policy']='PASS'
        missed=uuid.uuid4();insert(writer,missed)
        with listen() as reconnected:
            assert events(reconnected,.2)==[], 'LISTEN is not a durable replay channel'
            assert missed in compensate(reconnected), 'one synthetic reconnect reconciliation sees committed row'
            # A new normal event still arrives after the compensation step.
            latest=uuid.uuid4();insert(writer,latest)
            assert events(reconnected,2,1)==[failure(latest)]
            now=time.monotonic();assert events(reconnected,1.5)==[]
            elapsed=time.monotonic()-now
            assert 1.25 <= elapsed < 8.0, elapsed
            pattern='SELECT id FROM public.jobs WHERE status = % ORDER BY id%'
            before=pgstat(pattern);assert before[0]>=2,before
            now=time.monotonic();assert events(reconnected,args.idle_seconds)==[]
            idle=time.monotonic()-now;after=pgstat(pattern)
            assert idle>=args.idle_seconds-.25 and after[0]==before[0],(idle,before,after)
            report['synthetic_reconnect_and_idle']={'deadline_seconds':elapsed,'idle_seconds':idle,'compensation_calls_before':before[0],'compensation_calls_after':after[0]}
        # Synthetic table write cost, not app end-to-end performance. Compare
        # equivalent small-row writes, ABBA order, explicit transactions.
        patterns={'baseline':'INSERT INTO public.jobs_baseline (id,status,updated_at) VALUES%', 'trigger':'INSERT INTO public.jobs (id,status,updated_at) VALUES%'}
        stats_before={arm:pgstat(pattern) for arm,pattern in patterns.items()}
        costs={'baseline':[],'trigger':[]}
        for arm in ('baseline','trigger','trigger','baseline'):
            table='jobs_baseline' if arm=='baseline' else 'jobs'
            for i in range(100):
                t0=time.perf_counter()
                with writer.transaction():
                    writer.execute(f'INSERT INTO public.{table} (id,status,updated_at) VALUES (%s,%s,%s)',(uuid.uuid4(),'failed' if i%4==0 else 'completed',datetime.now(timezone.utc)))
                costs[arm].append((time.perf_counter()-t0)*1000)
        stats_after={arm:pgstat(pattern) for arm,pattern in patterns.items()}
        report['write_cost']={}
        for arm in costs:
            before,after=stats_before[arm],stats_after[arm]
            delta=[after[k]-before[k] for k in range(3)]
            assert delta[0]==200, (arm,delta)
            report['write_cost'][arm]={'n':len(costs[arm]),'p50_ms':statistics.median(costs[arm]),'p95_ms':p95(costs[arm]),'pgstat_calls':delta[0],'pgstat_exec_ms':delta[1],'pgstat_wal_bytes':delta[2]}
        report['scope']='fresh fixture DB: actual candidate triggers + synthetic scope adapter/listener; no app dispatcher, real users, mail or judge. No production performance claim.'
        print(json.dumps(report,ensure_ascii=False,indent=2))


if __name__ == '__main__':
    run()