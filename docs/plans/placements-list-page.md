# DOOH Inventory Management — Placements List Page

## Context

The foundation (auth, token refresh, dashboard) is already implemented in `/Users/ivan/workspace/sandbox/dooh-inventory-management/`. The next feature is a **Placements list page** — a full-width table showing every placement across all publishers the user has access to.

**Table columns**: Publisher (id + name), Publisher Status (active/inactive), Placement (id + name), Placement Status (active/inactive).

**API sources**:
- **Publishers** (with status): `GET /admin/v1/publishers` from the legacy admin API — returns `PublisherGridDto[]` with `id`, `name`, `active` (boolean). Same base URL (`https://api.360yield.com`), same Bearer token auth.
- **Placements per publisher**: `GET /publisher/v2/publishers/{publisherId}/placements` from the main API — returns `PublisherPlacementV2Dto[]` with `id`, `name`, `placement_status` (boolean).

**Data flow** (stateless, paginated — Improve API is the source of truth):
1. Frontend sends `GET /api/placements?page=1&limit=20` (defaults if omitted: `page=1`, `limit=20`)
2. Backend translates to `GET /admin/v1/publishers?offset=(page-1)*limit&limit=limit` — fetches only that page of publishers; each has `id`, `name`, `active`
3. For each publisher on that page in parallel (goroutines): `GET /publisher/v2/publishers/{id}/placements`
4. Flatten all placements from that publisher page into a `[]PlacementRow`
5. Return: `{ rows: [...], total_publishers: <totalNumberOfElemements>, page: <page>, limit: <limit> }`

**Note on caching**: Introducing a local cache/store would speed up responses and enable scheduled syncs, but adds stateful infrastructure (a database or cache store) and risks stale data. Given the goal of staying stateless with Improve API as single source of truth, the stateless N+1 fan-out approach is preferred for now.

---

## Implementation Plan

### Step 1 — Backend: new `handlers/placements.go`

New file `backend/handlers/placements.go` (package `handlers`).

**Flat response struct** (what we return to frontend — a JSON array of these):
```go
type PlacementRow struct {
    PublisherID      int64  `json:"publisher_id"`
    PublisherName    string `json:"publisher_name"`
    PublisherStatus  bool   `json:"publisher_status"`  // "active" field from legacy API
    PlacementID      int64  `json:"placement_id"`
    PlacementName    string `json:"placement_name"`
    PlacementStatus  bool   `json:"placement_status"`  // "placement_status" field from publisher API
}
```

**Handler** `PlacementsHandler` with method `Placements(w, r)`:
1. Read `X-Access-Token` + `X-Refresh-Token` from request headers
2. Parse `page` + `limit` query params from the incoming request (defaults: `page=1`, `limit=20`); compute `offset = (page-1) * limit`
3. Call `doRequest("GET", fmt.Sprintf("/admin/v1/publishers?limit=%d&offset=%d", limit, offset), accessToken)` — one call, one page
4. If 401 → refresh token (same pattern as `proxy.go`), retry; set `X-New-*` headers on response
5. Parse `publishers` array + `totalNumberOfElemements`; each publisher has `id` (int64), `name`, `active` (bool)
6. For each publisher on that page, concurrently (goroutines + `sync.WaitGroup`): call `doRequest("GET", fmt.Sprintf("/publisher/v2/publishers/%d/placements", pub.ID), accessToken)`
7. Parse each placements response: `placements` array with `id`, `name`, `placement_status`
8. Accumulate all `PlacementRow` results (mutex-protected), flatten
9. Return `{ rows: [...], total_publishers: N, page: P, limit: L }` as JSON

**Note on code reuse**: `doRequest` is currently a method on `ProxyHandler`. Extract it to a package-level function `doRequest(baseURL, method, path, accessToken string) ([]byte, int, string, error)` in `backend/handlers/proxy.go` (keep as unexported func). Both `ProxyHandler` and `PlacementsHandler` call it.

**Legacy API publishers response shape** (from swagger `PublishersDto` / `PublisherGridDto`):
```json
{
  "publishers": [
    { "id": 42, "name": "My Publisher", "active": true, ... }
  ]
}
```

**Upstream placements response shape** (from swagger `PublisherPlacementsV2Dto`):
```json
{
  "placements": [
    { "id": 123, "name": "Screen A", "placement_status": true, ... }
  ]
}
```

### Step 2 — Backend: wire route in `main.go`

In `backend/main.go`, add:
```go
placementsHandler := handlers.NewPlacementsHandler(cfg)
mux.HandleFunc("/api/placements", placementsHandler.Placements)
```

No changes to middleware — existing `readOnlyMiddleware` already allows GET, existing CORS already exposes token headers.

### Step 3 — Backend: add tests in `server_test.go`

Add to existing `backend/server_test.go`:

- **`Placements_Success`**: mock upstream returns `/admin/v1/publishers` (1 publisher) + `/publisher/v2/publishers/42/placements` (2 placements); assert flat JSON array with 2 `PlacementRow` entries
- **`Placements_TokenRefreshOnExpiry`**: first call to publishers returns 401, refresh succeeds, retry returns data; assert `X-New-Access-Token` header is set
- **`Placements_RefreshFails_Returns401`**: 401 from publishers, refresh also fails → expect 401 response

### Step 4 — Frontend: new `Placements.jsx` page

New file `frontend/src/pages/Placements.jsx`.

- Main content: full-width table with columns: **Publisher**, **Publisher Status**, **Placement**, **Placement Status**
- Loading state: "Loading placements…"
- Error state: inline error message
- Empty state: "No placements found."
- Pagination controls: Prev / Next buttons + current page indicator

**Table column plan**:
| Column | Source |
|--------|--------|
| Publisher | `#<publisher_id> <publisher_name>` |
| Publisher Status | Active / Inactive badge from `publisher_status` boolean |
| Placement | `#<placement_id> <placement_name>` |
| Placement Status | Active / Inactive badge from `placement_status` boolean |

On mount: `apiFetch('/placements?page=1&limit=20')` → parse `{ rows, total_publishers, page, limit }` → render table + pagination controls (Prev / Next buttons, current page indicator).

### Step 5 — Frontend: shared `Layout.jsx` component

New file `frontend/src/components/Layout.jsx`.

Extract the existing header markup directly from `Dashboard.jsx` (reuse the `UserAvatar` component and the `s.header*` styles as-is):
```jsx
export default function Layout({ user, onLogout, children }) { ... }
```

Update `Dashboard.jsx` to use `<Layout>` — zero visual change, just extraction.
`Placements.jsx` uses `<Layout>` too.

Both pages call `GET /api/user/details` on mount for their own user state (feeds the header). No shared cross-page state needed.

### Step 6 — Frontend: wire route + navigation in `App.jsx`

In `frontend/src/App.jsx`:
```jsx
import Placements from './pages/Placements.jsx'
// ...
<Route path="/placements" element={<ProtectedRoute><Placements /></ProtectedRoute>} />
```

Add a nav link in the `Layout` header: "Placements" link pointing to `/placements`, so the user can navigate there from the dashboard. Style it as a nav item, not a button.

---

## Files to Create

| File | Purpose |
|------|---------|
| `backend/handlers/placements.go` | New handler for `GET /api/placements` |
| `frontend/src/components/Layout.jsx` | Shared header + nav wrapper |
| `frontend/src/pages/Placements.jsx` | Placements table page |

## Files to Modify

| File | Change |
|------|--------|
| `backend/handlers/proxy.go` | Extract `doRequest` to package-level func |
| `backend/main.go` | Register `GET /api/placements` route |
| `backend/server_test.go` | Add 3 tests for placements endpoint |
| `frontend/src/App.jsx` | Add `/placements` route |
| `frontend/src/pages/Dashboard.jsx` | Switch to `<Layout>` wrapper |

---

## Verification Steps

1. `make up` — both containers build and start
2. Login → `/dashboard` loads normally (no regression)
3. Click "Placements" nav link → `/placements` loads with table
4. Table shows publisher id + name, publisher status badge, placement id + name, placement status badge
5. Pagination: Prev/Next buttons change the page and reload data
6. Direct navigation to `http://localhost:3000/placements` while logged in → loads (shareable URL)
7. Direct navigation to `http://localhost:3000/placements` while logged out → redirected to `/login`
8. `make down`

---

## Infrastructure Changes

### compose.yaml (rename from docker-compose.yaml + add explicit names)

```yaml
services:
  api:
    build: ./backend
    image: dooh-inventory-api
    container_name: dooh-inventory-api
    ports:
      - "8080:8080"
    environment:
      - IMPROVE_API_BASE_URL=https://api.360yield.com
      - IMPROVE_CLIENT_ID=${IMPROVE_CLIENT_ID}
      - IMPROVE_CLIENT_SECRET=${IMPROVE_CLIENT_SECRET}
      - FRONTEND_ORIGIN=http://localhost:3000
      - PORT=8080

  ui:
    build: ./frontend
    image: dooh-inventory-ui
    container_name: dooh-inventory-ui
    ports:
      - "3000:80"
    depends_on:
      - api
```

### Makefile (add `rebuild-api` / `rebuild-ui`, daemon mode, rename to compose.yaml)

```makefile
.PHONY: up down rebuild-api rebuild-ui

up:
	docker compose up -d --build --force-recreate

down:
	docker compose down --rmi all --remove-orphans

rebuild-api:
	docker stop dooh-inventory-api || true
	docker rm dooh-inventory-api || true
	docker rmi dooh-inventory-api || true
	docker compose up -d --build api

rebuild-ui:
	docker stop dooh-inventory-ui || true
	docker rm dooh-inventory-ui || true
	docker rmi dooh-inventory-ui || true
	docker compose up -d --build ui
```

`make up` — full rebuild and start (daemon mode)
`make down` — stop, remove containers, images, networks
`make rebuild-api` — stop, remove, rebuild and restart the api container only
`make rebuild-ui` — stop, remove, rebuild and restart the ui container only
