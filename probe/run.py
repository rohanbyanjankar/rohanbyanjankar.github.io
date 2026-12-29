import sys, json, re, html
sys.path.insert(0, "scripts")
from check_releases import get, make_session
s = make_session()
API = "https://www.nrb.org.np/api/wp/v2/"
r = get(s, API + "red?categories=163&per_page=30")
posts = r.json()
p = next(x for x in posts if "तालिका" in html.unescape(x["title"]["rendered"]))
print("KEYS", list(p.keys()))
blob = json.dumps(p, ensure_ascii=False)
print("LEN", len(blob)); print("ACF", json.dumps(p.get("acf"), ensure_ascii=False)[:600])
print("URLS", sorted(set(re.findall(r'https?:[^"\\ ]+?\.(?:pdf|xlsx?|docx?|zip)', blob.replace("\\/", "/"))))[:10])
print("CONTENT", re.sub(r"\s+", " ", p.get("content", {}).get("rendered", ""))[:500])
page = get(s, p["link"]).text
print("PAGE urls", sorted(set(re.findall(r'https?://[^"\' <>]+?\.(?:pdf|xlsx?|docx?|zip)', page)))[:12])
i = page.find("contents/uploads/20"); print("NEAR", re.sub(r"\s+", " ", page[max(0, i - 300):i + 300]))
for x in posts[:3]:
    print("POST", html.unescape(x["title"]["rendered"])[:60], x.get("date")[:10], x.get("categories"), json.dumps(x.get("acf"), ensure_ascii=False)[:300])
