import sys, json, re, html
sys.path.insert(0, "scripts")
from check_releases import get, make_session, anchors, text_of
s = make_session()
API = "https://www.nrb.org.np/api/wp/v2/"
def show(title, fn):
    print("\n=====", title)
    try: fn()
    except Exception as e: print("FAILED", type(e).__name__, str(e)[:200])
def files(url):
    page = get(s, url).text
    out = [(t, u) for u, t in anchors(page, url) if re.search(r"\.(pdf|xlsx?|docx?|zip|rar)(\?|$)", u, re.I)]
    for t, u in out[:8]: print("       FILE", t[:50], "->", u.replace("https://www.nrb.org.np", "")[:130])
    if not out: print("       no file links;", len(page), "bytes")
def tables():
    r = get(s, API + "red?categories=163&per_page=100&_fields=id,date,link,title")
    posts = r.json()
    hits = [p for p in posts if re.search(r"तालिका|table", html.unescape(p["title"]["rendered"]), re.I)]
    print("table posts", len(hits), "of", len(posts))
    for p in hits[:14]: print("  ", p["date"][:10], html.unescape(p["title"]["rendered"])[:90])
    for p in hits[:2] + [x for x in posts if x not in hits][:1]:
        print("  >>", html.unescape(p["title"]["rendered"])[:80]); files(p["link"])
def mof():
    pages = {}
    for slug in ["budget-speech", "economic-survey", "bulletin"]:
        url = f"https://mof.gov.np/category/{slug}/"
        page = get(s, url).text
        pages[slug] = (page, [(u, t) for u, t in anchors(page, url) if re.search(r"/content/\d+/", u)])
    common = set.intersection(*[set(u for u, _ in v[1]) for v in pages.values()])
    for slug, (page, items) in pages.items():
        own = [(u, t) for u, t in items if u not in common]
        seen, uniq = set(), []
        for u, t in own:
            if u not in seen: seen.add(u); uniq.append((u, t))
        print(slug, "own links", len(uniq), "| page params", sorted(set(re.findall(r"[?&]page=(\d+)", page)))[-2:])
        for u, t in uniq[:5]: print("    ", t[:70], "|", u.replace("https://mof.gov.np", "")[:70])
        if uniq:
            i = page.find(uniq[0][0].replace("https://mof.gov.np", ""))
            print("   MARKUP:", re.sub(r"\s+", " ", page[max(0, i - 700):i + 900]))
    p2 = get(s, "https://mof.gov.np/category/budget-speech/?page=2").text
    own2 = [t for u, t in anchors(p2, "https://mof.gov.np/") if re.search(r"/content/\d+/", u) and u not in common]
    print("budget-speech page 2 own links", len(set(own2)), own2[:3])
show("nrb economic activity tables", tables); show("mof listings", mof)
