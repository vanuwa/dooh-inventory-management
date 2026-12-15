# Plan: Clickable Screens Grid with View/Edit Modal

## Context

The Screens tab in `PlacementDetail.jsx` shows a paginated grid of DOOH settings (screens) but rows are not clickable. Other grids in the app (BulkUploadJobsTab, PublisherDetail placements) already have click-to-detail patterns. The goal is to:

1. Make screen rows hoverable and clickable (same visual pattern as `BulkUploadJobsTab`).
2. Open a modal on click showing **all screen properties** in a two-column label/value grid.
3. The modal has two modes:
   - **View mode** — read-only values, "Edit" button at top-right corner.
   - **Edit mode** — all non-ID fields become inputs pre-filled with current values; "Cancel" and "Save" buttons appear at the bottom, outside the grid.
4. On save, PUT the updated screen to the upstream API and update local state.

The upstream API endpoint for updating is `PUT /publisher/v1/placements/{placementId}/dooh-settings` which takes `{ dooh_settings: [PlacementDoohDto] }`. The PUT does a full replace per entry: sending one record in the array updates just that record. All fields must be included in the payload (no partial patch). We wrap the single edited screen in an array.

---

## Files to Modify

| File | What changes |
|---|---|
| `backend/main.go` | Allow PUT for dooh-settings in middleware; add PUT to CORS |
| `backend/handlers/publishers.go` | Handle PUT method in `PlacementDoohSettings` |
| `frontend/src/pages/PlacementDetail.jsx` | Hover/click rows + modal with view/edit modes |

---

## Step 1 — Backend: Allow PUT through middleware

**File:** `backend/main.go`

### `readOnlyMiddleware` (line 52)
Add a new exception alongside the existing bulk-upload-jobs exception:
```go
(strings.HasPrefix(r.URL.Path, "/api/publishers/") && strings.HasSuffix(r.URL.Path, "/dooh-settings"))
```

### CORS header (line 67)
Change:
```
"GET, POST, OPTIONS"
→
"GET, POST, PUT, OPTIONS"
```

---

## Step 2 — Backend: Handle PUT in `PlacementDoohSettings`

**File:** `backend/handlers/publishers.go`, function `PlacementDoohSettings` (line 245)

Change the method guard from "only GET" to allow both GET and PUT. For PUT:

1. Read `r.Body` into bytes.
2. Call `doRequest(h.cfg.ImproveAPIBaseURL, http.MethodPut, "/publisher/v1/placements/"+placementID+"/dooh-settings", accessToken, bodyBytes, "application/json")`.
3. Relay the upstream status code back.
4. If `status == 200`, write the upstream body as the response (Content-Type: application/json). No need to transform — the frontend only needs to know success/failure.

Pattern already used in `handlers/report.go` (line 124, 176) and `handlers/bulk_upload_jobs.go` (line 133) — `doRequest` already handles body forwarding.

---

## Step 3 — Frontend: Hover/Click rows in the Screens grid

**File:** `frontend/src/pages/PlacementDetail.jsx`

### New state variables (add near top of component, alongside existing screen state):
```js
const [selectedScreen, setSelectedScreen] = useState(null)
const [hoveredScreenId, setHoveredScreenId] = useState(null)
const [editMode, setEditMode] = useState(false)
const [editValues, setEditValues] = useState({})
const [saveLoading, setSaveLoading] = useState(false)
const [saveError, setSaveError] = useState('')
```

### Row changes (lines 308–326):
Same pattern as `BulkUploadJobsTab` lines 144–152:
```jsx
<tr
  key={sc.id}
  onClick={() => { setSelectedScreen(sc); setEditMode(false) }}
  onMouseEnter={() => setHoveredScreenId(sc.id)}
  onMouseLeave={() => setHoveredScreenId(null)}
  style={{
    cursor: 'pointer',
    background: hoveredScreenId === sc.id ? '#e8edf2' : (i % 2 !== 0 ? '#fafafa' : undefined),
  }}
>
```

---

## Step 4 — Frontend: Modal implementation

Add the modal JSX after the pagination block (before the closing `</>` of the screens tab).

### Modal structure:
```
Overlay (fixed, darkened backdrop, click to close)
  └─ Modal container (white, 640px max-width, click stops propagation)
       ├─ Header row: "Screen #[id]" title + "Edit" button (view mode only, top-right)
       ├─ Property grid (scrollable two-column table)
       │    ├─ Read-only rows (always): ID, Publisher ID, Placement ID
       │    └─ Editable rows (inputs in edit mode): all other fields
       ├─ Save error message (edit mode only, below grid)
       └─ Footer:
            - View mode: "Close" button (right)
            - Edit mode: "Cancel" button + "Save" button (right)
```

### Property rows to display (in order):

| Label | Field | Editable | Input type |
|---|---|---|---|
| ID | `id` | No | — |
| Publisher ID | `publisher_id` | No | — |
| Placement ID | `placement_id` | No | — |
| Player ID | `player_id` | Yes | text |
| Device ID | `device_id` | Yes | text |
| Screen Image URL | `screen_img_url` | Yes | text |
| Orientation | `orientation` | Yes | text |
| Resolution Width | `resolution_width` | Yes | number |
| Resolution Height | `resolution_height` | Yes | number |
| Venue Type ID | `venue_type_id` | Yes | number |
| Venue Type Tax | `venue_type_tax` | Yes | text |
| Latitude | `lat` | Yes | number |
| Longitude | `lon` | Yes | number |
| Country Code | `country_code` | Yes | text |
| Region | `region` | Yes | text |
| City | `city` | Yes | text |
| Zip | `zip` | Yes | text |
| Address | `address` | Yes | text |
| Width (cm) | `width` | Yes | number |
| Height (cm) | `height` | Yes | number |
| Min Duration (s) | `min_duration` | Yes | number |
| Max Duration (s) | `max_duration` | Yes | number |
| Avg Weekly Audience | `avg_weekly_audience` | Yes | number |
| CPM | `cpm` | Yes | number |
| Currency Code | `currency_code` | Yes | text |
| Allowed Content | `allowed_content` | Yes | text |

### Edit button handler:
```js
function handleEdit() {
  setEditValues({ ...selectedScreen })
  setEditMode(true)
  setSaveError('')
}
```

### Save handler:
```js
async function handleSave() {
  setSaveLoading(true)
  setSaveError('')
  const body = { dooh_settings: [coerceTypes(editValues)] }
  try {
    const res = await apiFetch(
      `/publishers/${publisherId}/placements/${placementId}/dooh-settings`,
      { method: 'PUT', body: JSON.stringify(body) }
    )
    if (!res.ok) {
      const err = await res.json().catch(() => ({}))
      setSaveError(err.message ?? `Save failed (${res.status})`)
      return
    }
    const updated = coerceTypes(editValues)
    setDoohSettings(prev => prev.map(sc => sc.id === updated.id ? updated : sc))
    setSelectedScreen(updated)
    setEditMode(false)
  } catch (err) {
    if (err.message !== 'Unauthorized') setSaveError('Save failed.')
  } finally {
    setSaveLoading(false)
  }
}
```

`coerceTypes` is a small inline helper that converts integer/float fields from string HTML input values back to numbers before sending. Integer fields: `resolution_width`, `resolution_height`, `venue_type_id`, `width`, `height`, `min_duration`, `max_duration`. Float fields: `lat`, `lon`, `avg_weekly_audience`, `cpm`.

### New styles to add to `s` object:
Match existing BulkUploadJobsTab modal styles:
- `overlay`, `modal`, `modalTitle`, `modalRow`, `modalLabel`, `modalValue`, `modalFooter`, `closeBtn`
- `editInput` — full-width text/number input styled like `searchInput` but without `maxWidth`
- `saveBtn` — same as `loadBtn` (dark background)
- `cancelBtn` — same as `csvBtn` (outlined)
- `saveError` — same as `error` style
- `modalHeader` — flex row, space-between, for title + Edit button alignment

---

## Verification

1. `cd backend && go build ./...` — confirms no compile errors.
2. `cd backend && go test ./...` — all existing tests pass.
3. Start dev server (`cd frontend && npm run dev`), navigate to a placement's Screens tab.
4. Hover over a row → background changes to `#e8edf2`.
5. Click a row → modal opens showing all 26 properties in two columns.
6. Click "Edit" → all editable fields convert to inputs with current values pre-filled.
7. Modify a field, click "Save" → row updates in grid, modal returns to view mode showing new value.
8. Click "Cancel" → modal returns to view mode with original values unchanged.
9. Click backdrop or "Close" → modal closes.
