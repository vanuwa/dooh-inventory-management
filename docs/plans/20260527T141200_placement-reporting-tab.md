# Plan: Placement Detail — Reporting Tab

## Context

The placement detail page currently shows only a Screens (DOOH settings) grid. Users need to also see performance reporting data per placement, drawn from the 360Yield Report API (`POST /report/preview`). The feature adds a two-tab layout to the page: **Screens** (existing) and **Reporting** (new). The reporting tab shows a fixed set of DOOH metrics for a user-selected date range, with CSV export.

The Report API lives at the same `ImproveAPIBaseURL` (`https://api.360yield.com`) but uses POST with a JSON body — unlike the existing GET-only proxy pattern. The read-only middleware must be extended to allow POST on the new report route.

---

## API Facts (from swagger + PDF docs)

**Upstream endpoint:** `POST /report/preview`

**Request shape (snake_case per PDF documentation):**
```json
{
  "rows": 1000,
  "report_generation_request": {
    "report_type": "DOOH",
    "date_range": { "quick": "LAST_7_DAYS" },
    "dimensions": ["day","publisher_id","publisher_name","placement_id","placement_name","player_id","venue_type_id","venue_type_name","country","creative_type"],
    "metrics": ["ads_served","impressions","multiplied_impressions","revenue"],
    "filters": [{ "column": "placement_id", "operation": "EQUAL", "value": "12345" }],
    "column_order": ["day","publisher_id","publisher_name","placement_id","placement_name","player_id","venue_type_id","venue_type_name","country","creative_type","ads_served","impressions","multiplied_impressions","revenue"]
  }
}
```

**Date range options:**
- `quick` (string enum): YESTERDAY, LAST_7_DAYS, LAST_14_DAYS, LAST_31_DAYS, LAST_90_DAYS, THIS_WEEK, LAST_WEEK, THIS_MONTH, LAST_MONTH, LAST_3_MONTHS, LAST_6_MONTHS
- `fixed` (object): `{ "start_date": "2026-01-01", "end_date": "2026-05-20" }` (yyyy-MM-dd, both exclusive of today/future)

**Preview response (snake_case):**
```json
{
  "column_order": [{"id": "day", "display": "Day"}, ...],
  "rows": [{"day": "2026-05-20", "impressions": "5000", ...}]
}
```
All row values are strings.

---

## Backend

### New file: `backend/handlers/report.go`

**Structs (all with snake_case JSON tags):**
```go
type reportDateRange struct {
    Quick string          `json:"quick,omitempty"`
    Fixed *reportFixed    `json:"fixed,omitempty"`
}
type reportFixed struct {
    StartDate string `json:"start_date"`
    EndDate   string `json:"end_date"`
}
type reportFilter struct {
    Column    string `json:"column"`
    Operation string `json:"operation"`
    Value     string `json:"value"`
}
type reportGenRequest struct {
    ReportType  string          `json:"report_type"`
    DateRange   reportDateRange `json:"date_range"`
    Dimensions  []string        `json:"dimensions"`
    Metrics     []string        `json:"metrics"`
    Filters     []reportFilter  `json:"filters"`
    ColumnOrder []string        `json:"column_order"`
}
type reportPreviewReq struct {
    Rows    int              `json:"rows"`
    Request reportGenRequest `json:"report_generation_request"`
}
type reportColumn struct {
    ID      string `json:"id"`
    Display string `json:"display"`
}
type reportPreviewResp struct {
    ColumnOrder []reportColumn       `json:"column_order"`
    Rows        []map[string]string  `json:"rows"`
}

// Incoming from frontend:
type placementReportReq struct {
    DateRange reportDateRange `json:"date_range"`
}
```

**Constants (fixed for DOOH):**
```go
var doohDimensions = []string{"day","publisher_id","publisher_name","placement_id","placement_name","player_id","venue_type_id","venue_type_name","country","creative_type"}
var doohMetrics    = []string{"ads_served","impressions","multiplied_impressions","revenue"}
var doohColumnOrder = append(doohDimensions, doohMetrics...)
```

**Handler `PlacementReport`** on `*ReportHandler`:
- Method check: POST only
- Read path params: `r.PathValue("placementId")`
- Read tokens from headers: `X-Access-Token`, `X-Refresh-Token`
- JSON-decode request body into `placementReportReq`
- Build `reportPreviewReq` with fixed dimensions/metrics/filters (placement_id = EQUAL = placementId) and the provided dateRange
- Marshal to `[]byte`
- Call `doRequestBody(cfg.ImproveAPIBaseURL, http.MethodPost, "/report/preview", accessToken, body)` (new function)
- Handle 401: call `refreshAndRetryBody(...)` (new function)
- JSON-decode upstream response, forward as-is

### New functions in `backend/handlers/proxy.go`

```go
func doRequestBody(baseURL, method, path, accessToken string, body []byte) ([]byte, int, http.Header, error) {
    req, err := http.NewRequest(method, baseURL+path, bytes.NewReader(body))
    req.Header.Set("Authorization", "Bearer "+accessToken)
    req.Header.Set("Content-Type", "application/json")
    req.Header.Set("Accept", "application/json")
    // same resp handling as doRequest
}

func refreshAndRetryBody(cfg *config.Config, w http.ResponseWriter, method, path, refreshToken string, body []byte) ([]byte, int, http.Header, string, bool) {
    // same token refresh as refreshAndRetry but calls doRequestBody
}
```

Add `"bytes"` to proxy.go imports.

### Update: `backend/main.go`

```go
import "strings"

reportHandler := handlers.NewReportHandler(cfg)
mux.HandleFunc("/api/report/placement/{publisherId}/{placementId}", reportHandler.PlacementReport)
```

Update `readOnlyMiddleware`:
```go
if r.URL.Path == "/api/auth/login" || strings.HasPrefix(r.URL.Path, "/api/report/") {
    next.ServeHTTP(w, r)
    return
}
```

### Update: `backend/server_test.go`

Add constant:
```go
mockReportPreviewBody = `{"column_order":[{"id":"day","display":"Day"},{"id":"impressions","display":"Impressions"}],"rows":[{"day":"2026-05-20","impressions":"5000"}]}`
```

Add tests (following the existing mock-upstream pattern in `server_test.go`):
- **`TestPlacementReport_Success`**: mock `/report/preview` returning `mockReportPreviewBody`; POST to `/api/report/placement/42/101`; assert 200, `column_order` length 2, `rows` length 1
- **`TestPlacementReport_QuickRange`**: decode upstream request body; assert `report_generation_request.date_range.quick == "LAST_7_DAYS"`
- **`TestPlacementReport_FixedRange`**: send `{"date_range":{"fixed":{"start_date":"2026-05-01","end_date":"2026-05-20"}}}`; assert upstream receives `fixed.start_date` and `fixed.end_date`
- **`TestPlacementReport_PlacementFilter`**: assert upstream body contains `filters[0].column == "placement_id"` and `filters[0].value == "101"`
- **`TestPlacementReport_TokenRefresh`**: first upstream call returns 401, then succeeds after token refresh; assert `X-New-Access-Token` and `X-New-Refresh-Token` headers on response

---

## Frontend

### Update: `frontend/src/pages/PlacementDetail.jsx`

**Add tab UI** between the heading and existing content:

```jsx
const [activeTab, setActiveTab] = useState('screens')
```

Tab bar (two buttons, styled with active/inactive states):
```jsx
<div style={s.tabBar}>
  <button style={activeTab === 'screens' ? s.tabActive : s.tab} onClick={() => setActiveTab('screens')}>Screens</button>
  <button style={activeTab === 'reporting' ? s.tabActive : s.tab} onClick={() => setActiveTab('reporting')}>Reporting</button>
</div>
```

Wrap existing screens JSX in `{activeTab === 'screens' && ...}`, add reporting section in `{activeTab === 'reporting' && ...}`.

**Reporting section state** (inside PlacementDetail):
- `quickAlias` — string, default `'LAST_7_DAYS'`
- `dateRangeType` — `'quick'` | `'fixed'`, default `'quick'`
- `customStart`, `customEnd` — strings (yyyy-MM-dd)
- `reportColumns` — `[]` (array of `{id, display}`)
- `reportRows` — `[]`
- `reportLoading` — boolean
- `reportError` — string
- `reportLoaded` — boolean (tracks whether at least one fetch completed)

**Yesterday** (for `max` constraint on date inputs):
```js
const yesterday = new Date()
yesterday.setDate(yesterday.getDate() - 1)
const yesterdayStr = yesterday.toISOString().split('T')[0]
```

**Date range selector UI:**
- `<select>` with quick aliases: YESTERDAY, LAST_7_DAYS, LAST_14_DAYS, LAST_31_DAYS, LAST_90_DAYS, THIS_WEEK, LAST_WEEK, THIS_MONTH, LAST_MONTH, LAST_3_MONTHS, LAST_6_MONTHS + separator + "Custom range"
- When `dateRangeType === 'fixed'`: two `<input type="date">` with `max={yesterdayStr}`
- `<button>Load Report</button>` — triggers `fetchReport()`
- When `reportLoaded && reportRows.length > 0`: `<button>Download CSV</button>`

**`fetchReport()` function:**
```js
async function fetchReport() {
  setReportLoading(true)
  setReportError('')
  const dateRange = dateRangeType === 'quick'
    ? { quick: quickAlias }
    : { fixed: { start_date: customStart, end_date: customEnd } }
  try {
    const res = await apiFetch(`/report/placement/${publisherId}/${placementId}`, {
      method: 'POST',
      body: JSON.stringify({ date_range: dateRange }),
    })
    const data = await res.json()
    setReportColumns(data.column_order ?? [])
    setReportRows(data.rows ?? [])
    setReportLoaded(true)
  } catch (err) {
    if (err.message !== 'Unauthorized') setReportError('Failed to load report.')
  } finally {
    setReportLoading(false)
  }
}
```

**CSV download** (filename pattern `report-dooh-{placementId}_{timestamp}.csv`, e.g. `report-dooh-101_20260527T102245.csv`):
```js
function downloadCSV() {
  const header = reportColumns.map(c => c.display).join(',')
  const body = reportRows.map(row =>
    reportColumns.map(c => `"${(row[c.id] ?? '').replace(/"/g, '""')}`).join(',')
  ).join('\n')
  const blob = new Blob([header + '\n' + body], { type: 'text/csv' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  const ts = new Date().toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', 'T')
  a.download = `report-dooh-${placementId}_${ts}.csv`
  a.click()
  URL.revokeObjectURL(url)
}
```

**Report grid** (wide, scrollable, same style as screens grid):
- Headers from `reportColumns.map(c => <th>{c.display}</th>)`
- Rows from `reportRows.map(row => reportColumns.map(c => <td>{row[c.id] ?? '—'}</td>))`
- Non-clickable rows (no hover class)
- Show `"No data for this period."` when `reportLoaded && reportRows.length === 0`
- Show `"Select a date range and click Load Report."` when `!reportLoaded`

**New style entries in `s`:**
```js
tabBar: { display: 'flex', marginBottom: '1.5rem', borderBottom: '2px solid #e5e7eb' },
tab: { padding: '0.5rem 1.25rem', background: 'none', border: 'none', cursor: 'pointer', fontSize: '0.875rem', color: '#6b7280', fontWeight: 500, borderBottom: '2px solid transparent', marginBottom: -2 },
tabActive: { padding: '0.5rem 1.25rem', background: 'none', border: 'none', cursor: 'pointer', fontSize: '0.875rem', color: '#1a1a2e', fontWeight: 600, borderBottom: '2px solid #1a1a2e', marginBottom: -2 },
reportControls: { display: 'flex', gap: '0.75rem', alignItems: 'center', marginBottom: '1.25rem', flexWrap: 'wrap' },
loadBtn: { padding: '0.4375rem 1rem', background: '#1a1a2e', color: '#fff', border: 'none', borderRadius: 4, cursor: 'pointer', fontSize: '0.875rem', fontWeight: 500 },
csvBtn: { padding: '0.4375rem 1rem', background: '#fff', color: '#1a1a2e', border: '1px solid #d1d5db', borderRadius: 4, cursor: 'pointer', fontSize: '0.875rem' },
```

---

## Verification

1. `cd backend && go test ./... -count=1` — all tests pass including new `TestPlacementReport_*`
2. `make rebuild-api && make rebuild-ui`
3. Navigate to `/publishers/:id/placements/:placementId` — page shows two tabs: **Screens** and **Reporting**
4. Screens tab works as before (no regression)
5. Reporting tab: date range defaults to LAST_7_DAYS; grid is empty with prompt text "Select a date range and click Load Report."
6. Click **Load Report** → loading state → data grid appears with 14 columns
7. Select **Custom range** → two date inputs appear; today and future dates are blocked by `max` attribute
8. Enter a valid custom range → click Load Report → data refreshes
9. Click **Download CSV** → browser downloads `report-dooh-{placementId}_{timestamp}.csv` with correct headers and quoted values
10. Token refresh: if access token expires mid-session, new tokens are returned and the request succeeds transparently
