# Plan: Publishers Hierarchy Pages

## Context

The current `/placements` page uses a goroutine fan-out: it fetches all publishers then concurrently fetches all their placements, flattening everything into one table. This is expensive and doesn't scale. The user wants to split this into a two-level hierarchy:

1. `/publishers` — paginated list of publishers with search and active filter
2. `/publishers/:id` — single publisher's detail + all its placements with client-side search/filter

Key facts from the actual API response (`GET /admin/v1/publishers?sort=-id&offset=0&limit=10&active=true`):
- **No `created_at` / `modified_at` fields exist** — the swagger spec was misleading. Sort by `-id` (descending = most recently created first) is the correct approach.
- `azerion_owned` (bool) = "Business Type": `true` → "Azerion Owned", `false` → "Third Party"
- `seller_type` (string enum: PUBLISHER / INTERMEDIARY / BOTH) = "Seller Type"
- `supply_provider_name` (optional string) = supply provider, shown when present
- `active`, `business_unit_name` confirmed present
- All search and active-filter params are handled server-side by the upstream API
- The `/placements` fan-out route and page are removed entirely

---

## Backend

### New file: `backend/handlers/publishers.go`

**Structs:**

```go
type PublisherItem struct {
    ID                 int64  `json:"id"`
    Name               string `json:"name"`
    Active             bool   `json:"active"`
    BusinessUnitName   string `json:"business_unit_name"`
    SellerType         string `json:"seller_type"`
    AzerionOwned       bool   `json:"azerion_owned"`
    SupplyProviderName string `json:"supply_provider_name"`
}

type publishersListWrapper struct {
    Publishers              []PublisherItem `json:"publishers"`
    TotalNumberOfElemements int             `json:"totalNumberOfElemements"` // upstream typo
}

type publishersListResponse struct {
    Publishers []PublisherItem `json:"publishers"`
    Total      int             `json:"total"`
    Page       int             `json:"page"`
    Limit      int             `json:"limit"`
}

type PublisherPlacement struct {
    ID           int64  `json:"id"`
    Name         string `json:"name"`
    Active       bool   `json:"placement_status"`
    CreativeType string `json:"type"` // verify exact key from actual v2 API response during implementation
}

type publisherPlacementsWrapper struct {
    Placements []PublisherPlacement `json:"publisher_placements_v2"`
}

type publisherPlacementsResponse struct {
    Placements []PublisherPlacement `json:"placements"`
}

type PublishersHandler struct{ cfg *config.Config }
```

**Handler 1: `GET /api/publishers`**
- Query params: `page` (default 1), `limit` (default 20, max 100), `search` (optional), `active` (optional: `true`/`false`; default `true`)
- Converts page+limit → offset+limit for upstream
- Upstream call: `GET /admin/v1/publishers?limit=X&offset=X&sort=-id[&search=X][&active=X]`
  - Hard-code `sort=-id` (newest publisher ID first = most recently created)
  - Default `active=true` when param omitted
- Token refresh via `refreshAndRetry`
- Returns: `publishersListResponse`

**Handler 2: `GET /api/publishers/{id}`**
- `r.PathValue("id")`
- Upstream call: `GET /admin/v1/publishers/{id}`
- Token refresh via `refreshAndRetry`
- Returns: publisher object as-is (pass through)

**Handler 3: `GET /api/publishers/{id}/placements`**
- `r.PathValue("id")`
- Upstream call: `GET /publisher/v2/publishers/{id}/placements`
- Token refresh via `refreshAndRetry`
- Returns: `publisherPlacementsResponse` (all placements, no pagination)

### Delete: `backend/handlers/placements.go`

### Update: `backend/main.go`

```go
publishersHandler := handlers.NewPublishersHandler(cfg)
mux.HandleFunc("/api/publishers", publishersHandler.Publishers)
mux.HandleFunc("/api/publishers/{id}", publishersHandler.Publisher)
mux.HandleFunc("/api/publishers/{id}/placements", publishersHandler.PublisherPlacements)
// Remove: mux.HandleFunc("/api/placements", ...)
```

Note: Go 1.22+ mux distinguishes `/api/publishers/{id}` from `/api/publishers/{id}/placements` correctly.

### Update: `backend/server_test.go`
- Remove the three `TestPlacements_*` tests (route deleted)
- Add `TestPublishers_Success`: mock publishers list with `azerion_owned`, `seller_type` fields; verify response shape
- Add `TestPublishers_SearchPassthrough`: verify `search` query param forwarded to upstream
- Add `TestPublishers_ActivePassthrough`: verify `active` param forwarded to upstream
- Add `TestPublishers_TokenRefresh`: 401 → refresh → retry
- Add `TestPublisherDetail_Success`: mock single publisher response, verify pass-through
- Add `TestPublisherPlacements_Success`: mock placements for publisher 42; verify `placements` array
- Add `TestPublisherPlacements_TokenRefresh`: same refresh pattern

---

## Frontend

### Delete: `frontend/src/pages/Placements.jsx`

### New: `frontend/src/pages/Publishers.jsx`

State: `user`, `publishers[]`, `total`, `page`, `search` (string, `''`), `activeFilter` (`'true'` / `'false'` / `''`; default `'true'`), `loading`, `error`  
Constants: `limit = 20`

Controls above table:
- Text input: search by publisher name → re-fetch with `&search=X`, reset page to 1
- Select: "Active only" (default) / "All" / "Inactive only" → re-fetch with `&active=X` (omit param when "All"), reset page to 1

Fetch: `apiFetch(\`/publishers?page=${page}&limit=${limit}&sort=-id[&search=X][&active=X]\`)`

Table columns: `#ID`, `Name`, `Business Unit`, `Business Type` (`azerion_owned` → "Azerion Owned" / "Third Party"), `Seller Type`, `Status` badge

Clicking a row: `navigate('/publishers/' + pub.id, { state: { publisher: pub } })`

Pagination: Prev/Next buttons, same pattern as old Placements page.

### New: `frontend/src/pages/PublisherDetail.jsx`

On mount — **two parallel fetches** via `Promise.all`:
1. `apiFetch(\`/publishers/${id}\`)` → publisher details
2. `apiFetch(\`/publishers/${id}/placements\`)` → all placements

Both results set state together after both resolve.

State: `user`, `publisher` (null until fetched), `placements[]`, `loading`, `error`, `placementSearch` (string), `placementActiveFilter` (`'true'` / `'false'` / `''`)

Controls:
- Back link → `/publishers`
- Placement search input (client-side text filter)
- Placement active select: "All" / "Active only" / "Inactive only" (client-side)

Publisher info card (shows once fetched):
- Name, `#ID`, Status badge, Business Unit, Business Type (Azerion Owned / Third Party), Seller Type

Placements table columns: `#ID`, `Name`, `Creative Type`, `Status` badge

Client-side derived list: `placements.filter(/* placementSearch + placementActiveFilter */)` — computed on render.

### Update: `frontend/src/App.jsx`
- Remove `/placements` route and `import Placements`
- Add `/publishers` → `<ProtectedRoute><Publishers /></ProtectedRoute>`
- Add `/publishers/:id` → `<ProtectedRoute><PublisherDetail /></ProtectedRoute>`
- Change catch-all redirect to `/publishers`

### Update: `frontend/src/components/Layout.jsx`
- Replace `<Link to="/placements">Placements</Link>` with `<Link to="/publishers">Publishers</Link>`

---

## Notes

- **Creative Type field name**: `"type"` is a best-guess for the v2 placements API (not in swagger). Verify the actual JSON key from the API response during implementation — same debugging approach as the `publisher_placements_v2` key.
- **Sort**: `sort=-id` confirmed from real API URL; no date fields exist so no date columns displayed.
- **Active filter**: server-side via upstream API (`active=true/false`). Default is `active=true`.
- **Publisher detail data**: parallel fetches mean the card and placements table load simultaneously rather than sequentially.

---

## Verification

1. `cd backend && go test ./... -count=1` — all new tests pass, `TestPlacements_*` removed
2. `make up` — rebuild both containers
3. `/publishers` → shows active publishers, sorted by newest ID first; search and filter controls present
4. Type in search → re-fetches with `?search=X` (verify in network tab)
5. Switch active filter to "All" → re-fetches without `active` param
6. Click publisher → `/publishers/42` — publisher card and placements table load simultaneously
7. Search/filter placements — client-side, instant
8. Navigate directly to `/publishers/42` URL — still loads (parallel fetches fire on mount)
9. `/placements` URL → catch-all redirects to `/publishers`
