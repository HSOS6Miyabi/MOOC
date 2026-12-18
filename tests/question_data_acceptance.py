"""Real HTTP/DB/class permissions + trusted built-in Python fixture, separate from a Windows VM gate."""
import hashlib,base64,json,os,sys,time,uuid,tempfile,subprocess,threading
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
from pathlib import Path
from io import BytesIO
from PIL import Image
from multilang_http_acceptance import client,call,base,here,stage
os.environ.setdefault("JAVA_HOME",str(next((stage/"jdk25").iterdir())))
sys.path.insert(0,str(here/"deploy/windows-judge"))
from guest import install_public_data
buf=BytesIO();Image.new("RGB",(3,2),(15,180,77)).save(buf,"PNG")
names=["课程 数据.txt","样本.png"];bytes0="甲\r\n乙\n".encode();raw=[bytes0,buf.getvalue()]
code='from pathlib import Path\nimport hashlib\nfrom PIL import Image\np=Path("课程 数据.txt");print(hashlib.sha256(p.read_bytes()).hexdigest() if p.exists() else "empty");print(Image.open("样本.png").width if Path("样本.png").exists() else 0)'
def sig(b):return hashlib.sha256(b).hexdigest()
class TrustedFixture(BaseHTTPRequestHandler):
 def log_message(self,*a):pass
 def send(self,x,status=200):
  b=json.dumps(x).encode();self.send_response(status);self.send_header("Content-Type","application/json");self.send_header("Content-Length",str(len(b)));self.end_headers();self.wfile.write(b)
 def do_GET(self):self.send([dict(language="java",version="21.0.0"),dict(language="python",version="3.15.3")])
 def do_POST(self):
  try:
   p=json.loads(self.rfile.read(int(self.headers["Content-Length"])))
   assert self.path=="/api/v2/execute" and p["language"]=="python" and p["files"]==[dict(name="student/main.py",content=code)] and p["args"][0]=="stdin"
   # Never execute request-supplied content. This is exactly one registered, fixed synthetic program.
   assert all(x["name"] in names and x["sha256"] in [sig(b) for b in raw] for x in p["runtime_files"])
   with tempfile.TemporaryDirectory() as wd:
    install_public_data(Path(wd),p["runtime_files"])
    receipt=[dict(name=x["name"],sha256=sig((Path(wd)/x["name"]).read_bytes())) for x in p["runtime_files"]]
    txt=subprocess.check_output([stage/"python/python.exe","-I","-c",code],cwd=wd,timeout=12,text=True)
   self.send(dict(runtime_input_receipt=receipt,run=dict(code=0,signal=None,stdout=txt,stderr="")))
  except Exception as e:self.send(dict(error=type(e).__name__),400)
def getbytes(c,path):
 with c.open(base+"/api/v1"+path,timeout=8) as r:return r.read(),r.headers
def wait(c,path):
 for _ in range(125):
  v=call(c,path)
  if v["status"]=="completed":return v["result"]
  if v["status"] in ("failed","cancelled"):raise RuntimeError(str(v)[:280])
  time.sleep(.4)
 raise TimeoutError(path)
def cookie(c):
 for h in c.handlers:
  if hasattr(h,"cookiejar"):return next(x.value for x in h.cookiejar if x.name=="smartcourse_session")
if __name__=="__main__":
 srv=ThreadingHTTPServer(("127.0.0.1",18644),TrustedFixture);threading.Thread(target=srv.serve_forever,daemon=True).start()
 try:
  admin,t,s,other=[client() for _ in range(4)];call(admin,"/auth/admin",dict(token=os.environ["SC_ROLE_TEST_ADMIN_TOKEN"]));suf=uuid.uuid4().hex[:9];pw=uuid.uuid4().hex
  for role,c in (("teacher",t),("student",s),("other",other)):
   name=role+suf;call(admin,"/admin/local-accounts",dict(role="teacher" if role=="teacher" else "student",username=name,display_name=name,password=pw));call(c,"/auth/local",dict(username=name,password=pw))
  cid=call(t,"/classes",dict(name="公开运行资料验收"))["id"];call(t,f"/classes/{cid}/members",dict(username="local:student"+suf,role="student",status="active"))
  def upload(c,n,b):return call(c,f"/classes/{cid}/question-data",dict(name=n,base64=base64.b64encode(b).decode()))
  m=[upload(t,n,b) for n,b in zip(names,raw)]
  assert [a["sha256"] for a in m]==[sig(b) for b in raw] and upload(t,names[0],bytes0)["id"]==m[0]["id"]
  try:upload(s,"not-teacher.txt",b"no")
  except RuntimeError as e:assert "403" in str(e)
  else:raise AssertionError("student upload authorized")
  def question(q,files,expected):return dict(id=q,type="java",language="python",entrypoint="main.py",judge_mode="stdin",prompt="读取公开资料 "+q,points=3,runtime_files=files,tests=[dict(input="",expected=expected,weight=1)])
  paper=dict(title="公开文件与原字节",mode="lab",published=True,config={},questions=[question("q1",m,sig(raw[0])+"\n3"),question("q2",[],"empty\n0")])
  aid=call(t,f"/classes/{cid}/assessments",paper)["id"];rev=call(t,"/assessments/"+aid)["revision"];attempt=call(s,f"/assessments/{aid}/start",{})["attempt_id"]
  public=call(s,f"/attempts/{attempt}")["questions"];assert public[0]["language"]=="python" and public[0]["runtime_files"][0]["sha256"]==sig(raw[0]) and "tests" not in public[0]
  for a,b in zip(m,raw):
   path=f"/attempts/{attempt}/questions/q1/data/"+a["id"];bb,h=getbytes(s,path);assert bb==b and h["X-Content-Type-Options"]=="nosniff" and "attachment;" in h["Content-Disposition"]
   for requester,pp,allowed in [(s,path.replace("/q1/","/q2/"),(403,404)),(other,path,(403,404))]:
    try:getbytes(requester,pp)
    except Exception as e:assert getattr(e,"code",None) in allowed,e
    else:raise AssertionError("cross-question/owner grant")
  ans=dict(files=[dict(name="main.py",content=code)]);answers=dict(q1=ans,q2=ans)
  time.sleep(16)
  j=call(t,f"/assessments/{aid}/trial",dict(async_id=str(uuid.uuid4()),revision=rev,question_ids=["q1"],run_question="q1",stdin="",answers={"q1":ans}))["job_id"];assert wait(t,"/jobs/"+j)["stdout"].strip()==sig(raw[0])+"\n3"
  for key,out in (("q1",sig(raw[0])+"\n3"),("q2","empty\n0")):
   j=call(s,f"/attempts/{attempt}/run",dict(question_id=key,files=ans["files"],stdin=""))["job_id"];assert wait(s,f"/attempts/{attempt}/jobs/{j}")["stdout"].strip()==out
  if os.getenv("SC_RUN_DATA_BROWSER")=="1":
   env={**os.environ,"SC_DATA_BROWSER":json.dumps(dict(attempt=attempt,classId=cid,student=cookie(s),teacher=cookie(t),sha=sig(raw[0])))}
   subprocess.run(["node","frontend/tests/question_data_ui.cjs"],check=True,env=env,timeout=120)
  call(s,f"/attempts/{attempt}/answers",dict(version=0,answers=answers),"PATCH");call(s,f"/attempts/{attempt}/submit",dict(version=1,answers=answers))
  for _ in range(120):
   g=call(t,f"/attempts/{attempt}")["grading"]
   if all(g.get(k,{}).get("score")==3 for k in ("q1","q2")):break
   time.sleep(.5)
  else:raise RuntimeError("missing grades")
  new=upload(t,names[0],b"replacement");assert new["id"]!=m[0]["id"];paper["questions"][0]["runtime_files"]=[new,m[1]];paper["revision"]=rev
  call(t,f"/assessments/{aid}",paper,"PATCH")
  # Same original attempt's retained snapshot remains byte-for-byte reproducible to manager.
  assert call(t,f"/attempts/{attempt}")["questions"][0]["runtime_files"][0]["id"]==m[0]["id"]
  assert getbytes(t,f"/attempts/{attempt}/questions/q1/data/"+m[0]["id"])[0]==raw[0]
  assert call(t,f"/assessments/{aid}")["questions"][0]["runtime_files"][0]["id"]==new["id"]
  print("PASS immutable upload/download, UTF8 name + two hashes, forbidden cross-owner/question, real API teacher/student trials and grades 3/3 + 3/3, old/new version isolation; exact-allowlist transport not a VM.")
 finally:srv.shutdown()
