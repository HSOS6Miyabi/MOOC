"""Only synthetic collection directory index comparison; never opens an app or user database."""
import hashlib, json, math, os, re, statistics, time, uuid
from pathlib import Path
import psycopg
from psycopg import sql
from psycopg.conninfo import conninfo_to_dict
BASE='e594863af3c4ff7b319d7bf57b9d091fa62bb6e2'
ROOT=Path(__file__).resolve().parents[3]
source=(ROOT/'backend/src/content.rs').read_text(encoding='utf-8')
query=re.search(r'query_scalar\("(SELECT to_jsonb\(c\).*?ORDER BY c.created_at DESC,c.id DESC LIMIT \$4 OFFSET \$5)"\)',source).group(1)
assert query.count('$1')==2 and '$2' in query and '$3' in query
DDL="""
CREATE TABLE users(id uuid PRIMARY KEY,display_name text NOT NULL,username text NOT NULL,avatar_asset_id uuid);
CREATE TABLE collections(id uuid PRIMARY KEY,owner_id uuid NOT NULL REFERENCES users(id),kind text NOT NULL CHECK(kind IN ('course','resource')),name text NOT NULL,description text NOT NULL DEFAULT '',published boolean NOT NULL DEFAULT false,created_at timestamptz NOT NULL DEFAULT now(),deleted boolean NOT NULL DEFAULT false,deleted_at timestamptz,purged_at timestamptz);
CREATE TABLE collaborators(collection_id uuid REFERENCES collections(id),user_id uuid REFERENCES users(id),PRIMARY KEY(collection_id,user_id));
CREATE INDEX collaborators_user_collection_idx ON collaborators(user_id,collection_id);
CREATE INDEX collections_retention_due ON collections(deleted_at) WHERE deleted AND purged_at IS NULL;
"""
INDEXES=['CREATE INDEX candidate_owner_time ON collections(owner_id,created_at DESC,id DESC) WHERE purged_at IS NULL','CREATE INDEX candidate_global_time ON collections(created_at DESC,id DESC) WHERE purged_at IS NULL']

def p95(x):return sorted(x)[max(0,math.ceil(len(x)*.95)-1)]
def med(x):return statistics.median(x)
def user(n):return uuid.UUID(hashlib.md5(f'user{n}'.encode()).hexdigest())

def call(c,owner,admin,deleted,limit,offset,explain=False):
    args=sql.SQL(',').join(map(sql.Literal,(user(owner),admin,deleted,limit,offset)))
    cmd=sql.SQL(('EXPLAIN (ANALYZE,BUFFERS,WAL,FORMAT JSON) ' if explain else '')+'EXECUTE directory({})').format(args)
    return c.execute(cmd).fetchall()

def stat(c):
    d={}
    for q,n,ms,rows,wal,hit,read in c.execute("SELECT query,calls,total_exec_time,rows,wal_bytes,shared_blks_hit,shared_blks_read FROM pg_stat_statements WHERE dbid=(SELECT oid FROM pg_database WHERE datname=current_database())"):
        norm=' '.join(q.lower().split())
        kind='directory' if norm.startswith('prepare directory') or norm.startswith('select to_jsonb(c)') else 'insert' if norm.startswith('insert into collections') else 'soft-delete' if norm.startswith('update collections set deleted') else None
        if kind:
            x=d.setdefault(kind,[0,0.,0,0,0,0]); vals=[n,ms,rows,wal,hit,read]
            for i,v in enumerate(vals):x[i]+=float(v) if i==1 else int(v)
    return d

def delta(a,b):return {k:[round(b.get(k,[0]*6)[i]-a.get(k,[0]*6)[i],6) for i in range(6)] for k in ('directory','insert','soft-delete')}

def init(c,n,arm):
    c.execute('DROP TABLE IF EXISTS collaborators,collections,users CASCADE')
    for s in DDL.split(';'):
        if s.strip():c.execute(s)
    c.execute("INSERT INTO users SELECT md5('user'||i)::uuid,'Fixture '||i,'synthetic-'||i,NULL FROM generate_series(1,1000) i")
    c.execute("INSERT INTO collections SELECT md5('collection'||i)::uuid,md5('user'||CASE WHEN i%5=0 THEN 1 ELSE (i%999)+2 END)::uuid,'course','Fixture '||i,repeat('x',80),true,'2025-01-01 UTC'::timestamptz+make_interval(secs=>(i/4)),i%11=0,CASE WHEN i%11=0 THEN '2025-02-01 UTC'::timestamptz END,CASE WHEN i%121=0 THEN '2025-03-01 UTC'::timestamptz END FROM generate_series(1,%s) i",(n,))
    c.execute("INSERT INTO collaborators SELECT md5('collection'||i)::uuid,md5('user2')::uuid FROM generate_series(1,%s) i WHERE i%101=0 UNION SELECT md5('collection'||i)::uuid,md5('user1')::uuid FROM generate_series(1,%s) i WHERE i%11=0",(n,n))
    if arm=='B':
        for s in INDEXES:c.execute(s)
    for t in ('users','collections','collaborators'):c.execute(sql.SQL('VACUUM (ANALYZE) {}').format(sql.Identifier(t)))
    c.execute('DEALLOCATE ALL');c.execute('PREPARE directory(uuid,boolean,boolean,bigint,bigint) AS '+query)

def result_key(rows):return hashlib.sha256(json.dumps(rows,sort_keys=True,default=str,ensure_ascii=False).encode()).hexdigest()
def main():
    dsn=os.environ['SC_COLLECTION_FIXTURE_DSN'];p=conninfo_to_dict(dsn)
    assert p.get('host')=='127.0.0.1' and not p.get('hostaddr') and not p.get('service') and p.get('dbname')=='sc_collection_fixture' and p.get('user')=='sc_fixture' and p.get('port')=='5432'
    with psycopg.connect(dsn,autocommit=True,connect_timeout=5,options='-c statement_timeout=15000 -c lock_timeout=3000 -c timezone=UTC') as c:
        assert c.execute('SELECT current_database(),current_user').fetchone()==('sc_collection_fixture','sc_fixture')
        assert c.execute("SELECT count(*) FROM pg_tables WHERE schemaname='public'").fetchone()==(0,)
        assert {'timescaledb','pg_stat_statements'}<=set(x[0] for x in c.execute('SELECT extname FROM pg_extension'))
        assert 'pg_stat_statements' in c.execute('SHOW shared_preload_libraries').fetchone()[0]
        baseline={};results=[]
        for n in (10000,100000):
            for armno,arm in enumerate('ABBA'):
                init(c,n,arm);scenarios=[('sparse',2,False,False,50,0),('sparse_deleted',2,False,True,50,0),('dense',1,False,False,50,0),('dense_deleted_ties',1,False,True,50,50),('admin',1,True,False,50,0),('admin_deleted_ties',1,True,True,50,50),('empty_page',3,False,False,50,n)]
                reads={};before=stat(c)
                for plan in ('force_custom_plan','force_generic_plan'):
                    c.execute('SET plan_cache_mode='+plan)
                    for label,*args in scenarios:
                        key=(n,label);rows=call(c,*args);digest=result_key(rows)
                        if key not in baseline:baseline[key]=digest
                        assert baseline[key]==digest,(n,arm,plan,label)
                        assert len(rows)<=args[-2]
                        # The untouched query's page and complete payload must remain byte-equivalent.
                        # This also checks live/deleted/purged visibility and equal-timestamp ordering.
                        vals=[]
                        for _ in range(12):
                            t=time.perf_counter();assert result_key(call(c,*args))==digest;vals.append((time.perf_counter()-t)*1000)
                        exp=call(c,*args,explain=True)[0][0][0];node=exp['Plan']
                        reads[plan+'/'+label]={'p50_ms':med(vals),'p95_ms':p95(vals),'buffers_hit':node.get('Shared Hit Blocks',0),'buffers_read':node.get('Shared Read Blocks',0),'exec_ms':exp['Execution Time'],'plan':node['Node Type']}
                after=stat(c);reads_stat=delta(before,after)
                assert reads_stat['directory'][0]>0,reads_stat
                size=c.execute("SELECT pg_total_relation_size('collections'),pg_indexes_size('collections')").fetchone()
                before=stat(c);wal0=c.execute('SELECT pg_current_wal_lsn()').fetchone()[0];write=[]
                for i in range(200):
                    t=time.perf_counter()
                    with c.transaction():
                        c.execute("INSERT INTO collections(id,owner_id,kind,name,created_at) VALUES(md5('new'||%s::text)::uuid,md5('user1')::uuid,'course','fixture write','2026-01-01 UTC')",(i,))
                        c.execute("UPDATE collections SET deleted=true,deleted_at='2026-01-02 UTC' WHERE id=md5('new'||%s::text)::uuid",(i,))
                    write.append((time.perf_counter()-t)*1000)
                after=stat(c);writes_stat=delta(before,after);assert writes_stat['insert'][0]==200 and writes_stat['soft-delete'][0]==200,writes_stat
                wal=int(c.execute('SELECT pg_wal_lsn_diff(pg_current_wal_lsn(),%s)',(wal0,)).fetchone()[0]);rec={'size':n,'arm':arm,'armno':armno,'size_table_total_index_bytes':size,'read':reads,'read_pgstat_calls_exec_rows_wal_hit_read':reads_stat,'write_pgstat_calls_exec_rows_wal_hit_read':writes_stat,'write_p50_ms':med(write),'write_p95_ms':p95(write),'write_cluster_wal_bytes':wal};results.append(rec);print(json.dumps(rec),flush=True)
        for n in (10000,100000):
            a=[x for x in results if x['size']==n and x['arm']=='A'];b=[x for x in results if x['size']==n and x['arm']=='B'];old=med([x['write_p95_ms'] for x in a]);new=med([x['write_p95_ms'] for x in b]);wa=med([sum(x['write_pgstat_calls_exec_rows_wal_hit_read'][k][3] for k in ('insert','soft-delete')) for x in a]);wb=med([sum(x['write_pgstat_calls_exec_rows_wal_hit_read'][k][3] for k in ('insert','soft-delete')) for x in b]);print(json.dumps({'size':n,'write_p95_baseline_candidate_ms':[old,new],'exact_statement_wal_baseline_candidate_bytes':[wa,wb],'strict_write_gate':new<=old and wb<=wa,'decision':'REVIEW ONLY' if new<=old and wb<=wa else 'HOLD: no strict write non-regression'}),flush=True)
if __name__=='__main__':main()
