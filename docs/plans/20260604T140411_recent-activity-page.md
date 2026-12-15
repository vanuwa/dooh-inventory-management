# Recent Activity Page

## Context

Users navigate between publishers and placements frequently. Without history, there's no quick way to return to a recently visited page other than navigating the full hierarchy again. This feature adds a "Recent" page that lists the 10 most recently visited publisher/placement pages, stored in `localStorage` (per browser, per user — no backend needed).

## Pages tracked (URL → stored title)

| URL | Title |
|-----|-------|
| `/publishers/:id` (or `/publishers/:id/placements`) | `Placements for <Publisher Name> (<id>)` |
| `/publishers/:id/bulk-upload-jobs` | `Upload Jobs for <Publisher Name> (<id>)` |
| `/publishers/:id/reporting` | `Reporting for <Publisher Name> (<id>)` |
| `/publishers/:publisherId/placements/:placementId` (or `/screens`) | `Screens for <Placement Name> (<placementId>) of <Publisher Name> (<publisherId>)` |
| `/publishers/:publisherId/placements/:placementId/reporting` | `Reporting for <Placement Name> (<placementId>) of <Publisher Name> (<publisherId>)` |

Canonical stored URL for the "placements" tab is `/publishers/:id` (not `/publishers/:id/placements`); for "screens" tab it is `/publishers/:publisherId/placements/:placementId` (not with `/screens`).

## localStorage schema

Key: `dooh_recent_activity`  
Value: JSON array of up to 10 items, sorted newest-first:
```json
[{ "url": "/publishers/123", "title": "Placements for Acme Corp (123)", "visitedAt": 1717500000000 }]
```

Deduplication: same URL → remove old entry, prepend new one (moves to top). Max 10 items enforced on write.

## Implementation

### 1. `frontend/src/hooks/useRecentActivity.js` (new file)

Simple hook with two functions:
- `recordVisit({ url, title })` — upserts entry, enforces max 10, writes to localStorage
- `getItems()` — reads and parses localStorage, returns array (empty on parse error)

No React state — reads/writes localStorage directly. Lightweight enough to not warrant context.

### 2. `frontend/src/pages/RecentActivity.jsx` (new file)

Protected page at `/recent`. Reads `getItems()` on mount (no API calls). Layout:
- Same `<Layout>` wrapper as other pages (pass `user` from `/user/details` fetch)
- Card/section with heading "Recent Activity"
- If empty: blank-state message — "No recent activity yet. You can start by visiting the <Publishers> page or your <User Details>." with inline links to `/publishers` and `/user`
- List of up to 10 items: each is a `<Link to={item.url}>` displaying the title, with a subdued relative timestamp ("2 hours ago", "yesterday", etc.) — simple inline formatter, no library

Inline styles matching the existing palette (`#1a1a2e`, `#f0f2f5`, existing card patterns).

### 3. `frontend/src/App.jsx`

Add two new routes inside the existing pattern, and change the catch-all redirect from `/publishers` to `/recent` so the Recent Activity page is the default landing page after login:
```jsx
import RecentActivity from './pages/RecentActivity.jsx'

// Add:
<Route path="/recent" element={<ProtectedRoute><RecentActivity /></ProtectedRoute>} />

// Change catch-all from:
<Route path="*" element={<Navigate to="/publishers" replace />} />
// To:
<Route path="*" element={<Navigate to="/recent" replace />} />
```

Also update `Login.jsx` — after a successful login it currently navigates to `/publishers`; change that to `/recent`.

### 4. `frontend/src/components/Layout.jsx`

Add "Recent" nav link alongside "Publishers":
```jsx
<Link to="/recent" style={s.navLink}>Recent</Link>
```

### 5. `frontend/src/pages/PublisherDetail.jsx`

Add a `useEffect` that fires when `publisher` or `activeTab` changes. After `publisher` is loaded:
- Compute canonical URL and title from `activeTab` and `publisher.name`
- Call `recordVisit({ url, title })`

```js
import { useRecentActivity } from '../hooks/useRecentActivity.js'

const { recordVisit } = useRecentActivity()

useEffect(() => {
  if (!publisher) return
  const url = activeTab === 'placements'
    ? `/publishers/${id}`
    : `/publishers/${id}/${activeTab}`
  const prefix = activeTab === 'placements' ? 'Placements'
    : activeTab === 'bulk-upload-jobs' ? 'Upload Jobs'
    : 'Reporting'
  recordVisit({ url, title: `${prefix} for ${publisher.name} (${id})` })
}, [publisher, activeTab])
```

### 6. `frontend/src/pages/PlacementDetail.jsx`

Add a `useEffect` that fires when `publisherName` or `activeTab` changes. Record once `publisherName` is non-empty (it's fetched async if not in `location.state`). `placementName` is available synchronously from `location.state?.placement?.name ?? \`Placement ${placementId}\``.

```js
import { useRecentActivity } from '../hooks/useRecentActivity.js'

const { recordVisit } = useRecentActivity()

useEffect(() => {
  if (!publisherName) return
  const url = activeTab === 'reporting'
    ? `/publishers/${publisherId}/placements/${placementId}/reporting`
    : `/publishers/${publisherId}/placements/${placementId}`
  const prefix = activeTab === 'reporting' ? 'Reporting' : 'Screens'
  recordVisit({
    url,
    title: `${prefix} for ${placementName} (${placementId}) of ${publisherName} (${publisherId})`,
  })
}, [publisherName, activeTab])
```

## Assumptions / design notes

- Navigating from the Recent Activity page to a placement URL passes no `location.state`. PlacementDetail already handles this: `publisherName` falls back to an API fetch, `placementName` falls back to `"Placement ${placementId}"`. UX is fine.
- Tab switches count as separate entries (different URLs). Switching from Placements to Reporting on the same publisher creates two entries.
- The 10-item cap and deduplication logic is purely client-side; no debouncing needed since it fires on component mount/tab switch, not on rapid user input.
- `localStorage` key is `dooh_recent_activity` to avoid collision with `access_token`/`refresh_token`.
- `localStorage` is shared across tabs within the same browser instance. Different browsers or browser profiles maintain separate histories.

## Verification

1. `cd frontend && npm run dev` — start dev server
2. Navigate to several publisher and placement pages, switching tabs
3. Click "Recent" in the nav — confirm up to 10 entries appear, sorted newest-first, with correct titles
4. Click a recent link — confirm navigation works
5. Visit the same page twice — confirm it moves to top rather than duplicating
6. Open the same URL in a different tab of the same browser — confirm it shares the same recent activity (localStorage is shared across tabs within the same browser instance). Open in a different browser or browser profile — confirm it has its own separate history.
7. `go test ./...` in `backend/` — no backend changes, tests should still pass
