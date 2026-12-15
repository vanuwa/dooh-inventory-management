# DOOH Upstream Sync: state_code, player_name and the Country/State Lookups

## Overview
After our last sync (`completed/20261008T150124_dooh-upstream-schema-sync.md`), upstream changed the
`/dooh-settings` DTO again and added two lookup endpoints. All of these changes are **live on both
production and acceptance**, so the portal has to follow them:

- **SSP-1202 (breaking):**
  - New `state_code` field in ISO-3166-2 form `CC-SSS`, e.g. `NL-NH`. It is **required on every
    `POST` and `PUT`**. It must name an active state of the catalogue, and its country part must equal
    `country_code`.
  - `region` is now **read-only and deprecated**: upstream derives it from `state_code` and ignores it
    in request bodies.
  - Legacy rows have no `state_code` (the key is absent from their responses).
  - New `state_code` sort key, and a new exact, case-insensitive `?state_code=` list filter.
- **SSP-1213:** new optional `player_name`, at most 255 characters after trimming.
  - It is **full-replace**: a `PUT` without it clears it.
  - It is sortable and matched by `search`.
  - A name that is too long returns an *indexed* `placement.dooh.field.too.long`.
- **SSP-1162:** new read-only `placement_name`. `search` now also matches the placement name, the
  placement id and `multiplier_vendor`.
- **SSP-1161:**
  - `multiplier_source_type_id` and `multiplier_vendor` are writable and **kept when omitted**.
  - `multiplier_source_type_name` is read-only.
  - `multiplier_source_type_id: 1` requires a non-blank vendor *in the same item*. Upstream does not
    look at the stored row for this, and it documents an accepted gap: a screen can be stored as
    type 1 with no vendor.
- **SSP-1177:** `cpm` must be at least **0.01**, and `avg_weekly_audience` must be between **0 and
  30,000,000** inclusive. Both are bean-validated, so a violation returns a 400 that names only the
  **bare property name**, not the screen, even in a multi-item request.
- **SSP-1181:** a screen can only be **created** on a DOOH placement. Otherwise upstream returns
  `400 placement.dooh.placement.not.dooh`, indexed on `placement_id`.
- **SSP-1208:** two new lookups, `GET /lookup/v1/countries` and `GET /lookup/v1/states?country_code=`.
  Neither is paginated. A state's `iso_code` is exactly the value to send as `state_code`.

What these changes break today:

1. **Save and soft delete fail, and would wipe `player_name`.** `PlacementDoohItem`
   (`backend/handlers/publishers.go`) is a typed struct. It **drops** `state_code`, `player_name`,
   `placement_name` and the multiplier fields from every screen GET. The single-screen **Save** and
   the bulk **soft delete** are both full-replace `PUT`s built from those rows. So:
   - every Save and every soft delete now fails with `400 placement.dooh.state.code.required`;
   - once that is fixed, any write would still **silently clear `player_name`**.
2. **Screen creation always fails.** The create form has no State field, so every create fails with
   `state.code.required`.
3. **The location fields are free text.** Country Code and Region are free-text inputs. Region is now
   ignored upstream, and Country Code has no catalogue behind it.
4. **The pre-checks are out of date.** They still allow a `cpm` between 0 and 0.01 and an
   out-of-range `avg_weekly_audience`. Upstream rejects both with a 400 that names no screen, which
   kills the whole bulk soft delete. The form's validation message still says "CPM above 0".
5. **The new data is missing from the UI.** The grid, the CSV and the view modal do not show the new
   fields, the Screens toolbar cannot filter by state, and the DOOH Metadata country filter is a
   free-text box.

## Context (from discovery)
- **Upstream sources consulted:**
  - `360yield-api/360yield-api-inventory/docs/dooh-settings-api-docs.md`:
    - the field table (~:179);
    - Validation Rules (~:664, including the type-1/vendor rule and its known gap at ~:695);
    - the sections "Changes in SSP-1162 / 1177 / 1181 / 1202 / 1213".
  - `360yield-api/360yield-api-lookup/docs/countries.md` and `docs/states.md`.
  - `360yield-api-lookup/CLAUDE.md`: the gateway routes `/lookup/**`, and each URL needs its own
    `api_resource` grant. The grants shipped with SSP-1208.
- **Backend:**
  - `backend/handlers/publishers.go`:
    - `PlacementDoohItem` (:107) and its comment on why nullable strings are not pointers;
    - the list handler (~:411), which whitelists `search`, `sort` and `status`;
    - `GetPlacementDoohSettingItem`, which uses the same struct, so Task 1 covers the single GET too.
  - `POST`, `PUT` and `DELETE` bodies already pass through raw.
  - `backend/handlers/proxy.go` has the `ProxyHandler.proxy`, `doRequest` and `writeProxyResponse`
    helpers.
  - `backend/main.go` registers the routes. The lookups are `GET`, so `writeAllowed` needs no change.
  - `backend/server_test.go` is the mock-upstream suite (85 tests).
- **Frontend:**
  - `pages/PlacementDetail.jsx`:
    - `SCREEN_FIELDS` (:22), `FIELD_HELP`, `FIELD_OPTIONS`, `FORM_HIDDEN_FIELDS` (:85);
    - `validationMessage` (:98), which hard-codes "CPM above 0";
    - the page-1 reset effect (:214), the create defaults (~:227) and `screensPath` (:268);
    - the screens fetch deps (:297) and the selection reset effect (:305);
    - the CSV `cols` (:377), `validateFields` (~:437, which uses `nonPositiveCpm`) and `handleSave`
      (~:490, whose filter at :496-501 drops `PATH_OWNED_KEYS`);
    - the grid cells (~:758-774), in the order Country, City, Region;
    - the toolbar search (:630).
  - `utils/screenStatus.js`:
    - `screensQuery` (:50) and `SOFT_DELETE_REQUIRED_FIELDS` (:85);
    - the exported bound constants (:151-156), which the validation message is meant to quote;
    - `outOfRangeFields` (:158) and its local `inBounds`, and `nonPositiveCpm` (:174);
    - `partitionSoftDeletable`, plus `PATH_OWNED_KEYS` and `softDeleteBody`.
  - `components/DeleteScreensModal.jsx`: the blocked notice already says to "fix the field first in
    the screen's edit dialog" (:105), so it needs no change.
  - `pages/DoohMetadata.jsx`: the country text filter. It appears at :65, :75, :100 and :115, in the
    effect deps at :95, :106 and :136, in the map prop at :192, and as the input at :314.
  - `context/AuthContext.jsx`:
    - `logout` (:35) and the `selectApiEnv` used by `Login.jsx` do **not** reload the page;
    - only the header's `switchApiEnv` does.
  - `api.js`: `apiFetch` throws only on a 401 it cannot refresh. A 403 comes back as a normal
    response, so callers must check `res.ok`.
- **Patterns:**
  - Pure logic lives in `src/utils` and is tested with vitest in the node environment; component logic
    is untestable here.
  - Nullable upstream strings are plain Go strings, so NULL arrives as `""`.
  - `softDeleteBody` drops every `null` or `''` key.
  - `handleSave` drops a blank key **only when the stored value was blank too**. It keeps a blank that
    replaced a stored value, which is how a user clears `zip` or `player_name`. Do not "align" the two.
  - `editValues` starts as a copy of the whole screen. So every field the proxy carries round-trips
    through Save, even if the form never shows it.
  - All styling is inline.
- **No action needed:**
  - **SSP-1181.** Its error is indexed and already rendered by `formatApiError`. `PUT` is exempt from
    the rule, so legacy screens on non-DOOH placements stay editable.
  - **The wider `search`** (SSP-1162/1213) is upstream-side only, and we already forward `search`.
  - **The DOOH metadata feed and its map popup** are unchanged: there is no `player_name` or
    `state_code` there, and `region` is still returned.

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
- run the tests after each change: `cd backend && go test ./...` and `cd frontend && npm test`
- run `npm run build` too in every task that touches a component. Vitest does not import pages, so
  only the build catches a broken import there.
- maintain backward compatibility: keep the `/dooh-metadata?country=` URL contract and the existing
  `/api/...` routes

## Testing Strategy
- **Go:** table-driven cases in `backend/server_test.go` against the mock upstream. Each case asserts
  what is forwarded upstream (path and query) and what is returned to the browser.
- **Frontend:**
  - vitest covers every new or changed pure helper in `src/utils`. Any rule a component needs (body
    key drops, the canonical country code, the per-environment cache key) is lifted into `utils` so it
    can be tested.
  - There are no e2e tests in this project. Component wiring is verified with `npm run build` and the
    manual checks under Post-Completion.

## Progress Tracking
- mark completed items with `[x]` immediately when done
- add newly discovered tasks with ➕ prefix
- document issues/blockers with ⚠️ prefix
- update plan if implementation deviates from original scope
- keep plan in sync with actual work done

## Solution Overview
- **Proxy.**
  - Extend the typed `PlacementDoohItem` with the new fields. This was the chosen approach; raw
    passthrough was rejected because it would change the NULL→`""` wire shape that `softDeleteBody`,
    `isBlank` and the grid are written against.
  - A typed struct **cannot detect** a future upstream field on its own. Instead, a Go round-trip test
    feeds the **full documented upstream response** (every key of the `201` example in
    `dooh-settings-api-docs.md`, ~:478-531) through the mock upstream and asserts that every key
    survives. When upstream documents a new field, refreshing that fixture makes the test fail until
    the struct carries it.
  - The list handler also forwards `state_code`.
- **Write bodies.** Four keys are now left out of every write body, by Save and by the soft delete
  alike, through one `NON_WRITTEN_KEYS` constant in `utils/screenStatus.js`. This fixes a regression
  that carrying these fields would otherwise introduce.
  - `multiplier_source_type_id` and `multiplier_vendor` are **kept when omitted** upstream, so leaving
    them out is lossless. Echoing them back would make a stored "type 1, no vendor" row (the accepted
    upstream gap) fail with `placement.dooh.multiplier.vendor.required`. That error would kill a whole
    soft-delete batch, and block Save on fields the form shows read-only.
  - `placement_name` and `multiplier_source_type_name` are read-only and ignored upstream.
  - `PATH_OWNED_KEYS` are dropped just as before.
- **Lookups.**
  - The proxy adds two thin `GET` routes and forwards only the parameters the UI sends: none for
    `/api/lookup/countries`, and `country_code` for `/api/lookup/states`.
  - Non-200 bodies pass through unchanged, so a gateway 403 is visible.
  - Countries are fetched once. States are fetched **per country**, the chosen approach, when the
    form's country changes.
  - Both caches are keyed by **API environment** (`readApiEnv()`), and states also by upper-case
    country code. Logout followed by an environment switch on the login page does not reload the
    page, so a module cache keyed only by country could serve one environment's catalogue to the
    other.
  - A failed or aborted fetch is evicted, never cached. The hooks check `res.ok` themselves, because
    `apiFetch` does not throw on a 403.
- **Form.**
  - Country Code becomes a select backed by the countries lookup. Its controlled value is the
    **canonical** catalogue code, so a stored `nl` selects `NL`.
  - A new required State select lists that country's states and sends `iso_code` as `state_code`.
  - Region is hidden in the form, like Orientation, because upstream derives it. It still shows in
    the grid, the view modal and the CSV.
  - Player Name is a new editable field.
  - The view modal gains read-only Placement Name, Multiplier Source Type and Multiplier Vendor rows.
  - If a lookup fails, the field falls back to a plain text input, so the form stays usable.
- **Pre-checks.**
  - `state_code` joins the required fields, which makes 11.
  - The bounds gain `cpm` ≥ 0.01 and `avg_weekly_audience` 0–30M. `nonPositiveCpm` becomes redundant
    and is removed.
  - `player_name` ≤ 255 characters (after trimming) becomes a **form-only** check. Upstream reports it
    indexed, and stores names trimmed, so a stored row can never exceed it.
  - The validation message quotes every bound from the exported constants.
- **Legacy rows without `state_code` cannot be soft-deleted** until a state is set through the edit
  dialog, because upstream rejects that `PUT`. The dialog blocks such rows like any other
  required-field gap. The permanent delete is still not offered as the way out.

## Technical Details
- **`PlacementDoohItem` additions.** All are plain strings unless noted.

  | Field | JSON | Notes |
  |---|---|---|
  | `PlacementName` | `placement_name` | Read-only. Left out of write bodies. |
  | `PlayerName` | `player_name` | Full-replace, so it must round-trip. |
  | `StateCode` | `state_code` | Absent arrives as `""`. Required, so it is pre-checked. |
  | `MultiplierSourceTypeID` (`*int32`) | `multiplier_source_type_id` | Read and displayed only; never written back. |
  | `MultiplierSourceTypeName` | `multiplier_source_type_name` | Read-only. |
  | `MultiplierVendor` | `multiplier_vendor` | Read and displayed only; never written back. |
- **`utils/screenStatus.js`:**
  - `export const NON_WRITTEN_KEYS = [...PATH_OWNED_KEYS, 'multiplier_source_type_id', 'multiplier_vendor', 'placement_name', 'multiplier_source_type_name']`.
    - Every key in it is either filled in from the path, kept when omitted, or read-only, so leaving it
      out is lossless.
    - Both `softDeleteBody` and the `handleSave` filter test `NON_WRITTEN_KEYS.includes(k)` instead of
      `PATH_OWNED_KEYS.includes(k)`.
    - `PATH_OWNED_KEYS` stays exported as is, because its comment is load-bearing.
  - Bounds:
    - `MIN_CPM = 0.01`;
    - `AVG_WEEKLY_AUDIENCE_BOUNDS = [0, 30_000_000]`;
    - `MAX_PLAYER_NAME_LENGTH = 255`.
  - The new `outOfRangeFields` checks use the existing `inBounds`, so `NaN` fails:
    - `inBounds(cpm, [MIN_CPM, Infinity])` replaces the current `cpm < 0`;
    - `inBounds(avg_weekly_audience, AVG_WEEKLY_AUDIENCE_BOUNDS)`.
    - Both apply only to present values. Numeric `0` is a valid audience.
  - `playerNameTooLong(screen)`:
    - true when `String(player_name ?? '').trim().length > MAX_PLAYER_NAME_LENGTH`;
    - a separate, form-only helper, kept out of `outOfRangeFields`, because that function's contract
      is "unattributable bean bounds".
  - `screensQuery({page, limit, search, status, stateCode})` appends `&state_code=` only for a
    non-blank value, trimmed and `encodeURIComponent`d. `downloadScreensCSV` inherits it through
    `screensPath`.
- **List filter:**
  - `GET /api/publishers/{p}/placements/{pl}/dooh-settings?...&state_code=NL-NH` is forwarded as
    `state_code`.
  - Upstream answers an unknown or malformed code with an empty list, not a 400.
- **Lookup routes:**
  - `GET /api/lookup/countries` → `/lookup/v1/countries`, with no parameters forwarded.
  - `GET /api/lookup/states?country_code=XX` → `/lookup/v1/states?country_code=XX`, forwarded only
    when the value is non-empty.
  - Response shapes pass through as
    `{countries:[{id,code,name}]}` and `{states:[{id,name,code,iso_code,country_id,country_code}]}`.
- **`utils/geoLookups.js`** (pure):
  - `statesPath(countryCode)` → `/lookup/states?country_code=<encoded upper-case code>`.
  - `lookupCacheKey(env, countryCode)` → `${env}:${upper-case code}` (`countryCode` may be omitted for
    the countries cache).
  - `canonicalCountryCode(countries, current)`:
    - returns the catalogue `code` that matches `current` case-insensitively;
    - returns trimmed `current` unchanged when it is not listed;
    - returns `''` for a blank value.
    - It feeds the `<select>`'s `value` and the code passed to `useStates`.
  - `countrySelectOptions(countries, current)`:
    - returns `[{value: code, label: 'Name (CC)'}]`;
    - prepends `{value: current, label: 'CC (not in catalogue)'}` only when `countries` **has loaded**
      (non-null) and the canonical `current` is non-blank and not listed;
    - while `countries` is `null` (still loading) it returns just the current value, labelled with its
      bare code.
  - `stateSelectOptions(states, current)`: the same shape, built from `iso_code` and `name`.
  - ➕ `canonicalStateCode(states, current)` (added in Task 5): the state counterpart of
    `canonicalCountryCode`, so the State `<select>`'s controlled value always names one of
    `stateSelectOptions`' entries.
  - `stateMatchesCountry(stateCode, countryCode)`: a case-insensitive check of the `CC-` prefix.
  - `stateCodeAfterCountryChange(stateCode, newCountry)`: keeps the state when it still matches the
    new country, otherwise returns `''`.
- **`hooks/useGeoLookups.js`:**
  - `useCountries()` returns `{countries, error}`, where `countries` is `null` until the list loads.
  - `useStates(countryCode)` returns `{states, loading, error}`.
  - Both keep a module-level `Map` keyed by `lookupCacheKey(readApiEnv(), …)`, holding promises.
  - On a failed fetch, a `!res.ok` response or an abort, the entry is deleted before the error
    surfaces.
  - `useStates` uses an `AbortController` per country change or unmount, and makes no fetch for a
    blank code.
- **Grid:** add Player Name after Player ID, and State Code right after Country, next to the field it
  must match, so the order becomes Country, State Code, City, Region. Placement Name stays out of the
  grid, because every row on a placement-scoped grid shares it.
- **CSV `cols`:**
  - `placement_name` after `placement_id`;
  - `player_name` after `player_id`;
  - `state_code` after `country_code`;
  - `multiplier_source_type_id`, `multiplier_source_type_name` and `multiplier_vendor` appended at the
    end.

## What Goes Where
- **Implementation Steps:**
  - proxy fields and filter;
  - lookup routes;
  - pure helpers and hooks;
  - write-body key drop and pre-checks;
  - form, grid, CSV and toolbar;
  - metadata filter;
  - tests and docs.
- **Post-Completion:**
  - manual checks against acceptance;
  - telling users about legacy screens that need a state before they can be saved or deleted.

## Implementation Steps

### Task 1: Carry the new screen fields through the proxy and forward the state_code filter

**Files:**
- Modify: `backend/handlers/publishers.go`
- Modify: `backend/server_test.go`

- [x] add `PlacementName`, `PlayerName`, `StateCode`, `MultiplierSourceTypeID *int32`, `MultiplierSourceTypeName`, `MultiplierVendor` to `PlacementDoohItem` with the JSON tags above
- [x] extend the struct comment:
  - list the new nullable strings;
  - note that `player_name` is full-replace and `state_code` is required, so dropping either breaks Save and soft delete;
  - note that the multiplier fields and the read-only names are carried for display only, and the frontend leaves them out of write bodies (`NON_WRITTEN_KEYS`)
- [x] forward `state_code` in the dooh-settings list handler, alongside `search`, `sort` and `status`
- [x] write a round-trip test: the mock upstream returns the full documented `201` example from `dooh-settings-api-docs.md` (~:478-531); assert that every key survives on both the list and the single GET. Comment that refreshing the fixture from the upstream doc is how a new upstream field is caught
- [x] write tests: absent new fields come back as `""` or `null`, never dropped and never `0`
- [x] write tests: `state_code` is forwarded when set, and not sent when empty
- [x] run `cd backend && go test ./...` - must pass before task 2

### Task 2: Add the countries and states lookup proxy routes

**Files:**
- Create: `backend/handlers/lookups.go`
- Modify: `backend/main.go`
- Modify: `backend/server_test.go`

- [x] add `(*ProxyHandler) Countries` → `/lookup/v1/countries`, forwarding no parameters
- [x] add `(*ProxyHandler) States` → `/lookup/v1/states`, forwarding only a non-empty `country_code`
- [x] register `GET /api/lookup/countries` and `GET /api/lookup/states` in `main.go` (both are `GET`, so `writeAllowed` needs no change)
- [x] write tests:
  - forwarded path and query;
  - `country_code` is forwarded when present and left out when empty;
  - other query parameters are never forwarded;
  - a 200 body is passed through;
  - `X-Api-Env: acceptance` hits the acceptance base URL;
  - the `Vary` header is set
- [x] write tests: an upstream 400 or 403 passes through with its status and body unchanged
- [x] run `cd backend && go test ./...` - must pass before task 3

### Task 3: Pure country/state helpers and the lookup hooks

**Files:**
- Create: `frontend/src/utils/geoLookups.js`
- Create: `frontend/src/utils/geoLookups.test.js`
- Create: `frontend/src/hooks/useGeoLookups.js`

- [x] implement `statesPath`, `lookupCacheKey`, `canonicalCountryCode`, `countrySelectOptions`, `stateSelectOptions`, `stateMatchesCountry` and `stateCodeAfterCountryChange` in `utils/geoLookups.js`
- [x] implement `useCountries()` and `useStates(countryCode)` as specified in Technical Details:
  - caches keyed by API environment;
  - a failed, `!res.ok` or aborted fetch is evicted;
  - `res.ok` is checked explicitly
- [x] write tests for `statesPath`: blank, lower-case and characters that need encoding
- [x] write tests for `lookupCacheKey`: different environments and different code case give the right distinct or equal keys
- [x] write tests for `canonicalCountryCode`: lower case, mixed case, not in the catalogue, blank, surrounding whitespace
- [x] write tests for `countrySelectOptions` and `stateSelectOptions`:
  - order is kept, and labels use the agreed format;
  - a current value that is already listed is not duplicated (case-insensitive);
  - a current value that is missing is prepended as "not in catalogue";
  - while the list is still loading (`null`), there is no "not in catalogue" label;
  - a blank current value
- [x] write tests for `stateMatchesCountry` and `stateCodeAfterCountryChange`: match, mismatch, case differences, blank state, blank country
- [x] run `cd frontend && npm test` - must pass before task 4

### Task 4: Write-body key drop and the shared pre-checks

**Files:**
- Modify: `frontend/src/utils/screenStatus.js`
- Modify: `frontend/src/utils/screenStatus.test.js`
- Modify: `frontend/src/pages/PlacementDetail.jsx`

- [x] add `NON_WRITTEN_KEYS` and use it:
  - in `softDeleteBody`;
  - in `handleSave`'s filter in `PlacementDetail.jsx`, which keeps its stored-value-blank rule.
  - Comment, citing the upstream rule and its known gap (dooh-settings-api-docs.md ~:695), why each
    key is lossless to omit and why echoing the multiplier pair is harmful.
- [x] add `state_code` to `SOFT_DELETE_REQUIRED_FIELDS`, and change the "ten required fields" comments to eleven, citing SSP-1202: the error is indexed, but the batch is all-or-nothing
- [x] add `MIN_CPM` and `AVG_WEEKLY_AUDIENCE_BOUNDS` and the two `inBounds` checks to `outOfRangeFields`. Update the comment above it, which still says "a negative cpm"
- [x] add `MAX_PLAYER_NAME_LENGTH` and the form-only `playerNameTooLong`, with a comment saying why it is not in `outOfRangeFields`: upstream reports it indexed, and stores names trimmed
- [x] remove `nonPositiveCpm` and its comment, along with its import (:18) and use (:444) in `PlacementDetail.jsx`; call `playerNameTooLong` in `validateFields` instead
- [x] rewrite `validationMessage` (:98) from the exported constants:
  - CPM at least `MIN_CPM`;
  - audience between the two `AVG_WEEKLY_AUDIENCE_BOUNDS` values;
  - player name at most `MAX_PLAYER_NAME_LENGTH` characters
- [x] extend `softDeleteBody`'s comment on nullable strings with `player_name` and `state_code`
- [x] update the existing tests that change meaning:
  - :222, the exact required-field list, gains `state_code`;
  - :295, the "edges" row with `cpm: 0`, is now blocked; update the row or the expectation;
  - :370-372, "accepts zero" for cpm, now rejects it;
  - :401-402, the combined list, gains the new fields;
  - :414-430, the `nonPositiveCpm` suite, is deleted along with its import at :14;
  - every fixture that builds a "valid" row gets a `state_code`
- [x] write tests:
  - a row without `state_code` is blocked, and with one it is deletable;
  - `cpm` 0.009 and `'abc'` are blocked, 0.01 is allowed;
  - audience 0 and 30,000,000 are allowed, -1 and 30,000,001 are blocked;
  - `playerNameTooLong`: 255 characters with surrounding spaces is fine, 256 is too long, null is fine;
  - `softDeleteBody` keeps `player_name` and `state_code`;
  - a type-1 row with a blank vendor gives a body carrying neither multiplier key nor either read-only name
- [x] run `cd frontend && npm test && npm run build` - must pass before task 5

### Task 5: Screen create/edit form — Country and State pickers, Player Name, derived Region

**Files:**
- Modify: `frontend/src/pages/PlacementDetail.jsx`
- Modify: `frontend/src/utils/geoLookups.js` / `geoLookups.test.js` (only if a helper changes while wiring)

- [x] `SCREEN_FIELDS`:
  - add `Placement Name` (read-only) after Placement ID;
  - add `Player Name` (editable, optional) after Player ID;
  - add `State Code` (required, help key `stateCode`) after Country Code;
  - add read-only `Multiplier Source Type` (`multiplier_source_type_name`) and `Multiplier Vendor`
- [x] add `region` to `FORM_HIDDEN_FIELDS`, and update its comment: since SSP-1202 upstream derives it from `state_code` and ignores it on write
- [x] add `FIELD_HELP.stateCode`, and update `FIELD_HELP.countryCode` to say the country is picked from the list
- [x] render Country Code as a `<select>`:
  - options from `useCountries` and `countrySelectOptions(…, editValues.country_code)`, with an empty "Select…" option first;
  - `value` is `canonicalCountryCode(...)`;
  - on change, set `state_code` to `stateCodeAfterCountryChange(...)`
- [x] render State Code as a `<select>`:
  - options from `useStates(canonicalCountryCode(...))` and `stateSelectOptions`;
  - disabled until a country is picked;
  - shows "Loading states…" while the states load;
  - when the country has no states, shows "No states are available for this country, so a screen cannot be saved here"
- [x] when either lookup fails, fall back to a plain text input for that field with a one-line note
- [x] `validateFields`: `state_code` is required through `REQUIRED_FIELDS`; also mark it red when `stateMatchesCountry` fails
- [x] write tests for any helper changed while wiring (keep component logic in `utils`)
- [x] run `cd frontend && npm test && npm run build` - must pass before task 6

### Task 6: Screens grid columns, CSV columns and the state_code toolbar filter

**Files:**
- Modify: `frontend/src/pages/PlacementDetail.jsx`
- Modify: `frontend/src/utils/screenStatus.js`
- Modify: `frontend/src/utils/screenStatus.test.js`

- [x] add Player Name (after Player ID) and State Code (right after Country) to the grid header and rows
- [x] update the CSV `cols` as listed in Technical Details
- [x] extend `screensQuery` with `stateCode`
- [x] add a "State code (e.g. NL-NH)" text input next to the status select:
  - debounced 300ms via `useDebounce` into `committedStateCode`;
  - wired into the page-1 reset effect (:214), `screensPath` (:268) and the screens fetch deps (:297);
  - like `search` and `statusFilter`, not reset on a tab, publisher or placement change (only the selection is), and the selection persists across changes;
  - stays live in select mode
- [x] update the search placeholder to say what it matches: "Search player ID, name, city…"
- [x] write tests for `screensQuery`: with and without `stateCode`, whitespace-only ignored, value encoded, combined with `status` and `search`
- [x] run `cd frontend && npm test && npm run build` - must pass before task 7

### Task 7: DOOH Metadata country filter from the countries lookup

**Files:**
- Modify: `frontend/src/pages/DoohMetadata.jsx`
- Modify: `frontend/src/utils/geoLookups.test.js` (if a case is added)

- [x] replace the country text input (:314) with a `<select>`:
  - options from `useCountries` and `countrySelectOptions(…, country)`, with "All countries" (`''`) first;
  - `value` is `canonicalCountryCode(countries, country)`, so an old shared `?country=nl` link selects `NL`
- [x] a select emits discrete values, so drop `debouncedCountry` (:75) and use `country` directly in:
  - the URL sync (:100) and the fetch path (:115);
  - the effect deps at :95, :106 and :136;
  - the `ScreenMap` `country` prop (:192)
- [x] keep the `?country=` URL contract unchanged
- [x] fall back to the existing text input if the countries lookup fails
- [x] write tests for any new helper case this needs, such as a lower-case link value against a loaded list
- [x] run `cd frontend && npm test && npm run build` - must pass before task 8

### Task 8: Verify acceptance criteria
- [x] run the full backend checks: `cd backend && go test ./... && go build ./...`
- [x] run the full frontend checks: `cd frontend && npm test && npm run build`
- [x] confirm every checkbox above is ticked and the scope notes are current. The behavioural checks against a live environment are listed under Post-Completion

### Task 9: [Final] Update documentation
- [x] update CLAUDE.md:
  - the routes list: `/api/lookup/*` and the `state_code` list filter;
  - the backend and frontend layout tables: `handlers/lookups.go`, `utils/geoLookups.js`, `hooks/useGeoLookups.js`;
  - the Screens selection-mode bullet:
    - 11 required fields and the new bounds;
    - `NON_WRITTEN_KEYS` replacing the `PATH_OWNED_KEYS` drop;
    - legacy rows without `state_code`;
  - a new bullet on the Country/State pickers: the per-environment lookup caches, the canonical country code, and the `region` derived since SSP-1202
- [x] update README.md where it describes the screen form or the routes
- [x] add a dated CHANGELOG.md entry, in plain end-user language:
  - the State field and the Country/State pickers;
  - Player Name;
  - the new columns and the State filter;
  - the new CPM and audience limits;
  - older screens need a State before they can be saved or deleted
- [x] add TECH_DEBT.md entries:
  - the pre-check cannot detect a stored `state_code` whose catalogue state has since been deactivated;
  - a legacy `country_code` with no active states cannot be saved at all;
  - the multiplier fields are display-only here
- [x] move this plan to `docs/plans/completed/` (skipped - the harness moves the plan after all phases finish)

## Post-Completion
*Items requiring manual intervention or external systems - no checkboxes, informational only*

**Manual verification (acceptance, then production read-only):**
- **Writes keep the new fields.**
  - Save and soft-delete a screen that has a state. Both succeed and keep `player_name`,
    `multiplier_source_type_id` and `multiplier_vendor`.
  - A screen stored as type 1 with no vendor still saves and soft-deletes.
- **Legacy screens.**
  - Open a legacy screen without `state_code`. Pick a state and save, then confirm that upstream
    returns `state_code` and the catalogue `region`.
  - A legacy screen whose stored country code is lower case shows its country preselected.
- **Create.**
  - Create a screen on a DOOH placement; it sends a catalogue `iso_code`.
  - Changing the country clears a state that no longer matches.
  - On a non-DOOH placement, the `placement.dooh.placement.not.dooh` message renders readably.
- **Bulk soft delete.** Soft-delete a mixed selection that includes a row without a state. The
  blocked row is flagged, and the rest delete once it is unticked.
- **Form limits.**
  - Picking a country with no active states explains why the screen cannot be saved.
  - The form flags CPM 0.005, audience 30,000,001 and a 256-character player name, and the message
    quotes the right limits.
- **Filters.**
  - Filtering the Screens grid by `nl-nh` matches the `NL-NH` rows.
  - On DOOH Metadata, the country select drives both the table and the map, and an old
    `?country=nl` link preselects NL.
- **Environment switch.** Log out on production, switch to acceptance on the login page and log in.
  The Country and State lists must come from acceptance.

**External:**
- Tell portal users that screens created before SSP-1202, and not yet reached by the upstream
  backfill, need a State before they can be saved or soft-deleted.
