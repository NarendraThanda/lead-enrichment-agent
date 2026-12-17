"""Download the official Qwen GGUF once and check its SHA-256 before use."""

import hashlib
from pathlib import Path

import httpx

FILE = "qwen2.5-3b-instruct-q4_k_m.gguf"
URL = f"https://huggingface.co/Qwen/Qwen2.5-3B-Instruct-GGUF/resolve/main/{FILE}"
SHA256 = "626b4a6678b86442240e33df819e00132d3ba7dddfe1cdc4fbb18e0a9615c62d"


def main() -> None:
    dest = Path("models") / FILE
    dest.parent.mkdir(exist_ok=True)
    if dest.exists():
        with dest.open("rb") as f:
            if hashlib.file_digest(f, "sha256").hexdigest() == SHA256:
                print(f"Verified {dest}")
                return
        raise SystemExit(
            f"Checksum mismatch on existing file {dest}. Move it aside and retry."
        )
    tmp = dest.with_suffix(".gguf.part")
    digest = hashlib.sha256()
    with httpx.stream("GET", URL, follow_redirects=True, timeout=120) as response:
        response.raise_for_status()
        with tmp.open("wb") as f:
            for i, chunk in enumerate(response.iter_bytes(1024 * 1024), 1):
                f.write(chunk)
                digest.update(chunk)
                if i % 100 == 0:
                    print(f"{i} MiB received", flush=True)
    if digest.hexdigest() != SHA256:
        raise SystemExit("Incomplete or corrupt model. Re-run download_model.py.")
    tmp.replace(dest)
    print(f"Verified {dest}")


if __name__ == "__main__":
    main()
