# Publications index

`library.json` is written by `scripts/build_library.py`, which `.github/workflows/library.yml` runs every day (new posts) and in full on Sundays. Do not edit it by hand.

- **Nepal Rastra Bank**: posts in the categories listed at the top of the script (monetary policy, macroeconomic situation, economic activities study, reports, banking statistics, directives and circulars, acts and rules, research, speeches and news, government securities), from the index of posts on nrb.org.np. Each entry links the page and, where NRB attached one, the file.
- **Ministry of Finance**: the listing pages of its publication categories (budget speech, economic survey, red book, white book, yellow book, bulletins, reports, acts and procedures, statements and press releases). The ministry dates its pages in Bikram Sambat; the Gregorian date kept for sorting is approximate to within a couple of days.

- **National Statistics Office**: every publication category linked from its home page, read the same way as the ministry's.

To add a collection, add the category's address name to `NRB_GROUPS` or `GOV_SITES` in the script; the next run picks it up.
