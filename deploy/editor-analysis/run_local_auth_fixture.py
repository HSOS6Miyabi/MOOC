"""Development helper. Uses loopback SmartCourse test instance only."""
import asyncio,os,sys,secrets
from pathlib import Path
from aiohttp import web
import gateway,worker,test_real_auth
stage=Path(sys.argv[1]).resolve()
async def run():
 os.environ.update(LSP_ORIGINS=test_real_auth.API,SMARTCOURSE_INTERNAL_API=test_real_auth.API,LSP_WORKER_SECRET=secrets.token_urlsafe(32),PYRIGHT_CLI=str(stage/"pyright/node_modules/pyright/langserver.index.js"),LSP_PY_TYPES=os.pathsep.join(map(str,[stage/"type-stubs",stage/"python/Lib/site-packages"])))
 w=web.AppRunner(worker.app());await w.setup();u=web.TCPSite(w,"127.0.0.1",0);await u.start()
 g=web.AppRunner(gateway.Gateway(workers=["http://127.0.0.1:"+str(u._server.sockets[0].getsockname()[1])]).app());await g.setup();site=web.TCPSite(g,"127.0.0.1",18645);await site.start()
 try:await test_real_auth.run()
 finally:await g.cleanup();await w.cleanup()
asyncio.run(run())
