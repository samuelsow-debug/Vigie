# Viewing the NC-AirSit website in Vigie

On the map, choose **NC-AirSit**. On browsers without tab sharing, including iPad, this button opens the official website in an isolated frame. On a compatible desktop it opens the tab-sharing and integrated-view options. A direct visit to `/?view=airsit` or opening the panel through the track layer always shows the options first. Neither a display capture nor a website visit starts on page load.

The image overlay is an approximate visual comparison. The operator must check the airport, current time and moving traffic in AirSit. Never use it for separation, position reports or operational decisions. Vigie cannot verify the source timestamp or the identity of a shared tab. No aircraft records are created from images.

**Basemap only** temporarily hides the image while preserving the alignment. **Show overlay** restores the image if still available. The opacity slider applies to both viewers and remembers the selected level in this browser. The controls remain separate from the optional geographic track layer.

## iPad and integrated viewer

1. On desktop or from the options, choose **Overlay without sharing**. Select the same airport in both views. Keep AirSit north up with all runway ends visible. Check the clock and moving traffic.
2. If the CYUL preset or your saved points are available and the dashed lines coincide with the runways, tap **Overlay** for the displayed airport. Adjustments are optional. Vigie cannot access pixels or change the airport inside the embedded website, so a loaded frame alone never triggers placement.
3. For a new airport, or to correct a changed layout, use **Align from screenshot**. This mode appears by default when there is no saved guide. Capture the entire integrated view including the four pink squares. Without moving the source, import the screenshot on that same screen (PNG, JPEG or WebP up to 20 MiB, 16 megapixels, maximum side 6144 pixels). Vigie identifies the view within the screenshot, matches runway shapes for the selected airport and uses the result to position the live frame. It rejects incomplete, inconsistent or unrecognized layouts. Verify the result before optionally selecting **Save alignment**. Only the three reference points and a layout identifier are saved. The screenshot is processed in the current browser and discarded.
4. Use **Adjust alignment** or **Align** to correct manually. Mark the centre of each pavement end in order. At CYUL use 06L, 24L and 24R. Verify the guides before confirming. Keep the source fixed during alignment. Once placed, pan or zoom on Vigie. **Back to AirSit** restores interaction without reloading.
5. A hidden tab, loss of connectivity, frame navigation or a change of airport removes the integrated overlay. Check AirSit before placing it again. The original website may change or freeze without informing Vigie. Return to the source to check whenever in doubt. Use **View options** for the external tab or other viewer.

Run `python3 e2e/airsit_frame.py` against a local build, with `AS_WEBKIT=1` for Playwright WebKit. The test uses an isolated synthetic website and generated screenshots.

## Desktop tab sharing

1. On a PC, choose **Open NC-AirSit**. Sign in at NC-SPACES in the new tab, select an airport and confirm the map is updating.
2. In Vigie choose **Show tab in Vigie** and select only that NC-AirSit tab. Keep it open. Use the original tab to change the airport, pan or zoom. The enlarge button gives AirSit the whole map panel.
3. Choose **Stop viewing** before you navigate the source tab elsewhere. Closing the panel, leaving the map, or stopping sharing in the browser also ends the view.

The browser asks for a source on each start. Vigie rejects a monitor, a window, an unidentified surface or extra tracks. It cannot verify the selected tab's address. Only the selected tab video plays locally. Vigie does not collect audio, record frames, upload video or store credentials. A paused stream is covered. Always verify the airport, time and motion in the source tab. A video can still show a website whose own data has stopped updating.

**Load website here** opens the official site in a sandboxed frame. This option also appears on devices without tab capture. Some browsers keep sign-in separate or block frames. If that happens, choose **Open NC-AirSit**. If the original map itself fails to render, the viewer cannot repair it.

If the source map stays black, use **Black map? Check WebGL** in the AirSit panel on the same device. The test creates a disposable graphics context and reports availability in that browser. It does not verify a traffic connection. Vigie's own Leaflet map and the video overlay use 2D rendering.

## Align the tab image on the map

This experimental overlay is for visual evaluation only. Do not use it for separation, controlling traffic, position reports or operational decisions. Displayed traffic time, accuracy, omissions and latency are unverified. The layer shows the source image, including its background. It never derives aircraft coordinates, creates targets or hides duplicate aircraft in ADS-B. For a clearer comparison, you can turn off the ADS-B layer.

1. On a PC that displays the original moving map, select the same airport in both tabs. The AirSit selector showed CYYT, CYHZ, CYQB, CYUL, CYOW, CYYZ, CYWG, CYYC and CYVR during testing. Access can depend on the account.
2. Keep AirSit north up and level. Zoom to show the whole airfield clearly, away from the edges. Close menus. Start viewing the tab in Vigie as above.
3. For a new layout, Vigie fits the entire runway pattern of the selected airport independently on two frames. The solutions must agree and three runway landmarks must remain stable. For a known layout, the three stored landmark signatures must match and pass a fresh frame check. Successful matches are displayed automatically. No calibration is saved by this action. A bad match leaves the video available separately.
4. Vigie removes the overlay if the landmarks move or become obscured. It retries automatically with increasing intervals. A stalled image must change before automatic restoration. A blank, distant or rotated map may not be recognized. A moving label can mask stale traffic.
5. **Review alignment** shows the three end points. Check them against the original airport and clock. Correct them manually if needed. **Overlay on map** in this review saves a compact profile for this browser. Use **Remove overlay** to stop automatic retries, **Check again** to restart, and **Forget** to clear a stored profile.

The fit uses the bundled airport reference coordinates and a planar similarity transform in Web Mercator. Registration uses two widely spaced points and verifies a third before fitting all three. Control geometry, local image detail, frame delivery and changes in the cropped image are checked. The top fifth and outer edges are excluded. Overlays are removed on detected drift, changes in source dimensions, a hidden Vigie tab, a source pause, an airport change, roughly 6 seconds without a frame or 30 seconds without detectable map changes. Stationary traffic can trigger removal. A moving label or other animation can mask stale traffic. Small shifts and wrong airports can escape detection. These checks cannot verify a track timestamp. Recheck the source whenever there is doubt.

No extension, server configuration or extra credentials are needed. Each approved profile stores three anchor coordinates, the source dimensions, a reference layout identifier and three compact contrast signatures in local browser storage. Video frames and pixel samples stay in memory only. No video, images or signatures are uploaded.

## Separate trial with simulated tracks

Open `/?preview=airsit` on the protected preview. The yellow banner and DEMO callsigns identify simulated traffic. Choose an airport, toggle arrivals or departures, and tap a marker for its speed, altitude, true track and observation time. The trial uses temporary preferences. Exit with **Return to live data**.

In the regular map, **Open in → NC-AirSit** opens NC-SPACES in a separate tab. Vigie sends no aircraft identifiers, map position or referrer to that page. **Layers → Traffic and tracks → NC-AirSit tracks** shows connection status. With no feed, this layer has no aircraft. The independent ADS-B switch remains available.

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

Run `npm test`, `npm run typecheck` and `npm run build`, then run `python3 e2e/airsit.py` against the local app with Playwright and Chromium installed. Run `python3 e2e/airsit_website.py` on the same local build to test the viewer with a generated video stream and a mock NC-SPACES page. All AirSit examples are synthetic.
