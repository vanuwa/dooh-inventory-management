# Plan: Placement Detail Page with DOOH-Settings Screens Grid

## Context

The `/publishers/:id` page already shows a publisher's placements list. Users need to drill into a placement and see its linked screen data ("dooh-settings"). Each placement can have many screens with a rich set of physical/location/pricing attributes.

The upstream API is `GET /publisher/v1/placements/{placementId}/dooh-settings` (found in `tmp/360yield_inventory_swagger_spec.json`). It supports server-side `search`, `sort`, `offset`/`limit` pagination. The response wrapper key is `dooh_settings`; total count is in `totalNumberOfElemements` (upstream typo, same pattern as publishers list).

Result: a three-level hierarchy — Publishers → Publisher Detail (placements) → Placement Detail (screens grid).

---

## Backend

### Update: `backend/handlers/publishers.go`

Add these structs at the end of the file:

```go
type PlacementDoohItem struct {
    ID                int64   `json:"id"`
    PublisherID       int64   `json:"publisher_id"`
    PlacementID       int64   `json:"placement_id"`
    PlayerID          string  `json:"player_id"`
    DeviceID          string  `json:"device_id"`
    ScreenImgURL      string  `json:"screen_img_url"`
    Orientation       string  `json:"orientation"`
    ResolutionWidth   int32   `json:"resolution_width"`
    ResolutionHeight  int32   `json:"resolution_height"`
    VenueTypeID       int32   `json:"venue_type_id"`
    VenueTypeTax      string  `json:"venue_type_tax"`
    Lat               float64 `json:"lat"`
    Lon               float64 `json:"lon"`
    CountryCode       string  `json:"country_code"`
    Region            string  `json:"region"`
    City              string  `json:"city"`
    Zip               string  `json:"zip"`
    Address           string  `json:"address"`
    Width             int32   `json:"width"`
    Height            int32   `json:"height"`
    MinDuration       int32   `json:"min_duration"`
    MaxDuration       int32   `json:"max_duration"`
    AvgWeeklyAudience float64 `json:"avg_weekly_audience"`
    CPM               float64 `json:"cpm"`
    CurrencyCode      string  `json:"currency_code"`
    AllowedContent    string  `json:"allowed_content"`
}

type placementDoohsWrapper struct {
    DoohSettings            []PlacementDoohItem `json:"dooh_settings"`
    TotalNumberOfElemements int64               `json:"totalNumberOfElemements"`
}

type placementDoohsResponse struct {
    DoohSettings []PlacementDoohItem `json:"dooh_settings"`
    Total        int64               `json:"total"`
    Page         int                 `json:"page"`
    Limit        int                 `json:"limit"`
}
```

Add new handler method **`PlacementDoohSettings`** to `*PublishersHandler`:

- Path param: `placementId` via `r.PathValue("placementId")` — `publisherId` is in the URL for frontend routing but not needed for the upstream call
- Query params: `page` (default 1), `limit` (default 20, max 100), `search` (optional), `sort` (optional)
- Convert page/limit → offset/limit for upstream
- Upstream call: `GET /publisher/v1/placements/{placementId}/dooh-settings?offset=X&limit=X[&search=X][&sort=X]`
- Token refresh via `refreshAndRetry` (same pattern as all existing handlers)
- Unwrap `dooh_settings` array from `placementDoohsWrapper`, return `placementDoohsResponse`

### Update: `backend/main.go`

Add one route (Go 1.22 mux handles the longer path correctly — no conflict with existing `{id}` routes):

```go
mux.HandleFunc("/api/publishers/{publisherId}/placements/{placementId}/dooh-settings", publishersHandler.PlacementDoohSettings)
```

### Update: `backend/server_test.go`

Add constant:
```go
mockDoohSettingsBody = `{"dooh_settings":[{"id":1,"player_id":"PL-001","device_id":"DEV-001","orientation":"LANDSCAPE","resolution_width":1920,"resolution_height":1080,"country_code":"NL","city":"Amsterdam","cpm":5.0,"currency_code":"EUR"}],"totalNumberOfElemements":1}`
```

Add tests:
- **`TestPlacementDoohSettings_Success`**: mock upstream returning `mockDoohSettingsBody`; assert status 200, `dooh_settings` length 1, `total` = 1, `page` = 1
- **`TestPlacementDoohSettings_SearchPassthrough`**: request with `?search=Amsterdam`; assert upstream receives `search=Amsterdam`
- **`TestPlacementDoohSettings_TokenRefresh`**: first upstream call returns 401, then succeeds after refresh; assert `X-New-Access-Token` and `X-New-Refresh-Token` headers returned

---

## Frontend

### Update: `frontend/src/pages/PublisherDetail.jsx`

Make placement rows clickable — in `PublisherDetail`, `id` is the publisher ID from `useParams()`:

```jsx
// In the placements tbody:
<tr
  key={pl.id}
  style={i % 2 !== 0 ? { ...s.rowAlt, cursor: 'pointer' } : { cursor: 'pointer' }}
  onClick={() => navigate('/publishers/' + id + '/placements/' + pl.id, { state: { placement: pl } })}
>
```

Add `useNavigate` to the imports from `react-router-dom`.

### New: `frontend/src/pages/PlacementDetail.jsx`

**Route**: `/publishers/:publisherId/placements/:placementId`

**State**:
- `user` — for Layout header
- `doohSettings[]`, `total`, `page` — server-side paginated list
- `search`, `committedSearch` — debounced 300ms (same pattern as Publishers.jsx)
- `loading`, `error`

**On mount / on [page, committedSearch] change**:
```js
apiFetch(`/publishers/${publisherId}/placements/${placementId}/dooh-settings?page=${page}&limit=${limit}[&search=X]`)
```
With `AbortController` signal (same cancellation pattern as Publishers.jsx).

**Back link**: `← Publisher` → `/publishers/:publisherId`

**Placement name**: read from `useLocation().state?.placement?.name`; fall back to `Placement ${placementId}` when navigated directly by URL.

**Controls above grid**:
- Debounced search input (searches across all fields server-side)
- Pagination Prev/Next (same style as Publishers.jsx)

**Wide scrollable grid** (`overflowX: 'auto'`). Column order:

| Column | Field | Notes |
|--------|-------|-------|
| ID | `id` | |
| Player ID | `player_id` | primary screen identifier |
| Device ID | `device_id` | |
| Orientation | `orientation` | |
| Resolution | `resolution_width × resolution_height` | formatted as "1920×1080" |
| Physical Size | `width × height` | formatted as "W×H", shown as "—" if both 0 |
| Venue Type | `venue_type_id` + `venue_type_tax` | "ID (tax)" |
| Country | `country_code` | |
| City | `city` | |
| Region | `region` | |
| Zip | `zip` | |
| Address | `address` | |
| Duration | `min_duration – max_duration` | formatted as "Xs – Ys" |
| CPM | `cpm` + `currency_code` | formatted as "5.00 EUR" |
| Avg Weekly Audience | `avg_weekly_audience` | formatted with locale number |
| Allowed Content | `allowed_content` | |

Use `limit = 20` as constant. Show "No screens found." when list is empty.

**Style**: inline `const s = { ... }` at bottom of file, matching existing color palette. `th` min-width ~120px to prevent header wrapping on scroll. Alternating rows (`rowAlt: { background: '#fafafa' }`).

### Update: `frontend/src/App.jsx`

Add import and route:
```jsx
import PlacementDetail from './pages/PlacementDetail.jsx'

// Inside Routes:
<Route
  path="/publishers/:publisherId/placements/:placementId"
  element={
    <ProtectedRoute>
      <PlacementDetail />
    </ProtectedRoute>
  }
/>
```

---

## Key Implementation Notes

- **`publisherId` vs `placementId` in handler**: Go's mux uses pattern name from the registered path. Since we're registering `/api/publishers/{publisherId}/placements/{placementId}/dooh-settings`, extract via `r.PathValue("placementId")`. The `publisherId` is available too but unused by the upstream call.
- **`params` query param** (spec marks it required): Spring's `@RequestParam Map<String,String> params` absorbs all query params; the `required:true` is a Spring quirk — passing `offset`, `limit`, `search` alone is sufficient. Do not add a special `params` forwarding step.
- **`totalNumberOfElemements` typo**: upstream response uses this misspelling (same as publishers list). Match it in `placementDoohsWrapper`.
- **Pass placement data via router state**: `{ state: { placement: pl } }` from PublisherDetail so the placement name appears in the breadcrumb without an extra fetch. Falls back gracefully when URL is navigated directly.

---

## Verification

1. `cd backend && go test ./... -count=1` — all tests pass including new `TestPlacementDoohSettings_*`
2. `make up` — rebuild both containers
3. `/publishers` → click publisher → `/publishers/42` — placements rows now have pointer cursor and are clickable
4. Click placement row → `/publishers/42/placements/101` — breadcrumb shows publisher back-link, placement name (from state), screens grid loads
5. Type in search → grid re-fetches with `?search=X` after 300ms debounce
6. Pagination Prev/Next works
7. Navigate directly to `/publishers/42/placements/101` URL — page loads (falls back to "Placement 101" in breadcrumb)
8. Empty state: placement with no screens shows "No screens found."
