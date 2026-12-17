# NC-AirSit map trial

Open `/?preview=airsit` on the protected preview. The yellow banner and DEMO callsigns identify simulated traffic. Choose an airport, toggle arrivals or departures, and tap a marker for its speed, altitude, true track and observation time. The trial uses temporary preferences. Exit with **Return to live data**.

In the regular map, **Open in → NC-AirSit** opens NC-SPACES in a separate tab. Vigie sends no aircraft identifiers, map position or referrer to that page. **Layers → Traffic and tracks → NC-AirSit** shows connection status. With no feed, this layer has no aircraft. The independent ADS-B switch remains available.

## Optional input for the protected preview

This is a proposed Vigie adapter format. It has been tested with fixtures. A provider interface still needs to be confirmed. The NC-SPACES workspace URL does not supply this format. Do not use a personal password or copy browser cookies into Vigie.

The existing tracks function supports `/api/tracks?what=airsit`. It requires the designated preview branch, a configured Vigie passcode and an authenticated session to return any positions. Production cannot activate it. An approved server connection would use the preview-only `VIGIE_AIRSIT_URL` on an HTTPS NAV CANADA host and, if issued, `VIGIE_AIRSIT_TOKEN` as a service bearer token. Neither is sent to the browser. Redirects are rejected. The endpoint receives no user-selected parameters.

The input is a GeoJSON FeatureCollection with an `observedAt` UTC timestamp. Points have [longitude, latitude] coordinates and these properties.

| Field | Meaning |
| --- | --- |
| icao24 | Required six hexadecimal digits for a unique aircraft address |
| observedAt | Required position time in ISO 8601 UTC ending in Z |
| callsign, aircraftType | Optional flight identifier and aircraft type |
| origin, destination | Optional four-letter airport identifiers used for the direction filters |
| altitudeFt, onGround | Optional barometric altitude in feet and ground indicator |
| groundSpeedKt, trackTrueDeg | Optional groundspeed in knots and true ground track in degrees |

The preview requests a snapshot every 10 seconds while visible. The server shares concurrent requests for five seconds. An update failure clears the overlay. Snapshot and individual position ages must be under 30 seconds. These are trial settings pending confirmation of source timing, data semantics and availability. No screen coordinates are used. A visible matching ICAO address suppresses its ADS-B duplicate except when ADS-B reports an emergency. The map keeps emergency indications. AirSit identifiers are excluded from third-party traffic lookups.

Run `npm test`, `npm run typecheck` and `npm run build`, then run `python3 e2e/airsit.py` against the local app with Playwright and Chromium installed. All AirSit examples are synthetic.
