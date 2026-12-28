"""Install the offline dictation engine for the current Mac user's private agent."""
import hashlib
import os
from pathlib import Path
import subprocess
import sys
import tempfile


root = Path.home() / "Library/Application Support/小松管钱/speech"
root.mkdir(mode=0o700, parents=True, exist_ok=True)
model_url = (
    "https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17"
    "/resolve/2365baeacb507f821a0c8120fcee3d484dba7a07/"
)
assets = {
    "model.int8.onnx": "c71f0ce00bec95b07744e116345e33d8cbbe08cef896382cf907bf4b51a2cd51",
    "tokens.txt": "f449eb28dc567533d7fa59be34e2abca8784f771850c78a47fb731a31429a1dc",
}


def digest(path):
    checksum = hashlib.sha256()
    with path.open("rb") as data:
        for block in iter(lambda: data.read(1024 * 1024), b""):
            checksum.update(block)
    return checksum.hexdigest()


def fetch_asset(name, expected):
    destination = root / name
    if destination.is_file() and digest(destination) == expected:
        return
    with tempfile.TemporaryDirectory(dir=root) as scratch:
        partial = Path(scratch) / name
        subprocess.run(["curl", "-fsSL", "--retry", "3", "--max-time", "300",
                        model_url + name, "-o", str(partial)], check=True)
        if digest(partial) != expected:
            raise RuntimeError("语音模型文件校验失败：" + name)
        os.replace(partial, destination)


if __name__ == "__main__":
    venv = root / "venv"
    python = venv / "bin/python"
    if not python.exists():
        subprocess.run([sys.executable, "-m", "venv", str(venv)], check=True)
    subprocess.run([str(python), "-m", "pip", "install", "--disable-pip-version-check", "--only-binary=:all:",
                    "sherpa-onnx==1.12.34", "soundfile==0.13.1", "numpy>=1.23,<3"], check=True)
    for name, expected in assets.items():
        fetch_asset(name, expected)
    print("Mac 本地语音识别已安装。")
