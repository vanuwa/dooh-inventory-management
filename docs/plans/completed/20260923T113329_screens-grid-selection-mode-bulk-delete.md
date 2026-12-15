# Screens Grid: Selection Mode and Bulk Delete

## Overview

Add the ability to delete DOOH screens from the Placement → Screens tab, using the upstream
inventory API's new admin-only bulk `DELETE .../dooh-settings?ids=...` endpoint.

- A **Select** toggle on the Screens toolbar enters selection mode: a checkbox column appears
  before ID, and a red **Delete (N)** button becomes active once at least one row is ticked.
- Selection persists across pages, search and status-filter changes, so a user can collect screens
  from several pages into one deletion. Search and filter stay live; Create Screen, Download CSV and
  Refresh are disabled while selecting.
- Clicking Delete opens a wide confirmation dialog listing every selected screen (ID, Player ID,
  Status, Placement ID, Publisher, Country) with a checkbox per row so the user can untick some
  before confirming. Buttons: **Cancel** and **Confirm Deletion**.
- On confirm the UI calls the Go proxy, which passes the query verbatim to the upstream API.
  Upstream validation errors (unknown id, concurrent delete, 404) are shown inside the dialog with
  their upstream description; a 403 for non-admins shows whatever body the service or gateway
  returns, or a generic "Delete failed (403)" if it has none. The dialog stays open so the user can
  adjust and retry. On success the dialog
  closes, deleted ids leave the selection, the grid refetches, and selection mode stays on until
  the user clicks **Done**.

## Context (from discovery)

**Upstream API** (already live in `360yield-api-inventory`; docs at
`/Users/ivan/workspace/azerion/improve-digital/360yield-api/360yield-api-inventory/docs/dooh-settings-api-docs.md`):

- `DELETE /publisher/v1/placements/{placementId}/dooh-settings?ids=1,2,3`
- Admin-only (`ADMINISTRATOR` module); a non-admin gets `403 Forbidden`.
- `ids` is comma-separated; max 1000 values (`placement.dooh.delete.selector.limit`).
- **All or nothing**: any unknown id → `400` with `placement.dooh.unknown`, nothing deleted.
- Not idempotent: repeating the call → `400 placement.dooh.unknown`. A row deleted underneath by a
  concurrent request → `400 placement.dooh.delete.concurrent`. Unknown placement → `404`.
- Success: `200 OK` with `{"dooh_settings":[ ...full deleted objects... ]}`. Hard delete.
- Error body: `{"type":"ValidationException","messages":[{"error_code":"...","property_name":"ids","description":"..."}]}`.
- The UI uses only the `ids` selector, never `player_ids`.

**Files involved in this repo:**

- `backend/main.go` — route registration (`mux.HandleFunc("PUT /api/publishers/{publisherId}/placements/{placementId}/dooh-settings", ...)` at line 44), `writeAllowed` (already permits any method on paths ending in `/dooh-settings`), `corsMiddleware` (`Access-Control-Allow-Methods` currently `GET, POST, PUT, OPTIONS`).
- `backend/handlers/publishers.go` — `proxyDoohSettings(w, r, method)` (~line 1146) builds the upstream path and forwards the body; `PutPlacementDoohSettings` / `PostPlacementDoohSettings` are two-line wrappers.
- `backend/handlers/proxy.go` — `doRequest`, `writeProxyResponse` (passes upstream status + body through verbatim).
- `backend/server_test.go` — `mockUpstream`, `appServer`; patterns in `TestPutPlacementDoohSettings_Success` (~line 740) and `TestUpdatePublisherPlacement_ProxiesUpstreamValidationError` (~line 1238). `TestReadOnly_BlocksDelete` targets `/api/user/details` and stays valid.
- `frontend/src/pages/PlacementDetail.jsx` — Screens tab: state (`doohSettings`, `page`, `search`, `statusFilter`, `loading`, `screensTick`), toolbar controls (~lines 484–507: search input, status select, Create Screen, Download CSV, Refresh), grid (~lines 518–580, row `onClick` opens the detail modal via `?screen=` param), `handleCreate` (error parsing at lines 348–350 reads `errData.message` and `errData.errors[]`), `handleSave` (lines 386–387 read `errData.message`), styles object `s`.
- `frontend/src/components/EditPlacementModal.jsx` — modal pattern to follow: `({ publisherId, placementId, ..., onClose, onSaved })`, overlay + modal inline styles, Cancel/primary button row, `submitting` state.
- `frontend/src/components/StatusBadge.jsx` — `<StatusBadge active={bool} />` for the Status column.
- `frontend/src/utils/format.js` — `fmtPublisher(id, name)` → `"Name (id)"`; reuse for the Publisher column.
- `frontend/src/api.js` — `apiFetch(path, options)` attaches `X-Access-Token`, handles 401 refresh; supports any method.

**Conventions observed:** Go stdlib only, no external deps; inline style objects (no CSS files);
tabs/modals URL-reflected; server-side pagination with 20/page default, 100 max; frontend has no
test runner (verification = `npm run build` + manual walkthrough); `CHANGELOG.md` dated sections
with `### Features` / `### Improvements`; `CLAUDE.md` documents routes and key implementation details.

## Development Approach

- **testing approach**: Regular (code first, then tests) for the Go backend. Frontend has no test
  runner; each frontend task ends with `npm run build` and the listed manual checks.
- complete each task fully before moving to the next
- make small, focused changes; match existing style (inline styles, existing `s.*` naming)
- **CRITICAL: every backend task MUST include new/updated tests** in `backend/server_test.go`
  covering success and error paths
- **CRITICAL: all tests must pass before starting next task** (`cd backend && go test ./...`)
- **CRITICAL: update this plan file when scope changes during implementation**
- do not touch the detail modal's view/edit flow or the CSV download beyond disabling buttons

## Testing Strategy

- **unit tests**: `backend/server_test.go` for the new DELETE route (success passthrough, upstream
  error passthrough). Run with `cd backend && go test ./...`.
- **frontend**: no test framework in this project (no e2e either). Verification is
  `cd frontend && npm run build` plus the manual walkthrough listed in Post-Completion.

## Progress Tracking

- mark completed items with `[x]` immediately when done
- add newly discovered tasks with ➕ prefix
- document issues/blockers with ⚠️ prefix
- update plan if implementation deviates from original scope

## Solution Overview

**Backend — explicit `ids` query forwarding.** One new route, `DELETE /api/publishers/{publisherId}/placements/{placementId}/dooh-settings`,
handled by a new wrapper that reads the `ids` query parameter, validates it against
`^[0-9]+(,[0-9]+)*$` (rejecting anything else with a local 400 before any upstream call), and hands
`"ids=" + value` to the shared `proxyDoohSettings` helper, which gains a `query string` parameter
(PUT/POST pass `""`). This matches the repo's convention of building upstream queries explicitly
(see `GetPlacementDoohSettings`, which allowlists `offset`/`limit`/`search`/`sort`/`status`) rather
than forwarding `r.URL.RawQuery`, keeps the change from leaking into PUT/POST, forwards only the
`ids` selector (never `player_ids`), and preserves the literal comma-separated shape the upstream
expects. Upstream status and body flow back through `writeProxyResponse` exactly as PUT/POST do
today, so every validation error reaches the UI untouched. `DELETE` is added to the CORS allowed
methods so the advertised list stays consistent with the registered routes (requests are same-origin
via the Vite proxy and nginx, so no preflight actually depends on it). No `writeAllowed` change is
needed: it already admits any method on paths ending in `/dooh-settings`.

Why not a JSON body: it would add body parsing plus a DELETE-with-body shape unlike every other
route here, for no functional gain. URL length is a non-issue in practice: ~1000 ids (ten full
pages selected) is the upstream ceiling and roughly the nginx 8 KB request-line default; noted, not
guarded.

**Frontend — selection state in the page, dialog as a component.** `PlacementDetail.jsx` owns
`selectMode`, `selected` (a `Map<id, screen>`), and `deleteConfirmOpen`. Storing the screen object
(not just the id) lets the dialog list rows from earlier pages without refetching. The dialog is
`components/DeleteScreensModal.jsx`, following `EditPlacementModal`, with its own local checked set
so unticking in the dialog does not mutate the grid's selection until confirmation.

A small `formatApiError` helper renders the upstream `messages[]` body as readable lines and
replaces the ad-hoc `errData.message` parsing in `handleSave` and `handleCreate`, which today
collapses real validation errors into "Save failed (400)".

**Admin-only is not enforced client-side.** A non-admin sees the Select button and receives the
upstream 403 rendered in the dialog. Hiding by role would need the user's module from
`/api/user/details` and is out of scope.

## Technical Details

### Backend

`proxyDoohSettings` change (`backend/handlers/publishers.go` ~line 1146): add a `query string`
parameter, appended as `"?" + query` when non-empty. PUT/POST wrappers pass `""`.

```go
func (h *PublishersHandler) proxyDoohSettings(w http.ResponseWriter, r *http.Request, method, query string) {
    ...
    upstreamPath := fmt.Sprintf("/publisher/v1/placements/%s/dooh-settings", placementID)
    if query != "" {
        upstreamPath += "?" + query
    }
    ...
}
```

New wrapper next to `PutPlacementDoohSettings`:

```go
var doohIDsPattern = regexp.MustCompile(`^[0-9]+(,[0-9]+)*$`)

func (h *PublishersHandler) DeletePlacementDoohSettings(w http.ResponseWriter, r *http.Request) {
    ids := r.URL.Query().Get("ids")
    if !doohIDsPattern.MatchString(ids) {
        writeErrorJSON(w, http.StatusBadRequest, "ids must be a comma-separated list of numeric screen ids")
        return
    }
    h.proxyDoohSettings(w, r, http.MethodDelete, "ids="+ids)
}
```

(`writeErrorJSON` already exists in `handlers/`; follow its current signature.) Reading `r.Body`
on a DELETE yields empty bytes; `doRequest` sends an empty reader with a JSON content type, which
the upstream ignores. No special casing.

CORS: `Access-Control-Allow-Methods: GET, POST, PUT, DELETE, OPTIONS`.

### Frontend state (`PlacementDetail.jsx`)

```js
const [selectMode, setSelectMode] = useState(false)
const [selected, setSelected] = useState(() => new Map())   // id -> screen object
const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false)
```

- `toggleSelected(sc)`: new Map; `has(id) ? delete : set(id, sc)`.
- `togglePageSelection()`: if every row on the page is selected → remove all page ids; otherwise add
  all page rows.
- Header checkbox: `checked = pageAllSelected`, `indeterminate` set via `ref` + `useEffect`
  (React has no `indeterminate` prop).
- Select/Done: `Select` → `setSelectMode(true)`; `Done` → `setSelectMode(false); setSelected(new Map())`.
- Effect on `activeTab` change: when leaving `screens`, reset `selectMode`, `selected`,
  `deleteConfirmOpen`. Navigation away unmounts the page, so plain state handles that case.
- `onDeleted(ids)`: remove ids from `selected`, `setDeleteConfirmOpen(false)`, then refetch with
  the rule: `if (page !== 1) setPage(1); else setScreensTick(t => t + 1)`. Resetting to page 1 is
  required because deleting every row on a later page (or enough rows to shrink the total) leaves
  the current page empty, and `PaginationControls` is only rendered when the page has rows, so the
  user would otherwise be stranded on "No screens found." with no way back. Changing `page` already
  triggers the fetch effect, so the tick is only bumped when the page did not change, avoiding a
  double fetch. Select mode stays on.

### Toolbar (order, left → right)

search input · status select · **Select / Done** · **Delete (N)** (only in select mode; disabled when
`selected.size === 0`; red) · Create Screen · Download CSV · Refresh (the last three `disabled`
while `selectMode`).

Below the toolbar, when `selectMode && selected.size > 0`:
`"{N} screen(s) selected across pages"` · `Clear` link → `setSelected(new Map())`.

### Grid

- When `selectMode`: leading `<th>` with the page checkbox and a leading `<td>` per row with a
  controlled checkbox. Exact wiring, to avoid React's controlled-without-`onChange` warning and a
  double toggle:
  ```jsx
  <td style={s.td} onClick={e => e.stopPropagation()}>
    <input type="checkbox" checked={selected.has(sc.id)} onChange={() => toggleSelected(sc)} />
  </td>
  ```
  The `<td>` only stops propagation (so the row `onClick` that opens the detail modal does not
  fire); the `<input onChange>` is the single place that toggles. Row click elsewhere behaves
  exactly as today.
- Header checkbox: `checked={pageAllSelected}` with `onChange={togglePageSelection}`; the
  indeterminate flag is set imperatively with a null guard, since the header unmounts while
  `loading` is true:
  `useEffect(() => { if (headerCbRef.current) headerCbRef.current.indeterminate = pageSomeSelected && !pageAllSelected }, [selected, doohSettings])`.
- Selected rows get a light highlight (e.g. `#e6f0fa`); hover colour still wins.
- When `selectMode` is off the column is not rendered; the default grid is unchanged.

### `utils/formatApiError.js`

```js
// Renders an upstream API error body as display text.
// Prefers messages[] ("prop: description" per line), then errors[], then message, then fallback.
export function formatApiError(errData, fallback) {
  if (Array.isArray(errData?.messages) && errData.messages.length > 0) {
    return errData.messages
      .map(m => [m.property_name, m.description ?? m.error_code].filter(Boolean).join(': '))
      .join('\n')
  }
  if (Array.isArray(errData?.errors) && errData.errors.length > 0) {
    return `${errData.message ?? fallback} — ${errData.errors.join(', ')}`
  }
  // a gateway-level 403/5xx may carry only {type} or a non-JSON body (parsed as {})
  return errData?.message ?? errData?.type ?? fallback
}
```

Call sites: `handleCreate` → `formatApiError(errData, \`Create failed (${res.status})\`)`;
`handleSave` → `formatApiError(errData, \`Save failed (${res.status})\`)`; the dialog →
`formatApiError(errData, \`Delete failed (${res.status})\`)`. Render with `whiteSpace: 'pre-line'`
so multi-line messages show one per line.

### `components/DeleteScreensModal.jsx`

Props: `{ screens, publisherId, placementId, publisherName, onCancel, onDeleted }`.

- Local state: `checked` (`Set` of ids, initialised to all `screens` ids), `submitting`, `error`.
- Layout (overlay + modal like `EditPlacementModal`, but `maxWidth: 1100, width: '95vw'`, body
  `maxHeight: '60vh', overflowY: 'auto'`, no horizontal scroll expected):
  - Title: `Delete {checked.size} screens`
  - Warning: *This permanently deletes the screens below. This cannot be undone.*
  - Table columns: checkbox (header = all/none/indeterminate) · ID · Player ID · Status
    (`StatusBadge`) · Placement ID · Publisher (`fmtPublisher(publisher_id, publisherName)`) · Country.
  - Error block (`pre-line`, red) under the table, hidden when empty.
  - Buttons: `Cancel` (`onCancel`, disabled while submitting) · `Confirm Deletion` (red; disabled when
    `checked.size === 0 || submitting`; shows spinner + `Deleting…` in flight).
- On confirm:
  ```js
  const ids = [...checked]
  const res = await apiFetch(
    `/publishers/${publisherId}/placements/${placementId}/dooh-settings?ids=${ids.join(',')}`,
    { method: 'DELETE' }
  )
  if (!res.ok) { const errData = await res.json().catch(() => ({})); setError(formatApiError(errData, `Delete failed (${res.status})`)); return }
  onDeleted(ids)
  ```
  Network / thrown error (not `Unauthorized`) → `setError('Delete failed.')`. The dialog stays open
  with `checked` intact on any failure, so the user can untick an offending id and retry.

## Implementation Steps

### Task 1: Register DELETE route and proxy the query string

**Files:**
- Modify: `backend/main.go`
- Modify: `backend/handlers/publishers.go`
- Modify: `backend/server_test.go`

- [x] in `backend/handlers/publishers.go`, add a `query string` parameter to `proxyDoohSettings`, appended as `"?" + query` when non-empty; PUT/POST wrappers pass `""`
- [x] add `DeletePlacementDoohSettings` wrapper: read `ids` from the query, validate against `^[0-9]+(,[0-9]+)*$`, respond 400 via `writeErrorJSON` on mismatch, else call `h.proxyDoohSettings(w, r, http.MethodDelete, "ids="+ids)`
- [x] in `backend/main.go`, register `mux.HandleFunc("DELETE /api/publishers/{publisherId}/placements/{placementId}/dooh-settings", publishersHandler.DeletePlacementDoohSettings)`
- [x] in `corsMiddleware`, add `DELETE` to `Access-Control-Allow-Methods`
- [x] write `TestDeletePlacementDoohSettings_Success`: mock upstream at `/publisher/v1/placements/101/dooh-settings` asserts `r.Method == http.MethodDelete` and `r.URL.RawQuery == "ids=1,2"` (RawQuery, not `Query().Get`, so the literal comma shape is verified), returns 200 with two `dooh_settings`; assert status 200 and that the response body equals the mock body. This test runs through `newHandler`, so it also covers `readOnlyMiddleware` admitting DELETE on this path — no separate middleware test needed
- [x] write `TestDeletePlacementDoohSettings_ProxiesUpstreamError`: mock returns 400 with `{"type":"ValidationException","messages":[{"error_code":"placement.dooh.unknown","property_name":"ids","description":"..."}]}`; assert status 400 and body pass through verbatim
- [x] write `TestDeletePlacementDoohSettings_RejectsInvalidIds`: table-driven over `""`, `"abc"`, `"1,,2"`, `"1;2"`; assert 400 and that the mock upstream was never called
- [x] extend the existing `TestPutPlacementDoohSettings_Success` mock with `if r.URL.RawQuery != "" { t.Errorf(...) }` to prove PUT is unaffected
- [x] run `cd backend && go test ./...` — must pass before task 2

### Task 2: Add `formatApiError` helper and use it in save/create

**Files:**
- Create: `frontend/src/utils/formatApiError.js`
- Modify: `frontend/src/pages/PlacementDetail.jsx`

- [x] create `frontend/src/utils/formatApiError.js` per Technical Details (messages[] → errors[] → message → fallback)
- [x] in `handleCreate`, replace the `errData.message` / `errData.errors` parsing (lines ~348–350) with `formatApiError(errData, \`Create failed (${res.status})\`)`
- [x] in `handleSave`, replace `errData.message ?? \`Save failed (${res.status})\`` with `formatApiError(errData, \`Save failed (${res.status})\`)`
- [x] add `whiteSpace: 'pre-line'` to `s.saveError` so multi-line upstream messages render one per line
- [x] run `cd frontend && npm run build` — must pass before task 3

### Task 3: Selection state, toolbar Select/Done and Delete buttons

**Files:**
- Modify: `frontend/src/pages/PlacementDetail.jsx`

- [x] add state `selectMode`, `selected` (`Map`), `deleteConfirmOpen`
- [x] add `toggleSelected(sc)` and `togglePageSelection()` helpers operating on a fresh `Map`
- [x] toolbar: insert **Select / Done** button before Refresh (`Done` clears selection and exits mode)
- [x] toolbar: insert red **Delete (N)** button next to Select/Done, rendered only in `selectMode`, disabled when `selected.size === 0`, `onClick` → `setDeleteConfirmOpen(true)`
- [x] disable Create Screen, Download CSV and Refresh while `selectMode`; leave search input and status select untouched
- [x] add summary line under the toolbar when `selectMode && selected.size > 0`: `"{N} screen(s) selected across pages"` with a `Clear` link
- [x] add an effect that resets `selectMode`, `selected`, `deleteConfirmOpen` when `activeTab` leaves `screens`
- [x] add styles: `selectBtn`, `deleteBtn` (red, disabled variant), `selectionSummary`, `clearLink`
- [x] run `cd frontend && npm run build`; manually confirm toggling Select/Done and button disabling (manual check skipped - not automatable)

### Task 4: Grid checkbox column with page-level select-all

**Files:**
- Modify: `frontend/src/pages/PlacementDetail.jsx`

- [x] when `selectMode`, render a leading `<th>` containing the page checkbox: `checked={pageAllSelected}`, `onChange={togglePageSelection}`, `ref={headerCbRef}`
- [x] set `headerCbRef.current.indeterminate` in a `useEffect` (null-guarded, deps `[selected, doohSettings]`) when some but not all page rows are selected
- [x] when `selectMode`, render a leading `<td onClick={e => e.stopPropagation()}>` per row containing `<input type="checkbox" checked={selected.has(sc.id)} onChange={() => toggleSelected(sc)} />` — the td only stops propagation, the input's onChange is the only toggle
- [x] apply a light highlight background to selected rows, keeping the existing hover colour on top
- [x] confirm the column is absent and the grid identical to today when `selectMode` is off (both the `<th>` and `<td>` are wrapped in `selectMode &&`)
- [x] run `cd frontend && npm run build`; manually confirm: checkbox toggles without opening the modal, row click still opens the modal, selection survives page/search/filter changes, header checkbox all/none/indeterminate (manual check skipped - not automatable)

### Task 5: `DeleteScreensModal` component and wiring

**Files:**
- Create: `frontend/src/components/DeleteScreensModal.jsx`
- Modify: `frontend/src/pages/PlacementDetail.jsx`

- [x] create `DeleteScreensModal` with props `{ screens, publisherId, placementId, publisherName, onCancel, onDeleted }`, local `checked` Set initialised to all ids, `submitting`, `error`
- [x] layout per Technical Details: wide modal (`maxWidth: 1100`, `width: '95vw'`), title, warning line, scrollable table (checkbox · ID · Player ID · Status · Placement ID · Publisher · Country), error block, Cancel + red Confirm Deletion
- [x] header checkbox in the dialog: all/none with indeterminate state; per-row checkbox toggles `checked`
- [x] on confirm: `apiFetch` DELETE with `?ids=` comma-joined; non-2xx → `setError(formatApiError(...))` and keep dialog open; thrown non-`Unauthorized` error → `'Delete failed.'`; 2xx → `onDeleted(ids)`
- [x] in `PlacementDetail.jsx`, render `<DeleteScreensModal>` when `deleteConfirmOpen`, passing `[...selected.values()]`; `onCancel` → close; `onDeleted(ids)` → remove ids from `selected`, close, then `if (page !== 1) setPage(1); else setScreensTick(t => t + 1)`; stay in select mode
- [x] run `cd frontend && npm run build`; manually confirm the full flow (see Post-Completion) (manual check skipped - not automatable)

### Task 6: Verify acceptance criteria
- [x] verify all requirements from Overview are implemented (Select/Done, Delete (N), disabled buttons, live search/filter, cross-page selection, dialog columns and untick, Cancel/Confirm Deletion, error passthrough, auto refresh, stay in select mode)
- [x] verify edge cases: zero selection disables Delete; unticking every row in the dialog disables Confirm; upstream 400/403/404 bodies render in the dialog; concurrent-delete error leaves selection intact for retry; leaving the Screens tab clears selection
- [x] run full backend test suite: `cd backend && go test ./...`
- [x] run frontend build: `cd frontend && npm run build`
- [x] `go vet ./...` in `backend/` clean

### Task 7: [Final] Update documentation
- [x] `CLAUDE.md`: add `DELETE /api/publishers/{publisherId}/placements/{placementId}/dooh-settings?ids=...   ← bulk delete screens` to the API Routes list
- [x] `CLAUDE.md`: add a Key Implementation Details bullet describing selection mode (persisted `Map` across pages/filters, checkbox-only toggling, `DeleteScreensModal`, query passthrough, admin-only upstream)
- [x] `CLAUDE.md`: note that `formatApiError` is the shared renderer for upstream error bodies
- [x] `CHANGELOG.md`: add a `## 2026-09-23` section with a Features entry for screen deletion and an Improvements entry for readable upstream validation errors on screen save/create
- [x] mark this plan complete (this repo keeps plans flat in `plans/`; no `completed/` move) — plan file left in place; the harness handles any move

## Post-Completion
*Items requiring manual intervention or external systems — no checkboxes, informational only*

**Manual verification** (dev server `npm run dev` against a placement with several pages of screens, logged in as an ADMINISTRATOR user):
- Enter Select mode: checkbox column appears, Create Screen / Download CSV / Refresh disabled, search and status filter still work.
- Tick rows on page 1, change page, tick more, search, tick more: Delete (N) count and summary line reflect the total; header checkbox shows indeterminate correctly.
- Click a row body in select mode: the detail modal opens as before; clicking the checkbox does not open it.
- Delete → dialog lists all selected rows across pages with all columns visible without horizontal scroll at ~1280px width; untick one; Confirm Deletion → dialog closes, grid refetches without those rows, remaining selection still highlighted, still in select mode.
- On page 3, select every row on the page and delete them → grid lands on page 1 with pagination controls visible (not an empty "No screens found." dead end).
- Save/create error rendering (Task 2): edit a screen and set an invalid value the server rejects (e.g. `min_duration` greater than `max_duration`) → the modal shows the upstream `property: description` text instead of "Save failed (400)".
- Force an upstream error: open the same placement in two tabs, delete a screen in tab A, then try to delete it from tab B → dialog shows `ids: …` error and stays open.
- Log in as a non-admin (PUBLISHER module) user: Confirm Deletion shows the 403 body in the dialog.
- Done → selection cleared, column hidden, buttons re-enabled.

**External system updates:**
- None. The upstream DELETE endpoint (SSP-1120) is already released in `360yield-api-inventory` 7.0.33.
- Gateway grants: the 360yield gateway only proxies `DELETE` for roles holding a `DELETE` grant on this resource in `api_role_resource_method`. If the tool's users authenticate via a role without that grant, they will see a gateway 403 in the dialog; that is a configuration matter outside this repo.
