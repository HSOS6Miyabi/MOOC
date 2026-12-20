"""Run transactional worker wake trigger fixtures in a new disposable loopback PostgreSQL."""
import argparse
import json
import os
from pathlib import Path
import queue
import re
import socket
import subprocess
import tempfile
import threading
import time

MIGRATION = Path(__file__).resolve().parents[1] / 'migrations/20261220000600_worker_wake_events.sql'
JOB = 'bbc7b83a-86dd-4d78-b99c-4c6ab1367599'
LEASE = '37a7c105-167c-460a-b29c-97d1f9ad70db'
CHANNEL = 'smartcourse_work_ready_v1'
FIXTURE = """
CREATE TABLE jobs (id uuid PRIMARY KEY,status text,lease_id uuid,locked_at timestamptz,
 available_at timestamptz,priority integer,kind text,payload jsonb,created_at timestamptz,
 heartbeat_at timestamptz,progress integer, error text, tries integer DEFAULT 0, updated_at timestamptz);
CREATE TABLE attempts (id uuid, status text, deadline timestamptz, auto_submit_retry_at timestamptz, questions jsonb);
CREATE TABLE assessments (id uuid, questions jsonb, revision integer, deleted boolean, purged_at timestamptz);
CREATE TABLE job_scheduling (kind text, paused boolean);
CREATE TABLE scheduled_tasks (task_key text, enabled boolean, run_requested boolean,
 next_run_at timestamptz, last_status text);
CREATE TABLE system_settings (key text,value jsonb);
CREATE TABLE ai_model_assignments (feature text,provider_id uuid);
CREATE TABLE ai_model_providers (id uuid,enabled boolean,base_url text,model text,api_key text);
"""

def postgres(bin_dir):
    with tempfile.TemporaryDirectory(prefix='sc_worker_wake_pg_') as root:
        directory=Path(root)
        def bin(name):
            return bin_dir/(name+('.exe' if os.name=='nt' else ''))
        pg_ctl=bin('pg_ctl')
        data=directory/'data'
        with socket.socket() as choice:
            choice.bind(('127.0.0.1',0))
            port=choice.getsockname()[1]
        subprocess.run([bin('initdb'),'--auth=trust','--username=sc_worker_fixture','--no-locale','--encoding=UTF8',
                        '-D',data],check=True,capture_output=True,timeout=35)
        subprocess.run([pg_ctl,'start','-w','-t','20','-D',data,'-l',directory/'postgres.log',
                        '-o',f'-h 127.0.0.1 -p {port} -c max_connections=10'],check=True,
                       stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=26)
        args=[bin('psql'),'-X','-h','127.0.0.1','-p',str(port),'-U','sc_worker_fixture','-d','postgres',
              '-v','ON_ERROR_STOP=1','-A','-t','-q']
        def sql(body):
            result=subprocess.run([*args,'-c',body],text=True,capture_output=True,timeout=12)
            assert result.returncode==0, result.stderr
            return result.stdout
        listener=None
        try:
            sql(FIXTURE+MIGRATION.read_text(encoding='utf-8'))
            listener=subprocess.Popen(args,text=True,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,
                                      bufsize=1)
            output=queue.Queue()
            def collect():
                for line in listener.stdout: output.put(line.strip())
            reader=threading.Thread(target=collect,daemon=True)
            reader.start()
            def listen(command, stop):
                listener.stdin.write(command+'\n\\echo '+stop+'\n')
                listener.stdin.flush()
                lines=[]
                while (line:=output.get(timeout=7))!=stop:lines.append(line)
                return [m[1] for v in lines if (m:=re.search(r'with payload "([^"]*)"',v))]
            assert listen(f'LISTEN {CHANNEL};','LISTENED')==[]
            def step(label, statements, expected):
                sql(statements)
                found=listen('SELECT 1;', 'FLUSH_'+label)
                assert sorted(found)==sorted(expected),(label,found,expected)
                print('PASS',label,found,flush=True)
            step('rollback',f"BEGIN; INSERT INTO jobs(id,status) VALUES('{JOB}','queued'); ROLLBACK;",[])
            step('initial_queue',f"INSERT INTO jobs(id,status,available_at,priority,kind,payload,created_at) VALUES('{JOB}','queued',now(),0,'video','{{}}',now());",['queue'])
            step('queued_mutations_dedup',f"BEGIN; UPDATE jobs SET priority=5 WHERE id='{JOB}'; UPDATE jobs SET available_at=now()+interval '2 seconds' WHERE id='{JOB}'; COMMIT;",['queue'])
            step('running_sets_deadline',f"UPDATE jobs SET status='running',lease_id='{LEASE}',locked_at=now() WHERE id='{JOB}';",['lease'])
            step('heartbeat_progress_quiet',f"UPDATE jobs SET heartbeat_at=now(),progress=1 WHERE id='{JOB}';",[])
            step('identical_state_quiet',f"UPDATE jobs SET status='running' WHERE id='{JOB}';",[])
            step('release_target',f"UPDATE jobs SET status='completed' WHERE id='{JOB}';",[f'retire:{JOB}:{LEASE}'])
            step('delete_finished_quiet',f"DELETE FROM jobs WHERE id='{JOB}';",[])
            step('exam_deadline',f"INSERT INTO attempts(id,status,deadline,auto_submit_retry_at) VALUES('{JOB}','working',now()+interval '1 day',NULL);",['exam'])
            step('exam_retry',f"UPDATE attempts SET auto_submit_retry_at=now()+interval '2 days' WHERE id='{JOB}';",['exam'])
            step('exam_no_change',f"UPDATE attempts SET status='working' WHERE id='{JOB}';",[])
            step('exam_removed',f"DELETE FROM attempts WHERE id='{JOB}';",['exam'])
            step('unpause',"BEGIN; INSERT INTO job_scheduling VALUES('*',true); UPDATE job_scheduling SET paused=false; COMMIT;",['queue'])
            step('scheduled',"INSERT INTO scheduled_tasks VALUES('expired_uploads',true,true,now(),'never');",['scheduled:expired_uploads'])
            step('unrelated_schedule_quiet',"INSERT INTO scheduled_tasks VALUES('security_maintenance',true,true,now(),'never');",[])
            step('settings',"INSERT INTO system_settings VALUES ('runtime','{}'),('unrelated','{}');",['settings'])
            step('irrelevant_setting_quiet',"UPDATE system_settings SET value=jsonb_build_object('SITE_LOGO','fixture') WHERE key='runtime';",[])
            step('capacity_setting_wakes',"UPDATE system_settings SET value=jsonb_build_object('WORKER_CONCURRENCY',4) WHERE key='runtime';",['settings'])
            step('quality_eligibility',f"INSERT INTO ai_model_assignments VALUES('quality','{JOB}');",['settings'])

            # Drive the actual Rust SQL's selection and claim with controlled
            # PostgreSQL row-lock contention; no notification on rollback.
            source=(MIGRATION.parents[1]/'src/worker.rs').read_text(encoding='utf-8')
            template=re.search(r'const ELIGIBLE_CLAIM: &str = r#"(.*?)"#;',source,re.S)[1]
            selection=template.replace("{ROLE_SCOPE}","TRUE")
            judge_scope=re.search(r'const JUDGE_CLAIM_SCOPE: &str =\s*"([^"]+)";',source)[1]
            update=re.search(r'let claim_sql = format!\(\s*"([^"]+)"\s*\)',source,re.S)[1]
            waiting=re.search(r'const CLAIM_ROW_WAIT: &str = "([^"]+)";',source)[1]
            cutoff_statement=re.search(r'const CLAIM_CUTOFF: &str = "([^"]+)";',source)[1]
            due_statement=re.search(r'const NEXT_QUEUE_DUE: &str = r#"(.*?)"#;',source,re.S)[1]
            types='uuid,jsonb,bool,bool,bool,bool,jsonb,bool,bigint,bigint,bigint,bigint,bigint,bigint'
            values=f"""'{LEASE}','["libvpx-vp9"]',true,true,true,false,'[]',false,10,10,10,10,10,10"""
            def choose(statement):
                return sql(f"BEGIN; SELECT pg_advisory_xact_lock(1935897187,1); PREPARE pick({types}) AS {statement}; EXECUTE pick({values}); COMMIT;").strip()
            step('insert_sole_delayed_owner',f"INSERT INTO jobs(id,status,available_at,priority,kind,payload,created_at) VALUES('{JOB}','queued',now(),0,'video','{{}}',now());",['queue'])
            locker=subprocess.Popen(args,text=True,stdin=subprocess.PIPE,stdout=subprocess.PIPE,
                                   stderr=subprocess.STDOUT,bufsize=1)
            waiter=None
            try:
                locker.stdin.write(f"BEGIN; SELECT id FROM jobs WHERE id='{JOB}' FOR UPDATE;\n")
                locker.stdin.flush()
                assert locker.stdout.readline().strip()==JOB,"fixture row was not locked"
                assert not choose(update.replace("{eligible_claim}",selection)), "SKIP LOCKED claimed a held row"
                assert choose(selection+" LIMIT 1")==JOB, "lock-free eligibility cannot identify held sole job"
                env=dict(os.environ,PGAPPNAME="sc_worker_fixture_row_wait")
                statement=waiting.replace("$1",f"'{JOB}'")
                waiter=subprocess.Popen([*args,'-c',"BEGIN; SET LOCAL lock_timeout='20s'; "+statement+"; ROLLBACK;"],
                                       text=True,stdout=subprocess.PIPE,stderr=subprocess.PIPE,env=env)
                expires=time.monotonic()+4
                while time.monotonic()<expires:
                    if sql("SELECT count(*) FROM pg_stat_activity WHERE application_name='sc_worker_fixture_row_wait' AND wait_event_type='Lock';").strip()=="1":
                        break
                    time.sleep(.025)
                else:
                    raise AssertionError("the targeted waiter did not block on the held row")
                assert sql("SELECT pg_try_advisory_xact_lock(1935897187,1);").strip()=="t","waiter took the global advisory lock"
                locker.stdin.write("ROLLBACK;\n\\echo release-no-row-mutation\n")
                locker.stdin.flush()
                assert locker.stdout.readline().strip()=="release-no-row-mutation"
                payload,errors=waiter.communicate(timeout=5)
                assert waiter.returncode==0 and payload.strip()==JOB,errors
                assert listen('SELECT 1;','ROLLBACK_NO_NOTIFY')==[], "rollback should not send an artificial notification"
                assert choose(update.replace("{eligible_claim}",selection))==JOB+"|video|{}", "the one fresh claim did not take the released job"
                assert listen('SELECT 1;','REFRESH_ONE_CLAIM')==['lease']
                print('PASS sole SKIP LOCKED job wakes after a read-only rollback and is claimed once',flush=True)
            finally:
                for proc in (locker,waiter):
                    if proc is not None and proc.poll() is None:
                        proc.terminate()
                        proc.communicate(timeout=5)
            # Advance the database clock across available_at after the initial
            # atomic claim. Use exact production SQL and the emitted cutoff.
            claim_sql=update.replace("{eligible_claim}",selection)
            def timed_claim_with(bound_values):
                lines=sql(f"BEGIN; {cutoff_statement}; PREPARE pick({types}) AS {claim_sql}; "
                          f"EXECUTE pick({bound_values}); COMMIT;").splitlines()
                return lines[0],lines[1:]
            def timed_claim():
                return timed_claim_with(values)
            def seconds_until(cutoff):
                value=sql("PREPARE due(bool,bool,timestamptz) AS "
                          f"{due_statement}; EXECUTE due(true,false,'{cutoff}');").strip()
                return float(value) if value else None
            def insert_after(job,seconds):
                return (f"INSERT INTO jobs(id,status,available_at,priority,kind,payload,created_at) "
                        f"VALUES('{job}','queued',now()+interval '{seconds} seconds',0,'video','{{}}',now());")
            step('fixture_retires_previous_owner',f"DELETE FROM jobs WHERE id='{JOB}';",[f'retire:{JOB}:{LEASE}'])
            step('insert_future_scheduled_only',insert_after(JOB,30),['queue'])
            cutoff,rows=timed_claim()
            assert not rows
            assert 0 < seconds_until(cutoff) <= 30, "a strictly future job must preserve its wake time"
            step('remove_future_fixture',f"DELETE FROM jobs WHERE id='{JOB}';",['queue'])
            step('insert_about_to_be_due',insert_after(JOB,2),['queue'])
            cutoff,rows=timed_claim()
            assert not rows, "begin the claim before available_at"
            sql(f"SELECT pg_sleep(GREATEST(0, EXTRACT(EPOCH FROM ((SELECT available_at FROM jobs "
                f"WHERE id='{JOB}')-clock_timestamp())))+0.05);")
            assert listen('SELECT 1;','CLOCK_NO_NOTIFY')==[], "time passage never generates a notification"
            assert sql("SELECT count(*) FROM jobs WHERE status='queued' AND available_at>now();").strip()=="0", \
                "fixture must reproduce the old deadline query losing the only job"
            assert seconds_until(cutoff)<0, "the saved cutoff must rearm the timer immediately"
            after,rows=timed_claim()
            assert rows==[JOB+"|video|{}"] and seconds_until(after) is None
            assert listen('SELECT 1;','CLOCK_ONE_CLAIM')==['lease']
            print('PASS delayed job crossing the claim/deadline boundary arms exactly one fresh claim',flush=True)

            # When another process saturates the global video cap, being due
            # cannot lead to permanent timer waking. Releasing that exact
            # running lease commits the real notification and permits a claim.
            queued='9cd07c78-37f1-45f0-adb3-ed1167d23b64'
            step('insert_over_video_cap',insert_after(queued,0),['queue'])
            capped=f"""'{LEASE}','["libvpx-vp9"]',true,true,true,false,'[]',false,1,10,10,10,10,10"""
            before,rows=timed_claim_with(capped)
            assert not rows and seconds_until(before) is None
            assert listen('SELECT 1;','CAP_IDLE')==[]
            step('video_slot_release',f"UPDATE jobs SET status='completed' WHERE id='{JOB}';",[f'retire:{JOB}:{LEASE}'])
            assert timed_claim_with(capped)[1]==[queued+"|video|{}"]
            assert listen('SELECT 1;','CAP_ONE_CLAIM')==['lease']
            print('PASS capacity-blocked due row parks and claims once on committed slot release',flush=True)
            # A generic prepared plan must use the dedicated priority index
            # rather than scan older media work under the global claim lock.
            # Seed only synthetic IDs, and avoid wall-clock timing assertions.
            sql("""TRUNCATE jobs;
                CREATE INDEX jobs_dispatch_priority ON jobs(priority DESC,created_at,id) WHERE status='queued';
                INSERT INTO jobs (id,status,kind,priority,created_at,available_at,payload)
                SELECT md5('dispatch-media:'||i)::uuid,'queued','document',0,
                    now()-interval '1 day',now()-interval '1 day','{}'
                FROM generate_series(1,12000) i;
                INSERT INTO jobs (id,status,kind,priority,created_at,available_at,payload)
                VALUES ('e628fb27-d9ff-45bf-80dd-bdc1a3d2a3b1','queued','judge',0,
                   now(),now(),'{"judge_runtimes":["java:25"]}');""")
            sql((MIGRATION.parent/'20261220203700_judge_dispatch_priority.sql').read_text(encoding='utf-8'))
            sql("ANALYZE jobs")
            judge_values=f"""'{LEASE}','[]',false,false,false,true,'["java:25"]',false,10,10,10,10,10,10"""
            judge_selection=template.replace("{ROLE_SCOPE}",judge_scope)
            def judge_query(select, prefix=""):
                return sql("SET plan_cache_mode=force_generic_plan; "
                           f"PREPARE judge_pick({types}) AS {select} LIMIT 1; "
                           f"{prefix}EXECUTE judge_pick({judge_values});")
            expected="e628fb27-d9ff-45bf-80dd-bdc1a3d2a3b1"
            assert judge_query(judge_selection).strip()==judge_query(selection).strip()==expected
            judge_plan=json.loads(judge_query(judge_selection,"EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) "))[0]["Plan"]
            def nodes(plan):
                yield plan
                for child in plan.get("Plans",[]):
                    yield from nodes(child)
            assert any(n.get("Index Name")=="jobs_judge_dispatch_priority" for n in nodes(judge_plan)), judge_plan
            print('PASS dedicated judge generic plan claims same row via role-scoped priority index',flush=True)
        finally:
            if listener is not None:
                listener.terminate()
                listener.communicate(timeout=5)
            subprocess.run([pg_ctl,'stop','-m','fast','-w','-t','10','-D',data],check=True,capture_output=True,timeout=16)

if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('postgres_bin',type=Path)
    postgres(parser.parse_args().postgres_bin)
