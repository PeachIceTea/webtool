import json
import sys
import tempfile

import requests
from html2text import html2text

url = sys.argv[1]
max_chars = int(sys.argv[2]) if len(sys.argv) > 2 else 16000
max_bytes = max(max_chars * 4, 1024 * 1024 * 10)


def write_temp_fetch(text):
    with tempfile.NamedTemporaryFile(
        mode="w",
        encoding="utf-8",
        prefix="pi-web-fetch-",
        suffix=".txt",
        delete=False,
    ) as f:
        f.write(text)
        return f.name


try:
    resp = requests.get(
        url,
        timeout=60,
        stream=True,
        headers={
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
        },
    )
    resp.raise_for_status()

    chunks = []
    bytes_read = 0
    downloaded_truncated = False
    for chunk in resp.iter_content(chunk_size=65536):
        if not chunk:
            continue
        remaining = max_bytes - bytes_read
        if remaining <= 0:
            downloaded_truncated = True
            break
        chunks.append(chunk[:remaining])
        bytes_read += len(chunk[:remaining])
        if len(chunk) > remaining:
            downloaded_truncated = True
            break

    encoding = resp.encoding or resp.apparent_encoding or "utf-8"
    html = b"".join(chunks).decode(encoding, errors="replace")
    text = html2text(html)

    if not text.strip():
        print(json.dumps({"content": "(page returned no readable text)"}))
        sys.exit(0)

    temp_path = None
    original_chars = len(text)
    if len(text) > max_chars:
        temp_path = write_temp_fetch(text)
        text = (
            text[:max_chars]
            + f"\n\n[Showing first {max_chars} chars of {original_chars}. Full output: {temp_path}]"
        )
    elif downloaded_truncated:
        temp_path = write_temp_fetch(text)
        text += (
            f"\n\n[Download truncated after {bytes_read} bytes. "
            f"Output from downloaded portion: {temp_path}]"
        )

    result = {"content": text}
    if temp_path:
        result["temp_path"] = temp_path
    print(json.dumps(result))
except Exception as e:
    print(json.dumps({"error": str(e)}))
