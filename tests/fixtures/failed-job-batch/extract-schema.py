from pathlib import Path
import subprocess,re,hashlib,json,sys
root=Path(sys.argv[1]);repo=Path(sys.argv[2]);main='e594863af3c4ff7b319d7bf57b9d091fa62bb6e2'
def git(*args):return subprocess.check_output(['git','-C',str(repo),*args],text=True,encoding='utf-8')
def get(path):return git('show',main+':'+path)
def one(pattern,source):
 m=re.findall(pattern,source,re.M|re.S);assert len(m)==1,(pattern,len(m));return m[0].strip()
migs=[p for p in git('ls-tree','-r','--name-only',main,'backend/migrations').splitlines() if p.endswith('.sql')]
base='backend/migrations/0001_schema.sql';alerts='backend/migrations/20261205234500_security_administration.sql';event='backend/migrations/20261220000100_job_event_notifications.sql'
job=one(r'^CREATE TABLE jobs\s*\(.*?\);',get(base));alert=one(r'^CREATE TABLE security_alerts\s*\(.*?\);',get(alerts));
columns=[];indexes=[]
for p in migs:
 if p in (base,alerts) or 'jobs' in get(p):
  s=get(p)
  columns.extend((p,x.strip()) for x in re.findall(r'^ALTER TABLE jobs\b.*?;',s,re.M|re.S))
  for x in re.findall(r'^CREATE(?: UNIQUE)? INDEX\b.*?;',s,re.M|re.S):
   if re.search(r'\bON jobs\s*\(',x,re.I):indexes.append((p,x.strip()))
alertidx=[x.strip() for x in re.findall(r'^CREATE INDEX\b[^;]*?\bON security_alerts\s*\([^;]+;',get(alerts),re.M|re.S)]
func_scope=one(r'^CREATE FUNCTION smartcourse_signal_scope\(.*?\$\$;',get(event));func_job=one(r'^CREATE FUNCTION smartcourse_signal_job\(.*?\$\$;',get(event));trigger=one(r'^CREATE TRIGGER smartcourse_job_events\b.*?;',get(event))
assert len(columns)==8 and len(indexes)>=12 and len(alertidx)==2,(len(columns),len(indexes),len(alertidx))
parts=['-- Test-only. Two empty FK stubs; no account, class or student data.','CREATE TABLE users(id uuid PRIMARY KEY);','CREATE TABLE classes(id uuid PRIMARY KEY);',job,*[x for _,x in columns],*[x for _,x in indexes],alert,*alertidx,func_scope,func_job,trigger]
schema='\n\n'.join(parts)+'\n';assert schema.count('CREATE TRIGGER')==1;assert 'smartcourse_failed_job_alert_events' not in schema
(root/'fixture-schema.sql').write_text(schema,encoding='utf-8',newline='\n')
(root/'fixture-statements.json').write_text(json.dumps(parts,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
manifest={'base':main,'jobs_source':base,'alerts_source':alerts,'events_source':event,'job_column_migrations':[p for p,_ in columns],'job_indexes':[p for p,_ in indexes],'one_existing_job_trigger':hashlib.sha256((func_scope+'\n'+func_job+'\n'+trigger).encode()).hexdigest(),'schema_sha256':hashlib.sha256(schema.encode()).hexdigest(),'scope':'Exact job/alert DDL and existing job trigger, empty FK stubs only; no product change.'}
(root/'schema-source.json').write_text(json.dumps(manifest,indent=2)+'\n',encoding='utf-8');print('PASS extracted jobs columns',len(columns),'existing jobs indexes',len(indexes),'alert indexes',len(alertidx),'exact original generic trigger; schema_sha256',manifest['schema_sha256'])