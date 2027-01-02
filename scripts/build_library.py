#!/usr/bin/env python3
"""Build the index behind the dashboard's "Publications" page.

Nepal Rastra Bank: the site's own index of posts is read for a chosen set of categories (monetary policy,
macroeconomic situation, economic activities study, reports, statistics, directives and circulars, research,
speeches). Each post names its attached file, so the index links both the page and the document.

Ministry of Finance, National Planning Commission and National Statistics Office: the listing pages of their
publication categories are read (budget speech, economic survey, red book, periodic plans, bulletins, ...). Their
dates are in Bikram Sambat; the Gregorian date stored for sorting is an approximation to within a couple of days.

A title in Nepali is given an English name: by rule where the title is a recurring one, otherwise from the machine
translations that scripts/translate_titles.py keeps in data/library/titles_en.json.

    python scripts/build_library.py            # newest posts only, merged into the existing index
    LIBRARY_FULL=1 python scripts/build_library.py   # read everything again

A source that cannot be reached keeps the items it already has.
"""
from __future__ import annotations

import html
import json
import os
import re
import sys
import time
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import quote, unquote, urljoin, urlsplit

sys.path.insert(0, str(Path(__file__).parent))
from check_releases import anchors, get, make_session, text_of  # noqa: E402
from title_english import english_name, load_cache, needs_translation, write_recent  # noqa: E402

OUT = Path("data/library/library.json")
NRB = "https://www.nrb.org.np"
API = NRB + "/api/wp/v2/"
PAUSE = 0.6
STARTED = time.time()
VERSION = 4               # raised when the collections change, so that the next run reads everything again
BUDGET = 42 * 60          # seconds after which reading stops and what has been read is saved


def out_of_time() -> bool:
    return time.time() - STARTED > BUDGET

# Collections shown on the page, and the NRB categories (by their address name) filed under each.
# Sub-categories are included automatically, except those listed in NRB_SKIP.
NRB_GROUPS = [
    ("monetary_policy", "Monetary policy", ["monetary-policy", "monetary-policy-nepali", "monetary-policy-english"]),
    ("macro", "Macroeconomic situation, reports and bulletins",
     ["current-macroeconomic-situation", "erd-macroeconomic-reports", "economic-bulletin", "quarterly-economic-bulletin", "macroeconomic-indicators-of-nepal",
      "govt-finance-statistics", "national-summary-data-page-nsdp", "past-data-and-information"]),
    ("activity", "Economic activities study, national and provincial", ["economic-activities-study-reports", "economic-activity-reports"]),
    ("study_reports", "NRB study reports",
     ["study-reports", "research-studies", "bok-kpp-study-reports", "pdm-publications", "strategic-analysis", "national-risk-assessment", "mutual-evaluation-reports",
      "चौथो-ग्रामीण-कर्जा-सर्वे", "financial-inclusion-index"]),
    ("research", "NRB working papers, Economic Review and conferences", ["nrb-working-paper", "economic-review", "national-conference-erd"]),
    ("bfi_indicators", "Banks and financial institutions: key financial indicators and highlights",
     ["key-financial-indicators", "key-financial-highlights", "quarterly-financial-highlights-of-commercial-banks", "financial-highlights",
      "quarterly-situation-of-mfis", "sources-uses-and-progress-report", "interest-rate-structure", "quarterly-interest-rate", "current-microfinance-activities",
      "ranking-of-finance-company"]),
    ("banking_stats", "Monthly banking and financial statistics",
     ["monthly-statistics", "banking-and-financial-statistics", "financial-corporations-survey", "central-bank-survey-and-liquidity-position", "indicators"]),
    ("bfi_supervision", "Banks and financial institutions: supervision, stability and licensing",
     ["financial-stability-report", "annual-supervision-report", "esrm_report", "banks-and-financial-institutions", "list-of-bfis", "licensed-institutions",
      "merger-acquisition-list", "profiles-for-class-c-financial-institutions", "profiles-of-development-banks-class", "enforcement-action", "enforcement-action-mfisd",
      "enforcement-actions-offsite-onsite", "inforcement-actions-offsite-onsite", "problem-bank-resolution-framework", "new-capital-adequacy-framework-ncaf",
      "new-capital-adequacy-framework-parallel-run-in-national-level-development-banks-since-2067-68-bs", "liquidity-monitoring-framework",
      "inspection-progress-report", "concessional-loan"]),
    ("reports", "NRB annual reports, financial statements and other reports",
     ["annual-reports", "reports", "special-publications", "anniversary-publications", "golden-jubilee-publications", "annual-financial-statements",
      "financial-statements", "balance-sheet", "tranx-supervision-report", "national-strategy-mlpsd"]),
    ("directives", "Directives, circulars and guidelines",
     ["directives", "unified-directives", "circulars", "aml-cft-directives", "aml-cft-circulars", "fxm-circulars", "guidelines", "policies-guidelines", "policies",
      "manual-guidelines", "working-capital-guidelines", "pdm-circulars", "plan-directives", "fiu-guidelines"]),
    ("law", "Acts, rules and by-laws", ["acts", "rules-by-laws", "acts-bylaws", "bylaws", "laws-legislations", "merger-acquisition-bylaw", "rules-and-bylaws-mlpsd"]),
    ("speeches", "Speeches and newsletters",
     ["governors-speech", "keynote-speech", "nepal-rastra-bank-samachar", "nepal-rastra-bank-news", "newsletters", "mirmire",
      "fiu-newsletters"]),
    ("debt", "Government securities and public debt", ["reports-osgs", "summary-sheet-of-domestic-debt", "issue-auction-calendar-of-government-borrowing", "pdm-issue-calander"]),
]
# A post filed under one of these general categories and under a more specific one goes to the specific collection.
NRB_GENERAL = {"reports", "annual-reports", "banks-and-financial-institutions"}
# Annual and other reports of the departments that supervise banks belong with the bank publications.
SUPERVISORS = re.compile(r"(Bank|Institutions?|Company) Supervision|Problem Bank|Inst\. Regulation", re.I)
NRB_SKIP = {"summary-sheet-of-monetary-operation"}

# The Ministry of Finance, the National Planning Commission and NSO run the same government website system: /category/<name>/ lists /content/<id>/ pages.
GOV_SITES = [
    {"agency": "MoF", "base": "https://mof.gov.np", "categories": [
        ("budget-speech", "budget", "Budget speech"), ("economic-survey", "survey", "Economic survey"),
        ("redbook", "budget", "Red book: estimates of expenditure"), ("whitebook", "budget", "White book: source book of foreign aid"),
        ("yellowbook", "mof_reports", "Yellow book: annual review of public enterprises"),
        ("half-yearly-elemental-assessment", "budget", "Half-yearly review of the budget"), ("bulletin", "mof_reports", "Finance bulletin"),
        ("report", "mof_reports", "Annual reports of the ministry"), ("other-publication", "mof_reports", "Other publications of the ministry"),
        ("publication", "mof_reports", "Publications of the ministry"), ("report-of-the-commission", "mof_reports", "Commission reports"),
        ("economic-act---bill", "mof_law", "Finance acts, ordinances and bills"), ("act", "mof_law", "Acts"), ("rules", "mof_law", "Rules"),
        ("directory---procedure", "mof_law", "Directives, procedures and standards"),
        ("assembly-of-finance-minister", "mof_news", "Statements of the Finance Minister"),
        ("economic-policy-dialogue", "mof_reports", "Economic policy dialogue"), ("inter-government-fi*", "budget", "Inter-governmental fiscal transfers"),
        ("highlights-content", "mof_news", "Highlights"),
    ], "drop": r"सरुवा|पदस्थापन|निर्णयानुसार|सूचनाको हक|transfer list|posting|vacancy|बोलपत्र|tender"},
    {"agency": "NPC", "base": "https://npc.gov.np", "categories": [
        ("620", "npc_plans", "Periodic plans"), ("621", "npc_plans", "Medium-term expenditure framework and annual development programme"),
        ("otherplans", "npc_plans", "Other plans"), ("647", "npc_plans", "Vision 2030"), ("supplementary-and-special-grants", "npc_plans", "Supplementary and special grants"),
        ("projects-of-national-pride", "npc_plans", "National pride projects"), ("646", "npc_plans", "Human Capital Project"), ("648", "npc_plans", "Public-private partnership"),
        ("650", "npc_plans", "Sustainable energy for all"), ("651", "npc_plans", "Other initiatives"),
        ("626", "npc_reports", "Annual reports of the Commission"), ("639", "npc_reports", "Nepal Human Development Reports"), ("640", "npc_reports", "Millennium Development Goals reports"),
        ("643", "npc_reports", "Other main reports"), ("652", "npc_reports", "Reports of the National Development Action Committee"),
        ("649", "npc_reports", "Monitoring and evaluation"), ("634", "npc_reports", "Monitoring and field visit reports"), ("635", "npc_reports", "Internal evaluation reports"),
        ("636", "npc_reports", "Third-party evaluation reports"), ("637", "npc_reports", "Evaluations by other bodies"), ("628", "npc_reports", "Environment"),
        ("629", "npc_reports", "Infrastructure"), ("630", "npc_reports", "Nutrition"), ("631", "npc_reports", "Agriculture and forests"),
        ("632", "npc_reports", "Industry, commerce and supplies"), ("633", "npc_reports", "Social development"),
        ("publication", "npc_other", "Publications of the Commission"), ("618", "npc_other", "Bikas (development journal)"), ("bulletin", "npc_other", "Bulletin of the Commission"),
        ("853", "npc_other", "Procedures and directives"), ("644", "npc_other", "Standards and guidance"), ("616", "npc_other", "Decisions of the Commission"),
        ("619", "npc_other", "Formation and operation order"), ("notices", "npc_other", "Notices of the Commission"),
        ("614", "npc_other", "News of the Commission"), ("highlights-content", "npc_other", "Highlights"),
    ], "home": ("npc_other", "Latest from the Commission"),
       "drop": r"बोलपत्र|tender|\bbids?\b|सूचनाको हक|लेख रचना|लेख उपलब्ध|लिलाम|दरभाउ|सिलबन्दी|पदपूर्ति|करार सेवा|cyber security"},
    # Provinces. Koshi's Ministry of Economic Affairs and Planning runs the same system; the categories are those of its own menu.
    {"agency": "Koshi", "base": "https://moeap.koshi.gov.np", "categories": [
        ("budget-speech", "koshi_budget", "Budget speech"), ("red-book", "koshi_budget", "Red book: estimates of expenditure"),
        ("activity_wise_budget", "koshi_budget", "Budget by programme and project"), ("medium-term-expenditure-framework", "koshi_budget", "Medium-term expenditure framework"),
        ("appropriation-bill--principles-and-priority", "koshi_budget", "Appropriation bill: principles and priorities"),
        ("budget-limit-and-guidance", "koshi_budget", "Budget ceilings and guidance"), ("budget-executive-guidance", "koshi_budget", "Budget implementation guidance"),
        ("budget-exextation-action-plan", "koshi_budget", "Budget implementation action plan"), ("local-grant", "koshi_budget", "Grants to local levels"),
        ("economic-survey", "koshi_reports", "Economic survey of the province"), ("economic-bulletin", "koshi_reports", "Economic bulletin"),
        ("annual-report", "koshi_reports", "Annual reports"), ("semi-annual-report", "koshi_reports", "Half-yearly reports"), ("quarterly-report", "koshi_reports", "Quarterly reports"),
        ("monthly-report", "koshi_reports", "Monthly reports"), ("consolidated_financial_statements", "koshi_reports", "Consolidated financial statements"),
        ("expenditure-distribution", "koshi_reports", "Statements of expenditure"), ("final-audit-report", "koshi_reports", "Final audit reports"),
        ("internal-audit-report", "koshi_reports", "Internal audit reports"), ("other-reports", "koshi_reports", "Other reports"), ("publication", "koshi_reports", "Publications of the ministry"),
        ("economic", "koshi_law", "Finance acts"), ("appropriation-act", "koshi_law", "Appropriation acts"), ("other-acts", "koshi_law", "Other acts"),
        ("regulation", "koshi_law", "Regulations"), ("procedure", "koshi_law", "Procedures"), ("directory", "koshi_law", "Directives, guides and standards"),
        ("guidance", "koshi_law", "Guidance and circulars"), ("notices", "koshi_notices", "Notices"),
    ], "drop": r"सरुवा|पदस्थापन|बोलपत्र|tender|\bbids?\b|दरभाउ|सिलबन्दी|लिलाम|पदपूर्ति|करार सेवा"},
    # The Policy Research Institute, the government's think tank, runs the same system.
    {"agency": "PRI", "base": "https://pri.gov.np", "categories": [
        ("policy-review-report", "tt_pri", "Policy review reports"), ("research-report", "tt_pri", "Research reports"), ("policy-briefs", "tt_pri", "Policy briefs"),
        ("perspective-papers", "tt_pri", "Perspective papers"), ("discussion-papers", "tt_pri", "Discussion and working papers"),
        ("policy-recommendation", "tt_pri", "Policy recommendations"), ("research-summary-research-summary-network", "tt_pri", "Research summaries"),
        ("criteria-guidelines", "tt_pri", "Standards and guidelines"), ("annual-reports", "tt_pri", "Annual reports"), ("Bulletin-1", "tt_pri", "PRI bulletin"),
        ("other-publications", "tt_pri", "Other publications"),      # the site's general "publication" page also carries news of its workshops: left out
    ], "again": True, "drop": r"सरुवा|पदस्थापन|बोलपत्र|tender|\bbids?\b|दरभाउ|पदपूर्ति|करार सेवा|vacancy|कार्यशाला|गोष्ठी|workshop"},
    # The National Statistics Office runs the same system; its categories are read from its home page.
    {"agency": "NSO", "base": "https://nsonepal.gov.np", "discover": "nso",
     "skip": r"notice|tender|vacanc|career|press|bid|gallery|video|news|photo|audio|contact|staff|employee|act|rule|law|circular|form|download"},
]
GOV_GROUPS = {"budget": "Budget speeches and budget documents", "survey": "Economic survey", "mof_reports": "Reports and bulletins of the Ministry of Finance",
              "mof_law": "Finance acts, rules and procedures", "mof_news": "Statements and highlights of the Ministry of Finance",
              "npc_plans": "National Planning Commission: plans, frameworks and programmes", "npc_reports": "National Planning Commission: reports and evaluations",
              "npc_other": "National Planning Commission: journals, guidelines, notices and decisions", "nso": "Publications of the National Statistics Office",
              "wb_reports": "World Bank: reports and research on Nepal", "wb_projects": "World Bank: project documents for Nepal",
              "imf": "International Monetary Fund: country reports and papers on Nepal", "adb": "Asian Development Bank: publications and documents on Nepal",
              "tt_pri": "Policy Research Institute: reports, papers and briefs",
              "koshi_budget": "Koshi Province: budget documents", "koshi_reports": "Koshi Province: economic survey, bulletins and reports",
              "koshi_law": "Koshi Province: finance acts, rules and procedures", "koshi_notices": "Koshi Province: notices of the economic ministry"}
GOV_AGENCY = {"tt_pri": "PRI", "nso": "NSO", "npc_plans": "NPC", "npc_reports": "NPC", "npc_other": "NPC", "wb_reports": "WB", "wb_projects": "WB", "imf": "IMF", "adb": "ADB",
              "koshi_budget": "Koshi", "koshi_reports": "Koshi", "koshi_law": "Koshi", "koshi_notices": "Koshi"}

# The provinces: the ministry that makes the budget and the provincial planning commission of each. Offices have moved
# address more than once, so several addresses are tried and the one that answers is remembered (PROVINCE_SITES).
# Koshi's ministry is listed in GOV_SITES above with its categories named in English; the rest are filed by the words
# of each site's own menu (province_category).
PROVINCES = [("Koshi", "koshi"), ("Madhesh", "madhesh"), ("Bagmati", "bagamati"), ("Gandaki", "gandaki"), ("Lumbini", "lumbini"),
             ("Karnali", "karnali"), ("Sudurpashchim", "sudurpashchim")]
PROVINCE_OFFICES = [("ministry", ["moeap.{p}.gov.np", "mof.{p}.gov.np", "moea.{p}.gov.np"]),
                    ("commission", ["ppc.{p}.gov.np", "pppc.{p}.gov.np", "kppc.{p}.gov.np", "pc.{p}.gov.np", "spc.{p}.gov.np"])]
PROVINCE_SITES = Path("data/library/province_sites.json")
READER = 3                # raise when the way provincial sites are read changes, so that each is read in full once more
PROVINCE_GROUPS = [("budget", "budget documents"), ("plans", "plans, policy and programme"), ("reports", "economic survey, reports and publications"),
                   ("law", "acts, rules and procedures"), ("notices", "notices")]
for _name, _slug in PROVINCES:
    for _kind, _label in PROVINCE_GROUPS:
        GOV_GROUPS.setdefault(f"{_slug.replace('bagamati', 'bagmati')}_{_kind}", f"{_name} Province: {_label}")
        GOV_AGENCY.setdefault(f"{_slug.replace('bagamati', 'bagmati')}_{_kind}", _name)
GOV_GROUPS["koshi_reports"], GOV_GROUPS["koshi_law"] = "Koshi Province: economic survey, reports and publications", "Koshi Province: acts, rules and procedures"

PROVINCE_SKIP = re.compile(r"tender|बोलपत्र|bid|दरभाउ|लिलाम|vacanc|career|gallery|photo|video|फोटो|भिडियो|staff|कर्मचार|contact|सम्पर्क|faq|daily|दैनिक|"
                           r"about|परिचय|minister|मन्त्री|former|पूर्व|link|लिङ्क|self-?publication|स्वतः प्रकाशन|dismiss|खारेज|event|कार्यक्रम तालिका|audio|carousel", re.I)
PROVINCE_KINDS = [
    ("budget", re.compile(r"budget|बजेट|red-?book|रातो किताब|mtef|medium-term|खर्च संरचना|appropriation|विनियोजन|grant|अनुदान|ceiling|सीमा|estimate|अनुमान|"
                          r"विकास कार्यक्रम|कार्यक्रम पुस्तिका|वार्षिक कार्यक्रम|हस्तान्तरण|सिद्धान्त र प्राथमिकता|transfer", re.I)),
    ("plans", re.compile(r"plan|योजना|periodic|आवधिक|vision|sdg|दिगो विकास|policy-and-program|नीति|निति|project-?bank|आयोजना बैंक|profile|प्रोफाइल|पार्श्‍वचित्र|पार्श्वचित्र|strateg|रणनीति", re.I)),
    ("law", re.compile(r"\bacts?\b|ऐन|rule|नियम|regulation|procedure|कार्यविधि|director|निर्देशिका|guid|मार्गदर्शन|दिग्दर्शन|मापदण्ड|standard|\blaws?\b|कानून|circular|परिपत्र|order|आदेश|राजपत्र|gazette", re.I)),
    ("notices", re.compile(r"notice|सूचना|press|प्रेस|news|समाचार|media", re.I)),
    ("reports", re.compile(r"report|प्रतिवेदन|survey|सर्वेक्षण|bulletin|बुलेटिन|publication|प्रकाशन|stud(y|ies)|अध्ययन|statistic|तथ्याङ्क|तथ्यांक|review|समीक्षा|monitor|अनुगमन|"
                           r"evaluat|मूल्याङ्कन|journal|पत्रिका|audit|लेखापरी|progress|प्रगति|statement|विवरण|download|डाउनलोड|document|कागजात|research|अनुसन्धान|"
                           r"अर्ध-?\s?वार्षिक|मसान्त|वस्तुस्थिति|periodical|पुस्तक", re.I)),
]


def province_category(prefix: str, slug: str, label: str, first: str = ""):
    """The collection a category of a provincial site is filed under, by the words of its address and menu name; None to leave it out.
    For a document's own title, first="law": "procedure for the ... grant" is a procedure before it is a budget paper."""
    words = f"{unquote(slug)} {label}"
    if PROVINCE_SKIP.search(words):
        return None
    for kind, pattern in sorted(PROVINCE_KINDS, key=lambda k: k[0] != first):
        if pattern.search(words):
            return f"{prefix}_{kind}"
    return None


def province_sites(session) -> list[dict]:
    """A site entry for each provincial office whose website answers, trying the remembered address first."""
    remembered = json.loads(PROVINCE_SITES.read_text(encoding="utf-8")) if PROVINCE_SITES.exists() else {}
    today, sites = date.today().isoformat(), []
    for name, slug in PROVINCES:
        prefix = slug.replace("bagamati", "bagmati")
        for office, patterns in PROVINCE_OFFICES:
            key = f"{name}/{office}"
            state = remembered.setdefault(key, {})
            if name == "Koshi" and office == "ministry":
                continue                                        # listed in GOV_SITES with its categories named
            candidates = ([state["host"]] if state.get("host") else []) + [p.format(p=slug) for p in patterns if p.format(p=slug) != state.get("host")]
            if not state.get("host") and state.get("asked") == today:
                print(f"{name} {office}: no website found earlier today; asked again tomorrow")
                continue
            state["asked"] = today
            for host in candidates[:1] if state.get("host") else candidates:
                if out_of_time():
                    break
                try:
                    time.sleep(PAUSE)
                    home = get(session, f"https://{host}/")
                except Exception as exc:                        # noqa: BLE001
                    print(f"{name} {office}: {host} did not answer ({type(exc).__name__})")
                    continue
                if urlsplit(home.url).netloc.replace("www.", "") != host:
                    print(f"{name} {office}: {host} sends readers to {urlsplit(home.url).netloc}; not used")
                    continue
                again = state.get("reader") != READER                # the reader has learnt something since: read the whole site once more
                state.update({"host": host, "found": state.get("found") or today, "reader": READER})
                sites.append({"agency": name, "key": f"{name}@{host}", "base": f"https://{host}", "discover": prefix, "office": office, "again": again,
                              "classify": lambda sl, label, first="", prefix=prefix: province_category(prefix, sl, label, first),
                              "drop": r"सरुवा|पदस्थापन|बोलपत्र|tender|\bbids?\b|दरभाउ|सिलबन्दी|लिलाम|पदपूर्ति|करार सेवा|सूचीकृत|आशयको सूचना"})
                break
            else:
                if not state.get("host"):
                    print(f"{name} {office}: no website found at {', '.join(candidates)}")
    PROVINCE_SITES.write_text(json.dumps(remembered, ensure_ascii=False, indent=1, sort_keys=True) + "\n", encoding="utf-8")
    return sites


NEPALI_DIGITS = str.maketrans("०१२३४५६७८९", "0123456789")
BS_MONTHS = [("बैशाख", "वैशाख", "बैसाख"), ("जेठ", "जेष्ठ"), ("असार", "आषाढ", "अषाढ"), ("साउन", "श्रावण", "सावन"), ("भदौ", "भाद्र"), ("असोज", "आश्विन", "अश्विन"),
             ("कात्तिक", "कार्तिक", "कार्त्तिक"), ("मंसिर", "मङ्सिर", "मार्ग"), ("पुस", "पौष", "पुष"), ("माघ",), ("फागुन", "फाल्गुन"), ("चैत", "चैत्र")]
BS_START = [(4, 14), (5, 15), (6, 15), (7, 17), (8, 17), (9, 17), (10, 18), (11, 17), (12, 16), (1, 15), (2, 13), (3, 15)]   # Gregorian month and day on which each Nepali month begins, roughly
BS_NAMES = ["Baishakh", "Jestha", "Asar", "Shrawan", "Bhadra", "Ashwin", "Kartik", "Mangsir", "Poush", "Magh", "Falgun", "Chaitra"]
# English words added to the search text of items whose titles are in Nepali.
WORDS = [("आर्थिक गतिविधि", "economic activities study industrial capacity utilisation utilization production"), ("अर्ध", "half-yearly"), ("वार्षिक", "annual"), ("प्रतिवेदन", "report"), ("तालिका", "tables"),
         ("मौद्रिक नीति", "monetary policy"), ("बजेट वक्तव्य", "budget speech"), ("आर्थिक सर्वेक्षण", "economic survey"), ("निर्देशन", "directive"),
         ("परिपत्र", "circular"), ("समीक्षा", "review"), ("बुलेटिन", "bulletin"), ("विनियोजन", "appropriation"), ("राजस्व", "revenue"), ("ऋण", "debt"),
         ("कोशी", "Koshi province"), ("मधेश", "Madhesh province"), ("बागमती", "Bagmati province"), ("गण्डकी", "Gandaki province"), ("लुम्बिनी", "Lumbini province"),
         ("कर्णाली", "Karnali province"), ("सुदूरपश्चिम", "Sudurpashchim province"), ("सुदुरपश्चिम", "Sudurpashchim province"), ("तथ्याङ्क", "statistics"),
         ("ऐन", "act"), ("नियमावली", "rules"), ("कार्यविधि", "procedure"), ("अर्थ बुलेटिन", "finance bulletin"), ("सार्वजनिक संस्थान", "public enterprises"),
         ("प्रेस विज्ञप्ति", "press release"), ("विनिमय", "exchange"), ("ब्याज", "interest"), ("कर्जा", "loan credit"), ("बैंक", "bank")]


# Documents an administrator added or approved on the Administrator page. The table shows only approved rows to this
# key, which is the site's public one.
ADDED_URL = "https://subseknorsuwopwozgkv.supabase.co/rest/v1/observatory_publications"
ADDED_KEY = "sb_publishable_VvyuK_B289x8jSJyBCkyUA_8RWSlyYo"
AGENCY_CODES = ("NRB", "MoF", "NPC", "NSO", "WB", "IMF", "ADB")


def collect_added():
    """(items, read): read is False when the list could not be read, and None when the table is not installed."""
    import requests
    try:
        r = requests.get(ADDED_URL, params={"status": "eq.approved", "select": "id,title,title_en,agency,category,published,url", "order": "id.asc", "limit": "5000"},
                         headers={"apikey": ADDED_KEY, "Authorization": f"Bearer {ADDED_KEY}", "Accept": "application/json"}, timeout=30)
    except Exception as exc:                                    # noqa: BLE001
        print(f"Added by hand: could not be read ({type(exc).__name__})")
        return [], False
    if r.status_code in (400, 404):
        return [], None
    if not r.ok:
        print(f"Added by hand: could not be read (HTTP {r.status_code})")
        return [], False
    items = []
    for row in r.json():
        title, url = str(row.get("title") or "").strip(), str(row.get("url") or "").strip()
        if not title or not re.match(r"https?://\S+$", url):
            continue
        agency = row.get("agency") if row.get("agency") in AGENCY_CODES else "Other"
        item = {"t": title[:400], "d": str(row.get("published") or "")[:10], "u": url, "a": agency, "g": "added_" + agency.lower(),
                "c": (str(row.get("category") or "").strip() or (str(row.get("agency") or "").strip() if agency == "Other" else "") or "Other documents")[:120], "h": 1}
        if str(row.get("title_en") or "").strip():
            item["e"] = str(row["title_en"]).strip()[:400]
        items.append(item)
    return items, True


def clean_url(url: str) -> str:
    return unquote(url.strip())


def keywords(title: str) -> str:
    extra = [english for nepali, english in WORDS if nepali in title]
    digits = title.translate(NEPALI_DIGITS)
    if digits != title:
        extra += re.findall(r"\d{4}[/\-–]\d{2,4}|\d{4}", digits)
    return " ".join(dict.fromkeys(extra))


def bs_date(text: str):
    """('2081-10-01' in Bikram Sambat, approximate Gregorian date) from a Nepali date such as 'माघ १, २०८१' or '१५ जेठ, २०८२'."""
    t = text.translate(NEPALI_DIGITS)
    month = next((i for i, names in enumerate(BS_MONTHS) if any(n in t for n in names)), None)
    year = re.search(r"(20[5-9]\d)", t)
    if month is None or not year:
        return None, None
    rest = t.replace(year.group(1), " ", 1)
    day = re.search(r"\b([0-3]?\d)\b", rest)
    d, y = (int(day.group(1)) if day else 1), int(year.group(1))
    gm, gd = BS_START[month]
    approx = date(y - 57 if month <= 8 else y - 56, gm, gd) + timedelta(days=max(0, min(d, 32) - 1))
    return f"{y:04d}-{month + 1:02d}-{d:02d}", approx.isoformat()


# --------------------------------------------------------------------------- NRB
def collect_nrb(session, since):
    cats, page = [], 1
    while True:
        r = get(session, f"{API}categories?per_page=100&page={page}&_fields=id,slug,name,parent")
        cats += r.json()
        if page >= int(r.headers.get("X-WP-TotalPages", 1)):
            break
        page += 1
    by_slug = {unquote(c["slug"]): c for c in cats}
    children = {}
    for c in cats:
        children.setdefault(c["parent"], []).append(c)
    group_of, label_of = {}, {}
    for key, _, slugs in NRB_GROUPS:
        found = {s: by_slug.get(s) for s in slugs}
        stack = [c for c in found.values() if c]
        missing = [s for s, c in found.items() if not c]
        if missing:
            print(f"note: NRB has no category named {', '.join(missing)}")
        while stack:
            c = stack.pop()
            if unquote(c["slug"]) in NRB_SKIP or c["id"] in group_of:
                continue
            group_of[c["id"]] = key
            parent = next((p for p in cats if p["id"] == c["parent"]), None)
            name = html.unescape(c["name"]).strip()
            label_of[c["id"]] = f"{html.unescape(parent['name']).strip()} {name}" if parent and re.fullmatch(r"[\d\-/ ]+", name) else name
            stack += children.get(c["id"], [])
    wanted = ",".join(str(i) for i in group_of)
    order = {key: n for n, (key, _, _) in enumerate(NRB_GROUPS)}
    parent_of = {c["id"]: c["parent"] for c in cats}
    general = {c["id"]: 1 if unquote(c["slug"]) in NRB_GENERAL else 0 for c in cats}
    types = {k: v for k, v in get(session, API + "types").json().items() if "category" in v.get("taxonomies", [])}
    items, failed = [], []
    for slug, info in types.items():
        page, before = 1, len(items)
        while not out_of_time():
            url = (f"{API}{info['rest_base']}?categories={wanted}&per_page=100&page={page}&orderby=date&order=desc"
                   f"&_fields=id,date,link,title,categories,acf" + (f"&after={since}T00:00:00" if since else ""))
            try:
                time.sleep(PAUSE)
                r = session.get(url, timeout=(15, 90))
                if r.status_code == 400 and page > 1:
                    break
                r.raise_for_status()
                posts = r.json()
            except Exception as exc:                            # noqa: BLE001
                failed.append(f"{slug} page {page}: {str(exc)[:80]}")
                break
            for p in posts:
                mine = [c for c in p.get("categories", []) if c in group_of]
                if not mine:
                    continue
                title = text_of(p.get("title", {}).get("rendered", ""))
                doc = (p.get("acf") or {}).get("document_file") if isinstance(p.get("acf"), dict) else None
                file_url = doc.get("url") if isinstance(doc, dict) else None
                best = min(mine, key=lambda c: (general[c], order[group_of[c]], 0 if parent_of.get(c) else 1))   # the most specific category
                group = group_of[best]
                if group == "reports" and SUPERVISORS.search(info.get("name", "")) and "Money Laundering" not in info.get("name", ""):
                    group = "bfi_supervision"
                item = {"t": title, "d": p.get("date", "")[:10], "u": clean_url(p.get("link", "")), "a": "NRB", "g": group, "c": label_of[best]}
                if file_url:
                    item["f"] = clean_url(file_url)
                    if isinstance(doc.get("filesize"), int):
                        item["s"] = doc["filesize"]
                office = info.get("name", "")
                if slug not in ("post",) and office:
                    item["o"] = office
                extra = keywords(title)
                if group == "activity" and "capacity" not in extra:
                    extra = (extra + " economic activities study industrial capacity utilisation utilization production").strip()
                if extra:
                    item["k"] = extra
                if title and item["u"]:
                    items.append(item)
            if page >= int(r.headers.get("X-WP-TotalPages", 1)):
                break
            page += 1
        if len(items) > before:
            print(f"  NRB {slug}: {len(items) - before} posts", flush=True)
    if out_of_time():
        print("NRB: the time allowed for one run ran out; the rest is read on the next run", flush=True)
    print(f"NRB: {len(items)} posts read from {len(types)} sections{' since ' + since if since else ''}; {len(failed)} requests failed")
    for f in failed[:5]:
        print("  ", f)
    return items, len(failed) > len(types) / 2 or out_of_time()


# --------------------------------------------------------------------------- Ministry of Finance (and sites built the same way)
def listing(page: str, base: str):
    """Items of one listing page: (address, title, date text, file address)."""
    out = []
    for row in re.findall(r"<tr[^>]*>(.*?)</tr>", page, re.S | re.I):
        cells = re.findall(r"<td[^>]*>(.*?)</td>", row, re.S | re.I)
        link = re.search(r"""href\s*=\s*["']\s*(/content/\d+/[^"'\s]*)""", row)
        if len(cells) >= 3 and link:
            pdf = re.search(r"""href\s*=\s*["']\s*(https?://[^"'\s]+\.(?:pdf|xlsx?|docx?|zip))""", row, re.I)
            out.append((urljoin(base, link.group(1)), text_of(cells[1]), text_of(cells[2]), pdf.group(1) if pdf else None))
    for m in re.finditer(r"""card__title[^>]*>\s*<a\s+href\s*=\s*["']\s*(/content/\d+/[^"'\s]*)\s*["'][^>]*>(.*?)</a>(.*?)(?=card__title|</section|$)""", page, re.S | re.I):
        when = re.search(r"post__date.*?<p[^>]*>(.*?)</p>", m.group(3), re.S | re.I)
        out.append((urljoin(base, m.group(1)), text_of(m.group(2)), text_of(when.group(1)) if when else "", None))
    return out or listing_any(page, base)


def listing_any(page: str, base: str):
    """Any titled link to a content page, with the Nepali date that follows it (for a layout not seen before, and for a home page)."""
    out = []
    if True:
        links = list(re.finditer(r"""<a\s[^>]*href\s*=\s*["']\s*(?:https?://[^/"'\s]+)?(/content/(\d+)/[^"'\s]*)\s*["'][^>]*>(.*?)</a>""", page, re.S | re.I))
        seen = set()
        for n, m in enumerate(links):
            title = text_of(m.group(3))
            if len(title) < 4 or m.group(2) in seen:
                continue
            seen.add(m.group(2))
            later = next((x.start() for x in links[n + 1:] if x.group(2) != m.group(2)), len(page))
            when = re.search(r"[०-९\d]{1,2}\s+[\u0900-\u097F]+\s*,?\s*[०-९\d]{4}", text_of(page[m.end():min(later, m.end() + 1500)]))
            out.append((urljoin(base, m.group(1)), title, when.group(0) if when else "", None))
    return out


LISTED_ITEM = re.compile(r"/(?:list/[^/]+/[^/]+|(?:notices?|budgets?|publications?|downloads?)/\d+)")
LISTED_DATE = re.compile(r"[\u0900-\u097F]{2,12}\s+[०-९\d]{1,2}\s*,\s*[०-९\d]{4}|[०-९\d]{1,2}\s+[\u0900-\u097F]{2,12}\s*,?\s*[०-९\d]{4}")
LISTED_PLURAL = {"notice": ("/notices", "सूचना"), "notices": ("/notices", "सूचना"), "budget": ("/budgets", "बजेट"), "budgets": ("/budgets", "बजेट"),
                 "publication": ("/publications", "प्रकाशन"), "publications": ("/publications", "प्रकाशन"), "download": ("/downloads", "डाउनलोड"), "downloads": ("/downloads", "डाउनलोड")}


LISTED_GENERIC = re.compile(r"^(पूरा पढ्नुहोस्|थप पढ्नुहोस्|थप हेर्नुहोस्|विस्तृत(मा)?|हेर्नुहोस्|डाउनलोड( गर्नुहोस्)?|read more|view( more| details?)?|details?|download)\W*$", re.I)
LISTED_TODAY = re.compile(r"वि\.?\s?सं\.?\s*[:ः]?\s*[\u0900-\u097F]{2,12}\s+[०-९\d]{1,2}\s*,\s*[०-९\d]{4}")      # the day's own date, shown in the page's header
LISTED_FILE = re.compile(r"""href\s*=\s*["']([^"'#]+(?:/media/[^"'#]+|\.(?:pdf|docx?|xlsx?|pptx?|zip)))["']""", re.I)


def listed_rows(page: str, base: str, host: str, path: str):
    """Documents listed as the rows of a table: (address, title, date as printed, file) for each row. The date, the title and the
    file are taken from the row itself, so a date can never come from the row above or below, nor from the page's header."""
    out = []
    for row in re.findall(r"<tr\b[^>]*>(.*?)</tr>", page, re.S | re.I):
        links = []
        for m in re.finditer(r"""<a\b[^>]*href\s*=\s*["']([^"'#]+)["'][^>]*>(.*?)</a>""", row, re.S | re.I):
            url = urljoin(base + "/", html.unescape(m.group(1)))
            where = unquote(urlsplit(url).path).rstrip("/")
            if urlsplit(url).netloc == host and LISTED_ITEM.fullmatch(where) and (not path.startswith("/list/") or where.startswith(path + "/")):
                links.append((clean_url(url), text_of(m.group(2))))
        if not links:
            continue
        url = links[0][0]
        titles = [t for u, t in links if u == url and not LISTED_GENERIC.match(t)]
        if not titles:
            continue
        title = max(titles, key=len)
        when = ""
        for cell in re.findall(r"<t[dh]\b[^>]*>(.*?)</t[dh]>", row, re.S | re.I):      # the date has a cell of its own; a title may hold other dates
            words = text_of(cell)
            if words and len(words) <= 40 and words != title and listed_date(words)[1]:
                when = words
                break
        file = LISTED_FILE.search(row)
        out.append((url, title, when, clean_url(urljoin(base + "/", html.unescape(file.group(1)))) if file else None))
    return out


def listed_date(text: str):
    """(Bikram Sambat date, approximate Gregorian date) from the date printed beside a listed item: in words ('१ अषाढ २०८३',
    'कात्तिक १८, २०८३') or in figures ('2083-03-01' in Bikram Sambat, '2026-06-15' in the Gregorian calendar)."""
    words = LISTED_DATE.search(text)
    if words:
        bs, approx = bs_date(words.group(0))
        if approx:
            return bs, approx
    figures = re.search(r"(?<!\d)(20\d{2})[-/.।](\d{1,2})[-/.।](\d{1,2})(?!\d)", text.translate(NEPALI_DIGITS))
    if not figures:                                             # in English words: '16 Nov 2026' or 'November 16, 2026'
        named = re.search(r"(?<!\d)(\d{1,2})(?:st|nd|rd|th)?\s+([A-Za-z]{3})[a-z]*\.?,?\s+(20\d{2})(?!\d)", text) or None
        other = None if named else re.search(r"\b([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(20\d{2})(?!\d)", text)
        day, month, year = (named.group(1), named.group(2), named.group(3)) if named else (other.group(2), other.group(1), other.group(3)) if other else (0, "", 0)
        try:
            return (None, date(int(year), MONTH_NO[month.lower()], int(day)).isoformat()) if month.lower() in MONTH_NO else (None, None)
        except ValueError:
            return None, None
    y, m, d = (int(x) for x in figures.groups())
    if not (1 <= m <= 12 and 1 <= d <= 32):
        return None, None
    try:
        if y >= 2060:                                           # Bikram Sambat
            gm, gd = BS_START[m - 1]
            return f"{y:04d}-{m:02d}-{d:02d}", (date(y - 57 if m - 1 <= 8 else y - 56, gm, gd) + timedelta(days=d - 1)).isoformat()
        return None, date(y, m, d).isoformat()
    except ValueError:
        return None, None


def collect_listed(session, site, home, full, known=()):
    """Provincial websites of two other makes: /list/<kind> pages, or /notices, /budgets and /publications pages, each
    listing its documents one under another as a titled link with the date beside it."""
    base, host = site["base"], urlsplit(site["base"]).netloc
    sections = {}
    for url, label in anchors(home, base + "/"):
        parts = urlsplit(url)
        if parts.netloc != host:
            continue
        path = unquote(parts.path).rstrip("/")
        one = re.fullmatch(r"/(notices?|budgets?|publications?|downloads?)(?:/\d+)?", path)
        if re.fullmatch(r"/list/[^/]+", path) and label and len(label) < 80:
            sections.setdefault(path, label)
        elif one:
            sections.setdefault(*LISTED_PLURAL[one.group(1)])
    wanted = [(path, site["classify"](path.rsplit("/", 1)[-1], label), label) for path, label in sections.items()]
    left = [label for _, group, label in wanted if not group]
    if left:
        print(f"  {site['agency']} {host}: sections left out: {'; '.join(left)[:400]}")
    items, failed, seen = [], 0, set()
    for path, group, label in wanted:
        if not group:
            continue
        count, sample = len(items), ""
        for page_no in range(1, 41 if full or label not in known else 3):
            if out_of_time():
                break
            try:
                time.sleep(PAUSE)
                page = get(session, f"{base}{quote(path)}?page={page_no}").text
            except Exception:                                   # noqa: BLE001
                failed += page_no == 1
                break
            found = listed_rows(page, base, host, path)
            if not found:                                       # no table: each document is a titled link with its date after it
                links = [m for m in re.finditer(r"""<a\b[^>]*href\s*=\s*["']([^"'#]+)["'][^>]*>(.*?)</a>""", page, re.S | re.I)
                         if urlsplit(urljoin(base + "/", html.unescape(m.group(1)))).netloc == host
                         and LISTED_ITEM.fullmatch(unquote(urlsplit(urljoin(base + "/", html.unescape(m.group(1)))).path).rstrip("/"))
                         and (not path.startswith("/list/") or unquote(urlsplit(urljoin(base + "/", html.unescape(m.group(1)))).path).startswith(path + "/"))]
                for n, m in enumerate(links):
                    text = text_of(m.group(2))
                    title, _, stamp = text.partition("प्रकाशित मिति")
                    if not listed_date(stamp)[1]:               # the date stands beside the link, before the next item
                        until = next((x.start() for x in links[n + 1:] if x.group(1) != m.group(1)), len(page))
                        stamp = LISTED_TODAY.sub(" ", text_of(page[m.end():min(until, m.end() + 900)]))
                    found.append((clean_url(urljoin(base + "/", html.unescape(m.group(1)))), title, stamp, None))
            fresh = 0
            if found and not sample:
                at = page.find(found[0][1][:30])
                sample = re.sub(r"\s+", " ", page[max(0, at - 250):at + 450]) if at >= 0 else found[0][2]
            for url, title, stamp, file_url in found:
                title = title.strip(" :-–|")
                if url in seen or len(title) < 6 or LISTED_GENERIC.match(title):
                    continue
                seen.add(url)                                   # also when it is left out below: its "read more" link must not bring it back
                fresh += 1
                if re.search(site.get("drop", "$^"), title, re.I):
                    continue
                bs, approx = listed_date(stamp)
                # A general section (publications, notices) holds acts and budget papers too: such a title is filed by its own words.
                own = site["classify"]("", title, "law") if path in ("/publications", "/notices", "/downloads") else None
                item = {"t": title[:400], "d": approx or "", "u": url, "a": site["agency"], "c": label,
                        "g": own if own and own.rsplit("_", 1)[-1] in ("budget", "plans", "law") else group}
                if bs:
                    item["b"] = bs
                if file_url:
                    item["f"] = file_url
                extra = keywords(title)
                if extra:
                    item["k"] = extra
                items.append(item)
            if not fresh or "page=" not in page:
                break
        got = items[count:]
        undated = sum(1 for i in got if not i["d"])
        print(f"  {site['agency']} {unquote(path)[:40]} [{group}]: {len(got)} items" + (f", {undated} without a date" if undated else ""), flush=True)
        if got and undated == len(got) and sample:
            print(f"    no date was found in this section; beside its first document the page says: {sample[:160]!r}", flush=True)
    print(f"{site['agency']}: {len(items)} items read from {len([w for w in wanted if w[1]])} sections of {host}; {failed} sections failed", flush=True)
    return items, (failed > 0 and not items) or not sections


def collect_gov(session, site, full, known=()):
    base, items, seen_in, failed = site["base"], [], {}, 0
    try:
        home = get(session, base + "/").text
    except Exception as exc:                                    # noqa: BLE001
        print(f"{site['agency']}: the site could not be reached ({str(exc)[:80]})")
        return [], True
    slugs = sorted(set(re.findall(r"/category/([^/\"'?#\s]+)", home)))
    # A discovered category is named as the site's own menu names it; a bare number is not a name.
    shown = {}
    for url, label in anchors(home, base + "/"):
        m = re.search(r"/category/([^/\"'?#\s]+)", url)
        if m and label and len(label) < 80:
            shown.setdefault(m.group(1), label)
    pretty = lambda sl: shown.get(sl) or (re.sub(r"[-_]+", " ", unquote(sl)).strip().capitalize() if not sl.isdigit() else "Publication")   # noqa: E731
    if site.get("classify"):
        categories = [(sl, site["classify"](sl, shown.get(sl, "")), pretty(sl)) for sl in slugs]
        left = [pretty(sl) for sl, group, _ in categories if not group]
        categories = [c for c in categories if c[1]]
        if left:
            print(f"  {site['agency']} {urlsplit(base).netloc}: categories left out: {'; '.join(left)[:400]}")
        if not categories and LISTED_ITEM.search(unquote(home)) or not categories and re.search(r"""href=["'][^"']*/list/""", home):
            return collect_listed(session, site, home, full, known)
        if not categories:
            title = text_of((re.search(r"<title[^>]*>(.*?)</title>", home, re.S | re.I) or [0, ""])[1])[:80]
            offers = list(dict.fromkeys(f"{label[:40]} -> {urlsplit(url).path[:60]}" for url, label in anchors(home, base + "/")
                                        if label and urlsplit(url).netloc.endswith(urlsplit(base).netloc) and PROVINCE_KINDS[-1][1].search(label + " " + url)
                                        or label and urlsplit(url).netloc.endswith(urlsplit(base).netloc) and any(k[1].search(label) for k in PROVINCE_KINDS[:3])))
            print(f"  {site['agency']} {urlsplit(base).netloc}: no category pages of the kind this collector reads. Page title: {title}. Its menu offers: {' | '.join(offers[:14])}")
            return [], True
    else:
        categories = site.get("categories") or [(sl, site["discover"], pretty(sl)) for sl in slugs
                                                if not re.search(site.get("skip", "$^"), unquote(sl) + " " + shown.get(sl, ""), re.I)]
    for pattern, group, label in categories:
        matches = [s for s in slugs if s.startswith(pattern[:-1])] if pattern.endswith("*") else [pattern]
        for slug in matches:
            count = len(items)
            for page_no in range(1, 26 if full or label not in known else 3):      # a category new to the index is read to its end
                if out_of_time():
                    break
                try:
                    time.sleep(PAUSE)
                    page = get(session, f"{base}/category/{slug}/?page={page_no}").text
                except Exception:                               # noqa: BLE001
                    failed += page_no == 1
                    break
                rows = listing(page, base)
                fresh = 0
                for url, title, when, file_url in rows:
                    key = (slug, url)
                    if not title or key in seen_in or re.search(site.get("drop", "$^"), title, re.I):
                        continue
                    seen_in[key] = True
                    fresh += 1
                    bs, approx = bs_date(when)
                    item = {"t": title, "d": approx or "", "u": clean_url(url), "a": site["agency"], "g": group, "c": label}
                    if bs:
                        item["b"] = bs
                    if file_url:
                        item["f"] = clean_url(file_url)
                    extra = keywords(title)
                    if extra:
                        item["k"] = extra
                    items.append(item)
                if not fresh or f"page={page_no + 1}" not in page:
                    break
            print(f"  {site['agency']} {unquote(slug)[:40]} [{group}]: {len(items) - count} items", flush=True)
    if site.get("home"):
        # What the home page lists as latest and no category page carries (a report posted as a notice, say).
        group, label = site["home"]
        held = {it["u"] for it in items}
        for url, title, when, _ in listing_any(home, base):
            if clean_url(url) in held or not when or re.search(site.get("drop", "$^"), title, re.I):
                continue
            bs, approx = bs_date(when)
            item = {"t": title, "d": approx or "", "u": clean_url(url), "a": site["agency"], "g": group, "c": label}
            if bs:
                item["b"] = bs
            extra = keywords(title)
            if extra:
                item["k"] = extra
            items.append(item)
    # A block of links that the site repeats on every category page is not part of any category.
    counts = {}
    for it in items:
        counts[it["u"]] = counts.get(it["u"], 0) + 1
    repeated = {u for u, n in counts.items() if n >= 5}
    # A page listed under several categories is kept once, under the first: the specific categories are listed before the general ones.
    # A page that shows on every category page sits in the site's ticker of important notices; it is kept once too, from the
    # listing that gives its date (the ticker gives none), and under the last such category, which is the general one.
    once, ticker = {}, {}
    for it in items:
        if it["u"] not in repeated:
            once.setdefault(it["u"], it)
        elif it.get("b"):
            ticker[it["u"]] = it
    items = list(once.values()) + list(ticker.values())
    print(f"{site['agency']}: {len(items)} items read from {len(categories)} categories; {failed} categories failed", flush=True)
    return items, not categories or failed > len(categories) / 2 or out_of_time()


# --------------------------------------------------------------------------- World Bank, IMF and ADB
WB_API = "https://search.worldbank.org/api/v3/wds"
WB_PROJECT_KEEP = re.compile(r"Appraisal Document|Program Document|Implementation Completion|Project Paper|Information Document|Country Partnership|Country Assistance|"
                             r"Systematic Country Diagnostic|Country Engagement|Performance and Learning Review", re.I)
CROSSREF = "https://api.crossref.org/works"
MONTH_NO = {m: n for n, m in enumerate(["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"], start=1)}


def collect_worldbank(session, full):
    """Documents the World Bank files under Nepal: its reports and research, and the main documents of its projects."""
    items, offset, total = [], 0, None
    while (total is None or offset < total) and (full or offset < 300) and not out_of_time():
        try:
            time.sleep(PAUSE)
            r = session.get(WB_API, params={"format": "json", "countrycode_exact": "NP", "rows": 100, "os": offset, "srt": "docdt", "order": "desc",
                                            "fl": "display_title,docdt,url,pdfurl,docty,majdocty,lang"}, timeout=(15, 90))
            r.raise_for_status()
            body = r.json()
        except Exception as exc:                                # noqa: BLE001
            print(f"World Bank: stopped at {offset} ({str(exc)[:80]})")
            return items, True
        total = int(body.get("total", 0))
        docs = [d for d in (body.get("documents") or {}).values() if isinstance(d, dict) and d.get("display_title")]
        if not docs:
            break
        for d in docs:
            major, kind = d.get("majdocty", ""), d.get("docty", "")
            research = bool(re.search(r"Publications|Economic|Sector Work|Country Focus", major))
            if not research and not (re.search("Project", major) and WB_PROJECT_KEEP.search(kind)):
                continue
            title = re.sub(r"\s+", " ", d["display_title"]).strip()
            item = {"t": title, "d": str(d.get("docdt", ""))[:10], "u": str(d.get("url", "")).replace("http://", "https://"), "a": "WB",
                    "g": "wb_reports" if research else "wb_projects", "c": kind or major}
            if d.get("pdfurl"):
                item["f"] = d["pdfurl"]
            if item["u"]:
                items.append(item)
        offset += 100
    print(f"World Bank: {len(items)} documents kept of {offset if total is None else min(offset, total)} read ({total} filed under Nepal)", flush=True)
    return items, False


def collect_crossref(session, prefix, agency, group):
    """Publications with Nepal in the title, from the DOI register (Crossref) of a publisher: 10.5089 is the IMF, 10.22617 is ADB."""
    items, cursor = [], "*"
    for _ in range(12):
        time.sleep(PAUSE)
        r = session.get(CROSSREF, params={"query.title": "Nepal", "filter": f"prefix:{prefix}", "rows": 200, "cursor": cursor,
                                          "select": "DOI,title,subtitle,issued,container-title,type"}, timeout=(15, 90),
                        headers={"User-Agent": "NepalMacroDashboard/1.0 (https://rohanbyanjankar.github.io/macro-dashboard/)"})
        r.raise_for_status()
        message = r.json().get("message", {})
        works = message.get("items", [])
        for w in works:
            title = re.sub(r"\s+", " ", " ".join(w.get("title") or [])).strip()
            sub = re.sub(r"\s+", " ", " ".join(w.get("subtitle") or [])).strip()
            if not re.search(r"\bNepal", f"{title} {sub}", re.I) or not w.get("DOI"):
                continue
            shown = f"{title}: {sub}" if sub and sub.lower() not in title.lower() else title
            parts = ((w.get("issued") or {}).get("date-parts") or [[None]])[0]
            when = f"{parts[0]:04d}-{(parts[1] if len(parts) > 1 else 1):02d}-{(parts[2] if len(parts) > 2 else 1):02d}" if parts and parts[0] else ""
            series = " ".join(w.get("container-title") or []) or str(w.get("type", "")).replace("-", " ").capitalize()
            part = w.get("type") == "component" or bool(re.search(r"\.a\d{3}$", w["DOI"]))      # a section of a report, registered on its own
            item = {"t": shown[:400], "d": when, "u": "https://doi.org/" + re.sub(r"\.a\d{3}$", "", w["DOI"]), "a": agency, "g": group,
                    "c": "Publications" if part else series or "Publication"}
            if when and len(parts) < 3:
                item["mo"] = 1                                  # dated to the month only
            if part:
                item["part"] = 1
            items.append(item)
        cursor = message.get("next-cursor")
        if not works or not cursor:
            break
    return items


def collect_imf(session):
    try:
        items = collect_crossref(session, "10.5089", "IMF", "imf")
    except Exception as exc:                                    # noqa: BLE001
        print(f"IMF: could not be read ({str(exc)[:100]})")
        return [], True
    # A report and its sections are registered separately (the section's number ends in .a001, .a002, ...): every report is kept,
    # and a section only where the report it belongs to is not itself in the list.
    whole_reports = {i["u"] for i in items if not i.get("part")}
    kept, orphans = [i for i in items if not i.get("part")], {}
    for i in items:
        if not i.get("part") or i["u"] in whole_reports:
            continue
        if re.match(r"(Statement by|Press Release|Informational Annex|Staff Report|Staff Statement|Debt Sustainability|Front Matter|Back Matter)", i["t"], re.I):
            continue
        orphans.setdefault(i["u"], i)
    items = [{k: v for k, v in i.items() if k != "part"} for i in kept + list(orphans.values())]
    print(f"IMF: {len(items)} publications with Nepal in the title", flush=True)
    return items, not items


THINKTANKS = Path("data/research/thinktank_publications.json")


def collect_thinktanks():
    """Publications of Nepal's think tanks, as scripts/collect_thinktanks.py read them from the institutes' own sites: (items, collections)."""
    if not THINKTANKS.exists():
        return [], {}
    try:
        data = json.loads(THINKTANKS.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        print(f"Think tanks: the list could not be read ({str(exc)[:80]})")
        return [], {}
    items, collections = [], {}
    for i in data.get("items", []):
        institute = data.get("institutes", {}).get(i.get("a"))
        if not institute or not i.get("t") or not i.get("u"):
            continue
        group = "tt_" + i["a"]
        collections[group] = (institute["short"], f"{institute['name']}: reports, papers and briefs")
        item = {"t": i["t"], "d": i.get("d", ""), "u": clean_url(i["u"]), "a": institute["short"], "g": group, "c": i.get("c") or "Publication"}
        if i.get("f"):
            item["f"] = clean_url(i["f"])
        items.append(item)
    print(f"Think tanks: {len(items)} publications of {len(collections)} institutes", flush=True)
    return items, collections


def collect_adb(session):
    """ADB: its publications with Nepal in the title (DOI register), the latest items on its Nepal page, and its publications feed."""
    items, sources = [], 0
    try:
        got = collect_crossref(session, "10.22617", "ADB", "adb")
        got = [{k: v for k, v in i.items() if k != "part"} for i in got if not i.get("part")]
        items += got
        sources += bool(got)
        print(f"  ADB register: {len(got)} publications", flush=True)
    except Exception as exc:                                    # noqa: BLE001
        print(f"  ADB register: not read ({str(exc)[:100]})")
    try:
        page = get(session, "https://www.adb.org/where-we-work/nepal/knowledge").text
        found = 0
        for m in re.finditer(r"""<a\s[^>]*href\s*=\s*["'](?:https://www\.adb\.org)?(/(publications|documents|news)/[a-z0-9][a-z0-9\-]+)["'][^>]*>(.*?)</a>""", page, re.S | re.I):
            title = text_of(m.group(3))
            if len(title) < 12:
                continue
            near = text_of(page[max(0, m.start() - 400):m.end() + 400])
            when = re.search(r"(?:(\d{1,2})\s+)?(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.?\s+(20\d\d)", near)
            day = f"{int(when.group(3)):04d}-{MONTH_NO[when.group(2).lower()]:02d}-{int(when.group(1) or 1):02d}" if when else ""
            kind = {"publications": "Publications", "documents": "Institutional documents", "news": "News releases"}[m.group(2).lower()]
            items.append({"t": title, "d": day, "u": "https://www.adb.org" + m.group(1), "a": "ADB", "g": "adb", "c": kind})
            found += 1
        sources += bool(found)
        print(f"  ADB Nepal page: {found} items", flush=True)
    except Exception as exc:                                    # noqa: BLE001
        print(f"  ADB Nepal page: not read ({str(exc)[:100]})")
    for feed, kind in (("https://feeds.feedburner.com/adb_publications", "Publications"), ("https://feeds.feedburner.com/adb_news", "News releases")):
        try:
            xml = get(session, feed).text
            found = 0
            for entry in re.findall(r"<item>(.*?)</item>", xml, re.S | re.I):
                title = text_of(html.unescape(re.sub(r"<!\[CDATA\[|\]\]>", "", (re.search(r"<title>(.*?)</title>", entry, re.S) or [None, ""])[1])))
                link = re.sub(r"<!\[CDATA\[|\]\]>", "", (re.search(r"<link>(.*?)</link>", entry, re.S) or [None, ""])[1]).strip()
                about = text_of(html.unescape(re.sub(r"<!\[CDATA\[|\]\]>", "", (re.search(r"<description>(.*?)</description>", entry, re.S) or [None, ""])[1])))
                if not link.startswith("http") or not re.search(r"\bNepal", f"{title} {about}", re.I):
                    continue
                when = re.search(r"<pubDate>\s*\w+,\s*(\d{1,2})\s+(\w{3})\w*\s+(\d{4})", entry)
                day = f"{int(when.group(3)):04d}-{MONTH_NO.get(when.group(2).lower(), 1):02d}-{int(when.group(1)):02d}" if when else ""
                items.append({"t": title, "d": day, "u": link.split("?")[0], "a": "ADB", "g": "adb", "c": kind})
                found += 1
            sources += 1
            print(f"  ADB feed ({kind.lower()}): {found} items about Nepal", flush=True)
        except Exception as exc:                                # noqa: BLE001
            print(f"  ADB feed ({kind.lower()}): not read ({str(exc)[:100]})")
    print(f"ADB: {len(items)} items from {sources} of 4 sources", flush=True)
    return items, not items


# Press releases and media releases are left out of the index, whichever office issued them and wherever it filed them.
# A press note is kept: NSO and the Ministry of Finance publish figures (quarterly GDP, the budget review) under that name.
PRESS_CATEGORY = re.compile(r"press\s*releases?|media\s*releases?|प्रे[सश]\s*विज्ञप्त|प्रेस\s*विमोचन", re.I)
PRESS_TITLE = re.compile(r"press[\s_-]*release|media[\s_-]*release|प्रे[सश]\s*विज्ञप्त|^\s*विज्ञप्त[िी]\s*$", re.I)


def is_press_release(item):
    if item.get("h") or item["a"] in ("IMF", "WB", "ADB"):      # added by hand, or a report whose title lists its press release as a part
        return False
    return bool(PRESS_CATEGORY.search(item.get("c") or "") or PRESS_TITLE.search(item.get("t") or ""))


def main():
    old = json.loads(OUT.read_text(encoding="utf-8")) if OUT.exists() else {"items": []}
    regroup = old.get("version") != VERSION
    full = bool(os.environ.get("LIBRARY_FULL")) or not OUT.exists() or datetime.now(timezone.utc).weekday() == 6
    previous = old.get("items", [])
    session = make_session()
    newest_nrb = max((i["d"] for i in previous if i["a"] == "NRB" and i.get("d")), default=None)
    since = None if full or regroup or not newest_nrb else (date.fromisoformat(newest_nrb) - timedelta(days=45)).isoformat()
    status, whole = {}, {}
    try:
        nrb, nrb_bad = collect_nrb(session, since)
    except Exception as exc:                                    # noqa: BLE001
        print(f"NRB: could not be read ({str(exc)[:120]})")
        nrb, nrb_bad = [], True
    status["NRB"], whole["NRB"] = not nrb_bad, since is None
    gov = []
    # The international agencies answer quickly; items are added to what is held (ADB's page and feeds give only the latest).
    wb_all = full or not any(i["a"] == "WB" for i in previous)
    for agency, read in (("WB", lambda: collect_worldbank(session, wb_all)), ("IMF", lambda: collect_imf(session)), ("ADB", lambda: collect_adb(session))):
        try:
            got, bad = read()
        except Exception as exc:                                # noqa: BLE001
            print(f"{agency}: could not be read ({str(exc)[:120]})")
            got, bad = [], True
        status[agency], whole[agency] = not bad, agency == "IMF"      # the IMF list is read whole each time and replaces the last
        gov += got
    # The think tanks' publications are kept in their own file, whole: what it holds replaces what was held here.
    tanks, tank_collections = collect_thinktanks()
    for group, (code, label) in tank_collections.items():
        GOV_GROUPS[group], GOV_AGENCY[group] = label, code
        status[code], whole[code] = True, True
    gov += tanks
    known = {i.get("c") for i in previous}
    def owner(i):
        """What an item is tracked under: its agency, or agency@website where an agency has several websites."""
        k = f"{i['a']}@{urlsplit(i['u']).netloc}"
        return k if k in site_keys else i["a"]
    provincial = province_sites(session)
    site_keys = {s["key"] for s in provincial} | {f"Koshi@moeap.koshi.gov.np"}
    for site in GOV_SITES + provincial:
        name = site.get("key") or (f"{site['agency']}@{urlsplit(site['base']).netloc}" if f"{site['agency']}@{urlsplit(site['base']).netloc}" in site_keys else site["agency"])
        everything = full or regroup or bool(site.get("again")) or not any(owner(i) == name for i in previous)
        if out_of_time():
            status[name], whole[name] = False, False
            print(f"{name}: left for the next run; the time allowed for one run ran out")
            continue
        got, bad = collect_gov(session, site, everything, known)
        status[name], whole[name] = not bad, everything
        gov += got

    # A source read in full and without trouble replaces what was held for it; otherwise new items are added to the old.
    merged = {}
    def key(i):
        return (i["a"], i["u"])
    fresh = nrb + gov
    replaced = {a for a in status if status[a] and whole[a] and any(owner(i) == a for i in fresh)}
    known = {key(i): i for i in previous}
    for i in previous:
        if owner(i) not in replaced:
            merged[key(i)] = i
    today = date.today().isoformat()
    had = {owner(i) for i in previous}                          # a website read for the first time brings old documents, not new ones
    first_read = {}
    if PROVINCE_SITES.exists():
        for state in json.loads(PROVINCE_SITES.read_text(encoding="utf-8")).values():
            if state.get("host") and state.get("found"):
                first_read[state["host"]] = (date.fromisoformat(state["found"]) + timedelta(days=1)).isoformat()
    for i in fresh:
        before = known.get(key(i))
        register = i["a"] in ("IMF", "ADB")                     # dated to the month only; an undated entry there is a section of an old report
        if (not i.get("d") and not register) or (register and i.get("d")):      # "new" from the day it is first seen
            if before and before.get("n"):
                i["n"] = before["n"]
            elif not before and owner(i) in had:
                i["n"] = today
        merged[key(i)] = i
    items = list(merged.values())
    for i in items:
        if i.get("n") and i["n"] <= first_read.get(urlsplit(i["u"]).netloc, ""):
            del i["n"]                                          # first seen while the website itself was new to the index
    # Documents added by hand: the approved list replaces what was held; if it cannot be read, what was held stays.
    added, read = collect_added()
    by_hand = {i["u"]: i for i in previous if i.get("h")}
    if read:
        items = [i for i in items if not i.get("h")]
        held = {i["u"] for i in items} | {i.get("f") for i in items}
        for i in added:
            if i["u"] in held:
                continue                                        # the collectors found it too
            if not i["d"]:
                i["n"] = by_hand.get(i["u"], {}).get("n") or today
            items.append(i)
        print(f"Added by hand: {len(added)} approved, {sum(1 for i in items if i.get('h'))} not found by the collectors")
    else:
        have = {i["u"] for i in items}
        items += [i for u, i in by_hand.items() if u not in have]
        if read is None:
            print("Added by hand: the administrator tables are not installed")
    # The research department re-posts provincial reports; keep one entry per title and collection, preferring the office's own.
    best = {}
    for n, i in enumerate(items):
        k = (i["a"], i["g"], re.sub(r"\W+", "", i["t"].translate(NEPALI_DIGITS)).lower()) if i["g"] == "activity" else n
        if i["a"] == "ADB":                                     # one publication can come from the register, the Nepal page and the feed
            k = ("ADB", re.sub(r"\W+", "", i["t"]).lower())
            cur = best.get(k)
            if cur is None or ("doi.org" in cur["u"] and "doi.org" not in i["u"]) or (not cur.get("d") and i.get("d")):
                best[k] = (i | {"d": i.get("d") or cur.get("d", "")}) if cur else i
            continue
        cur = best.get(k)
        if cur is None or (("/red/" in cur["u"]) and "/red/" not in i["u"]) or (("/red/" in cur["u"]) == ("/red/" in i["u"]) and i.get("d", "") > cur.get("d", "")):
            best[k] = i
    items = sorted(best.values(), key=lambda i: (i.get("d") or "", i["t"]), reverse=True)
    kept = [i for i in items if not is_press_release(i)]
    if len(kept) != len(items):
        print(f"Press and media releases left out: {len(items) - len(kept)}")
    items = kept

    # English names for titles and category names in Nepali.
    cache = load_cache()
    named = machine = 0
    for i in items:
        given = i.get("e") if i.get("h") and not i.get("m") else None      # an English name typed by the person who added it
        i.pop("e", None), i.pop("m", None), i.pop("ce", None)
        english, by_machine = (given, False) if given else english_name(i["t"], cache)
        if english:
            i["e"] = english
            named += 1
            if by_machine:
                i["m"] = 1
                machine += 1
        category, _ = english_name(i.get("c", ""), cache)
        if category:
            i["ce"] = category
    waiting = needs_translation([i["t"] for i in items] + [i.get("c", "") for i in items], cache)

    labels = {k: label for k, label, _ in NRB_GROUPS} | GOV_GROUPS | {"added_" + a.lower(): "Other documents, added by the Observatory's team" for a in AGENCY_CODES + ("Other",)}
    added_agency = {i["g"]: i["a"] for i in items if i.get("h")}
    order = [k for k, _, _ in NRB_GROUPS] + list(GOV_GROUPS)
    order += sorted({i["g"] for i in items} - set(order))
    groups = [{"key": k, "label": labels.get(k, k), "agency": "NRB" if k in dict((g[0], 1) for g in NRB_GROUPS) else added_agency.get(k) or GOV_AGENCY.get(k, "MoF"),
               "count": sum(1 for i in items if i["g"] == k)} for k in order]
    payload = {"generated_utc": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"), "read": status, "full": full,
               "version": VERSION if (status.get("NRB") and whole.get("NRB")) or not regroup else old.get("version"),
               "note": "t title, e English name of a Nepali title (m: by machine translation), d date (approximate for the ministries and offices, whose dates are in Bikram Sambat: b), "
                       "n day an undated item was first seen, u page, f file, s file size in bytes, a agency, g collection, c category (ce in English), o NRB office or department, k added search words, h added by hand",
               "groups": [g for g in groups if g["count"]], "items": items}
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    write_recent(payload)
    print(f"Library: {len(items)} publications in {len(payload['groups'])} collections ({'full' if full else 'update'}); {OUT.stat().st_size:,} bytes")
    for g in payload["groups"]:
        print(f"  {g['agency']:4} {g['count']:5}  {g['label']}")
    print(f"English names: {named} titles in Nepali named ({machine} by machine translation); {len(waiting)} wait for a translation")
    if os.environ.get("GITHUB_OUTPUT"):
        with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as f:
            f.write(f"waiting={len(waiting)}\n")
    if os.environ.get("GITHUB_STEP_SUMMARY"):
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8") as f:
            f.write(f"### Publications index\n\n{len(items)} publications; sources read: {', '.join(k for k, v in status.items() if v) or 'none'}; "
                    f"{len(waiting)} titles wait for an English name\n")


if __name__ == "__main__":
    main()
