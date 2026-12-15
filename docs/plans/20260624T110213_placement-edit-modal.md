# Plan: Edit Placement (Name, URL, Max Defaults)

## Context
The PlacementDetail page currently shows placement metadata (name, site URL, max defaults) read-only. Users need to edit these three fields. This requires a new backend handler that orchestrates two upstream calls, and a new modal in the frontend mirroring the CreatePlacementModal design.

## Upstream API calls required

When Name changes: two upstream calls are needed because during creation, both the **inventory** and the **placement** are given the same name.

| What changed | Upstream calls |
|---|---|
| URL and/or Max Defaults only | `PUT /publisher/v1/publishers/{publisherId}/inventories/{inventoryId}` |
| Name (with or without others) | Above inventory call **+** `PUT /publisher/v1/publishers/{publisherId}/inventories/{inventoryId}/zones/{zoneId}/placements/{placementId}` |

Strategy: always call both upstream endpoints regardless — inventory update carries `{name, url, max_defaults}`, placement update carries `{name}` only. Simpler than conditional logic.

The backend fetches the current placement first (reusing `GetPublisherPlacement` logic) to get `inventory_id` and `zone_id` (both are on the `PublisherPlacement` struct).

---

## Step 1 — Backend: New handler `UpdatePublisherPlacement`

**File:** `backend/handlers/publishers.go`

Add after `CreatePublisherPlacement` (around line 989).

Extract a private helper `fetchPlacementByID` from the existing `GetPublisherPlacement` logic (lines 307–366) to avoid duplicating the upstream search + ID-match logic. It returns `*PublisherPlacement, error`.

Handler logic:
1. Decode `{name, url, max_defaults}` from request body; validate (name/url required, max_defaults ≥ 1).
2. Call `fetchPlacementByID` to get `inventory_id` and `zone_id`.
3. `PUT /publisher/v1/publishers/{publisherId}/inventories/{inventoryId}` — payload: `{name, url, max_defaults}`.
4. `PUT /publisher/v1/publishers/{publisherId}/inventories/{inventoryId}/zones/{zoneId}/placements/{placementId}` — payload: `{name}`.
5. Return the placement update response (or an error JSON if either call fails).

## Step 2 — Backend: Register route + writeAllowed

**File:** `backend/main.go`

Add route (after the existing POST create, line ~36):
```go
mux.HandleFunc("PUT /api/publishers/{id}/placements/{placementId}", publishersHandler.UpdatePublisherPlacement)
```

Update `writeAllowed` (lines 89–94) to also allow PUT on paths that contain `/placements/` but not `/dooh-settings`:
```go
// existing
strings.HasSuffix(path, "/placements")
// add
(strings.Contains(path, "/placements/") && !strings.Contains(path, "/dooh-settings"))
```

## Step 3 — Frontend: New `EditPlacementModal.jsx`

**File:** `frontend/src/components/EditPlacementModal.jsx`

Mirrors `CreatePlacementModal.jsx`. Key differences:
- Props: `publisherId`, `placementId`, `placement` (for pre-filling), `onClose`, `onSaved`
- Pre-fills: `name = placement.name`, `url = placement.inventory_url`, `maxDefaults = placement.max_defaults`
- HTTP method: `PUT /publishers/{publisherId}/placements/{placementId}`
- On success: calls `onSaved({ ...placement, name, inventory_url: url, inventory_name: name, max_defaults: maxDefaults })` so parent can update its state without a refetch
- Button label: "Save", title: "Edit Placement"
- Same validation rules as create (name/url required, max_defaults ≥ 1)
- Reuse `modalStyles` from `CreateUserModal.jsx` (same import as CreatePlacementModal)

## Step 4 — Frontend: Wire into `PlacementDetail.jsx`

**File:** `frontend/src/pages/PlacementDetail.jsx`

1. Import `EditPlacementModal` at the top.
2. Add `const [editOpen, setEditOpen] = useState(false)` near existing modal state (~line 87).
3. Add "Edit" button in the card header (`s.cardHeader`, line 300–302) next to the ID span.
4. Render `<EditPlacementModal>` when `editOpen`:
   - `onClose`: sets `editOpen(false)`
   - `onSaved(updated)`: merges `updated` into `fetchedPlacement` state, closes modal
5. Add `editBtn` style to the local styles object — small secondary button matching the existing palette (`#4338ca` border, white bg, small padding).

Card header target:
```jsx
<div style={s.cardHeader}>
  <span style={s.cardId}>ID: {placement.id}</span>
  <button style={s.editBtn} onClick={() => setEditOpen(true)}>Edit</button>
</div>
```

---

## Verification

1. `cd backend && go build ./...` — no compile errors
2. `cd frontend && npm run dev` — dev server starts
3. Navigate to a placement detail page → "Edit" button visible in the info card
4. Click "Edit" → modal opens with current name, URL, max defaults pre-filled
5. Change name → save → card shows new name in title and in the Site row (`inventory_name`)
6. Change URL or max defaults only → save → card updates without affecting placement name
7. Cancel → no changes applied, card unchanged
8. Network tab: confirm two upstream PUT calls fire on save (inventory + placement)
