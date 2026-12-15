# Plan: Reporting Improvements — Placement & Publisher Pages

## Context

The placement detail page has a reporting tab that previews data from the 360Yield API. Currently rows have no guaranteed order, and the time granularity is hardcoded to `day`. The publisher detail page has no reporting tab at all. This plan adds: (1) date-descending sort, (2) a day/week/month groupBy toggle on the placement page, and (3) a new reporting tab on the publisher page with the same controls and a publisher-scoped column set.

---

## Changes Overview

### 1. Date-Descending Sort (backend — upstream API `orderBy`)
The 360Yield API's `ReportGenerationRequest` schema supports an `orderBy` field:
```json
{ "name": "<time_dimension>", "order": "DESC" }
```
We add this to the upstream request body in the backend handlers so rows arrive already sorted. No frontend sort needed.

**Files:** `backend/handlers/report.go` — both `PlacementReport` and `GeneratePublisherReport` (and their generate counterparts).

The Go struct addition:
```go
type columnOrder struct {
    Name  string `json:"name"`
    Order string `json:"order"`
}
// inside reportGenRequest:
OrderBy columnOrder `json:"orderBy"`
```

Set `OrderBy: columnOrder{Name: timeDim, Order: "DESC"}` where `timeDim` is the resolved groupBy value (`"day"` / `"week"` / `"month"`).

Apply the same `orderBy` in the new publisher report handlers.

---

### 2. GroupBy Toggle (Daily / Weekly / Monthly)

**State:** Add `const [groupBy, setGroupBy] = useState('day')` in `PlacementDetail.jsx`.

**UI:** A 3-button toggle group placed alongside the existing date-range controls in the Reporting tab header area (~line 509). Styled inline like the rest of the file (no new CSS).

**API change:** Include `group_by` in the POST body:
```js
body: JSON.stringify({ date_range: dateRange, group_by: groupBy })
```
Dimensions and metrics are hardcoded on the backend — the frontend only controls the time granularity via this single field. Send it for both the preview fetch and the CSV generation fetch.

**Behaviour:** Changing groupBy clears `reportRows` (set to `[]`) so stale data doesn't linger until the user re-clicks "Load Report". (Don't auto-reload — keep the same UX pattern as today.)

**File:** `frontend/src/pages/PlacementDetail.jsx`

---

### 3. Backend: Accept group_by in Placement Report

Dimensions and metrics are hardcoded on the backend. The `group_by` value controls only which time dimension replaces the first entry in the hardcoded dimensions list — the upstream API then groups automatically by whatever dimensions are included.

**File:** `backend/handlers/report.go`

- Extend the request struct:
  ```go
  type placementReportReq struct {
      DateRange dateRange `json:"date_range"`
      GroupBy   string    `json:"group_by"` // "day" | "week" | "month", default "day"
  }
  ```
- Validate/default: if `GroupBy` is empty or not one of the three valid values, default to `"day"`.
- Replace the first element of the hardcoded dimensions slice (currently `"day"`) with the resolved `GroupBy` value. All other dimensions and metrics stay unchanged.
- Add `orderBy: { name: groupBy, order: "DESC" }` to the upstream request (from item 1).
- Apply the same changes to `GeneratePlacementReport` (CSV path).

---

### 4. Backend: New Publisher Report Endpoints

Add two new handlers in `backend/handlers/report.go` modelled on the placement equivalents:

**`PublisherReport()`** — `POST /api/report/publisher/{publisherId}`
- Request body: same shape as placement (`date_range` + `group_by`)
- Upstream payload:
  ```json
  {
    "rows": 1000,
    "request": {
      "report_type": "DOOH",
      "date_range": ...,
      "dimensions": ["<groupBy>", "publisher_id", "publisher_name", "venue_type_id", "venue_type_name", "country"],
      "metrics": ["ads_served", "impressions", "multiplied_impressions", "revenue"],
      "filters": [{ "column": "publisher_id", "operation": "EQUAL", "value": publisherId }],
      "column_order": ["<groupBy>", "publisher_id", "publisher_name", "venue_type_id", "venue_type_name", "country", "ads_served", "impressions", "multiplied_impressions", "revenue"],
      "orderBy": { "name": "<groupBy>", "order": "DESC" }
    }
  }
  ```

**`GeneratePublisherReport()`** — `POST /api/report/generate/publisher/{publisherId}`
- Same as above but adds `"report_format": "CSV"` and calls `/report/generation`.

**Register in `backend/main.go`:**
```go
mux.HandleFunc("POST /api/report/publisher/{publisherId}", handlers.PublisherReport(cfg))
mux.HandleFunc("POST /api/report/generate/publisher/{publisherId}", handlers.GeneratePublisherReport(cfg))
```
These POST routes fall under the existing `/api/report/*` exemption in the read-only middleware.

---

### 5. Frontend: Reporting Tab on Publisher Detail Page

**File:** `frontend/src/pages/PublisherDetail.jsx`

- Add a third tab button "Reporting" beside existing "Placements" / "Bulk Upload Jobs".
- Add all the same state hooks from `PlacementDetail` that are needed for reporting: `quickAlias`, `dateRangeType`, `customStart`, `customEnd`, `reportColumns`, `reportRows`, `reportLoading`, `reportError`, `reportLoaded`, `groupBy`, `csvLoading`, `csvError`, `csvAbortRef`.
- Duplicate the `buildDateRange()` helper and `fetchReport()` / `downloadCsv()` functions, adapting the endpoint to `/report/publisher/{publisherId}` and `/report/generate/publisher/{publisherId}`.
- Sort is handled by the backend via `orderBy` (same as item 1) — no frontend sorting needed.
- Render the same controls block (date range picker, groupBy toggle, Load / Download CSV buttons) and the same grid table — reusing the identical inline style objects from `PlacementDetail`.
- The grid will show whatever columns the API returns via `column_order`; no hardcoding of column display needed since the backend controls which columns are returned.

---

## File Summary

| File | What changes |
|---|---|
| `backend/handlers/report.go` | Accept `group_by` in placement handler; add `PublisherReport` and `GeneratePublisherReport` handlers |
| `backend/main.go` | Register 2 new routes |
| `frontend/src/pages/PlacementDetail.jsx` | Add `groupBy` state + toggle UI; include `group_by` in both fetch calls; backend handles sort |
| `frontend/src/pages/PublisherDetail.jsx` | Add Reporting tab with date controls, groupBy toggle, report grid |

No new files needed. No new abstractions — the publisher reporting code is a deliberate copy-and-adapt of the placement pattern to keep components self-contained and simple.

---

## Verification

1. `cd backend && go build ./...` — must compile cleanly.
2. `cd backend && go test ./...` — all existing tests pass (new routes are additive).
3. Start dev: `cd frontend && npm run dev` — manually test:
   - Placement reporting tab: toggle Weekly/Monthly → confirm `group_by` changes in network request body; confirm rows are newest-first.
   - Publisher detail page: new "Reporting" tab appears; load report → grid shows correct columns; sort is descending by date.
   - CSV download still works on both pages.
