# Plan: Clickable Job Row → Detail Modal

## Context

The Upload Jobs grid in `BulkUploadJobsTab.jsx` shows job-level data only. When a job fails or completes with errors, its per-task errors are invisible.

The swagger spec (`tmp/360yield_inventory_swagger_spec.json`) confirms that `BulkUploadJobDto` already includes `tasks: array of BulkUploadTaskDto` and this field is returned by the existing list endpoint `GET /publisher/v1/publishers/{publisherId}/bulk-upload-jobs`. The current Go `bulkUploadJobDto` struct simply omits the `Tasks` field, causing it to be silently dropped during JSON unmarshaling.

**Approach:** Amend the existing list DTO to include tasks. No new endpoint needed. On row click, open the modal using the already-loaded job data — no additional API call.

---

## Part 1 — Backend: `backend/handlers/bulk_upload_jobs.go`

### 1.1 Add `taskDto` struct (after line 29, before `bulkUploadJobsWrapper`)

```go
type taskDto struct {
    ID                 int64    `json:"id"`
    TaskDescription    string   `json:"task_description"`
    Status             string   `json:"status"`
    ExecutionStartedAt string   `json:"execution_started_at"`
    ExecutionEndedAt   string   `json:"execution_ended_at"`
    ErrorMessages      []string `json:"error_messages"`
    UploadedEntityID   *int64   `json:"uploaded_entity_id"`
}
```

`UploadedEntityID` uses `*int64` because the upstream sends `null` for failed tasks.

### 1.2 Add `Tasks` field to `bulkUploadJobDto` (line 16–29)

Append one field to the existing struct:

```go
Tasks []taskDto `json:"tasks"`
```

No other backend changes. No new endpoint. No route registration changes.

---

## Part 2 — Frontend: `frontend/src/components/BulkUploadJobsTab.jsx`

All changes in this one file. No new files.

### 2.1 New state (after `uploading` on line 16)

```js
const [selectedJob, setSelectedJob]   = useState(null)
const [hoveredJobId, setHoveredJobId] = useState(null)
```

`selectedJob === null` = modal closed. `hoveredJobId` tracks which row is hovered for the background highlight.

### 2.2 `handleCloseModal` function (after `handleCreateJob`, after line 64)

```js
function handleCloseModal() {
    setSelectedJob(null)
}
```

### 2.3 Make rows clickable with hover highlight (line 137)

Change the `<tr>` in `jobs.map`:

```jsx
<tr
  key={job.id}
  onClick={() => setSelectedJob(job)}
  onMouseEnter={() => setHoveredJobId(job.id)}
  onMouseLeave={() => setHoveredJobId(null)}
  style={{
    cursor: 'pointer',
    background: hoveredJobId === job.id ? '#e8edf2' : (i % 2 !== 0 ? '#fafafa' : undefined),
  }}
>
```

Hover color `#e8edf2` — a light blue-grey that stands out over both the default white and the `#fafafa` alternating-row color.

### 2.4 Modal JSX (insert before closing `</>` on line 165)

```jsx
{selectedJob && (
  <div style={s.overlay} onClick={handleCloseModal}>
    <div style={s.modal} onClick={e => e.stopPropagation()}>
      {(() => {
        const tasks          = selectedJob.tasks ?? []
        const completedCount = tasks.filter(t => t.status === 'TASK_COMPLETED').length
        const failedTasks    = tasks.filter(t => t.status !== 'TASK_COMPLETED')
        return (
          <>
            <h3 style={s.modalTitle}>Job #{selectedJob.id} Details</h3>

            <div style={s.modalSection}>
              <div style={s.modalRow}>
                <span style={s.modalLabel}>Job Type</span>
                <span style={s.modalValue}>{selectedJob.job_type || '—'}</span>
              </div>
              <div style={s.modalRow}>
                <span style={s.modalLabel}>File MIME Type</span>
                <span style={s.modalValue}>{selectedJob.mime_type || '—'}</span>
              </div>
              <div style={s.modalRow}>
                <span style={s.modalLabel}>Status</span>
                <JobStatusBadge status={selectedJob.job_status} />
              </div>
              <div style={s.modalRow}>
                <span style={s.modalLabel}>% Done</span>
                <span style={s.modalValue}>{selectedJob.percentage_done != null ? `${selectedJob.percentage_done}%` : '—'}</span>
              </div>
              {selectedJob.error_messages?.length > 0 && (
                <div style={s.modalRow}>
                  <span style={s.modalLabel}>Errors</span>
                  <ul style={s.errorList}>
                    {selectedJob.error_messages.map((msg, i) => (
                      <li key={i} style={s.errorItem}>{msg}</li>
                    ))}
                  </ul>
                </div>
              )}
            </div>

            <div style={s.taskSummary}>
              <span style={s.taskCompleted}>{completedCount} Tasks Completed ✓</span>
              <span style={s.taskFailed}>{failedTasks.length} Tasks Failed ✗</span>
            </div>

            {failedTasks.length > 0 && (
              <div style={s.taskTableWrapper}>
                <table style={{ ...s.table, marginTop: 0 }}>
                  <thead>
                    <tr>
                      <th style={s.th}>Failed Task Description</th>
                      <th style={s.th}>Error Message</th>
                    </tr>
                  </thead>
                  <tbody>
                    {failedTasks.map((task, i) => (
                      <tr key={task.id} style={i % 2 !== 0 ? s.rowAlt : undefined}>
                        <td style={s.tdMono}>{task.task_description || '—'}</td>
                        <td style={s.td}>{(task.error_messages ?? []).join('; ') || '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            <div style={s.modalFooter}>
              <button style={s.closeBtn} onClick={handleCloseModal}>Close</button>
            </div>
          </>
        )
      })()}
    </div>
  </div>
)}
```

### 2.5 New style keys (append to `const s` object, after line 196)

```js
overlay:          { position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000 },
modal:            { background: '#fff', borderRadius: 8, boxShadow: '0 8px 32px rgba(0,0,0,0.2)', padding: '1.75rem', width: '100%', maxWidth: 760, maxHeight: '85vh', overflowY: 'auto', position: 'relative' },
modalTitle:       { margin: '0 0 1.25rem', fontSize: '1rem', fontWeight: 700, color: '#111827' },
modalSection:     { marginBottom: '1.25rem' },
modalRow:         { display: 'flex', alignItems: 'flex-start', gap: '1rem', padding: '0.4rem 0', borderBottom: '1px solid #f3f4f6' },
modalLabel:       { fontSize: '0.8125rem', color: '#6b7280', fontWeight: 500, minWidth: 140, flexShrink: 0 },
modalValue:       { fontSize: '0.875rem', color: '#111827' },
taskSummary:      { display: 'flex', gap: '1.5rem', marginBottom: '1rem' },
taskCompleted:    { fontSize: '0.875rem', fontWeight: 600, color: '#22c55e' },
taskFailed:       { fontSize: '0.875rem', fontWeight: 600, color: '#ef4444' },
errorList:        { margin: 0, paddingLeft: '1.25rem' },
errorItem:        { fontSize: '0.8125rem', color: '#dc2626', marginBottom: '0.2rem' },
taskTableWrapper: { maxHeight: 300, overflowY: 'auto', marginTop: '0.75rem', borderRadius: 8, boxShadow: '0 1px 4px rgba(0,0,0,0.08)' },
tdMono:           { padding: '0.75rem 1rem', fontSize: '0.8rem', color: '#374151', borderBottom: '1px solid #f3f4f6', fontFamily: 'monospace', wordBreak: 'break-all' },
modalFooter:      { display: 'flex', justifyContent: 'flex-end', marginTop: '1.25rem' },
closeBtn:         { padding: '0.4375rem 1.25rem', background: '#1a1a2e', color: '#fff', border: 'none', borderRadius: 4, cursor: 'pointer', fontSize: '0.875rem', fontWeight: 500 },
```

---

## Edge Cases

| Scenario | Handling |
|---|---|
| Job with no tasks (`tasks: []` or absent) | `tasks ?? []` → empty; summary shows 0/0; failed table hidden |
| All tasks completed | `failedTasks.length === 0` → table skipped |
| Job-level errors only, no tasks | `error_messages` section renders; task summary shows 0/0 |
| Task with null `uploaded_entity_id` | `*int64` pointer in Go; field not rendered in frontend |
| Multiple error messages on one task | Joined with `'; '` in table cell |
| Click overlay → closes modal | `onClick={handleCloseModal}` on overlay div |
| Click inside modal → stays open | `e.stopPropagation()` on modal div |
| Many failed tasks → overflow | `taskTableWrapper` with `maxHeight: 300` + `overflowY: auto` |

---

## Files to Change

- `backend/handlers/bulk_upload_jobs.go` — add `taskDto` struct + `Tasks` field to `bulkUploadJobDto`
- `frontend/src/components/BulkUploadJobsTab.jsx` — add state, close handler, row `onClick`/hover, modal JSX, style keys

**`backend/main.go` — no changes needed.**

---

## Verification

1. `cd backend && go build ./...` — no compile errors
2. `make rebuild-api` — backend container restarts cleanly
3. Navigate to a publisher's "Bulk Upload Jobs" tab in the browser
4. Hover over any row → background changes to `#e8edf2`
5. Click any row → modal opens instantly (no loading state — data already present)
6. Click a `JOB_COMPLETED_WITH_ERRORS` row → failed tasks table is populated and scrollable
7. Click a row for a job with only job-level errors → `error_messages` shown, task counts 0/0, failed table hidden
8. Click overlay → modal closes; click Close button → modal closes
