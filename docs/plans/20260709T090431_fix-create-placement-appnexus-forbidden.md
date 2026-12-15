# Fix: Create Placement fails with `placement.appnexus.forbidden`

## Context

Creating a placement (`POST /api/publishers/{id}/placements`) orchestrates three upstream calls (create inventory → create zone → create placement). The final step's payload hardcodes `"appnexus": true` (`backend/handlers/publishers.go:967`), copied from an unrelated example placement when the feature was built (see `plans/20260615T072722_publisher-placements-create-placement-modal.md`, "Hardcoded Values" section). The upstream API rejects `appnexus: true` for any publisher that doesn't have AppNexus enabled, which is what happened for publisher 2923.

There's no publisher-level endpoint in this codebase (or in the upstream swagger specs under `tmp/`) that exposes whether AppNexus is enabled for a publisher — `appnexus` only exists as a required boolean on the placement itself (`InventoryPlacementDto`). Rather than guess at publisher entitlement, the fix exposes the flag as a UI checkbox so the person creating the placement decides, defaulting to checked (`true`, preserving today's behavior for publishers that do have it enabled).

## Changes

### 1. Backend — `backend/handlers/publishers.go`

- Add `Appnexus bool` to `createPlacementRequest` (around line 843-847):
  ```go
  type createPlacementRequest struct {
      Name        string `json:"name"`
      URL         string `json:"url"`
      MaxDefaults int    `json:"max_defaults"`
      Appnexus    bool   `json:"appnexus"`
  }
  ```
- In `CreatePublisherPlacement`, replace the hardcoded value in `plPayload` (line 967):
  ```go
  "appnexus": req.Appnexus,
  ```
  No other validation needed — the frontend will always send this field explicitly.

### 2. Frontend — `frontend/src/components/CreatePlacementModal.jsx`

- Add state defaulting to checked: `const [appnexus, setAppnexus] = useState(true)`
- Add a field row (between "Max Defaults" and "Creative Type", matching the `radioLabel`/checkbox pattern already used in `CreateUserModal.jsx`):
  ```jsx
  <div style={s.fieldRow}>
    <span style={s.fieldLabel}>Appnexus</span>
    <label style={s.radioLabel}>
      <input
        type="checkbox"
        checked={appnexus}
        onChange={e => setAppnexus(e.target.checked)}
      />
      Enabled
    </label>
  </div>
  ```
- Include it in the POST body (line 32):
  ```js
  body: JSON.stringify({ name: name.trim(), url: url.trim(), max_defaults: maxDefaults, appnexus }),
  ```

- **Show the upstream validation reason on failure.** Right now `handleSubmit`'s error branch (lines 34-37) only reads `data.message`, but this endpoint's upstream failures come back in the SSP's `{type, messages: [{error_code, property_name, description}]}` shape (confirmed via `writeProxyResponse` passing the raw upstream body through — no other modal in the codebase parses this shape yet, so this is local to this component). Update the error branch to prefer the upstream `description`(s):
  ```js
  if (!res.ok) {
    const data = await res.json().catch(() => ({}))
    const upstreamMessage = Array.isArray(data.messages)
      ? data.messages.map(m => m.description).filter(Boolean).join(' ')
      : ''
    setError(upstreamMessage || data.message || `Create failed (${res.status}).`)
    return
  }
  ```

### 3. Display Appnexus on the placement detail page

**Backend — `backend/handlers/publishers.go`**

`GetPublisherPlacement` (line 307) currently makes two upstream calls: a v2 placements search (returns `PublisherPlacement`, no `appnexus` field — confirmed absent from `PublisherPlacementV2Dto` in the upstream swagger) and, softly, an inventory fetch for URL/max_defaults. Add a third soft-fail call mirroring the inventory one, hitting the same single-placement endpoint used elsewhere (`GET /publisher/v1/publishers/{id}/inventories/{invId}/zones/{zoneId}/placements/{placementId}`, which returns the full `InventoryPlacementDto` including `appnexus`):

```go
type placementDetailUpstream struct {
    Appnexus bool `json:"appnexus"`
}
```

After the existing inventory-enrichment block (around line 364), using `found.ZoneID` (already mapped on `PublisherPlacement`):

```go
if found.InventoryID != 0 && found.ZoneID != 0 {
    plDetailPath := fmt.Sprintf("/publisher/v1/publishers/%s/inventories/%d/zones/%d/placements/%s",
        url.PathEscape(publisherID), found.InventoryID, found.ZoneID, placementID)
    plDetailBody, plDetailStatus, _, plDetailErr := doRequest(h.cfg.ImproveAPIBaseURL, http.MethodGet, plDetailPath, accessToken, nil, "")
    if plDetailErr == nil && plDetailStatus == http.StatusOK {
        var plDetail placementDetailUpstream
        if json.Unmarshal(plDetailBody, &plDetail) == nil {
            resp.Appnexus = plDetail.Appnexus
        }
    }
}
```

Add `Appnexus bool` to `PlacementDetailResponse` (line 56-60), alongside `InventoryURL`/`MaxDefaults` — not to `PublisherPlacement`, since the list endpoint never returns this field and shouldn't imply it does.

**Frontend — `frontend/src/pages/PlacementDetail.jsx`**

Add a card row after "Status" (line 435-438), as plain text rather than `StatusBadge` (whose "Active"/"Inactive" wording doesn't fit this flag):

```jsx
<div style={s.cardRow}>
  <span style={s.cardLabel}>Appnexus</span>
  <span style={s.cardValue}>{placement.appnexus ? 'Checked' : 'Unchecked'}</span>
</div>
```

## Verification

1. `make rebuild-api && make rebuild-ui` (or `make up`)
2. Publisher → Placements tab → Create Placement
3. Confirm the new "Appnexus" checkbox appears, checked by default
4. Uncheck it, fill Name/URL/Max Defaults, submit against publisher 2923 → placement should now be created successfully (previously failed with `placement.appnexus.forbidden`)
5. On a publisher known to have AppNexus enabled, leave the checkbox checked and confirm creation still succeeds as before
6. Confirm the created placement appears in the placements grid afterward
7. Repeat step 4 but leave the checkbox checked against publisher 2923 → confirm the modal now shows the upstream description ("If publisher doesn't have appnexus selected...") instead of a generic "Create failed" message
8. Open the newly created placement's detail page → confirm the "Appnexus" row shows "Checked" or "Unchecked" matching what was selected at creation
9. Open an existing (pre-fix) placement's detail page → confirm the "Appnexus" row still renders correctly (reflecting whatever value upstream has for it) without breaking the rest of the info card if the enrichment call fails
