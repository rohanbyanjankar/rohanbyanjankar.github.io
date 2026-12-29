import json, sys, time, pathlib, re
import requests
out = pathlib.Path("probe/out"); out.mkdir(parents=True, exist_ok=True)
H = {"User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126 Safari/537.36", "Accept-Language": "en"}
URLS = json.loads(pathlib.Path("probe/urls.json").read_text())
log = []
s = requests.Session(); s.headers.update(H)
for name, spec in URLS.items():
    t = time.time()
    try:
        for pre in spec.get("pre", []):
            s.get(pre, timeout=(15, 40))
        if spec.get("method") == "POST":
            data = dict(spec.get("data", {}))
            if spec.get("token_from"):
                page = s.get(spec["token_from"], timeout=(15, 40)).text
                m = re.search(r'name="_token"[^>]*value="([^"]+)"', page) or re.search(r'csrf-token"\s+content="([^"]+)"', page)
                if m: data["_token"] = m.group(1)
            r = s.post(spec["url"], data=data, timeout=(15, 60), headers=spec.get("headers", {}))
        else:
            r = s.get(spec["url"], timeout=(15, 60), headers=spec.get("headers", {}))
        (out / name).write_bytes(r.content)
        log.append(f"{name}: {r.status_code} {len(r.content)} bytes {r.headers.get('content-type')} {time.time()-t:.1f}s final={r.url}")
    except Exception as e:
        log.append(f"{name}: FAILED {type(e).__name__} {str(e)[:160]} {time.time()-t:.1f}s")
pathlib.Path("probe/out/_log.txt").write_text("\n".join(log) + "\n")
print("\n".join(log))
