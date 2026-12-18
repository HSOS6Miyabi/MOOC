"""Construct a non-executable type-source tree: no .pth, .exe, extension libraries, or site plugins."""
import sys,zipfile
from pathlib import Path
wheels,target=map(Path,sys.argv[1:])
for w in sorted(wheels.glob("*.whl")):
 with zipfile.ZipFile(w) as z:
    for i in z.infolist():
        p=Path(i.filename)
        if p.is_absolute() or ".." in p.parts or any(q.endswith((".data",".dist-info")) for q in p.parts):continue
        if p.suffix not in (".py",".pyi") and p.name!="py.typed":continue
        output=target/p
        output.parent.mkdir(parents=True,exist_ok=True);output.write_bytes(z.read(i))
