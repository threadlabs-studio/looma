"""Stage and check the bounded public PR #565 visual fixtures."""

from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
from io import BytesIO
import json
import os
from pathlib import Path
import subprocess
import sys
from zipfile import ZipFile


MANIFEST = json.loads(Path(__file__).with_name("fixtures.json").read_text())
ARTIFACTS = MANIFEST["artifacts"]
API = "https://api.github.com/repos/threadlabs-studio/looma/actions/artifacts"


def validate_members(actual, expected, label):
    if actual != expected:
        raise ValueError(f"{label}: unexpected membership or file digest")


def stage_archive(artifact, root, archive_bytes):
    name = artifact["name"]
    if len(archive_bytes) != artifact["bytes"] or sha256(archive_bytes).hexdigest() != artifact["sha256"]:
        raise ValueError(f"{name}: original ZIP digest or size mismatch")
    with ZipFile(BytesIO(archive_bytes)) as archive:
        members = [entry.filename for entry in archive.infolist() if not entry.is_dir()]
        if len(members) != len(set(members)) or set(members) != set(artifact["files"]):
            raise ValueError(f"{name}: original ZIP membership mismatch")
        payloads = {member: archive.read(member) for member in members}
    validate_members(
        {member: sha256(payload).hexdigest() for member, payload in payloads.items()},
        artifact["files"],
        name,
    )
    for member, payload in payloads.items():
        target = root / name / member
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(payload)
    print(f"{name}: validated original ZIP {artifact['id']} and {len(members)} files", flush=True)


def stage_remote(root):
    # curl drops the Authorization header when followed to a different origin.
    # The token is the fixture job's read-only GitHub token.
    token = os.environ["GH_TOKEN"]

    def download(artifact):
        archive_bytes = subprocess.check_output(
            [
                "curl", "--fail", "--silent", "--show-error", "--location",
                "--proto", "=https", "--proto-redir", "=https", "--max-time", "25",
                "--retry", "1", "--retry-max-time", "30", "--header", "@-",
                f"{API}/{artifact['id']}/zip",
            ],
            input=f"Authorization: Bearer {token}\n".encode(),
        )
        stage_archive(artifact, root, archive_bytes)

    with ThreadPoolExecutor(max_workers=4) as pool:
        list(pool.map(download, ARTIFACTS))


def directory_hashes(root):
    return {
        file.relative_to(root).as_posix(): sha256(file.read_bytes()).hexdigest()
        for file in root.rglob("*") if file.is_file()
    }


def verify(root):
    expected = {item["name"]: item["files"] for item in ARTIFACTS}
    actual = {entry.name: directory_hashes(entry) for entry in root.iterdir() if entry.is_dir()}
    if set(actual) != {entry.name for entry in root.iterdir()} or actual != expected:
        raise ValueError("same-run extract: unexpected artifact names, members or file digests")
    print(f"Verified {len(actual)} same-run directories and {sum(map(len, actual.values()))} file digests.")


if __name__ == "__main__":
    mode, directory = sys.argv[1:]
    directory = Path(directory)
    if mode == "stage":
        stage_remote(directory)
        verify(directory)
    elif mode == "verify":
        verify(directory)
    elif mode == "report":
        validate_members(directory_hashes(directory), MANIFEST["reportFiles"], "canonical report")
        print("Verified all canonical report file digests.")
    else:
        raise ValueError(f"Unknown fixture command: {mode}")
