# Bulk Upload Jobs: Job Type Select (PLACEMENT_DOOH / DOOH_MULTIPLIER) and Grid Filter

## Overview
- Upstream has a second publisher-scoped bulk upload job, `DOOH_MULTIPLIER` (SSP-952). It replaces a screen's
  DOOH multiplier windows from a file. The portal can only create `PLACEMENT_DOOH` jobs: the form's
  **Job Type** is static text, and `BulkUploadJobsTab.jsx` hardcodes `job_type: 'PLACEMENT_DOOH'` in the
  multipart `body`.
- This change turns **Job Type** into a `<select>` with the two options `PLACEMENT_DOOH` (the default) and
  `DOOH_MULTIPLIER`. Exactly one is chosen, and it is what the upload sends.
- The **Upload Jobs** grid has to list jobs of both types. It gets a **Job Type** filter select
  (**All job types** / `PLACEMENT_DOOH` / `DOOH_MULTIPLIER`, default **All**), which the proxy forwards
  upstream as `job-type`.
- This also fixes a latent proxy bug. `ListJobs` sends `job_type=PLACEMENT_DOOH`, but upstream reads
  `job-type` (hyphen) and ignores unknown parameters. The filter has never been applied, and the grid has
  always shown every job whose owner id is the publisher.

## Context (from discovery)
- **Files involved:**
  - `frontend/src/components/BulkUploadJobsTab.jsx`: the form, the grid, the detail modal and the upload.
    The grid's **Job Type** column and the modal's **Job Type** row already render `job.job_type`.
  - `backend/handlers/bulk_upload_jobs.go`: `ListJobs` (the dead `job_type` param, line 72) and
    `CreateJob`, which passes the raw multipart body through.
  - `backend/server_test.go`: the `mockUpstream` / `appServer` harness. There are no bulk-upload tests yet.
  - `frontend/src/pages/PublisherDetail.jsx:267`: mounts the tab only while it is active, so the tab's
    state resets each time it is opened.
- **Upstream** (`360yield-api-inventory`, `BulkUploadJobController` + `BulkUploadJobFilterBuilder`):
  - `GET /publisher/v1/publishers/{publisherId}/bulk-upload-jobs` reads `job-type` and `job-status` from
    the raw param map. It applies `job-type` as a single `eq` on
    `BulkUploadJobType.valueOf(jobType.toUpperCase())`, so it takes **one** type per request. An unknown
    value throws `IllegalArgumentException`, which the shared `ExceptionHandlerController` answers
    with a 400.
  - The list is always scoped by `ownerObjectId = publisherId`.
  - `BulkUploadJobType` is `DSP_BUYER, DPO_LINE_ITEM_CREATION, PLACEMENT_DOOH, DOOH_MULTIPLIER`.
  - `POST` takes the same multipart shape for both DOOH types: a `body` part with
    `{job_type, owner_object_id}` and a `file` part. `owner_object_id` is the publisher in both cases.
  - `DOOH_MULTIPLIER` accepts **xlsx and CSV**: `BulkUploadTaskletDoohMultiplierServiceImpl.isCsv`
    switches on a MIME type containing `csv`. `PLACEMENT_DOOH` is xlsx only.
- **Patterns to follow:**
  - Pure, vitest-covered helpers in `src/utils/` for every decision a component makes (vitest runs in
    the node environment, so component logic is untestable), as `screenStatus.js` does with
    `SCREEN_STATUS_OPTIONS` / `screensQuery`.
  - A filter that sends **no** parameter for "All" (the `if (status)` guard in `screensQuery`).
  - A select-driven read filter forwarded as-is, as `publishers.go` does for the Screens `status`
    filter. (Review revisit: the plan first cited `dooh_metadata.go`'s `publisherId` check for a
    proxy-side allowlist, but that is an integer type check, not a duplicated enum.)
  - Our own query names are camelCase (`publisherId`); the proxy translates them to upstream's names.

## Development Approach
- **testing approach**: Regular (code first, then tests)
- complete each task fully before moving to the next
- make small, focused changes
- **CRITICAL: every task MUST include new/updated tests** for code changes in that task
  - tests are not optional - they are a required part of the checklist
  - write unit tests for new functions/methods
  - write unit tests for modified functions/methods
  - add new test cases for new code paths
  - update existing test cases if behavior changes
  - tests cover both success and error scenarios
- **CRITICAL: all tests must pass before starting next task** - no exceptions
- **CRITICAL: update this plan file when scope changes during implementation**
- run tests after each change
- maintain backward compatibility: a request without `jobType` behaves exactly as it does today, so an
  older cached bundle keeps working

## Testing Strategy
- **unit tests (Go)**: `backend/server_test.go`, through `mockUpstream` + `appServer`. Each test asserts
  the query upstream actually received.
- **unit tests (frontend)**: `frontend/src/utils/bulkUploadJobs.test.js` (vitest) for the new pure module.
- **e2e tests**: the project has none. The component wiring is covered by the manual checks under
  Post-Completion.

## Progress Tracking
- mark completed items with `[x]` immediately when done
- add newly discovered tasks with ➕ prefix
- document issues/blockers with ⚠️ prefix
- update plan if implementation deviates from original scope
- keep plan in sync with actual work done

## Solution Overview
- **Proxy:** `ListJobs` reads our optional `jobType` query parameter.
  - Blank or absent: no type parameter goes upstream, so the list holds every type, as today.
  - Any non-empty value: forwarded as-is as `job-type=<value>`. Upstream upper-cases it, accepts every
    `BulkUploadJobType` and answers its own 400 for the rest, which the proxy passes through. (Review
    revisit: the plan first kept a proxy allowlist of the two UI types answering `400 invalid jobType`;
    it was dropped because **All** already returns every type, so it guarded nothing, and it made
    adding a type a Go + JS change.)
  - The dead `job_type` parameter is removed.
  - `CreateJob` is unchanged: upstream validates `job_type` in the multipart body itself.
- **Frontend helper module** `src/utils/bulkUploadJobs.js` owns every job-type decision, so all of them
  are testable:
  - the two creatable types and the default
  - the grid filter's options
  - the file input's `accept` string and label per type, in one `UPLOAD_FILE_TYPES` map
  - the list query string
  - the multipart `body` JSON
- **Form:** a **Job Type** `<select>` replaces the static text. Changing the type clears the chosen file,
  re-mounting the `<input type="file">` through a `key`, since a file input cannot be cleared by state.
  It also clears the last upload result. Otherwise a `.csv` picked for `DOOH_MULTIPLIER` could be
  submitted as a `PLACEMENT_DOOH` job. The select is disabled while an upload is in flight, so a result
  can never land under a type other than the one it was sent as.
- **Grid:** a **Job Type** filter `<select>` next to **Refresh**, default **All job types**. Its
  `onChange` sets the filter and resets the page to 1 in the same handler, so React batches them into
  one fetch. An effect keyed on the filter would first fetch the old page under the new filter. The
  browser would abort that fetch, but the proxy and upstream would still run it, and it could briefly
  show "No bulk upload jobs found." The existing Job Type column and modal row already tell the two
  types apart.
- **After a successful upload** the filter goes back to **All job types** and the page to 1. Otherwise a
  `DOOH_MULTIPLIER` job uploaded while the grid is filtered to `PLACEMENT_DOOH` would not appear, and
  the upload would look as if it did nothing.
- **Why a filter and not just dropping the parameter:** the user chose the grid filter. It keeps
  upstream pagination exact for each type, and "All" covers the "both types" requirement. The other two
  enum types are not publisher-owned in practice, so they are not offered as filter options. They can
  still appear under **All**, as they could already.

## Technical Details
- **Proxy query contract:** `GET /api/publishers/{publisherId}/bulk-upload-jobs?page&limit&jobType`
  - Empty means absent. (Review revisit: the value is not trimmed, since it only ever comes from a
    fixed select; a padded value goes upstream verbatim and is upstream's 400.)
  - No proxy allowlist (review revisit): the value goes upstream verbatim and upstream's 400 for an
    unknown type stands.
  - Upstream receives `sort=-id&offset=..&limit=..[&job-type=..]`.
- **`frontend/src/utils/bulkUploadJobs.js`** (names indicative):
  - `JOB_TYPES = ['PLACEMENT_DOOH', 'DOOH_MULTIPLIER']`, `DEFAULT_JOB_TYPE = 'PLACEMENT_DOOH'`
    (review revisit: `JOB_TYPES` is `Object.keys(UPLOAD_FILE_TYPES)`, so the two cannot drift)
  - `JOB_TYPE_FILTER_OPTIONS = [{ value: '', label: 'All job types' }, ...JOB_TYPES as {value, label}]`
    (review revisit: `''` is the exported `ALL_JOB_TYPES_FILTER`, also the component's default and
    post-upload reset)
  - `UPLOAD_FILE_TYPES`, one `{ accept, label }` entry per job type:
    - `PLACEMENT_DOOH`:
      - `accept`: `'.xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'` (today's
        string)
      - `label`: `'File (.xlsx)'`
    - `DOOH_MULTIPLIER`:
      - `accept`: the same plus `',.csv,text/csv'`
      - `label`: `'File (.xlsx, .csv)'`
    - Upstream works out the MIME type with Tika from the file name, so a browser that labels a `.csv`
      as `application/vnd.ms-excel` (Windows) still gets the CSV path.
  - `jobsQuery({ page, limit, jobType })`: `?page=..&limit=..`, plus `&jobType=<value>` only when
    `jobType` is non-empty, `encodeURIComponent`d, behind a plain `if (jobType)` guard as `screensQuery`
    does with its select-driven `status`. (Review revisit: no trimming or blank check, since the value
    only ever comes from `JOB_TYPE_FILTER_OPTIONS`.)
  - `createJobBody(jobType, publisherId)`:
    `JSON.stringify({ job_type: jobType, owner_object_id: parseInt(publisherId, 10) })`
- **Component state added to `BulkUploadJobsTab`:**
  - `jobType` (default `DEFAULT_JOB_TYPE`)
  - `fileInputKey` (bumped to clear the input)
  - `jobTypeFilter` (default `''`), added to the list `useEffect` deps. The page reset happens in the
    select's `onChange` (`setJobTypeFilter(v); setJobsPage(1)`), **not** in an effect.
  - A successful upload calls `setJobTypeFilter('')`, `setJobsPage(1)`, bumps `fileInputKey` and
    bumps `refreshTick`. The tick is still needed when the filter and the page were already `''` and 1.

## What Goes Where
- **Implementation Steps** (`[ ]` checkboxes): proxy change and tests, helper module and tests, component
  wiring, docs.
- **Post-Completion** (no checkboxes): manual checks against acceptance with real files.

## Implementation Steps

### Task 1: Forward a validated `jobType` filter from the list proxy

**Files:**
- Modify: `backend/handlers/bulk_upload_jobs.go`
- Modify: `backend/server_test.go`

- [x] in `ListJobs`, remove `params.Set("job_type", "PLACEMENT_DOOH")`
- [x] read and trim `r.URL.Query().Get("jobType")`. Answer `400 invalid jobType` for a non-empty value
      outside `{PLACEMENT_DOOH, DOOH_MULTIPLIER}` before any upstream call. Otherwise set
      `params.Set("job-type", v)` when non-empty
- [x] write tests: `jobType=DOOH_MULTIPLIER` and `jobType=PLACEMENT_DOOH` each reach upstream as
      `job-type=<value>`, with `sort=-id`, `offset` and `limit` intact and the jobs and total mapped
- [x] write tests: no `jobType` (and a whitespace-only one) sends neither `job-type` nor `job_type`
      upstream
- [x] write tests: an unknown value (`DSP_BUYER`, `foo`, lowercase `dooh_multiplier`) is a 400, and the
      mock upstream records no call
- [x] run `cd backend && go test ./...`: must pass before task 2

### Task 2: Add the pure bulk-upload job-type helpers

**Files:**
- Create: `frontend/src/utils/bulkUploadJobs.js`
- Create: `frontend/src/utils/bulkUploadJobs.test.js`

- [x] create the module with `JOB_TYPES`, `DEFAULT_JOB_TYPE`, `JOB_TYPE_FILTER_OPTIONS`,
      `UPLOAD_FILE_TYPES`, `jobsQuery` and `createJobBody`, as in Technical Details
- [x] write tests: the default is `PLACEMENT_DOOH`; the filter options start with **All** (`''`) followed
      by exactly the two types
- [x] write tests: `UPLOAD_FILE_TYPES` has an entry for every value in `JOB_TYPES`. `PLACEMENT_DOOH`
      accepts and labels xlsx only; `DOOH_MULTIPLIER` accepts and labels xlsx + csv
- [x] write tests: `jobsQuery` omits `jobType` for `''`, `null` and whitespace. It sends a padded value
      trimmed (`' DOOH_MULTIPLIER '` becomes `&jobType=DOOH_MULTIPLIER`) and encodes the value.
      `createJobBody` carries the chosen type and a numeric `owner_object_id`
- [x] run `cd frontend && npm test`: must pass before task 3

### Task 3: Wire the Job Type select and the grid filter into `BulkUploadJobsTab`

**Files:**
- Modify: `frontend/src/components/BulkUploadJobsTab.jsx`

- [x] replace the static `PLACEMENT_DOOH` text with a `<select>` over `JOB_TYPES`, controlled by
      `jobType` (default `DEFAULT_JOB_TYPE`), with `disabled={uploading}`
- [x] on a type change, clear `uploadFile` and `uploadResult` and bump `fileInputKey`. Drive the file
      input's `accept` and its row label from `UPLOAD_FILE_TYPES[jobType]`
- [x] build the multipart `body` with `createJobBody(jobType, publisherId)`. After a successful upload:
      - bump `fileInputKey`, so the input does not keep showing the uploaded file's name
      - reset `jobTypeFilter` to `''` and `jobsPage` to 1, so the new job is visible whatever the filter
        was
      - bump `refreshTick` as today
- [x] add the **Job Type** filter `<select>` (`JOB_TYPE_FILTER_OPTIONS`) next to **Refresh**. Build the
      list URL with `jobsQuery` and add `jobTypeFilter` to the effect deps. In the select's `onChange`,
      set the filter and reset `jobsPage` to 1 together (one batched fetch, no reset effect)
- [x] style both selects inline, consistent with the form (no CSS files)
- [x] the component logic lives in the Task 2 helpers, which are already tested. Run `npm test` and
      `npm run build`: both must pass before task 4

### Task 4: Verify acceptance criteria
- [x] Job Type select offers exactly `PLACEMENT_DOOH` and `DOOH_MULTIPLIER`, defaults to `PLACEMENT_DOOH`,
      and the upload sends the selected type
- [x] the grid lists both types under **All job types**, and only one type under each type filter
- [x] switching the job type clears a chosen file; `.csv` is offered only for `DOOH_MULTIPLIER`
- [x] the Job Type select is disabled during an upload, and a successful upload resets the grid filter to
      **All job types**
- [x] run the full suites: `cd backend && go test ./... && go build ./...` and
      `cd frontend && npm test && npm run build`
- [x] the project has no e2e tests; do the manual checks in Post-Completion (skipped - not automatable; needs a live upstream and real files, left in Post-Completion)

### Task 5: [Final] Update documentation
- [x] `AGENTS.md`:
  - add `&jobType` to the bulk-upload-jobs `GET` route line
  - extend the `handlers/bulk_upload_jobs.go` row with:
    - the `jobType` filter and its allowlist
    - that upstream spells the parameter `job-type` with a hyphen
    - that upstream **silently ignores an unknown parameter**, as the `/dooh-metadata` bullet says.
      That was why the old `job_type` filter never applied.
  - extend the `components/BulkUploadJobsTab.jsx` row
  - add `utils/bulkUploadJobs.js` to the frontend layout table
- [x] `CHANGELOG.md`: add a new `## 2026-12-18` heading above `## 2026-12-15`, in the existing format,
      with a `### Features` section:
  - choose **DOOH_MULTIPLIER** when creating a bulk upload job, with CSV accepted for it
  - filter the Upload Jobs list by job type
  - No Bug Fixes entry: under **All job types** the list behaves exactly as before, so users see no
    fix. The dead `job_type` parameter is recorded in AGENTS.md instead.
- [x] move this plan to `docs/plans/completed/` (left to the exec harness, which moves the plan after all tasks finish)

## Post-Completion
*Items requiring manual intervention or external systems - no checkboxes, informational only*

**Manual verification** (against acceptance, `make up` or `npm run dev`):
- Upload a valid DOOH multiplier xlsx and a CSV as `DOOH_MULTIPLIER`. Both should return 201 with a job
  id, and the jobs should appear under **All** and under the `DOOH_MULTIPLIER` filter with the right Job
  Type. Open one and check the task details in the modal.
- Upload a `PLACEMENT_DOOH` xlsx and check it still works and is listed under its own filter.
- Pick a `.csv` under `DOOH_MULTIPLIER`, switch to `PLACEMENT_DOOH`, and check the file is cleared and the
  picker no longer offers `.csv`.
- Paging under a filter: totals and page count match the filtered set. Changing the filter while on
  page 2 or later sends a single list request (check the Network tab) and lands on page 1.
- With the grid filtered to `PLACEMENT_DOOH`, upload a `DOOH_MULTIPLIER` file. The filter should switch
  back to **All job types** and the new job should be listed.
- The Job Type select is disabled while an upload is running.
- On Windows, a `.csv` upload as `DOOH_MULTIPLIER` still goes through the CSV path.

**Possible follow-up (not in scope):**
- Upstream serves a per-type template at
  `GET /publisher/v1/publishers/bulk-upload-jobs/sample-file?job-type=<type>`. A "Download template" link
  beside the Job Type select would need a new proxy route. Worth a backlog item if wanted.
