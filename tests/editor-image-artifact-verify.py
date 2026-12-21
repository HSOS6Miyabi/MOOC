"""Verify a CI-generated OCI archive against the actual loaded image config. No extraction or network."""
import hashlib
import json
import sys
import tarfile


def main(archive, loaded_config, target):
    with tarfile.open(archive, "r:*") as tar:
        def member(name):
            try:
                return tar.getmember(name)
            except KeyError:
                return tar.getmember("./" + name)

        def read_json(name):
            with tar.extractfile(member(name)) as source:
                return json.load(source)

        def verify_blob(descriptor, read=False):
            digest = descriptor["digest"]
            scheme, value = digest.split(":", 1)
            assert scheme == "sha256" and len(value) == 64
            entry = member("blobs/sha256/" + value)
            assert entry.isfile() and entry.size == descriptor["size"]
            hasher = hashlib.sha256()
            pieces = []
            with tar.extractfile(entry) as source:
                while chunk := source.read(1024 * 1024):
                    hasher.update(chunk)
                    if read:
                        pieces.append(chunk)
            assert hasher.hexdigest() == value, "OCI blob digest mismatch"
            return json.loads(b"".join(pieces)) if read else None

        index = read_json("index.json")
        descriptors = index["manifests"]
        assert len(descriptors) == 1, "expected one non-attested linux/amd64 image"
        manifest_ref = descriptors[0]
        manifest = verify_blob(manifest_ref, read=True)
        while "manifests" in manifest:
            matches = [item for item in manifest["manifests"]
                       if item.get("platform", {}).get("os") == "linux" and item.get("platform", {}).get("architecture") == "amd64"]
            assert len(matches) == 1, "expected exactly one linux/amd64 image manifest"
            manifest_ref = matches[0]
            manifest = verify_blob(manifest_ref, read=True)
        config = verify_blob(manifest["config"], read=True)
        assert config["os"] == "linux" and config["architecture"] == "amd64"
        assert manifest["config"]["digest"] == loaded_config, "loaded image is not the archive runtime"
        for layer in manifest["layers"]:
            verify_blob(layer)
        print(json.dumps({"target": target, "platform": "linux/amd64", "oci_index_descriptor_digest": descriptors[0]["digest"],
                          "oci_manifest_digest": manifest_ref["digest"], "loaded_config_digest": loaded_config,
                          "verified_layers": len(manifest["layers"])}, sort_keys=True))


if __name__ == "__main__":
    main(*sys.argv[1:])