# Libraries kept with the site (for NEO Blog)

Copied from their npm packages so that the page asks no other website for code:

- markdown-it (MIT): turns Markdown into HTML. `markdown-it.min.js`
- markdown-it-footnote (MIT): footnotes. `markdown-it-footnote.min.js`
- DOMPurify (Apache-2.0 or MPL-2.0): removes anything unsafe from that HTML before it is shown. `purify.min.js`
- KaTeX (MIT): draws equations. `katex/` (its fonts as .woff2 only)

To bring them up to date, install the packages with npm and copy the same files from each package's `dist` folder.
