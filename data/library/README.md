# Publications index

`library.json` is written by `scripts/build_library.py`, which `.github/workflows/library.yml` runs every day (new posts) and in full on Sundays. Do not edit it by hand.

- **Nepal Rastra Bank**: posts in the categories listed at the top of the script (monetary policy, macroeconomic situation, economic activities study, reports, banking statistics, directives and circulars, acts and rules, research, speeches and news, government securities), from the index of posts on nrb.org.np. Each entry links the page and, where NRB attached one, the file.
- **Left out on purpose**: press releases and media releases of every office, by the name of their category or of the document itself (`is_press_release` in the script). Press notes stay, because NSO and the ministry publish figures under that name.
- **Ministry of Finance**: the listing pages of its publication categories (budget speech, economic survey, red book, white book, yellow book, bulletins, reports, acts and procedures, statements of the Finance Minister). The ministry dates its pages in Bikram Sambat; the Gregorian date kept for sorting is approximate to within a couple of days.

- **National Statistics Office**: every publication category linked from its home page, read the same way as the ministry's.

To add a collection, add the category's address name to `NRB_GROUPS` or `GOV_SITES` in the script; the next run picks it up.

## National Planning Commission

Periodic plans, the medium-term expenditure framework, annual reports, evaluation reports, the Bikas journal, bulletins,
guidelines and decisions are read from npc.gov.np, which runs the same website system as the Ministry of Finance.

## English names

A title in Nepali gets an English name, shown beneath it and searched with it (`e` in the index).

- `scripts/title_english.py` names the titles that recur (budget speech, finance act, NRB circulars, economic activities
  study reports, bulletins) by rule.
- `scripts/translate_titles.py` translates the rest with Meta's NLLB-200 model (`facebook/nllb-200-distilled-600M`,
  licence CC-BY-NC 4.0, non-commercial use). The model runs inside the workflow, in a job that can only read the
  repository; a second job checks the result and saves it to `titles_en.json`. Items named this way carry `m: 1` and the
  page marks them "machine translation". A translation is kept only if it has the same numbers as the Nepali title.

## New publications

`recent.json` holds the publications of the last 35 days for the home page. The page marks an item "New" for 15 days
from its date (or, for an undated item, from the day it was first seen: `n`).

## World Bank, IMF and Asian Development Bank

- **World Bank**: its Documents and Reports service, filtered to Nepal. Reports and research are kept, and of the project
  documents only the main ones (appraisal and programme documents, completion reports, country strategies).
- **IMF**: its publications with Nepal in the title, from the DOI register (Crossref, prefix 10.5089): country reports,
  selected issues, technical assistance reports and working papers. Dates are to the month.
- **ADB**: its publications with Nepal in the title from the same register (prefix 10.22617), the latest items on its
  Nepal page, and its publication and news feeds.

## Provinces

The index also holds the documents of each province's economic ministry and planning commission: budget
documents, plans and policy and programme, economic surveys and reports, acts and procedures, and notices. The
collector tries the usual addresses of each office and remembers the one that answers in `province_sites.json`.
Three kinds of website are read: the government system that the Ministry of Finance and NPC also use
(`/category/<name>/` pages), and two others that list documents under `/list/<kind>` or under `/notices`,
`/budgets` and `/publications`. A category is filed by the words of the site's own menu (`province_category` in
`scripts/build_library.py`); tenders, staff pages, galleries and proactive-disclosure pages are left out. Koshi's
ministry is listed by hand with English category names. When a site is added, its documents are not marked
"New": only what appears after its first reading is.
