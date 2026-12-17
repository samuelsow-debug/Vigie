# Airfield observations preview

Runways shows RVR A/B/C, in feet, before you open the details. Expand **RVR · Wind · NAVAID** at CYUL, CYYZ, CYYC or CYVR. The protected preview automatically reads the runway table and field winds. Choose **All runways** to inspect the other runway ends or **Try example** to test a simulated scenario. The example uses simulated readings and clears on collapse. **Enter readings** accepts UTC times and keeps input in memory for this tab only. Reloading, locking or entering demo mode clears the inputs. The same panel is available in Weather and Demand. All readings are for situational awareness. No changes are made to raw reports, flight planning, briefing inputs, wind calculations or capacity analysis.

## Feed setup

Automatic wind, RVR and NAVAID readings are restricted to the protected airfield-observations preview of Vigie, with authorization for this preview only. Production and other previews do not use the website. The server reads displayed wind observations, field assignments, wind components, RVR and aid badges at CYUL, CYYZ, CYYC and CYVR. No sign-in details or private interfaces are used. An explicit provider URL takes precedence. The display is restricted to these four hubs.

AeroView uses a separate update time for its runway table. RVR and NAVAID observations use that time, even when a wind station has a newer update. Channels are matched by name. A missing column or value is unavailable, with no inference from an opposite end or the light setting. Each LOC, GP and DME badge is matched to the current legend. A missing badge is blank. An unmatched colour or ambiguous legend gives Unknown. Not in use, Not applicable and Unknown must stay distinct and must never imply a confirmed outage. Check NOTAMs separately.

The wind roses label directions DEG MAG. The preview retains the published magnetic heading and uses local magnetic variation when the user selects true. XW and TW maxima in the sensor panel include displayed gust components. Missing values stay blank, including a missing gust component when a gust is reported. The existing separate METAR crosswind calculator remains labelled METAR.

On-demand browser reads use a fresh, short-lived context limited to NAV CANADA hosts. Each server instance shares concurrent requests and caps repeat reads per airport at one per 50 seconds. The site must show the expected airport, wind update time, station selector, runway list and other field preference notes. Any change to that layout or mapping needs revalidation. Only normalized airfield observations reach the preview. Configure a separately approved normalized provider to replace this preview-only adapter.

For a compatible source, scope the server variable `VIGIE_AIRFIELD_URL` to this protected preview only. It must be an HTTPS URL with a literal `{icao}` placeholder in the path or query. Optional `VIGIE_AIRFIELD_HEADERS` is a server-side JSON header map. Keep credentials out of URLs, source files, public variables and logs. Never enable an unprotected deployment. The client uses the existing guarded weather route. The adapter caches successful responses for 45 seconds and rejects redirects. Visible views check once a minute with auto-refresh on. A failed request leaves that airport unavailable.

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

Arrival and departure runway ends are prioritized using current ATIS. With no usable configuration, the panel shows all ends. The Weather summary groups arrival ends by station and falls back individually to METAR for missing, expired or older readings. Without current arrival assignments the card shows the available station names only. Manual entries and examples never replace the Weather summary.

The 5-minute wind and 10-minute RVR and aid display limits are provisional preview choices. Confirm both against the provider's update and validity rules before operational review. Verify the exact assignments and status labels against time-matched source records, including parallel runways, reciprocal changes, missing sensors and delayed updates. Automated checks use simulated records in `tests/aeroRunway.test.ts`, `tests/aeroWind.test.ts`, `tests/airfield.test.ts` and `e2e/airfield.py`.
