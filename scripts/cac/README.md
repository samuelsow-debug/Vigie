# Checking an airport diagram against NAV CANADA's taxi chart

Working tools behind the corrections of 1.58 (`shared/admFix.ts`, `data/admfix.sealed.json`). They read the taxiway
names off the *Canadian Airport Charts* (NAV CANADA, free download, a new edition every 56 days) and compare them
with the names in the OpenStreetMap extract the app draws.

The charts carry their taxiway names as drawn outlines, not as text, so the pages are rendered and read:

1. `words.py <page>` renders a page (600 dpi) and reads every isolated word (tesseract).
2. `labels.py <ICAO> <page>` keeps the words that stand alone and, when the page has a graticule, places them on the
   ground. `/tmp/cac/<ICAO>.osm.json` is the app's public `/adm2/<ICAO>.json`.
3. `clus.py build` puts every distinct letter shape on a sheet; the shapes are named **by eye**, one token per
   shape. `clus.py extra <ICAO>` gives a second sheet with the shapes of one airport the first sheet lacks.
4. `read.py tokens.txt …` names every word from the shapes and lists, per airport, the names on the chart only and
   on the map only.

What to know before trusting the result:

- Names stand **beside** the pavement, some at the end of a leader line: a position says roughly where a name is,
  not which pavement carries it. A correction is written by hand, looking at the chart.
- Names touching a line of the drawing are not read (about one in six at Montréal). "On the map only" is therefore
  not proof that a name is gone; "on the chart only" is reliable.
- Pages are found with a text search of the publication (chart identifiers such as `CYUL-GM-1B` are text).
- Needs `poppler-utils`, `tesseract-ocr`, `numpy`, `scipy`, `pillow`. Everything is written to `/tmp/cac`.

The chart readings and the corrections made from them are NAV CANADA chart data: they stay out of this repository
in clear. Seal the corrections with `scripts/data-crypt.mjs` (see `data/admfix.sealed.json`).
