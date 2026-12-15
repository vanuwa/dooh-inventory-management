# DOOH screen soft delete — the `deleted` status

## Overview

`360yield-api-inventory` (SSP-1125, merged) added `deleted` as a third `status` on the DOOH settings
endpoints — `placement_dooh.status_id = 3`, a **soft delete** any `PUT` caller may set and revert. This
plan teaches `dooh-inventory-management` to use it:

- **Delete becomes soft by default.** "Confirm Deletion" sends one `PUT` flipping the selected rows to
  `status: "deleted"` instead of `DELETE ?ids=`.
- **Hard delete stays reachable** behind an opt-in checkbox on the confirmation dialog, on its own row
  above Cancel / Confirm Deletion. Checked → today's `DELETE ?ids=` purge, unchanged.
- **The Screens status filter gains "Deleted only".** "All" is left exactly as it is — it sends no
  `status` parameter and inherits whatever upstream's default shows, which now means everything *except*
  deleted. Deleted rows are reached through the new option.
- **The Edit screen dialog offers `deleted`**, so a single screen can be soft-deleted (and restored)
  without going through select mode.
- A screen with `status: "deleted"` renders as a distinct badge instead of masquerading as "Inactive".

The layout does not change: same toolbar, same buttons, same dialog — one extra select option, one extra
checkbox row, one extra badge colour.

## Context (from discovery)

### Upstream contract (`360yield-api-inventory`, `docs/plans/completed/20260923-SSP-1125-dooh-deleted-player-status.md`)

Verified against the merged Java sources, not just the plan.

| Behaviour | Detail |
|---|---|
| Vocabulary | `DoohPlayerStatus.DELETED("deleted", Status.DELETED_STATUS)` — `status_id = 3` (`Status.java`: regular 1, inactive 5, deleted 3) |
| Soft delete | `PUT .../dooh-settings` with `status: "deleted"`. `PUT` with `"active"` restores losslessly — `PlacementDoohDto` has no multiplier field, so `updateAll` cannot touch multipliers |
| List filter | `status` is **comma-separated**. Absent → deny-list `status_id IS NULL OR status_id <> 3`. `active` → `in(1)`. `active,inactive,deleted` → `in(1,5,3)`. Present-but-empty or unknown token → `IllegalArgumentException` → **400** |
| Get by id | `GET .../dooh-settings/{id}` bypasses the filter builder and still returns a deleted row (`200`, `status: "deleted"`) |
| Hard delete | admin-only `DELETE ?ids=` unchanged; still purges, including deleted rows |
| Create | `POST` refuses a `player_id` that exists as a soft-deleted row: `placement.dooh.duplicate.deleted.in.db` — "restore or overwrite it via PUT" |
| Collection cap | `PlacementDoohsDto.MAX_ITEMS = 1000`, `@Size(max = MAX_ITEMS)` — the same 1000 already mirrored here as `doohIDsLimit` / `MAX_DELETE_IDS` |
| **`PUT` is a full overwrite** | `PlacementDoohConverter.applyScreenFields` writes every column unconditionally — `setScreenImgUrl`, `setRegion`, `setZip`, `setAddress`, `setWidth`, `setHeight`, `setMinDuration`, `setMaxDuration`, `setCpm`, `setCurrency(findByCode(...))`. An **absent** key arrives as a `null` DTO getter and is written as `NULL`; an **empty-string** key is written as `''` |
| **`orientation` is server-computed** | `PlacementDoohDto:48` is `@JsonProperty(access = READ_ONLY)` and `applyScreenFields:189` does `setOrientation(computeOrientation(resolutionWidth, resolutionHeight))`. Sending it is a no-op; a `PUT` **recomputes** it from the stored resolution |
| `PUT` validation | `PlacementDoohValidatorImpl.validateAllForUpdate` requires `id` per row (`placement.dooh.id.required`) and rejects duplicate ids, then re-validates every field: `player_id`, `resolution_width/height`, `venue_type_id`, `venue_type_tax` (looked up — not-found/ambiguous → 400), `lat`, `lon`, `country_code` (looked up), `city`, `allowed_content`, `screen_img_url` URL validity, and the `cpm`↔`currency_code` mutual requirement |
| **Batch errors are index-keyed, not id-keyed** | `validateAll` sets `indexed = dtos.size() > 1`, and `withIndexPrefix` rewrites each `propertyName` to `dooh_settings[<i>].<field>`; `ApiPlacementDoohSettingsServiceImpl.updateAll` does the same for not-found rows. **No id and no `player_id` appears anywhere in the message.** A single-row PUT is *not* indexed and keeps the bare property name |

### This repository

- `backend/handlers/publishers.go:400` — `GetPlacementDoohSettings` forwards `status` **verbatim**
  (`params.Set("status", status)`, then `params.Encode()`). A CSV value survives as
  `status=active%2Cinactive%2Cdeleted`, which Spring decodes before `PlacementDoohFilterBuilder` sees it.
  **No production change is expected here** — Task 4 exists to prove that, not to alter it.
- `backend/handlers/publishers.go:409-412` — on a non-200 the handler does `w.WriteHeader(status); return`
  and **discards the upstream body**.
- `backend/main.go:117` — `writeAllowed` matches `/dooh-settings` by **path suffix, method-agnostic**, so
  the soft-delete `PUT` is already permitted. No middleware change.
- `backend/handlers/publishers.go:81-107` — `PlacementDoohItem` declares `DeviceID`, `ScreenImgURL`,
  `Region`, `Zip`, `Address`, `CurrencyCode` as **plain `string` with no `omitempty`**, while `Width`,
  `Height`, `MinDuration`, `MaxDuration`, `AvgWeeklyAudience`, `CPM` are pointers. `GetPlacementDoohSettings`
  re-marshals the struct (`:422`), so an upstream `null` in any of those six string fields reaches the
  browser as `""`, not `null`. **This is the fact the soft-delete body has to be built around** — see
  Technical Details.
- `backend/handlers/publishers.go:1144` `proxyDoohSettings` — shared by PUT/POST/DELETE, `io.ReadAll(r.Body)`,
  no size limit. No change.
- `backend/handlers/proxy.go:92` — `http.DefaultClient.Do(req)`, **no client timeout**.
- `frontend/src/pages/PlacementDetail.jsx`
  - `:63` `FIELD_OPTIONS.status = ['active', 'inactive']` — drives the edit **and create** dropdown.
  - `:108` `useState('active')` — the default filter.
  - `:178` `useEffect(() => setPage(1), [committedSearch, statusFilter])`.
  - `:194` the create-mode default `status: 'active'`.
  - `:231` `if (statusFilter) path += \`&status=${statusFilter}\`` — unencoded.
  - `:240-255` the screens fetch: `.then(res => res.json())` with **no `res.ok` check**.
  - `:294` `handleDeleted(ids)` — drops the ids from `selected`, closes the dialog, returns to page 1.
  - `:322` `downloadScreensCSV` — pages through `screensPath`, so it inherits the filter.
  - `:443-447` `handleSave`'s payload filter:
    `(v != null && v !== '') || (selectedScreen[k] != null && selectedScreen[k] !== '')`.
  - `:564` the select: `All` (`''`) / `Active only` / `Inactive only`.
  - `:690` `<StatusBadge active={sc.status === 'active'} />` — the grid status cell.
  - `:773-786` the modal's field renderer: `FIELD_OPTIONS[field]` → `<select>` in edit *and* create mode;
    view mode prints the raw string.
- `frontend/src/components/DeleteScreensModal.jsx` — holds `checked` (a `Set` of ids), renders the row table,
  `handleConfirm` (`:36`) calls `DELETE ?ids=`, surfaces the upstream body through `formatApiError` and
  **stays open on error** so the user can uncheck an offending row and retry. `:109` is the second and last
  place a screen status is rendered. `:147` — the confirm button is red `#dc2626`.
- `frontend/src/utils/formatApiError.js:8` — renders each entry as `property_name: description`.
- `frontend/src/components/StatusBadge.jsx:1-7` — the `badge` base style is module-level and **not exported**;
  `:9` `StatusBadge({ active, labels })` is binary. Its **six** call sites — `Publishers.jsx:133`,
  `PublisherDetail.jsx:153` and `:246`, `PlacementDetail.jsx:524` and `:528`, `PublisherUsersTab.jsx:145` —
  all pass **booleans**, not screen statuses, so a screen badge can be added beside it without touching them.
- The `selected` Map in `PlacementDetail` holds **whole row objects**, and `PlacementDoohItem` carries every
  field `PUT` validates, `id` and `allowed_content` included. So the soft-delete body needs no re-fetch.
- `frontend/nginx.conf` — sets `large_client_header_buffers 4 16k` for the delete selector, but sets neither
  `client_max_body_size` (nginx default **1 MB**) nor `proxy_read_timeout` (default **60s**).
- `frontend/src/pages/DoohMetadata.jsx` + `components/ScreenMap.jsx` → `backend/main.go:54` →
  `handlers/dooh_metadata.go:105` `GET /admin/v1/dooh-metadata`. Neither sends nor renders `status`.
- **Tests:** `frontend/vite.config.js` declares no `test` key, so vitest runs in **node** — no jsdom, no
  React Testing Library. The unit-testable surface is pure helpers under `src/utils` (`apiEnvironment.js`,
  `formatApiError.js` and their `.test.js` neighbours). Component behaviour is covered by manual
  verification, so **every new decision in this plan is pushed into a pure helper**.
- `backend/server_test.go` — `TestPlacementDoohSettings_StatusPassthrough` (`:615`) is the template for the
  new filter test; `TestNginxAllowsMaxDoohSelector` (`:886`) is the template for the new nginx guards
  (`nginxCommentPattern` at `:872`, the `t.Skipf` backend-only fallback at `:891`).
- `plans/` is **gitignored** in this repo. The plan file is deliberately not committed; a task that reports
  "could not commit the plan" has not failed.

## Development Approach

- **testing approach**: Regular (code first, then tests) — tests remain a required deliverable of every task.
- complete each task fully before moving to the next; small, focused changes.
- **CRITICAL: every task MUST include new/updated tests** for the code it changes (success and error paths).
- **CRITICAL: all tests must pass before starting the next task.**
  - backend: `cd backend && go build ./... && go vet ./... && gofmt -l . && go test ./...`
  - frontend: `cd frontend && npm test` and `npm run build`
- **CRITICAL: update this plan file when scope changes during implementation.**
- Push every new rule into a pure helper under `src/utils` — vitest cannot render components here.
- Do not "improve" adjacent code. The binary `StatusBadge`, `handleSave`'s payload filter, the missing
  `res.ok` check on the screens fetch and the `resolveTotal` fallback are all out of scope.
- Commit convention: this repo's `feat:` / `fix:` / `docs:` / `refactor:` prefixes, **past tense** subject
  and body, no attribution trailer.

## Testing Strategy

- **frontend unit tests (vitest, node)**: `src/utils/screenStatus.test.js` covers the filter option table,
  the badge mapping, the soft-delete body builder and the batch-error labeller. The body builder's tests
  are the guard against `PUT`'s full-overwrite semantics — in both directions: no set value may be lost,
  and no `NULL` column may be rewritten as `''`.
- **backend unit tests (go test)**: `status` passthrough against the mock upstream, covering the new
  `deleted` token and the absent-parameter case that "All" relies on; the nginx
  `client_max_body_size` and `proxy_read_timeout` guards.
- **no e2e suite** in this repo — the dialog, the grid and the edit modal are covered by the
  Post-Completion manual checklist.

## Progress Tracking

- mark completed items with `[x]` immediately when done
- add newly discovered tasks with ➕ prefix
- document issues/blockers with ⚠️ prefix
- keep the plan in sync with the work actually done

## Solution Overview

1. **One helper module owns every new decision.** `frontend/src/utils/screenStatus.js` exports the filter
   option table, the badge descriptor, the soft-delete request body and the batch-error labeller. It is
   pure, so vitest can reach it.
2. **The filter table gains one row and changes nothing else.** "All" keeps its empty value and keeps
   sending no `status` parameter, so `PlacementDetail`'s existing `if (statusFilter)` guard stays
   load-bearing and the `useEffect` that resets the page keeps working untouched.
3. **Soft delete sends the row with empty keys dropped and `status` flipped** — the same shape
   `handleSave` already sends, for the same reason. See Technical Details for why copying the row *whole*
   would corrupt data.
4. **Hard delete is an opt-in on the same dialog.** `DeleteScreensModal` grows a `hardDelete` boolean; it
   picks the request and the warning text. Everything else — the row table, the per-row checkboxes, the
   `formatApiError` rendering, the stay-open-on-error behaviour, the `onDeleted(ids)` contract and the
   page-1 refetch — is reused as is.
5. **The screen badge gets a third state** next to the existing boolean one, so "Deleted only" doesn't
   return a page of rows all labelled "Inactive". `null`/unknown keeps rendering exactly as it does today.

## Technical Details

### Filter option table

| Label | `statusFilter` value | sent as | upstream predicate |
|---|---|---|---|
| All | `''` (unchanged) | *no `status` parameter* | `status_id IS NULL OR status_id <> 3` |
| Active only (**default**) | `active` | `?status=active` | `status_id in (1)` |
| Inactive only | `inactive` | `?status=inactive` | `status_id in (5)` |
| Deleted only | `deleted` | `?status=deleted` | `status_id in (3)` |

**"All" is deliberately left alone** — it sends no `status` and inherits upstream's default. Two
consequences worth stating, both accepted:

- **"All" does not include deleted.** Upstream's absent-`status` default is the deny-list
  `status_id IS NULL OR status_id <> 3`, so the option means "everything except deleted". Deleted rows are
  reached only through **Deleted only**. The label stays "All" rather than "All except deleted", because
  the option is unchanged from today and the deleted rows have their own entry directly beneath it.
- **Nothing that is visible today becomes invisible.** Because "All" still sends no parameter, a row
  carrying a `NULL` or unmapped `status_id` (2, 4, …) keeps listing exactly as it does now. An explicit
  `active,inactive,deleted` allow-list would have hidden those rows with no option able to ask for them
  back; not sending it avoids that class of problem entirely, and needs no production `status_id` survey.

The single-token values mean nothing in this table needs URL-encoding, but `screensPath` gets
`encodeURIComponent` anyway — it costs one call and the value is interpolated straight into a URL.

### Soft-delete request

```
PUT /api/publishers/{publisherId}/placements/{placementId}/dooh-settings
{ "dooh_settings": [ { ...row, "status": "deleted" }, { ...row, "status": "deleted" } ] }
```

- One request, all-or-nothing, matching the hard delete it replaces. Rows are the **checked** subset of the
  dialog's snapshot. Capped by the existing `MAX_DELETE_IDS = 1000`, which equals upstream `MAX_ITEMS`.
- **Keys whose value is `null` or `''` are dropped**, exactly as `handleSave` does. This is not cosmetic:

  | | key sent | converter writes | result |
  |---|---|---|---|
  | copy the row whole | `"region": ""` | `setRegion("")` | a column that held `NULL` is rewritten as `''` |
  | drop empty keys | *absent* | `setRegion(null)` | `NULL` stays `NULL` |

  Six fields — `device_id`, `screen_img_url`, `region`, `zip`, `address`, `currency_code` — are plain
  non-`omitempty` Go strings in `PlacementDoohItem`, so an upstream `NULL` already reaches the browser as
  `""`. Copying the row whole would therefore write `''` into up to six `NULL` columns on every soft delete,
  across up to 1000 rows, each landing in the row's `Action.UPDATE` history diff. Dropping empty keys is
  the round-trip-faithful option, not merely the tidier one.
- **Numeric zero must survive.** `lat: 0` / `lon: 0` is a valid coordinate, and `width: 0` is storable.
  `v != null && v !== ''` keeps `0`; a truthiness test (`if (v)`) would silently drop it. Tested explicitly.
- **`id` is load-bearing** — `validateAllForUpdate` raises `placement.dooh.id.required` per row and
  `updateAll` looks each row up by it. It is always a non-zero number in a grid row, so the filter keeps it;
  asserted in the tests anyway.
- ⚠️ `PUT` recomputes `orientation` from the stored resolution (`READ_ONLY` on the DTO), so a legacy row
  whose stored orientation disagrees with its resolution is normalised as a side effect of being
  soft-deleted. Harmless, but it means the operation is not literally "change one column".
- ⚠️ `PUT` re-validates every field of every row, while `DELETE` validates nothing. A legacy row that no
  longer satisfies current validation fails the **whole batch** where a hard delete would have succeeded.
  The real failure classes are `venue_type_tax` not-found/ambiguous, an invalid `venue_type_id`, a
  `cpm` set with no `currency_code` (pre-SSP-1106 rows), a non-URL `screen_img_url`, non-positive numerics
  and out-of-range lat/lon. *Not* `orientation` — it is never validated. Recovery is to uncheck the named
  row (or repair the field in the edit dialog) and retry, which requires the labeller below. Ticking hard
  delete is **not** the way round it: that purges every ticked screen, not just the offending one.

### Batch-error labelling

Upstream keys batch errors by **array index**, not by id:

```
dooh_settings[7].venue_type_tax: DOOH venue type taxonomy 'X' not found
```

`formatApiError` renders `property_name: description`, so the user would see an index into a request array
they never saw — useless for deciding which row to uncheck. The index is deterministic (it is the position
in the array Task 7 builds), so a pure helper rewrites it before rendering:

```
screen 4711 (test-player-042) — venue_type_tax: DOOH venue type taxonomy 'X' not found
```

`labelBatchErrors(errData, sentScreens)` maps `dooh_settings[<i>].<field>` → `screen <id> (<player_id>) — <field>`,
and `dooh_settings[<i>]` with no field suffix → `screen <id> (<player_id>)`. It leaves every other
`property_name` untouched, so the single-row case (never indexed upstream) and the hard-delete path both
pass through unchanged, and an out-of-range or unparseable index degrades to the original string rather
than throwing. `formatApiError` itself is **not** modified.

### Hard-delete opt-in

- A checkbox row between `modalBody` and `modalFooter`: **"Permanently delete instead (cannot be undone)"**,
  unchecked by default, `disabled` while submitting, wrapped in a `<label>` so the text is clickable.
- Warning text switches with it:
  - soft — "This marks the screens below as deleted. They stop serving and are hidden from the default
    view, and can be restored by setting the status back to active."
  - hard — the current "This permanently deletes the screens below. This cannot be undone."
- The confirm button keeps the label "Confirm Deletion" and its existing red `#dc2626` styling in **both**
  modes; only the warning text and the checkbox distinguish them, so the destructive affordance is the
  checkbox the user had to reach for. Dialog title stays `Delete {n} screen(s)`.

### Badge

`screenStatusBadge(status)` → `{ label, background, color }`:

| status | label | background | color |
|---|---|---|---|
| `active` | Active | `#dcfce7` | `#15803d` |
| `deleted` | Deleted | `#ffe4e6` | `#9f1239` |
| anything else (`inactive`, `null`, unknown) | Inactive | `#f3f4f6` | `#6b7280` |

The fall-through row is deliberate: it reproduces today's rendering for a `null` status exactly, so only
genuinely deleted rows change appearance. Rose is chosen over the `#dc2626` of the Delete button so a grid
full of deleted rows does not read as a grid full of errors.

### Edit dialog

`FIELD_OPTIONS.status` gains `'deleted'`, but the modal's renderer selects the option list per mode:
**create** keeps `['active', 'inactive']`, **edit** gets all three. Creating a row that is born deleted is
meaningless, and upstream would reject the next `POST` of the same `player_id` as a deleted duplicate — so
the option is simply not offered on create.

### nginx limits

Two defaults sit between the browser and Go, and a 1000-row soft-delete `PUT` crosses both:

- `client_max_body_size` (default **1 MB**) — a 1000-row body runs ~0.4–1.0 MB depending on how long
  `address`, `screen_img_url` and `player_id` run. Over it, nginx answers **413** before the request
  reaches Go. Set `8m`.
- `proxy_read_timeout` (default **60s**) — upstream `updateAll` runs 1000 × (validate + venue-type,
  country and currency lookups + save + history write) inside one transaction, far heavier than the single
  bulk `deleteAll` the hard path uses. `backend/handlers/proxy.go:92` uses `http.DefaultClient` with no
  timeout of its own, so nginx's 60s is the binding limit. A 504 there while the transaction commits would
  show "Delete failed" on a delete that actually succeeded — the worst possible failure mode for this
  dialog. Set `300s` on the `/api/` location.

Both are guarded by tests, exactly as `large_client_header_buffers` already is.

## What Goes Where

- **Implementation Steps**: code, tests and docs in this repository.
- **Post-Completion**: manual UI verification against a live stack, the production `status_id` preflight,
  and the cross-repo consequences of SSP-1126.

## Implementation Steps

### Task 1: Add the `screenStatus` helper module

**Files:**
- Create: `frontend/src/utils/screenStatus.js`
- Create: `frontend/src/utils/screenStatus.test.js`

- [x] export `SCREEN_STATUS_OPTIONS`, an ordered `[{ value, label }]` table matching the Technical Details
      grid: `{ value: '', label: 'All' }` (unchanged — no parameter, upstream's own default), then
      `active` / `inactive` / `deleted`. Comment that the empty "All" value is what keeps the upstream
      deny-list default reachable, and that it therefore excludes deleted by design
- [x] export `screenStatusBadge(status)` returning `{ label, background, color }` per the badge table, with
      the non-`active`/non-`deleted` fall-through preserving today's grey "Inactive"
- [x] export `softDeleteBody(screens)` returning `{ dooh_settings: [...] }` where each row is the source row
      with `null`/`''` values dropped and `status: 'deleted'` set; comment *why* the empty keys are dropped
      (upstream overwrites every column it is given, and six string fields arrive from our own proxy as
      `""` rather than `null` — see `PlacementDoohItem`), and that it must not mutate its input
- [x] export `labelBatchErrors(errData, sentScreens)` rewriting `property_name` of the form
      `dooh_settings[<i>].<field>` / `dooh_settings[<i>]` into `screen <id> (<player_id>) — <field>`,
      leaving every other property name untouched and returning `errData` unchanged when it has no
      `messages` array
- [x] write tests: `SCREEN_STATUS_OPTIONS` contains the `'active'` default (guards `useState('active')`
      drifting out of the table), every non-empty value is one of the three tokens the upstream vocabulary
      defines, and exactly one option has the empty value (the absent-parameter "All")
- [x] write tests: `screenStatusBadge` for `active`, `inactive`, `deleted`, `null`, `undefined` and an
      unknown string — the last four all resolve to the grey Inactive descriptor
- [x] write tests: `softDeleteBody` against a fixture row modelled on a real `PlacementDoohItem` payload —
      sets `status: 'deleted'` on every row; **keeps** `id`, `player_id`, `lat: 0`, `lon: 0` and `width: 0`;
      **drops** `device_id: ''`, `screen_img_url: ''`, `region: ''`, `zip: ''`, `address: ''`,
      `currency_code: ''` and `cpm: null`; does not mutate its input; returns `{ dooh_settings: [] }` for
      an empty array
- [x] write tests: `labelBatchErrors` maps an indexed property to the screen's id and player id, passes a
      bare `venue_type_tax` through untouched (the single-row case), passes a hard-delete `ids` property
      through untouched, and degrades gracefully on an index with no matching row
- [x] run `cd frontend && npm test` — must pass before task 2

### Task 2: Render a distinct badge for deleted screens

**Files:**
- Modify: `frontend/src/components/StatusBadge.jsx`
- Modify: `frontend/src/pages/PlacementDetail.jsx`
- Modify: `frontend/src/components/DeleteScreensModal.jsx`

- [x] in `StatusBadge.jsx`, add and export `ScreenStatusBadge({ status })` **in that same file**, so it can
      reuse the unexported module-level `badge` base style, taking its colours from `screenStatusBadge(status)`
- [x] leave `StatusBadge` itself untouched — its six call sites pass booleans, not screen statuses
- [x] replace `PlacementDetail.jsx:690` `<StatusBadge active={sc.status === 'active'} />` with
      `<ScreenStatusBadge status={sc.status} />`
- [x] replace `DeleteScreensModal.jsx:109` the same way
- [x] no new test file — the mapping is already covered by `screenStatus.test.js`; verify the two call
      sites compile and that nothing else used the old expression
- [x] run `cd frontend && npm test && npm run build` — must pass before task 3

### Task 3: Add the "Deleted only" filter option

**Files:**
- Modify: `frontend/src/pages/PlacementDetail.jsx`

- [x] render the status `<select>` at `:564` from `SCREEN_STATUS_OPTIONS` instead of hard-coded `<option>`s
- [x] keep `useState('active')` at `:108` as the default — the landing view still shows active screens only
- [x] leave "All" sending nothing: the `if (statusFilter)` guard at `:231` stays exactly as it is and stays
      load-bearing, because the "All" option's value is still `''`
- [x] in `screensPath` (`:231`) wrap the value: `&status=${encodeURIComponent(statusFilter)}` — the current
      tokens need no encoding, but the value is interpolated straight into a URL
- [x] confirm the `useEffect` at `:178` (`setPage(1)` on `statusFilter` change) still covers the new option,
      and that `downloadScreensCSV` (`:322`) inherits the filter through `screensPath` — the export follows
      whatever the grid is showing, including a deleted-only view
- [x] run `cd frontend && npm test && npm run build` — must pass before task 4

### Task 4: Prove the backend forwards the `deleted` status

**Files:**
- Modify: `backend/server_test.go`

- [x] extend `TestPlacementDoohSettings_StatusPassthrough` (`:615`) into a table over `active`, `inactive`
      and `deleted`, asserting the mock upstream sees each value verbatim. Deliberately small: the existing
      `inactive` case already proves the mechanism, so this is a cheap regression guard on the new token,
      not a new mechanism
- [x] add a case with **no** `status` query parameter, asserting the proxy forwards none either — this is
      what keeps the "All" option on upstream's own deny-list default, and nothing tests it today
- [x] make **no** production change to `GetPlacementDoohSettings` unless a test proves one is needed; if a
      value does not survive, fix it at `publishers.go:400` and record a ⚠️ note here
- [x] run `cd backend && go build ./... && go vet ./... && gofmt -l . && go test ./...` — must pass before task 5

### Task 5: Offer `deleted` in the Edit screen dialog

**Files:**
- Modify: `frontend/src/pages/PlacementDetail.jsx`

- [x] add `'deleted'` to `FIELD_OPTIONS.status` (`:63`)
- [x] in the modal renderer (`:773`), pick the option list per mode so **create** still offers only
      `active` / `inactive` — a screen cannot sensibly be born deleted, and upstream would then reject the
      next `POST` of that `player_id` as a deleted duplicate. A small `CREATE_STATUS_OPTIONS` module constant
      or an inline filter, whichever reads closer to the surrounding code
- [x] leave `handleSave` and its payload filter alone — status is a plain string field and already rides
      through; this task adds an option, not a code path
- [x] leave the create-mode default (`status: 'active'`, `:194`) unchanged
- [x] verify the view-mode cell prints `deleted` as plain text (it renders `String(displaySource[field])`)
      and that the grid row updates in place after a save, matching today's active→inactive behaviour
- [x] run `cd frontend && npm test && npm run build` — must pass before task 6

### Task 6: Raise the nginx body and timeout limits for the soft-delete PUT

Deliberately **before** Task 7: once the soft-delete PUT ships, a 1000-row confirm must not meet nginx's
1 MB / 60s defaults. This task has no dependency on Task 7 and its gate passes standalone.

**Files:**
- Modify: `frontend/nginx.conf`
- Modify: `backend/server_test.go`

- [x] add `client_max_body_size 8m;` to the `server` block with a comment stating why (a 1000-row
      soft-delete `PUT` body straddles the 1 MB default and would 413 before reaching Go), in the same
      style as the `large_client_header_buffers` comment above it
- [x] add `proxy_read_timeout 300s;` to the `location /api/` block with a comment: upstream `updateAll`
      validates, looks up and history-writes 1000 rows in one transaction, and Go's `http.DefaultClient`
      imposes no timeout of its own, so nginx's 60s default is the binding limit — a 504 here would report
      failure on a delete that committed
- [x] add `TestNginxAllowsSoftDeletePut`, modelled on `TestNginxAllowsMaxDoohSelector` (`:886`): read
      `frontend/nginx.conf`, strip comments with the existing `nginxCommentPattern` (`:872`), match
      `client_max_body_size` and `proxy_read_timeout`, parse the `k`/`m` and `s` suffixes, and require at
      least 2 MB and at least 120s
- [x] keep the `t.Skipf` fallback (`:891`) so `go test ./...` still works in a backend-only checkout
- [x] state the worst-case estimate in the test comment (1000 rows × ~1 KB) so the thresholds are traceable
- [x] run `cd backend && go test ./...` — must pass before task 7

### Task 7: Soft-delete by default, hard delete behind a checkbox

**Files:**
- Modify: `frontend/src/components/DeleteScreensModal.jsx`

- [x] add `const [hardDelete, setHardDelete] = useState(false)`
- [x] compute the checked rows once — `const rows = screens.filter(sc => checked.has(sc.id))` — and use it
      for both the id list and the body, so the array the error labeller indexes into is the array sent
- [x] branch `handleConfirm`: when `hardDelete` keep today's
      `DELETE .../dooh-settings?ids=${ids.join(',')}`; otherwise `PUT .../dooh-settings` with
      `JSON.stringify(softDeleteBody(rows))`
- [x] on a soft-delete failure, run the parsed body through `labelBatchErrors(errData, rows)` before
      `formatApiError`, so the message names the screen instead of an array index; leave the hard-delete
      error path exactly as it is
- [x] keep the rest of `handleConfirm` shared: the `submitting` guard, the `bodyRef.current.scrollTop = 0`
      reset, the stay-open-on-error path and the `onDeleted(ids)` call
- [x] render the checkbox on its own row between `modalBody` and `modalFooter`, labelled
      "Permanently delete instead (cannot be undone)", `disabled={submitting}`, wired with a `<label>`
- [x] switch the `warning` text on `hardDelete` per Technical Details; keep the confirm button label
      "Confirm Deletion" (and "Deleting…" while submitting) **and its red styling** in both modes
- [x] leave `PlacementDetail.handleDeleted` (`:294`) untouched. Note in a comment that the soft-deleted
      rows drop out of every filter except **Deleted only** — **All** sends no `status` and inherits
      upstream's deny-list default, which excludes deleted rows too — and that under **Deleted only**
      they legitimately remain in the grid after the refetch, now unselected and wearing the Deleted
      badge, which is correct, not a bug to "fix"
- [x] no new test file — the request body and the error labelling are covered by Task 1; the dialog itself
      is a component and is covered by the Post-Completion checklist
- [x] run `cd frontend && npm test && npm run build` — must pass before task 8

### Task 8: Verify acceptance criteria

- [x] every requirement in Overview is implemented: soft delete by default
      (`DeleteScreensModal.handleConfirm` → `PUT` + `softDeleteBody(rows)`), hard-delete checkbox
      (`hardDelete` state → today's `DELETE ?ids=`), Deleted filter option (`SCREEN_STATUS_OPTIONS` drives
      the `<select>` at `PlacementDetail:571`), `deleted` in the Edit dialog (`FIELD_OPTIONS.status` +
      `CREATE_STATUS_OPTIONS`), the rose Deleted badge (`ScreenStatusBadge` at both call sites),
      unchanged layout (one extra option, one extra checkbox row, one extra badge colour).
      Historical note: an earlier draft of this checkbox described "All" as covering three statuses,
      which contradicted the Overview and the Technical Details filter table. The Overview won —
      **"All" is left exactly as it is**, sending no `status` and therefore excluding deleted — and the
      code matches it (the load-bearing guard is now the `if (status)` test inside the pure
      `screensQuery()` helper in `utils/screenStatus.js`, "All" value still `''`)
- [x] edge cases handled: unchecking rows narrows both request shapes (`rows = screens.filter(sc =>
      checked.has(sc.id))` is built once and feeds both `ids` and `softDeleteBody`); an upstream validation
      failure keeps the dialog open (`ok` stays false → `setSubmitting(false)` + scroll reset, no `onClose`)
      with a message naming the screen (`labelBatchErrors(errData, rows)` before `formatApiError`); a
      deleted row can still be hard-deleted (selection and the `DELETE ?ids=` path are status-agnostic and
      untouched); setting a deleted screen back to `active` in the Edit dialog restores it (`status` is a
      non-empty string so it survives `handleSave`'s payload filter, and the grid row updates in place)
- [x] `cd backend && go build ./... && go vet ./... && gofmt -l . && go test ./...` — all pass, `gofmt`
      printed nothing
- [x] `cd frontend && npm test && npm run build` — 66 tests in 3 files pass, build clean
- [x] `docker compose config` parses; a daemon **was** available, so `make rebuild-api` and `make rebuild-ui`
      both ran and succeeded — containers back Up, and `nginx -t` inside the ui container confirms the new
      `client_max_body_size` / `proxy_read_timeout` directives are syntactically accepted
- [x] greps clean: **no** `sc.status === 'active'` (or any `status === 'active'`) remains anywhere in
      `frontend/src` or `backend`. The only `'active', 'inactive'` literals left are `FIELD_OPTIONS.status`
      (`PlacementDetail:64`, now the intended three-token list that `CREATE_STATUS_OPTIONS` filters for create
      mode) and the assertion in `screenStatus.test.js:47`. Every remaining `StatusBadge active={…}` call
      site passes a boolean on a publisher/placement/user, not a screen status

### Task 9: [Final] Update documentation

**Files:**
- Modify: `CLAUDE.md`
- Modify: `README.md`
- Modify: `CHANGELOG.md`
- Modify: `TECH_DEBT.md`

- [x] `CLAUDE.md`: update the **Screens selection mode** bullet — delete is soft by default via `PUT`, hard
      delete is the checkbox opt-in, both capped at 1000 by `MAX_DELETE_IDS`/`MAX_ITEMS`; record that the
      soft-delete body drops empty keys because upstream overwrites every column it is given and six string
      fields leave our proxy as `""`; document the four filter options and that **"All" sends no `status`
      and therefore excludes deleted**, by decision; add `utils/screenStatus.js` to the frontend layout
      table; extend the request-line budget bullet with
      `client_max_body_size` / `proxy_read_timeout`; note that `/dooh-metadata` will stop showing deleted
      screens once SSP-1126 ships — which will line its counts up with the Screens tab's "All", and means
      a screen visible under "Deleted only" has no representation on the metadata page or its map
- [x] `README.md`: describe the soft delete, the hard-delete checkbox and the Deleted filter option
- [x] `CHANGELOG.md`: a dated entry for the `deleted` status support
- [x] `TECH_DEBT.md`: record the accepted trade-offs — the "All" option excludes deleted rows while still
      being labelled "All"; one invalid legacy row fails the whole soft-delete batch; a soft-delete `PUT`
      recomputes `orientation` as a side effect
- [x] move this plan to `plans/completed/` (`plans/` is gitignored, so the move is not committed — a failed
      `git` step there is not a failure)

## Post-Completion

*Items requiring manual intervention or external systems — no checkboxes, informational only*

**Manual verification** (against a live stack, logged in with an account that can write DOOH settings):

- Screens tab → status filter shows four options; **Active only** remains the landing default.
- **All** returns exactly what it returns today — active and inactive rows, and **no** deleted ones (it
  sends no `status`, so upstream's deny-list default applies). **Deleted only** returns just the deleted
  ones, each showing the rose "Deleted" badge rather than grey "Inactive".
- Select mode → pick rows across more than one page → Delete (N) → the dialog lists them → **Confirm
  Deletion with the checkbox unchecked** → the rows disappear from the Active view, reappear under
  **Deleted only**, and `GET .../dooh-settings/{id}` still returns them.
- **Check the database, not just the UI, after the first soft delete**: a row whose `region` / `zip` /
  `address` / `device_id` / `screen_img_url` / `currency_code` was `NULL` must still be `NULL`, not `''`,
  **and** a row whose `lat` / `lon` / `resolution_width` / `resolution_height` / `venue_type_id` / `width` /
  `height` / `min_duration` / `max_duration` / `avg_weekly_audience` / `cpm` was `NULL` must still be
  `NULL`, not `0` — those columns are pointers in `PlacementDoohItem` precisely so a `NULL` `lat` cannot
  come back as the valid coordinate `0.0`. This is the one consequence of `PUT`'s overwrite semantics
  that no automated test in this repo can reach.
- Select a legacy row holding `NULL` in one of the ten required fields (`lat`, `country_code`, …) → the
  delete dialog flags it with the fields it is missing and keeps **Confirm Deletion** disabled; ticking
  **Permanently delete instead** clears the block. Nothing is sent upstream in the blocked state.
- Open a soft-deleted screen from the Deleted view → Edit → set status back to **active** → it returns to
  the Active view with its multipliers and allowed content intact (the lossless-restore claim).
- Repeat the delete with the **checkbox ticked** → the rows are gone from all four filter options. This is the
  admin-only path, so verify the 403 body renders in the dialog for a non-admin account.
- Force the batch-failure path: soft-delete a selection containing a row that fails current validation —
  the reachable classes are a `venue_type_tax` that no longer resolves, an invalid `venue_type_id`, a
  non-URL `screen_img_url` or a `cpm` of exactly `0` (the pre-check mirrors `@DecimalMin("0.0")`, while
  upstream's `validatePositive` requires `> 0`). Confirm the dialog stays open and names the **screen id
  and player id** rather than `dooh_settings[7]`, and that unchecking it and retrying succeeds. A
  `country_code` whose country is no longer `REGULAR_STATUS` is the one class that cannot be named: it is
  thrown by `PlacementDoohConverter.applyScreenFields` as a `BadRequestApiException` with no
  `property_name`, so `labelBatchErrors` has no index to rewrite and only the country code is shown.
- Try to **create** a screen reusing a soft-deleted `player_id` → upstream's
  `placement.dooh.duplicate.deleted.in.db` message renders readably in the create dialog.
- Soft-delete close to 1000 rows in one go to exercise both nginx limits. A **413** means
  `client_max_body_size` is still too low; a **504** means `proxy_read_timeout` is — and in the 504 case
  check whether the delete actually committed upstream before reporting it as a failure.

**External system updates:**

- No `status_id` survey is needed before release. Because "All" still sends no `status`, rows carrying a
  `NULL` or unmapped `status_id` keep listing exactly as they do today; upstream's
  `docs/plans/sql/SSP-1125-dooh-status-id-preflight-core-db.sql` remains available but this change does not
  depend on it.
- The upstream instance must be on a release containing SSP-1125. Against an older build `?status=deleted`
  answers **400** and `PUT {status:"deleted"}` fails validation. Because `GetPlacementDoohSettings` discards
  the body on a non-200 and the screens fetch has no `res.ok` check, the symptom is the generic
  **"Failed to load screens."** with nothing else — worth knowing before debugging it as a UI bug. Check
  acceptance (`api.360yielddev.com`) and production separately, since the environment switcher lets one
  user sit on either.
- **SSP-1126 (`360yield-api-admin`) is not yet implemented.** When it ships,
  `GET /admin/v1/dooh-metadata` will stop returning deleted rows and will answer 400 for
  `?status=deleted`. This repo's `/dooh-metadata` page and its map send no `status` and need no change, but
  from that day soft-deleted screens silently disappear from the metadata table and the map. That leaves
  the metadata page consistent with the Screens tab's "All" and inconsistent with "Deleted only", where a
  screen can be listed with no counterpart on the map at all. Re-check that page after the admin release —
  in the window *before* it ships, the metadata page still shows deleted screens as if nothing happened.
