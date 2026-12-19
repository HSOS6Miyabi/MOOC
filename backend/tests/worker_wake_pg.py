"""Run transactional worker wake trigger fixtures in a new disposable loopback PostgreSQL."""
import argparse
import os
from pathlib import Path
import queue
import re
import socket
import subprocess
import tempfile
import threading

MIGRATION = Path(__file__).resolve().parents[1] / 'migrations/20261220000600_worker_wake_events.sql'
JOB = 'bbc7b83a-86dd-4d78-b99c-4c6ab1367599'
LEASE = '37a7c105-167c-460a-b29c-97d1f9ad70db'
CHANNEL = 'smartcourse_work_ready_v1'
FIXTURE = """
CREATE TABLE jobs (id uuid PRIMARY KEY,status text,lease_id uuid,locked_at timestamptz,
 available_at timestamptz,priority integer,kind text,payload jsonb,created_at timestamptz,
 heartbeat_at timestamptz,progress integer);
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
        finally:
            if listener is not None:
                listener.terminate()
                listener.communicate(timeout=5)
            subprocess.run([pg_ctl,'stop','-m','fast','-w','-t','10','-D',data],check=True,capture_output=True,timeout=16)

if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('postgres_bin',type=Path)
    postgres(parser.parse_args().postgres_bin)
