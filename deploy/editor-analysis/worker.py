"""Private one-tenant static-analysis container. No API cookies, student command lines or project files."""
import sys
import asyncio,contextlib,hmac,json,os,re,secrets,tempfile,time
from pathlib import Path
from aiohttp import web
from pyright_protocol import Analyzer
from java_semantic import JavaSemantic
from java_interactive import JavaInteractive
from kotlin_semantic import KotlinSemantic
from python_semantic import PythonSemantic
from prewarm import archive_options,kotlin_classpath,read_ahead

_HOTSPOT_STDOUT = re.compile(
    r"^\[[0-9]+(?:\.[0-9]+)?s\]\[(?:trace|debug|info|warning|error) *\]"
    r"\[[a-z0-9_]+(?:,[a-z0-9_]+)* *\](?: |$)"
)

def java_hint_fields(line):
    """Separate HotSpot unified log records from helper rows on successful exits."""
    if _HOTSPOT_STDOUT.match(line):
        return None
    parts=line.split("\t")
    if not parts[0] or len(parts)>5:
        return None
    # Keep historical short rows, including labels without a tab.
    return parts+[""]*(5-len(parts))

def lf_text(text):
    return text.replace("\r\n","\n").replace("\r","\n")

def kotlin_psi_offset(text,editor_offset):
    """PSI uses LF text; preserve the browser line and UTF-16 column at the caret."""
    prefix=text.encode("utf-16-le")[:2*editor_offset].decode("utf-16-le")
    return len(lf_text(prefix).encode("utf-16-le"))//2

def call_position(before):
    """Innermost open call at the cursor; commas inside closed calls or literals do not count."""
    frames=[]
    # Keep UTF-16 conversion at the boundary; these offsets index Python text.
    tokens=re.finditer(r"""//[^\n]*|/\*[\s\S]*?(?:\*/|$)|"(?:\\.|[^"\\])*(?:"|$)|'(?:\\.|[^'\\])*(?:'|$)|[(){}\[\],]""", before)
    for token in tokens:
        c=token.group(0)
        if c in ("(", "[", "{"):
            frames.append([c,token.start(),0])
        elif c in (")", "]", "}"):
            if frames and frames[-1][0]=={")":"(","]":"[","}":"{"}[c]:frames.pop()
        elif c=="," and frames and frames[-1][0]=="(":
            frames[-1][2]+=1
    if not frames or frames[-1][0]!="(":return None
    _,start,active=frames[-1]
    name=re.search(r"([\w$]+)\s*$", before[:start])
    return (name.group(1),name.start(1),name.end(1),active) if name else None

def kotlin_signature_parameters(label,name):
    """Rendered Analysis API declaration; report actual parameter spans, not guessed types."""
    start=re.search(r"(?<![\w$])"+re.escape(name)+r"\s*\(",label)
    if not start:return []
    arg=start.end();part=arg;depth=0;params=[]
    for i,c in enumerate(label[arg:],arg):
        if c==")" and depth==0 or c=="," and depth==0:
            a=part
            while a<i and label[a].isspace():a+=1
            if a<i:
                # LSP label offsets, like browser selections, are UTF-16.
                off=lambda j:len(label[:j].encode("utf-16-le"))//2
                params.append({"label":[off(a),off(i)]})
            if c==")":return params
            part=i+1
        elif c in "(<[{" :depth+=1
        elif c in ")>]}":depth=max(0,depth-1)
    return []

def signature_result(signatures,active):
    if not signatures:return None
    selected=next((k for k,v in enumerate(signatures) if len(v["parameters"])>active),0)
    return {"activeSignature":selected,"activeParameter":active,"signatures":signatures}

class Slot:
 def __init__(self):
    self.lock=asyncio.Lock();self.id=None;self.root=None;self.a=None;self.java_semantic=None;self.java_interactive=None;self.kotlin_semantic=None;self.python_semantic=None;self.docs={};self.cache={};self.project=set();self.last=0;self.lease_changed=asyncio.Event()
 def touch(self):
    self.last=time.monotonic()
    self.lease_changed.set()
 async def reset(self):
    await diagnostics_slot.preempt(clear=True)
    if self.java_interactive is not None:
        interactive,self.java_interactive=self.java_interactive,None
        await interactive.close()
    if self.java_semantic is not None:
        semantic,self.java_semantic=self.java_semantic,None
        await semantic.close()
    if self.kotlin_semantic is not None:
        semantic,self.kotlin_semantic=self.kotlin_semantic,None
        await semantic.close()
    if self.a is not None:await self.a.close()
    if self.root is not None:self.root.cleanup()
    self.a=None;self.root=None;self.id=None;self.python_semantic=None;self.docs.clear();self.cache.clear();self.project.clear();self.lease_changed.set()
 async def start(self,id,language,target):
    if self.id is not None:raise web.HTTPConflict()
    if language not in ("python","java","kotlin"):raise web.HTTPNotImplemented()
    self.root=tempfile.TemporaryDirectory(prefix="sc-lsp-");root=Path(self.root.name).resolve()
    self.id=id;self.lang=language;self.target=target;self.touch()
    try:
        if language=="python":
            extra=os.environ["LSP_PY_TYPES"].split(os.pathsep)
            cfg={"python":{"pythonPath":str(Path(sys.executable).resolve()),"analysis":{"extraPaths":extra,"autoSearchPaths":False,"autoImportCompletions":False,"useLibraryCodeForTypes":True}}}
            (root/"pyrightconfig.json").write_text(json.dumps({"pythonVersion":"3.15","pythonPlatform":"Windows","extraPaths":extra,"useLibraryCodeForTypes":True}))
            self.a=await Analyzer.start(["node",os.environ["PYRIGHT_CLI"],"--stdio"],root,cfg)
    except BaseException:await self.reset();raise
 def filename(self,name):
    ext={"python":".py","java":".java","kotlin":".kt"}[self.lang]
    if not isinstance(name,str) or not re.fullmatch(r"[\w.$-]+(?:/[\w.$-]+)*",name) or len(name)>220 or not name.endswith(ext) or any(s in (".","..") for s in name.split("/")):raise web.HTTPBadRequest()
    return name
 def snapshot(self,p):
    name=self.filename(p.get("name"));text=p.get("text")
    if not isinstance(text,str) or len(text)>80000 or (name not in self.docs and len(self.docs)>=20):raise web.HTTPBadRequest()
    siblings=p.get("context",[]);paths={};total=len(text)
    if not isinstance(siblings,list) or len(siblings)>19:raise web.HTTPBadRequest()
    for f in siblings:
        if not isinstance(f,dict) or not isinstance(f.get("content"),str):raise web.HTTPBadRequest()
        n=self.filename(f.get("name"));v=f["content"];total+=len(v)
        if n==name or n in paths or len(v)>80000 or total>240000:raise web.HTTPBadRequest()
        paths[n]=v
    paths[name]=text
    return name,text,paths
 async def sync_sources(self,root,name,paths):
    is_python=self.lang=="python"
    python_file_changes=[]
    for n in (self.project-set(paths)):
        self.project.discard(n)
        path=root/n
        path.unlink(missing_ok=True)
        if is_python:
            uri=path.as_uri()
            if n in self.docs:
                await self.a.send(dict(method="textDocument/didClose",params=dict(textDocument=dict(uri=uri))))
            python_file_changes.append(dict(uri=uri,type=3))  # Deleted
        self.docs.pop(n,None)
    for n,t in paths.items():
        self.project.add(n)
        sourcefile=root/n;sourcefile.parent.mkdir(parents=True,exist_ok=True)
        existed=sourcefile.is_file()
        if is_python:
            # Match the open document byte for byte; Windows text I/O would
            # otherwise translate CRLF and emit changes for an identical snapshot.
            source=t.encode("utf8")
            if not existed or sourcefile.read_bytes()!=source:
                sourcefile.write_bytes(source)
                if n!=name and n not in self.docs:
                    python_file_changes.append(dict(uri=sourcefile.as_uri(),type=2 if existed else 1))
        elif not existed or sourcefile.read_text(encoding="utf8")!=t:
            sourcefile.write_text(t,encoding="utf8")
        if is_python and n!=name and n in self.docs and self.docs[n][1]!=t:
            v=self.docs[n][0]+1;await self.a.send(dict(method="textDocument/didChange",params=dict(textDocument=dict(uri=sourcefile.as_uri(),version=v),contentChanges=[dict(text=t)])));self.docs[n]=(v,t)
    self.project=set(paths)
    if python_file_changes:
        # Writes for unopened sibling documents have no didChange. Invalidate
        # Pyright's import/content caches before requesting analysis of the current
        # document, including when an imported file has just been removed.
        await self.a.send(dict(method="workspace/didChangeWatchedFiles",params=dict(changes=python_file_changes)))
 async def open_python_document(self,root,name,text):
    ident={"uri":(root/name).as_uri()};previous=self.docs.get(name)
    version=1 if previous is None else previous[0]+(previous[1]!=text)
    if previous is None:await self.a.send(dict(method="textDocument/didOpen",params=dict(textDocument=dict(**ident,languageId="python",version=version,text=text))))
    elif previous[1]!=text:await self.a.send(dict(method="textDocument/didChange",params=dict(textDocument=dict(**ident,version=version),contentChanges=[dict(text=text)])))
    self.docs[name]=(version,text)
    return ident
 async def analyze(self,p):
    name,text,paths=self.snapshot(p)
    offset=p.get("offset");op=p.get("op")
    if type(offset)!=int or offset<0 or offset>len(text.encode("utf-16-le"))//2:raise web.HTTPBadRequest()
    if self.lang=="kotlin" and op in ("completion","resolve","hover","signature"):
        # Work on a normalized hints view; semanticTokens retains the raw browser snapshot.
        try:offset=kotlin_psi_offset(text,offset)
        except UnicodeDecodeError as exc:raise web.HTTPBadRequest() from exc
        text=lf_text(text)
        paths={n:lf_text(value) for n,value in paths.items()}
    root=Path(self.root.name).resolve()
    await self.sync_sources(root,name,paths)
    if self.lang=="kotlin":
        if op=="resolve":
            item=self.cache.get(p.get("token"));return None if not item else dict(detail=item["detail"],documentation=item.get("documentation",""))
        if op not in ("completion","hover","signature"):return None
        before=text.encode("utf-16-le")[:2*offset].decode("utf-16-le")
        if op=="completion":
            pref=re.search(r"[\w]*$",before).group(0);start=len(before)-len(pref);suffix=text[len(before):];end=len(before)+len(re.match(r"[\w]*",suffix).group(0))
        elif op=="signature":
            call=call_position(before)
            if not call:return None
            pref,start,end,active=call
        else:
            lef=re.search(r"[\w]*$",before).group(0);start=len(before)-len(lef);pref=lef+re.match(r"[\w]*",text[len(before):]).group(0);end=start+len(pref)
            if not pref:return None
        original=self.docs.get(name);self.docs[name]=(0,text)
        source=root/name;source.parent.mkdir(parents=True,exist_ok=True)
        source.write_text(text[:start]+"__ScName"+text[end:],encoding="utf8")
        runtime=os.environ["ANALYSIS_JAVA"];target=os.environ["JDK"+str(self.target)+"_HOME"]
        args=[runtime,"-Xmx768m",*archive_options("kotlin"),"-cp",kotlin_classpath(),"KotlinHintsKt",str(root),str(source.relative_to(root).as_posix()),str(len(text[:start].encode("utf-16-le"))//2),pref,target,os.environ["KOTLIN_STDLIB"]]
        proc=await asyncio.create_subprocess_exec(*args,cwd=root,stdout=asyncio.subprocess.PIPE,stderr=asyncio.subprocess.DEVNULL)
        try:raw,_=await asyncio.wait_for(proc.communicate(),12)
        finally:
            if proc.returncode is None:proc.kill();await proc.wait()
            source.write_text(text,encoding="utf8")
        if proc.returncode:raise web.HTTPServiceUnavailable()
        items=[]
        for line in raw.decode().splitlines():
            parts=line.split("\t",2)
            if len(parts)<2:continue
            key=secrets.token_urlsafe(12)
            items.append(dict(label=parts[0],kind=2,detail=parts[1],documentation=parts[2] if len(parts)>2 else "",token=key))
        if op=="completion":
            self.cache={i["token"]:i for i in items};return items
        exact=[i for i in items if i["label"]==pref]
        if op=="signature":
            return signature_result([dict(label=i["detail"],documentation=i["documentation"],parameters=kotlin_signature_parameters(i["detail"],pref)) for i in exact],active)
        return "\n".join(i["detail"]+("\n"+i["documentation"] if i["documentation"] else "") for i in exact[:4])
    if self.lang=="java":
        if op not in ("completion","resolve","hover","signature"):return None
        utf=text.encode("utf-16-le");before=utf[:2*offset].decode("utf-16-le");full=text
        lookup=None;active=0;mode="completion"
        if op=="resolve":
            stored=self.cache.get(p.get("token"))
            if not stored or stored[0]!=name:return None
            _,start,end,lookup,wanted=stored;full=text[:start]+lookup+text[end:];pos=start+len(lookup);mode="detail"
        elif op=="hover":
            part=re.search(r"[\w$]*$",before).group(0)+re.match(r"[\w$]*",text[len(before):]).group(0)
            if not part:return None
            pos=len(before)+len(re.match(r"[\w$]*",text[len(before):]).group(0));lookup=part;mode="detail"
        elif op=="signature":
            call=call_position(before)
            if not call:return None
            lookup,_,pos,active=call;mode="signature"
        else:pos=len(before)
        java=os.environ["JDK"+str(self.target)+"_JAVA"]
        classes=os.environ["JDK_HINTS_CLASSES"]
        archive=archive_options("java"+str(self.target))
        cursor=len(full[:pos].encode("utf-16-le"))//2
        siblings=sorted(set(paths)-{name})
        if os.getenv("LSP_JAVA_INTERACTIVE_WARM","0")=="1":
            if self.java_interactive is None:
                self.java_interactive=JavaInteractive(java,classes,archive,root)
            try:raw=await self.java_interactive.hints(cursor,mode,name,siblings,full)
            except (ValueError, OSError, EOFError, TimeoutError) as error:
                if os.getenv("LSP_JAVA_INTERACTIVE_TEST_TRACE")=="1":
                    print("java-interactive failure:",type(error).__name__,str(error),flush=True)
                raise web.HTTPServiceUnavailable()
        else:
            proc=await asyncio.create_subprocess_exec(java,"--add-modules","ALL-SYSTEM","-Xmx256m",*archive,"-cp",classes,"JdkHints",str(cursor),mode,name,*siblings,cwd=root,stdin=asyncio.subprocess.PIPE,stdout=asyncio.subprocess.PIPE,stderr=asyncio.subprocess.DEVNULL)
            try:raw,_=await asyncio.wait_for(proc.communicate(full.encode("utf8")),12)
            finally:
                if proc.returncode is None:proc.kill();await proc.wait()
            if proc.returncode:raise web.HTTPServiceUnavailable()
        found=[]
        if op=="completion":
            start=pos-len(re.search(r"[\w$]*$",full[:pos]).group(0))
            unqualified=not full[:start].rstrip().endswith(".")
        for line in raw.decode().splitlines():
            parts=java_hint_fields(line)
            if parts is None or (lookup and lookup!=parts[0]):continue
            label,kind,sig,doc,params=parts
            parameters=[dict(label=v) for v in params.split("|") if v]
            if op=="signature" and kind=="method":
                # The parameter text must occur in the label for Monaco to highlight it.
                # Javac's ExecutableType rendering ends with the return type.
                returns=sig.rpartition(")")[2]
                sig=f"{returns} {label}("+", ".join(a["label"] for a in parameters)+")"
            item=dict(label=label,insertText=sig if kind=="global-type" else label,kind={"method":2,"constructor":4,"type":7,"global-type":7,"field":5,"package":9}.get(kind,1),detail=sig,documentation=doc,parameters=parameters)
            # JdkHints global types come from javac's public, exported JDK index.
            # Preserve FQCN insertion for older editors and non-auto-import contexts.
            if (op=="completion" and unqualified and kind=="global-type"
                and sig.startswith(("java.","javax.")) and sig.rpartition(".")[2]==label):
                item["importTarget"]=sig
            found.append(item)
        if op=="completion":
            self.cache.clear();end=pos+len(re.match(r"[\w$]*",text[pos:]).group(0))
            for i in found:
                t=secrets.token_urlsafe(12);self.cache[t]=(name,start,end,i["label"],i["detail"]);i["token"]=t
            return found
        if op=="resolve":return next((i for i in found if i["detail"]==wanted),None)
        if op=="hover":return "\n".join(i["detail"]+("\n"+i["documentation"] if i["documentation"] else "") for i in found[:4])
        if not found:return None
        sigs=[dict(label=i["detail"],documentation=i["documentation"],parameters=i["parameters"]) for i in found]
        return signature_result(sigs,active)
    ident=await self.open_python_document(root,name,text)
    before=text.encode("utf-16-le")[:2*offset].decode("utf-16-le");line=before.count("\n");col=len(before.rsplit("\n",1)[-1].encode("utf-16-le"))//2
    methods={"completion":"textDocument/completion","signature":"textDocument/signatureHelp","hover":"textDocument/hover"}
    if op=="resolve":
        item=self.cache.get(p.get("token"))
        if not item:return None
        r=await self.a.req("completionItem/resolve",item)
        return dict(detail=clean(r.get("detail") or item.get("detail")),documentation=clean(r.get("documentation") or item.get("documentation")))
    if op not in methods:raise web.HTTPBadRequest()
    res=await self.a.req(methods[op],dict(textDocument=ident,position=dict(line=line,character=col)),timeout=12)
    if op=="completion":
        items=(res if isinstance(res,list) else (res or {}).get("items",[]))[:180]
        self.cache.clear();ret=[]
        for i in items:
            key=secrets.token_urlsafe(12);self.cache[key]=i
            label=i.get("label","");ret.append({"label":label[:300],"kind":i.get("kind",1),"detail":clean(i.get("detail")),"documentation":clean(i.get("documentation")),"token":key})
        return ret
    if op=="hover":return clean((res or {}).get("contents"))
    if not res:return None
    signatures=[]
    for s in res.get("signatures",[])[:15]:
        label=clean(s.get("label"))
        params=[]
        for a in s.get("parameters",[])[:50]:
            span=a.get("label","")
            if isinstance(span,str):span=clean(span)
            elif not (isinstance(span,list) and len(span)==2 and all(type(x)==int for x in span)
                and 0<=span[0]<span[1]<=len(label.encode("utf-16-le"))//2):
                span=""
            params.append({"label":span,"documentation":clean(a.get("documentation"))})
        signatures.append({"label":label,"documentation":clean(s.get("documentation")),"parameters":params,
            "activeParameter":s.get("activeParameter")})
    index=res.get("activeSignature")
    if not signatures:return None
    if type(index)!=int or not 0<=index<len(signatures):index=0
    active=signatures[index]["activeParameter"]
    if type(active)!=int:active=res.get("activeParameter")
    return {"activeSignature":index,"activeParameter":active if type(active)==int else 0,"signatures":signatures}
def clean(x):
 if isinstance(x,dict):x=x.get("value","")
 if isinstance(x,list):x="\n".join(clean(v) for v in x)
 return x[:4000] if isinstance(x,str) else ""
from diagnostics_engine import diagnostics_slot, python_diagnostics
slot=Slot()
async def handler(req):
 if not hmac.compare_digest(req.headers.get("Authorization",""),"Bearer "+os.environ["LSP_WORKER_SECRET"]):raise web.HTTPForbidden()
 data=await req.json();op=req.match_info["op"];id=data.get("lease")
 if not isinstance(id,str) or not re.fullmatch("[A-Za-z0-9_-]{20,90}",id):raise web.HTTPBadRequest()
 if op=="ask" and data.get("op")=="diagnostics":
    async with slot.lock:
        if id!=slot.id:raise web.HTTPConflict()
        slot.touch()
        name,text,files=slot.snapshot(data)
        semantic=slot.kotlin_semantic
        # Do not start a second K2 process while semantic highlighting is running.
        if semantic is not None and semantic.active is not None and not semantic.active.done():
            return web.json_response(None)
        resident=None
        if slot.lang=="python":
            # Never replace Pyright's workspace while an older pull still reads it.
            if slot.a is None or diagnostics_slot.busy:
                return web.json_response(None)
            async def resident():
                async with slot.lock:
                    if id!=slot.id or slot.a is None:
                        return None
                    root=Path(slot.root.name).resolve()
                    await slot.sync_sources(root,name,files)
                    ident=await slot.open_python_document(root,name,text)
                    analyzer=slot.a
                return await python_diagnostics(analyzer,ident,text,root)
        reply=diagnostics_slot.submit(id,slot.lang,slot.target,name,text,files,resident)
    if isinstance(reply,asyncio.Task):
        try:reply=await reply
        except asyncio.CancelledError:
            if asyncio.current_task().cancelling():raise
            reply=None
    return web.json_response(reply)
 async with slot.lock:
    if op=="start":await slot.start(id,data["language"],int(data["jdk"]));return web.json_response({})
    if id!=slot.id:raise web.HTTPConflict()
    slot.touch()
    if op=="close":await slot.reset();return web.json_response({})
    if op=="touch":return web.json_response({})
    if op!="ask":raise web.HTTPNotFound()
    if data.get("op")!="semanticTokens":
        await diagnostics_slot.preempt()
        if slot.kotlin_semantic is not None:await slot.kotlin_semantic.preempt()
        return web.json_response(await slot.analyze(data))
    if diagnostics_slot.busy:
        return web.json_response(None)
    if slot.lang not in ("java","kotlin","python") or os.getenv("LSP_"+slot.lang.upper()+"_SEMANTIC_TOKENS","1")!="1":
        return web.json_response(None)
    name,text,paths=slot.snapshot(data)
    if slot.lang=="python":
        if slot.python_semantic is None:slot.python_semantic=PythonSemantic()
        return web.json_response(slot.python_semantic.lookup(name,text))
    documents=[(name,text)]+[(n,paths[n]) for n in sorted(set(paths)-{name})]
    if slot.lang=="kotlin":
        if slot.kotlin_semantic is None:
            slot.kotlin_semantic=KotlinSemantic(os.environ["ANALYSIS_JAVA"],os.environ["KOTLIN_ANALYSIS_CP"],
                os.environ["JDK"+str(slot.target)+"_HOME"],os.environ["KOTLIN_STDLIB"])
        kotlin_reply=slot.kotlin_semantic.submit(documents)
        analyzer=None
    else:
        if slot.java_semantic is None:
            slot.java_semantic=JavaSemantic(os.environ["JDK"+str(slot.target)+"_JAVA"],os.environ["JDK_HINTS_CLASSES"])
        analyzer=slot.java_semantic
 # Keep completion and lease renewal independent of slow semantic analysis; K2 is preemptible above.
 if analyzer is not None:return web.json_response(await analyzer.tokens(documents))
 if isinstance(kotlin_reply,asyncio.Task):
    try:kotlin_reply=await kotlin_reply
    except asyncio.CancelledError:
        if asyncio.current_task().cancelling():raise
        kotlin_reply=None
 return web.json_response(kotlin_reply)
async def lease_expiry(slot, stopping, ttl=65):
 while not stopping.is_set():
    async with slot.lock:
        slot.lease_changed.clear()
        remaining=slot.last+ttl-time.monotonic() if slot.id else None
    if stopping.is_set():break
    if remaining is None:
        await slot.lease_changed.wait()
        continue
    try:
        await asyncio.wait_for(slot.lease_changed.wait(),max(0,remaining))
    except TimeoutError:
        async with slot.lock:
            if not stopping.is_set() and slot.id and time.monotonic()-slot.last>=ttl:
                await slot.reset()

async def watchdog(app):
 stopping=asyncio.Event()
 expires=asyncio.create_task(lease_expiry(slot,stopping))
 warm=asyncio.create_task(asyncio.to_thread(read_ahead))
 try:yield
 finally:
     # Do not cancel an in-progress reset after it has detached a child handle.
     stopping.set()
     slot.lease_changed.set()
     warm.cancel()
     with contextlib.suppress(asyncio.CancelledError):await warm
     try:await expires
     finally:
         async with slot.lock:await slot.reset()
def app():
 if len(os.environ.get("LSP_WORKER_SECRET",""))<32:raise ValueError("missing worker credential")
 a=web.Application(client_max_size=400000,handler_args={"handler_cancellation":True});a.cleanup_ctx.append(watchdog);a.router.add_post("/{op}",handler);return a
if __name__=="__main__":web.run_app(app(),port=int(os.getenv("PORT","8082")),host=os.getenv("BIND","127.0.0.1"),access_log=None)
