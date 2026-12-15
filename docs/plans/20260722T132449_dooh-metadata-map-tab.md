# DOOH Metadata — Map Tab

## Context

The `/dooh-metadata` page (`frontend/src/pages/DoohMetadata.jsx`) shows DOOH screens in a paginated, searchable, filterable table. Each screen record already carries coordinates (`lat`/`lon`, nullable `*float64`) plus `city`, `region`, `zip`, `country_code`, `venue_type_id`, `publisher_name`. Ops users want to visually confirm screens sit near the expected venues (malls, bus stops, train stations), which a table can't convey. This adds a second **Map** tab to the same page that plots the filtered screens on an interactive map with venue-rich basemap tiles.

### Decisions (confirmed with user)
- **Engine:** Leaflet + `react-leaflet` + `react-leaflet-cluster` (lightest, matches the app's minimal-deps style; clustering keeps ~2k pins smooth).
- **Basemap (PoC):** OpenStreetMap public raster tiles — no API key, POIs (streets/shops/stops/stations) baked into the imagery. Put the tile URL behind a single config constant so production can swap to self-hosted Protomaps PMTiles or MapTiler later without touching map code.
- **Data scope:** Load the current filtered set (reusing `country`/`publisherId`), cap markers and show a banner if truncated. No viewport/bbox loading — upstream doesn't support it.
- **Backend:** No change for the PoC — reuse `GET /api/dooh-metadata`. Isolate the map fetch in one place so a future dedicated map endpoint (possibly with different filters) is a one-file swap.
- **Routing:** Route-based tabs like `PlacementDetail` — table at `/dooh-metadata`, map at `/dooh-metadata/map`; filters preserved in search params across both.

## Implementation

### 1. Dependencies — `frontend/package.json`
Add runtime deps: `leaflet`, `react-leaflet`, `react-leaflet-cluster`. Run `npm install`.

> **Leaflet + Vite gotcha:** Leaflet's default marker icon images 404 under bundlers. Fix once in the map component by importing the images and reassigning `L.Icon.Default` (import `leaflet/dist/images/marker-icon.png`, `marker-icon-2x.png`, `marker-shadow.png` and `L.Icon.Default.mergeOptions(...)`), or use an `L.divIcon`. Also import `leaflet/dist/leaflet.css` and the cluster CSS from `react-leaflet-cluster`.

### 2. Basemap config seam — new `frontend/src/constants/mapConfig.js`
Export `TILE_URL`, `TILE_ATTRIBUTION`, `MAX_ZOOM`, `DEFAULT_CENTER`, `DEFAULT_ZOOM`, and `MAP_MARKER_CAP` (e.g. `2000`). PoC uses the OSM raster URL `https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png` with proper attribution. Swapping the basemap later = editing this file only.

### 3. Route — `frontend/src/App.jsx`
Add a `/dooh-metadata/map` route rendering `<DoohMetadata />` (mirror the existing `/dooh-metadata` route block at lines 107-114), so both tabs mount the same page component.

### 4. Tabs on the page — `frontend/src/pages/DoohMetadata.jsx`
- Import `tabStyles` from `styles/tabs.js` and `useLocation`/`useNavigate`.
- Derive `activeTab = location.pathname.endsWith('/map') ? 'map' : 'table'` (same idiom as `PlacementDetail.jsx:83`).
- Render a tab bar (`tabStyles.tabBar` / `tab` / `tabActive`) under the `<h1>`, above the filter inputs. Tab buttons `navigate()` between `/dooh-metadata` and `/dooh-metadata/map` **carrying the current search params** (`?country&publisherId`) so filters persist across tabs.
- Keep the **filter inputs visible on both tabs** — they already sync to the URL and feed `debouncedCountry`/`debouncedPublisherId`.
- Conditionally render: `activeTab === 'table'` → existing table + pagination (unchanged); `activeTab === 'map'` → `<ScreenMap country={debouncedCountry} publisherId={debouncedPublisherId} />`.
- The table's page/limit effects are harmless in map mode; leave them as-is (surgical change).

### 5. Map component — new `frontend/src/components/ScreenMap.jsx`
Self-contained; receives `country` and `publisherId` props.
- **Fetch (isolated for future swap):** one function/`useEffect` calling `apiFetch('/dooh-metadata?limit=${MAP_MARKER_CAP}&country=...&publisherId=...')` with an `AbortController` (pattern from `DoohMetadata.jsx:78-95`). Keep this fetch in a single clearly-named function so replacing it with a future `/dooh-metadata/geo` (or map-specific filters) touches only this block.
- **Filtering + counts:** drop items where `lat`/`lon` are `null`; track `skippedNoCoords` count. Read `has_more` to know the set was capped.
- **Banners (cap + warn, matching the app's `s.info`/`s.error` styling):** if `has_more` → "Showing first {MAP_MARKER_CAP} screens — refine the country/publisher filter to narrow the set."; if `skippedNoCoords > 0` → "{n} screens have no coordinates and aren't shown."
- **Map:** `<MapContainer>` (fixed height, e.g. `calc(100vh - 220px)`, full width) with a `<TileLayer url={TILE_URL} attribution={TILE_ATTRIBUTION} maxZoom={MAX_ZOOM} />`.
- **Markers + clustering:** wrap `<Marker>`s in `<MarkerClusterGroup>` (react-leaflet-cluster). Each marker gets a `<Popup>` showing `screen_id`, publisher (`fmtPublisher`-style), `city`/`region`, `venue_type_id`, and `lat, lon`. Optionally a "View image" action reusing the existing preview modal pattern — keep minimal for PoC.
- **Fit bounds:** on load, fit the map to the markers' bounds (fall back to `DEFAULT_CENTER`/`DEFAULT_ZOOM` when empty). Use a child component with `useMap()` since `fitBounds` needs the map instance.
- Loading / error / empty states mirror the table page's `s.info`/`s.error` text.
- Styling via a local inline `const s = {...}` object per the app convention.

### No backend changes
The map reuses `GET /api/dooh-metadata` (already GET, already in the read-only-safe path). No route registration, no `writeAllowed` change.

## Files
- `frontend/package.json` — add `leaflet`, `react-leaflet`, `react-leaflet-cluster`
- `frontend/src/constants/mapConfig.js` — **new**, basemap config seam + cap
- `frontend/src/App.jsx` — add `/dooh-metadata/map` route
- `frontend/src/pages/DoohMetadata.jsx` — tab bar + conditional table/map render
- `frontend/src/components/ScreenMap.jsx` — **new**, Leaflet map + clustering + fetch

## Verification
1. `cd frontend && npm install` — deps resolve.
2. `npm run dev`, log in, open `/dooh-metadata` → Table/Map tab bar appears; Table tab unchanged.
3. Click **Map**, filter by a country/publisher known to have screens (e.g. NL) → pins render, cluster on zoom-out, expand on zoom-in; streets, shops, bus stops and stations are visible in the tiles at high zoom.
4. Click a pin → popup shows screen id, publisher, city, venue type, coordinates.
5. Confirm filters persist when switching tabs (URL keeps `?country`/`?publisherId`).
6. Verify the cap banner appears when the filtered set exceeds `MAP_MARKER_CAP` and the "no coordinates" banner when some screens lack `lat`/`lon`.
7. Empty/loading/error states render sensibly (bad filter, no results).
8. `npm run build` succeeds (Leaflet CSS + marker-icon imports bundle cleanly).
