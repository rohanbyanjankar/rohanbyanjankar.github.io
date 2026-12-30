#!/usr/bin/env python3
"""Economic news headlines from Nepal's news outlets, for the Observatory's "Economic news" page.

What is kept: the headline, its link, the outlet and the time, taken from the feed each outlet publishes for
readers and aggregators (RSS or Atom). Nothing else is copied: no article text, no summary, no picture. Every
headline on the page opens the article at its publisher.

How it stays polite: one request per outlet per run once its feed is known; each site's robots.txt is honoured;
a site that refuses is left alone until the next run; the feed address found for an outlet is remembered in
data/news/sources.json so the search is not repeated.

A feed of an outlet's economy or business section is taken whole. From a feed of all news, only headlines with
economic words in them (or filed under an economy category) are kept.

Output: data/news/news.json (the last KEEP_DAYS days), data/news/latest.json (the newest few, for the home
page) and data/news/sources.json (which feed answered for each outlet).
"""
from __future__ import annotations

import html
import json
import re
import sys
import time
import urllib.robotparser
import xml.etree.ElementTree as ET
from datetime import datetime, timedelta, timezone
from email.utils import parsedate_to_datetime
from pathlib import Path
from urllib.parse import urljoin, urlparse

import requests

OUT = Path("data/news")
KEEP_DAYS = 10
MAX_ITEMS = 2500
AGENT = "NepalEconomicObservatory/1.0 (economic headlines with links to the publisher; +https://rohanbyanjankar.github.io/macro-dashboard/)"
HEADERS = {"User-Agent": AGENT, "Accept": "application/rss+xml, application/atom+xml, application/xml;q=0.9, text/xml;q=0.9, */*;q=0.5"}
PAUSE = 1.0

# key, name, language, the outlet's domain, whether the feeds listed are of its economy section only,
# feed addresses to try in order, and a page on which the outlet may announce its feed.
SOURCES = [
    ("kathmandupost", "The Kathmandu Post", "en", "kathmandupost.com", False,
     ["https://kathmandupost.com/rss"], "https://kathmandupost.com/money"),
    ("himalayantimes", "The Himalayan Times", "en", "thehimalayantimes.com", False,
     ["https://thehimalayantimes.com/rssFeed/15", "https://thehimalayantimes.com/feed", "https://thehimalayantimes.com/rss"], "https://thehimalayantimes.com/business"),
    ("republica", "Republica", "en", "nagariknetwork.com", False,
     ["https://myrepublica.nagariknetwork.com/feeds", "https://myrepublica.nagariknetwork.com/rss", "https://myrepublica.nagariknetwork.com/feed"], "https://myrepublica.nagariknetwork.com/category/economy"),
    ("onlinekhabar_en", "Onlinekhabar English", "en", "onlinekhabar.com", True,
     ["https://english.onlinekhabar.com/category/economy/feed"], "https://english.onlinekhabar.com/category/economy"),
    ("khabarhub_en", "Khabarhub English", "en", "khabarhub.com", True,
     ["https://english.khabarhub.com/category/economy/feed"], "https://english.khabarhub.com/category/economy"),
    ("risingnepal", "The Rising Nepal", "en", "risingnepaldaily.com", False,
     ["https://risingnepaldaily.com/rss", "https://risingnepaldaily.com/feed"], "https://risingnepaldaily.com/categories/business"),
    ("newbusinessage", "New Business Age", "en", "newbusinessage.com", True,
     ["https://www.newbusinessage.com/rss", "https://www.newbusinessage.com/feed", "https://newbusinessage.com/feed"], "https://www.newbusinessage.com/"),
    ("fiscalnepal", "Fiscal Nepal", "en", "fiscalnepal.com", True,
     ["https://www.fiscalnepal.com/feed/", "https://fiscalnepal.com/feed/"], "https://www.fiscalnepal.com/"),
    ("nepalitimes", "Nepali Times", "en", "nepalitimes.com", False,
     ["https://nepalitimes.com/feed", "https://www.nepalitimes.com/feed"], "https://nepalitimes.com/"),
    ("setopati_en", "Setopati English", "en", "setopati.com", False,
     ["https://en.setopati.com/feed", "https://en.setopati.com/rss"], "https://en.setopati.com/market"),
    ("annapurnaexpress", "The Annapurna Express", "en", "theannapurnaexpress.com", False,
     ["https://theannapurnaexpress.com/rss", "https://theannapurnaexpress.com/feed"], "https://theannapurnaexpress.com/category/economy"),
    ("nepallivetoday", "Nepal Live Today", "en", "nepallivetoday.com", True,
     ["https://www.nepallivetoday.com/category/business/feed/", "https://www.nepallivetoday.com/category/economy/feed/"], "https://www.nepallivetoday.com/"),
    ("nepalnews", "Nepal News", "en", "nepalnews.com", False,
     ["https://nepalnews.com/feed", "https://nepalnews.com/rss"], "https://nepalnews.com/"),
    ("sharesansar", "ShareSansar", "en", "sharesansar.com", True,
     ["https://www.sharesansar.com/rss", "https://www.sharesansar.com/feed"], "https://www.sharesansar.com/category/latest"),
    ("onlinekhabar", "अनलाइनखबर", "ne", "onlinekhabar.com", True,
     ["https://www.onlinekhabar.com/content/business/feed"], "https://www.onlinekhabar.com/business"),
    ("setopati", "सेतोपाटी", "ne", "setopati.com", False,
     ["https://www.setopati.com/feed", "https://www.setopati.com/rss"], "https://www.setopati.com/kinmel"),
    ("ratopati", "रातोपाटी", "ne", "ratopati.com", False,
     ["https://www.ratopati.com/rss", "https://www.ratopati.com/feed"], "https://www.ratopati.com/category/economy"),
    ("khabarhub", "खबरहब", "ne", "khabarhub.com", True,
     ["https://www.khabarhub.com/category/economy/feed", "https://www.khabarhub.com/category/artha/feed"], "https://www.khabarhub.com/"),
    ("ekantipur", "कान्तिपुर", "ne", "ekantipur.com", False,
     ["https://ekantipur.com/rss", "https://ekantipur.com/feed"], "https://ekantipur.com/business"),
    ("nagarik", "नागरिक", "ne", "nagariknews.nagariknetwork.com", False,
     ["https://nagariknews.nagariknetwork.com/feed", "https://nagariknews.nagariknetwork.com/rss"], "https://nagariknews.nagariknetwork.com/economy"),
    ("annapurnapost", "अन्नपूर्ण पोस्ट", "ne", "annapurnapost.com", False,
     ["https://annapurnapost.com/rss", "https://annapurnapost.com/feed"], "https://annapurnapost.com/"),
    ("gorkhapatra", "गोरखापत्र", "ne", "gorkhapatraonline.com", False,
     ["https://gorkhapatraonline.com/rss", "https://gorkhapatraonline.com/feed"], "https://gorkhapatraonline.com/categories/economy"),
    ("abhiyan", "आर्थिक अभियान", "ne", "abhiyandaily.com", True,
     ["https://www.abhiyandaily.com/rss", "https://www.abhiyandaily.com/feed", "https://abhiyandaily.com/feed"], "https://www.abhiyandaily.com/"),
    ("karobar", "कारोबार", "ne", "karobardaily.com", True,
     ["https://www.karobardaily.com/rss", "https://www.karobardaily.com/feed", "https://karobardaily.com/feed"], "https://www.karobardaily.com/"),
    ("bizmandu", "बिजमाण्डू", "ne", "bizmandu.com", True,
     ["https://www.bizmandu.com/rss", "https://www.bizmandu.com/feed", "https://bizmandu.com/feed"], "https://www.bizmandu.com/"),
    ("clickmandu", "क्लिकमाण्डू", "ne", "clickmandu.com", True,
     ["https://clickmandu.com/feed", "https://www.clickmandu.com/feed"], "https://clickmandu.com/"),
    ("bizshala", "बिजशाला", "ne", "bizshala.com", True,
     ["https://www.bizshala.com/feed", "https://www.bizshala.com/rss"], "https://www.bizshala.com/"),
    ("arthasarokar", "अर्थ सरोकार", "ne", "arthasarokar.com", True,
     ["https://www.arthasarokar.com/feed", "https://arthasarokar.com/feed"], "https://www.arthasarokar.com/"),
    ("arthadabali", "अर्थ डबली", "ne", "arthadabali.com", True,
     ["https://www.arthadabali.com/feed", "https://arthadabali.com/feed"], "https://www.arthadabali.com/"),
    ("corporatenepal", "कर्पोरेट नेपाल", "ne", "corporatenepal.com", True,
     ["https://www.corporatenepal.com/rss", "https://www.corporatenepal.com/feed"], "https://www.corporatenepal.com/"),
]

# Words that mark a headline as economic, for feeds that carry all news. Whole words in English; any occurrence in Nepali.
ECON_EN = re.compile(r"\b(econom\w*|budget\w*|fiscal|monetary|inflation|prices?|revenue|tax(es|ation)?|customs|tariffs?|banks?|banking|nrb|rastra bank|"
                     r"interest rates?|loans?|credit|deposits?|liquidity|nepse|share market|stock market|stocks?|ipo|bonds?|treasury|public debt|investment|investors?|fdi|"
                     r"remittances?|exports?|imports?|trade deficit|trade|forex|foreign exchange|exchange rate|rupees?|gdp|recession|"
                     r"insurance|microfinance|cooperatives?|hydropower|electricity|nea|petroleum|fuel|lpg|noc|tourism|airlines?|"
                     r"industry|industries|manufactur\w*|business(es)?|market|markets|entrepreneur\w*|startups?|companies|corporate|profits?|dividends?|"
                     r"wages?|salary|salaries|employment|unemployment|migrant workers?|agricultur\w*|paddy|fertili[sz]ers?|"
                     r"gold prices?|bullion|real estate|land prices?|capital expenditure|subsid\w*|privati[sz]ation|world bank|imf|adb)\b", re.I)
# Nepali has no word boundaries a pattern can lean on, so only stems that do not sit inside common unrelated words are used
# ("धान" alone would match प्रधानमन्त्री, "सुन" सुनुवाइ, "कर" शंकर).
ECON_NE = re.compile("अर्थतन्त्र|अर्थमन्त्री|अर्थ मन्त्रालय|अर्थ समिति|आर्थिक|बजेट|राजस्व|आयकर|भ्याट|करदाता|कर छुट|भन्सार|महसुल|बैंक|ब्याज|कर्जा|निक्षेप|तरलता|"
                     "नेप्से|सेयर|शेयर बजार|आईपीओ|ऋणपत्र|लगानी|रेमिट्यान्स|विप्रेषण|निर्यात|आयात|व्यापार|विदेशी मुद्रा|विनिमय दर|डलर|मूल्यवृद्धि|मूल्य वृद्धि|महँगी|"
                     "मुद्रास्फीति|जीडीपी|वृद्धिदर|बीमा|लघुवित्त|सहकारी|जलविद्युत|विद्युत|पेट्रोल|इन्धन|ग्यास|पर्यटन व्यवसाय|उद्योग|व्यवसायी|बजार|कम्पनी|नाफा|"
                     "लाभांश|वैदेशिक रोजगार|कृषि|धान खेती|धान उत्पादन|धानको|चामल|रासायनिक मल|सुनको|सुनचाँदी|घरजग्गा|पुँजीगत|विश्व बैंक|राष्ट्र बैंक")
ECON_CATEGORY = re.compile(r"econom|business|money|market|finance|bank|corporate|share|अर्थ|बजार|बैंक|कर्पोरेट|सेयर|व्यापार|किनमेल", re.I)

# Subjects a reader can filter by. The first that matches a headline is its subject.
TOPICS = [
    ("Banking and finance", r"\b(banks?|banking|nrb|rastra bank|interest rates?|loans?|credit|deposits?|liquidity|microfinance|cooperatives?|insurance|monetary)\b",
     "बैंक|ब्याज|कर्जा|निक्षेप|तरलता|लघुवित्त|सहकारी|बीमा|मौद्रिक"),
    ("Share market", r"\b(nepse|share market|stock market|stocks?|ipo|fpo|dividends?|bonus shares?|right shares?|sebon|debentures?)\b", "नेप्से|सेयर|शेयर बजार|आईपीओ|लाभांश|धितोपत्र|ऋणपत्र"),
    ("Public finance", r"\b(budget\w*|revenue|tax(es|ation)?|customs|fiscal|treasury|public debt|capital expenditure|spending|finance minist\w*|subsid\w*)\b",
     "बजेट|राजस्व|भन्सार|आयकर|भ्याट|करदाता|सार्वजनिक ऋण|पुँजीगत|अर्थमन्त्री|अर्थ मन्त्रालय"),
    ("Prices", r"\b(inflation|prices?|costlier|cheaper|gold|silver|bullion|petrol|diesel|lpg|fuel)\b", "मूल्यवृद्धि|मूल्य वृद्धि|महँगी|मुद्रास्फीति|सुनको|सुनचाँदी|पेट्रोल|डिजेल|ग्यास|भाउ"),
    ("Trade and external sector", r"\b(exports?|imports?|trade|tariffs?|forex|foreign exchange|exchange rate|dollar|remittances?|fdi|balance of payments|migrant workers?)\b",
     "निर्यात|आयात|व्यापार|विदेशी मुद्रा|विनिमय दर|डलर|रेमिट्यान्स|विप्रेषण|वैदेशिक रोजगार|शोधनान्तर"),
    ("Energy", r"\b(hydropower|electricity|nea|energy|megawatts?|mw|petroleum|noc|solar)\b", "जलविद्युत|विद्युत|बिजुली|ऊर्जा|मेगावाट|आयल निगम"),
    ("Tourism and aviation", r"\b(tourism|tourists?|hotels?|airlines?|airports?|flights?|trekking|mountaineering)\b", "पर्यटन|पर्यटक|होटल|विमानस्थल|उडान|एयरलाइन्स"),
    ("Agriculture", r"\b(agricultur\w*|farmers?|paddy|rice|maize|fertili[sz]ers?|crops?|livestock|dairy|coffee|vegetables?)\b", "कृषि|किसान|धान खेती|धान उत्पादन|धानको|चामल|मकै|रासायनिक मल|दुग्ध|तरकारी"),
    ("Business and industry", r"\b(industry|industries|manufactur\w*|business(es)?|compan(y|ies)|corporate|entrepreneur\w*|startups?|factory|factories|cement|steel|fncci|cni)\b",
     "उद्योग|व्यवसाय|कम्पनी|उद्यमी|कारखाना|सिमेन्ट"),
    ("Infrastructure and development", r"\b(infrastructure|roads?|highways?|bridges?|railway|construction|world bank|adb|imf)\b",
     "पूर्वाधार|सडक|राजमार्ग|रेलमार्ग|निर्माण व्यवसायी|आयोजना|विश्व बैंक"),
]
TOPICS = [(name, re.compile(en, re.I), re.compile(ne)) for name, en, ne in TOPICS]


def clean(text) -> str:
    text = html.unescape(re.sub(r"<[^>]+>", " ", str(text or "")))
    return re.sub(r"\s+", " ", html.unescape(text)).strip()


def local(tag: str) -> str:
    return tag.rsplit("}", 1)[-1].lower()


def when(text) -> datetime | None:
    text = clean(text)
    if not text:
        return None
    for parse in (parsedate_to_datetime, lambda t: datetime.fromisoformat(t.replace("Z", "+00:00"))):
        try:
            moment = parse(text)
            if moment.tzinfo is None:
                moment = moment.replace(tzinfo=timezone(timedelta(hours=5, minutes=45)))      # an outlet in Nepal that gives no zone means Nepal time
            return moment.astimezone(timezone.utc)
        except (TypeError, ValueError, IndexError):
            continue
    return None


def parse_feed(body: bytes) -> list[dict] | None:
    """Entries of an RSS or Atom feed: title, link, time, categories. None when the body is not a feed."""
    text = body.lstrip(b"\xef\xbb\xbf \t\r\n")
    if not text.startswith(b"<") or b"<html" in text[:600].lower():
        return None
    try:
        root = ET.fromstring(text)
    except ET.ParseError:
        return None
    if local(root.tag) not in ("rss", "feed", "rdf"):
        return None
    entries = []
    for node in root.iter():
        if local(node.tag) not in ("item", "entry"):
            continue
        title = link = stamp = None
        categories = []
        for child in node:
            name = local(child.tag)
            if name == "title" and title is None:
                title = clean("".join(child.itertext()))
            elif name == "link" and not link:
                link = (child.get("href") if child.get("rel") in (None, "alternate") else None) or clean(child.text)
            elif name in ("pubdate", "published", "date", "updated") and stamp is None:
                stamp = when(child.text)
            elif name == "category":
                categories.append(clean(child.get("term") or child.text))
        if title and link:
            entries.append({"title": title, "link": link.strip(), "when": stamp, "categories": [c for c in categories if c]})
    return entries


class Web:
    def __init__(self):
        self.session = requests.Session()
        self.session.headers.update(HEADERS)
        self.robots: dict[str, urllib.robotparser.RobotFileParser | None] = {}
        self.refused: set[str] = set()

    def allowed(self, url: str) -> bool:
        host = urlparse(url).scheme + "://" + urlparse(url).netloc
        if host not in self.robots:
            rules = None
            try:
                r = self.session.get(host + "/robots.txt", timeout=(8, 15))
                if r.status_code == 200 and "<html" not in r.text[:300].lower():
                    rules = urllib.robotparser.RobotFileParser()
                    rules.parse(r.text.splitlines())
            except requests.RequestException:
                pass
            self.robots[host] = rules
            time.sleep(PAUSE)
        rules = self.robots[host]
        return True if rules is None else rules.can_fetch(AGENT, url)

    def get(self, url: str) -> tuple[bytes | None, str]:
        """(body, note). A site that refuses once is not asked again in this run."""
        host = urlparse(url).netloc
        if host in self.refused:
            return None, "left alone after a refusal"
        if not self.allowed(url):
            return None, "robots.txt asks robots not to read it"
        try:
            r = self.session.get(url, timeout=(10, 30), stream=True)
            body = r.raw.read(3_000_000, decode_content=True)
            r.close()
        except requests.RequestException as exc:
            return None, type(exc).__name__
        finally:
            time.sleep(PAUSE)
        if r.status_code in (401, 403, 429, 503):
            self.refused.add(host)
            return None, f"HTTP {r.status_code}"
        if r.status_code != 200:
            return None, f"HTTP {r.status_code}"
        return body, "ok"


def announced_feeds(page: bytes, base: str) -> list[str]:
    """Feed addresses a page announces in its <link rel="alternate"> tags."""
    found = []
    for tag in re.findall(rb"<link\b[^>]*>", page[:400_000], re.I):
        tag = tag.decode("utf-8", "replace")
        if re.search(r'rel=["\']?alternate', tag, re.I) and re.search(r"application/(rss|atom)\+xml", tag, re.I) and "comments" not in tag.lower():
            m = re.search(r'href=["\']([^"\']+)', tag, re.I)
            if m:
                found.append(urljoin(base, html.unescape(m.group(1))))
    return list(dict.fromkeys(found))


def written_in(title: str) -> str:
    """The language of a headline, by its script: some outlets carry Nepali and English in one feed."""
    return "ne" if len(re.findall(r"[\u0900-\u097F]", title)) > len(title) / 4 else "en"


def topic_of(title: str) -> str:
    for name, english, nepali in TOPICS:
        if english.search(title) or nepali.search(title):
            return name
    return "Economy"


def is_economic(entry: dict) -> bool:
    return bool(ECON_EN.search(entry["title"]) or ECON_NE.search(entry["title"]) or any(ECON_CATEGORY.search(c) for c in entry["categories"]))


def read_source(web: Web, source, remembered: dict, started: datetime) -> tuple[list[dict], dict]:
    key, name, lang, domain, economy_only, feeds, page = source
    state = dict(remembered or {})
    asked = when(state.get("asked"))
    if not state.get("feed") and state.get("failures") and asked and datetime.now(timezone.utc) - asked < timedelta(hours=22):
        print(f"  {name}: no feed found earlier today; asked again tomorrow")
        return [], state
    state["asked"] = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    candidates = ([state["feed"]] if state.get("feed") else []) + [f for f in feeds if f != state.get("feed")]
    tried, entries, used = [], None, None
    for url in candidates:
        body, note = web.get(url)
        parsed = parse_feed(body) if body else None
        tried.append(f"{url} -> {note if body is None else ('feed, ' + str(len(parsed)) + ' entries' if parsed is not None else 'not a feed')}")
        if parsed:
            entries, used = parsed, url
            break
    if entries is None and not state.get("feed"):                  # look for a feed the outlet announces on its own page
        body, note = web.get(page)
        tried.append(f"{page} -> {note}")
        for url in announced_feeds(body or b"", page)[:3]:
            if url in candidates or urlparse(url).netloc.split(":")[0].endswith(domain) is False:
                continue
            feed_body, note = web.get(url)
            parsed = parse_feed(feed_body) if feed_body else None
            tried.append(f"{url} (announced) -> {note if feed_body is None else ('feed, ' + str(len(parsed)) + ' entries' if parsed is not None else 'not a feed')}")
            if parsed:
                entries, used = parsed, url
                break
    now = datetime.now(timezone.utc)
    if entries is None:
        state["failures"] = int(state.get("failures", 0)) + 1
        if state["failures"] >= 12:                                 # a remembered feed that stopped answering is searched for again
            state.pop("feed", None)
        state["note"] = "; ".join(tried)[-600:]
        print(f"  {name}: no feed read. " + " | ".join(tried))
        return [], state
    whole_feed = economy_only and used in feeds                     # a feed found on the outlet's page may carry all news
    items = []
    for place, e in enumerate(entries):
        link = e["link"]
        host = urlparse(link).netloc.split(":")[0].lower()
        if not link.startswith(("https://", "http://")) or not (host == domain or host.endswith("." + domain)):
            continue
        title = e["title"][:300]
        if len(title) < 8 or not (whole_feed or is_economic(e)):
            continue
        moment = e["when"] or started                               # one time for the whole run, so outlets without times take turns
        if moment > now + timedelta(hours=6):
            moment = started
        item = {"t": title, "u": link.replace("http://", "https://", 1), "s": key, "l": written_in(title), "d": moment.strftime("%Y-%m-%dT%H:%M:%SZ"), "k": topic_of(title)}
        if not e["when"]:
            item["o"] = place                                       # the feed gives no time: d is when the headline was first seen, o its place in the feed
        items.append(item)
    state.update({"feed": used, "failures": 0, "last_ok": now.strftime("%Y-%m-%dT%H:%M:%SZ"), "note": ""})
    print(f"  {name}: {len(items)} economic headlines of {len(entries)} in {used}")
    return items, state


def main() -> int:
    OUT.mkdir(parents=True, exist_ok=True)
    old = json.loads((OUT / "news.json").read_text(encoding="utf-8")) if (OUT / "news.json").exists() else {"items": []}
    states = json.loads((OUT / "sources.json").read_text(encoding="utf-8")) if (OUT / "sources.json").exists() else {}
    web = Web()
    fresh = []
    started = datetime.now(timezone.utc)
    print("Reading the outlets' feeds")
    for source in SOURCES:
        try:
            items, states[source[0]] = read_source(web, source, states.get(source[0]), started)
        except Exception as exc:                                    # noqa: BLE001 - one outlet never stops the others
            print(f"  {source[1]}: skipped ({type(exc).__name__}: {str(exc)[:100]})")
            items = []
        fresh += items
    now = datetime.now(timezone.utc)
    cut = (now - timedelta(days=KEEP_DAYS)).strftime("%Y-%m-%dT%H:%M:%SZ")
    known = {i["u"]: i for i in old.get("items", [])}
    merged = dict(known)
    for i in fresh:
        before = known.get(i["u"])
        if before:
            i["d"] = min(i["d"], before["d"])                       # a feed that re-dates an old story does not make it new again
            if "o" in before and "o" in i:
                i["o"] = before["o"]
        merged[i["u"]] = i
    names = {s[0]: s for s in SOURCES}
    seen, items = set(), []
    # Newest first; headlines first seen in the same minute keep their feed's order, the outlets taking turns.
    for i in sorted(merged.values(), key=lambda x: (-datetime.strptime(x["d"][:16], "%Y-%m-%dT%H:%M").timestamp(), x.get("o", 0), x["s"])):
        mark = (i["s"], re.sub(r"\W+", "", i["t"]).lower())
        if i["d"] < cut or i["s"] not in names or mark in seen:
            continue
        seen.add(mark)
        i["l"], i["k"] = written_in(i["t"]), topic_of(i["t"])       # headlines kept from earlier runs follow today's rules too
        items.append(i)
    items = items[:MAX_ITEMS]
    stamp = now.strftime("%Y-%m-%dT%H:%M:%SZ")
    counts = {}
    for i in items:
        counts[i["s"]] = counts.get(i["s"], 0) + 1
    sources = [{"key": s[0], "name": s[1], "lang": s[2], "site": "https://" + urlparse(s[6]).netloc, "count": counts.get(s[0], 0), "last_ok": states.get(s[0], {}).get("last_ok")}
               for s in SOURCES if counts.get(s[0]) or states.get(s[0], {}).get("last_ok")]
    payload = {"generated_utc": stamp, "days": KEEP_DAYS,
               "note": "t headline, u link at the publisher, s outlet, l language, d time published (UTC), or first seen when the feed gives no time (then o is the headline's place in the feed), k subject. Headlines belong to their publishers.",
               "sources": sources, "items": items}
    if not fresh and old.get("items"):
        print("No feed answered on this run; the earlier file is kept.")
    else:
        (OUT / "news.json").write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
        day = (now - timedelta(hours=24)).strftime("%Y-%m-%dT%H:%M:%SZ")
        latest, per, by_language = [], {}, {"en": 0, "ne": 0}
        for i in items:                                             # the home page: five in each language, at most two from one outlet
            if per.get(i["s"], 0) < 2 and by_language[i["l"]] < 5:
                latest.append(i)
                per[i["s"]] = per.get(i["s"], 0) + 1
                by_language[i["l"]] += 1
        latest.sort(key=lambda x: (x["l"] != "en", items.index(x)))   # English first: the site is in English
        (OUT / "latest.json").write_text(json.dumps({"generated_utc": stamp, "total": len(items), "last_24_hours": sum(1 for i in items if i["d"] >= day),
                                                     "outlets": len([s for s in sources if s["count"]]), "names": {s["key"]: s["name"] for s in sources},
                                                     "items": latest}, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    (OUT / "sources.json").write_text(json.dumps(states, ensure_ascii=False, indent=1, sort_keys=True) + "\n", encoding="utf-8")
    answered = sum(1 for s in SOURCES if states.get(s[0], {}).get("failures", 1) == 0)
    print(f"News: {len(items)} headlines kept from {len([s for s in sources if s['count']])} outlets; {answered} of {len(SOURCES)} outlets answered on this run")
    return 0


if __name__ == "__main__":
    sys.exit(main())
