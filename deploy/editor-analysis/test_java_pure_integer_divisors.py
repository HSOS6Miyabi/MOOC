"""Check proved integral denominators with real JDKs; no sample is ever executed."""
import argparse
import concurrent.futures
from pathlib import Path
import subprocess
import tempfile

from test_java_static_diagnostics import diag, name, unit_version, utf16

HERE = Path(__file__).resolve().parent
DIV = "Integer division by zero."
REM = "Integer remainder by zero."
# exact marked span(s), not an arbitrary zero on the same source line
FOLD = [
    ('int f(){String note="😀";return 7/(4-4)/*hit*/;}', [("(4-4)","hit",DIV)]),
    ("long f(){return 7L%(3L*0L)/*hit*/;}", [("(3L*0L)","hit",REM)]),
    ("int f(){return 7/(Integer.MAX_VALUE+1-Integer.MIN_VALUE)/*hit*/;}",
     [("(Integer.MAX_VALUE+1-Integer.MIN_VALUE)","hit",DIV)]),
    ("long f(){return 7/(Long.MAX_VALUE+1L-Long.MIN_VALUE)/*hit*/;}",
     [("(Long.MAX_VALUE+1L-Long.MIN_VALUE)","hit",DIV)]),
    ("int f(){return 7/((byte)(127+129))/*hit*/;}", [("((byte)(127+129))","hit",DIV)]),
    ("int f(){return 7/((short)(Short.MAX_VALUE+32769))/*hit*/;}",
     [("((short)(Short.MAX_VALUE+32769))","hit",DIV)]),
    ("int f(){return 7/((char)(65535+1))/*hit*/;}", [("((char)(65535+1))","hit",DIV)]),
    ("int f(){return 7/((1<<32L)-1)/*hit*/;}", [("((1<<32L)-1)","hit",DIV)]),
    ("long f(){return 7/((1L<<64)-1L)/*hit*/;}", [("((1L<<64)-1L)","hit",DIV)]),
    ("int f(){return 7/((-1>>>31)-1)/*hit*/;}", [("((-1>>>31)-1)","hit",DIV)]),
    ("long f(){return 7/((-1L>>65)+1L)/*hit*/;}", [("((-1L>>65)+1L)","hit",DIV)]),
    ("int f(){return 7/(1/2)/*hit*/;}", [("(1/2)","hit",DIV)]),
    ("int f(){return 7/((Integer.MIN_VALUE/-1)-Integer.MIN_VALUE)/*hit*/;}",
     [("((Integer.MIN_VALUE/-1)-Integer.MIN_VALUE)","hit",DIV)]),
    ("long f(){return 7/((Long.MIN_VALUE/-1L)-Long.MIN_VALUE)/*hit*/;}",
     [("((Long.MIN_VALUE/-1L)-Long.MIN_VALUE)","hit",DIV)]),
    ("int f(){return 7/(~(-1))/*hit*/;}", [("(~(-1))","hit",DIV)]),
    ("int f(){return 7/(((1|2)^3)&7)/*hit*/;}", [("(((1|2)^3)&7)","hit",DIV)]),
    ("int f(){int n=7; n/=(4-4)/*hit*/;return n;}", [("(4-4)","hit",DIV)]),
    ("int f(){int n=7; n%=(4-4)/*hit*/;return n;}", [("(4-4)","hit",REM)]),
    ("int f(){final int zero='a'-'a';return 7/zero/*hit*/;}", [("zero","hit",DIV)]),
    ("int f(){return 7/State.ZERO/*hit*/;}", [("State.ZERO","hit",DIV)]),
    ("int f(){return 7/(80/(4-4)/*hit*/)/*outer*/;}", [("(4-4)","hit",DIV)]),
]
ALREADY = [
    ("int f(){return 7/((8/0/*prior*/)+0)/*outer*/;}", [("0","prior",DIV)]),
]
QUIET = [
    "int f(int n){return 7/(n-n);}",
    "int f(){return 7/(0*unknown());}",
    "int f(){return 7/(producer().ZERO);}",
    "int f(){return 7/State.mutable;}",
    "int f(boolean p){return 7/(p?0:1);}",
    "int f(){return 7/(true?0:unknown());}",
    "double f(){return 7/(4.0-4.0);}",
    "double f(){return 7.0/(4-4);}",
    "int f(){int n=7; n/=(4.0-4.0);return n;}",
    "int f(){return 7/((int)(4.0-4.0));}",
    "int f(){return 7/(Integer.MAX_VALUE+1);}",
    "long f(){return 7/(1L<<32);}",
    "int f(){return 7/(-1>>>33);}",
    "int f(){return false ? 7/(4-4) : 0;}",
    "boolean f(){return false && 7/(4-4)>0;}",
    "int f(){return 7/"+"("*24+"4-4"+")"*24+";}",
]
PREFIX = """class Main {
    static class State{static final int ZERO=4-4; static int mutable=0;}
    static State producer(){return new State();}
    int unknown(){return 0;}
"""


def cases(baseline):
    data = [(body, [] if baseline else matches) for body,matches in FOLD]
    return data + ALREADY + [(body, []) for body in QUIET]


def expected(text, marks):
    result = []
    for token,marker,message in marks:
        needle=token+"/*"+marker+"*/"
        assert text.count(needle)==1,(text,needle)
        pos=text.index(needle)
        result.append((2,utf16(text[:pos]),utf16(text[:pos+len(token)]),message))
    return result


def run(jdk, baseline):
    java, javac = (jdk/"bin"/name(tool) for tool in ("java","javac"))
    version=unit_version(java)
    with tempfile.TemporaryDirectory(prefix="sc-integral-divisor-tool-") as build:
        subprocess.run([javac,"--release","21","-proc:none","-encoding","UTF-8","-d",
                        build,HERE/"JdkHints.java"],check=True,timeout=55)
        with concurrent.futures.ThreadPoolExecutor(max_workers=3) as pool:
            running=[]
            for i,(body,marks) in enumerate(cases(baseline)):
                text=PREFIX+body+"\n}"
                running.append((text,marks,pool.submit(diag,java,Path(build),str(i),text)))
            for text,marks,future in running:
                actual=future.result()
                wanted=expected(text,marks)
                assert actual==wanted,(text,actual,wanted)
    print(f"JDK{version} {'baseline missing all' if baseline else 'exact'} {len(FOLD)} folded-divisor spans; "
          f"{len(ALREADY)} preserved earlier failure, {len(QUIET)} quiet controls",flush=True)


if __name__=="__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("--baseline",action="store_true")
    parser.add_argument("jdk",type=Path,nargs="+")
    args=parser.parse_args()
    for jdk in args.jdk:
        run(jdk,args.baseline)
