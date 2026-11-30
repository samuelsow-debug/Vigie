# Vigie — operational awareness for Canadian airports

Vigie is a calm, fast workspace for a National Operations Centre. It answers four questions for a list of airports you choose:

- **What is happening now?** Runways in use (arrival ATIS), weather category, surface condition, active runway closures.
- **What will change next?** NOTAM timeline (today + tomorrow by default), TAF timeline, an outlook for the four hubs.
- **Which airports need attention?** A small set of factual flags: IFR/LIFR, CAT II/III reported, runway closed, configuration change, NOTAM change, stale data, convection, freezing precipitation.
- **What source supports it?** Every value has its original message, source, broadcast/observation time and retrieval time one click away (**Details**).

Name: *vigie* is the lookout, the tower cab in Canadian French aviation usage. The same word works in both languages.

---

## Interface (1.0 — night-ops console)

Dark by default (a matching day theme is one tap away). Colour is reserved for meaning: flight category, freshness (green current / orange stale), closures, CAT II/III, and changes to acknowledge.

- **Side menu**: the four sections, then your **monitoring scope** — every airport with its category dot and an attention dot. Untick an airport to pause it (not fetched, not shown); drag the ⠿ handle with a mouse, touch-and-hold on iPad, or use the keyboard to reorder. On iPad portrait and phones the menu becomes a drawer (☰).
- **Runways & NOTAMs**: a **Needs attention** strip (tap a chip to jump to the airport), then one card per airport — or **Compact**, one line per airport — with the **arrival and departure runways in large type**, the ATIS letter, time and age, CAT II/III (only when the bulletin says so), RSC and runway closures. The **crosswind bar** under each card gives the worst crosswind on the runways in use, the side, any tailwind and the METAR time; one tap opens the runway/wind graphic and the comparison table inline. **ATIS & details** shows the original bulletin, why it was selected, the bulletin's own station, runway qualifiers and diagnostics. The **NOTAM timeline** sits below, with its own full-screen control. Each airport is a clearly marked block: a header in its flight-category colour with the code, city, number of notices, how many are active now, any runway **closed now** (red) and the **next runway closure**. The header stays pinned while you scroll its rows; tap it to collapse or expand that airport (remembered), use **Go to** chips to jump, and airports with no notices are listed under the chart.
- **Airport weather**: one card per airport with **wind, visibility and ceiling tiles** (the tile that sets the category is tinted in its colour), the weather in plain words (convective or freezing weather in amber), a **TAF next-6-h** line (prevailing changes and the worst TEMPO/PROB), and the runways in use with the crosswind. Select an airport for two tabs:
  - **Latest METAR** — wind with a runway compass, weather, visibility and ceiling tiles, cloud bases drawn top-down (the ceiling layer is marked, FEW/SCT say "not a ceiling"), temperature, altimeter, RVR, then the original METAR with the category-driving groups highlighted.
  - **TAF forecast** — a **time slider** (−1 h / Now / +1 h) bounded to the TAF validity, the TAF timeline with prevailing, TEMPO and PROB on separate rows, the **forecast elements in force at that time** as cards (TEMPO/PROB dashed and labelled "not prevailing"), the decoded conditions of the selected element, and the original TAF with the groups in force outlined. The crosswind bar follows the selected time.
- **Demand & capacity** (FAA AADC): one mini chart per covered airport (next 8 h, hours above the rate in red), then for the selected airport a bar graph drawn the **FSM way** (FAA Flight Schedule Monitor User's Guide v13): gray plot, Status-tab colours — black *Arrived*, red *Flight Active*, brown *Departing (EDCT Issued)*, dark green *Departing (Past EDT)*, light green *Departing (No CTD)* — a solid white **AAR** line, a dashed white line for your own rate (FSM's modelled-rate convention), an orange current-time line, **AAR/demand per hour** above the bars, 60-minute bins with 30/15-minute options, and **Status / AFIX / Centers** colour-by tabs. AADC *Irregular* has no FSM colour and is light grey. Pick a **time frame** (next 3 h, next 6 h, whole window, or your own hours) and the **analysis** recomputes: demand vs capacity and load, busiest hour, hours above the rate and by how much, a simple carry-over queue at the AAR, how firm the demand is (airborne vs still on the ground, EDCT, past departure time), traffic-management status, main arrival fixes and departure centres, the TAF for that period and the ATIS runway configuration. Click a bar for its flight list; the hour-by-hour table is one tap away. You can enter your own arrival rate per airport; it replaces the FAA figure everywhere and is labelled as yours.
- **GDP model (1.5)** — a second tab in Demand & capacity. Pick the start, end, program rate (it can change by hour), the **scope tier** and the **pop-ups: None / Low / Medium / High** (a share of each hour's program rate held back for flights not yet in the data — 5 / 10 / 20 % by default, adjustable under "Pop-up levels") or a custom count per hour; Vigie applies them to the AADC arrivals. Flights arriving in the window from departure centres (CZU, ZNY…) or origin airports in the tier that have not departed are controlled; each gets the earliest free slot at or after its ETA, in ETA order (ration by schedule); airborne, landed and out-of-scope flights are exempt and use capacity first; after the end, slots follow the AAR. Results: controlled flights, average / total / maximum delay, the **impact level from the GDP evaluator table** (Nil 0–10, Low 11–14, Moderate 15–44, High 45+ min, rounded average), flights landing after the end, delay by centre and airline, hour by hour, the controlled-flight list with modelled slot and EDCT, the FSM-style chart of modelled arrivals (controlled flights in the EDCT colour, program rate dashed) and a one-line summary to copy. It is labelled as a model: no compression, substitutions or historical pop-ups; when a program is already in effect it says the ETAs already include that delay. **Tiers** are the ATFM Policy Manual's, held in the `VIGIE_GDP_TIERS` server variable (not in this public repository) and served only behind the passcode; the facility list is editable per program.
- **GDP evaluation (1.6)** — the former separate GDP evaluator, now a third tab in Demand & capacity, behind the passcode with the same server-held tiers. Steps: **program** (start, end, rate, tier with editable facilities, or "use the modelled program"), **period** (previous hour with its times, since GDP start, custom; clickable hour strip; flights selected by CTA/ETA/CTD/ETD or all rows), **flights and program delays**, **results**: impact banner, counted / total / average / out of scope, every aircraft of the period with in-scope rows shaded, smallest tier, manual tick/untick (marked *manual*), then the hour-by-hour program log with trend, arrivals vs program rate, and an editable report with copy, CSV and print. **Delay sources:** (1) *Measured by Vigie (AADC)* — AADC marks controlled flights (CTA) but publishes no program delay and no ETA before control, so Vigie reads AADC every 2 min on the Demand page and every 5 min elsewhere (also in a background tab) and keeps each flight's ETA in this browser for 36 h; delay = CTA − last ETA seen before control. Flights first seen already controlled are listed as *not measured*. (2) *FSM table (official)* — paste the FSM flight list (tab, pipe, semicolon, comma or aligned columns; headers recognised with synonyms such as DCENTR/DCNTR/Dep center, PGM DELAY/PROG DLY, EDCT/CTD/CTOT; every column can be re-assigned), or **read photos** on the server (also *Take a photo* on iPad, or paste a screenshot); a second photo appends rows. Scope is matched on DCENTR (origin fallback with a warning), empty DCENTR outlined, empty delay excluded unless "count as 0", cancelled rows struck out.
- **Monitoring scope — remove airports (1.7)**: *Edit* beside *+ Add* shows a remove button (×) on each airport in place of the drag handle; a removal can be undone for 12 s and is kept after reload; the last airport cannot be removed.
- **Crosswind calculator and runway wind limits (1.8)**: open the crosswind bar of any runway card. Pick **any runway end** (in-use ends carry a dot; each chip is coloured by its own status), take the **METAR** wind or enter a **manual** wind (direction in the displayed reference, °M or °T, speed, gust), and choose the **surface**: *Auto* (the stricter of the runway's RSC and present precipitation, with the reason shown) or Dry / Wet / Contaminated. Three tiles give **headwind, tailwind and crosswind** (steady and gust, side) with a gauge marking the limit; a tile turns **amber** in the caution band or when only the variable sector / a VRB wind could exceed the limit, **red** above it, and a status line says by how much. The same cue appears on the card itself (coloured stripe and an *XWIND 28 > 25* / *TAILWIND 6 > 5* label on the crosswind bar, in Compact too, and on the weather crosswind bar), in the comparison table, and as **XWIND / TAILWIND** chips in *Needs attention* for runways in use. Limits are compared **including gusts** and set in **Settings → Runway wind limits**: crosswind by surface condition, tailwind, caution bands, and per-airport values (blank = global). Defaults: crosswind 25 / 15 / 10 kt (dry / wet / contaminated), tailwind 5 kt, CYYZ 30 / 20 kt dry / wet — replace them with your unit's values; they are kept in the browser.
- **Airport weather — Stack layout (1.7)**: *Cards | Stack* in the panel header. Stack shows every airport full width, one under the other — category, observation time and age, wind, visibility, ceiling (category drivers tinted), weather, T/Td and altimeter, runways and crosswind, TAF next 6 h — with the raw METAR and TAF folded in a *METAR / TAF* section under each row (closed by default; *Show all* / *Hide all*), category drivers highlighted. Weather (rain, mist, snow…) is shown in red, here, on the cards and in the detail. Order by scope or worst first; click a row to open its full detail in place. Choices are kept in the browser.
- **Hub outlook**: today plus three days for CYUL, CYYZ, CYYC and CYVR, with a selectable period and a short meteorologist-style discussion that labels observation, TAF, city forecast and uncertainty.
- **Map**: observed radar and model forecast on one time slider, FAA boundaries and charts (US) and your own KML/KMZ. **Adding files**: KML, KMZ (even with several KML inside) and **ZIP archives containing KML/KMZ** at any folder depth, nested KMZ/ZIP included; on a computer also **a whole folder**; or **drag files or a folder onto the map**. The file picker accepts any file (iPad greys out unknown types otherwise) and reports anything it could not use. **Grouped by FIR**: CZVR, CZEG, CZWG, CZYZ, CZUL, CZQM, CZQX, then "outside the Canadian FIRs". The FIR comes from your file or folder names (a code such as CZYZ anywhere, or the FIR's city name), otherwise from where each feature lies inside the FAA-published FIR boundaries; each file also has a FIR menu to assign it by hand (Gander is not in the FAA data). Tick a FIR to draw all of its content, or tick folders/features inside it; a **By file** view keeps the original tree. Nothing is drawn until you tick it; files stay in the browser.
- **Map — layer opacity (1.4)**: every weather layer (and the FAA charts) has its own opacity slider, shown under the layer when it is on; settings are kept in the browser and "Reset weather opacity" restores the defaults.
- **Map — oceanic tracks (1.4)**: **NAT tracks** from the FAA NOTAM Management Service public feed (the Gander and Shanwick messages as issued). Each set shows its unit, validity, TMI and whether it is in force now or next; next sets are dashed; eastbound orange, westbound blue; PBCS tracks marked; click a track letter for the route, levels, NAR and remarks. Only the coordinates written in the message are drawn — the named entry/exit fixes have no position in the message and are listed, never placed. A missing message part, a feed outage (last copy shown, marked) and a feed with no current tracks are all stated. **PACOTS** has no public feed (the FAA's NMS-API needs FAA-issued credentials), so you can **paste a NAT or PACOTS message** and it is drawn the same way (kept in this browser; a named fix between two coordinates gives a dotted segment).

Keyboard: **1–5** switch sections, **R** refreshes, **U** toggles UTC/local. The map stays where you leave it (also after a reload); it only moves to an airport you pick in the side menu if you tick "Fly to the airport I pick" in Layers.

Change notifications (runway configuration, NOTAM changes) show on the card and on the bell, and stay until you **Acknowledge** them. Order, paused airports, filters, theme, language, tabs and acknowledgements are remembered in the browser.

---

## Stack and key decisions

| Choice | Why |
|---|---|
| **React 19 + TypeScript + Vite** (client) | Maintainable, fast builds; no framework lock-in. |
| **Web-standard server handlers** (`server/handlers.ts`: `Request → Response`) | The same code runs as Vercel Functions (`api/*.js`), on Node (`npm start`), or on any Fetch-API host. |
| **Shared parsers** (`shared/`) | METAR, TAF, NOTAM, ATIS, wind and time-zone logic used by server, client and tests, so there is one interpretation of each message. |
| **No database** | Preferences, acknowledgements, pasted bulletins and KML stay in the browser (localStorage/IndexedDB). The server holds only a short-lived cache. |
| **Leaflet** (lazy-loaded) | Light, robust on iPad; WMS/ArcGIS tiles without vendor keys. |
| **Pre-bundled API functions** (`npm run build:api`) | Each `api/*.js` is self-contained, so the functions do not depend on runtime module resolution. Run it before committing server changes. |
| **IBM Plex Sans / Mono**, self-hosted | Legible figures and runway designators; no external font requests. |

Data rules that are implemented in code (and covered by the tests):
- The newest **observation/broadcast time** decides, never the retrieval time. A failed refresh serves the last good copy **with its original retrieval time**, so it cannot look newer than it is.
- **ATIS**: arrival bulletins only. A bulletin whose own header names another station is discarded (this is what caused CYVR to show Calgary's 35L/35R; see the audit in `docs/VALIDATION.md`), ARINC requests are made one at a time per session, and a runway that does not exist at the airport is flagged **CHECK DATA** in red. A combined bulletin is used only when no current separate arrival bulletin exists. `LDG AND DEP RWY 23 AND 24R` applies both runways to both operations. Departure runways are shown only when the bulletin in use states them. CAT II/III appears **only** when explicitly reported, never inferred from low weather.
- **NOTAM**: NOTAMR and NOTAMC are applied and notices whose validity has ended are excluded. Item D schedules are expanded (daily windows, weekday ranges, date lists, windows crossing midnight). If a schedule can't be decoded, the whole period is shown **hatched and labelled**; it is never hidden. Estimated ends show as `EST` with a dotted edge. A scheduled closure end is labelled *"reopening not confirmed"*.
- **Flight categories** follow FAA AIM 7-1-7 (a US convention; Canada has no official equivalent, and this is stated in the UI). The ceiling is the lowest BKN/OVC/VV layer; SCT is never a ceiling.
- **Crosswind** uses runway headings computed from threshold coordinates (true) and METAR wind (true). Magnetic display subtracts the WMM2025 variation from both, so the components never change. Variable winds, sectors, missing geometry and stale observations are shown as uncertain. **Runway wind limits** (1.8) are user-set runway-selection references, not aircraft limits: components are compared including gusts, rounded to the knot as displayed; exactly at the limit is amber, above it red. The default values come from the runway selection criteria published for Toronto (GTAA advisory 2019-A-013; NAV CANADA change of April 2020) plus a 5 kt tailwind, and should be replaced by the values in force for your unit (e.g. the ATFM Policy Manual or unit procedures).
- **Time zones**: each airport uses its own IANA zone. The 2026 permanent daylight time in **B.C., Alberta and Manitoba** is handled, with a built-in correction for devices whose time-zone data predates it.
- **Outlook**: the TAF is never extended beyond its validity, and precise aviation conditions are never derived from the city forecast.

---

## Setup and hosting (no installation on your work PC)

### Option A — GitHub + Vercel (recommended for ongoing updates)
Keep the code in a private GitHub repository connected to the Vercel project **vigie**. Every push redeploys; environment variables and the address stay the same.

### Option B — Vercel Drop (browser only)
1. Download `vigie-source.zip` and unzip it.
2. Go to **https://vercel.com/drop**, sign in, and drop the **`vigie` folder**.
3. Vercel builds it (`npx vite build`) and deploys the functions in `api/`.
4. A drop creates a **new** project: add the environment variables below to it (or link your Shared variables), then **Redeploy**.

### Option C — any Node 20+ host
`npm ci && npm run build && npm start` serves the app and API on port 8787 (`PORT` to change it).

### Environment variables (server only — never sent to the browser)

| Variable | Purpose |
|---|---|
| `ARINC_DATIS_URL` | The full ARINC Web D-ATIS URL with `{icao}` in place of the station (e.g. `…/get_datis?station={icao}&sessionId=…&products=DATIS&arrdep=ARR`). Takes precedence over `ARINC_SESSION_ID`. |
| `ARINC_SESSION_ID` | Alternatively, just your ARINC Web D-ATIS `sessionId`. Enables the ARINC source (`…/get_datis?station={icao}&sessionId=…&products=DATIS&arrdep=ARR`). When the session expires, the app says so; update the value and redeploy. |
| `VIGIE_GDP_TIERS` | GDP scope tiers per airport (ATFM Policy Manual), as JSON: `{"CYUL": [["Tier 1", "<facilities>"], …], …}`. 3-letter codes are departure centres, 4-letter codes origin airports, `ALL` every Canadian ACC and continental US ARTCC. Kept out of the repository because the manual is NAV CANADA internal; served only behind the passcode, never cached. |
| `ANTHROPIC_API_KEY` | Optional. Enables **reading FSM flight-table photos** in GDP evaluation (Anthropic Messages API, called from the server only). Without it, paste the table. `ANTHROPIC_MODEL` overrides the model (default `claude-sonnet-5-5`). |
| `VIGIE_PASSCODE` | **Strongly recommended when ARINC is enabled.** It locks the API behind a passcode (HttpOnly session cookie, 30 days) and disables shared CDN caching, so a shared link does not expose licensed ATIS data. |
| `VIGIE_SESSION_SALT` | Optional. Change it to sign everyone out. |
| `AEROVIEW_ATIS_URL`, `AEROVIEW_HEADERS` | Optional AeroView adapter: a URL template containing `{icao}`, plus JSON headers (e.g. an authorised token). Only use this with an interface NAV CANADA has authorised you to access. |
| `ATIS_CUSTOM_URL`, `ATIS_CUSTOM_HEADERS` | Any other authorised ATIS feed (text or JSON); bulletins are extracted and parsed the same way. |
| `ATISGURU_DISABLED=1` | Turns off the atis.guru request entirely. |

### Costs
- The data sources used without credentials (CFPS, NOAA AWC, ECCC, FAA, NOAA WPC) are free.
- **Vercel Hobby** is free but limited to personal, non-commercial use. A work tool is arguably commercial use, so check with your organisation. **Vercel Pro** is about US$20 per user per month. The same code also runs on any Node host.
- **ARINC Web D-ATIS** is your existing subscription. Automated polling from a cloud server may fall under ARINC's terms of use: please confirm. You can set the refresh interval to 5 or 10 minutes in Settings.
- Nothing else is paid. There is no Browserbase, no browser extension and no VM.

---

## Integration status (honest)

| Source | Status | Notes |
|---|---|---|
| NAV CANADA **CFPS** METAR/SPECI, TAF, NOTAM | **Implemented.** Response formats verified live on 2026-11-30 | Undocumented public JSON behind the CFPS "Weather and NOTAM" page (no login). One site and one product per request; cached 1–2 min. May change without notice. |
| NOAA **Aviation Weather Center** API (METAR, TAF) | **Implemented.** Formats verified live | Documented public API. Queried alongside CFPS; the newest observation wins. |
| **ARINC Web D-ATIS** | **Implemented and running on your deployment.** 11 real bulletins audited (CYUL, CYYZ, CYYC, CYVR, CYYT, CYQM, CYHZ, CYOW, CYWG, CYEG, CYLW), all parsed correctly after the fixes | Needs `ARINC_DATIS_URL` (URL with `{icao}`) or `ARINC_SESSION_ID`. Sessions expire; the app says so. |
| **FAA ATCSCC Airport Arrival Demand Chart (AADC)** | **Implemented.** Format verified live on 2026-11-30 ~0325Z (CYYZ) | Public JSON per airport (`fly.faa.gov/aadc/api/airports/{ICAO}`), no login. 15-minute arrival buckets over ~16 h (UTC) by status, hourly AAR, GDP status, fixes and centres, flight list. Covers CYUL, CYYZ, CYYC, CYVR, CYEG, CYHZ, CYLW, CYOW, CYQB, CYTZ, CYHU — **not** CYYT, CYQM, CYWG. The AAR is the FAA's figure and may differ from NAV CANADA's; the app says so and lets you enter your own. Polled every 2 min only while the section is open. |
| **ECCC City Page** forecasts (hubs) | **Implemented.** Directory and XML format verified live | Open licence (attribution). Used only as a regional/city forecast. |
| **ECCC GeoMet** radar (North American composite) and HRDPS model layers | **Implemented.** Capabilities verified live | Radar = observed only (last ~3 h). Model layers are labelled "model forecast". When checked, HRDPS precipitation *rate* had no future time steps, so the app falls back to HRDPS accumulation and says which layer is in use. |
| **NOAA WPC** fronts (National Forecast Chart, day 1) | **Implemented** (ArcGIS export tiles) | Official forecast, not interpolated. Export tile requests not yet seen live. |
| **FAA** ARTCC/FIR boundaries, IFR High/Low charts | **Implemented** — Canadian FIRs drawn alone (the FAA's Canadian CTAs, transition areas and domestic-airspace outline are left out) and labelled by code only (CZVR, CZEG, CZWG, CZYZ, CZUL, CZQM; Gander CZQX is not in the FAA data) | US coverage only (public domain). Feature service fields verified; tile URLs follow the standard ArcGIS pattern. |
| **NAV CANADA AeroView** ATIS | **Adapter only — not integrated** | It is a sign-in web application. I did not reverse-engineer an access-controlled portal. Configure `AEROVIEW_ATIS_URL` once NAV CANADA confirms an authorised interface, or use **Paste ATIS** in the meantime. |
| **atis.guru** | **Adapter present; currently yields nothing** | Bulletins load in the browser (Blazor), not in the page the server receives. It is also an unofficial source: bulletins exist only when someone has requested one via ACARS and can be hours old. |
| **HubWX** forecaster notes | **Not integrated** | No legitimate machine interface identified. |
| **FAA NOTAM Management Service — NAT track messages** | **Implemented.** Format verified live on 2026-11-30 ~0435Z | Public JSON (`nms.aim.faa.gov/datanat/nat.json`), no login: one record per message part with issuing unit (CZQX/EGGX), validity and the message text. Parsed server-side, cached 5 min, last good copy kept 12 h and marked stale. On 2026-11-23 the same feed was seen holding a 6-day-old set, which is why validity and "no current tracks" are always shown. |
| **GDP model on FAA AADC flights** | **Implemented** — flight records verified live on 2026-11-30 (CYYZ, CYUL) | Each AADC flight carries origin, ETD/ETA with a time-type prefix and the departure centre: Canadian ACCs (CZU, CZY, CZE, CZV, CZW, CZM, CZQ) and US ARTCCs. Reading eta A = landed and etd A or E = airborne matched the FAA's own status counts in every bucket checked. AADC gives no original ETA once EDCTs are issued, so the delays of an issued program cannot be recomputed from it (use FSM for that). |
| **GDP evaluation — program delays** | **Measured by Vigie** from successive AADC readings; **FSM table** paste implemented; **photo reading implemented but not yet tested live** (needs `ANTHROPIC_API_KEY`) | AADC (checked live 2026-11-30 on US airports with programs in effect) marks controlled flights with a C-prefixed ETA = CTA but gives no program delay and no ETA before control; CTA − (ETD + ETE) gave negative values, so it is not used. Vigie's measured delay is CTA − the last ETA it saw before control, kept per browser for 36 h; it needs Vigie open (any tab) before the program is issued. FSM stays the official figure. |
| PACOTS (Pacific tracks) | **Not integrated — no public feed** | The FAA publishes them through its NMS-API (OAuth client credentials issued by the FAA on request). Paste a message in the meantime. With credentials, a server-side fetch can be added (credentials kept in Vercel environment variables). |
| NAV CANADA LO/HI enroute charts, Canadian FIR/sector polygons | **Not embedded (licensing)** | NAV CANADA licenses its aeronautical data (request form to service@navcanada.ca); there is no public chart tile service. Load your own authorised KML/KMZ. Nothing is drawn until you tick folders or features. |

## Remaining limitations
- Live operation is confirmed on your deployment for ARINC D-ATIS (you reported data flowing, which led to the CYVR audit). The other sources' formats were verified live from research tools; run the "First live run checklist" in `docs/VALIDATION.md` after each deployment.
- OpenStreetMap tiles are used as the base map (fine for light use; heavy use needs a tile provider).
- Runway geometry comes from OurAirports (public domain, community-maintained). Headings are computed from thresholds; verify unusual results against the CFS/CAP.
- Magnetic variation comes from WMM2025 (current epoch) and can differ by about 1° from the published aerodrome variation.
- The outlook discussion is rule-based (deterministic, bilingual). It describes the forecasts; it is not a forecaster's product.
- Pasted bulletins, acknowledgements and KML files live in each browser and are not shared between your PC and iPad.

## Development
```
npm ci
npm run dev:api    # API on :8787 (Node)
npm run dev        # client on :5173 (proxies /api)
npm test           # 88 unit/integration tests
npm run build      # bundles api/*.js and the client
python3 e2e/screens.py && python3 e2e/interact.py   # browser checks (demo data; needs Playwright + Chrome)
node scripts/build-airports.mjs airports.csv runways.csv   # refresh airport/runway data from OurAirports
```
Project layout: `shared/` (parsers and domain logic), `server/` (sources, cache, handlers), `api/` (generated Vercel functions), `src/` (UI), `tests/`, `e2e/`, `docs/`.
