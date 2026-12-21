"""Synthetic actual PostgreSQL/Timescale benchmark of the existing effective status CASE versus an explicit equivalent status predicate. Product source and user data untouched. Exact #175 count and item query shape, display-status CASE unchanged, no added indexes."""
import argparse
import datetime as dt
import hashlib
import json
import math
from pathlib import Path
import re
import statistics
import subprocess

OLD_PREDICATE = "r.created_at>=CASE WHEN $4::date IS NULL THEN now()-make_interval(days=>$1) ELSE ($4::date::timestamp AT TIME ZONE 'UTC') END AND ($5::date IS NULL OR r.created_at<(($5::date+1)::timestamp AT TIME ZONE 'UTC')) AND ($2='' OR (CASE WHEN r.status='pending' AND r.created_at<now()-interval '15 minutes' THEN 'interrupted' ELSE r.status END)=$2) AND ($3='' OR r.feature=$3)"
NEW_PREDICATE = "r.created_at>=CASE WHEN $4::date IS NULL THEN now()-make_interval(days=>$1) ELSE ($4::date::timestamp AT TIME ZONE 'UTC') END AND ($5::date IS NULL OR r.created_at<(($5::date+1)::timestamp AT TIME ZONE 'UTC')) AND ($2='' OR (r.status=$2 AND ($2<>'pending' OR r.created_at>=now()-interval '15 minutes')) OR ($2='interrupted' AND r.status='pending' AND r.created_at<now()-interval '15 minutes')) AND ($3='' OR r.feature=$3)"
OLD_CLAUSE = "($2='' OR (CASE WHEN r.status='pending' AND r.created_at<now()-interval '15 minutes' THEN 'interrupted' ELSE r.status END)=$2)"
NEW_CLAUSE = "($2='' OR (r.status=$2 AND ($2<>'pending' OR r.created_at>=now()-interval '15 minutes')) OR ($2='interrupted' AND r.status='pending' AND r.created_at<now()-interval '15 minutes'))"
FIELDS = "(to_jsonb(r)-'job_lease')||jsonb_build_object(\n    'user_name',u.display_name,'username',u.username,'avatar_asset_id',u.avatar_asset_id,'class_name',c.name,\n    'elapsed_ms',CASE WHEN r.finished_at IS NULL THEN NULL ELSE GREATEST(0,EXTRACT(EPOCH FROM (r.finished_at-r.created_at))*1000)::bigint END,\n    'display_status',CASE WHEN r.status='pending' AND r.created_at<now()-interval '15 minutes' THEN 'interrupted' ELSE r.status END)"
ITEM_FROM = "FROM ai_model_usage r LEFT JOIN users u ON u.id=r.user_id LEFT JOIN classes c ON c.id=r.class_id WHERE {predicate} AND strpos(lower(concat_ws(' ',r.id::text,r.request_group::text,r.job_id::text,r.provider_name,r.model,u.username,u.display_name,c.name,r.error_code)),lower($6))>0"
SOURCE_SHA256 = '3781d0133a63d83b2e19e26b369b1e75fcd77f07898f402eb5196b9be5ba0d28'
SETUP = "\nCREATE EXTENSION IF NOT EXISTS timescaledb;\nCREATE EXTENSION IF NOT EXISTS pg_stat_statements;\nSET timezone='Asia/Tokyo';\nCREATE TABLE users(id uuid PRIMARY KEY, username text NOT NULL, display_name text NOT NULL,avatar_asset_id uuid);\nCREATE TABLE classes(id uuid PRIMARY KEY, name text NOT NULL);\nCREATE TABLE ai_model_usage(\n id uuid PRIMARY KEY, user_id uuid REFERENCES users(id) ON DELETE SET NULL, class_id uuid,\n course_ids uuid[] NOT NULL DEFAULT '{}', platform_role text NOT NULL, feature text NOT NULL,\n provider_id uuid, provider_name text NOT NULL, model text NOT NULL,\n status text NOT NULL CHECK(status IN ('pending','success','failed')),\n input_tokens bigint, output_tokens bigint, total_tokens bigint, reserved_tokens bigint,\n created_at timestamptz NOT NULL, finished_at timestamptz,\n request_group uuid, retry_of uuid, job_id uuid, job_lease uuid, job_attempt integer,\n error_code text, upstream_status integer\n);\nINSERT INTO users SELECT md5('synthetic-user-'||i)::uuid,'fixture-user-'||i,'Synthetic user '||i,NULL::uuid FROM generate_series(1,10000) i;\nINSERT INTO classes SELECT md5('synthetic-class-'||i)::uuid,'Synthetic class '||i FROM generate_series(1,500) i;\nCREATE INDEX ai_model_usage_time ON ai_model_usage(created_at);\nCREATE INDEX ai_model_usage_user_time ON ai_model_usage(user_id,created_at);\nCREATE INDEX ai_model_usage_role_time ON ai_model_usage(platform_role,created_at);\nCREATE INDEX ai_model_usage_class_time ON ai_model_usage(class_id,created_at);\nCREATE INDEX ai_model_usage_courses ON ai_model_usage USING gin(course_ids);\nCREATE INDEX ai_model_usage_group ON ai_model_usage(request_group,created_at,id);\nCREATE INDEX ai_model_usage_job ON ai_model_usage(job_id,created_at,id);\nCREATE INDEX ai_model_usage_status_time ON ai_model_usage(status,created_at DESC,id);\nCREATE OR REPLACE FUNCTION fixture_insert(lo integer,hi integer,fresh boolean) RETURNS void LANGUAGE sql AS $$\n INSERT INTO ai_model_usage(id,user_id,class_id,course_ids,platform_role,feature,provider_name,model,status,input_tokens,output_tokens,total_tokens,reserved_tokens,created_at,finished_at,request_group,job_id,job_attempt,error_code,upstream_status)\n SELECT md5('synthetic-usage-'||i)::uuid,\n   CASE WHEN i%10=0 THEN NULL ELSE md5('synthetic-user-'||(i%10000+1))::uuid END,\n   CASE WHEN i%8=0 THEN NULL WHEN i%17=0 THEN md5('deleted-class-'||(i%500))::uuid ELSE md5('synthetic-class-'||(i%500+1))::uuid END,\n   CASE WHEN i%3=0 THEN ARRAY[md5('course-'||(i%150+1))::uuid] ELSE '{}'::uuid[] END,\n   (ARRAY['student','student','teacher','admin'])[i%4+1],\n   (ARRAY['assistant','assistant','teaching','quality','insights','default'])[i%6+1],\n   'Fixture provider '||(i%4),'synthetic-model-'||(i%5),\n   CASE WHEN fresh AND i%100=0 THEN 'pending' WHEN i%100<8 THEN 'pending' WHEN i%100<20 THEN 'failed' ELSE 'success' END,\n   i%300,i%150,i%450,i%500,\n   now()-(CASE WHEN fresh AND i%100=0 THEN (i%850)::bigint WHEN fresh THEN mod(i::bigint*7919,30*86400) ELSE mod(i::bigint*7919,180*86400) END)*interval '1 second',\n   CASE WHEN i%100<8 THEN NULL ELSE now() END,\n   md5('fixture-group-'||(i/3))::uuid,CASE WHEN i%5=0 THEN md5('fixture-job-'||i)::uuid ELSE NULL END,\n   CASE WHEN i%5=0 THEN 1 ELSE NULL END,CASE WHEN i%100 BETWEEN 8 AND 19 THEN 'fixture_failure' ELSE NULL END,\n   CASE WHEN i%100 BETWEEN 8 AND 19 THEN 500 ELSE 200 END\n FROM generate_series(lo,hi) i;\n$$;\nSELECT fixture_insert(1,240000,false);\nVACUUM (ANALYZE) ai_model_usage;\nSELECT fixture_insert(240001,252000,true);\nANALYZE ai_model_usage; ANALYZE users; ANALYZE classes;\nSELECT jsonb_build_object('postgres_version',current_setting('server_version'),'timescale_version',(SELECT extversion FROM pg_extension WHERE extname='timescaledb'),'pg_stat_statements_version',(SELECT extversion FROM pg_extension WHERE extname='pg_stat_statements'),'usage_rows',(SELECT count(*) FROM ai_model_usage),'user_rows',(SELECT count(*) FROM users),'class_rows',(SELECT count(*) FROM classes),'table_and_indexes_bytes',pg_total_relation_size('ai_model_usage'));\n"


def psql(container,sql):
    r=subprocess.run(['docker','exec','-i',container,'psql','-X','-U','fixture_bench','-d','fixture_bench','-v','ON_ERROR_STOP=1','-qAt'],input=sql,text=True,stdout=subprocess.PIPE,stderr=subprocess.PIPE,check=False)
    if r.returncode:raise RuntimeError(f'Isolated PostgreSQL benchmark failed ({r.returncode}): {r.stderr[-3000:]}')
    return r.stdout


def args(values):
    return ','.join('NULL' if v is None else str(v) if isinstance(v,int) else "'"+str(v).replace("'","''")+"'" for v in values)


def capture(text,start,end):
    a=text.index(start)+len(start);b=text.index(end,a);return text[a:b].strip()


def walk(plan):
    yield plan
    for child in plan.get('Plans',[]):yield from walk(child)


def plan_summary(raw):
    root=raw[0]['Plan'];return {'nodes':[n['Node Type'] for n in walk(root)],'indexes':[n['Index Name'] for n in walk(root) if 'Index Name' in n],
      'execution_ms':raw[0]['Execution Time'],'shared_hit_blocks':root.get('Shared Hit Blocks',0),'shared_read_blocks':root.get('Shared Read Blocks',0)}


def query(kind,predicate):
    if kind=='count':return 'SELECT count(*) FROM ai_model_usage r WHERE '+predicate
    return 'SELECT '+FIELDS+' '+ITEM_FROM.replace('{predicate}',predicate)+' ORDER BY r.created_at DESC,r.id DESC LIMIT $8 OFFSET $7'


def run_case(container,mode,case,kind,values,out):
    params='integer,text,text,date,date' if kind=='count' else 'integer,text,text,date,date,text,bigint,bigint';q={arm:query(kind,pred) for arm,pred in [('old',OLD_PREDICATE),('new',NEW_PREDICATE)]}
    commands=['BEGIN;',f'SET LOCAL plan_cache_mode={mode};',"SET LOCAL timezone='Asia/Tokyo';"]
    for arm,sql in q.items():commands.append(f'PREPARE sc_status_{arm}({params}) AS '+sql+';')
    def execute(arm):return f'EXECUTE sc_status_{arm}({args(values)})'
    for arm in q:
        commands.extend([r'\echo __'+arm.upper()+'_RESULT__',execute(arm)+';',r'\echo __'+arm.upper()+'_RESULT_END__',r'\echo __'+arm.upper()+'_PLAN__','EXPLAIN (ANALYZE, BUFFERS, TIMING OFF, FORMAT JSON) '+execute(arm)+';',r'\echo __'+arm.upper()+'_PLAN_END__'])
    for arm in ('old','new','old','new'):commands.append(execute(arm)+';')
    stats_sql="""SELECT COALESCE(jsonb_agg(jsonb_build_object('calls',calls,'total_exec_time',total_exec_time,'mean_exec_time',mean_exec_time,'shared_blks_hit',shared_blks_hit,'shared_blks_read',shared_blks_read)), '[]'::jsonb) FROM pg_stat_statements WHERE query ILIKE '%FROM ai_model_usage r%' AND query NOT ILIKE '%pg_stat_statements%' AND calls>=1;"""
    # Per-statement reset/read gives explicit attribution even if PG normalizes two query IDs.
    for block in range(12):
        for arm in (('old','new','new','old') if block%2==0 else ('new','old','old','new')):
            commands.extend(['SELECT pg_stat_statements_reset();',r'\timing on',r'\echo __ARM__ '+arm,execute(arm)+';',r'\timing off',r'\echo __PGSTAT_GROUP__ '+arm,stats_sql,r'\echo __PGSTAT_GROUP_END__'])
    commands.append('COMMIT;');output=psql(container,'\n'.join(commands)+'\n');(out/f'{mode}-{case}.log').write_text(output,encoding='utf8')
    a=capture(output,'__OLD_RESULT__','__OLD_RESULT_END__');b=capture(output,'__NEW_RESULT__','__NEW_RESULT_END__');assert a==b,(case,mode,'result mismatch');equal=int(a) if kind=='count' else len(a.splitlines()) if a else 0
    plans={arm:json.loads(capture(output,'__'+arm.upper()+'_PLAN__','__'+arm.upper()+'_PLAN_END__')) for arm in q};(out/f'{mode}-{case}-plans.json').write_text(json.dumps(plans,indent=2),encoding='utf8')
    groups=re.findall(r'^__PGSTAT_GROUP__ (old|new)\s*\n(.*?)\n__PGSTAT_GROUP_END__\s*$',output,re.MULTILINE|re.DOTALL);assert len(groups)==48,(case,'missing stats groups',len(groups));grouped={arm:[] for arm in q}
    for arm,raw in groups:
        entries=json.loads(raw);assert sum(x['calls'] for x in entries)==1,(case,arm,'ambiguous stats',entries);grouped[arm].extend(entries)
    metrics={}
    for arm,stats in grouped.items():
        n=sum(x['calls'] for x in stats);assert n==24;total=sum(x['total_exec_time'] for x in stats);metrics[arm]={'calls':n,'mean_exec_ms':total/n,'total_exec_ms':total,'shared_hit_blocks':sum(x['shared_blks_hit'] for x in stats),'shared_read_blocks':sum(x['shared_blks_read'] for x in stats)}
    timings={arm:[] for arm in q};arm=None
    for line in output.splitlines():
        if line.startswith('__ARM__ '):arm=line.split()[-1]
        elif line.startswith('__PGSTAT_GROUP__'):arm=None
        elif arm and (m:=re.match(r'Time: ([0-9.]+) ms',line)):
            timings[arm].append(float(m.group(1)));arm=None
    for arm,v in timings.items():
        if len(v)==24:metrics[arm].update(client_p50_ms=statistics.median(v),client_p95_ms=sorted(v)[math.ceil(.95*len(v))-1])
    result={'mode':mode,'case':case,'kind':kind,'identical_count_or_page_rows':equal,'plans':{arm:plan_summary(raw) for arm,raw in plans.items()},'pgstat':metrics};print(json.dumps(result),flush=True);return result


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--container',required=True);parser.add_argument('--out',required=True);a=parser.parse_args()
    if not re.fullmatch(r'sc-ai-status-bench-[0-9]+-[0-9]+',a.container):raise ValueError('Only dedicated synthetic benchmark container supported')
    assert hashlib.sha256(OLD_PREDICATE.encode()).hexdigest()==SOURCE_SHA256;out=Path(a.out);out.mkdir(parents=True,exist_ok=True);setup=psql(a.container,SETUP);(out/'setup.log').write_text(setup,encoding='utf8');meta=json.loads(next(x for x in reversed(setup.splitlines()) if x.startswith('{')));assert meta['usage_rows']==252000;print(json.dumps(meta),flush=True)
    def truth_clause(s):return s.replace('r.status','s').replace('r.created_at','t').replace('$2','f')
    truth=psql(a.container,"WITH statuses(s) AS (VALUES ('pending'),('interrupted'),('success'),('failed'),('legacy')), filters(f) AS (VALUES (''),('pending'),('interrupted'),('success'),('failed')), times(t) AS (VALUES(now()-interval '15 minutes'-interval '1 microsecond'),(now()-interval '15 minutes'),(now()-interval '15 minutes'+interval '1 microsecond')) SELECT jsonb_build_object('cases',count(*),'mismatches',count(*) FILTER(WHERE "+truth_clause(OLD_CLAUSE)+" IS DISTINCT FROM "+truth_clause(NEW_CLAUSE)+")) FROM statuses CROSS JOIN filters CROSS JOIN times;")
    equality=json.loads(truth);assert equality=={'cases':75,'mismatches':0};print(json.dumps({'truth_table':equality}),flush=True)
    today=dt.datetime.now(dt.timezone.utc).date();wide=(today-dt.timedelta(days=180)).isoformat();day=(today-dt.timedelta(days=7)).isoformat();end=today.isoformat()
    counts=[('count_default_30',[30,'','',None,None]),('count_success_30',[30,'success','',None,None]),('count_failed_30',[30,'failed','',None,None]),('count_pending_day',[1,'pending','',None,None]),('count_interrupted_30',[30,'interrupted','',None,None]),('count_success_wide',[30,'success','',wide,end]),('count_failed_feature_day',[30,'failed','quality',day,day])]
    items=[('items_empty_default',[30,'','',None,None,'',0,50]),('items_empty_success',[30,'success','',None,None,'',0,50]),('items_provider_failed',[30,'failed','',None,None,'Fixture provider 1',0,50]),('items_provider_pending',[1,'pending','',None,None,'Fixture provider',0,50]),('items_provider_interrupted',[30,'interrupted','',None,None,'Fixture provider 1',0,50]),('items_joined_username',[30,'success','',None,None,'fixture-user-123',0,50]),('items_wide_success',[30,'success','',wide,end,'synthetic-model',0,50])]
    results=[]
    for mode in ('force_custom_plan','force_generic_plan'):
        for case,values in counts:results.append(run_case(a.container,mode,case,'count',values,out))
        for case,values in items:results.append(run_case(a.container,mode,case,'items',values,out))
    assert len(results)==28; (out/'summary.json').write_text(json.dumps({'synthetic_only':True,'source_commit':'a1708238fb24e20acff61a307bcf54e0469cc526','source_predicate_sha256':SOURCE_SHA256,'database':meta,'truth_table':equality,'results':results},indent=2),encoding='utf8');print('PASS actual PostgreSQL truth table and identical count/page results, planner and PGSTAT evidence collected; no product change',flush=True)

if __name__=='__main__':main()
