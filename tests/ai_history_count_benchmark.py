"""Isolated ordinary AI history count benchmark. No product code or real records.

Exact old predicate from candidate c161ccb7e27801ccbf5e87d1d629810c474423c6;
only candidate change is removal of left joins and empty-search expression for count.
Uses the project's pinned TimescaleDB/PostgreSQL Docker image, dedicated synthetic DB,
and compares forced generic/custom query plans plus actual pg_stat_statements timings.
"""
from __future__ import annotations
import argparse
import datetime as dt
import hashlib
import json
import math
from pathlib import Path
import re
import statistics
import subprocess

OLD_FROM = "FROM ai_model_usage r LEFT JOIN users u ON u.id=r.user_id LEFT JOIN classes c ON c.id=r.class_id WHERE r.created_at>=CASE WHEN $5::date IS NULL THEN now()-make_interval(days=>$1) ELSE ($5::date::timestamp AT TIME ZONE 'UTC') END AND ($6::date IS NULL OR r.created_at<(($6::date+1)::timestamp AT TIME ZONE 'UTC')) AND ($2='' OR (CASE WHEN r.status='pending' AND r.created_at<now()-interval '15 minutes' THEN 'interrupted' ELSE r.status END)=$2) AND ($3='' OR r.feature=$3) AND strpos(lower(concat_ws(' ',r.id::text,r.request_group::text,r.job_id::text,r.provider_name,r.model,u.username,u.display_name,c.name,r.error_code)),lower($4))>0"
NEW_FROM = "FROM ai_model_usage r WHERE r.created_at>=CASE WHEN $4::date IS NULL THEN now()-make_interval(days=>$1) ELSE ($4::date::timestamp AT TIME ZONE 'UTC') END AND ($5::date IS NULL OR r.created_at<(($5::date+1)::timestamp AT TIME ZONE 'UTC')) AND ($2='' OR (CASE WHEN r.status='pending' AND r.created_at<now()-interval '15 minutes' THEN 'interrupted' ELSE r.status END)=$2) AND ($3='' OR r.feature=$3)"
EXACT_SOURCE_SHA256 = 'd9802c9a50676124f06ec5e602a018d78d7d1af7db868c4926f628e45c35fa17'

SETUP = r"""
CREATE EXTENSION IF NOT EXISTS timescaledb;
CREATE EXTENSION IF NOT EXISTS pg_stat_statements;
SET timezone='Asia/Tokyo';
CREATE TABLE users(id uuid PRIMARY KEY, username text NOT NULL, display_name text NOT NULL);
CREATE TABLE classes(id uuid PRIMARY KEY, name text NOT NULL);
CREATE TABLE ai_model_usage(
 id uuid PRIMARY KEY, user_id uuid REFERENCES users(id) ON DELETE SET NULL, class_id uuid,
 course_ids uuid[] NOT NULL DEFAULT '{}', platform_role text NOT NULL, feature text NOT NULL,
 provider_id uuid, provider_name text NOT NULL, model text NOT NULL,
 status text NOT NULL CHECK(status IN ('pending','success','failed')),
 input_tokens bigint, output_tokens bigint, total_tokens bigint, reserved_tokens bigint,
 created_at timestamptz NOT NULL, finished_at timestamptz,
 request_group uuid, retry_of uuid, job_id uuid, job_lease uuid, job_attempt integer,
 error_code text, upstream_status integer
);
INSERT INTO users SELECT md5('synthetic-user-'||i)::uuid,'fixture-user-'||i,'Synthetic user '||i FROM generate_series(1,10000) i;
INSERT INTO classes SELECT md5('synthetic-class-'||i)::uuid,'Synthetic class '||i FROM generate_series(1,500) i;
CREATE INDEX ai_model_usage_time ON ai_model_usage(created_at);
CREATE INDEX ai_model_usage_user_time ON ai_model_usage(user_id,created_at);
CREATE INDEX ai_model_usage_role_time ON ai_model_usage(platform_role,created_at);
CREATE INDEX ai_model_usage_class_time ON ai_model_usage(class_id,created_at);
CREATE INDEX ai_model_usage_courses ON ai_model_usage USING gin(course_ids);
CREATE INDEX ai_model_usage_group ON ai_model_usage(request_group,created_at,id);
CREATE INDEX ai_model_usage_job ON ai_model_usage(job_id,created_at,id);
CREATE INDEX ai_model_usage_status_time ON ai_model_usage(status,created_at DESC,id);
CREATE OR REPLACE FUNCTION fixture_insert(lo integer,hi integer,fresh boolean) RETURNS void LANGUAGE sql AS $$
 INSERT INTO ai_model_usage(id,user_id,class_id,course_ids,platform_role,feature,provider_name,model,status,input_tokens,output_tokens,total_tokens,reserved_tokens,created_at,finished_at,request_group,job_id,job_attempt,error_code,upstream_status)
 SELECT md5('synthetic-usage-'||i)::uuid,
   CASE WHEN i%10=0 THEN NULL ELSE md5('synthetic-user-'||(i%10000+1))::uuid END,
   CASE WHEN i%8=0 THEN NULL WHEN i%17=0 THEN md5('deleted-class-'||(i%500))::uuid ELSE md5('synthetic-class-'||(i%500+1))::uuid END,
   CASE WHEN i%3=0 THEN ARRAY[md5('course-'||(i%150+1))::uuid] ELSE '{}'::uuid[] END,
   (ARRAY['student','student','teacher','admin'])[i%4+1],
   (ARRAY['assistant','assistant','teaching','quality','insights','default'])[i%6+1],
   'Fixture provider '||(i%4),'synthetic-model-'||(i%5),
   CASE WHEN fresh AND i%100=0 THEN 'pending' WHEN i%100<8 THEN 'pending' WHEN i%100<20 THEN 'failed' ELSE 'success' END,
   i%300,i%150,i%450,i%500,
   now()-(CASE WHEN fresh AND i%100=0 THEN (i%850)::bigint WHEN fresh THEN mod(i::bigint*7919,30*86400) ELSE mod(i::bigint*7919,180*86400) END)*interval '1 second',
   CASE WHEN i%100<8 THEN NULL ELSE now() END,
   md5('fixture-group-'||(i/3))::uuid,CASE WHEN i%5=0 THEN md5('fixture-job-'||i)::uuid ELSE NULL END,
   CASE WHEN i%5=0 THEN 1 ELSE NULL END,CASE WHEN i%100 BETWEEN 8 AND 19 THEN 'fixture_failure' ELSE NULL END,
   CASE WHEN i%100 BETWEEN 8 AND 19 THEN 500 ELSE 200 END
 FROM generate_series(lo,hi) i;
$$;
SELECT fixture_insert(1,240000,false);
VACUUM (ANALYZE) ai_model_usage;
SELECT fixture_insert(240001,252000,true);
ANALYZE ai_model_usage; ANALYZE users; ANALYZE classes;
SELECT jsonb_build_object('postgres_version',current_setting('server_version'),'timescale_version',(SELECT extversion FROM pg_extension WHERE extname='timescaledb'),'pg_stat_statements_version',(SELECT extversion FROM pg_extension WHERE extname='pg_stat_statements'),'usage_rows',(SELECT count(*) FROM ai_model_usage),'user_rows',(SELECT count(*) FROM users),'class_rows',(SELECT count(*) FROM classes),'table_and_indexes_bytes',pg_total_relation_size('ai_model_usage'));
"""


def psql(container: str, sql: str) -> str:
    result = subprocess.run(['docker','exec','-i',container,'psql','-X','-U','fixture_bench','-d','fixture_bench','-v','ON_ERROR_STOP=1','-qAt'],input=sql,text=True,stdout=subprocess.PIPE,stderr=subprocess.PIPE,check=False)
    if result.returncode:
        raise RuntimeError(f'Isolated PostgreSQL fixture failed ({result.returncode}): {result.stderr[-3000:]}')
    return result.stdout


def literal(value):
    if value is None:
        return 'NULL'
    if isinstance(value,int):
        return str(value)
    return "'"+str(value).replace("'","''")+"'"


def arguments(values):
    return ','.join(literal(v) for v in values)


def capture(text,start,end):
    a=text.index(start)+len(start)
    b=text.index(end,a)
    return text[a:b].strip()


def nodes(plan):
    result=[plan['Node Type']]
    for child in plan.get('Plans',[]):
        result.extend(nodes(child))
    return result


def summarize_plan(raw):
    plan=raw[0]['Plan']
    return {'nodes':nodes(plan),'join_nodes':[x for x in nodes(plan) if 'Join' in x or 'Nested Loop' in x],
            'execution_ms':raw[0]['Execution Time'],'planning_ms':raw[0].get('Planning Time'),
            'shared_hit_blocks':plan.get('Shared Hit Blocks',0),'shared_read_blocks':plan.get('Shared Read Blocks',0)}


def run_case(container, mode, case, values, out):
    old_args=arguments(values); new_args=arguments([*values[:3],*values[4:]])
    old=f'EXECUTE sc_ai_old_count({old_args})'; new=f'EXECUTE sc_ai_new_count({new_args})'
    # The transaction gives each pair the identical now() used by the existing pending/interrupted case.
    commands=[
      'BEGIN;',f'SET LOCAL plan_cache_mode={mode};',"SET LOCAL timezone='Asia/Tokyo';",
      'PREPARE sc_ai_old_count(integer,text,text,text,date,date) AS SELECT count(*) '+OLD_FROM+';',
      'PREPARE sc_ai_new_count(integer,text,text,date,date) AS SELECT count(*) '+NEW_FROM+';',
      old,r'\gset old_',new,r'\gset new_',r'SELECT :old_count = :new_count AS equal',r'\gset',r'\if :equal',r'\else',r'\echo count_mismatch',r'\quit 3',r'\endif',r'\echo __COUNT__ :old_count :new_count',
      r'\echo __OLD_PLAN__','EXPLAIN (ANALYZE, BUFFERS, TIMING OFF, FORMAT JSON) '+old+';',r'\echo __OLD_PLAN_END__',
      r'\echo __NEW_PLAN__','EXPLAIN (ANALYZE, BUFFERS, TIMING OFF, FORMAT JSON) '+new+';',r'\echo __NEW_PLAN_END__',
      old+';',new+';',old+';',new+';', # warm both arms
      'SELECT pg_stat_statements_reset();',r'\timing on',
    ]
    # Six ABBA and six BAAB blocks: 24 timed samples per arm per workload/mode.
    for block in range(12):
        for arm in (('old','new','new','old') if block%2==0 else ('new','old','old','new')):
            commands.extend([r'\echo __ARM__ '+arm,(old if arm=='old' else new)+';'])
    commands.extend([r'\timing off',r'\echo __PGSTAT__',r"""SELECT COALESCE(jsonb_agg(jsonb_build_object('arm',CASE WHEN query ILIKE '%LEFT JOIN users%' THEN 'old' ELSE 'new' END,'calls',calls,'total_exec_time',total_exec_time,'mean_exec_time',mean_exec_time,'min_exec_time',min_exec_time,'max_exec_time',max_exec_time,'shared_blks_hit',shared_blks_hit,'shared_blks_read',shared_blks_read,'temp_blks_written',temp_blks_written)), '[]'::jsonb) FROM pg_stat_statements WHERE query ILIKE '%FROM ai_model_usage r%' AND query ILIKE '%SELECT count(*)%' AND query NOT ILIKE '%pg_stat_statements%' AND calls>=24;""",r'\echo __PGSTAT_END__','COMMIT;'])
    output=psql(container,'\n'.join(commands)+'\n');(out/f'{mode}-{case}.log').write_text(output,encoding='utf8')
    count=re.search(r'__COUNT__\s+(\d+)\s+(\d+)',output);assert count and count.group(1)==count.group(2),(case,'count equality');count=int(count.group(1))
    old_plan=json.loads(capture(output,'__OLD_PLAN__','__OLD_PLAN_END__')); new_plan=json.loads(capture(output,'__NEW_PLAN__','__NEW_PLAN_END__'))
    (out/f'{mode}-{case}-plans.json').write_text(json.dumps({'old':old_plan,'new':new_plan},indent=2),encoding='utf8')
    pgstat=json.loads(capture(output,'__PGSTAT__','__PGSTAT_END__')); assert {x['arm'] for x in pgstat}=={'old','new'},(case,'pg_stat_statements missing',pgstat)
    byarm={}
    for arm in ('old','new'):
        entries=[x for x in pgstat if x['arm']==arm]; calls=sum(x['calls'] for x in entries); assert calls==24,(case,arm,calls)
        total=sum(x['total_exec_time'] for x in entries);byarm[arm]={'calls':calls,'mean_exec_ms':total/calls,'total_exec_ms':total,'shared_hit_blocks':sum(x['shared_blks_hit'] for x in entries),'shared_read_blocks':sum(x['shared_blks_read'] for x in entries),'temp_written_blocks':sum(x['temp_blks_written'] for x in entries)}
    timings={'old':[],'new':[]}; seen={'old':0,'new':0}; arm=None
    for line in output.splitlines():
        if line.startswith('__ARM__ '):
            arm=line.split()[-1];seen[arm]+=1
        elif arm and line.strip().isdigit():
            assert int(line.strip())==count,(case,arm,line)
        elif arm and (m:=re.match(r'Time: ([0-9.]+) ms',line)):
            timings[arm].append(float(m.group(1)));arm=None
        elif line.startswith('__PGSTAT__'):
            arm=None
    assert seen=={'old':24,'new':24},seen
    for arm,values in timings.items():
        if len(values)==24:
            byarm[arm].update(client_p50_ms=statistics.median(values),client_p95_ms=sorted(values)[math.ceil(.95*len(values))-1])
    result={'mode':mode,'case':case,'count':count,'old_plan':summarize_plan(old_plan),'new_plan':summarize_plan(new_plan),'pgstat':byarm}
    print(json.dumps(result,ensure_ascii=False),flush=True);return result


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--container',required=True);parser.add_argument('--out',required=True);args=parser.parse_args()
    if not re.fullmatch(r'sc-ai-history-bench-[0-9]+-[0-9]+',args.container):raise ValueError('Only this dedicated synthetic benchmark container is supported')
    assert hashlib.sha256(OLD_FROM.encode()).hexdigest()==EXACT_SOURCE_SHA256
    out=Path(args.out);out.mkdir(parents=True,exist_ok=True)
    setup=psql(args.container,SETUP);(out/'setup.log').write_text(setup,encoding='utf8');meta=json.loads(next(line for line in reversed(setup.splitlines()) if line.startswith('{'))); assert meta['usage_rows']==252000 and meta['timescale_version'] and meta['pg_stat_statements_version'];print(json.dumps(meta),flush=True)
    today=dt.datetime.now(dt.timezone.utc).date(); wide=(today-dt.timedelta(days=180)).isoformat(); day=(today-dt.timedelta(days=7)).isoformat()
    cases=[('default_30',[30,'','','',None,None]),('success_30',[30,'success','','',None,None]),('feature_30',[30,'','quality','',None,None]),('custom_wide',[30,'','','',wide,today.isoformat()]),('custom_day',[30,'failed','','',day,day]),('pending_day',[1,'pending','','',None,None]),('interrupted_30',[30,'interrupted','','',None,None])]
    results=[]
    for mode in ('force_custom_plan','force_generic_plan'):
        for case,values in cases:
            results.append(run_case(args.container,mode,case,values,out))
    (out/'summary.json').write_text(json.dumps({'source_commit':'c161ccb7e27801ccbf5e87d1d629810c474423c6','source_predicate_sha256':EXACT_SOURCE_SHA256,'synthetic_only':True,'database':meta,'results':results},indent=2),encoding='utf8')
    assert len(results)==len(cases)*2; print('PASS all exact-count equality cases and real planner/PGSTAT evidence; no product change',flush=True)

if __name__=='__main__':main()
