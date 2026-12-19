"""Build-time only: SHA256-locked official compiler + analysis dependencies. No dependency resolver at runtime."""
import hashlib,json,shutil,sys,urllib.request,zipfile
from pathlib import Path
root,directory=map(Path,sys.argv[1:]);root.mkdir(parents=True)
def fetch(url,digest,path):
 req=urllib.request.Request(url,headers={"User-Agent":"SmartCourse-image-build"})
 with urllib.request.urlopen(req,timeout=90) as r,path.open("wb") as out:shutil.copyfileobj(r,out)
 with path.open("rb") as f:actual=hashlib.file_digest(f,"sha256").hexdigest()
 if actual!=digest:raise RuntimeError("Unexpected artifact SHA256: "+path.name)
libs=root/"analysis";libs.mkdir()
for asset in json.loads((directory/"analysis-artifacts.json").read_text()):
 fetch(asset["url"],asset["sha256"],libs/asset["file"])
compiler=json.loads((directory/"runtime-lock.json").read_text())["kotlin"];archive=root/"kt.zip"
cache=Path("/opt/sc-kotlin-build-input/kotlin-compiler-2.5.0.zip")
if cache.is_file():
 with cache.open("rb") as f:actual=hashlib.file_digest(f,"sha256").hexdigest()
 if actual!=compiler["sha256"]:raise RuntimeError("Unexpected artifact SHA256: Kotlin compiler input")
 shutil.copyfile(cache,archive)
else:
 fetch(compiler["source"],compiler["sha256"],archive)
with zipfile.ZipFile(archive) as z:
 target=root/"compiler";target.mkdir()
 for entry in z.infolist():
  if entry.filename.startswith("kotlinc/lib/") and entry.filename.endswith(".jar"):
   with z.open(entry) as src,(target/Path(entry.filename).name).open("wb") as dst:shutil.copyfileobj(src,dst)
archive.unlink()
