# Airfield observations

Runways shows RVR A/B/C, in feet, before you open the details. Expand **RVR · Wind · NAVAID** at CYUL, CYYZ, CYYC, CYVR, CYYT, CYHZ, CYOW, CYWG or CYEG. Vigie automatically reads the runway table and field winds. Choose **All runways** to inspect the other runway ends or **Try example** to test a simulated scenario. The example uses simulated readings and clears on collapse. **Enter readings** accepts UTC times and keeps input in memory for this tab only. Reloading, locking or entering demo mode clears the inputs. The same panel is available in Weather and Demand. All readings are for situational awareness. Raw reports, flight planning, briefing inputs and capacity analysis stay unchanged.

## Feed setup

Automatic website readings are limited to the designated, protected airfield and analysis previews and the HTTPS production site at vigieaero.ca (including www). Production requires VIGIE_PASSCODE and a valid Vigie session. Other deployments do not read the website. Set VIGIE_AEROVIEW_DISABLED=1 and redeploy to stop the website reader without changing the ordinary weather sources. The same switch disables the ATIS website reader. The server reads displayed wind observations, field assignments, wind components, RVR and aid badges at the supported airports. No sign-in details or private interfaces are used. An explicit provider URL takes precedence. The default demand view still covers only CYUL, CYYZ, CYYC and CYVR.

### Additional stations

| Airport | Runway ends with field wind | RVR columns on AeroView |
| --- | --- | --- |
| CYYT | 10, 16, 28, 34 | A, B, C |
| CYHZ | 05, 14, 23, 32 | A, B |
| CYOW | 04, 07, 14, 22, 25, 32 | A |
| CYWG | 13, 18, 31, 36 | A, B |
| CYEG | 02, 12, 20, 30 | A |

These columns describe the station display. Each runway end can have fewer readings. When the active ends have no current RVR, the collapsed Runways panel labels any available readings from other ends separately.

AeroView uses a separate update time for its runway table. RVR and NAVAID observations use that time, even when a wind station has a newer update. Channels are matched by name. A missing column or value is unavailable, with no inference from an opposite end or the light setting. Each LOC, GP and DME badge is matched to the current legend. A missing badge is blank. An unmatched colour or ambiguous legend gives Unknown. Not in use, Not applicable and Unknown must stay distinct and must never imply a confirmed outage. Check NOTAMs separately.

The wind roses label directions DEG MAG. Vigie retains the published magnetic heading and uses local magnetic variation when the user selects true. XW and TW maxima in the sensor panel include displayed gust components. Missing values stay blank, including a missing gust component when a gust is reported. The existing separate METAR crosswind calculator remains labelled METAR.

On-demand browser reads use a fresh, short-lived context limited to NAV CANADA hosts. Each server instance shares concurrent requests and caps repeat reads per airport at one per 50 seconds. The site must show the expected airport, wind update time, station selector, runway list and other field preference notes. Any change to that layout or mapping needs revalidation. Only normalized airfield observations reach the client. A separately approved provider can replace this adapter.

For a compatible source, scope the server variable `VIGIE_AIRFIELD_URL` to the approved protected deployment. It must be an HTTPS URL with a literal `{icao}` placeholder in the path or query. Optional `VIGIE_AIRFIELD_HEADERS` is a server-side JSON header map. Keep credentials out of URLs, source files, public variables and logs. Never enable an unprotected deployment. The client uses the existing guarded weather route. The adapter caches successful responses for 45 seconds and rejects redirects. Visible views check once a minute with auto-refresh on. A failed request leaves that airport unavailable.

### Example normalized record

All data below is fictional. Send observation times in UTC, RVR positions A/B/C in feet with null for missing channels, directions in degrees and speeds in knots. Reference values are T, M or unknown. Runway designators must match the exact end, including leading zeros and suffixes. Only supply a station for the ends it represents. Use empty arrays for feeds without a given type of observation.

```json
{
  "icao": "CYUL",
  "rvr": [
    {"runway": "06L", "observedAt": "2026-12-17T18:30:00Z", "ft": ["6000+", null, "<600"]}
  ],
  "winds": [
    {"station": "Test A", "runways": ["06L"], "observedAt": "2026-12-17T18:31:00Z",
     "from": 220, "reference": "M", "speedKt": 10, "gustKt": 18}
  ],
  "aids": [
    {"runway": "06L", "observedAt": "2026-12-17T18:30:00Z",
     "status": {"LOC": "operational", "GP": "notInUse", "DME": "unknown"}}
  ]
}
```

Also supported are `notApplicable` and `unserviceable`. Unrecognized codes show as unknown. Absent entries stay blank. No status is inferred from a NOTAM, an opposite runway, or the ATIS.

## Display and validation

Arrival and departure runway ends are prioritized using current ATIS. With no usable configuration, the panel shows all ends. Airport weather uses the assigned AeroView sensor for each runway end while the reading is under five minutes old, even if a METAR was issued more recently. The rose follows the selected end. The crosswind summary compares the active ends including gusts, so the limiting end can differ from the selected one. The comparison table and runway analysis use each end’s reading. A missing, expired or unusable sensor falls back to METAR for that end alone. The METAR still provides the weather, visibility, clouds, temperature and altimeter. Forecast winds come from the selected TAF group.

The Weather summary groups arrival ends by station. Without current arrival assignments the card shows the available station names only. Manual entries and examples never replace the Weather summary.

The 5-minute wind and 10-minute RVR and aid display limits are application display limits for situational awareness. They do not establish operational validity. Verify the exact assignments and status labels against time-matched source records, including parallel runways, reciprocal changes, missing sensors and delayed updates. Automated checks use simulated records in `tests/aeroRunway.test.ts`, `tests/aeroWind.test.ts`, `tests/airfield.test.ts` and `e2e/airfield.py`.
