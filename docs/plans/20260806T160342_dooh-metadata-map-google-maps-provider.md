# DOOH Metadata Map — Add Google Maps as a Selectable Provider

## Context

The Map tab on `/dooh-metadata` currently renders screens with Leaflet + OpenStreetMap raster tiles (shipped in the previous change; see `plans/20260722T132449_dooh-metadata-map-tab.md`). OSM tiles are keyless and fine for a PoC, but for DOOH work users want to verify a screen really sits at the expected venue — and Google's basemap has richer, more current POI/venue data (shops, transit, business names) plus imagery most users already know how to read.

The user has a Google Maps API key and wants **both** maps available with an in-UI switcher, keeping the existing Leaflet implementation intact rather than replacing it. Defaulting to OSM keeps Google map loads opt-in (they are billed per dynamic map load beyond the free tier).

### Decisions (confirmed with user)
- **Library:** `@vis.gl/react-google-maps` (Google-endorsed, vis.gl/OpenJS governed) + `@googlemaps/markerclusterer` for clustering.
- **API key:** build-time `VITE_GOOGLE_MAPS_API_KEY`, following the existing `VITE_GIT_COMMIT` chain (root `.env` → compose build arg → Dockerfile `ENV` → Vite). Must be restricted by HTTP referrer + API in Google Cloud Console.
- **Provider choice persistence:** `?mapProvider=` URL param + `localStorage`, seeded URL → localStorage → default — mirroring the existing `limit` precedent in `DoohMetadata.jsx`.
- **Map ID:** default to Google's `DEMO_MAP_ID`, overridable via `VITE_GOOGLE_MAPS_MAP_ID` (required by `AdvancedMarker`).

## Key architectural insight

In today's `ScreenMap.jsx` (189 lines), **everything except the `<MapContainer>` block is provider-agnostic**: the fetch (`buildPath`), `markers` memo, `skipped` count, cap/no-coords banners, error/loading states, and the ref-measured dynamic height. Only lines ~146-170 plus the module-scope Leaflet CSS imports and default-icon patch are Leaflet-bound.

**Critical:** those module-level Leaflet side effects (`import 'leaflet/dist/leaflet.css'`, the `L.Icon.Default` patch) must **move out** of `ScreenMap.jsx` into the Leaflet body. Otherwise a user who picks Google still downloads Leaflet's ~200 KB chunk, defeating the split.

## Implementation

### 1. Dependencies — `frontend/package.json`
Add `@vis.gl/react-google-maps` and `@googlemaps/markerclusterer`. Run `npm install`.

### 2. Config — `frontend/src/constants/mapConfig.js`
Restructure into three groups, keeping the file as the single basemap seam:
- **Provider-agnostic:** `DEFAULT_CENTER`, `DEFAULT_ZOOM`, `MAP_MARKER_CAP`, `FIT_MAX_ZOOM` (16, currently inline in `FitBounds`).
- **OSM/Leaflet:** existing `TILE_URL`, `TILE_ATTRIBUTION`, `MAX_ZOOM` (unchanged).
- **Google:** `GOOGLE_MAPS_API_KEY = import.meta.env.VITE_GOOGLE_MAPS_API_KEY || ''`, `GOOGLE_MAPS_MAP_ID = import.meta.env.VITE_GOOGLE_MAPS_MAP_ID || 'DEMO_MAP_ID'`, and `GOOGLE_MAPS_AVAILABLE = Boolean(GOOGLE_MAPS_API_KEY)`.
- **Registry:** `MAP_PROVIDERS = [{ id: 'osm', label: 'OpenStreetMap' }, { id: 'google', label: 'Google Maps' }]` and `DEFAULT_MAP_PROVIDER = 'osm'`.

Follow `useVersionCheck.js`'s idiom: read `import.meta.env` once at module scope with a `||` fallback.

### 3. Split the map bodies — new `frontend/src/components/map/`
- **`LeafletScreenMap.jsx`** — move the existing `<MapContainer>` block here verbatim, *along with* the three vendor CSS imports, the three marker-image imports, the `L.Icon.Default` patch, and the `FitBounds` / `ResizeHandler` helpers. Props: `{ markers, loadId }`.
- **`GoogleScreenMap.jsx`** — new. `<APIProvider apiKey={GOOGLE_MAPS_API_KEY} libraries={['marker']}>` → `<Map mapId={GOOGLE_MAPS_MAP_ID} defaultCenter defaultZoom gestureHandling="greedy">`. Clustering is done **imperatively** in a `useMap()` child: build `AdvancedMarkerElement`s in one effect and hand them to `new MarkerClusterer({ map, markers })`, cleaning up with `clearMarkers()` on change. This avoids reconciling 2000 React marker elements and mirrors the perf posture of the Leaflet side. A `FitBounds` equivalent calls `map.fitBounds(new google.maps.LatLngBounds(...))`. Pin clicks set selected-screen state rendered via `<InfoWindow>`. No resize handler needed — Google handles container resize itself.
- **`ScreenPopupContent.jsx`** — extract the current popup body (screen id, `fmtPublisher`, city/region/country join, venue type, coords) so both providers render identical popup content. Reuses `fmtPublisher` from `src/utils/format.js`.

Both bodies are `lazy()`-imported by `ScreenMap` so only the chosen provider's chunk downloads.

### 4. Container — `frontend/src/components/ScreenMap.jsx`
Keep all data/chrome logic. Changes:
- Accept new props `provider` and `onProviderChange` (parent-owned, consistent with how `country`/`publisherId` already flow from `DoohMetadata`).
- Remove all Leaflet imports/side effects (moved in step 3).
- Render a **segmented provider switcher** above the map, matching the `groupByToggle` idiom in `ReportingTab.jsx:61-84` (container `{display:flex, border:'1px solid #d1d5db', borderRadius:4, overflow:'hidden'}`; active button `background:'#1a1a2e', color:'#fff'`; inactive `#fff`/`#374151`; disabled `#9ca3af`). Label it "Basemap:" using `tableStyles.pageInfo`. Place it in normal flow above the map — not overlaid — to avoid colliding with the existing `updating` badge at `top:10 right:10 zIndex:1000`.
- **Disable the Google option when `!GOOGLE_MAPS_AVAILABLE`**, with a `title` explaining the key isn't configured, so a missing key degrades gracefully instead of rendering a broken map.
- Wrap the chosen body in `<Suspense>` and pass `{ markers, loadId }` plus the measured height.
- Keep the `wrapRef`/`mapHeight` measurement and the `loadId` re-key mechanism as-is.

### 5. Provider state — `frontend/src/pages/DoohMetadata.jsx`
- Seed with a `providerFromParams(searchParams)` helper mirroring `limitFromParams` exactly: URL → `localStorage('dooh-metadata-map-provider')` → `DEFAULT_MAP_PROVIDER`, validated against `MAP_PROVIDERS.map(p => p.id)` (whitelist check also neutralises junk values).
- **Add `mapProvider` to the existing `setSearchParams` write-back effect and its dependency array.** That effect rebuilds `URLSearchParams` from scratch, so a param not listed there gets erased on the next filter keystroke. Use the "omit when default" idiom (like `page > 1`): only `set` it when `!== DEFAULT_MAP_PROVIDER`.
- Write `localStorage` in the change handler only, never in an effect (matching `handleLimitChange`).
- Pass `provider` / `onProviderChange` down to `<ScreenMap>`.

### 6. Env plumbing (mirrors the `GIT_COMMIT` chain exactly)
- **`compose.yaml`** — under `ui.build.args`: `GOOGLE_MAPS_API_KEY=${GOOGLE_MAPS_API_KEY:-}` and `GOOGLE_MAPS_MAP_ID=${GOOGLE_MAPS_MAP_ID:-DEMO_MAP_ID}`.
- **`frontend/Dockerfile`** — `ARG`s + `ENV VITE_GOOGLE_MAPS_API_KEY=$GOOGLE_MAPS_API_KEY` / `ENV VITE_GOOGLE_MAPS_MAP_ID=$GOOGLE_MAPS_MAP_ID`, placed with the existing ARGs *after* `npm install` (preserves dependency-layer caching) and before `RUN npm run build`.
- **`.env.example`** — add `GOOGLE_MAPS_API_KEY=your_google_maps_browser_key_here` (+ optional `GOOGLE_MAPS_MAP_ID=`). The real value goes in the root `.env`, which compose auto-loads; **no Makefile change needed**.
- **Local dev** (`npm run dev`) does *not* read the root `.env` — Vite's `envDir` is `frontend/`. So dev needs `frontend/.env` with the **`VITE_`-prefixed** names (there's no Dockerfile renaming hop in dev). `frontend/.env` is already covered by the bare `.env` line in `.gitignore`.
- **`.gitignore` hardening:** the current bare `.env` pattern does **not** cover `.env.local`, so a dev key placed there would be committable. Widen to `.env*` with `!.env.example`.
- **`README.md`** — document both new vars in the existing "Create a `.env` file" section, and note the key must be referrer-restricted.

### 7. Docs
- `CHANGELOG.md` **and** `frontend/public/CHANGELOG.md` (kept identical; the root copy is copied into `public/` at Docker build) — add a Features entry under a new dated heading.
- `CLAUDE.md` — extend the map bullet to mention the two providers and the `mapProvider` param.

## Files
| File | Change |
|---|---|
| `frontend/package.json` | add `@vis.gl/react-google-maps`, `@googlemaps/markerclusterer` |
| `frontend/src/constants/mapConfig.js` | provider registry + Google key/mapId + agnostic constants |
| `frontend/src/components/ScreenMap.jsx` | container only; switcher UI; drop Leaflet side effects |
| `frontend/src/components/map/LeafletScreenMap.jsx` | **new** — existing Leaflet body + CSS/icon side effects |
| `frontend/src/components/map/GoogleScreenMap.jsx` | **new** — vis.gl Map + imperative MarkerClusterer + InfoWindow |
| `frontend/src/components/map/ScreenPopupContent.jsx` | **new** — shared popup body |
| `frontend/src/pages/DoohMetadata.jsx` | provider state, URL write-back, localStorage |
| `compose.yaml`, `frontend/Dockerfile`, `.env.example`, `.gitignore`, `README.md` | key plumbing |
| `CHANGELOG.md`, `frontend/public/CHANGELOG.md`, `CLAUDE.md` | docs |

## Verification
1. `cd frontend && npm install`; add `VITE_GOOGLE_MAPS_API_KEY=…` to `frontend/.env`; `npm run dev`.
2. Open `/dooh-metadata/map` → the **Basemap** switcher shows OpenStreetMap (active) and Google Maps.
3. Filter to a country with screens → OSM pins cluster as before (**regression check:** the existing Leaflet behaviour must be unchanged).
4. Switch to **Google Maps** → Google basemap loads, pins cluster, clicking a pin opens an InfoWindow with the same fields as the Leaflet popup. Confirm shops/transit/venue names are visible at high zoom.
5. Reload the page → the provider choice persists; the URL carries `?mapProvider=google`; copying that URL into a new tab opens on Google. Switching tabs Table↔Map preserves both filters and provider.
6. **Missing-key path:** temporarily blank the key → the Google option renders disabled with an explanatory tooltip and OSM still works (no broken map, no console explosion).
7. `npm run build` → verify from the chunk list that **Leaflet and Google are in separate lazy chunks** and neither is in the initial `index` chunk.
8. `make up` end-to-end with the key in root `.env`, then confirm at `localhost:3000` that the key was baked in (Google tab works in the container).
