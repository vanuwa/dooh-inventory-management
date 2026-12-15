# Add `status` (active/inactive) support for DOOH screens/players

## Context

The upstream 360Yield API's `/publisher/v1/placements/{placementId}/dooh-settings` endpoints (GET list, GET item, POST create, PUT update) were recently amended (repo `360yield-api-inventory`, branch `SSP-947-add-status-active-inactive-to-the-dooh-player-record`) to add a `status` field to each DOOH screen/player record. It's a JSON string, `"active"` or `"inactive"` (case-insensitive on input, always lower-case on output):
- **Create**: optional; defaults to `"active"` if omitted.
- **Update**: optional; if omitted, the existing status is **preserved** (never reset to active).
- **List GET** now also accepts `?status=active|inactive` as a filter; the detail GET always includes the field.
- All existing records have already been migrated upstream — every record returned by the API always carries a real `status` value, never absent.

The dooh-inventory-management portal needs to catch up: show status in the Screens grid, let it be set on create (defaulted to active) and changed on edit, and add an all/active/inactive filter (defaulting to active) to the grid.

This only applies to `PlacementDetail.jsx`'s **Screens** tab (backed by `/publishers/{id}/placements/{id}/dooh-settings`), which is the only place with create/edit forms for screens. The separate **DOOH Metadata** page (`DoohMetadata.jsx` / `backend/handlers/dooh_metadata.go`) is read-only, hits a different upstream endpoint (`/admin/v1/dooh-metadata`), and has no bearing on this change — out of scope.

**Design principle — pure passthrough, no defaulting in our code.** The Go backend is a proxy: it forwards whatever the UI sends straight to upstream, and forwards whatever upstream returns straight to the UI, with no synthetic defaults injected on either side. The one exception is the Create-screen form's pre-filled `status: 'active'` field value — that's a UI convenience prefill the user can change before submitting (matching the explicit requirement that new screens default to active), not a fallback masking missing data. Nowhere else — not in the Go handlers, not when opening the edit form — should code invent a status value; every record already has a real one from upstream.

## Backend — `backend/handlers/publishers.go`

1. **Struct field.** In `PlacementDoohItem` (lines 79-106), add `Status string \`json:"status"\`` right after `PlayerID` (line 83). This struct is round-tripped through `json.Unmarshal` → re-`json.Marshal` (via `writeJSON`) for both `GetPlacementDoohSettings` (list) and `GetPlacementDoohSettingItem` (single item) — without this field, `status` from upstream is silently dropped from both responses.
2. **Filter passthrough.** In `GetPlacementDoohSettings` (lines 388-430), after the existing `sort` passthrough block (lines 401-403), add the same pattern for `status` — a straight passthrough, no default value substituted when absent:
   ```go
   if status := r.URL.Query().Get("status"); status != "" {
       params.Set("status", status)
   }
   ```
   Note the local var `status` is scoped inside the `if`, avoiding collision with the outer `status` (upstream HTTP status code) used later in the function.
3. **Write path — no change needed.** `proxyDoohSettings` (lines 1142-1158) forwards the POST/PUT body as raw bytes, so a `"status"` key added by the frontend payload passes through untouched. No changes to `PutPlacementDoohSettings`/`PostPlacementDoohSettings`, and no route/`writeAllowed` changes in `main.go` (dooh-settings routes are already registered and allowlisted).

## Backend tests — `backend/server_test.go`

1. Add `"status":"active"` to `mockDoohSettingsBody` (line 296), after `"player_id":"PL-001"`.
2. In `TestPlacementDoohSettings_Success` (line 516), assert the decoded item includes `status == "active"` — this is the regression guard for the struct round-trip (without the new field, the key silently disappears).
3. Add `TestPlacementDoohSettings_StatusPassthrough`, mirroring `TestPlacementDoohSettings_SearchPassthrough` (lines 562-587) but asserting `r.URL.Query().Get("status") == "inactive"` for a request to `...dooh-settings?status=inactive`.
4. Add `TestPutPlacementDoohSettings_Success`, cloned from `TestPostPlacementDoohSettings_Success` (line 652) but using `http.MethodPut` and a body containing `"status":"inactive"` — locks in verbatim body forwarding for the currently-untested PUT path.

## Frontend — `frontend/src/pages/PlacementDetail.jsx`

1. **`SCREEN_FIELDS`** (lines 14-41): insert `['Status', 'status', true, 'text', false]` right after the `Player ID` row (line 18) — editable in both create and edit (per confirmed UX decision), not required (see edge cases below).
2. **`FIELD_OPTIONS`** (lines 58-60): add `status: ['active', 'inactive']` — no blank option, since the field always has a value.
3. **Create defaults** (lines 175-183, the `initialScreenId === 'new'` branch): add `status: 'active'` to the pre-filled object, alongside `venue_type_tax`, `allowed_content`, etc. — this is the one intentional UI prefill (see the design-principle note above), used only for a brand-new record.
4. **`handleEdit`** (line 304): **no change needed.** Keep `setEditValues({ ...selectedScreen })` exactly as-is — do not add a `status || 'active'` fallback. Every screen returned by the API already has a real status value, so defaulting here would mask/override real data rather than reflect it.
5. **Status filter — state & style**:
   - Add `const [statusFilter, setStatusFilter] = useState('active')` next to `search`/`committedSearch` (line 97) — **default `'active'`**, per the explicit requirement.
   - Add an `s.select` style entry to the `s` object (line 695), copied from `Publishers.jsx`'s `select` style (padding `0.4375rem 0.75rem`, border `1px solid #d1d5db`, borderRadius 4, fontSize `0.875rem`, background `#fff`, cursor `pointer`).
6. **Fetch effect** (lines 211-235): after the `search` append (line 216), add `if (statusFilter) path += \`&status=${statusFilter}\`` (empty string = "All" = no param); add `statusFilter` to the effect's dependency array (line 235). Also add `statusFilter` to the existing page-reset effect's dependency array (line 162: `useEffect(() => { setPage(1) }, [committedSearch])` → `[committedSearch, statusFilter]`).
7. **Controls JSX** (lines 476-493): add a `<select style={s.select} value={statusFilter} onChange={e => { setStatusFilter(e.target.value); }}>` right after the search `<input>` (line 483) and before the `+ Create Screen` button. Option order is **All, Active only, Inactive only** (per review feedback — note this differs from the default *value*, which stays `'active'`; the selected `<option>` is driven by `statusFilter` state regardless of list order):
   ```jsx
   <option value="">All</option>
   <option value="active">Active only</option>
   <option value="inactive">Inactive only</option>
   ```
8. **Table header** (lines 505-523): add `<th style={s.th}>Status</th>` right after `Player ID` (line 508).
9. **Table row cell** (lines 553-568): add a cell right after the `player_id` cell (line 554):
   ```jsx
   <td style={s.td}><StatusBadge active={sc.status === 'active'} /></td>
   ```
   `StatusBadge` is already imported (line 6) and used elsewhere in the app for boolean active/inactive display.
10. **CSV export `cols`** (line 258): insert `'status'` right after `'player_id'`.
11. **CSV export honors the active filters** (`downloadScreensCSV`, lines 243-283): the paginated fetch loop (line 252) currently requests every screen unfiltered. Append the currently-applied `committedSearch`/`statusFilter` to each page request (mirroring how the main fetch effect builds its query string in point 6), so the exported CSV contains only the currently-filtered set of screens, not the full unfiltered list.

## Edge cases / decisions

- **Not a required field**: leaving `required: false` in `SCREEN_FIELDS` means `REQUIRED_FIELDS`/`validateFields` won't block saving a screen whose status is momentarily unset; the create-default keeps it populated for new screens, and every existing screen already has a real value from upstream.
- **`coerceTypes`** (lines 62-78): no change needed — `status` is a plain string, unaffected by the int/float coercion lists.
- Per `CLAUDE.md` convention, add a dated entry to `CHANGELOG.md` for this feature once implemented.

## Verification

1. `cd backend && go build ./... && go test ./...` — confirms the struct field, filter passthrough, and new/updated tests pass.
2. `cd frontend && npm run dev`, then manually: open a placement's Screens tab, confirm the Status column renders, the filter defaults to "Active only" and correctly narrows results, create a new screen and confirm it defaults to Active (and can be set to Inactive), edit an existing screen's status and confirm it persists after save/reload, and confirm the exported CSV only contains rows matching the currently-applied search/status filters.
3. `cd frontend && npm run build` — type/lint sanity check.
