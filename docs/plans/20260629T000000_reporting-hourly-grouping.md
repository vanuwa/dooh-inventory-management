# Plan: Add Hourly Grouping to Reporting Tabs

## Context

Reporting tabs currently support daily/weekly/monthly grouping. The outstream API also supports an `date_hour` dimension that enables per-hour row breakdown. We want to expose this as a 4th grouping option ("Hourly") in the UI and wire it through the backend.

The user confirmed `date_hour` works as a dimension in the outstream API (example request/response provided). The swagger spec doesn't enumerate allowed dimension strings (it's a free-form array), so we rely on the confirmed working example.

---

## Changes

### 1. Backend — `backend/handlers/report.go`

**`resolveGroupBy()`** currently maps `"week"` and `"month"` through and defaults to `"day"`. Extend it to handle `"hour"` → `"date_hour"`:

```go
// before
func resolveGroupBy(s string) string {
    if s == "week" || s == "month" {
        return s
    }
    return "day"
}

// after
func resolveGroupBy(s string) string {
    switch s {
    case "week":
        return "week"
    case "month":
        return "month"
    case "hour":
        return "date_hour"
    default:
        return "day"
    }
}
```

That's the only backend change needed. `buildDims()`, `PlacementReport()`, `GeneratePlacementReport()`, `PublisherReport()`, and `GeneratePublisherReport()` all call `resolveGroupBy()` through `buildDims()` and will automatically use `"date_hour"` as the first dimension and in `column_order`.

---

### 2. Frontend — `frontend/src/hooks/useReportTab.js`

No logic changes needed. The hook already sends `group_by` as-is from state. Adding `'hour'` as a valid state value is handled implicitly when the UI sets it.

One behavioral note: when the user picks TODAY, the hook currently does `setGroupBy('day')`. Leave this as-is — no change needed. If the user then switches to Hourly manually, that's fine.

---

### 3. Frontend — `frontend/src/components/ReportingTab.jsx`

Add `'hour'` / `'Hourly'` as a 4th entry in the groupBy button toggle, ordered semantically from smallest to largest time unit. `'day'` remains the default selected value.

**Find the buttons array** (currently around line 61–84, iterating over `['day', 'week', 'month']` paired with labels `['Daily', 'Weekly', 'Monthly']`).

```jsx
// before
[['day', 'Daily'], ['week', 'Weekly'], ['month', 'Monthly']]

// after
[['hour', 'Hourly'], ['day', 'Daily'], ['week', 'Weekly'], ['month', 'Monthly']]
```

**Disabled logic:** Currently week and month buttons are disabled when `isSingleDay === true`. The hourly button should NOT be disabled when `isSingleDay === true` — it's the most useful view for a single day. Make sure the disable condition only applies to `'week'` and `'month'`, not `'hour'`.

If the current code uses a blanket `disabled={isSingleDay && v !== 'day'}` pattern, change it to `disabled={isSingleDay && (v === 'week' || v === 'month')}`.

---

## Files to Modify

| File | Change |
|---|---|
| `backend/handlers/report.go` | Extend `resolveGroupBy()` to handle `"hour"` → `"date_hour"` |
| `frontend/src/components/ReportingTab.jsx` | Add Hourly button; fix disabled logic to exclude `'hour'` |

`useReportTab.js` — no changes needed.

---

## Verification

1. Start the dev server: `cd frontend && npm run dev`
2. Navigate to any placement's Reporting tab
3. Confirm four buttons appear: Hourly / Daily / Weekly / Monthly
4. Select "Hourly" — the report table should load with a `date_hour` column (displaying timestamps like `2026-06-27 15:00:00.0`)
5. Select TODAY quick range — verify Hourly button is NOT disabled (Daily should be auto-selected but Hourly should be clickable)
6. Select LAST_7_DAYS + Hourly — verify the request succeeds and returns hourly rows
7. Test CSV download with Hourly selected — confirm it triggers generation
8. Test publisher-level reporting tab with Hourly grouping
