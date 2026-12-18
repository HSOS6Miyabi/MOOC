import asyncio,sys,tempfile,os
from pathlib import Path
from pyright_protocol import Analyzer
stage=Path(sys.argv[1]).resolve()
async def main():
 with tempfile.TemporaryDirectory() as wd:
    root=Path(wd).resolve();extra=[str(stage/"type-stubs"),str(stage/"python/Lib/site-packages")]
    (root/"pyrightconfig.json").write_text(__import__("json").dumps({"pythonVersion":"3.15","pythonPlatform":"Windows","extraPaths":extra,"useLibraryCodeForTypes":True}))
    cfg={"python":{"analysis":{"extraPaths":extra,"autoSearchPaths":False,"autoImportCompletions":False,"useLibraryCodeForTypes":True}}}
    a=await Analyzer.start(["node",str(stage/"pyright/node_modules/pyright/langserver.index.js"),"--stdio"],root,cfg)
    try:
      base="import numpy as np\nimport scipy.optimize as opt\nimport pandas as pd\n"
      uri=(root/"main.py").as_uri();doc={"uri":uri}
      for version,(expr,target) in enumerate([("np.arr","array"),("opt.minim","minimize"),("pd.DataF","DataFrame")],1):
        text=base+expr
        if version==1:await a.send(dict(method="textDocument/didOpen",params=dict(textDocument=dict(**doc,languageId="python",version=version,text=text))))
        else:await a.send(dict(method="textDocument/didChange",params=dict(textDocument=dict(**doc,version=version),contentChanges=[dict(text=text)])))
        pos=dict(line=3,character=len(expr));res=await a.req("textDocument/completion",dict(textDocument=doc,position=pos))
        items=res if isinstance(res,list) else res["items"];item=next(x for x in items if x["label"]==target)
        item=await a.req("completionItem/resolve",item); assert item.get("detail") or item.get("documentation"),item
        print("PASS",expr,target, bool(item.get("documentation")))
      expr="pd.DataFrame(";await a.send(dict(method="textDocument/didChange",params=dict(textDocument=dict(**doc,version=4),contentChanges=[dict(text=base+expr)])))
      sig=await a.req("textDocument/signatureHelp",dict(textDocument=doc,position=dict(line=3,character=len(expr))))
      assert sig["signatures"],sig;print("PASS DataFrame signatures:",len(sig["signatures"]))
    finally:await a.close()
asyncio.run(main())
