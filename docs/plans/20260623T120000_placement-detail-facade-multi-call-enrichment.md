# Plan: GetPublisherPlacement Facade — 2-Call Backend Enrichment

## Context

When a user directly accesses a placement URL, the frontend calls `GET /api/publishers/{publisherId}/placements/{placementId}`. The current handler calls `/placements/v1/placements/{placementId}` which returns `InventoryPlacementDto` — missing `inventory_id`, `inventory_name`, `inventory_platform_type_name`. The Site and Platform card rows show `—`.

The fix: replace the single upstream call with a 2-call facade:
1. Use the existing v2 placements list endpoint with `?search={placementId}` — confirmed to return the full `PublisherPlacementV2Dto` including inventory and platform fields.
2. Use the inventory endpoint to enrich with `url` and `max_defaults`.

## Confirmed Upstream Calls

### Call 1 — Placement search (reuses existing endpoint)
```
GET /publisher/v2/publishers/{publisherId}/placements?search={placementId}&limit=20
```
**Response shape** (confirmed from live API):
```json
{
  "publisher_placements_v2": [{
    "id": 23509698,
    "name": "JCPM",
    "placement_status": true,
    "placement_type": "multiformat",
    "position": "unknown",
    "primary_size": "1x1 (Pixel)",
    "inventory_id": 545877,
    "inventory_name": "JCPM",
    "inventory_platform_type_name": "DOOH",
    "zone_id": 17413804,
    "zone_name": "DOOH"
  }]
}
```
Filter the result array by exact `id` match to handle cases where the search returns similar names.

### Call 2 — Inventory detail (conditional on finding placement)
```
GET /publisher/v1/publishers/{publisherId}/inventories/{inventoryId}
```
**Response shape** (confirmed from live API):
```json
{
  "id": 545877,
  "name": "JCPM",
  "url": "jcpm.com.br",
  "max_defaults": 1,
  "platform_id": 9,
  ...
}
```
Extracts `url` and `max_defaults`. Call 2 is sequential after Call 1 (needs `inventory_id`).

## Backend Changes — `backend/handlers/publishers.go`

### 1. New response struct (superset of `PublisherPlacement` + enriched fields)

```go
type PlacementDetailResponse struct {
    ID                        int64  `json:"id"`
    Name                      string `json:"name"`
    PlacementStatus           bool   `json:"placement_status"`
    PlacementType             string `json:"placement_type"`
    Position                  string `json:"position"`
    PrimarySize               string `json:"primary_size"`
    InventoryID               int64  `json:"inventory_id"`
    InventoryName             string `json:"inventory_name"`
    InventoryPlatformTypeName string `json:"inventory_platform_type_name"`
    InventoryURL              string `json:"inventory_url,omitempty"`
    MaxDefaults               int32  `json:"max_defaults,omitempty"`
    ZoneID                    int64  `json:"zone_id"`
    ZoneName                  string `json:"zone_name"`
}
```

### 2. New internal struct for inventory upstream response

```go
type inventoryDetailUpstream struct {
    URL         string `json:"url"`
    MaxDefaults int32  `json:"max_defaults"`
}
```

### 3. Rewrite `GetPublisherPlacement` handler

```go
func (h *PublishersHandler) GetPublisherPlacement(w http.ResponseWriter, r *http.Request) {
    publisherID := r.PathValue("id")
    placementID := r.PathValue("placementId")
    accessToken := r.Header.Get("X-Access-Token")

    // Call 1: search placements by placement ID using the v2 list endpoint
    params := url.Values{}
    params.Set("search", placementID)
    params.Set("limit", "20")
    path := fmt.Sprintf("/publisher/v2/publishers/%s/placements?%s",
        url.PathEscape(publisherID), params.Encode())

    body, status, _, err := doRequest(h.cfg.ImproveAPIBaseURL, http.MethodGet, path, accessToken, nil, "")
    if err != nil {
        http.Error(w, "upstream request failed", http.StatusBadGateway)
        return
    }
    if status != http.StatusOK {
        w.WriteHeader(status)
        return
    }

    var wrapper publisherPlacementsWrapper  // reuse existing struct
    if err := json.Unmarshal(body, &wrapper); err != nil {
        http.Error(w, "failed to parse placements response", http.StatusInternalServerError)
        return
    }

    // Find exact match by ID
    var found *PublisherPlacement
    for i := range wrapper.Placements {
        if fmt.Sprintf("%d", wrapper.Placements[i].ID) == placementID {
            found = &wrapper.Placements[i]
            break
        }
    }
    if found == nil {
        http.NotFound(w, r)
        return
    }

    resp := PlacementDetailResponse{
        ID:                        found.ID,
        Name:                      found.Name,
        PlacementStatus:           found.PlacementStatus,
        PlacementType:             found.PlacementType,
        Position:                  found.Position,
        PrimarySize:               found.PrimarySize,
        InventoryID:               found.InventoryID,
        InventoryName:             found.InventoryName,
        InventoryPlatformTypeName: found.InventoryPlatformTypeName,
        ZoneID:                    found.ZoneID,
        ZoneName:                  found.ZoneName,
    }

    // Call 2: fetch inventory for url + max_defaults (soft failure — return what we have)
    if found.InventoryID != 0 {
        invPath := fmt.Sprintf("/publisher/v1/publishers/%s/inventories/%d",
            url.PathEscape(publisherID), found.InventoryID)
        invBody, invStatus, _, invErr := doRequest(h.cfg.ImproveAPIBaseURL, http.MethodGet, invPath, accessToken, nil, "")
        if invErr == nil && invStatus == http.StatusOK {
            var inv inventoryDetailUpstream
            if json.Unmarshal(invBody, &inv) == nil {
                resp.InventoryURL = inv.URL
                resp.MaxDefaults = inv.MaxDefaults
            }
        }
    }

    writeJSON(w, resp)
}
```

**Key design decisions:**
- Reuses `publisherPlacementsWrapper` + `PublisherPlacement` (already exist) to unmarshal Call 1.
- Call 2 failure is soft — placement card still shows with full v2 fields if inventory call fails.
- `404` if the placement isn't found in the search results.

### `backend/main.go`

No route change needed — `GET /api/publishers/{id}/placements/{placementId}` is already registered.

## Frontend Changes — `frontend/src/pages/PlacementDetail.jsx`

The card already renders all `PublisherPlacement` fields. Two new rows to add (conditional), placed after the Platform row and before the Status row:

```jsx
{placement.inventory_url && (
  <div style={s.cardRow}>
    <span style={s.cardLabel}>Site URL</span>
    <a href={`https://${placement.inventory_url}`} target="_blank" rel="noopener noreferrer"
       style={{ color: '#4338ca', fontSize: '0.9rem' }}>
      {placement.inventory_url}
    </a>
  </div>
)}
{!!placement.max_defaults && (
  <div style={s.cardRow}>
    <span style={s.cardLabel}>Max Defaults</span>
    <span style={s.cardValue}>{placement.max_defaults}</span>
  </div>
)}
```

Both rows are conditional: they only render when data is present (direct URL access), so the card looks correct when navigating from the publisher page too (which doesn't have these extra fields in state).

## Files to Modify

| File | Change |
|---|---|
| `backend/handlers/publishers.go` | Add `PlacementDetailResponse` + `inventoryDetailUpstream` structs; rewrite `GetPublisherPlacement` |
| `frontend/src/pages/PlacementDetail.jsx` | Add `inventory_url` and `max_defaults` rows to info card |

## Verification

1. `cd backend && go build ./...`
2. `cd backend && go test ./...`
3. `cd frontend && npm run dev`
4. Navigate directly to `/publishers/{id}/placements/{placementId}/screens`:
   - Site row shows `inventory_name (inventory_id)` ✓
   - Platform row shows `inventory_platform_type_name` (e.g. "DOOH") ✓
   - Site URL row appears with a link ✓
   - Max Defaults row appears with value ✓
5. Navigate via publisher page — confirm card still shows correctly (nav-state path unaffected)
