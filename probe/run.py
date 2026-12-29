import sys, json, re, html
sys.path.insert(0, "scripts")
from check_releases import get, make_session, anchors
s = make_session()
def show(title, fn):
    print("\n=====", title)
    try: fn()
    except Exception as e: print("FAILED", type(e).__name__, str(e)[:200])
def nrb_root():
    d = get(s, "https://www.nrb.org.np/api/").json()
    print("namespaces", d.get("namespaces"))
def nrb_types():
    d = get(s, "https://www.nrb.org.np/api/wp/v2/types").json()
    for k, v in d.items(): print(" type", k, v.get("rest_base"), v.get("taxonomies"))
def nrb_cats():
    page, cats = 1, []
    while True:
        r = get(s, f"https://www.nrb.org.np/api/wp/v2/categories?per_page=100&page={page}&_fields=id,slug,name,count,parent")
        cats += r.json()
        if page >= int(r.headers.get("X-WP-TotalPages", 1)): break
        page += 1
    print("categories", len(cats), "posts in all", sum(c["count"] for c in cats))
    for c in sorted(cats, key=lambda c: -c["count"]):
        if c["count"] >= 3: print(f'  {c["id"]}|{c["parent"]}|{c["count"]}|{c["slug"][:48]}|{html.unescape(c["name"])[:60]}')
def nrb_post():
    r = get(s, "https://www.nrb.org.np/api/wp/v2/posts?per_page=3&_fields=id,date,link,title,categories,tags")
    print("total posts", r.headers.get("X-WP-Total"), "pages", r.headers.get("X-WP-TotalPages"))
    print(json.dumps(r.json(), ensure_ascii=False)[:900])
    d = get(s, "https://www.nrb.org.np/api/wp/v2/taxonomies").json(); print("taxonomies", {k: v.get("rest_base") for k, v in d.items()})
def nrb_search():
    for q in ["capacity utilization", "economic activities study", "क्षमता उपयोग"]:
        r = get(s, "https://www.nrb.org.np/api/wp/v2/search?per_page=8&search=" + q)
        print(q, r.headers.get("X-WP-Total"), [(x.get("title", "")[:70], x.get("url", "")[-60:]) for x in r.json()][:8])
def mof_home():
    page = get(s, "https://mof.gov.np/").text
    seen = set()
    for u, t in anchors(page, "https://mof.gov.np/"):
        if "mof.gov.np" in u and u not in seen and not re.search(r"/content/\d+/", u) and t:
            seen.add(u); print("  ", t[:50], "->", u[:110])
for name, fn in [("nrb api root", nrb_root), ("nrb types", nrb_types), ("nrb categories", nrb_cats), ("nrb posts", nrb_post), ("nrb search", nrb_search), ("mof home links", mof_home)]:
    show(name, fn)
