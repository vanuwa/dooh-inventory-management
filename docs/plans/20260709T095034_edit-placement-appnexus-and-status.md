# Expose Appnexus and Status on the Placement Edit form

## Context

The placement detail page now displays `Appnexus` (Enabled/Disabled) and already displayed `Status` (Active/Inactive), but neither is editable — `EditPlacementModal.jsx` only lets you change Name, URL, and Max Defaults. The user wants both exposed as editable fields so a placement can be activated/deactivated and have Appnexus toggled directly from the edit form.

Investigation of the upstream Java service (`/Users/ivan/workspace/azerion/improve-digital/360yield-api/360yield-api-inventory`) confirms both are plain fields on the same placement PUT, not separate activate/deactivate endpoints:
- `InventoryPlacementController` / `InventoryPlacementValidatorImpl` — the placement's `PUT` requires the full placement object; `placement_status` is a required boolean (true=ACTIVE, false=INACTIVE), no dedicated activate/deactivate route.
- The `appnexus.forbidden` rule (the bug fixed earlier) is re-validated on every update too (`InventoryPlacementValidatorImpl:193-195`): it rejects `appnexus=true` when `publisher.appnexus` is `false` on the Publisher entity — confirming this is a real per-publisher entitlement, not something we can derive from the placement itself.
- Deactivating a placement (`placement_status=false`) also forces `appnexus` off server-side, and a placement can't have `appnexus=true` while its zone/inventory/placement is inactive. We don't need to replicate this client-side — the upstream validator is authoritative and returns a descriptive error we already know how to surface (added when fixing the create-placement bug).

The backend's `UpdatePublisherPlacement` (`backend/handlers/publishers.go:1017-1137`) already does a GET-full-placement → merge → PUT-back round trip against the placement endpoint (added for the `name` field). Adding `appnexus` and `placement_status` is just adding two more keys to that same merge — no new upstream calls needed.

## Changes

### 1. Backend — `backend/handlers/publishers.go`

- Extend `updatePlacementRequest` (line 1011):
  ```go
  type updatePlacementRequest struct {
      Name            string `json:"name"`
      URL             string `json:"url"`
      MaxDefaults     int    `json:"max_defaults"`
      Appnexus        bool   `json:"appnexus"`
      PlacementStatus bool   `json:"placement_status"`
  }
  ```
- In `UpdatePublisherPlacement`, extend the existing merge into `plData` (line 1120):
  ```go
  plData["name"] = req.Name
  plData["appnexus"] = req.Appnexus
  plData["placement_status"] = req.PlacementStatus
  ```

No new routes, no new upstream calls, no `writeAllowed` changes — this endpoint is already registered and allowed.

### 2. Frontend — `frontend/src/components/EditPlacementModal.jsx`

- Add state seeded from the existing `placement` prop (both fields are already present on it — `placement_status` from the v2 list/search response, `appnexus` from the enrichment call added earlier):
  ```js
  const [active, setActive] = useState(placement.placement_status ?? true)
  const [appnexus, setAppnexus] = useState(placement.appnexus ?? false)
  ```
- Add two checkbox rows after "Max Defaults" (mirroring the `radioLabel` checkbox pattern already used for Appnexus in `CreatePlacementModal.jsx`):
  ```jsx
  <div style={s.fieldRow}>
    <span style={s.fieldLabel}>Status</span>
    <label style={s.radioLabel}>
      <input type="checkbox" checked={active} onChange={e => setActive(e.target.checked)} />
      Active
    </label>
  </div>
  <div style={s.fieldRow}>
    <span style={s.fieldLabel}>Appnexus</span>
    <label style={s.radioLabel}>
      <input type="checkbox" checked={appnexus} onChange={e => setAppnexus(e.target.checked)} />
      Enabled
    </label>
  </div>
  ```
- Include both in the PUT body (line 23):
  ```js
  body: JSON.stringify({ name: name.trim(), url: url.trim(), max_defaults: maxDefaults, appnexus, placement_status: active }),
  ```
- Merge both into the `onSaved` object (line 30-36) so the info card reflects the change immediately without a refetch:
  ```js
  onSaved({
    ...placement,
    name: name.trim(),
    inventory_name: name.trim(),
    inventory_url: url.trim(),
    max_defaults: maxDefaults,
    appnexus,
    placement_status: active,
  })
  ```
- Apply the same upstream-validation-message parsing added to `CreatePlacementModal.jsx` for the `placement.appnexus.forbidden` fix, since toggling these fields is now the most likely way to hit that same validator (and its "inactive placement" / other appnexus rules) again:
  ```js
  if (!res.ok) {
    const data = await res.json().catch(() => ({}))
    const upstreamMessage = Array.isArray(data.messages)
      ? data.messages.map(m => m.description).filter(Boolean).join(' ')
      : ''
    setError(upstreamMessage || data.message || `Save failed (${res.status}).`)
    return
  }
  ```

No other files change — `PlacementDetail.jsx`'s info card already reads `placement.placement_status` and `placement.appnexus` and will pick up the new values via the `onSaved` merge.

## Verification

1. `go build ./... && go test ./...` in `backend/` — extend/add a test alongside the existing `TestCreatePublisherPlacement_ForwardsAppnexusFlag` covering `UpdatePublisherPlacement` forwarding `appnexus`/`placement_status` into the placement PUT payload (mock the GET-full-placement + PUT sequence).
2. `npm run build` in `frontend/`
3. `make rebuild-api && make rebuild-ui` (or `make up`)
4. Open a placement's detail page → Edit → confirm "Status" (checked/Active by default) and "Appnexus" checkboxes appear alongside the existing fields, seeded from the placement's current values
5. Toggle Appnexus off and save on a placement where the publisher doesn't have it enabled → confirm save succeeds (previously would have failed at creation-time only, now also exercised via edit)
6. Toggle Status off (deactivate) and save → confirm the info card immediately shows "Inactive" and, per upstream behavior, Appnexus becomes "Disabled" on reload
7. Try enabling Appnexus while also deactivating Status in the same save → confirm the upstream validation description is shown in the modal rather than a generic "Save failed" message
