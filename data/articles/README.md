# Journal articles on Nepal

`articles.json` lists journal articles that name Nepal in the title ("Nepal", "Nepal's", "Nepalese", "Nepali" or "Kathmandu"), published in a journal on the Journal Quality List of
the Australian Business Deans Council (ABDC). `summary.json` is a small file with the totals for the home page.
Both are rebuilt by `scripts/build_articles.py` (workflow "Build the list of journal articles"): newly registered
articles are added every day, and everything is read again on Saturdays.

- Articles, authors and journals: Crossref, the register of DOIs.
- Authors' institutions, open access status, free copies and citations: OpenAlex. No key is needed for the volume used;
  a repository secret `OPENALEX_API_KEY` is used if it exists.
- Journal ratings: the ABDC's own Excel file, downloaded from abdc.edu.au on each run and matched by ISSN. The file is
  not stored here; only the rating of the journals that carry these articles is written out. The ABDC's published list
  is the authoritative one, and this site is not affiliated with the ABDC.

A study of Nepal whose title does not name the country is not found by this method.
