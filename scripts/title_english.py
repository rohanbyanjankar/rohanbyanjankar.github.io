#!/usr/bin/env python3
"""English names for publications whose titles are in Nepali.

Two sources, in this order:

1. Rules written by hand for the titles that recur (budget speech, economic survey, finance act, NRB circulars,
   economic activities study reports, bulletins, ...). A rule is used only when it accounts for the whole title.
2. data/library/titles_en.json, filled by scripts/translate_titles.py with machine translations of the rest.

    from title_english import english_name, load_cache
"""
from __future__ import annotations

import json
import re
from pathlib import Path

CACHE = Path("data/library/titles_en.json")
DEVANAGARI = re.compile(r"[\u0900-\u097F]")
NEPALI_DIGITS = str.maketrans("०१२३४५६७८९", "0123456789")
MONTHS = [("Baishakh", ("बैशाख", "वैशाख", "बैसाख")), ("Jestha", ("जेष्ठ", "जेठ")), ("Asar", ("आषाढ", "अषाढ", "असार")), ("Shrawan", ("श्रावण", "साउन", "सावन")),
          ("Bhadra", ("भाद्र", "भदौ")), ("Ashwin", ("आश्विन", "अश्विन", "असोज")), ("Kartik", ("कार्त्तिक", "कार्तिक", "कात्तिक")),
          ("Mangsir", ("मङ्सिर", "मंसिर", "मार्ग")), ("Poush", ("पौष", "पुष", "पुस")), ("Magh", ("माघ",)), ("Falgun", ("फाल्गुन", "फागुन")), ("Chaitra", ("चैत्र", "चैत"))]
PLACES = [("कोशी प्रदेश", "Koshi Province"), ("मधेश प्रदेश", "Madhesh Province"), ("बागमती प्रदेश", "Bagmati Province"), ("गण्डकी प्रदेश", "Gandaki Province"),
          ("लुम्बिनी प्रदेश", "Lumbini Province"), ("कर्णाली प्रदेश", "Karnali Province"), ("सुदूरपश्चिम प्रदेश", "Sudurpashchim Province"),
          ("सुदुरपश्चिम प्रदेश", "Sudurpashchim Province"), ("सुदूर पश्चिम प्रदेश", "Sudurpashchim Province"), ("एकिकृत", "consolidated"), ("एकीकृत", "consolidated")]

# Names that read correctly in English when put where the Nepali words stood. Longer names first.
PHRASES = PLACES[:-2] + [
    ("सार्वजनिक संस्थानहरुको वार्षिक स्थिति समीक्षा", "Annual Status Review of Public Enterprises (Yellow Book)"),
    ("सार्वजनिक संस्थानको वार्षिक स्थिति समीक्षा", "Annual Status Review of Public Enterprises (Yellow Book)"),
    ("बजेटको अर्धवार्षिक मूल्याङ्कन प्रतिवेदन", "Half-yearly Review of the Budget"),
    ("बजेटको अर्ध-वार्षिक मूल्याङ्कन प्रतिवेदन", "Half-yearly Review of the Budget"),
    ("बजेटको अर्ध वार्षिक मूल्याङ्कन प्रतिवेदन", "Half-yearly Review of the Budget"),
    ("अर्ध-वार्षिक आर्थिक गतिविधि अध्ययन प्रतिवेदन", "Half-yearly Economic Activities Study Report"),
    ("अर्ध वार्षिक आर्थिक गतिविधि अध्ययन प्रतिवेदन", "Half-yearly Economic Activities Study Report"),
    ("अर्धवार्षिक आर्थिक गतिविधि अध्ययन प्रतिवेदन", "Half-yearly Economic Activities Study Report"),
    ("वार्षिक आर्थिक गतिविधि अध्ययन प्रतिवेदन", "Annual Economic Activities Study Report"),
    ("आर्थिक गतिविधि अध्ययन प्रतिवेदन", "Economic Activities Study Report"),
    ("भुक्तानी प्रणाली सम्बन्धी एकीकृत निर्देशन", "Unified Directive on Payment Systems"),
    ("अन्तर सरकारी वित्तीय हस्तान्तरण", "Inter-governmental Fiscal Transfers"),
    ("अन्तरसरकारी वित्तीय हस्तान्तरण", "Inter-governmental Fiscal Transfers"),
    ("नेपाल राष्ट्र बैंक समाचार", "Nepal Rastra Bank Samachar (NRB News)"),
    ("मन्त्रालयगत प्रगति विवरण", "Ministry-wise Progress Report"),
    ("वार्षिक घरपरिवार सर्वेक्षण", "Annual Household Survey"),
    ("राष्ट्र ऋण उठाउने विधेयक", "Bill to Raise National Debt"),
    ("राष्ट्र ऋण उठाउने ऐन", "Act to Raise National Debt"),
    ("व्यय अनुमानको विवरण", "Estimates of Expenditure (Red Book)"),
    ("आर्थिक र्सर्वेक्षण", "Economic Survey"), ("आर्थिक सर्वेक्षण", "Economic Survey"),
    ("एकीकृत निर्देशन", "Unified Directive"), ("एकीकृत परिपत्र", "Unified Circular"),
    ("विनियोजन विधेयक", "Appropriation Bill"), ("विनियोजन ऐन", "Appropriation Act"),
    ("आर्थिक विधेयक", "Finance Bill"), ("आर्थिक ऐन", "Finance Act"), ("अध्यादेश", "Ordinance"),
    ("बजेट वक्तव्य", "Budget Speech"), ("मौद्रिक नीति", "Monetary Policy"), ("अर्थ बुलेटिन", "Finance Bulletin"),
    ("प्रेस विज्ञप्ती", "Press Release"), ("प्रेस विज्ञप्ति", "Press Release"), ("प्रेस नोट", "Press Note"),
    ("वार्षिक प्रतिवेदन", "Annual Report"), ("विशेषाङ्क", "special issue"), ("पूर्णाङ्क", "whole number"),
    ("‘मिर्मिरे’", "Mirmire"), ("मिर्मिरे", "Mirmire"), ("आर्थिक अङ्क", "economic issue"),
    ("एकिकृत", "consolidated"), ("एकीकृत", "consolidated"),
    ("वर्ष", "Year"), ("बर्ष", "Year"), ("अङ्क", "Issue"), ("अंक", "Issue"), ("तालिका", "Tables"), ("प्रतिवेदन", "Report"), ("नेपाल", "Nepal"),
]

FY = r"(\d{4}\s*[/\-–]\s*\d{2,4})"
CLASSES = {"क,ख,ग": ("A, B, C", "class A, B and C licensed institutions"), "घ": ("D", "class D microfinance institutions"),
           "पूर्वाधार": ("infrastructure", "infrastructure development banks")}


def _fy(text: str) -> str:
    return re.sub(r"\s*[/\-–]\s*", "/", text.strip())


def _place(text: str) -> str:
    for nepali, english in PLACES:
        text = text.replace(nepali, english)
    return text.strip()


def _circular(m) -> str | None:
    number, classes, extra, tail = m.group(1), re.sub(r"\s+", "", m.group(2)), (m.group(3) or "").strip(), m.group(4)
    if classes not in CLASSES or "एकीकृत निर्देशन" not in tail:
        return None
    short, who = CLASSES[classes]
    year = re.search(r"एकीकृत निर्देशन\s*[,–-]?\s*(\d{4})", tail)
    verb = "amendment to" if "संशोधन" in tail else "revision of" if "परिमार्जन" in tail else "regarding"
    return (f"Circular No. {number} ({short}){' ' + extra.replace('।', '/') if extra else ''}: {verb} the Unified Directive{', ' + year.group(1) if year else ''} "
            f"issued to {who}")


def _month(word: str) -> str | None:
    return next((english for english, names in MONTHS if word in names), None)


def _disclosure(m) -> str | None:
    first, last = _month(m.group(2)), _month(m.group(3))
    return f"Proactive disclosure, {first} to {last} {m.group(1)}" if first and last else None


TEMPLATES = [
    (r"(\d{4})(?: साल)? (\S+) देखि (\S+?)(?: मसान्त)?\s?सम्मको स्वत[:ः] ?प्रकाशन", _disclosure),
    (rf"आर्थिक गतिविधि अध्ययन {FY}\s*को वार्षिक प्रतिवेदनको तालिका \((.+)\)", lambda m: f"Economic Activities Study {_fy(m.group(1))}: tables of the annual report ({_place(m.group(2))})"),
    (rf"आर्थिक गतिविधि अध्ययन {FY}\s*(?:को )?वार्षिक प्रतिवेदन \((.+)\)", lambda m: f"Economic Activities Study {_fy(m.group(1))}: annual report ({_place(m.group(2))})"),
    (rf"आर्थिक गतिविधि अध्ययन अर्ध\s*[–\-]?\s*वार्षिक {FY}\s*को तालिका \((.+)\)", lambda m: f"Economic Activities Study {_fy(m.group(1))}: tables of the half-yearly report ({_place(m.group(2))})"),
    (rf"आर्थिक गतिविधि अध्ययन अर्ध\s*[–\-]?\s*वार्षिक {FY}\s*को प्रतिवेदन \((.+)\)", lambda m: f"Economic Activities Study {_fy(m.group(1))}: half-yearly report ({_place(m.group(2))})"),
    (rf"आर्थिक (?:वर्ष|बर्ष) {FY}\s*को बजेट वक्तव्य", lambda m: f"Budget Speech of Fiscal Year {_fy(m.group(1))}"),
    (rf"आर्थिक (?:वर्ष|बर्ष) {FY}\s*को मौद्रिक नीति", lambda m: f"Monetary Policy for Fiscal Year {_fy(m.group(1))}"),
    (rf"आर्थिक (?:वर्ष|बर्ष) {FY}\s*को वैदेशिक सहायता आयोजनाहरुको स्रोत पुस्तिका", lambda m: f"Source Book of Foreign Aid Projects, Fiscal Year {_fy(m.group(1))} (White Book)"),
    (r"बैंकको (\d+)औं वार्षिकोत्सवका अवसरमा गभर्नर .+ज्यूले दिनुभएको वक्तव्यको पूर्ण विवरण", lambda m: f"Full text of the Governor's statement on the Bank's anniversary no. {m.group(1)}"),
    (r"परिपत्र नं\.?\s*(\d+)\s*\(([^)]*)\)\s*(\d+\s*[/।]\s*\d+)?\s*:\s*(.+)", _circular),
    (r"(\d+/\d+)\s*[–-]\s*(\d+)\s*[:ः]\s*एकीकृत परिपत्र\s*[–-]\s*(\d+) मा संशोधन(?: गरिएको सम्बन्धा?मा)?\s*[।|.]?\s*(?:मिति\s*([\d/।.]+))?\s*",
     lambda m: f"Circular {m.group(1)}–{m.group(2)}: amendment to Unified Circular {m.group(3)}" + (f", dated {m.group(4).replace('।', '/')}" if m.group(4) else "")),
    (r"विनियोजन विधेयक[,]?\s*(\d{4}) को सिद्धान्त र प्राथा?मिकता", lambda m: f"Principles and Priorities of the Appropriation Bill, {m.group(1)}"),
]


def by_rule(title: str) -> str | None:
    """The English name when hand-written rules account for the whole title, else None."""
    t = re.sub(r"\s+", " ", title.translate(NEPALI_DIGITS)).strip()
    for pattern, make in TEMPLATES:
        m = re.fullmatch(pattern, t)
        if m:
            made = make(m)
            if made and not DEVANAGARI.search(made):
                return made
    s = t
    for nepali, english in PHRASES:
        s = s.replace(nepali, f" {english} ")
    for english, names in MONTHS:
        for name in names:
            s = re.sub(rf"(?<![\u0900-\u097F]){name}(?![\u0900-\u097F])", f" {english} ", s)
    s = s.replace("।", "/")
    if DEVANAGARI.search(s):
        return None
    s = re.sub(r"\s+", " ", s).strip()
    s = re.sub(r"\s+([,.:;)\]])", r"\1", s)
    s = re.sub(r"([(\[])\s+", r"\1", s)
    return s if re.search(r"[A-Za-z]{3}", s) else None


# --------------------------------------------------------------------------- checking a machine translation
# Nepali words that recur in titles, with the English a faithful translation must contain. A translation model sometimes
# writes a fluent sentence that has nothing to do with the title; such a sentence lacks these words and is not shown.
ANCHORS = [
    ("अन्तर्राष्ट्रिय", "international"), ("मध्यमकालीन", "medium|mid-?term"), ("अर्धवार्षिक", "half|semi|mid"), ("अर्ध-वार्षिक", "half|semi|mid"), ("अर्ध वार्षिक", "half|semi|mid"),
    ("त्रैमासिक", "quarter"), ("कार्ययोजना", "plan"), ("हातेपुस्तिका", "handbook|manual"), ("सूचकाङ्क", "index|indice"), ("इजाजतपत्र", "licen"), ("अनुमतिपत्र", "permit|licen|permission"),
    ("जलविद्युत", "hydro"), ("विद्युतीय", "electronic|electric|digital"), ("विनियमावली", "by-?law|regulation|rule"), ("नियमावली", "rule|regulation|by-?law"),
    ("कार्यविधि", "procedure|guideline|directive|manual|method"), ("निर्देशिका", "directive|guideline|directory|manual"), ("निर्देशन", "directive|direction|instruction|guideline"),
    ("मार्गदर्शन", "guid"), ("तथ्याङ्क", "statistic|data"), ("तथ्यांक", "statistic|data"), ("प्रतिवेदन", "report"), ("सर्वेक्षण", "survey"), ("जनगणना", "census"), ("गणना", "census|count|enumerat"),
    ("मूल्याङ्कन", "evaluat|assess|apprais|review"), ("मूल्यांकन", "evaluat|assess|apprais|review"), ("अनुगमन", "monitor|follow"), ("अध्ययन", "stud|research"),
    ("सूचना", "notice|information|notif|inform"), ("जानकारी", "inform|knowledge|detail"), ("विज्ञप्ति", "release|statement|communiqu|notice|press"), ("विज्ञप्ती", "release|statement|communiqu|notice|press"),
    ("वक्तव्य", "statement|speech|address|remark"), ("नेपाल", "nepal"), ("सरकार", "government|govt"), ("प्रदेश", "provinc|state"), ("जिल्ला", "district"), ("स्थानीय", "local"),
    ("आर्थिक", "econom|financ|fiscal"), ("वित्तीय", "financ|fiscal"), ("मौद्रिक", "monetar"), ("राजस्व", "revenue"), ("विकास", "develop"), ("कार्यक्रम", "program"),
    ("सम्झौता", "agreement|accord|contract|deal|treaty|memorandum"), ("अनुदान", "grant|subsid"), ("लगानी", "invest"), ("बचत", "saving"), ("बीमा", "insur"), ("विप्रेषण", "remit"),
    ("उद्योग", "industr"), ("कृषि", "agricultur|farm"), ("पर्यटन", "touris"), ("शिक्षा", "educat"), ("स्वास्थ्य", "health"), ("रोजगार", "employ|job|labo"), ("गरिबी", "povert"), ("गरीबी", "povert"),
    ("लेखा", "account|audit"), ("सार्वजनिक", "public"), ("संस्थान", "enterprise|corporation|institut|compan"), ("सहकारी", "co-?operative"), ("लघुवित्त", "micro"),
    ("संस्था", "institut|organi[sz]ation|compan|entit|enterprise|corporation|agenc|bod"), ("वैदेशिक", "foreign|external|oversea|international"), ("विदेशी", "foreign|external|oversea|international"),
    ("विनिमय", "exchange"), ("भुक्तानी", "pay"), ("प्रणाली", "system"), ("तालिका", "table|schedule"), ("परिपत्र", "circular"), ("संशोधन", "amend|revis|modif"), ("मस्यौदा", "draft"),
    ("दिवस", "day"), ("वार्षिकोत्सव", "anniversar"), ("वार्षिक", "annual|year"), ("मासिक", "month"), ("समीक्षा", "review|assess|analys"), ("स्थिति", "situation|status|position|state|condition"),
    ("विवरण", "detail|statement|descript|report|particular|inform|list|profile"), ("सूची", "list|index|schedule|directory|roster"), ("आवेदन", "appl"), ("दरखास्त", "appl"), ("परीक्षा", "exam|test"),
    ("नतिजा", "result|outcome"), ("पाठ्यक्रम", "syllab|curricul|course"), ("बोलपत्र", "tender|bid"), ("तालिम", "train"), ("गभर्नर", "governor"), ("मन्त्रालय", "ministry"), ("मन्त्री", "minister"),
    ("राष्ट्रिय", "national"), ("सम्मेलन", "conference|summit|convention"), ("गोष्ठी", "seminar|workshop|symposium|conference"), ("कार्यशाला", "workshop"),
    ("अन्तरक्रिया", "interact|dialogue|discuss"), ("सहभागिता", "particip|attend"), ("भ्रमण", "visit|tour|trip|travel"), ("उद्घाटन", "inaugurat|open|launch"), ("पुरस्कार", "award|prize"),
    ("वितरण", "distribut|deliver"), ("खरिद", "purchas|procure|buy"), ("बिक्री", "sale|sell"), ("खारेज", "revok|cancel|dismiss|reject|repeal|annul|withdraw"), ("कारबाही", "action|proceed|penal|sanction|enforc"),
    ("कारवाही", "action|proceed|penal|sanction|enforc"), ("जरिवाना", "fine|penalt"), ("शेयर", "share|stock|equit"), ("पुँजी", "capital"), ("पूँजी", "capital"), ("तरलता", "liquid"), ("जोखिम", "risk"),
    ("सम्पत्ति", "asset|propert|wealth"), ("शुद्धीकरण", "launder"), ("ग्राहक", "customer|client|consumer"), ("साक्षरता", "litera"), ("समावेश", "inclus"), ("पहुँच", "access|reach"),
    ("शाखा", "branch"), ("कर्मचारी", "staff|employee|personnel|worker|official"), ("उपभोक्ता", "consumer"), ("आयात", "import"), ("पैठारी", "import"), ("निर्यात", "export"),
    ("व्यापार", "trade|business|commerc"), ("पूर्वाधार", "infrastructur"), ("भूकम्प", "quake|seismic"), ("बाढी", "flood"), ("कोभिड", "covid|corona"), ("काेभीड", "covid|corona"),
    ("प्रश्न", "question|quer"), ("कोष", "fund|treasur"), ("खाता", "account"), ("सुरक्षा", "securit|safet|protect"), ("बन्देज", "ban|prohibit|restrict"), ("प्रगति", "progress"),
    ("दिगो", "sustain"), ("दीगो", "sustain"), ("आयोजना", "project"), ("मापदण्ड", "standard|criteri|norm|benchmark|parameter"), ("सूचक", "indicator|index|indice"), ("उत्पादन", "product|output|manufactur"),
    ("गार्हस्थ्य", "domestic"), ("संरचना", "structur|framework|composition"), ("खर्च", "expenditure|expens|spend|cost"), ("आवधिक", "periodic|period"), ("रणनीति", "strateg"),
    ("पुस्तिका", "book|manual|brochure"), ("झलक", "glimpse|overview|glance|snapshot|highlight|profile|outline|picture"), ("सारांश", "summar|abstract|brief|synopsis"),
    ("परिचय", "introduc|profile|overview|about|identit"), ("आयोग", "commission"), ("समिति", "committee"), ("बैठक", "meeting|session"), ("वैठक", "meeting|session"), ("निर्णय", "decision|decid|resolution"),
    ("बजेट", "budget"), ("योजना", "plan|scheme"), ("नीति", "polic"), ("बैंक", "bank"), ("कर्जा", "loan|credit|lend|debt"), ("ऋण", "debt|loan|credit|borrow"), ("निक्षेप", "deposit"), ("ब्याज", "interest"),
]
NOT_A_TITLE = re.compile(r"^(in the meantime|in addition|in fact|however|in the past|in the united|this article|it is |there (is|are) |as a result|for example|on the other hand|in other words|"
                         r"at the same time|in recent years|in this case|in the case of the united)", re.I)
PERSON = re.compile(r"\b(I|I'm|I've|I'll)\b|(?i:\b(we|we're|we'll|my|our|you|your|yours)\b)")
ELSEWHERE = [("United States|America", "अमेरिका|अमेरीका"), ("United Kingdom|England|Britain|British", "बेलायत|ब्रिटि"), ("China|Chinese", "चीन|चिनियाँ"), ("India(?!n Ocean)", "भारत"), ("Japan", "जापान"),
             ("Europe", "युरोप|यूरोप"), ("Africa", "अफ्रिका"), ("Alzheimer|Jesus|Christ|Bible|Jehovah|Kingdom Hall|\\bGod\\b|bathroom", "$^")]
# Abbreviations spelt out before translation, and names the model gets wrong put right after it.
SPELL_OUT = [("आ.व.", "आर्थिक वर्ष "), ("आ. व.", "आर्थिक वर्ष "), ("रा.वि.स.स.", "राष्ट्रिय विकास समस्या समाधान समिति "), ("रा‌.वि.स.स.", "राष्ट्रिय विकास समस्या समाधान समिति "),
             ("ने.रा.बैंक", "नेपाल राष्ट्र बैंक")]
PUT_RIGHT = [(r"\b(the )?(National Bank of Nepal|Nepal National Bank|Nepal State Bank|State Bank of Nepal|Rastra Bank of Nepal|Nepal Rashtra Bank)\b", "Nepal Rastra Bank"),
             (r"\bA\.\s?V\.\s*", "FY "), (r"\bfinancial year\b", "fiscal year"), (r"\bFinancial year\b", "Fiscal year"), (r"\bFinancial Year\b", "Fiscal Year"),
             (r"\bBaishaq\b", "Baishakh"), (r"\bJeth\b", "Jestha"), (r"\bNational Development Problem Solving Committee\b", "National Development Action Committee"),
             (r"\bUdaipur\b", "Udayapur")]


def spell_out(nepali: str) -> str:
    for short, full in SPELL_OUT:
        nepali = nepali.replace(short, full)
    return nepali


def polish(english: str) -> str:
    for pattern, right in PUT_RIGHT:
        english = re.sub(pattern, right, english)
    english = re.sub(r"\s+", " ", english).strip()
    return english[:1].upper() + english[1:]


def numbers(text: str) -> list:
    return sorted(n.lstrip("0") or "0" for n in re.findall(r"\d+", text.translate(NEPALI_DIGITS)))


def acceptable(nepali: str, english: str) -> bool:
    """Whether a machine translation may be shown: plain text of fitting length, the same numbers as the title,
    the English of every recurring Nepali word in it, and nothing that reads like a sentence from elsewhere."""
    english = (english or "").strip()
    if not english or DEVANAGARI.search(english) or len(english) > 400 or re.search(r"[<>{}\\]|https?:", english):
        return False
    if not 0.25 <= len(english) / max(len(nepali), 1) <= 2.3 + 10 / max(len(nepali), 1):
        return False
    if NOT_A_TITLE.search(english) or PERSON.search(english):
        return False
    if any(re.search(there, english) and not re.search(here, nepali) for there, here in ELSEWHERE):
        return False
    words = english.lower().split()
    if any(words[n:n + 3] == words[n + 3:n + 6] for n in range(len(words) - 5)):
        return False
    if numbers(nepali) != numbers(english):
        return False
    rest, anchored = nepali, 0
    for word, must in ANCHORS:
        if word in rest:
            rest = rest.replace(word, " ")
            if not re.search(must, english, re.I):
                return False
            anchored += 1
    latin = [w.lower() for w in re.findall(r"[A-Za-z]{4,}", nepali)]
    return bool(anchored or numbers(nepali) or (latin and all(w in english.lower() for w in latin)))


def load_cache() -> dict:
    if CACHE.exists():
        try:
            return json.loads(CACHE.read_text(encoding="utf-8")).get("titles", {})
        except Exception:                                       # noqa: BLE001
            return {}
    return {}


def english_name(title: str, cache: dict) -> tuple[str | None, bool]:
    """(English name or None, whether a machine translated it). Titles without Nepali script need none."""
    if not DEVANAGARI.search(title or ""):
        return None, False
    ruled = by_rule(title)
    if ruled:
        return ruled, False
    cached = cache.get(title)
    return (polish(cached), True) if cached and acceptable(title, cached) else (None, False)


def needs_translation(titles, cache: dict):
    """Titles in Nepali that have neither a rule nor a cached translation (an empty cache entry means a translation was tried and rejected)."""
    return sorted({t for t in titles if DEVANAGARI.search(t or "") and t not in cache and not by_rule(t)})


def write_recent(library: dict, days: int = 35):
    """data/library/recent.json: the newest publications, a small file for the home page (the full index is several megabytes)."""
    from datetime import date, timedelta
    cut = (date.today() - timedelta(days=days)).isoformat()
    items = [i for i in library.get("items", []) if (i.get("d") or i.get("n") or "") >= cut]
    out = CACHE.parent / "recent.json"
    by_agency = {}
    for i in library.get("items", []):
        by_agency[i["a"]] = by_agency.get(i["a"], 0) + 1
    out.write_text(json.dumps({"generated_utc": library.get("generated_utc"), "days": days, "total": len(library.get("items", [])), "by_agency": by_agency,
                               "collections": len(library.get("groups", [])), "items": items[:400]}, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    return len(items)


if __name__ == "__main__":
    import sys
    for line in sys.argv[1:]:
        print(line, "->", by_rule(line))
