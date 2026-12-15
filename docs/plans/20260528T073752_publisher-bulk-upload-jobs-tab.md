# Plan: Bulk Upload Jobs Tab on Publisher Detail Page

## Context

The PublisherDetail page currently shows a single-view layout: publisher info card + placements list. The task is to add a second tab "Bulk Upload Jobs" reflecting the tab in the URL path, backed by two new backend endpoints (GET list + POST create) that proxy to the Improve Digital bulk-upload-jobs API.

---

## Files to Change

**Backend (new + 2 edits):**
- `backend/handlers/bulk_upload_jobs.go` — new file
- `backend/handlers/proxy.go` — add 2 helper functions
- `backend/main.go` — route registration + middleware exemption

**Frontend (3 edits):**
- `frontend/src/api.js` — FormData Content-Type fix
- `frontend/src/App.jsx` — add 2 new routes
- `frontend/src/pages/PublisherDetail.jsx` — add tabs, bulk upload form, jobs grid

---

## Backend

### 1. `handlers/proxy.go` — add 2 helpers at the bottom

`doRequestRaw` — like `doRequestBody` but with a caller-supplied `contentType` (needed for multipart forwarding where Content-Type includes the boundary):

```go
func doRequestRaw(baseURL, method, path, accessToken string, body []byte, contentType string) ([]byte, int, http.Header, error) {
    req, err := http.NewRequest(method, baseURL+path, bytes.NewReader(body))
    if err != nil { return nil, 0, nil, err }
    req.Header.Set("Authorization", "Bearer "+accessToken)
    req.Header.Set("Content-Type", contentType)
    req.Header.Set("Accept", "application/json")
    resp, err := http.DefaultClient.Do(req)
    if err != nil { return nil, 0, nil, err }
    defer resp.Body.Close()
    respBody, err := io.ReadAll(resp.Body)
    return respBody, resp.StatusCode, resp.Header, err
}
```

`refreshAndRetryRaw` — mirrors `refreshAndRetryBody` exactly, using `doRequestRaw` instead:

```go
func refreshAndRetryRaw(cfg *config.Config, w http.ResponseWriter, method, path, refreshToken string, body []byte, contentType string) ([]byte, int, http.Header, string, bool) {
    params := url.Values{}
    params.Set("grant_type", "refresh_token")
    params.Set("refresh_token", refreshToken)
    newTokens, err := fetchToken(cfg.ImproveAPIBaseURL, cfg.ImproveClientID, cfg.ImproveClientSecret, params)
    if err != nil { w.WriteHeader(http.StatusUnauthorized); return nil, 0, nil, "", false }
    respBody, status, headers, err := doRequestRaw(cfg.ImproveAPIBaseURL, method, path, newTokens.AccessToken, body, contentType)
    if err != nil { http.Error(w, "upstream request failed after token refresh", http.StatusBadGateway); return nil, 0, nil, "", false }
    w.Header().Set("X-New-Access-Token", newTokens.AccessToken)
    w.Header().Set("X-New-Refresh-Token", newTokens.RefreshToken)
    return respBody, status, headers, newTokens.AccessToken, true
}
```

### 2. `handlers/bulk_upload_jobs.go` — new file

**Types:**
```go
type BulkUploadJobDto struct {
    ID                 int64    `json:"id"`
    JobType            string   `json:"job_type"`
    FileName           string   `json:"file_name"`
    MimeType           string   `json:"mime_type"`
    JobStatus          string   `json:"job_status"`
    PercentageDone     float64  `json:"percentage_done"`
    ExecutedBy         string   `json:"executed_by"`
    OwnerObjectID      int64    `json:"owner_object_id"`
    ExecutionStartedAt string   `json:"execution_started_at"`
    ExecutionEndedAt   string   `json:"execution_ended_at"`
    ErrorMessages      []string `json:"error_messages"`
    JobCompleted       bool     `json:"job_completed"`
}

type bulkUploadJobsWrapper struct {
    BulkUploadJobs          []BulkUploadJobDto `json:"bulk_upload_jobs"`
    TotalNumberOfElemements int                `json:"totalNumberOfElemements"`
}

type bulkUploadJobsResponse struct {
    Jobs  []BulkUploadJobDto `json:"jobs"`
    Total int                `json:"total"`
    Page  int                `json:"page"`
    Limit int                `json:"limit"`
}

type BulkUploadJobsHandler struct{ cfg *config.Config }
func NewBulkUploadJobsHandler(cfg *config.Config) *BulkUploadJobsHandler { ... }
```

**Jobs dispatcher** (dispatches on `r.Method`, consistent with report handlers):
```go
func (h *BulkUploadJobsHandler) Jobs(w http.ResponseWriter, r *http.Request) {
    switch r.Method {
    case http.MethodGet:  h.listJobs(w, r)
    case http.MethodPost: h.createJob(w, r)
    default: http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
    }
}
```

**`listJobs`** — standard paginated proxy pattern (reuses `parsePage` and `parseX360ContentRange` from publishers.go, same package):
- Build upstream path: `/publisher/v1/publishers/{publisherId}/bulk-upload-jobs?sort=-id&offset=N&limit=N&job_type=PLACEMENT_DOOH`
- Call `doRequest`, handle 401 via `refreshAndRetry`
- Unmarshal `bulkUploadJobsWrapper`, fallback total to `parseX360ContentRange` header
- Return `bulkUploadJobsResponse{Jobs, Total, Page, Limit}`

**`createJob`** — raw multipart passthrough:
- Read `Content-Type` header and `io.ReadAll(r.Body)` to capture the full multipart bytes
- Call `doRequestRaw` with the same bytes + content type → upstream handles parsing
- Handle 401 via `refreshAndRetryRaw` (bytes are already in memory, safe to replay)
- Forward upstream status code + body verbatim (`w.WriteHeader(status); w.Write(respBody)`)

The frontend constructs the complete `multipart/form-data` with both the `body` JSON field and `file` field before sending, so the backend is a pure byte passthrough with no multipart parsing needed.

### 3. `main.go` — 2 changes

**Route:**
```go
bulkUploadJobsHandler := handlers.NewBulkUploadJobsHandler(cfg)
mux.HandleFunc("/api/publishers/{publisherId}/bulk-upload-jobs", bulkUploadJobsHandler.Jobs)
```

**Middleware exemption** — add one condition to `readOnlyMiddleware`:
```go
strings.HasSuffix(r.URL.Path, "/bulk-upload-jobs")
```
Using `HasSuffix` rather than `HasPrefix` because the path ends in a fixed literal; this is the minimal-footprint change that doesn't accidentally exempt unrelated future paths.

---

## Frontend

### 4. `api.js` — skip Content-Type for FormData

When a `FormData` body is passed, the browser must set `Content-Type` automatically (it includes the boundary). The current code always sets `application/json`, breaking multipart uploads.

Change:
```js
const headers = {
  'Content-Type': 'application/json',
  ...options.headers,
}
```
To:
```js
const headers = {}
if (!(options.body instanceof FormData)) {
  headers['Content-Type'] = 'application/json'
}
Object.assign(headers, options.headers)
```

All existing callers are unaffected (none pass FormData).

### 5. `App.jsx` — add 2 new routes

Add before the catch-all `*` route:
```jsx
<Route path="/publishers/:id/placements"
  element={<ProtectedRoute><PublisherDetail /></ProtectedRoute>} />
<Route path="/publishers/:id/bulk-upload-jobs"
  element={<ProtectedRoute><PublisherDetail /></ProtectedRoute>} />
```

The existing `/publishers/:id` route stays — it renders PublisherDetail with the placements tab as default. React Router 7 ranked matching ensures `/publishers/:id/placements` and `/publishers/:id/bulk-upload-jobs` are preferred over `/publishers/:id` when those sub-paths are present. No conflict with `/publishers/:publisherId/placements/:placementId` (4-segment path always wins over 3-segment).

### 6. `pages/PublisherDetail.jsx` — tab bar + bulk upload tab

**New import:** `useLocation` from `react-router-dom`.

**Tab detection from URL** (replaces any state-based tab):
```jsx
const location = useLocation()
const activeTab = location.pathname.endsWith('/bulk-upload-jobs') ? 'bulk-upload-jobs' : 'placements'
```

**Tab navigation:**
```jsx
function handleTabClick(tab) {
  navigate(tab === 'placements' ? `/publishers/${id}/placements` : `/publishers/${id}/bulk-upload-jobs`)
}
```

**Tab bar JSX** (styles copied verbatim from PlacementDetail — `tabBase`, `tabBar`, `tab`, `tabActive`):
```jsx
<div style={s.tabBar}>
  <button style={activeTab === 'placements' ? s.tabActive : s.tab} onClick={() => handleTabClick('placements')}>
    Placements
  </button>
  <button style={activeTab === 'bulk-upload-jobs' ? s.tabActive : s.tab} onClick={() => handleTabClick('bulk-upload-jobs')}>
    Bulk Upload Jobs
  </button>
</div>
```

Existing placements content is wrapped in `{activeTab === 'placements' && (...)}`.

**New state for bulk upload tab:**
```jsx
const [jobs, setJobs] = useState([])
const [jobsTotal, setJobsTotal] = useState(0)
const [jobsPage, setJobsPage] = useState(1)
const [jobsLoading, setJobsLoading] = useState(false)
const [jobsError, setJobsError] = useState('')
const [refreshTick, setRefreshTick] = useState(0)   // increment to force re-fetch on same page
const jobsLimit = 20
const [uploadFile, setUploadFile] = useState(null)
const [uploadResult, setUploadResult] = useState(null)  // { status, statusText, jobId }
const [uploading, setUploading] = useState(false)
```

`refreshTick` is used instead of resetting `jobsPage` so the Refresh button always triggers a fetch even when already on page 1.

**Jobs fetch effect:**
```jsx
useEffect(() => {
  if (activeTab !== 'bulk-upload-jobs') return
  setJobsLoading(true)
  const controller = new AbortController()
  apiFetch(`/publishers/${id}/bulk-upload-jobs?page=${jobsPage}&limit=${jobsLimit}`, { signal: controller.signal })
    .then(r => r.json())
    .then(data => { setJobs(data.jobs ?? []); setJobsTotal(data.total ?? 0); setJobsLoading(false) })
    .catch(err => {
      if (err.name === 'AbortError') return
      if (err.message !== 'Unauthorized') setJobsError('Failed to load jobs.')
      setJobsLoading(false)
    })
  return () => controller.abort()
}, [id, activeTab, jobsPage, refreshTick])
```

**Upload form submit:**
```jsx
async function handleCreateJob(e) {
  e.preventDefault()
  if (!uploadFile) return
  setUploading(true); setUploadResult(null)
  const formData = new FormData()
  formData.append('body', JSON.stringify({ job_type: 'PLACEMENT_DOOH', owner_object_id: parseInt(id, 10) }))
  formData.append('file', uploadFile)
  try {
    const res = await apiFetch(`/publishers/${id}/bulk-upload-jobs`, { method: 'POST', body: formData })
    let jobId = null
    try { const data = await res.json(); jobId = data.id ?? null } catch (_) {}
    setUploadResult({ status: res.status, statusText: res.statusText, jobId })
    if (res.ok) { setUploadFile(null); setRefreshTick(t => t + 1) }
  } catch (err) {
    if (err.message !== 'Unauthorized') setUploadResult({ status: 0, statusText: 'Network error', jobId: null })
  } finally { setUploading(false) }
}
```

**Bulk upload tab layout:**
- **Form card:** read-only row "Job Type: PLACEMENT_DOOH", read-only row "Publisher ID: {id}", file input (`.xlsx` only), result display (`{status} {statusText} — Job ID: N` in green or red card), "Create Job" button (disabled while `!uploadFile || uploading`)
- **Grid header row:** `<h4>Upload Jobs</h4>` left + Refresh button right (`onClick={() => setRefreshTick(t => t+1)}`)
- **Jobs table:** columns ID, File Name, Executed By, Job Type, % Done, Started At, Ended At, Status
- `job_status` rendered by inline `JobStatusBadge` component (can't reuse `StatusBadge` which takes a boolean)
- Pagination with Prev/Next buttons, same style as placements pagination

**`JobStatusBadge` inline component** (defined in same file, not exported):
```jsx
function JobStatusBadge({ status }) {
  const map = {
    COMPLETED: { background: '#dcfce7', color: '#15803d' },
    RUNNING:   { background: '#dbeafe', color: '#1d4ed8' },
    FAILED:    { background: '#fee2e2', color: '#dc2626' },
    PENDING:   { background: '#fef9c3', color: '#92400e' },
  }
  return <span style={{ display:'inline-block', padding:'0.2rem 0.6rem', borderRadius:999, fontSize:'0.8rem', fontWeight:500, ...(map[status] ?? {background:'#f3f4f6',color:'#6b7280'}) }}>{status || '—'}</span>
}
```

---

## Verification

1. `cd backend && go build ./...` — confirms no compile errors
2. `cd backend && go test ./...` — existing tests still pass (no existing behavior changed)
3. `make up` or `cd frontend && npm run dev` + `cd backend && go run .`
4. Navigate to `/publishers/{id}` → Placements tab visible and works as before
5. Click "Bulk Upload Jobs" tab → URL changes to `/publishers/{id}/bulk-upload-jobs`
6. Directly visiting `/publishers/{id}/placements` → Placements tab active
7. Refresh button on page 2 of jobs grid → re-fetches same page
8. Upload an `.xlsx` file → "Create Job" → shows `201 Created — Job ID: N`; grid refreshes
9. Upload with bad file / server error → shows `4xx Bad Request` in red
10. Clicking a placement row still navigates to `/publishers/{id}/placements/{placementId}`
