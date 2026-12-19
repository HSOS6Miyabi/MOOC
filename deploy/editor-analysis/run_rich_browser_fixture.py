"""Real localhost analysis gateway/worker. Only authorization is a synthetic fixture."""
import asyncio
import os
import secrets
from aiohttp import web
from gateway import Gateway
import gateway
import worker

async def main():
    os.environ.update(LSP_ORIGINS=os.environ.get("RICH_BROWSER_BASE","http://127.0.0.1:5265"),
                      LSP_WORKER_SECRET=secrets.token_urlsafe(32))
    gateway.TTL=.25
    async def auth(request,kind,attempt,q):
        languages={"java":"java","kotlin":"kotlin","python":"python"}
        if kind!="attempts" or q not in languages or request.cookies.get("smartcourse_session")!="synthetic-editor":
            raise web.HTTPForbidden()
        return dict(user="synthetic",experiment=attempt,attempt=attempt,question=q,language=languages[q],jdk=21)
    async def start(app,port=0):
        runner=web.AppRunner(app);await runner.setup()
        site=web.TCPSite(runner,"127.0.0.1",port);await site.start()
        return runner,site._server.sockets[0].getsockname()[1]
    pool,port=await start(worker.app())
    proxy=None
    try:
        proxy,listen=await start(Gateway(auth=auth,workers=[f"http://127.0.0.1:{port}"]).app(),
                                 int(os.environ.get("RICH_GATEWAY_PORT","5266")))
        print(f"Local editor gateway ready: {listen}",flush=True)
        await asyncio.Event().wait()
    finally:
        if proxy:await proxy.cleanup()
        await pool.cleanup()
if __name__=="__main__":asyncio.run(main())
