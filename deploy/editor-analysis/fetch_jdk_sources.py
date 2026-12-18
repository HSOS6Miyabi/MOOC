"""Extract only the upstream Java source ZIP matching each of the locked Temurin builds.

The Linux container distribution provides the usable JDK but omits lib/src.zip.
The matching Windows distribution packages the same public Java sources, including java.desktop.
Only src.zip is copied to the final Linux stage; no PE file or download tooling is imported.
"""
import hashlib
import json
from pathlib import Path
import shutil
import sys
import tempfile
import time
import urllib.request
import zipfile


def extract(item, target):
    request = urllib.request.Request(item["source"], headers={"User-Agent": "SmartCourse-image-build"})
    with tempfile.TemporaryDirectory() as tmp:
        archive = Path(tmp) / "jdk.zip"
        for retry in range(3):
            try:
                with urllib.request.urlopen(request, timeout=100) as response, archive.open("wb") as out:
                    shutil.copyfileobj(response, out, 1024 * 1024)
                with archive.open("rb") as f:
                    if hashlib.file_digest(f, "sha256").hexdigest() == item["sha256"]:
                        break
            except (OSError, TimeoutError):
                if retry == 2:
                    raise
            if retry == 2:
                raise RuntimeError(f"Unverified Temurin sources for {item['version']}")
            time.sleep(2 << retry)
        with zipfile.ZipFile(archive) as jdk:
            candidates = [n for n in jdk.infolist() if n.filename.endswith("/lib/src.zip")]
            if len(candidates) != 1 or not 0 < candidates[0].file_size < 128 * 1024 * 1024:
                raise RuntimeError(f"Missing official source ZIP for {item['version']}")
            with jdk.open(candidates[0]) as src, target.open("wb") as out:
                shutil.copyfileobj(src, out)
    with zipfile.ZipFile(target) as sources:
        sources.getinfo("java.desktop/javax/swing/AbstractButton.java")
        sources.getinfo("java.base/java/lang/String.java")
    print(f"Verified upstream JDK {item['version']} source ZIP: {target.stat().st_size} bytes", flush=True)


def main():
    lock, output = map(Path, sys.argv[1:])
    versions = json.loads(lock.read_text(encoding="utf-8"))
    output.mkdir(parents=True)
    for version in ("jdk21", "jdk25"):
        extract(versions[version], output / (version + ".zip"))


if __name__ == "__main__":
    main()
