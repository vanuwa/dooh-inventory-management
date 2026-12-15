# DOOH Metadata Page

## Context

The upstream 360Yield Admin API exposes `GET /admin/v1/dooh-metadata` — a list of all DOOH screens/players across publishers. This data is currently inaccessible in the inventory management portal. The goal is a new **DOOH Metadata** page (`/dooh-metadata`) with a paginated grid showing all screen metadata, reachable from the top nav between Publishers and Changelog.

---

## Endpoint Capabilities (from swagger + source)

| Capability | Supported | Notes |
|---|---|---|
| Pagination | Yes (offset+limit) | Default limit=100, max ~10,000 if explicitly passed |
| **Total count in response** | **No** | `DoohMetadataListDTO` only wraps `dooh_metadata_list: []` — no total field |
| Filter: country | Yes | `?country=NL` |
| Filter: publisherId | Yes | `?publisherId=123` |
| Sort | Yes | `?sort=fieldName` / `?sort=-fieldName` |
| Search (text) | No | Not supported |

**Pagination approach:** Because there is no total count in the response, we cannot show "page X of Y". Instead, the backend will add `has_more: true/false` (true when `len(items) == limit`), and the frontend shows **First / Prev / Next** navigation. First and Prev are disabled on page 1 (always known); Next is disabled when `has_more` is false.

---

## Grid Columns

All fields from `DoohMetadataDTO` to display. Complex/nested fields rendered as summaries:

| Column | Field(s) | Notes |
|---|---|---|
| Screen ID | `screen_id` | — |
| Publisher | `publisher_id` / `publisher_name` | Show "Name (ID)" |
| Country | `country_code` | — |
| City | `city` | — |
| Region | `region` | — |
| ZIP | `zip` | — |
| Venue Type | `venue_type_id` | — |
| Location | `lat` / `lon` | "lat, lon" |
| Size | `width` × `height` | "WxH px" |
| Resolution | `resolution_width` × `resolution_height` | "WxH" |
| Duration | `min_duration` / `max_duration` | "min–max s" |
| CPM | `cpm` + `currency_code` | "1.23 USD" |
| Est. Impressions/wk | `estimated_weekly_impressions` | formatted number |
| Multiplier Vendor | `multiplier_vendor` | — |
| Multiplier Source | `multiplier_source_type_id` | — |
| Venue Tax ID | `venue_type_tax_id` | — |
| Allowed Content | `allowed_content` | comma-separated |
| Multipliers | `dooh_multipliers` | count: "N rules" |
| Screen Image | `screen_image_url` | link icon if present |

The table will be horizontally scrollable (overflow-x: auto wrapper, per existing pattern).

---

## Implementation Plan

### Step 1 — Backend handler (`backend/handlers/dooh_metadata.go`)

Create a new file following the exact same struct+constructor pattern as `handlers/bulk_upload_jobs.go` and `handlers/publishers.go`.

```go
type DoohMetadataHandler struct { cfg *config.Config }
func NewDoohMetadataHandler(cfg *config.Config) *DoohMetadataHandler
```

**Handler method `DoohMetadata`:**
1. Read `X-Access-Token` from request header.
2. Parse pagination: `page` + `limit` from query (use existing `parsePage()` helper), derive `offset = (page-1)*limit`. Default limit=20.
3. Forward optional filters: `country`, `publisherId`, `sort` directly from query to upstream.
4. Call upstream `GET /admin/v1/dooh-metadata` via `doRequest(...)`.
5. Unmarshal `DoohMetadataListDTO` (`{ "dooh_metadata_list": [...] }`).
6. Compute `has_more = len(items) == limit`.
7. Respond with:
   ```json
   { "items": [...], "page": 1, "limit": 20, "has_more": true }
   ```

### Step 2 — Register route (`backend/main.go`)

- Instantiate `handlers.NewDoohMetadataHandler(cfg)`.
- Register: `mux.HandleFunc("GET /api/dooh-metadata", doohMetadataHandler.DoohMetadata)`.
- No write path needed — read-only, nothing to add to `writeAllowed`.

### Step 3 — Frontend page (`frontend/src/pages/DoohMetadata.jsx`)

Follow the `Publishers.jsx` pattern exactly:
- `useState` for: `items`, `page`, `hasMore`, `loading`, `error`, `country` filter, `publisherId` filter.
- `useEffect` fetches `/dooh-metadata?page=${page}&limit=20[&country=...][&publisherId=...]` via `apiFetch`, with `AbortController`.
- Render `<Layout user={user}>` wrapper.
- Filter controls: country text input + publisher ID number input (no search — not supported upstream).
- Scrollable table with all columns listed above; use shared `tableStyles` from `frontend/src/styles/tables.js`.
- Pagination: custom **First / Prev / Next** buttons (no total pages). First and Prev disabled when `page === 1`; Next disabled when `!hasMore`. Reuse `PaginationControls` style.

### Step 4 — Frontend route (`frontend/src/App.jsx`)

Add between publishers routes and changelog:
```jsx
import DoohMetadata from './pages/DoohMetadata.jsx'
// ...
<Route path="/dooh-metadata" element={<ProtectedRoute><DoohMetadata /></ProtectedRoute>} />
```

### Step 5 — Nav link (`frontend/src/components/Layout.jsx`)

Insert between Publishers and Changelog:
```jsx
<Link to="/publishers" style={s.navLink}>Publishers</Link>
<Link to="/dooh-metadata" style={s.navLink}>DOOH Metadata</Link>
<Link to="/changelog" style={s.navLink}>Changelog</Link>
```

---

## Files to Create / Modify

| Action | File |
|---|---|
| Create | `backend/handlers/dooh_metadata.go` |
| Modify | `backend/main.go` (register route, instantiate handler) |
| Create | `frontend/src/pages/DoohMetadata.jsx` |
| Modify | `frontend/src/App.jsx` (add route + import) |
| Modify | `frontend/src/components/Layout.jsx` (add nav link) |

---

## Verification

1. `cd backend && go build ./...` — confirms Go compiles cleanly.
2. `make up` and navigate to `/dooh-metadata` — grid loads with data.
3. Change page (First/Prev/Next) — verifies offset pagination.
4. Enter a country code filter (e.g. `NL`) — verifies upstream filter is forwarded.
5. Enter a publisher ID — verifies `publisherId` filter.
6. Nav link appears between Publishers and Changelog.
