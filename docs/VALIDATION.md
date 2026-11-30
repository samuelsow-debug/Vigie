# Validation report — Vigie 1.5.0 (2026-11-30)

Two kinds of evidence are kept apart below. **Live**: checked against real upstream responses today. **Simulated**: automated tests on parsers, server logic and UI that use fixtures or a mocked network.

## 1. Live verification (real upstream responses, 2026-11-30 ~0100Z)

Checked from my research tools, **not yet from the deployed app server**.

| What | Result |
|---|---|
| NOAA AWC `api/data/metar` (JSON) | Responded; fields verified (`icaoId`, `obsTime` epoch s, `reportTime`, `rawOb`, `altim` hPa…). Real METAR/SPECI captured for CYUL, CYYZ, CYVR, CYYT, CYLW. |
| NOAA AWC `api/data/taf` (JSON) | Responded; `rawTAF`, `issueTime`, `validTimeFrom/To`, `fcsts` structure verified; real TAF headers captured for the four hubs. |
| CFPS `weather/api/alpha` — `metar` (`metar_choice=3`), `taf`, `notam` | Responded without login. `{meta,data[]}` verified; NOTAM `text` is a JSON string `{raw, english, french}`; `startValidity` is the **issue** time (B) is in the raw text); one site and one product per request. Real NOTAMs captured: E7504/26 (runway closure with D) schedule), S0920/26 (RSC, NOTAMR), E7441/26, H6790/26 (FIR, `EST`). |
| ARINC Web D-ATIS (your session) | Plain-text bulletins retrieved for **CYEG, CYYZ, CYOW**; all three are unit-test inputs and parse correctly (including the line-wrapped `LDG AND / DEP RWY 02 AND 30` and `LDG RWY 06R AND 05 DEP RWY 05`). |
| ECCC Datamart `today/citypage_weather/{PROV}/{HH}/` | Directory listing and file naming verified; XML structure (forecastGroup, hourlyForecastGroup, winds, precipitation, warnings) verified on the Toronto file. |
| ECCC GeoMet WMS | `RADAR_1KM_RRAI`: 3 h at 6 min, North American composite incl. US radars, EPSG:3857 ✓. `HRDPS.CONTINENTAL_PN` ✓. `HRDPS.CONTINENTAL_RT` exists but its time dimension ended 2026-11-27 when checked, so the app uses the first layer that has future steps and labels it. |
| FAA `Boundary_Airspace` FeatureServer | Schema verified (GeoJSON supported). TYPE_CODE values not sampled. |
| FAA `IFR_High`, `IFR_AreaLow` tile services; NOAA WPC `natl_fcst_wx_chart` | Services exist; fronts layers 2/14/26 identified. Individual tiles/exports not fetched. |
| FAA AADC `fly.faa.gov/aadc/api/airports` and `/{ICAO}` (2026-11-30 ~0325Z) | List: 160 airports incl. 11 Canadian (CYEG, CYHU, CYHZ, CYLW, CYOW, CYQB, CYTZ, CYUL, CYVR, CYYC, CYYZ). CYYZ: keys `name, totalFlightCount, cancelledFlightCount, dateTime (DDHHMM UTC), month, day, year, defaultAarRate, control, rates[16], fixes, timeBuckets[]`; 64 buckets of 15 min (0200Z–1745Z); STATUS counts (Past Dept Time, Departing, EDCT Issued, Irregular, Flight Active, Arrived), CENTER and FIX counts; flight records with A/E/P/S/L-prefixed times. |
| FAA NMS `datanat/nat.json` (2026-11-30 ~0435Z, from a Vercel sandbox in iad1) | 5 records: CZQX1130/26 parts 1–3 (eastbound T–Z, 0100–0800Z, TMI 334, PBCS T–X) and EGGX1130/26 parts 1–2 (westbound A–E, 1130–1900Z). Fields `icao_id, notam_number_formatted, last_updated (DDHHMM), start/end_datetime, part_no, transaction_type NAT_TRACK, condition_message`. The full text is the unit-test fixture `tests/fixtures/nat-feed.ts`. Seen on 2026-11-23 holding only a stale set. |
| `api/tracks.js` as deployed (commit 61a2db2), run in a Vercel sandbox in iad1 against the live feed, 2026-11-30 0455Z | HTTP 200; CZQX1130/26 3/3 parts, T–Z eastbound (T–X PBCS), 0100–0800Z, TMI 334; EGGX1130/26 2/2 parts, A–E westbound, 1130–1900Z; not stale. |
| FAA AADC flight records (2026-11-30 ~1130Z, CYYZ and CYUL, from a Vercel sandbox) | Keys `acid, type, origin, etd, destination, eta, ete, departureCenter, majorAirline`. Canadian origins carry their ACC (CYYZ: CZU 44, CZE 23, CZM 19, CZV 18, CZW 16, CZY 15, CZQ 7); US origins are FAA 3-letter ids with their ARTCC. In all 64 CYYZ buckets the flight count equals the status total, and eta A → Arrived, etd A or E → Flight Active, other etd prefixes (P, L, S, T) → Departing / Past Dept Time. |
| GDP model on live AADC (commit 636bed8, `scripts/live-gdp-check.ts` in a Vercel sandbox, 2026-11-30 ~1130Z) | CYUL, CYYZ, CYYC, CYVR each modelled for 1200–1459Z at AAR − 8 with their Tier 1/Tier 2 scopes: results produced for all four (e.g. CYYZ 54 arrivals in the window, 18 controlled, 30 airborne and 6 out of scope exempt, average 77 min, 10 past the end; CYVR 18 controlled, average 31 min). No airborne-status mismatch against the FAA counts at any of the four airports. Departure centres seen also include non-Canadian, non-US regions (ZEU, ZMX, ZSA…), which ALL correctly leaves out. |
| PACOTS | No public source found: FAA NMS-API (credentials on request) or DoD DAIP only. Not integrated; paste supported. |
| NAV CANADA AeroView | Sign-in SPA; no documented interface → not integrated. |
| atis.guru | Bulletins are not in server-rendered HTML (client-side Blazor) → no extraction possible server-side. |
| Time zones | Runtime tz database 2026e confirms permanent daylight time from 2026-11-01 in B.C. (UTC−7), Alberta (UTC−6) and Manitoba (UTC−5); confirmed against official/press sources. |

**Not verified live:** the deployed functions reaching these hosts (Vercel IPs, rate limits, CORS-free server fetch), base-map/radar/chart tiles rendering in a browser, ARINC session lifetime.

### ARINC audit — CYVR showing runways 35L/35R (reported 2026-11-30)

**Cause.** Several ARINC requests for different airports were made at the same time on the same session. ARINC answered one of them with another station's bulletin (CYYC's), and the parser did not check the station named inside the bulletin. CYVR has no runway 35.

**Fixes.**
1. ARINC requests are made **one at a time** per session (other sources stay parallel).
2. Every bulletin's **own header station** is read (`CYVR ARR ATIS …` / `INFORM CYVR ATC …`). A bulletin for another station is **discarded**, with a note in *ATIS & details*.
3. Runways are checked against the airport's runway database. An unknown runway is underlined in red and the card is flagged **CHECK DATA**.
4. `PRI` / `SRY` and `IFR` / `VFR` runway qualifiers are now parsed as qualifiers, not runways, and kept for display.

**Audit set.** 11 real ARINC bulletins (2026-11-30 ~0200Z) for every monitored airport are unit-test inputs, each with expected arrival/departure runways and qualifiers. For example, CYVR K → ARR 26R (PRI), 26L (SRY), DEP 26L; CYUL U → ARR 24R, 24L, DEP 24L, 24R with IFR/VFR qualifiers; CYYC H → ARR 35L, DEP 35R; CYYT X → ARR 10, DEP 34; CYQM Y → 24 and 29 for both. A cross-station test (a CYYC bulletin returned for CYVR) confirms the discard.

### First live run checklist (after deployment)
1. Open `/api/health`: ATIS sources configured as expected; no warnings (or set `VIGIE_PASSCODE`).
2. Open `/api/wx?ids=CYUL,CYYZ`: both `awc-metar` and `cfps-wx` `ok:true`; METAR time within the last hour.
3. Open `/api/notam?ids=CYUL`: `perSite.CYUL.ok:true`, `parseErrors` empty.
4. Open `/api/atis?ids=CYYZ&src=arinc`: one ARR bulletin with a letter and broadcast time.
5. Map: tick *Radar — observed*; slider shows an Observed segment ending within ~10 min of now.
6. Settings → turn **Demonstration data** off (it is off by default) and confirm no striped banner is shown.

## 2. Simulated tests (automated)

### Unit and server tests — `npm test` → **122 passed**
| Area | Cases |
|---|---|
| METAR | real samples; SCT/FEW never a ceiling; multiple BKN; VV ceiling; fractions `1 1/2SM`, `M1/4SM`; calm; `VRB`; `dddVddd`; month-boundary day resolution; tokens that drive the category are flagged. |
| TAF | validity across month end; BASE/FM/BECMG/TEMPO/PROB30/PROB40 TEMPO separated; BECMG as a transition that merges only stated elements; TEMPO/PROB never enter the prevailing timeline; nothing returned outside validity. |
| NOTAM | real CFPS NOTAMs; recurrence (`DEC 01-04 08-09 0500-1100`, `DLY 2300-0500` across midnight, `MON-FRI`, spanning dates, comma lists keeping month); unparseable `SR-SS` flagged and shown in full; PERM; EST; NOTAMR replacement, NOTAMC cancellation, expiry; RSC extraction; navaid subjects. |
| ATIS | arrival vs combined; `LDG AND DEP RWY 23 AND 24R`; departures only when stated; phonetic letters / `WEATHER AT 0000 ZULU`; approach-only inference flagged; CAT II/III explicit / negative / not inferred from fog; selection by broadcast time over retrieval time; arrival preferred over newer combined; stale handling; config signature; **11 real ARINC bulletins (audit)**; PRI/SRY and IFR/VFR qualifiers; header-station mismatch. |
| Wind | side/head/cross; gusts; **true vs magnetic identical components**; tailwind; VRB, sector worst case, calm, missing geometry. |
| Time | UTC vs local (EST, NST −3:30, Alberta permanent −6); DST day starts; **override path for devices with outdated tz data**. |
| Server (mocked network, live-verified shapes) | AWC+CFPS merge by observation time; per-source failure with other source still serving; last good copy keeps original retrieval time; expired NOTAM dropped; CFPS issue time vs B) start; ARINC session never echoed, licensed data `private, no-store`; **ARINC requests serialised (max 1 in flight)**; **cross-station bulletin discarded**; RSC from a nearby aerodrome not attributed to the monitored one; expired ARINC session reported; ECCC latest-file selection and parsing; passcode gate (401, HttpOnly cookie, no shared cache). |
| FAA AADC | identity, DDHHMM update time, control, AAR; 15-min buckets to UTC with FSM status mapping (Departing → Departing (No CTD), Past Dept Time → Departing (Past EDT), EDCT Issued → Departing (EDCT Issued), Irregular kept apart); 30-minute bins; fixes carried per period for the AFIX tab; hourly rates aligned to the first bucket; month and year roll-over; malformed response rejected; hourly/15-min periods (AAR/4); time-frame analysis (demand, capacity, peak, hours over, excess, carry-over queue, firmness, fixes); a user-entered rate replaces the FAA AAR; endpoint coverage/not-covered and per-airport upstream failure. |
| Map imports | plain KML; KMZ holding several KML (one folder each); single-KML KMZ keeps its name; ZIP with folders, nested KMZ and nested ZIP, macOS junk and other files ignored; archive or KML recognised by content when the extension is wrong; unusable files reported; FIR read from codes anywhere and city names in file/folder names only; FIR polygons taken from FAA boundary data (FIR type only); point-in-polygon and representative points. |
| Oceanic tracks | coordinate forms 48/50, 4730/50 (half degree), 46N050W, 4630N05030W, 40N160E, ARINC 5720N / 57N20; the live NAT message: parts joined in order, 7 + 5 tracks, entry/exit fixes kept apart from drawn points, levels by direction, NAR, EUR RTS, PBCS list from remarks (none for Shanwick), TMI, validity from the feed, DDHHMM update time; in force / next / expired; a missing part flagged; non-array feed rejected; pasted NAT with year resolved; a constructed TDM-style Pacific message (levels before the route, wrapped route line, RTS lines ignored, continuous across 180°, named fix between coordinates reported); text without coordinates gives no track; endpoint with parsed sets and PACOTS "no public feed", stale last copy when the feed fails. |
| GDP model | scope: centres, origin airports (Canadian ICAO; US ICAO also matches the FAA 3-letter id), ALL = 7 ACCs + 20 ARTCCs, unknown codes reported; flight state from prefixes (E departure = airborne); ration by ETA with exempt flights using capacity first — hand-checked slots 1230/1245/1300, delays 30/45/60, total 135, average 45 → High, EDCT = ETD + delay, one flight past the end; pop-up slots held back evenly; hourly program rates; flights before the start untouched; warnings for a program already in effect, a window past the data, scope codes with no traffic, no pop-up allowance; chart periods with controlled flights at their slot; impact table on the rounded average; tiers accepted as pairs or objects, bad input rejected; `/api/tiers` not configured / served `private, no-store` / malformed variable reported / 401 without the passcode. |
| EN/FR | every literal UI key exists; both languages filled; placeholders match; dynamic families (categories, attention codes, alert kinds, windows, periods, views, ATIS sources) complete. |

### Browser tests — demo fixtures, headless Chrome (1.0 interface)
`e2e/screens.py` → **17/17**: no horizontal page overflow at desktop 1440×900 (dark, light, FR/local, compact runways, demand dark/light), iPad portrait 1024×1366 (runways, demand), iPad landscape 1366×1024, phone 390×844 (runways, weather, demand); no page errors (map tile requests are blocked in the sandbox and excluded).

`e2e/interact.py` → **68/68**:
- Runway cards: large arrival/departure runways; *ATIS & details* shows the original bulletin and the selection reason; departures are not invented when the bulletin does not state them (CYYC). CAT II/III badge only where explicitly reported. Stale ATIS orange, current green.
- Crosswind bar: one tap opens the runway graphic and table inline; tapping a runway selects it in both; tailwind shown in the summary and the table; **switching true/magnetic changes headings only, the components stay identical**; tapping again collapses it.
- NOTAM band opens the original NOTAM with validity; closure end reads "reopening not confirmed"; French text available. **Timeline: 0 DOM mutations while scrolling horizontally.** Filter hiding is announced. **Runways and NOTAM panels have independent full-screen.**
- A pasted bulletin with a newer broadcast time wins → a configuration-change banner and the bell counter appear → Acknowledge clears them.
- Monitoring scope: unticking pauses an airport (card removed, saved), re-ticking resumes it; **mouse drag on the side menu reorders and persists**, and card order follows; **touch-and-hold drag reorders on an iPad; a quick swipe does not**.
- Weather: METAR decoded in plain language (weather, visibility, ceiling); cloud bases top-down with the BKN layer marked as the ceiling and OVC above; category-driving groups highlighted in the original METAR.
- TAF: prevailing and TEMPO listed separately at the current time; a TEMPO selection is dashed and labelled temporary; +1 h moves the cursor and updates the elements in force; **the cursor cannot pass the TAF end** (never extended).
- FR: no untranslated keys and no English UI labels in any of the four sections.
- **Contrast ≥ 4.5:1** for body, secondary text, eyebrows, side-menu text, category badges, selected states, stale and warning text, in dark and light themes.
- **NOTAM timeline (1.1)**: one prominent header per airport with code, city and counts; the **Go to** chip brings that airport into view; clicking a header collapses its rows (remembered) and clicking again expands it.
- **Runways (1.1)**: the Needs-attention strip lists the flagged airports; **Compact** shows one line per airport with the crosswind in the row, opening the same runway graphic.
- **Weather cards (1.1)**: three tiles (wind, visibility, ceiling) with the category-driving tiles tinted; the TAF next-6-h line shows the temporary IFR at CYYC.
- **Demand & capacity — FSM display (1.2)**: computed colours are FSM's (Arrived black, Flight Active red, Departing (No CTD) light green, AAR white, current time orange); FSM-style title and AAR/demand per hour above the bars; AFIX tab colours by arrival fix; your rate draws as a dashed white line; 30-minute bins available.
- **Demand & capacity**: key **4** opens it; one mini chart per covered airport and the uncovered airports named; hourly stacked bars with the AAR line; analysis lists busiest hour and hours above the rate; changing the time frame recomputes it; entering your own rate replaces the FAA AAR; clicking a bar lists that hour's flights; 15-minute bars available; key **1** returns to runways.
- Selected segmented state distinct; **first visit opens in the dark theme**; on a phone the side menu is a drawer that opens from ☰ and closes on tap outside.

`e2e/map_kml.py` → **18/18** (FIR boundaries mocked; tiles blocked in the sandbox): a ZIP with a FIR-named folder, a mixed file, a nested KMZ and junk becomes one entry; unusable files reported; content grouped CZYZ (by folder name and position), CZUL (by position) and outside; counts per FIR; ticking a FIR draws only its features; single features can be ticked inside a FIR, the FIR checkbox then shows partly ticked; assigning the file to Gander by hand moves everything there; by-file view intact; dragging a KML named CZQM onto the map adds it under Moncton; files and grouping kept after reload. **Map position (1.3.1)**: after panning away, a data refresh, picking an airport in the side menu, leaving and returning to the map, and reloading all keep the position; with "Fly to the airport I pick" on, picking CYVR flies there.

`e2e/map_tracks.py` → **27/27** (clock fixed at 2026-11-30 0440Z; `/api/tracks` answered with the parser's output for the live message): opacity slider under each weather layer that is on, radar at its 72% default, slider changes the layer at once and shows a percentage, each layer keeps its own value, kept after reload, reset restores defaults, chart layers have a slider; demo tracks labelled as invented; no track request while the layer is off; Gander set "in force now" and Shanwick "next" with validity and TMI; chips T–Z with 5 PBCS marks; 12 tracks drawn (7 in force, 5 next, next ones dashed), letters at both ends; westbound filter; clicking T opens route, PBCS, NAR and the note that named fixes are not placed; a pasted PACOTS message listed and drawn with one dotted segment for the unplaced fix; text without coordinates refused with a reason; pasted messages kept after reload and removable; feed failure stated in French with the PACOTS note; no page errors.

`e2e/gdp_model.py` → **21/21** (demo AADC data; `/api/tiers` mocked with TEST tiers): GDP model tab; inputs; first tier preselected and filling the facility field; tier source stated; controlled flights, average delay and impact level; controlled flights drawn in the EDCT colour, program rate dashed, window shaded; a lower rate gives more delay; a wider tier controls more flights; editing the facilities flags "edited for this program" and "Reset to tier" restores it; pop-up allowance adds delay; copyable summary labelled as a model; controlled-flight list sorted by delay with EDCT; hour-by-hour table; kept after reload; "Start over"; an existing program flagged (CYYZ demo); without server tiers the app says so in French and a typed scope works; no page errors.

**Live check still to do on the deployed site**: the FAA FIR boundary request (`/api/airspace?kind=FIR`) feeding the grouping — the FAA data was verified to contain the Montréal, Moncton, Vancouver, Toronto, Edmonton and Winnipeg FIR polygons (2026-11-30), not Gander.

Screenshots of every layout are in `docs/screenshots/`.
