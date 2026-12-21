"""Isolated synthetic PostgreSQL test of teaching report CTE materialization. No product schema/logic modification."""
import argparse, hashlib, json, re, statistics, subprocess
from pathlib import Path

ROOT=Path(__file__).resolve().parents[1]
SOURCE=(ROOT/'backend/src/teaching_reports.rs').read_text(encoding='utf8')
PREDICATE=re.search(r'let predicate = "([^"]+)";',SOURCE).group(1)
TEMPLATE=re.search(r'"(WITH matching AS MATERIALIZED \(.+?\) FROM totals)"',SOURCE,re.S).group(1)
assert 'generated_at' in PREDICATE and 'scope_class_id' in PREDICATE
assert 'count(*) AS total FROM matching' in TEMPLATE and 'ORDER BY sort_value {direction},id' in TEMPLATE
def psql(container,sql):
    r=subprocess.run(['docker','exec','-i',container,'psql','-X','-U','fixture_bench','-d','fixture_bench','-v','ON_ERROR_STOP=1','-qAt'],input=sql,text=True,stdout=subprocess.PIPE,stderr=subprocess.PIPE)
    if r.returncode: raise RuntimeError(r.stderr[-2000:])
    return r.stdout
def capture(t,a,b): return t.split(a,1)[1].split(b,1)[0].strip()
def args(v): return ','.join('NULL' if x is None else str(x) if isinstance(x,int) else "'"+x.replace("'","''")+"'" for x in v)
def walk(n):
    yield n
    for c in n.get('Plans',[]): yield from walk(c)
def setup(container):
    schema=(ROOT/'backend/migrations/20261206003300_teaching_reports.sql').read_text(encoding='utf8')
    sql="""CREATE EXTENSION IF NOT EXISTS timescaledb;
CREATE EXTENSION IF NOT EXISTS pg_stat_statements;
CREATE TABLE users(id uuid PRIMARY KEY);
CREATE TABLE classes(id uuid PRIMARY KEY,name text NOT NULL);
INSERT INTO classes SELECT md5('fixture-class-'||i)::uuid,'Class '||i FROM generate_series(1,200) i;
"""+schema
    psql(container,sql)
def insert(container,start,end):
    sql=f"""INSERT INTO teaching_reports(id,name,period,class_id,time_zone,starts_on,ends_on,payload,generated_at)
SELECT md5('report-'||i)::uuid,'Report '||i, (ARRAY['weekly','monthly','semester','custom'])[1+i%4],
CASE WHEN i%8=0 OR i%17=0 THEN NULL ELSE md5('fixture-class-'||(1+i%200))::uuid END,
'Asia/Tokyo',date '2024-01-01'+i%1000,date '2024-01-08'+i%1000,
CASE WHEN i%13=0 THEN jsonb_build_object('overview',jsonb_build_object('students',i%100),'detail',repeat(md5(i::text),60),'scope_name',CASE WHEN i%8=0 THEN '全校' ELSE 'Historical class '||i%200 END)
ELSE jsonb_build_object('overview',jsonb_build_object('students',i%100),'detail',repeat(md5(i::text),60),'scope_name',CASE WHEN i%8=0 THEN '全校' ELSE 'Historical class '||i%200 END,'scope_class_id',CASE WHEN i%8=0 THEN NULL ELSE md5('fixture-class-'||(1+i%200))::uuid::text END) END,
timestamptz '2024-01-01 00:00:00+00'+(i%1096)*interval '1 day'+(i%86400)*interval '1 second'
FROM generate_series({start},{end}) i;
VACUUM ANALYZE teaching_reports;
VACUUM ANALYZE classes;
"""
    psql(container,sql)
def trial(container,size,mode,case,column,direction,vals,out):
    query=TEMPLATE.replace('{predicate}',PREDICATE).replace('{column}',column).replace('{direction}',direction)
    queries={'old':query,'new':query.replace('AS MATERIALIZED','AS NOT MATERIALIZED',1)}
    assert queries['new']!=queries['old'] and queries['new'].replace('AS NOT MATERIALIZED','AS MATERIALIZED',1)==queries['old']
    commands=['BEGIN ISOLATION LEVEL REPEATABLE READ;',f'SET LOCAL plan_cache_mode={mode};',"SET LOCAL timezone='Asia/Tokyo';"]
    for arm,q in queries.items(): commands.append(f'PREPARE report_{arm}(text,text,text,bigint,bigint,date,date) AS '+q+';')
    def run(arm): return f'EXECUTE report_{arm}({args(vals)});'
    for arm in queries:
        commands += [r'\echo __'+arm.upper()+'_RESULT__',run(arm),r'\echo __'+arm.upper()+'_RESULT_END__',r'\echo __'+arm.upper()+'_PLAN__','EXPLAIN (ANALYZE, BUFFERS, TIMING OFF, FORMAT JSON) '+run(arm),r'\echo __'+arm.upper()+'_PLAN_END__']
    for arm in ('old','new','new','old'): commands.append(run(arm))
    stats="""SELECT COALESCE(jsonb_agg(jsonb_build_object('calls',calls,'total_exec_time',total_exec_time,'shared_blks_hit',shared_blks_hit,'shared_blks_read',shared_blks_read,'temp_blks_written',temp_blks_written)), '[]'::jsonb) FROM pg_stat_statements WHERE query ILIKE '%FROM teaching_reports r%' AND query NOT ILIKE '%pg_stat_statements%' AND calls>=1;"""
    for block in range(6):
        for arm in (('old','new','new','old') if block%2==0 else ('new','old','old','new')):
            commands += ['SELECT pg_stat_statements_reset();',r'\echo __PGSTAT_GROUP__ '+arm,run(arm),r'\echo __PGSTAT_RESULT_END__',stats,r'\echo __PGSTAT_GROUP_END__']
    commands.append('COMMIT;')
    result=psql(container,'\n'.join(commands))
    prefix=f'{size}-{mode}-{case}'
    a=json.loads(capture(result,'__OLD_RESULT__','__OLD_RESULT_END__'));b=json.loads(capture(result,'__NEW_RESULT__','__NEW_RESULT_END__'));assert a==b,(prefix,'not identical')
    plans={arm:json.loads(capture(result,'__'+arm.upper()+'_PLAN__','__'+arm.upper()+'_PLAN_END__')) for arm in queries}
    (out/(prefix+'-plans.json')).write_text(json.dumps(plans,indent=2),encoding='utf8')
    records={arm:[] for arm in queries}
    groups=re.findall(r'^__PGSTAT_GROUP__ (old|new)\s*\n(.*?)\n__PGSTAT_RESULT_END__\s*\n(.*?)\n__PGSTAT_GROUP_END__$',result,re.M|re.S)
    assert len(groups)==24,(prefix,'missing groups',len(groups))
    for arm,page,stats_text in groups:
        assert json.loads(page)==a,(prefix,arm,'repeat mismatch')
        entries=json.loads(stats_text);assert sum(e['calls'] for e in entries)==1,(prefix,arm,entries)
        records[arm].extend(entries)
    metrics={}
    for arm,rows in records.items():
        n=sum(x['calls'] for x in rows);assert n==12
        p=plans[arm][0]['Plan']
        metrics[arm]={'calls':n,'mean_ms':sum(x['total_exec_time'] for x in rows)/n,'shared_hits':sum(x['shared_blks_hit'] for x in rows),'shared_reads':sum(x['shared_blks_read'] for x in rows),'temp_written':sum(x['temp_blks_written'] for x in rows),'nodes':[n['Node Type'] for n in walk(p)],'indexes':[n['Index Name'] for n in walk(p) if 'Index Name' in n]}
    row={'size':size,'mode':mode,'case':case,'total':a['total'],'page_rows':len(a['items']),'pgstat':metrics}
    print(json.dumps(row,ensure_ascii=False),flush=True)
    return row
def main():
    p=argparse.ArgumentParser();p.add_argument('--container',required=True);p.add_argument('--out',required=True);a=p.parse_args()
    if not re.fullmatch(r'sc-report-plan-bench-[0-9]+-[0-9]+',a.container): raise ValueError('only dedicated synthetic container')
    out=Path(a.out);out.mkdir(parents=True,exist_ok=True)
    setup(a.container);rows=[]
    cases=[
        ('default','r.generated_at','DESC',['','','',0,50,None,None]),
        ('deep_page','r.generated_at','DESC',['','','',500,50,None,None]),
        ('date_period','r.generated_at','DESC',['weekly','','',0,50,'2025-03-01','2025-03-31']),
        ('scope_search','r.generated_at','DESC',['','Historical class 12','class',0,50,None,None]),
        ('scope_order',"COALESCE(r.payload->>'scope_name',c.name,'全校')",'ASC',['','','class',0,50,None,None]),
        ('business_start','r.starts_on','ASC',['monthly','','',0,50,None,None]),
    ]
    start=1
    for size in (1200,60000):
        insert(a.container,start,size);start=size+1
        assert int(psql(a.container,'SELECT count(*) FROM teaching_reports;'))==size
        for mode in ('force_custom_plan','force_generic_plan'):
            for case,column,direction,vals in cases: rows.append(trial(a.container,size,mode,case,column,direction,vals,out))
    meta=json.loads(psql(a.container,"SELECT jsonb_build_object('postgres',current_setting('server_version'),'timescale',(SELECT extversion FROM pg_extension WHERE extname='timescaledb'),'pgstat',(SELECT extversion FROM pg_extension WHERE extname='pg_stat_statements'));"))
    (out/'summary.json').write_text(json.dumps({'source_sha256':hashlib.sha256(SOURCE.encode()).hexdigest(),'template_sha256':hashlib.sha256(TEMPLATE.encode()).hexdigest(),'database':meta,'results':rows},indent=2),encoding='utf8')
    print(json.dumps(meta));assert len(rows)==24;print('PASS identical results, same transaction snapshot, PGSTAT; synthetic only')
if __name__=='__main__':main()
