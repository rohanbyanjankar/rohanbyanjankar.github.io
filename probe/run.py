import sys, json, re, html
sys.path.insert(0, "scripts")
from check_releases import get, make_session, anchors, text_of
s = make_session()
API = "https://www.nrb.org.np/api/wp/v2/"
def show(title, fn):
    print("\n=====", title)
    try: fn()
    except Exception as e: print("FAILED", type(e).__name__, str(e)[:200])
def types():
    d = get(s, API + "types").json()
    print({k: v.get("name") for k, v in d.items() if "category" in v.get("taxonomies", [])})
def cat(cid):
    def run():
        d = get(s, API + "types").json()
        for k, v in d.items():
            if "category" not in v.get("taxonomies", []): continue
            try:
                r = s.get(f"{API}{v['rest_base']}?categories={cid}&per_page=4&_fields=id,date,link,title", timeout=(15, 40))
            except Exception as e: print(k, "ERR"); continue
            if r.status_code == 200 and r.json():
                print(f" {k}: total {r.headers.get('X-WP-Total')}")
                for p in r.json()[:4]: print("     ", p["date"][:10], html.unescape(p["title"]["rendered"])[:80], "|", p["link"].replace("https://www.nrb.org.np", "")[:70])
    return run
def files(url):
    def run():
        page = get(s, url).text
        for u, t in anchors(page, url):
            if re.search(r"\.(pdf|xlsx?|docx?|zip)(\?|$)", u, re.I): print("   FILE", t[:60], "->", u.replace("https://www.nrb.org.np", "")[:120])
    return run
def mof(slug):
    def run():
        url = f"https://mof.gov.np/category/{slug}/"
        page = get(s, url).text
        items = [(u, t) for u, t in anchors(page, url) if re.search(r"/content/\d+/", u) and t]
        print(len(items), "content links;", sorted(set(re.findall(r"[?&]page=(\d+)", page)))[-3:], "pages")
        for u, t in items[:6]: print("   ", t[:70], "|", u.replace("https://mof.gov.np", "")[:80])
        i = page.find(items[0][0].replace("https://mof.gov.np", "")) if items else -1
        print("   MARKUP:", re.sub(r"\s+", " ", page[max(0, i - 500):i + 500])[:1000])
    return run
show("types", types)
show("cat 163 economic activities study", cat(163)); show("cat 340 economic activity reports", cat(340))
show("search posts capacity", lambda: print([(x["title"][:60], x["url"][-70:], x.get("subtype")) for x in get(s, API + "search?per_page=10&search=economic activities study report yearly").json()]))
show("mof budget speech", mof("budget-speech")); show("mof economic survey", mof("economic-survey"))
