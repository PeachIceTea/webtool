import sys
import json

url = sys.argv[1]
max_chars = int(sys.argv[2]) if len(sys.argv) > 2 else 16000

try:
    import requests
    from html2text import html2text

    resp = requests.get(url, timeout=60, headers={
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
    })
    resp.raise_for_status()

    text = html2text(resp.text)

    if not text.strip():
        print(json.dumps({"error": "page returned no readable text"}))
        sys.exit(0)

    if len(text) > max_chars:
        text = text[:max_chars] + f"\n\n... (truncated, {len(text)} chars total)"

    print(json.dumps({"content": text}))
except Exception as e:
    print(json.dumps({"error": str(e)}))
