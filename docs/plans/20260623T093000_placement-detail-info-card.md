# Plan: Placement Details Info Card on PlacementDetail Page

## Context

The PlacementDetail page currently shows only the placement name in the header. The publisher's placements grid already displays richer metadata (ID, name, type, site, platform, status) per placement. The goal is to surface those same details — plus `max_defaults` — at the top of the PlacementDetail page, consistent with how PublisherDetail shows a publisher info card above its tabs.

Two improvements over the naive approach:
1. Add `max_defaults` to the displayed fields (it's set on the inventory during placement creation but not currently in the `PublisherPlacement` struct).
2. For direct URL access, fetch placement details via a new single-placement endpoint instead of fetching the full placements list and scanning for a match.

## What Changes

### 1. `backend/handlers/publishers.go`

**a. Add `MaxDefaults` to `PublisherPlacement` struct**

```go
type PublisherPlacement struct {
    ID                        int64  `json:"id"`
    Name                      string `json:"name"`
    PlacementStatus           bool   `json:"placement_status"`
    PlacementType             string `json:"placement_type"`
    Position                  string `json:"position"`
    PrimarySize               string `json:"primary_size"`
    InventoryID               int64  `json:"inventory_id"`
    InventoryName             string `json:"inventory_name"`
    InventoryPlatformTypeName string `json:"inventory_platform_type_name"`
    MaxDefaults               int    `json:"max_defaults"`   // ← add this
    ZoneID                    int64  `json:"zone_id"`
    ZoneName                  string `json:"zone_name"`
}
```

**b. Add `GetPublisherPlacement` handler** — fetches a single placement by ID, proxied from upstream

```go
func (h *PublishersHandler) GetPublisherPlacement(w http.ResponseWriter, r *http.Request) {
    publisherID := r.PathValue("id")
    placementID := r.PathValue("placementId")
    accessToken := r.Header.Get("X-Access-Token")

    path := fmt.Sprintf("/publisher/v2/publishers/%s/placements/%s",
        url.PathEscape(publisherID), url.PathEscape(placementID))

    body, status, _, err := doRequest(h.cfg.ImproveAPIBaseURL, http.MethodGet, path, accessToken, nil, "")
    if err != nil {
        http.Error(w, "upstream request failed", http.StatusBadGateway)
        return
    }
    if status != http.StatusOK {
        w.WriteHeader(status)
        return
    }

    var pl PublisherPlacement
    if err := json.Unmarshal(body, &pl); err != nil {
        http.Error(w, "failed to parse placement response", http.StatusInternalServerError)
        return
    }
    writeJSON(w, pl)
}
```

> **Note:** The upstream path `/publisher/v2/publishers/{id}/placements/{placementId}` follows the same pattern as the list endpoint. If the upstream wraps the response, adjust the unmarshal step accordingly — the handler structure stays the same.

### 2. `backend/main.go`

Add the new route after the existing placements list route (line 34):

```go
mux.HandleFunc("GET /api/publishers/{id}/placements/{placementId}", publishersHandler.GetPublisherPlacement)
```

### 3. `frontend/src/pages/PlacementDetail.jsx` (main frontend change)

**a. Replace `fetchedPlacementName` state with `fetchedPlacement` (stores the full object)**

```js
// Before
const locationPlacementName = location.state?.placement?.name ?? null
const [fetchedPlacementName, setFetchedPlacementName] = useState(null)
const placementName = locationPlacementName ?? fetchedPlacementName ?? `Placement ${placementId}`

// After
const [fetchedPlacement, setFetchedPlacement] = useState(null)
const placement = location.state?.placement ?? fetchedPlacement ?? null
const placementName = placement?.name ?? `Placement ${placementId}`
```

**b. Replace the "fetch full list + find by ID" fallback with a direct single-placement call**

```js
useEffect(() => {
  if (location.state?.placement) return        // already have full object from nav state
  const controller = new AbortController()
  apiFetch(`/publishers/${publisherId}/placements/${placementId}`, { signal: controller.signal })
    .then(r => r.json())
    .then(pl => { if (pl?.id) setFetchedPlacement(pl) })
    .catch(() => {})
  return () => controller.abort()
}, [publisherId, placementId])
```

**c. Fix tab navigation — forward the full placement object**

```js
// Both tab onClick handlers — change:
{ state: { publisherName, placement: { name: placementName } } }
// To:
{ state: { publisherName, placement } }
```

**d. Add the placement info card JSX** (between heading and tab bar, renders only when `placement` is non-null)

```jsx
{placement && (
  <div style={s.card}>
    <div style={s.cardHeader}>
      <h2 style={s.cardTitle}>{placement.name}</h2>
      <span style={s.cardId}>ID: {placement.id}</span>
    </div>
    <div style={s.cardBody}>
      <div style={s.cardRow}>
        <span style={s.cardLabel}>Type</span>
        <span style={s.cardValue}>{placement.placement_type || '—'}</span>
      </div>
      <div style={s.cardRow}>
        <span style={s.cardLabel}>Site</span>
        <span style={s.cardValue}>
          {placement.inventory_name
            ? `${placement.inventory_name} (${placement.inventory_id})`
            : '—'}
        </span>
      </div>
      <div style={s.cardRow}>
        <span style={s.cardLabel}>Platform</span>
        <span style={s.cardValue}>{placement.inventory_platform_type_name || '—'}</span>
      </div>
      <div style={s.cardRow}>
        <span style={s.cardLabel}>Max Defaults</span>
        <span style={s.cardValue}>{placement.max_defaults ?? '—'}</span>
      </div>
      <div style={s.cardRow}>
        <span style={s.cardLabel}>Status</span>
        <StatusBadge active={placement.placement_status} />
      </div>
    </div>
  </div>
)}
```

**e. Add card styles to the `s` object** (copy from PublisherDetail — same palette)

```js
card: { background: '#fff', borderRadius: 8, boxShadow: '0 1px 4px rgba(0,0,0,0.08)', overflow: 'hidden', marginBottom: '1.5rem' },
cardHeader: { display: 'flex', alignItems: 'baseline', gap: '0.625rem', padding: '1.125rem 1.375rem', borderBottom: '1px solid #f3f4f6' },
cardTitle: { margin: 0, fontSize: '1.125rem', fontWeight: 700, color: '#111827' },
cardId: { fontSize: '0.875rem', color: '#6b7280', fontWeight: 400 },
cardBody: { padding: '0.25rem 0' },
cardRow: { display: 'flex', alignItems: 'center', gap: '1rem', padding: '0.625rem 1.375rem', borderBottom: '1px solid #f9fafb' },
cardLabel: { fontSize: '0.8125rem', color: '#6b7280', fontWeight: 500, minWidth: 120 },
cardValue: { fontSize: '0.9rem', color: '#111827' },
```

**f. Add `StatusBadge` import** (component exists at `frontend/src/components/StatusBadge.jsx`)

```js
import { StatusBadge } from '../components/StatusBadge.jsx'
```

### 4. `frontend/src/pages/PublisherDetail.jsx`

No change needed — it already passes `placement: pl` (the full object) in navigation state when navigating to PlacementDetail.

## Direct URL Access Behavior

On cold load at `/publishers/{id}/placements/{placementId}/screens`:
1. `placement` is `null` → card is hidden (no flash)
2. Fetch fires: `GET /publishers/{publisherId}/placements/{placementId}` (new endpoint, returns single placement)
3. On success → `setFetchedPlacement(pl)` → card appears

## Files to Modify

| File | Change |
|---|---|
| `backend/handlers/publishers.go` | Add `MaxDefaults` to struct; add `GetPublisherPlacement` handler |
| `backend/main.go` | Register `GET /api/publishers/{id}/placements/{placementId}` route |
| `frontend/src/pages/PlacementDetail.jsx` | State refactor + direct fetch + card JSX + styles + import |

## Verification

1. `cd backend && go build ./...` — confirms no compile errors
2. `cd frontend && npm run dev`
3. Navigate publisher → placement — confirm card shows: name, ID, type, site (name+id), platform, max_defaults, status
4. Switch tabs (Screens ↔ Reporting) — confirm card persists
5. Navigate directly to a placement URL — confirm card appears after brief load (single targeted fetch, not list scan)
6. `cd backend && go test ./...` — confirm no regressions
