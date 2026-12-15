# Plan: Add "Today" support to reporting date range selectors

## Context

The upstream SSP API now supports today's data as of 2026-06-24. The reporting UI currently blocks today's date in two ways: (1) the quick-alias dropdown has no "Today" option, and (2) the custom date pickers cap both inputs at yesterday (`max={yesterdayStr}`). We need to add a "Today" alias and lift the date cap.

The upstream API likely does **not** support a `"TODAY"` quick alias (the existing aliases follow patterns like `LAST_7_DAYS`, `THIS_WEEK` — no `TODAY` is documented). To be safe, the backend will intercept `"TODAY"` and convert it to a fixed date range `{ start_date: "YYYY-MM-DD", end_date: "YYYY-MM-DD" }` using the current UTC date before forwarding to the SSP API.

---

## Changes

### 1. `frontend/src/components/ReportingTab.jsx`

**Add `todayStr` alongside `yesterdayStr`** (module-level constant):
```js
const todayStr = new Date().toISOString().split('T')[0]
```

**Add "Today" option** at the top of the `<select>` dropdown (before "Yesterday"):
```jsx
<option value="TODAY">Today</option>
```

**Change both custom date input `max` props** from `max={yesterdayStr}` to `max={todayStr}` (lines 49 and 56).

---

### 2. `backend/handlers/report.go`

**Add a `normalizeReportDateRange` helper** (after `toGenDateRange`) that converts the `"TODAY"` quick alias into a fixed date range:
```go
func normalizeReportDateRange(r reportDateRange) reportDateRange {
    if r.Quick == "TODAY" {
        today := time.Now().UTC().Format("2006-01-02")
        return reportDateRange{Fixed: &reportFixed{StartDate: today, EndDate: today}}
    }
    return r
}
```

**Call `normalizeReportDateRange` in all four handlers** immediately after the `json.Decode` call:
- `PlacementReport`
- `GeneratePlacementReport`
- `PublisherReport`
- `GeneratePublisherReport`

```go
req.DateRange = normalizeReportDateRange(req.DateRange)
```

**Add `"time"` to the import block** (not currently imported).

---

## Files changed

| File | Change |
|---|---|
| `frontend/src/components/ReportingTab.jsx` | Add `todayStr`, "Today" option, update `max` constraints |
| `backend/handlers/report.go` | Add `normalizeReportDateRange`, call in 4 handlers, add `time` import |

No changes to `useReportTab.js` (already supports any quick alias string), `main.go`, or any other file.

---

## Verification

1. Run frontend dev server (`cd frontend && npm run dev`) and open a placement or publisher reporting tab.
2. Confirm "Today" appears as the first option in the date range dropdown.
3. Select "Today" → click Load Report → confirm data loads without error.
4. Select "Custom range" → confirm both date pickers allow selecting today's date.
5. Run backend tests: `cd backend && go test ./...` — all existing tests should pass unchanged.
