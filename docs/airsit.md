# Viewing the NC-AirSit website in Vigie

On the protected preview choose **Map → NC-AirSit** or open `/?view=airsit`. The panel starts with instructions. Opening it makes no request to NC-SPACES. The website works independently of the track layer.

## iPad and other browsers without tab sharing

1. Choose **Overlay without sharing** (FR **Superposer sans partage**). The same button is available above the website if you used **Load website here**. This loads the official website in a sandboxed frame. No display capture is requested.
2. Select the same airport in Vigie and NC-AirSit. Keep AirSit north up at the default airport view. Check the clock and moving traffic.
3. Vigie automatically prepares the CYUL preset or the saved alignment for the selected airport. If the dashed lines follow the runways, tap **Overlay CYUL** (FR **Superposer CYUL**) once. This keeps custom alignments intact. Vigie uses a fixed viewport and cannot detect zoom or panning inside AirSit.
4. Pinch and pan on Vigie. Adjust opacity to compare the two maps. **Back to AirSit** restores the interactive source without unloading it. The source includes its background and labels. Aircraft cannot be selected on the overlay.
5. **View options** unloads the website and returns to the menu. A background transition, offline event, frame reload or change of airport removes the overlay. Check the source again before tapping the overlay button. Selecting an airport in Vigie cannot change it in AirSit.

If the lines are off, restore the original view in AirSit or use **Adjust alignment** and **Choose points manually**. Airports without a preset or saved points start with **Align**. Tap the three pavement ends in the order shown (06L, 24L, 24R at CYUL). Verify the rings and lines before choosing **Overlay on map** to save these points.

This is an approximate visual test only. The browser isolates the official website. Vigie cannot see its selected airport, check the clock, detect stale traffic or verify alignment, even if the site stops updating or changes its own view. Do not use this display for operational decisions. Return to the source to check. If sign-in or rendering fails inside the frame, open NC-AirSit directly for independent viewing.

Only the position and scale of the original frame change. The embedded viewport stays at a fixed size. The site remains interactive during setup and is inert during review and display. No pixels, messages or credentials are read from the site. Only the three confirmed reference points and the corresponding airport layout are saved in this browser, separately from the desktop video settings. To test locally, run `python3 e2e/airsit_frame.py` with an optional local build URL. Use `AS_WEBKIT=1` for Playwright WebKit. These tests intercept the website request with an isolated synthetic document.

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
3. Vigie looks for the selected airport’s runway layout. On first use, check the three proposed ends and the AirSit clock, then choose **Overlay on map**. The browser remembers that alignment for this airport.
4. If the proposal looks wrong or runways are missing, choose manual alignment. Click the centre of the end of pavement, including any portion preceding a displaced threshold. A diagram highlights each target. At CYUL use 06L, 24L and 24R in that order. Check the result before confirming.
5. On subsequent visits share the AirSit tab again. Vigie reuses the saved alignment only after matching all three landmarks across two new video frames. If the framing changes, check the new proposal or choose **Check again** after recentering the source. A rejected proposal leaves the previous alignment intact.

Pan and zoom in Vigie only. The slider adjusts transparency. Use **Remove overlay** to return to the original tab view. Select **Forget** to clear that airport’s alignment, or **Stop viewing** to end capture. Each browser and deployment has separate storage. If browser storage is unavailable, the overlay can still work for the current session.

Runway detection runs locally in a worker on a reduced grayscale image. It looks for opposite pavement edges along the expected headings and requires the whole layout to fit one scale and translation. A detection never activates a new alignment on its own. Obstructions, a rotated map, a distant airport or low contrast can prevent detection. The detector checks geometry, not airport identity or the age of the underlying tracks.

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
