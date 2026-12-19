"""Real runtime smoke test. Use the environment of the built editor-analysis worker."""
import asyncio
import os
from worker import Slot,call_position,kotlin_signature_parameters

FIXTURES={
    "java":("Solution.java","class Solution { long twoSum(){return System.na|;} }",
        "nanoTime","nanoseconds","class Solution { long twoSum(){return System.nanoTime(|);} }","long nanoTime()",
        "import java.util.Arrays; class Solution { int f(int[] numbers){return Arrays.binarySearch(numbers,|);} }","int key"),
    "kotlin":("Main.kt", '/** Verified KDoc for the fixture. */\nfun String.courseProbe(count: Int, separator: String) = repeat(count) + separator\nfun f() { "a".courseP| }',
        "courseProbe","Verified KDoc","", "courseProbe","", "separator"),
    "python":("main.py",'def course_probe(count: int, separator: str) -> str:\n    """Verified Python docstring."""\n    return separator * count\n\ncourse_pr|',
        "course_probe","Verified Python docstring","", "separator: str","", "separator: str"),
}
async def run(which):
    for lang in which:
        name,source,candidate,doc,s1,label,s2,param=FIXTURES[lang]
        s1=s1 or source.replace("courseP|" if lang=="kotlin" else "course_pr|",candidate+"(|)")
        s2=s2 or s1.replace("(|)","(2,|)")
        s=Slot();await s.start("trusted-signature-test",lang,int(os.environ.get("EDITOR_TEST_JDK","21")))
        async def ask(text,op,token=None):
            left,right=text.split("|")
            return await s.analyze(dict(name=name,text=left+right,offset=len(left.encode("utf-16-le"))//2,op=op,token=token))
        try:
            item=next(i for i in await ask(source,"completion") if i["label"]==candidate)
            info=await ask(source,"resolve",item["token"])
            assert doc in info["documentation"],info
            start,_,rest=s1.replace("(|)","()").rpartition(candidate+"(")
            hover=await ask(start+candidate[:-1]+"|"+candidate[-1:]+"("+rest,"hover")
            assert doc in hover,hover
            first=await ask(s1,"signature")
            sig=first["signatures"][first["activeSignature"]]
            assert label in sig["label"] and doc in sig["documentation"],first
            second=await ask(s2,"signature")
            current=second["signatures"][second["activeSignature"]]
            active=current["parameters"][second["activeParameter"]]["label"]
            if isinstance(active,list):active=current["label"].encode("utf-16-le")[2*active[0]:2*active[1]].decode("utf-16-le")
            assert second["activeParameter"]==1 and param in active,second
            if lang=="java":assert len(second["signatures"])>=15 and current["label"]=="int binarySearch(int[] a, int key)",second
            print(lang,"actual docs/hover/first signature/second parameter:",current["label"],active,flush=True)
        finally:await s.reset()
if __name__=="__main__":
    import sys
    assert call_position('Arrays.binarySearch(List.of(1, 2).toArray(),')[-1]==1
    assert call_position('fun f(){ call("comma, ignored", other(1, 2),')[-1]==2
    assert call_position('System.nanoTime()') is None
    kt='fun String.courseProbe(count: Int, separator: String): Boolean'
    assert [kt[slice(*p["label"])] for p in kotlin_signature_parameters(kt,"courseProbe")]==["count: Int","separator: String"]
    asyncio.run(run(sys.argv[1:] or FIXTURES))
