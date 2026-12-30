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

## SCImago quartiles

Each article also carries `q`, the best quartile (Q1 to Q4) of its journal in SCImago Journal Rank, which is built on
Scopus data. `scripts/build_articles.py` asks scimagojr.com for its journal table once a run and matches journals by ISSN
(through the article's own ISSN and the ABDC list), then by title. `sjr.json` keeps the quartile of every journal in the
list, with the year of the ranking, so the quartiles stay when the site cannot be read.

scimagojr.com answers GitHub's servers with "403 Forbidden", so the table has to be downloaded by hand once a year: on
the site's Journal Rankings page press "Download data", then run

    python scripts/build_articles.py --quartiles-from scimagojr.csv

and commit `data/articles/sjr.json`. Only the quartiles of the journals in the list are stored, not SCImago's table. The
next run of the articles update puts them on the articles.
