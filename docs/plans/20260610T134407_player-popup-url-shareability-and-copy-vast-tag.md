# Plan: Player Popup — URL Shareability + Copy VAST Tag Button

## Context

The Screens tab in `PlacementDetail.jsx` renders a paginated grid of DOOH player/screen records. Clicking a row opens an inline modal with full player details and an optional edit form. Currently the URL does not change when a player popup is opened, making it impossible to share a link to a specific player or bookmark it. Additionally, ops users need a quick way to generate and copy the VAST Tag URL for a given player without manually constructing it.

---

## Improvement #1 — URL Reflects the Open Player Popup

### Approach

Use a `?screen=<id>` **query parameter** (the numeric `id` PK) on the existing `/screens` route. This avoids changing route definitions and doesn't break the existing pathname-based tab detection (`endsWith('/reporting')`).

- Opening popup → `?screen=<id>` appended to URL (via `setSearchParams`)
- Closing popup → query param removed
- Direct URL load with `?screen=<id>` → grid loads normally + popup opens for that screen

#### Problem: screen may not be on the currently loaded page

The grid is server-side paginated (default 20 per page). A screen linked by direct URL could be on page 5 of 300. Fetching pages until found is wasteful. The cleanest solution is a **new backend endpoint** that returns a single screen by its ID.

### Changes Required

#### Backend — `backend/handlers/publishers.go`

Add a handler for `GET /api/publishers/{publisherId}/placements/{placementId}/dooh-settings/{screenId}`.

- Proxy the request upstream to the single-item endpoint (upstream API confirmed to support this)
- Return the item as `{ dooh_setting: { ... } }` (or the upstream shape, normalized to match the list response)

#### Backend — `backend/main.go`

Register the new route:
```go
mux.HandleFunc("/api/publishers/{publisherId}/placements/{placementId}/dooh-settings/{screenId}", handlers.GetDoohSettingItem)
```

#### Frontend — `frontend/src/pages/PlacementDetail.jsx`

1. **Import** `useSearchParams` from `react-router-dom`.
2. **On popup open**: call `setSearchParams({ screen: selectedScreen.id }, { replace: true })` to update URL without adding a history entry.
3. **On popup close** (all close paths — overlay click, Close button, Cancel button): call `setSearchParams({}, { replace: true })` to remove the param.
4. **On mount effect** (runs after first grid load): read `searchParams.get('screen')`. 
   - If present and the screen is already in `doohSettings` → `setSelectedScreen(match)` immediately.
   - If present but not found in the current page → fetch `GET /api/publishers/{publisherId}/placements/{placementId}/dooh-settings/{screenId}`, then `setSelectedScreen(result)`.
   - Do not block the grid render — the popup opens asynchronously once the fetch resolves.

**State dependency**: the "find in current page" check should run after `doohSettings` is populated (inside the `useEffect` that watches `doohSettings` or after the first fetch completes).

#### No changes needed in `App.jsx`

Query params don't require new route definitions.

---

## Improvement #2 — "Copy VAST Tag" Button in Player Popup

### VAST Tag URL Template

```
https://ad.360yield.com/<publisher_id>/advast?p=<placement_id>&player_id=<player_id>&dooh_multiplier=1
```

Fields come from `selectedScreen`: `publisher_id`, `placement_id`, `player_id`.

### Changes Required

#### Frontend — `frontend/src/pages/PlacementDetail.jsx`

**Location**: In the modal header, same row as the "Edit" button.  
**Visibility**: Only when `!editMode` (hidden during editing because `player_id` may change).

1. Add a `copiedVast` boolean state (default `false`) for transient "Copied!" feedback.
2. Add the button adjacent to the Edit button in the modal header row:
   ```jsx
   {!editMode && (
     <button onClick={handleCopyVastTag} style={{ /* match existing button style */ }}>
       {copiedVast ? 'Copied!' : 'Copy VAST Tag'}
     </button>
   )}
   ```
3. `handleCopyVastTag` constructs the URL and calls `navigator.clipboard.writeText()`, then sets `copiedVast = true` and resets it after 2 seconds via `setTimeout`.
4. Reset `copiedVast` to `false` whenever `selectedScreen` changes (i.e., when a different player is opened).

---

## Critical Files

| File | Changes |
|------|---------|
| `frontend/src/pages/PlacementDetail.jsx` | Both improvements — `useSearchParams`, popup URL sync, auto-open on load, Copy VAST Tag button |
| `backend/handlers/publishers.go` | New `GetDoohSettingItem` handler |
| `backend/main.go` | Register new GET route |

---

## Verification

1. **URL sync**: Open a player popup → verify `?screen=<id>` appears in the URL bar. Close popup → verify param is gone.
2. **Shareability**: Copy the URL with `?screen=<id>`, paste in a new tab → grid loads, popup opens with correct player data.
3. **Page boundary**: Use a URL where the screen is NOT on page 1 → popup still opens correctly via the single-item backend fetch.
4. **Copy VAST Tag (view mode)**: Open player popup → "Copy VAST Tag" button visible → click → clipboard contains correct URL like `https://ad.360yield.com/2865/advast?p=23503244&player_id=PIX-INSP-TEST&dooh_multiplier=1`.
5. **Copy VAST Tag hidden in edit mode**: Click Edit → "Copy VAST Tag" button disappears.
6. **Copied! feedback**: Click button → label briefly shows "Copied!" then reverts.
7. **Run `go test ./...`** in `backend/` to confirm backend tests pass after new route is added.
