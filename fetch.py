import sys
import json

url = sys.argv[1]
max_chars = int(sys.argv[2]) if len(sys.argv) > 2 else 16000
max_bytes = max(max_chars * 4, 1024 * 1024)

try:
    import requests
    from html2text import html2text

    resp = requests.get(url, timeout=60, stream=True, headers={
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
    })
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

    if len(text) > max_chars:
        text = text[:max_chars] + f"\n\n... (truncated, {len(text)} chars total)"
    elif downloaded_truncated:
        text += f"\n\n... (download truncated after {bytes_read} bytes)"

    print(json.dumps({"content": text}))
except Exception as e:
    print(json.dumps({"error": str(e)}))
