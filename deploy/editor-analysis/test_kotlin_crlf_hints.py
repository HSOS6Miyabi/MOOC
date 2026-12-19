"""Actual K2 completion, resolve, hover and signature on cross-file CRLF source."""
import asyncio
import os
from worker import Slot

KDOC="Verified cross-file KDoc for a repeated marker."
SIBLING=('package support\n\n/** '+KDOC+' */\n'
         'fun String.crossProbe(count: Int, separator: String): String = repeat(count) + separator\n')
SOURCE=('import support.crossProbe\n'+'\n'*10+'fun main() {\n'
        '    val marker = "🐑"; marker.')
def crlf(s):return s.replace("\n","\r\n")
def utf16(s):return len(s.encode("utf-16-le"))//2

async def run():
    worker=Slot()
    await worker.start("trusted-crlf-canary","kotlin",int(os.environ.get("EDITOR_TEST_JDK","21")))
    async def ask(expr,op,token=None):
        left,right=expr.split("|")
        prefix=crlf(SOURCE)+left
        # Public editor point: 0-based line 12; an astral emoji contributes two UTF-16 units.
        assert prefix.count("\n")==12
        expected_columns={"cro":33,"crossPro":38,"crossProbe(":41,"crossProbe(2,":43}
        assert utf16(prefix.rsplit("\n",1)[-1])==expected_columns[left]
        return await worker.analyze(dict(name="Main.kt",text=prefix+right+"\r\n}\r\n",offset=utf16(prefix),
            op=op,token=token,context=[dict(name="support/Util.kt",content=crlf(SIBLING))]))
    try:
        matches=await ask("cro|","completion")
        record=next((i for i in matches if i["label"]=="crossProbe"),None)
        assert record,matches
        detail=await ask("cro|","resolve",record["token"])
        assert KDOC in detail["documentation"],detail
        hover=await ask("crossPro|be(2, \"-\")","hover")
        assert KDOC in hover,hover
        opening=await ask("crossProbe(|)","signature")
        assert opening["activeParameter"]==0 and KDOC in opening["signatures"][0]["documentation"],opening
        signature=await ask("crossProbe(2,|)","signature")
        selection=signature["signatures"][signature["activeSignature"]]
        start,end=selection["parameters"][signature["activeParameter"]]["label"]
        active=selection["label"].encode("utf-16-le")[2*start:2*end].decode("utf-16-le")
        assert signature["activeParameter"]==1 and active=="separator: String",signature
        print("PASS actual K2 two CRLF files, astral Unicode before cursor on line 12; completion/resolve/hover/signature",active,flush=True)
    finally:await worker.reset()

if __name__=="__main__":asyncio.run(run())
