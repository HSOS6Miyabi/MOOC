"""Test-only synthetic audit timestamp index tradeoff on real pinned TimescaleDB/PG.

Tables reflect ordinary audit_log schema and exact two existing time index definitions.
No real logs, product migration, authorization change, or production cleanup.
"""
from __future__ import annotations
import argparse
import datetime as dt
import json
import math
from pathlib import Path
import re
import statistics
import subprocess

SCHEMA="""id uuid PRIMARY KEY,actor_id uuid REFERENCES users(id),class_id uuid REFERENCES classes(id),action text NOT NULL,details jsonb NOT NULL DEFAULT '{}',created_at timestamptz NOT NULL DEFAULT now()"""
SETUP=f"""
CREATE EXTENSION IF NOT EXISTS timescaledb;
CREATE EXTENSION IF NOT EXISTS pg_stat_statements;
SET timezone='Asia/Tokyo';
CREATE TABLE users(id uuid PRIMARY KEY,username text NOT NULL,display_name text NOT NULL);
CREATE TABLE classes(id uuid PRIMARY KEY,name text NOT NULL);
INSERT INTO users SELECT md5('audit-user-'||i)::uuid,'fixture-user-'||i,'Synthetic person '||i FROM generate_series(1,10000) i;
INSERT INTO classes SELECT md5('audit-class-'||i)::uuid,'Synthetic class '||i FROM generate_series(1,500) i;
CREATE TABLE audit_both({SCHEMA});
CREATE TABLE audit_compound({SCHEMA});
INSERT INTO audit_both(id,actor_id,class_id,action,details,created_at)
 SELECT md5('audit-fixture-'||i)::uuid,
   CASE WHEN i%10=0 THEN NULL ELSE md5('audit-user-'||(i%10000+1))::uuid END,
   CASE WHEN i%5=0 THEN NULL ELSE md5('audit-class-'||(i%500+1))::uuid END,
   (ARRAY['class_settings_updated','manual_grade','attendance_created','announcement_published','admin_file_renamed','profile_updated'])[i%6+1],
   jsonb_build_object('fixture',true,'ordinal',i,'note',repeat('synthetic audit detail ',i%10+1)),
   now()-mod(i::bigint*7919,400*86400)*interval '1 second'
 FROM generate_series(1,300000) i;
INSERT INTO audit_compound SELECT * FROM audit_both;
CREATE INDEX audit_both_created ON audit_both(created_at DESC,id);
CREATE INDEX audit_both_time ON audit_both(created_at);
CREATE INDEX audit_compound_created ON audit_compound(created_at DESC,id);
VACUUM (ANALYZE) audit_both; VACUUM (ANALYZE) audit_compound; ANALYZE users; ANALYZE classes;
SELECT jsonb_build_object('postgres_version',current_setting('server_version'),'timescale_version',(SELECT extversion FROM pg_extension WHERE extname='timescaledb'),'pgstat_version',(SELECT extversion FROM pg_extension WHERE extname='pg_stat_statements'),'both_rows',(SELECT count(*) FROM audit_both),'compound_rows',(SELECT count(*) FROM audit_compound),'both_total',pg_total_relation_size('audit_both'),'compound_total',pg_total_relation_size('audit_compound'),'both_indexes',pg_indexes_size('audit_both'),'compound_indexes',pg_indexes_size('audit_compound'),'both_compound_index',pg_relation_size('audit_both_created'),'both_single_index',pg_relation_size('audit_both_time'),'compound_index',pg_relation_size('audit_compound_created'));
"""
COUNT_ALL='SELECT count(*) FROM {table}'
COUNT_FILTER="SELECT count(*) FROM {table} WHERE ($1='' OR strpos(lower(action),lower($1))>0) AND ($2::date IS NULL OR created_at>=($2::date::timestamp AT TIME ZONE 'UTC')) AND ($3::date IS NULL OR created_at<(($3::date+1)::timestamp AT TIME ZONE 'UTC'))"
LIST="SELECT a.id,a.action,a.created_at,COALESCE(u.display_name,'system'),a.details FROM {table} a LEFT JOIN users u ON u.id=a.actor_id WHERE strpos(lower(a.action||' '||COALESCE(u.username,'')||' '||COALESCE(u.display_name,'')),lower($1))>0 AND ($4='' OR strpos(lower(a.action),lower($4))>0) AND ($5::date IS NULL OR a.created_at>=($5::date::timestamp AT TIME ZONE 'UTC')) AND ($6::date IS NULL OR a.created_at<(($6::date+1)::timestamp AT TIME ZONE 'UTC')) ORDER BY a.created_at DESC,a.id LIMIT $3 OFFSET $2"
RETENTION='DELETE FROM {table} WHERE created_at<now()-make_interval(days=>$1)'
INSERT="INSERT INTO {table}(id,actor_id,class_id,action,details,created_at) SELECT md5('audit-write-'||$1||'-'||i)::uuid,CASE WHEN i%10=0 THEN NULL ELSE md5('audit-user-'||(i%10000+1))::uuid END,CASE WHEN i%5=0 THEN NULL ELSE md5('audit-class-'||(i%500+1))::uuid END,'class_settings_updated',jsonb_build_object('fixture',true,'ordinal',i,'note',repeat('synthetic audit detail ',i%10+1)),now() FROM generate_series(1,500) i"


def psql(container,sql):
    r=subprocess.run(['docker','exec','-i',container,'psql','-X','-U','fixture_bench','-d','fixture_bench','-v','ON_ERROR_STOP=1','-qAt'],input=sql,text=True,stdout=subprocess.PIPE,stderr=subprocess.PIPE,check=False)
    if r.returncode:raise RuntimeError(f'Isolated synthetic SQL failed ({r.returncode}): {r.stderr[-3000:]}')
    return r.stdout


def args(values):
    return ','.join('NULL' if v is None else str(v) if isinstance(v,int) else "'"+str(v).replace("'","''")+"'" for v in values)


def capture(s,a,b):
    i=s.index(a)+len(a);j=s.index(b,i);return s[i:j].strip()


def walk(node):
    yield node
    for child in node.get('Plans',[]):yield from walk(child)


def plan_summary(raw):
    root=raw[0]['Plan'];return {'nodes':[n['Node Type'] for n in walk(root)],'indexes':[n['Index Name'] for n in walk(root) if 'Index Name' in n],
        'exec_ms':raw[0]['Execution Time'],'shared_hit_blocks':root.get('Shared Hit Blocks',0),'shared_read_blocks':root.get('Shared Read Blocks',0),
        'wal_bytes':root.get('WAL Bytes',0),'wal_records':root.get('WAL Records',0)}


def summarize(container,out,case,mode,sql,params,values,kind='read',rounds=12):
    q={arm:sql.replace('{table}','audit_'+arm) for arm in ('both','compound')}
    commands=['BEGIN;',f'SET LOCAL plan_cache_mode={mode};',"SET LOCAL timezone='Asia/Tokyo';"]
    for arm in q:commands.append('PREPARE audit_bench_'+arm+('('+params+')' if params else '')+' AS '+q[arm]+';')
    def execute(arm,v=values):return 'EXECUTE audit_bench_'+arm+('('+args(v)+')' if v else '')
    both=execute('both');comp=execute('compound')
    if kind=='read':
        for arm in q:commands.extend([r'\echo __'+arm.upper()+'_RESULT__',execute(arm)+';',r'\echo __'+arm.upper()+'_RESULT_END__'])
    elif kind=='delete':
        commands.extend([r'\echo __BOTH_RESULT__',"SELECT count(*) FROM audit_both WHERE created_at<now()-make_interval(days=>365);",r'\echo __BOTH_RESULT_END__',r'\echo __COMPOUND_RESULT__',"SELECT count(*) FROM audit_compound WHERE created_at<now()-make_interval(days=>365);",r'\echo __COMPOUND_RESULT_END__'])
    for arm in q:
        if kind=='delete':commands.append('SAVEPOINT audit_fixture;')
        commands.extend([r'\echo __'+arm.upper()+'_PLAN__','EXPLAIN (ANALYZE, BUFFERS, WAL, TIMING OFF, FORMAT JSON) '+execute(arm)+';',r'\echo __'+arm.upper()+'_PLAN_END__'])
        if kind=='delete':commands.extend(['ROLLBACK TO SAVEPOINT audit_fixture;','RELEASE SAVEPOINT audit_fixture;'])
    if kind=='read':commands.extend([both+';',comp+';',both+';',comp+';'])
    # PostgreSQL can normalize both otherwise-identical list query shapes to one query ID.
    # Use an isolated PGSTAT sample for each labeled ABBA execution instead of guessing the arm
    # from retained query text. The reset and stats read occur outside the timed SQL statement.
    seq={'both':0,'compound':0}
    stats_sql="""SELECT COALESCE(jsonb_agg(jsonb_build_object('calls',calls,'total_exec_time',total_exec_time,'mean_exec_time',mean_exec_time,'shared_blks_hit',shared_blks_hit,'shared_blks_read',shared_blks_read,'wal_records',wal_records,'wal_fpi',wal_fpi,'wal_bytes',wal_bytes)), '[]'::jsonb) FROM pg_stat_statements WHERE (query ILIKE '%audit_both%' OR query ILIKE '%audit_compound%') AND query NOT ILIKE '%pg_stat_statements%' AND calls>=1;"""
    for block in range(rounds):
        for arm in (('both','compound','compound','both') if block%2==0 else ('compound','both','both','compound')):
            seq[arm]+=1;v=[seq[arm]] if kind=='insert' else values
            if kind=='delete':commands.append('SAVEPOINT audit_fixture;')
            commands.extend(['SELECT pg_stat_statements_reset();',r'\timing on',r'\echo __ARM__ '+arm,execute(arm,v)+';',r'\timing off',r'\echo __PGSTAT_GROUP__ '+arm,stats_sql,r'\echo __PGSTAT_GROUP_END__'])
            if kind=='delete':commands.extend([r'\echo __AUX__','ROLLBACK TO SAVEPOINT audit_fixture;','RELEASE SAVEPOINT audit_fixture;'])
    calls=rounds*2;commands.append('COMMIT;')
    output=psql(container,'\n'.join(commands)+'\n');(out/f'{mode}-{case}.log').write_text(output,encoding='utf8')
    equal=None
    if kind in ('read','delete'):
        a=capture(output,'__BOTH_RESULT__','__BOTH_RESULT_END__');b=capture(output,'__COMPOUND_RESULT__','__COMPOUND_RESULT_END__');assert a==b,(mode,case,'mismatched results');equal=len(a.splitlines()) if kind=='read' and case.startswith('list') else int(a)
    plans={arm:json.loads(capture(output,'__'+arm.upper()+'_PLAN__','__'+arm.upper()+'_PLAN_END__')) for arm in q}
    (out/f'{mode}-{case}-plans.json').write_text(json.dumps(plans,indent=2),encoding='utf8')
    groups=re.findall(r'^__PGSTAT_GROUP__ (both|compound)\s*\n(.*?)\n__PGSTAT_GROUP_END__\s*$',output,re.MULTILINE|re.DOTALL)
    assert len(groups)==2*calls,(case,'missing per-execution PGSTAT groups',len(groups))
    grouped={arm:[] for arm in q}
    for arm,raw in groups:
        entries=json.loads(raw);assert sum(x['calls'] for x in entries)==1,(case,arm,'ambiguous isolated stats',entries)
        grouped[arm].extend(entries)
    metrics={}
    for arm in q:
        stat=grouped[arm];n=sum(x['calls'] for x in stat);assert n==calls,(case,arm,n,calls)
        total=sum(x['total_exec_time'] for x in stat);metrics[arm]={'calls':n,'mean_exec_ms':total/n,'total_exec_ms':total,'shared_hit_blocks':sum(x['shared_blks_hit'] for x in stat),'shared_read_blocks':sum(x['shared_blks_read'] for x in stat),'wal_bytes':sum(x['wal_bytes'] for x in stat),'wal_records':sum(x['wal_records'] for x in stat),'wal_fpi':sum(x['wal_fpi'] for x in stat)}
    timing={arm:[] for arm in q};arm=None
    for line in output.splitlines():
        if line.startswith('__ARM__ '):arm=line.split()[-1]
        elif line.startswith('__AUX__') or line.startswith('__PGSTAT_GROUP__'):arm=None
        elif arm and (m:=re.match(r'Time: ([0-9.]+) ms',line)):
            timing[arm].append(float(m.group(1)));arm=None
    for arm,values_ in timing.items():
        if len(values_)==calls:
            metrics[arm].update(client_p50_ms=statistics.median(values_),client_p95_ms=sorted(values_)[math.ceil(.95*calls)-1])
    result={'mode':mode,'case':case,'kind':kind,'equal_result_count_or_page_rows':equal,'plans':{arm:plan_summary(v) for arm,v in plans.items()},'pgstat':metrics};print(json.dumps(result),flush=True);return result


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--container',required=True);parser.add_argument('--out',required=True);a=parser.parse_args()
    if not re.fullmatch(r'sc-audit-index-bench-[0-9]+-[0-9]+',a.container):raise ValueError('Only dedicated synthetic fixture container supported')
    out=Path(a.out);out.mkdir(parents=True,exist_ok=True);setup=psql(a.container,SETUP);(out/'setup.log').write_text(setup,encoding='utf8');meta=json.loads(next(x for x in reversed(setup.splitlines()) if x.startswith('{')));assert meta['both_rows']==meta['compound_rows']==300000 and meta['timescale_version'];print(json.dumps(meta),flush=True)
    today=dt.datetime.now(dt.timezone.utc).date();day=(today-dt.timedelta(days=7)).isoformat();month=(today-dt.timedelta(days=30)).isoformat();year=(today-dt.timedelta(days=365)).isoformat(); end=today.isoformat()
    cases=[('count_all',COUNT_ALL,'',[]),('count_day',COUNT_FILTER,'text,date,date',['',day,day]),('count_30',COUNT_FILTER,'text,date,date',['',month,end]),('count_30_action',COUNT_FILTER,'text,date,date',['class_settings_updated',month,end]),('count_365',COUNT_FILTER,'text,date,date',['',year,end]),('list_default',LIST,'text,bigint,bigint,text,date,date',['',0,50,'',None,None]),('list_day',LIST,'text,bigint,bigint,text,date,date',['',0,50,'',day,day]),('list_30_action',LIST,'text,bigint,bigint,text,date,date',['',0,50,'class_settings_updated',month,end])]
    results=[]
    for mode in ('force_custom_plan','force_generic_plan'):
        for case,sql,params,values in cases:results.append(summarize(a.container,out,case,mode,sql,params,values))
    results.append(summarize(a.container,out,'retention_365','force_custom_plan',RETENTION,'integer',[365],kind='delete',rounds=6))
    results.append(summarize(a.container,out,'insert_batch_500','force_custom_plan',INSERT,'integer',[0],kind='insert',rounds=12))
    final=json.loads(psql(a.container,"SELECT jsonb_build_object('both_rows',(SELECT count(*) FROM audit_both),'compound_rows',(SELECT count(*) FROM audit_compound),'both_total',pg_total_relation_size('audit_both'),'compound_total',pg_total_relation_size('audit_compound'),'both_indexes',pg_indexes_size('audit_both'),'compound_indexes',pg_indexes_size('audit_compound'));"));assert final['both_rows']==final['compound_rows']==312500
    (out/'summary.json').write_text(json.dumps({'synthetic_only':True,'database_and_initial_sizes':meta,'results':results,'final_sizes':final},indent=2),encoding='utf8');print(json.dumps(final),flush=True);print('PASS equivalent read/retention results, same insert count and real PGSTAT/WAL/index evidence',flush=True)

if __name__=='__main__':main()
