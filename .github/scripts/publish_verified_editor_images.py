"""Fixed, reviewed CI artifact publication; no user supplied images, tags or URLs.

The manual workflow runs only on this repository's master after the existing
full-validation CI for that exact master commit has succeeded. It verifies both
archives before authenticating to Docker Hub; no API image or latest tag is
published by this script. The actual immutable deployment reference is the digest.
"""
import hashlib
import json
import os
import re
import subprocess
import sys
import tarfile
import urllib.error
import urllib.request
import zipfile
from dataclasses import dataclass
from pathlib import Path


REPO = "HSOS6Miyabi/MOOC"
REGISTRY = "docker.io/kenvix/mooc"
HUB = "https://hub.docker.com/v2/repositories/kenvix/mooc/"
RUN = 50780119925
RUN_HEAD = "6eeca52528ef76bfbd9a83fd9df10d7becac506c"
SOURCE = "7a6f38b496c51153a49b77a829d931c79c1bc065"
BRANCH = "dot/verify-sc-editor-images-7a6f38b"
CONTEXTS = {
    "checkout": RUN_HEAD,
    "candidate": SOURCE,
    "analysis_tree": "35d2da4870e7285bd0e4b0c16a0525ef39e76366",
    "runtime_tree": "1f18c8d8a0e644be636725f41ac7cef469d7bbb9",
}
# Exact Git object IDs from the fixed Dockerfile's two runtime-context COPY
# inputs. The unchanged analysis tree includes the Dockerfile and its locks.
# Other runtime files (for example guest.py) do not enter either editor image.
RUNTIME_INPUTS = {
    "deploy/windows-judge/requirements-cp315-win64.lock": "84f85e11029db5cb5c2e9ddf730a7675392d46de",
    "deploy/windows-judge/runtime-lock.json": "e5df96d69b5767a532db90cc103fa59f3422f9fa",
}
HEX = re.compile(r"[0-9a-f]{64}\Z")


@dataclass(frozen=True)
class Image:
    role: str
    artifact_id: int
    zip_size: int
    zip_sha: str
    tar_size: int
    tar_sha: str
    manifest: str
    config: str
    layers: int
    tag: str

    @property
    def name(self):
        return f"editor-{self.role}-oci-7a6f38b"

    @property
    def ref(self):
        return f"{REGISTRY}:{self.tag}"


IMAGES = (
    Image("gateway", 17429445764, 58045017,
          "4b7a5709f17f3e2131aef2d19f95c22b702aea1f5a88ce949d1999f6b7d215cc",
          58029568, "1e56d3048e35f24dba541b1d3ce600d26fad01810145d0da16cd3576d802b41f",
          "13c233bdd92f68b21aa9f49503591d544d034981671f1165644b099f023f1e99",
          "9cab563918d9c902c006f3d8db89dddf3a445b7149ce173a3de06a69726d088e", 8,
          "editor-gateway-7a6f38b-13c233bd"),
    Image("worker", 17429190572, 623807387,
          "e9626d18a56203fd1ed3efeebc336df2e7b9fe0e1e2884d65164a2bff3310f79",
          623790080, "f304b879f72efa91f1c2439284243124e03def5a0a9a7ca541d71180e26cdad2",
          "b50255249d4c8050ab9c4e7e20bac7d06efde40ebf0705d3cb503555d8db31f0",
          "cab7cadc9a136c76d90b9808582b43ad0c60f93bc5c24a2c25a812548182f423", 22,
          "editor-worker-7a6f38b-b5025524"),
)


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def sha(data):
    return hashlib.sha256(data).hexdigest()


def file_sha(path):
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def context_guard():
    require(os.environ.get("GITHUB_ACTIONS") == "true", "only hosted workflow execution")
    require(os.environ.get("GITHUB_REPOSITORY") == REPO, "wrong repository")
    require(os.environ.get("GITHUB_REF") == "refs/heads/master", "only master")
    require(os.environ.get("GITHUB_EVENT_NAME") == "workflow_dispatch", "only manual dispatch")
    require(os.environ.get("GITHUB_WORKFLOW_REF") ==
            f"{REPO}/.github/workflows/publish-verified-editor-images.yml@refs/heads/master",
            "wrong workflow reference")
    commit = os.environ.get("GITHUB_SHA", "")
    require(re.fullmatch(r"[0-9a-f]{40}", commit), "missing checked-out revision")
    return commit


def command(args, label, timeout=180):
    # Capture failures rather than logging redirects, auth details or raw tool stderr.
    try:
        result = subprocess.run(args, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                timeout=timeout, check=False)
    except (OSError, subprocess.TimeoutExpired):
        raise RuntimeError(f"{label} did not complete") from None
    return result


def gh_json(path):
    result = command(["gh", "api", path], "GitHub metadata lookup")
    require(result.returncode == 0, "GitHub metadata lookup failed")
    return json.loads(result.stdout)


def git_value(args):
    result = command(["git", *args], "Checked-out Git context lookup")
    require(result.returncode == 0, "checked-out Git context lookup failed")
    return result.stdout.decode("utf-8").strip()


def require_source_context(commit):
    require(git_value(["rev-parse", "HEAD"]) == commit, "checkout SHA differs from dispatch")
    require(git_value(["rev-parse", "HEAD:deploy/editor-analysis"]) == CONTEXTS["analysis_tree"],
            "analysis build context changed; verify new editor artifacts instead")
    for path, digest in RUNTIME_INPUTS.items():
        require(git_value(["rev-parse", "HEAD:" + path]) == digest,
                "runtime build input changed; verify new editor artifacts instead")
    require(not git_value(["status", "--porcelain", "--untracked-files=all", "--ignored", "--",
                           "deploy/editor-analysis", *RUNTIME_INPUTS]),
            "editor build inputs differ from the checked-out revision")
    print("Verified dispatch checkout matches the reviewed editor build inputs")


def require_main_validation(commit):
    ref = gh_json(f"repos/{REPO}/git/ref/heads/master")
    require(ref["object"]["sha"] == commit, "master advanced; dispatch the current tested commit")
    runs = gh_json(f"repos/{REPO}/actions/workflows/ci.yml/runs?head_sha={commit}&event=push&status=success&per_page=20")
    for row in runs["workflow_runs"]:
        if (row["head_sha"] != commit or row["head_branch"] != "master"
                or row["event"] != "push" or row["conclusion"] != "success"):
            continue
        jobs = gh_json(f"repos/{REPO}/actions/runs/{row['id']}/jobs?filter=latest&per_page=100")
        if any(j["name"] == "Full validation" and j["conclusion"] == "success" for j in jobs["jobs"]):
            print(f"Existing master CI gate passed: {row['id']}")
            return
    raise RuntimeError("existing exact-master Full validation CI has not succeeded")


def verify_official_metadata():
    repo = gh_json(f"repos/{REPO}")
    require(repo["full_name"] == REPO and repo["private"] is False, "source is not the expected public repository")
    run = gh_json(f"repos/{REPO}/actions/runs/{RUN}")
    require(run["head_sha"] == RUN_HEAD and run["head_branch"] == BRANCH
            and run["event"] == "push" and run["status"] == "completed"
            and run["conclusion"] == "success"
            and run["path"] == ".github/workflows/editor-image-artifact-fixture.yml",
            "fixed image verification run changed or did not pass")
    jobs = gh_json(f"repos/{REPO}/actions/runs/{RUN}/jobs?filter=latest&per_page=100")
    require(any(j["name"] == "final-editor-images" and j["conclusion"] == "success"
                for j in jobs["jobs"]), "fixed image verification job did not pass")
    artifacts = gh_json(f"repos/{REPO}/actions/runs/{RUN}/artifacts?per_page=100")["artifacts"]
    by_id = {a["id"]: a for a in artifacts}
    for image in IMAGES:
        a = by_id.get(image.artifact_id, {})
        require(a.get("name") == image.name and a.get("expired") is False
                and a.get("size_in_bytes") == image.zip_size
                and a.get("digest") == "sha256:" + image.zip_sha,
                f"{image.role}: official archive metadata differs or expired")


def download(image, path):
    # The official API follows its short-lived redirect internally; never print it.
    with path.open("xb") as out:
        try:
            status = subprocess.run(["gh", "api", f"repos/{REPO}/actions/artifacts/{image.artifact_id}/zip"],
                                    stdout=out, stderr=subprocess.PIPE, timeout=600, check=False).returncode
        except (OSError, subprocess.TimeoutExpired):
            raise RuntimeError(f"{image.role}: fixed archive download did not complete") from None
    require(status == 0, f"{image.role}: fixed archive download failed")


class Reader:
    def __init__(self, source, sink):
        self.source, self.sink = source, sink
        self.hash = hashlib.sha256()
        self.n = 0

    def read(self, size=-1):
        data = self.source.read(size)
        self.hash.update(data)
        self.n += len(data)
        if self.sink is not None:
            self.sink.write(data)
        return data


def verify_archive(image, path, sink=None):
    require(path.stat().st_size == image.zip_size and file_sha(path) == image.zip_sha,
            f"{image.role}: ZIP SHA/length mismatch")
    with zipfile.ZipFile(path) as z:
        role = image.role
        allowed = {f"{role}.oci.tar", f"{role}-archive.sha256", f"{role}-build.json",
                   f"{role}-digests.json", "source-contexts.txt"}
        if role == "worker":
            allowed.update({"static-diagnostics.txt", "acceptance-scope.txt"})
        require(len(z.infolist()) == len(allowed) and set(z.namelist()) == allowed,
                f"{role}: unexpected ZIP members")
        require(z.getinfo(f"{role}.oci.tar").file_size == image.tar_size, f"{role}: tar length mismatch")
        contexts = dict(line.split("=", 1) for line in z.read("source-contexts.txt").decode().splitlines())
        require(contexts == CONTEXTS, f"{role}: source contexts mismatch")
        require(z.read(f"{role}-archive.sha256").decode().split() ==
                [image.tar_sha, f"{role}.oci.tar"], f"{role}: archive digest receipt mismatch")
        receipt = json.loads(z.read(f"{role}-digests.json"))
        require(receipt == {"loaded_config_digest": "sha256:" + image.config,
                            "oci_index_descriptor_digest": "sha256:" + image.manifest,
                            "oci_manifest_digest": "sha256:" + image.manifest,
                            "platform": "linux/amd64", "target": role, "verified_layers": image.layers},
                f"{role}: verified image receipt mismatch")
        with z.open(f"{role}.oci.tar") as src:
            reader = Reader(src, sink)
            blobs, small, seen = {}, {}, set()
            with tarfile.open(fileobj=reader, mode="r|", bufsize=1024 * 1024) as tar:
                for member in tar:
                    name = member.name.removeprefix("./")
                    require(name not in seen, f"{role}: duplicate archive member")
                    seen.add(name)
                    if member.isdir():
                        require(name in {"blobs", "blobs/sha256"}, f"{role}: unexpected archive directory")
                        continue
                    require(member.isfile(), f"{role}: unexpected archive type")
                    blob = name.removeprefix("blobs/sha256/")
                    require(name in {"index.json", "oci-layout"} or
                            (name.startswith("blobs/sha256/") and HEX.fullmatch(blob)),
                            f"{role}: unexpected OCI path")
                    f = tar.extractfile(member)
                    require(f is not None, f"{role}: unavailable archive member")
                    if name in {"index.json", "oci-layout"} or blob in {image.manifest, image.config}:
                        require(member.size <= 1024 * 1024, f"{role}: oversized OCI metadata")
                        data = f.read()
                        digest = sha(data)
                        small[name] = json.loads(data)
                    else:
                        digest = hashlib.file_digest(f, "sha256").hexdigest()
                    if name.startswith("blobs/sha256/"):
                        require(digest == blob, f"{role}: blob SHA mismatch")
                        blobs[blob] = member.size
            while reader.read(4 * 1024 * 1024):
                pass
            require(reader.n == image.tar_size and reader.hash.hexdigest() == image.tar_sha,
                    f"{role}: tar SHA/length mismatch")
    require(small["oci-layout"]["imageLayoutVersion"] == "1.0.0", f"{role}: OCI layout mismatch")
    descriptors = small["index.json"]["manifests"]
    require(len(descriptors) == 1, f"{role}: expected one image descriptor")
    descriptor = descriptors[0]
    require(descriptor["digest"] == "sha256:" + image.manifest
            and descriptor["size"] == blobs[image.manifest], f"{role}: manifest descriptor mismatch")
    manifest = small[f"blobs/sha256/{image.manifest}"]
    require(manifest["config"]["digest"] == "sha256:" + image.config
            and manifest["config"]["size"] == blobs[image.config], f"{role}: config descriptor mismatch")
    config = small[f"blobs/sha256/{image.config}"]
    require((config["os"], config["architecture"]) == ("linux", "amd64"), f"{role}: wrong platform")
    require(len(manifest["layers"]) == image.layers
            and len(config["rootfs"]["diff_ids"]) == image.layers, f"{role}: wrong layer count")
    references = {image.manifest, image.config}
    for layer in manifest["layers"]:
        require(layer["digest"].startswith("sha256:"), f"{role}: unexpected layer digest")
        blob = layer["digest"][7:]
        require(blobs.get(blob) == layer["size"], f"{role}: layer descriptor mismatch")
        references.add(blob)
    require(set(blobs) == references and len(blobs) == image.layers + 2,
            f"{role}: unreferenced or missing blobs")
    print(f"Verified {role}: ZIP/TAR/manifest/config and all {len(blobs)} OCI blobs", flush=True)


def workdir():
    return Path(os.environ["RUNNER_TEMP"]) / "sc-verified-editor-oci"


def prepare():
    commit = context_guard()
    require_source_context(commit)
    require_main_validation(commit)
    verify_official_metadata()
    path = workdir()
    path.mkdir(exist_ok=False)
    for image in IMAGES:
        archive = path / f"{image.role}.zip"
        download(image, archive)
        with (path / f"{image.role}.oci.tar").open("xb") as sink:
            verify_archive(image, archive, sink)
    require_main_validation(commit)  # No login if master advanced during verification.


def prelogin():
    # The tool installation can take time; stop before exposing registry credentials
    # if the exact tested master or its build inputs changed in the meantime.
    commit = context_guard()
    require_source_context(commit)
    require_main_validation(commit)


def hub_json(path):
    try:
        with urllib.request.urlopen(HUB + path, timeout=20) as response:
            require(response.status == 200, "unexpected Docker Hub response")
            return json.load(response)
    except urllib.error.HTTPError as err:
        if err.code == 404:
            return None
        raise RuntimeError("Docker Hub public lookup failed") from None
    except (OSError, ValueError):
        raise RuntimeError("Docker Hub public lookup failed") from None


def tag_decision(image, hub_exists, digest, manifest_unknown):
    if digest is not None:
        require(digest == image.manifest, f"{image.role}: tag already points to a different digest; refusing overwrite")
        return "skip"
    require(not hub_exists and manifest_unknown, f"{image.role}: tag absence not verified; refusing write")
    return "copy"


def inspect_tag(image, authfile):
    hub_exists = hub_json(f"tags/{image.tag}/") is not None
    result = command(["skopeo", "inspect", "--authfile", str(authfile), "--tls-verify=true",
                      "--raw", "docker://" + image.ref], "Registry manifest lookup", timeout=180)
    if result.returncode == 0:
        return tag_decision(image, hub_exists, sha(result.stdout), False)
    # Only an explicit registry missing-manifest response plus public API 404 permits a new tag.
    return tag_decision(image, hub_exists, None, b"manifest unknown" in result.stderr.lower())


def publish():
    context_guard()
    repo = hub_json("")
    require(repo and repo.get("namespace") == "kenvix" and repo.get("name") == "mooc"
            and repo.get("is_private") is False, "destination not the expected public repository")
    authfile = Path.home() / ".docker" / "config.json"
    require(authfile.is_file(), "managed Docker Hub login missing")
    path = workdir()
    # Both archives were verified before login; check again after the intervening step.
    for image in IMAGES:
        tar = path / f"{image.role}.oci.tar"
        require(tar.stat().st_size == image.tar_size and file_sha(tar) == image.tar_sha,
                f"{image.role}: verified tar changed")
    # Preflight both roles before a write. A foreign concurrent tag writer cannot
    # be atomically excluded by the standard registry protocol; use immutable
    # digest references and the existing single authorized release writer.
    for image in IMAGES:
        inspect_tag(image, authfile)
    for image in IMAGES:
        action = inspect_tag(image, authfile)
        if action == "copy":
            tar = path / f"{image.role}.oci.tar"
            result = command(["skopeo", "copy", "--authfile", str(authfile), "--dest-tls-verify=true",
                              "--preserve-digests", "--format", "oci", "oci-archive:" + str(tar),
                              "docker://" + image.ref], "Exact OCI registry copy", timeout=1200)
            require(result.returncode == 0, f"{image.role}: digest-preserving registry copy failed")
        else:
            print(f"{image.role}: exact tag already present; skipped")
        require(inspect_tag(image, authfile) == "skip", f"{image.role}: remote digest verification failed")
        print(f"Verified {image.ref} -> {REGISTRY}@sha256:{image.manifest}")
    for image in IMAGES:
        require(inspect_tag(image, authfile) == "skip", f"{image.role}: final remote digest differs")


if __name__ == "__main__":
    try:
        require(len(sys.argv) == 2 and sys.argv[1] in {"prepare", "prelogin", "publish"},
                "expected fixed workflow phase")
        {"prepare": prepare, "prelogin": prelogin, "publish": publish}[sys.argv[1]]()
    except (OSError, ValueError, KeyError, RuntimeError, tarfile.TarError, zipfile.BadZipFile) as exc:
        # Only our fixed messages are logged. Tool errors may contain download redirects.
        print(str(exc) if isinstance(exc, RuntimeError) else "Verified editor publication failed; no unchecked write", file=sys.stderr)
        raise SystemExit(1) from None