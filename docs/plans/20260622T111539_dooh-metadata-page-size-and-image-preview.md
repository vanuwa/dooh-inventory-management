# DOOH Metadata Page — Improvements

## Context

Two UX improvements to the recently implemented `/dooh-metadata` page (`frontend/src/pages/DoohMetadata.jsx`):
1. Let the user control how many rows are loaded per page, with the choice persisted across visits.
2. Show screen images inline in a preview popup instead of opening a new tab.

Both changes are frontend-only. No backend changes required.

---

## Feature 1 — Page Size Selection

### Behaviour
- A `<select>` dropdown sits on the **same row** as the First/Prev/Page N/Next controls, aligned to the **right** via `justifyContent: 'space-between'` on the pagination flex container.
- Predefined options: **10, 20, 50, 100, 500, 1000, 2000, 5000, 10000** (the upstream admin API supports up to 10,000 items per the original research; see `plans/20260622T105655_dooh-metadata-page.md`).
- Selecting a different size resets to page 1 and triggers a new fetch.
- The chosen size is persisted to `localStorage` under the key `dooh-metadata-page-size` and restored on mount (default: 20 if key is absent).

### Implementation

**State initialisation (read from localStorage on mount):**
```js
const PAGE_SIZES = [10, 20, 50, 100, 500, 1000, 2000, 5000, 10000]

const [limit, setLimit] = useState(() => {
  const stored = Number(localStorage.getItem('dooh-metadata-page-size'))
  return PAGE_SIZES.includes(stored) ? stored : 20
})
```

**On change handler:**
```js
function handleLimitChange(e) {
  const val = Number(e.target.value)
  localStorage.setItem('dooh-metadata-page-size', val)
  setLimit(val)
  setPage(1)
}
```

**`useEffect` dependency array** — add `limit` so a change triggers a refetch.

**`useEffect` that resets page on filter change** — also add `limit` to reset page when limit changes (covered by the handler above resetting explicitly, but keep it consistent).

**JSX — pagination row becomes:**
```jsx
<div style={{ ...ts.pagination, justifyContent: 'space-between' }}>
  <div style={{ display: 'flex', alignItems: 'center', gap: '1rem' }}>
    <button … >First</button>
    <button … >Prev</button>
    <span …>Page {page}</span>
    <button … >Next</button>
  </div>
  <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
    <span style={ts.pageInfo}>Rows per page:</span>
    <select style={s.pageSizeSelect} value={limit} onChange={handleLimitChange}>
      {PAGE_SIZES.map(n => <option key={n} value={n}>{n}</option>)}
    </select>
  </div>
</div>
```

**New style entry:**
```js
pageSizeSelect: { padding: '0.35rem 0.5rem', border: '1px solid #d1d5db', borderRadius: 4, fontSize: '0.875rem', cursor: 'pointer' }
```

---

## Feature 2 — Screen Image Preview Modal

### Behaviour
- "View" in the Screen Image column becomes a styled button (not an `<a>`).
- Clicking it sets `previewUrl` state to the image URL.
- A full-screen overlay renders when `previewUrl` is set, following the exact same pattern used in `PlacementDetail.jsx` and `CreatePlacementModal.jsx`:
  - Fixed dark overlay (`rgba(0,0,0,0.5)`, `zIndex: 1000`)
  - Centered modal container (white background, rounded, shadow)
  - `×` close button in the top-right corner
  - Click on the overlay background closes it (`e.stopPropagation()` on the inner box)
- The image is displayed with `maxWidth: '80vw'` and `maxHeight: '75vh'` so it fits any screen.
- A fallback "Could not load image" message handles broken URLs via `onError`.

### Implementation

**New state:**
```js
const [previewUrl, setPreviewUrl] = useState(null)
```

**Cell change** (Screen Image column):
```jsx
<td style={ts.tdCompact}>
  {item.screen_image_url
    ? <button style={s.viewBtn} onClick={() => setPreviewUrl(item.screen_image_url)}>View</button>
    : '—'}
</td>
```

**Modal JSX** (rendered at the bottom of the `<Layout>` subtree, outside the table):
```jsx
{previewUrl && (
  <div style={s.overlay} onClick={() => setPreviewUrl(null)}>
    <div style={s.previewModal} onClick={e => e.stopPropagation()}>
      <button style={s.closeBtn} onClick={() => setPreviewUrl(null)}>×</button>
      <img
        src={previewUrl}
        alt="Screen preview"
        style={s.previewImg}
        onError={e => { e.target.style.display = 'none' }}
      />
    </div>
  </div>
)}
```

**New style entries:**
```js
overlay:      { position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000 },
previewModal: { position: 'relative', background: '#fff', borderRadius: 8, padding: '1rem', boxShadow: '0 8px 32px rgba(0,0,0,0.2)' },
closeBtn:     { position: 'absolute', top: '0.5rem', right: '0.75rem', background: 'none', border: 'none', fontSize: '1.5rem', cursor: 'pointer', lineHeight: 1, color: '#6b7280' },
previewImg:   { display: 'block', maxWidth: '80vw', maxHeight: '75vh', borderRadius: 4 },
viewBtn:      { background: 'none', border: 'none', color: '#2563eb', cursor: 'pointer', fontSize: '0.875rem', padding: 0, textDecoration: 'underline' },
```

---

### Backend limit cap

`parsePage()` in `backend/handlers/publishers.go` hard-caps `limit` at 100. The DOOH Metadata handler must bypass this for large page sizes. Replace the `parsePage()` call in `backend/handlers/dooh_metadata.go` with inline parsing that caps at **10,000**:

```go
page, limit := 1, 20
if n, _ := strconv.Atoi(r.URL.Query().Get("page")); n > 0 { page = n }
if n, _ := strconv.Atoi(r.URL.Query().Get("limit")); n > 0 { limit = n }
if limit > 10000 { limit = 10000 }
offset := (page - 1) * limit
```

---

## Files to Modify

| File | Change |
|---|---|
| `frontend/src/pages/DoohMetadata.jsx` | Both features — page size select + image preview modal |
| `backend/handlers/dooh_metadata.go` | Replace `parsePage()` with inline parsing capped at 10,000 |

---

## Verification

1. Visit `/dooh-metadata` — default page size 20 loads.
2. Change page size to 50 — table re-fetches with 50 rows, page resets to 1.
3. Reload page — page size is restored from localStorage (still 50).
4. Click "View" on a row with a screen image — modal overlay appears with the image.
5. Click outside the modal or the × button — modal closes.
6. Click "View" on a row where the image URL is broken — image element is hidden gracefully.
