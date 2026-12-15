# Create Placement Feature

## Context

The Publisher Placements tab is read-only — users can view but not create placements. Creating a placement in the upstream SSP API requires three sequential calls: create inventory (site) → create zone → create placement. We want to expose a simple form (Name, URL, Max Defaults, Creative Type=Multiformat) and handle the orchestration invisibly.

## Orchestration Decision: Backend

**Recommendation: backend orchestration** via a new `POST /api/publishers/{id}/placements` endpoint.

Reasons:
- Single API call from the frontend — simpler UX and error handling
- Intermediate IDs (inventory_id, zone_id) never reach the browser
- Rollback (delete orphan inventory on zone/placement failure) is cleanest in Go
- Consistent with existing multi-step backend patterns (user update = read + merge + write)
- Frontend stays unaware of inventory/zone concepts

## Hardcoded Values (not exposed in form)

**Inventory:** `expose_name: true`, `country: "International"`, `inventory_status: true`, `expose_domain: true`, `backup: false`, `tiling: false`, `coppa: false`, `platform_id: 9`, `enable_tag_variables: []`, `iab_categories: []`  
`application_id` and `domain` omitted (swagger marks required but example payload excludes them — test to confirm API accepts without them)

**Zone:** `name: "DOOH"`, `zone_status: true`

**Placement:** `placement_status: true` (active), `placement_type: "multiformat"`, `appnexus: true`, `position: "unknown"`, `primary_size: "1x1 (Pixel)"`  
(Values taken from an existing DOOH placement response. Note: `placement_type` is lowercase `"multiformat"`, not `"Multiformat"`.)

## Implementation Plan

### 1. Backend — `handlers/publishers.go`

Add `CreatePublisherPlacement` handler:

```
Request:  POST /api/publishers/{id}/placements
Body:     { "name": string, "url": string, "max_defaults": int }
Response: upstream placement JSON (201) or error
```

Sequential upstream calls:
1. `POST /publisher/v1/publishers/{id}/inventories` → parse `inventory_id`
2. `POST /publisher/v1/publishers/{id}/inventories/{inv_id}/zones` → parse `zone_id`
3. `POST /publisher/v1/publishers/{id}/inventories/{inv_id}/zones/{zone_id}/placements`

On step 2 failure: best-effort `DELETE /publisher/v1/publishers/{id}/inventories/{inv_id}` then return error.  
On step 3 failure: same cleanup, return error.  
On success: proxy placement response back to client.

Pattern to follow: `CreatePublisherUser` (lines ~439–613 in `handlers/publishers.go`) for request parsing, validation, and `doRequest` usage. `UpdatePublisherUser` for the multi-step fetch+mutate pattern.

### 2. Backend — `main.go`

- Register: `mux.HandleFunc("POST /api/publishers/{id}/placements", publishers.CreatePublisherPlacement)`
- Add to `writeAllowed`: `strings.HasSuffix(path, "/placements")` check within the `/api/publishers/` prefix block (alongside existing `/users` and `/dooh-settings` checks)

### 3. Frontend — `frontend/src/components/CreatePlacementModal.jsx` (new file)

Mirror `CreateUserModal.jsx` structure:
- Fixed overlay modal with header ("Create Placement"), scrollable body, footer (Cancel / Create)
- Form fields:
  - **Name** — text input (required)
  - **URL** — text input (required)
  - **Max Defaults** — number input (required, min 1, default 1)
  - **Creative Type** — disabled text input, value `"Multiformat"`
- On submit: `apiFetch("POST", `/publishers/${publisherId}/placements`, { name, url, max_defaults })`
- Error state displayed in modal on non-2xx response
- On success: call `onCreated("Placement created successfully.")`

### 4. Frontend — `frontend/src/pages/PublisherDetail.jsx`

Pattern: copy how `PublisherUsersTab.jsx` wires its create modal.

- Add `createPlacementOpen` derived from `searchParams.get('create') === '1'` (same URL-reflected pattern)
- Add `openCreatePlacement` / `closeCreatePlacement` functions using `setSearchParams`
- Add `placementRefreshKey` state (increment on success to re-fetch the placements list)
- In the placements tab header row: add a `"Create Placement"` button aligned top-right, outside the table, above the search/filter controls — same visual placement as the Users tab button
- Conditionally render `<CreatePlacementModal publisherId={id} onClose={closeCreatePlacement} onCreated={handlePlacementCreated} />`
- `handlePlacementCreated`: close modal + set success message + increment refreshKey

## Critical Files

| File | Change |
|---|---|
| `backend/handlers/publishers.go` | New `CreatePublisherPlacement` handler (~60–80 lines) |
| `backend/main.go` | Route registration + writeAllowed update |
| `frontend/src/components/CreatePlacementModal.jsx` | New modal component |
| `frontend/src/pages/PublisherDetail.jsx` | Button + modal wiring in placements tab |

## Verification

1. `make up` (or `make rebuild-api && make rebuild-ui`)
2. Navigate to a Publisher → Placements tab
3. Confirm "Create Placement" button appears top-right, outside the grid
4. Click → modal opens with Name, URL, Max Defaults, Creative Type (disabled "Multiformat")
5. Fill fields → click Create → verify success message and new placement appears in grid
6. Test: leave Name empty → confirm validation error shown in modal
7. Test: backend step failure simulation (invalid publisher ID) → confirm modal shows error, no orphan created
