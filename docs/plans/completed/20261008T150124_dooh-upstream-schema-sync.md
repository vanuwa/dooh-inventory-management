# DOOH Upstream Schema Sync (SSP-1131 / SSP-1133 / SSP-1134)

## Overview
Upstream has released three changes to both environments (production and acceptance). Our Go proxy and the UI have to follow them:

- **SSP-1131**: `GET /admin/v1/dooh-metadata` moved to `360yield-api-demand-partners` as
  `GET /demand-partner/v1/dooh-metadata`. The admin URL was removed with no deprecation window. The six
  camelCase filter aliases (`publisherId`, `countryCode`, …) are gone. An unknown parameter is
  **silently ignored**, so it does not filter anything and does not fail either.
- **SSP-1134 (stages 1+2)**: the screen's free-form `address` was split into `street` (max 1024) and
  `street_number` (max 32, free text) on `/dooh-settings` and in the metadata feed. `address` is never
  returned. A **non-blank** `address` in a `POST`/`PUT` is rejected with
  `400 placement.dooh.address.removed`, and a blank one is ignored. Legacy rows carry their whole old
  address in `street`, with no `street_number`.
- **SSP-1133**: if a screen write omits both `cpm` and `currency_code`, upstream stores the default
  `cpm: 1`, `currency_code: "USD"`. `PUT` is full-replace, so a `PUT` without the pair resets the price
  to 1 USD.

These problems exist today because of those changes:
1. The DOOH Metadata page and its map call the removed admin URL, so both are broken.
2. The publisher filter sends `publisherId`, which is now ignored, so it returns the **unfiltered** feed.
   The country filter sends `country`, which **neither** the old admin controller nor the new one has ever
   accepted, so it has never filtered anything.
3. `PlacementDoohItem` has no `street`/`street_number`, so the proxy drops them from every screen GET.
   The soft delete and the single-screen **Save** are full-replace `PUT`s built from those rows. They
   therefore **silently wipe** every touched screen's street data, and upstream still answers `200`.
4. The edit/create form still has an **Address** field. Typing into it now gets a `400`.
5. The create form pre-fills `currency_code: 'EUR'` with an empty CPM. Upstream rejects that with
   `placement.dooh.cpm.required`. The form should pre-fill upstream's default instead: `cpm: 1`, `currency_code: 'USD'`.
6. The proxy's typed metadata struct strips the feed's newer fields (`id`, `placement_id`,
   `placement_name`, `venue_type_name`, `venue_type_tax_name`, `country_name`, `street`,
   `street_number`, `status`).
7. README, CLAUDE.md and CHANGELOG still say deleted screens show on the metadata page "until SSP-1126
   ships". SSP-1126 shipped, and the new endpoint keeps the exclusion.

## Context (from discovery)
- **Upstream sources consulted**:
  - `360yield-api/360yield-api-demand-partners/docs/dooh-metadata-endpoint.md` (authoritative feed contract)
  - `360yield-api/360yield-api-inventory/docs/dooh-settings-api-docs.md` (sections "Changes in SSP-1134 stage 1/2", Validation Rules)
  - `.../inventory/dto/PlacementDoohDto.java`
  - the pre-removal admin `DoohMetadataController`, which confirms `country` was never a parameter
- **Backend**:
  - `backend/handlers/dooh_metadata.go`: typed `doohMetadataItem`, upstream path, `country`/`publisherId` forwarding. It has **no tests**.
  - `backend/handlers/publishers.go:81-130`: `PlacementDoohItem` and its long comment on why nullable strings are non-pointer.
  - `backend/server_test.go`: mock-upstream test suite.
- **Frontend**:
  - `pages/PlacementDetail.jsx`:
    - `SCREEN_FIELDS` (line 37 `address`), the CSV `cols` (line 356), the grid Address column (678/735)
    - the create defaults (line 220 `currency_code: 'EUR'`), `validateFields` (416), `validationMessage` (~83)
  - `utils/screenStatus.js`: `outOfRangeFields`, `missingCurrencyPair`, and the `softDeleteBody` comment that lists `address`. Its test file has `address` fixtures.
  - `pages/DoohMetadata.jsx`: table columns, row key, `fmtCpm`.
  - `components/map/ScreenPopupContent.jsx`, `components/map/LeafletScreenMap.jsx` (marker key), `components/ScreenMap.jsx` (`buildPath`).
  - `utils/format.js` (`fmtPublisher`). There is no test file for it yet.
- **Patterns**:
  - Pure helpers live in `src/utils` and are unit-tested with vitest (node env), because component logic is untestable here.
  - Nullable upstream strings are plain Go strings. An upstream NULL becomes `""`, and `softDeleteBody` / Save drop `''` keys, so NULL round-trips as an absent key.
  - All styling is inline.
- **Unchanged by upstream, no action needed**:
  - `doRequest` already sends `Accept: application/json`, which the demand-partner gateway route requires.
  - The gateway host is the same.
  - The response wrapper `dooh_metadata_list` is unchanged.
  - `offset`/`limit` semantics and the 10 000 cap are unchanged. Our own `limit+1` overshoot of that cap is a pre-existing bug, fixed in Task 1.

## Development Approach
- **testing approach**: Regular (code first, then tests in the same task)
- complete each task fully before moving to the next
- make small, focused changes
- **CRITICAL: every task MUST include new/updated tests** for code changes in that task
- **CRITICAL: all tests must pass before starting next task** (`cd backend && go test ./...`, `cd frontend && npm test`)
- **CRITICAL: update this plan file when scope changes during implementation**
- **Hard cut-over**: no fallback to the admin URL and no `address` compatibility. Upstream is released on both environments.

## Testing Strategy
- **Go**: `backend/server_test.go` mock-upstream tests. Assert the upstream path and query the proxy sends, and the JSON it returns.
- **vitest**: pure helpers in `frontend/src/utils` (`screenStatus.js`, `format.js`).
- No e2e suite exists in this project. UI wiring is verified manually (see Post-Completion).

## Progress Tracking
- mark completed items with `[x]` immediately when done
- add newly discovered tasks with ➕ prefix
- document issues/blockers with ⚠️ prefix
- keep plan in sync with actual work done

## Solution Overview
- **The metadata proxy becomes a pass-through.**
  - Upstream items are decoded as `[]json.RawMessage`. The handler never reads an item field, it only
    trims the `limit+1` has-more sentinel, so a typed struct adds nothing and only drops fields.
  - Future upstream fields reach the UI with no proxy change.
  - The `items` / `page` / `limit` / `has_more` envelope our frontend reads is unchanged.
  - One shape change follows from this. The typed struct used to turn absent fields into `null`, `0` (`resolution_width`/`height`) or `""` (`city`, `country_code`); now they stay absent. Every consumer already tolerates absent fields (`fmt`, `fmtSize`, `fmtCpm`, `fmtPublisher`, `ScreenMap.jsx` `!= null`, the popup's `??`). The only visible effect is that a missing resolution shows "—" instead of "0×0".
  - Fixes an existing bug: the proxy capped `limit` at 10000 and then asked for `limit+1` = 10001. Upstream clamps that back to 10000, so `has_more` was always false at the 10000 page size. The internal cap becomes 9999, upstream's maximum minus the sentinel.
- **Our own query contract stays put; Go translates it.**
  - The browser still calls `/api/dooh-metadata?country=…&publisherId=…`, and `/dooh-metadata?country=&publisherId=` page URLs keep working as shared links.
  - The handler maps `country → country_code` and `publisherId → publisher_id`. That one mapping is where the upstream naming lives.
- **`street` / `street_number` replace `address` everywhere.**
  - In the Go struct they are plain strings, deliberately non-pointer, following the existing convention so that `softDeleteBody`'s drop-`''` rule round-trips a NULL.
  - On the frontend: the form fields, grid column, CSV columns, delete pre-check bounds and tests.
  - Removing `Address` from the Go struct is load-bearing. Today it is serialised as `"address": ""` on every row. That is harmless (blank is ignored), but dead.
- **CPM default (SSP-1133).**
  - The create form pre-fills the upstream default, `cpm: 1` and `currency_code: 'USD'`, instead of a lone `'EUR'`. The user sees the price the screen will get and can change it.
  - The CPM / Currency Code fields get help text saying that clearing both also stores 1 USD.
  - `validateFields` gains `missingCurrencyPair`, so a half-filled pair is marked red locally instead of earning a `400`. It uses its own `'pair'` reason and message rather than the "required fields (marked with *)" one, because neither field is asterisked.
  - `handleSave` writes the submitted values into local state instead of the PUT response. So once both prices are cleared and upstream stores 1 USD, the grid and modal would keep showing "—". Save therefore bumps `screensTick` to refetch, as Create already does.
- **Metadata UI** shows the new fields:
  - Address and Placement columns
  - venue type, taxonomy and country names in place of (or beside) the ids
  - a Status badge
  - `id` as the row key in the table and as the Leaflet marker key. `screen_id` is only unique within a placement.
  - The map popup gains the address and the venue type name.

## Technical Details
- **Upstream metadata URL**: `GET {base}/demand-partner/v1/dooh-metadata?offset=&limit=&country_code=&publisher_id=&sort=`
- **Proxy validation**: unchanged. `publisherId` must be a single integer, or the proxy answers `400`. Upstream accepts comma lists, but our UI has one input. `country` is forwarded as-is. Upstream matches it case-insensitively as an exact match, comma lists allowed.
- **`PlacementDoohItem` change**: drop `Address string \`json:"address"\``; add
  `Street string \`json:"street"\`` and `StreetNumber string \`json:"street_number"\``. Update the comment's
  nullable-string list (`device_id, screen_img_url, region, zip, street, street_number, currency_code`).
- **Delete/edit pre-check bounds** (`outOfRangeFields`):
  - Add `street` length > 1024 and `street_number` length > 32.
  - Upstream enforces both with `@Size`. A violation comes back as a **400** bean-validation error (`jakarta.validation.constraints.Size.message`) on the **bare** property name, with no `dooh_settings[i]` index, so `labelBatchErrors` cannot tie it to a screen. That is the real reason every bean bound (`lat`/`lon`/`player_id`/`cpm`) is pre-checked.
  - **Correct the existing wording.** `screenStatus.js` (the `isBlank` comment and the bounds block, ~:16-22 and :121-137) and the CLAUDE.md Screens bullet say these bounds fail as "an unhandled `MethodArgumentNotValidException`, i.e. a 500". Current upstream answers 400: `PlacementDoohSettingsControllerTest` asserts it, and `dooh-settings-api-docs.md:671-697` documents it. Fix that wording rather than extend it.
- **Formatters** (`utils/format.js`):
  - `fmtStreet(street, number)` → `"street number"`, trimmed, or `'—'` when both are blank.
  - `fmtNamedId(id, name)` → `"name (id)"`, falling back to the id, then `'—'`. It generalises `fmtPublisher`, which stays as a one-line alias so its existing call sites are untouched. Used for publisher, placement, and country (`country_name`, `country_code`).
  - `fmtNameOrId(name, id)` → the name, falling back to the id, then `'—'`. Used only for venue type and venue taxonomy, where the user chose names over ids.
- **Status badge on the metadata table**: reuse `components/ScreenStatusBadge.jsx`. The feed only emits `active` / `inactive`, or omits the field (rare). A missing status renders as grey "Inactive", the same fall-through the Screens grid uses.

## What Goes Where
- **Implementation Steps**: Go handler/struct changes, frontend form/grid/table/popup changes, vitest + Go tests, docs.
- **Post-Completion**: manual checks against acceptance and production via the environment switcher.

## Implementation Steps

### Task 1: Point the metadata proxy at demand-partners and fix the filter names

**Files:**
- Modify: `backend/handlers/dooh_metadata.go`
- Modify: `backend/server_test.go`

- [x] change the upstream path to `/demand-partner/v1/dooh-metadata`
- [x] forward our `country` as `country_code` and our `publisherId` as `publisher_id`; keep `sort`, `offset`, `limit+1` as they are
- [x] replace `doohMetadataItem`/`doohMultiplierDto` with `[]json.RawMessage` items; keep the sentinel trim, the empty-slice normalisation and the response envelope
- [x] lower the internal `limit` cap from 10000 to 9999, so `limit+1` stays within upstream's 10000 maximum. Add a one-line comment saying why.
- [x] write tests:
  - the proxy hits `/demand-partner/v1/dooh-metadata` with `offset`, `limit=N+1`, `country_code`, `publisher_id` and `sort`
  - a request with `limit=10000` reaches upstream as `limit=10000`, not 10001
  - no camelCase keys are forwarded
  - an unknown upstream item field (e.g. `street`, `placement_name`) reaches the client verbatim
  - `has_more` is true at N+1 items and false at N
  - an empty upstream list returns `"items": []`
- [x] write tests for the error paths:
  - a non-integer `publisherId` gets `400` without calling upstream
  - an upstream `400` body is passed through with its status
  - an unparseable upstream body gets `500`
- [x] run `cd backend && go test ./...`; it must pass before task 2

### Task 2: Carry street/street_number through the DOOH settings proxy

**Files:**
- Modify: `backend/handlers/publishers.go`
- Modify: `backend/server_test.go`

- [x] replace `Address` with `Street` / `StreetNumber` (plain strings) in `PlacementDoohItem`
- [x] update the struct comment's nullable-string list and the explanation that references `address`
- [x] write a test that the list GET (`/dooh-settings`) and the item GET (`/dooh-settings/{id}`) both return `street` and `street_number` from upstream, and never an `address` key
- [x] write a test that a row with no street from upstream comes back as `"street": ""` / `"street_number": ""`. This pins the contract `softDeleteBody` relies on.
- [x] run `cd backend && go test ./...`; it must pass before task 3

### Task 3: Replace address with street/street_number in the screen helpers

**Files:**
- Modify: `frontend/src/utils/screenStatus.js`
- Modify: `frontend/src/utils/screenStatus.test.js`

- [x] `outOfRangeFields`: flag `street` longer than 1024 and `street_number` longer than 32
- [x] correct the bounds rationale in the `isBlank` comment and the bounds block: bean bounds answer **400 on the bare property name**, which `labelBatchErrors` cannot tie to a row, not "an unhandled `MethodArgumentNotValidException` / 500". Cite `@Size` for the two new bounds.
- [x] update the `softDeleteBody` comment's nullable-string list (`address` → `street, street_number`). "six" becomes "seven" in **both** places (:195 "Six *nullable* string columns" and :199 "up to six NULL columns"). The "(Seven other strings…)" parenthetical stays seven.
- [x] update the test fixtures from `address` to `street`/`street_number`; extend the drop-empty test's key list
- [x] write tests for the new bounds: exactly 1024/32 passes, 1025/33 is flagged, a missing value passes, and `partitionSoftDeletable` blocks such a row naming the field
- [x] write a test that `softDeleteBody` drops `street: ''` / `street_number: ''` and keeps a non-empty legacy `street` with no number
- [x] run `cd frontend && npm test`; it must pass before task 4

### Task 4: Screens tab — street fields, grid column, CSV export

**Files:**
- Modify: `frontend/src/pages/PlacementDetail.jsx`
- Create: `frontend/src/utils/format.test.js`
- Modify: `frontend/src/utils/format.js`

- [x] `SCREEN_FIELDS`: replace `['Address', 'address', …]` with `['Street', 'street', true, 'text', false]` and `['Street No.', 'street_number', true, 'text', false]`. `street_number` must stay `'text'`, since `coerceTypes` would turn "12a" into 12.
- [x] CSV `cols`: replace `'address'` with `'street', 'street_number'`
- [x] grid: the Address column renders `fmtStreet(sc.street, sc.street_number)`; add `fmtStreet` to `utils/format.js`
- [x] the out-of-range message in `validationMessage` mentions the street lengths
- [x] write `format.test.js` for `fmtStreet`: street only, both, number only, both blank, whitespace
- [x] run `cd frontend && npm test && npm run build`; both must pass before task 5

### Task 5: Screens tab — CPM/currency default (SSP-1133)

**Files:**
- Modify: `frontend/src/pages/PlacementDetail.jsx`

- [x] create defaults: replace `currency_code: 'EUR'` with `cpm: 1, currency_code: 'USD'`, matching upstream's SSP-1133 default
- [x] add a 6th tuple element (`FIELD_HELP` key) to the CPM and Currency Code rows of `SCREEN_FIELDS`, and a `FIELD_HELP` entry: "Set both or neither — leaving both empty stores 1 USD."
- [x] `validateFields`: mark the half reported by `missingCurrencyPair(values)` with the reason `'pair'`
- [x] `validationMessage`: give `'pair'` its own sentence: "CPM and Currency Code must be set together, or both left empty (stores 1 USD)."
- [x] `handleSave`: bump `screensTick` after a successful PUT, so a price upstream defaulted to 1 USD shows without a manual refresh
- [x] tests: `missingCurrencyPair` is already covered in `screenStatus.test.js`. The wiring here lives in the component and is checked manually (Post-Completion), as is usual for this project. (no new automated test — component wiring, not automatable in the node-env vitest setup)
- [x] run `cd frontend && npm test && npm run build`; both must pass before task 6

### Task 6: DOOH Metadata table and map show the new feed fields

**Files:**
- Modify: `frontend/src/pages/DoohMetadata.jsx`
- Modify: `frontend/src/components/map/ScreenPopupContent.jsx`
- Modify: `frontend/src/components/map/LeafletScreenMap.jsx`
- Modify: `frontend/src/utils/format.js`
- Modify: `frontend/src/utils/format.test.js`

- [x] add `fmtNamedId(id, name)` (with `fmtPublisher` kept as an alias) and `fmtNameOrId(name, id)` to `utils/format.js`
- [x] table:
  - add a Status column (`ScreenStatusBadge`), a Placement column (`fmtNamedId(placement_id, placement_name)`) and an Address column (`fmtStreet`)
  - Country shows `fmtNamedId(country_code, country_name)`
  - Venue Type shows `fmtNameOrId(venue_type_name, venue_type_id)`
  - the `Venue Tax ID` column becomes `Venue Taxonomy` and shows `fmtNameOrId(venue_type_tax_name, venue_type_tax_id)`
  - the row key becomes `item.id`
- [x] `LeafletScreenMap.jsx:63`: the marker key becomes `m.id`. `GoogleScreenMap` builds markers imperatively and needs no change.
- [x] popup:
  - add an Address line (`fmtStreet`)
  - Venue type shows the name, falling back to the id
  - Location keeps city/region/country
- [x] write tests for `fmtNamedId` and `fmtNameOrId`: name+id, id only, name only, neither. Add a check that `fmtPublisher` still behaves as before.
- [x] run `cd frontend && npm test && npm run build`; both must pass before task 7

### Task 7: Verify acceptance criteria
- [x] every problem 1–7 from the Overview has a corresponding change (1–2: Task 1 proxy path/filter mapping; 3: Task 2 struct; 4: Task 4 Street/Street No.; 5: Task 5 1 USD default; 6: Task 1 raw items + Task 6 columns; 7: docs wording is scheduled in Task 8, still pending at this point)
- [x] `git grep -n "address"` in `backend/` and `frontend/src/` hits nothing about screens. `exempt_remote_address_rule` on placements is unrelated and stays. (remaining hits are intentional: the `Address` column headers that render `fmtStreet`, comments explaining the SSP-1134 replacement, the Go test asserting no `address` key, and `EnvHeader`'s "addressed")
- [x] `git grep -n "admin/v1/dooh-metadata\|publisherId=\|country=" backend/handlers` shows no upstream camelCase/`country` forwarding (no hits)
- [x] run the full suites: `cd backend && go build ./... && go test ./...`, `cd frontend && npm test && npm run build`

### Task 8: [Final] Update documentation
- [x] `CLAUDE.md`:
  - replace the "`/dooh-metadata` and deleted screens" bullet with a short note on the current state:
    - demand-partners URL, snake_case filters, unknown parameters silently ignored
    - `country`/`publisherId` translated in Go, internal limit cap 9999, items passed through raw
    - deleted rows never returned
    - the service itself never answers 401; the gateway does
  - add `handlers/dooh_metadata.go` to the backend layout table and `GET /api/dooh-metadata?page&limit&country&publisherId&sort` to API Routes
  - add `utils/format.js` (with its new test file) to the frontend layout table
  - Screens selection-mode bullet:
    - add the street lengths to the bounds list
    - correct "an unhandled `MethodArgumentNotValidException`, i.e. a 500" to "a 400 on the bare property name, naming no screen"
- [x] `README.md`:
  - drop the "until SSP-1126 ships" clause in the Screens paragraph (:31)
  - change "address" to "street" in the entity table (:19)
  - optional, same paragraph: soft-deleted screens are still exported and served until IC-2854 ships, so stop saying they "stop serving"
- [x] `CHANGELOG.md`: add a new dated entry and leave the historical 2026-09-24 entry untouched:
  - Features: metadata endpoint moved; the publisher filter works again; the country filter now actually filters; Street / Street No. replace Address; new metadata columns; the create form's CPM default is 1 USD
  - Fixes:
    - soft delete and Save no longer wipe a screen's street
    - `has_more` at the 10000 page size
    - the 2026-09-24 known limitation (deleted screens on the metadata page) is resolved
- [x] `TECH_DEBT.md:17`: in the snapshot-overwrite entry, change `address` to `street`, `street_number`
- [x] move this plan to `docs/plans/completed/` (skipped - the harness moves the plan after all phases finish)

## Post-Completion
*Items requiring manual intervention or external systems; no checkboxes, informational only*

**Manual verification** (on both environments via the header switcher):
- DOOH Metadata page:
  - loads on both environments
  - the publisher filter narrows the rows; check against a known publisher id
  - the country filter (e.g. `NL`) narrows the rows
  - the map tab shows the same filtered set
- A legacy screen (pre-SSP-1134) shows its whole old address under **Street**, with an empty **Street No.**
  - Edit it into street + number and save: both persist after a refetch.
- Soft-delete a screen that has a street, then restore it to Active: `street` / `street_number` are intact.
  This is the regression the Go struct change fixes.
- Open Create Screen: CPM shows `1` and Currency Code `USD`. Saving unchanged stores `1 USD`. Clearing both also stores `1 USD`. Clearing only one turns the other red with the pair message, and no request is sent.
- Edit an existing priced screen, clear both CPM and Currency, and Save: the grid shows `1.00 USD` after the automatic refetch.
- With an expired access token, open the DOOH Metadata page: the silent refresh still kicks in. The demand-partners service never returns 401 itself (no header gives 403, a bad token gives 500), so this relies on the gateway answering 401.

**External system notes**:
- If a teammate has a cached old bundle open, it keeps working against the new proxy, because the query contract is unchanged. An old bundle's edit modal no longer gets an `address` value from the proxy. Its empty Address field is ignored upstream, but typing into it gets `400 placement.dooh.address.removed`; reloading the page fixes that. The street-wipe on Save and soft delete is fixed by the proxy change in Task 2, which is server-side, so it reaches an old bundle as soon as the backend is deployed.
