import sys
import json
from ddgs import DDGS

query = sys.argv[1]
max_results = int(sys.argv[2]) if len(sys.argv) > 2 else 5
timeout = int(sys.argv[3]) if len(sys.argv) > 3 else 300

try:
    results = DDGS(timeout=timeout).text(query, max_results=max_results)
    items = []
    for r in results:
        items.append({
            "title": r.get("title", ""),
            "url": r.get("href", ""),
            "snippet": r.get("body", ""),
        })
    print(json.dumps(items))
except Exception as e:
    print(json.dumps({"error": str(e)}))
