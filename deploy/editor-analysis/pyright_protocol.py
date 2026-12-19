"""Bounded LSP stdio subprocess. The analyzer sees only service-created documents and configuration."""
import asyncio,json,contextlib,os
from pathlib import Path

class AnalyzerError(Exception):pass
class Analyzer:
 def __init__(self,proc,root,settings):
    self.proc=proc;self.root=root;self.settings=settings
    self.next=1;self.pending={};self.reader=asyncio.create_task(self._read())
 @classmethod
 async def start(cls,argv,root,settings):
    # Pyright can query its configured Python for library paths using the workspace
    # cwd. Do not let environment discovery import files from that workspace.
    env={key:value for key,value in os.environ.items() if not key.upper().startswith("PYTHON")}
    env.update(PYTHONSAFEPATH="1",PYTHONNOUSERSITE="1",PYTHONUTF8="1")
    p=await asyncio.create_subprocess_exec(*argv,cwd=root,env=env,stdin=asyncio.subprocess.PIPE,stdout=asyncio.subprocess.PIPE,stderr=asyncio.subprocess.DEVNULL,limit=128*1024)
    self=cls(p,root,settings)
    try:
        diagnostics=os.getenv("LSP_STATIC_DIAGNOSTICS","0")=="1"
        init=await self.req("initialize",{"processId":None,"rootUri":root.as_uri(),"capabilities":{"workspace":{"configuration":True}|({"diagnostics":{"refreshSupport":True}} if diagnostics else {}),"textDocument":{"completion":{"completionItem":{"documentationFormat":["plaintext"],"snippetSupport":False,"resolveSupport":{"properties":["documentation","detail"]}}},"hover":{"contentFormat":["plaintext"]},"signatureHelp":{"signatureInformation":{"documentationFormat":["plaintext"]}}}|({"diagnostic":{"dynamicRegistration":True}} if diagnostics else {})},"workspaceFolders":[{"name":"algorithm","uri":root.as_uri()}]})
        self.capabilities=init.get("capabilities",{})
        await self.send({"method":"initialized","params":{}})
        await self.send({"method":"workspace/didChangeConfiguration","params":{"settings":settings}})
        return self
    except BaseException:await self.close();raise
 async def send(self,msg):
    body=json.dumps({"jsonrpc":"2.0",**msg},separators=(",",":")).encode()
    self.proc.stdin.write(b"Content-Length: "+str(len(body)).encode()+b"\r\n\r\n"+body);await self.proc.stdin.drain()
 async def req(self,method,params,timeout=25):
    i=self.next;self.next+=1
    f=asyncio.get_running_loop().create_future();self.pending[i]=f
    try:
        await self.send(dict(id=i,method=method,params=params));return await asyncio.wait_for(f,timeout)
    except (TimeoutError,asyncio.CancelledError):
        with contextlib.suppress(Exception):await self.send({"method":"$/cancelRequest","params":{"id":i}})
        raise
    finally:self.pending.pop(i,None)
 async def _read(self):
    try:
      while True:
        hdr=await self.proc.stdout.readuntil(b"\r\n\r\n")
        n=int(next(s.partition(b":")[2] for s in hdr.splitlines() if s.lower().startswith(b"content-length:")))
        if not 0<n<=8*1024*1024:raise AnalyzerError("invalid message size")
        msg=json.loads(await self.proc.stdout.readexactly(n));i=msg.get("id")
        if i is None:continue
        if "method" in msg:
            if msg["method"]=="workspace/configuration":
                out=[]
                for item in msg["params"]["items"]:
                    cfg=self.settings
                    for key in item.get("section","").split("."):cfg=cfg.get(key,{}) if isinstance(cfg,dict) else {}
                    out.append(cfg)
                await self.send(dict(id=i,result=out))
            elif msg["method"]=="workspace/workspaceFolders":await self.send(dict(id=i,result=[dict(uri=self.root.as_uri(),name="algorithm")]))
            elif msg["method"]=="workspace/diagnostic/refresh":
                # The gateway pulls once for each new snapshot already. Pyright must
                # receive an acknowledgement; rejecting refresh stops its stdio server.
                await self.send(dict(id=i,result=None))
            elif msg["method"] in ("client/registerCapability","client/unregisterCapability","window/workDoneProgress/create"):await self.send(dict(id=i,result=None))
            else:await self.send(dict(id=i,error={"code":-32601,"message":"Unsupported request"}))
        elif i in self.pending and not self.pending[i].done():
            if "error" in msg:self.pending[i].set_exception(AnalyzerError(str(msg["error"].get("code","error"))))
            else:self.pending[i].set_result(msg.get("result"))
    except BaseException:
        for f in self.pending.values():
            if not f.done():f.set_exception(AnalyzerError("Analyzer stopped"))
 async def close(self):
    self.reader.cancel()
    if self.proc.returncode is None:
        with contextlib.suppress(ProcessLookupError): self.proc.kill()
    await self.proc.wait()
