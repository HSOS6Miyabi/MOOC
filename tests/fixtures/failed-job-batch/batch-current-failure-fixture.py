"""Independent native Timescale test-only current-failure adapter, not product.
Uses sole existing generic jobs event trigger and exact job/alert DDL, empty FK stubs.
Requires isolated, fresh loopback DB, existing Timescale/PGSTAT extensions, synthetic fixture role.
No app, users, real jobs, identity data or execution. ABBA is modest 10 progress writes/sec.
"""
import argparse
import hashlib
import json
import math
import os
from pathlib import Path
import statistics
import threading
import time
import uuid

CHANNEL = 'smartcourse_job_event_v1'
PREFIX = 'job:'
SCAN = "INSERT INTO security_alerts(kind,dedup_key,message,created_at,last_seen) SELECT 'job_failed',id::text||':'||updated_at::text,'后台任务失败：'||kind||' ('||id::text||')',updated_at,updated_at FROM jobs WHERE status='failed' AND updated_at>now()-interval '1 day' ON CONFLICT(kind,dedup_key) DO NOTHING"
BATCH = SCAN.replace(" ON CONFLICT", " AND id=ANY(%s::uuid[]) ON CONFLICT")
KEYS = "SELECT dedup_key FROM security_alerts WHERE kind='job_failed'"
CURRENT = "SELECT id::text||':'||updated_at::text FROM jobs WHERE status='failed' AND updated_at>now()-interval '1 day'"
ROOT = Path(__file__).resolve().parent

def uid(n):
    return uuid.uuid5(uuid.NAMESPACE_URL, 'sc-current-failed-job-fixture/'+str(n))

def percentile(xs, q):
    assert xs
    return sorted(xs)[max(0, math.ceil(len(xs)*q)-1)]

class Inbox:
    def __init__(self, db, limit=64, size=32):
        self.db, self.limit, self.size = db, limit, size
        self.ids=set(); self.dirty=False; self.enabled=True
        self.scans=0; self.batches=0
    def offer(self, payload):
        if not payload.startswith(PREFIX): return
        key=uuid.UUID(payload[len(PREFIX):])
        if not self.enabled or self.dirty: return
        if key not in self.ids and len(self.ids)>=self.limit:
            self.ids.clear(); self.dirty=True; return
        self.ids.add(key)
    def reconcile(self):
        if not self.enabled: return
        self.db.execute(SCAN);self.scans+=1
    def flush(self):
        if not self.enabled:
            self.ids.clear();self.dirty=False;return []
        if self.dirty:
            self.reconcile();self.dirty=False;self.ids.clear();return None
        keys=sorted(self.ids);self.ids.clear()
        for i in range(0,len(keys),self.size):
            self.db.execute(BATCH,(keys[i:i+self.size],));self.batches+=1
        return keys
    def policy(self, enabled):
        old=self.enabled;self.enabled=enabled
        if not enabled:self.ids.clear();self.dirty=False
        elif not old:self.reconcile()

def protocol_selftest():
    class Fake:
        def __init__(self):self.calls=[]
        def execute(self,s,p=None):self.calls.append((s,p))
    f=Fake();q=Inbox(f,limit=4,size=2)
    q.offer('other:'+str(uid(0)));assert q.flush()==[] and not f.calls
    for n in [0,0,1,2]:q.offer(PREFIX+str(uid(n)))
    assert q.flush()==sorted([uid(0),uid(1),uid(2)]) and len(f.calls)==2
    assert all(c[0]==BATCH and len(c[1][0])<=2 for c in f.calls)
    for n in range(6):q.offer(PREFIX+str(uid(n)))
    assert q.dirty and not q.ids and q.flush() is None and f.calls[-1][0]==SCAN
    q.policy(False);q.offer(PREFIX+str(uid(0)));assert q.flush()==[]
    n=len(f.calls);q.policy(True);assert len(f.calls)==n+1 and f.calls[-1][0]==SCAN
    assert percentile([1,2,3,4],.95)==4
    print('PASS bounded inbox pure model duplicate/chunk/overflow/enable; not native PG')

def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('--selftest',action='store_true')
    parser.add_argument('--idle-seconds',type=int,default=125)
    args=parser.parse_args()
    if args.selftest:protocol_selftest();return
    assert 121<=args.idle_seconds<=140
    import psycopg
    from psycopg.conninfo import conninfo_to_dict
    dsn=os.environ['SC_BATCH_FIXTURE_DSN'];parts=conninfo_to_dict(dsn)
    assert parts.get('host')=='127.0.0.1' and not parts.get('hostaddr') and not parts.get('service')
    assert parts.get('dbname')=='sc_batch_job_fixture' and parts.get('user')=='sc_fixture' and parts.get('port','').isdigit()
    def connect():return psycopg.connect(dsn,autocommit=True,connect_timeout=5,options='-c statement_timeout=10000 -c lock_timeout=3000')
    def listen():
        c=connect();c.execute('LISTEN '+CHANNEL);return c
    def events(c,timeout=.25,maximum=256):return [x.payload for x in c.notifies(timeout=timeout,stop_after=maximum)]
    def keys(c):return {row[0] for row in c.execute(KEYS)}
    def current(c):return {row[0] for row in c.execute(CURRENT)}
    def set_failed(c,n):c.execute("UPDATE jobs SET status='failed',updated_at=clock_timestamp() WHERE id=%s",(uid(n),))
    def insert(c,n,status='running',age=0):c.execute("INSERT INTO jobs(id,kind,payload,status,progress,updated_at) VALUES(%s,'media',%s::jsonb,%s,0,clock_timestamp()-make_interval(secs=>%s))",(uid(n),'{}',status,age))
    def ensure_alerts(c,prior=set()):assert keys(c)==prior|current(c),(len(keys(c)),len(prior|current(c)))
    def feed(q,listener,want=None):
        es=events(listener,2 if want else .25,want or 256)
        for e in es:q.offer(e)
        if want is not None:assert len(es)==want,(len(es),want)
        return es
    def snap(c):
        result={k:[0,0.,0,0] for k in ('scan','batch','progress','fail')}
        for query,calls,ms,rows,wal in c.execute("SELECT query,calls,total_exec_time,rows,wal_bytes FROM pg_stat_statements WHERE dbid=(SELECT oid FROM pg_database WHERE datname=current_database())"):
            t=' '.join(query.lower().split())
            if t.startswith('insert into security_alerts'):k='batch' if 'id=any(' in t.replace(' ','') else 'scan'
            elif t.startswith('update jobs set progress='):k='progress'
            elif t.startswith('update jobs set status='):k='fail'
            else:continue
            for i,v in enumerate((calls,ms,rows,wal)):result[k][i]+=float(v) if i==1 else int(v)
        return result
    def diff(a,b):return {k:[round(b[k][i]-a[k][i],6) for i in range(4)] for k in a}
    with connect() as writer,connect() as reader:
        assert writer.execute('SELECT current_database(),current_user').fetchone()==('sc_batch_job_fixture','sc_fixture')
        # Docker publishes only the host loopback port, while PostgreSQL sees the
        # current disposable container's separately verified internal address.
        from ipaddress import IPv4Address
        expected_server=IPv4Address(os.environ['SC_BATCH_FIXTURE_SERVER_ADDR'])
        assert expected_server.is_private and not expected_server.is_loopback and not expected_server.is_unspecified
        assert IPv4Address(writer.execute('SELECT host(inet_server_addr())').fetchone()[0])==expected_server
        assert {'timescaledb','pg_stat_statements'}<=set(x[0] for x in writer.execute('SELECT extname FROM pg_extension'))
        assert 'pg_stat_statements' in writer.execute('SHOW shared_preload_libraries').fetchone()[0]
        assert writer.execute("SELECT count(*) FROM pg_tables WHERE schemaname='public'").fetchone()[0]==0
        schema=(ROOT/'fixture-schema.sql').read_text(encoding='utf-8');manifest=json.loads((ROOT/'schema-source.json').read_text())
        assert hashlib.sha256(schema.encode()).hexdigest()==manifest['schema_sha256'] and schema.count('CREATE TRIGGER')==1
        statements=json.loads((ROOT/'fixture-statements.json').read_text(encoding='utf-8'))
        assert '\n\n'.join(statements)+'\n'==schema
        assert sum('CREATE TRIGGER' in statement for statement in statements)==1
        # Existing CONCURRENTLY indexes require separate autocommit DDL statements.
        for statement in statements:
            if not statement.startswith('-- Test-only.'):writer.execute(statement)
        assert writer.execute("SELECT count(*) FROM pg_trigger WHERE tgrelid='jobs'::regclass AND NOT tgisinternal").fetchone()[0]==1
        # Existing current state, not an outbox: listen before startup reconciliation.
        for n in range(1,96):insert(writer,n)
        set_failed(writer,1);insert(writer,96,'failed',90000)
        l=listen();q=Inbox(reader);q.reconcile();ensure_alerts(reader);assert len(keys(reader))==1
        prior=keys(reader)
        # Rollback has no delivered job event or alert.
        class Rollback(Exception):pass
        try:
            with writer.transaction():set_failed(writer,2);assert events(l,.2)==[];raise Rollback()
        except Rollback:pass
        assert events(l,.25)==[] and keys(reader)==prior
        # Commit, duplicate and non-failed ordinary completion.
        set_failed(writer,2);assert feed(q,l,1)==[PREFIX+str(uid(2))];q.flush();ensure_alerts(reader,prior)
        prior=keys(reader);q.offer(PREFIX+str(uid(2)));q.offer(PREFIX+str(uid(2)));q.flush();assert keys(reader)==prior
        writer.execute("UPDATE jobs SET status='completed',updated_at=clock_timestamp() WHERE id=%s",(uid(3),));feed(q,l,1);q.flush();assert keys(reader)==prior
        # Lost NOTIFY while disconnected, current failure persists, reconnect snapshot recovers.
        l.close();set_failed(writer,4);l=listen();q.reconcile();ensure_alerts(reader,prior)
        prior=keys(reader);q.policy(False);set_failed(writer,5);feed(q,l,1);q.flush();assert keys(reader)==prior
        q.policy(True);ensure_alerts(reader,prior);prior=keys(reader)
        # Bounded unique IDs overflow: one current-state compensation, not unbounded queue.
        with writer.transaction():
            for n in range(6,86):writer.execute('UPDATE jobs SET progress=0.2,updated_at=clock_timestamp() WHERE id=%s',(uid(n),))
            set_failed(writer,85)
        incoming=feed(q,l,80);assert len(set(incoming))==80 and q.dirty and len(q.ids)==0
        before=q.scans;assert q.flush() is None and q.scans==before+1;ensure_alerts(reader,prior)
        prior=keys(reader)
        # Transient failure then retry before current-state read: same limitation as old snapshot scan.
        set_failed(writer,86);writer.execute("UPDATE jobs SET status='queued',updated_at=clock_timestamp() WHERE id=%s",(uid(86),))
        feed(q,l);q.flush();assert keys(reader)==prior; q.reconcile();assert keys(reader)==prior
        # Explicit negative: updated_at-only changes do not emit the existing generic event;
        # old timestamp dedup scan can create a new alert while healthy event adapter alone cannot.
        writer.execute("UPDATE jobs SET updated_at=updated_at+interval '1 millisecond' WHERE id=%s",(uid(2),));assert events(l,.25)==[]
        q.flush();assert keys(reader)==prior
        q.reconcile();assert len(keys(reader))==len(prior)+1
        print('PASS commit/rollback/reconnect/duplicate/overflow/policy/expiry/current-state transient semantics; KNOWN NEGATIVE healthy generic event misses updated_at-only old dedup key until reconciliation',flush=True)
        # Actual healthy idle; no timer-triggered failed query. Existing PostgreSQL listener blocks.
        q.reconcile();assert events(l,.25)==[]
        b=snap(reader);t=time.monotonic();assert events(l,args.idle_seconds,1)==[];elapsed=time.monotonic()-t;a=snap(reader)
        assert elapsed>=120 and diff(b,a)['scan'][0]==0 and diff(b,a)['batch'][0]==0
        print(json.dumps({'idle_seconds':elapsed,'specified_scan_calls':diff(b,a)['scan'][0],'specified_batch_calls':diff(b,a)['batch'][0]}),flush=True);l.close()
        # Dedicated app-like workload: identical population, 600 progress commits and 12 rare terminal failures,
        # 60-second writer schedule and old scan once at deadline. Both modes consume existing generic events.
        measures=[]
        for arm,mode in enumerate(('A','B','B','A'),1):
            writer.execute('TRUNCATE security_alerts,jobs')
            with writer.transaction():
                for n in range(1000,6000):insert(writer,n,'running' if n<1080 else 'completed',age=(n%75000))
            writer.execute('ANALYZE jobs');reader.execute('ANALYZE security_alerts')
            ready=threading.Event();go=threading.Event();errors=[];delivered={};failures={};lock=threading.Lock();state={}
            def consume():
                try:
                    with connect() as db,listen() as subscriber:
                        adapter=Inbox(db);ready.set();assert go.wait(10);end=state['start']+65
                        while time.monotonic()<end:
                            wait=max(0,end-time.monotonic());es=events(subscriber,wait,1)
                            if not es:break
                            if mode=='A':continue
                            adapter.offer(es[0]);cutoff=min(end,time.monotonic()+.25)
                            while time.monotonic()<cutoff:
                                es=events(subscriber,max(0,cutoff-time.monotonic()),256)
                                if not es:break
                                for e in es:adapter.offer(e)
                            ids=adapter.flush();when=time.monotonic()
                            with lock:
                                for key in failures:
                                    if ids is None or key in ids:delivered.setdefault(key,when)
                        if mode=='B':assert not adapter.ids and not adapter.dirty
                        state['scans']=adapter.scans;state['batches']=adapter.batches
                except BaseException as e:errors.append(repr(e));ready.set()
            thread=threading.Thread(target=consume,daemon=True);thread.start();assert ready.wait(10) and not errors
            reader.execute(SCAN);assert not keys(reader);b=snap(reader);lsn0=reader.execute('SELECT pg_current_wal_lsn()').fetchone()[0]
            start=time.monotonic();state['start']=start;go.set();latencies=[]
            for i in range(600):
                due=start+i*.1;wait=due-time.monotonic()
                if wait>0:time.sleep(wait)
                t=time.monotonic();writer.execute('UPDATE jobs SET progress=%s,updated_at=clock_timestamp() WHERE id=%s',((i//60+1)/11,uid(1000+i%60)));latencies.append((time.monotonic()-t)*1000)
                if i%50==49:
                    n=1060+i//50;key=uid(n)
                    with lock:failures[key]=time.monotonic()
                    set_failed(writer,n)
            assert len(failures)==12 and time.monotonic()-start<64
            if time.monotonic()<start+60:time.sleep(start+60-time.monotonic())
            if mode=='A':
                reader.execute(SCAN);when=time.monotonic()
                with lock:delivered.update({k:when for k in failures})
            thread.join(10);assert not thread.is_alive() and not errors,errors
            a=snap(reader);wal=reader.execute('SELECT pg_wal_lsn_diff(pg_current_wal_lsn(),%s)',(lsn0,)).fetchone()[0]
            assert len(keys(reader))==12 and keys(reader)==current(reader) and len(delivered)==12,(len(keys(reader)),len(delivered))
            result={'arm':arm,'mode':mode,'seconds':time.monotonic()-start,'progress':600,'failures':12,'pgstat_delta_calls_execms_rows_walbytes':diff(b,a),'cluster_wal_bytes':int(wal),'update_p50_ms':statistics.median(latencies),'update_p95_ms':percentile(latencies,.95),'alert_dispatch_latency_p50_ms':statistics.median([(delivered[k]-failures[k])*1000 for k in failures]),'alert_dispatch_latency_p95_ms':percentile([(delivered[k]-failures[k])*1000 for k in failures],.95),'event_reconciliations':state.get('scans',0),'event_batches':state.get('batches',0)}
            print(json.dumps(result),flush=True);measures.append(result)
        print(json.dumps({'result':'HOLD','reason':'generic events cannot reproduce updated_at-only historical dedup semantics in healthy state; measured costs do not establish production behavior','arm_order':[x['mode'] for x in measures],'label':'native synthetic Timescale current-state adapter, not production app or every transient terminal event'}),flush=True)

if __name__=='__main__':main()
