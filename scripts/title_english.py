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


TEMPLATES = [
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
    return (cached, True) if cached else (None, False)


def needs_translation(titles, cache: dict):
    """Titles in Nepali that have neither a rule nor a cached translation (an empty cache entry means a translation was tried and rejected)."""
    return sorted({t for t in titles if DEVANAGARI.search(t or "") and t not in cache and not by_rule(t)})


def write_recent(library: dict, days: int = 35):
    """data/library/recent.json: the newest publications, a small file for the home page (the full index is several megabytes)."""
    from datetime import date, timedelta
    cut = (date.today() - timedelta(days=days)).isoformat()
    items = [i for i in library.get("items", []) if (i.get("d") or i.get("n") or "") >= cut]
    out = CACHE.parent / "recent.json"
    out.write_text(json.dumps({"generated_utc": library.get("generated_utc"), "days": days, "items": items[:400]}, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    return len(items)


if __name__ == "__main__":
    import sys
    for line in sys.argv[1:]:
        print(line, "->", by_rule(line))
