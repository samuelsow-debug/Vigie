# Airfield observations preview

Open Runways, expand **RVR · Wind · NAVAID** on a Canadian airport and choose **Try example**. The example uses simulated readings and clears on collapse. **Enter readings** accepts UTC times and keeps input in memory for this tab only. Reloading, locking or entering demo mode clears the inputs. The same panel is available in Weather and Demand. All readings are for situational awareness. No changes are made to raw reports, flight planning, briefing inputs, wind calculations or capacity analysis.

## Feed setup

This branch has no provider URL or credential. The API contract below is internal to Vigie and provisional. Obtain the approved service documentation, confirm the authentication method, station assignments, timestamps, units, status codes, scope and allowed refresh interval, then map the provider response in `server/airfield.ts` before enabling automatic readings. The AeroView website is only linked for manual reference.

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

Arrival and departure runway ends are prioritized using current ATIS. With no usable configuration, the panel shows all ends. The Weather summary uses a feed wind only when the arrival ends share a current station with usable direction and the observation is at least as recent as the METAR. Manual entries and examples never replace the Weather summary.

The 5-minute wind and 10-minute RVR and aid display limits are provisional preview choices. Confirm both against the provider's update and validity rules before operational review. Verify the exact assignments and status labels against time-matched source records, including parallel runways, reciprocal changes, missing sensors and delayed updates. Automated checks use simulated records in `tests/airfield.test.ts` and `e2e/airfield.py`.
