"""Isolated PostgreSQL evidence: readiness-probe client versus exact normal backup guard."""
import argparse, hashlib, json, re, subprocess, time
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]
SOURCE=(ROOT/'deploy/maintenance/server.py').read_text(encoding='utf8')
COMPOSE=(ROOT/'compose.yaml').read_text(encoding='utf8')
assert 'pg_stat_clear_snapshot()' in SOURCE
GUARD=re.search(r'cur\.execute\("""(SELECT count\(\*\) FROM pg_stat_activity WHERE datname=current_database\(\)\s+AND backend_type=\'client backend\' AND pid<>pg_backend_pid\(\))"""\)',SOURCE).group(1)
HEALTH=re.search(r'pg_isready -U "\$\$POSTGRES_USER" -d "\$\$POSTGRES_DB" &&\s+test "\$\$\(psql -XwAt -U "\$\$POSTGRES_USER" -d "\$\$POSTGRES_DB" -c "SELECT 1 FROM pg_extension WHERE extname=\'timescaledb\'"\)" = 1',COMPOSE).group(0)
HEALTH=HEALTH.replace('$$','$')
def run(container,*argv,sql=None):
    r=subprocess.run(['docker','exec','-i',container,*argv],input=sql,text=True,stdout=subprocess.PIPE,stderr=subprocess.PIPE)
    if r.returncode:raise RuntimeError(r.stderr[-1500:])
    return r.stdout
def psql(container,sql,db='fixture_bench'):
    return run(container,'psql','-XwAtq','-U','fixture_bench','-d',db,'-v','ON_ERROR_STOP=1',sql=sql)
def guard(container):
    v=psql(container,'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;\nSELECT pg_stat_clear_snapshot();\n'+GUARD+';\nCOMMIT;')
    return int(v.strip().splitlines()[-1])
def held(container,query,name):
    p=subprocess.Popen(['docker','exec','-i','-e','PGAPPNAME='+name,container,'psql','-XwAtq','-U','fixture_bench','-d','fixture_bench','-v','ON_ERROR_STOP=1'],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True,bufsize=1)
    try:
        p.stdin.write(query+';\n');p.stdin.flush();assert p.stdout.readline().strip()=='1'
        count=guard(container);assert count>=1,(name,count)
        p.stdin.write('\\q\n');p.stdin.flush();assert p.wait(timeout=10)==0
        return count
    finally:
        if p.poll() is None:p.terminate();p.wait(timeout=10)
def clear_guard(container):
    for _ in range(20):
        if guard(container)==0:return
        time.sleep(.05)
    raise AssertionError('synthetic client did not close')
def main():
    a=argparse.ArgumentParser();a.add_argument('--container',required=True);a.add_argument('--out',required=True);v=a.parse_args()
    if not re.fullmatch(r'sc-maint-probe-bench-[0-9]+-[0-9]+',v.container):raise ValueError('only dedicated synthetic benchmark')
    c=v.container;out=Path(v.out);out.mkdir(parents=True,exist_ok=True)
    psql(c,'CREATE EXTENSION IF NOT EXISTS timescaledb;')
    clear_guard(c)
    # Observer connects to postgres, not the protected target DB. Sampling proves
    # whether the unmodified compose probe is visible; lack of a sample does not
    # prove absence. Monitor for about six seconds, run exact probe twice 5s apart.
    sql=r"""CREATE TEMP TABLE observed(app text);
\echo READY
DO $$
BEGIN
 FOR i IN 1..1400 LOOP
  PERFORM pg_stat_clear_snapshot();
  INSERT INTO observed SELECT application_name FROM pg_stat_activity
   WHERE datname='fixture_bench' AND backend_type='client backend';
  PERFORM pg_sleep(.005);
 END LOOP;
END $$;
SELECT jsonb_build_object('samples',count(*),'names',COALESCE(jsonb_agg(DISTINCT app),'[]'::jsonb)) FROM observed;
"""
    observer=subprocess.Popen(['docker','exec','-i',c,'psql','-XwAtq','-U','fixture_bench','-d','postgres','-v','ON_ERROR_STOP=1'],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True,bufsize=1)
    try:
        observer.stdin.write(sql);observer.stdin.close()
        assert observer.stdout.readline().strip()=='READY'
        probe_outputs=[run(c,'sh','-c',HEALTH).strip()]
        time.sleep(5)
        probe_outputs.append(run(c,'sh','-c',HEALTH).strip())
        result=json.loads(observer.stdout.readline());assert observer.wait(timeout=20)==0
    finally:
        if observer.poll() is None:observer.terminate();observer.wait(timeout=10)
    clear_guard(c)
    extension_guard=held(c,"SELECT 1 FROM pg_extension WHERE extname='timescaledb'",'fixture-held-health-query')
    clear_guard(c)
    ordinary_guard=held(c,'SELECT 1','fixture-normal-client')
    clear_guard(c)
    summary={'synthetic_only':True,'guard_source_sha256':hashlib.sha256(GUARD.encode()).hexdigest(),'exact_health_command_sha256':hashlib.sha256(HEALTH.encode()).hexdigest(),
      'unmodified_probe_observation':result,'successful_exact_probe_count':len(probe_outputs),
      'held_same_extension_query_guard_count':extension_guard,'held_ordinary_client_guard_count':ordinary_guard,
      'no_other_clients_after_release':guard(c)==0,
      'database':json.loads(psql(c,"SELECT jsonb_build_object('postgres',current_setting('server_version'),'timescale',(SELECT extversion FROM pg_extension WHERE extname='timescaledb'));"))}
    (out/'summary.json').write_text(json.dumps(summary,indent=2),encoding='utf8');print(json.dumps(summary),flush=True)
    print('PASS actual normal guard SQL includes held readiness and ordinary clients; unmodified probe samples reported, not assumed; no product changes')
if __name__=='__main__':main()
