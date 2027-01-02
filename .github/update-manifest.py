"""Collect the signed desktop payloads and write Tauri's static update manifest."""

import json
from pathlib import Path
import shutil
import sys

version, tag, repository = sys.argv[1:]
artifacts = Path("release-artifacts")
release = Path("release-files")
base_url = f"https://github.com/{repository}/releases/download/{tag}"


def asset(build: str, name: str) -> Path:
    matches = list((artifacts / f"Marrow-{build}").rglob(name))
    if len(matches) != 1 or not matches[0].stat().st_size:
        raise SystemExit(f"Expected one nonempty {name} in {build}")
    return matches[0]


setup = f"Marrow_{version}_x64-setup.exe"
appimage = f"Marrow_{version}_amd64.AppImage"
archive = "Marrow.app.tar.gz"
targets = {
    "windows-x86_64": ("Windows x64", setup, setup),
    "linux-x86_64": ("Linux x64", appimage, appimage),
    "darwin-aarch64": ("macOS arm64", archive, f"Marrow_{version}_aarch64.app.tar.gz"),
    "darwin-x86_64": ("macOS x64", archive, f"Marrow_{version}_x64.app.tar.gz"),
}

platforms = {}
for target, (build, source, name) in targets.items():
    payload = asset(build, source)
    signature = asset(build, f"{source}.sig").read_text(encoding="utf-8").strip()
    if not signature:
        raise SystemExit(f"Empty update signature for {target}")
    shutil.copyfile(payload, release / name)
    platforms[target] = {"url": f"{base_url}/{name}", "signature": signature}

(release / "latest.json").write_text(
    json.dumps({"version": version, "platforms": platforms}, indent=2) + "\n",
    encoding="utf-8",
)
