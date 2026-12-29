#!/usr/bin/env python3
"""Look for newly published statistics on the NRB, NSO and Ministry of Finance websites.

Runs once a day from .github/workflows/release-watch.yml. Every source page is read, the releases
listed on it are compared with those seen before, and data/releases/releases.json is rewritten. The
dashboard reads that file to show a notice when something new has been published.

The first time a source is read, what it already lists is recorded as existing ("seeded") and is not
announced. A source that cannot be reached keeps its earlier items and is marked as failed.

Output for the workflow (GITHUB_OUTPUT): new_count, and new_data=true when a new item belongs to a
source whose files feed the dashboard's database, so that the data workflow can be started.
"""
from __future__ import annotations

import hashlib
import html
import json
import os
import re
import sys
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urljoin

OUT = Path("data/releases/releases.json")
NRB = "https://www.nrb.org.np"
CME_PAGE = NRB + "/category/current-macroeconomic-situation/?department=red"
CME_MONTHS = ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"]
KEEP_GONE = 60            # items no longer on a page that are kept as history, per source

# kind "links": every link on the pages whose address matches `match` (and whose text matches `words`, if given).
# kind "cme":   NRB files its monthly situation reports by fiscal year and months covered; the newest are followed.
# kind "ckan":  datasets of a CKAN data portal, newest change first; a dataset counts again when it is updated.
# kind "page":  a page without a list of releases; a change in its visible text is reported.
SOURCES = [
    {"id": "nrb_cme", "agency": "NRB", "name": "Current Macroeconomic and Financial Situation", "kind": "cme", "data": True, "home": CME_PAGE},
    {"id": "nrb_qeb", "agency": "NRB", "name": "Quarterly Economic Bulletin", "kind": "links", "data": True,
     "pages": [NRB + "/category/economic-bulletin/quarterly-economic-bulletin/"], "match": r"/red/[^\"'?]*bulletin"},
    {"id": "nrb_database", "agency": "NRB", "name": "Database on the Nepalese Economy", "kind": "links", "data": True, "quiet": True,
     "pages": [NRB + "/database-on-nepalese-economy/real-sector/", NRB + "/database-on-nepalese-economy/fiscal-sector/",
               NRB + "/database-on-nepalese-economy/financial-sector/", NRB + "/database-on-nepalese-economy/external-sector/"],
     "match": r"/contents/uploads/[^\"'?]+\.xlsx?$"},
    {"id": "nrb_bfs", "agency": "NRB", "name": "Banking and Financial Statistics (monthly)", "kind": "links", "data": True,
     "pages": [NRB + "/category/monthly-statistics/?department=bfr"], "match": r"/bfr/[^\"'?]+"},
    {"id": "nso_data", "agency": "NSO", "name": "National Statistics Office data portal", "kind": "ckan", "home": "https://data.nsonepal.gov.np"},
    {"id": "nso_site", "agency": "NSO", "name": "National Statistics Office website", "kind": "links", "pages": ["https://nsonepal.gov.np/"],
     "match": r"/content/\d+/", "words": r"national account|gdp|gross domestic|price ind|consumer price|census|survey|statistic|estimate|quarterly|trade|"
                             r"लेखा|तथ्याङ्क|तथ्यांक|सूचकाङ्क|गणना|सर्वेक्षण|अनुमान",
     "skip": r"उमेदवार|आवेदन|पदमा|पदको|नामावली|सम्झौता|बैठक|कार्यविधि|नियमावली|सम्पर्क|candidate|application|short.?list|vacancy|tender|बोलपत्र"},
    {"id": "mof_site", "agency": "MoF", "name": "Ministry of Finance publications", "kind": "links", "pages": ["https://mof.gov.np/"],
     "match": r"/content/\d+/", "words": r"econom|survey|budget|bulletin|review|debt|revenue|macro|fiscal|report|statistic|rating|red-book|"
                                         r"white-paper|आर्थिक|बजेट|बुलेटिन|सर्वेक्षण|ऋण|राजस्व|प्रतिवेदन",
     "skip": r"सरुवा|पदस्थापन|निर्णयानुसार|transfer|posting|vacancy|bid|tender|बोलपत्र"},
    {"id": "mof_data", "agency": "MoF", "name": "Ministry of Finance macroeconomic data portal", "kind": "page",
     "pages": ["https://data.mof.gov.np/Default.aspx"]},
]


def make_session():
    import requests
    from requests.adapters import HTTPAdapter
    from urllib3.util.retry import Retry

    session = requests.Session()
    session.headers.update({"User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120 Safari/537.36",
                            "Accept-Language": "en,ne;q=0.8"})
    retry = Retry(total=2, connect=1, read=1, backoff_factor=2, status_forcelist=[429, 500, 502, 503, 504], allowed_methods=["GET"])
    session.mount("https://", HTTPAdapter(max_retries=retry))
    session.mount("http://", HTTPAdapter(max_retries=retry))
    return session


def text_of(fragment: str) -> str:
    return re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", " ", fragment))).strip()


def anchors(page: str, base: str):
    """(address, text) of every link, in document order."""
    out = []
    for m in re.finditer(r"<a\b([^>]*)>(.*?)</a>", page, flags=re.I | re.S):
        href = re.search(r"""href\s*=\s*["']([^"'#][^"']*)["']""", m.group(1), flags=re.I)
        if not href:
            continue
        label = text_of(m.group(2))
        if not label:
            title = re.search(r"""(?:title|aria-label)\s*=\s*["']([^"']+)["']""", m.group(1), flags=re.I)
            label = html.unescape(title.group(1)).strip() if title else ""
        out.append((urljoin(base, html.unescape(href.group(1)).strip()), label))
    return out


def name_from(url: str) -> str:
    stem = url.rstrip("/").rsplit("/", 1)[-1]
    return re.sub(r"[-_]+", " ", re.sub(r"\.(xlsx?|pdf)$", "", stem, flags=re.I)).strip().capitalize()


_bundles: dict[str, str] = {}


def completed_chain(host: str) -> str:
    """A CA bundle for a server that does not send its intermediate certificates.

    The missing certificates are fetched from the addresses named in the certificates themselves, and are
    used only if they lead, signature by signature, to a root that this machine already trusts. The
    request is then made with normal verification against that bundle.
    """
    if host in _bundles:
        return _bundles[host]
    import socket
    import ssl
    import tempfile
    import urllib.request

    import certifi
    from cryptography import x509
    from cryptography.hazmat.primitives.serialization import Encoding
    from cryptography.x509.oid import AuthorityInformationAccessOID, ExtensionOID

    loose = ssl.create_default_context()
    loose.check_hostname, loose.verify_mode = False, ssl.CERT_NONE     # only to read the certificate that names its issuer
    with socket.create_connection((host, 443), timeout=20) as sock, loose.wrap_socket(sock, server_hostname=host) as tls:
        cert = x509.load_der_x509_certificate(tls.getpeercert(binary_form=True))
    roots = x509.load_pem_x509_certificates(Path(certifi.where()).read_bytes())
    chain = []
    for _ in range(4):
        anchor = next((r for r in roots if r.subject == cert.issuer), None)
        if anchor is not None:
            cert.verify_directly_issued_by(anchor)                     # raises if the signature is not the root's
            break
        access = cert.extensions.get_extension_for_oid(ExtensionOID.AUTHORITY_INFORMATION_ACCESS).value
        address = next(d.access_location.value for d in access if d.access_method == AuthorityInformationAccessOID.CA_ISSUERS)
        raw = urllib.request.urlopen(address, timeout=20).read()        # noqa: S310 - certificate download, checked below
        parent = x509.load_pem_x509_certificate(raw) if raw.lstrip().startswith(b"-----") else x509.load_der_x509_certificate(raw)
        cert.verify_directly_issued_by(parent)
        chain.append(parent)
        cert = parent
    else:
        raise ValueError("the certificate chain does not reach a trusted root")
    bundle = tempfile.NamedTemporaryFile(delete=False, suffix=".pem")
    bundle.write(Path(certifi.where()).read_bytes() + b"\n" + b"".join(c.public_bytes(Encoding.PEM) for c in chain))
    bundle.close()
    _bundles[host] = bundle.name
    return bundle.name


def get(session, url):
    import requests
    from urllib.parse import urlsplit

    try:
        response = session.get(url, timeout=(15, 60))
    except requests.exceptions.SSLError:
        response = session.get(url, timeout=(15, 60), verify=completed_chain(urlsplit(url).hostname))
    response.raise_for_status()
    response.encoding = response.encoding if response.encoding and response.encoding.lower() != "iso-8859-1" else "utf-8"
    return response


def read_links(session, source):
    items, seen = [], set()
    for page in source["pages"]:
        response = get(session, page)
        for url, label in anchors(response.text, response.url):
            if url in seen or not re.search(source["match"], url.split("?")[0], flags=re.I):
                continue
            if source.get("words") and not re.search(source["words"], f"{label} {url}", flags=re.I):
                continue
            if source.get("skip") and re.search(source["skip"], f"{label} {url}", flags=re.I):
                continue
            if len(label) < 5 or label.lower() in {"download", "view", "click here", "read more"}:
                label = name_from(url)
            seen.add(url)
            items.append({"key": url, "title": label[:220], "url": url})
    return items


def nepali_fiscal_years(today=None):
    today = today or datetime.now(timezone.utc)
    start = today.year + (57 if (today.month, today.day) >= (7, 16) else 56)
    return [f"{y}-{str(y + 1)[-2:]}" for y in (start, start - 1)]


def cme_rank(sub: str) -> int:
    for n, word in enumerate(CME_MONTHS, start=1):
        if re.fullmatch(rf"{word}-months?", sub):
            return n
    return 13 if "annual" in sub else 0


def read_cme(session, source):
    items, seen = [], set()
    for fy in nepali_fiscal_years():
        page = get(session, f"{CME_PAGE}&fy={fy}")
        subs = sorted({m for m in re.findall(r"subcategory=([a-z-]+)", page.text) if cme_rank(m)}, key=cme_rank, reverse=True)
        for sub in subs[:3]:
            listing = get(session, f"{CME_PAGE}&fy={fy}&subcategory={sub}")
            for url, label in anchors(listing.text, listing.url):
                if url in seen or not re.search(r"/red/current-macroeconomic", url, flags=re.I):
                    continue
                seen.add(url)
                items.append({"key": url, "title": (label if len(label) > 8 else name_from(url))[:220], "url": url,
                              "feeds_database": "table" in url.lower()})
        if items:
            break                                   # the previous fiscal year is only read while the new one is empty
    return items


def read_ckan(session, source):
    api = source["home"].rstrip("/") + "/api/3/action/package_search?rows=40&sort=metadata_modified%20desc"
    payload = get(session, api).json()
    items = []
    for pkg in payload.get("result", {}).get("results", []):
        changed = (pkg.get("metadata_modified") or "")[:10]
        title = pkg.get("title") or pkg.get("name") or "Dataset"
        items.append({"key": f"{pkg.get('id') or pkg.get('name')}@{changed}", "title": f"{title.replace('_', ' ')} (updated {changed})"[:220],
                      "url": f"{source['home'].rstrip('/')}/dataset/{pkg.get('name')}", "published": changed})
    return items


def read_page(session, source):
    response = get(session, source["pages"][0])
    body = re.sub(r"<(script|style|noscript)\b.*?</\1>", " ", response.text, flags=re.I | re.S)
    body = re.sub(r"<input\b[^>]*type=[\"']hidden[\"'][^>]*>", " ", body, flags=re.I)
    visible = text_of(body)
    if len(visible) < 80:
        raise ValueError("the page came back almost empty")
    digest = hashlib.sha1(visible.encode("utf-8")).hexdigest()[:16]
    return [{"key": digest, "title": f"{source['name']}: the figures on the page have changed", "url": source["pages"][0]}]


READERS = {"links": read_links, "cme": read_cme, "ckan": read_ckan, "page": read_page}


def main():
    now = datetime.now(timezone.utc).replace(microsecond=0).isoformat()
    previous = {"items": [], "sources": []}
    if OUT.exists():
        try:
            previous = json.loads(OUT.read_text(encoding="utf-8"))
        except ValueError:
            pass
    known = {(i["source"], i["key"]): i for i in previous.get("items", [])}
    before = {s["id"]: s for s in previous.get("sources", [])}
    session = None if "--offline" in sys.argv[1:] else make_session()

    items, statuses, fresh = [], [], []
    for source in SOURCES:
        old = [i for i in previous.get("items", []) if i["source"] == source["id"]]
        status = {"id": source["id"], "agency": source["agency"], "name": source["name"], "quiet": bool(source.get("quiet")),
                  "url": source.get("home") or source["pages"][0], "kind": source["kind"], "checked_utc": now,
                  "last_ok_utc": before.get(source["id"], {}).get("last_ok_utc"), "ok": False, "listed": 0, "error": None}
        found = None
        if session is not None:
            try:
                found = READERS[source["kind"]](session, source)
                status.update(ok=True, listed=len(found), last_ok_utc=now)
            except Exception as exc:                      # noqa: BLE001 - one source failing must not stop the others
                status["error"] = f"{type(exc).__name__}: {exc}"[:300]
                print(f"FAILED {source['id']}: {status['error']}")
        if found is None:
            items += old                                   # keep what was known
            statuses.append(status)
            continue
        first_time = not old and not before.get(source["id"], {}).get("last_ok_utc")
        current = []
        for position, item in enumerate(found):
            was = known.get((source["id"], item["key"]))
            entry = {"source": source["id"], "agency": source["agency"], "key": item["key"], "title": item["title"], "url": item["url"],
                     "first_seen_utc": was["first_seen_utc"] if was else now, "seeded": was["seeded"] if was else first_time,
                     "position": position}
            if item.get("published"):
                entry["published"] = item["published"]
            entry["feeds_database"] = bool(item.get("feeds_database", source.get("data", False)))
            if not was and not first_time:
                fresh.append(entry)
            current.append(entry)
        listed = {i["key"] for i in current}
        gone = [i for i in old if i["key"] not in listed and not i["seeded"]]   # announced items stay as history after they leave the page
        # A "page" source keeps only its changes, not the fingerprint it started from.
        gone.sort(key=lambda i: i["first_seen_utc"], reverse=True)
        merged = current + gone[:KEEP_GONE]
        merged.sort(key=lambda i: (i["first_seen_utc"], -i.get("position", 0)), reverse=True)
        items += merged
        statuses.append(status)
        print(f"OK {source['id']}: {len(found)} listed, {sum(1 for e in fresh if e['source'] == source['id'])} new")
        for entry in current[:3]:
            print(f"     {entry['title'][:110]}")

    OUT.parent.mkdir(parents=True, exist_ok=True)
    payload = {"title": "Statistical releases watched for the Nepal Macroeconomic Dashboard", "checked_utc": now,
               "sources": statuses, "items": items}
    unchanged = ({k: v for k, v in previous.items() if k != "checked_utc"} ==
                 {k: v for k, v in payload.items() if k != "checked_utc"})
    OUT.write_text(json.dumps(payload, ensure_ascii=False, indent=1), encoding="utf-8")

    new_data = any(e["feeds_database"] for e in fresh)
    print(f"{len(fresh)} new release(s); database sources affected: {new_data}; file content {'unchanged' if unchanged else 'changed'}")
    for entry in fresh:
        print(f"NEW [{entry['agency']}] {entry['title']} -> {entry['url']}")
    if os.environ.get("GITHUB_OUTPUT"):
        with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as handle:
            handle.write(f"new_count={len(fresh)}\nnew_data={'true' if new_data else 'false'}\n")
    if os.environ.get("GITHUB_STEP_SUMMARY"):
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8") as handle:
            handle.write(f"### Release check, {now}\n\n")
            handle.write("".join(f"- {'OK' if s['ok'] else 'FAILED'} {s['agency']}: {s['name']} ({s['listed']} listed){' - ' + s['error'] if s['error'] else ''}\n" for s in statuses))
            handle.write("\n" + ("".join(f"- **New** [{e['agency']}] [{e['title']}]({e['url']})\n" for e in fresh) or "No new releases.\n"))


if __name__ == "__main__":
    main()
