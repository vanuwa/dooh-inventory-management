# Screen Form: Editable Multiplier Source Type and Multiplier Vendor

## Overview
- Today the screen create/edit form shows **Multiplier Source Type** (`multiplier_source_type_name`) and
  **Multiplier Vendor** read-only, and both the edit Save and the soft delete leave the pair out of every write
  body (`NON_WRITTEN_KEYS`, `frontend/src/utils/screenStatus.js`).
- This change makes both editable in the create and the edit form:
  - **Multiplier Source Type** becomes a `<select>` over the four fixed values of upstream's
    `dooh_multiplier_source_type` table: `0` Unknown, `1` Measurement Vendor Provided, `2` Publisher Provided,
    `3` Exchange Provided.
  - **Multiplier Vendor** becomes a text input. It is required (asterisked) only while the selected type is `1`,
    and limited to 255 characters, counted untrimmed as upstream counts them.
- **No default.** A new screen created without a type sends no type: `coerceTypes` turns the blank into
  `"multiplier_source_type_id": null`, which upstream treats as absent, so it stores none. A type the user picks
  is sent and stored.
- The edit **Save always sends the pair** (subject to `saveRow`'s existing blank rule). The **soft delete keeps
  leaving it out**, unchanged.
- Closes the backlog item `docs/backlog/multiplier-fields-display-only.md`.

## Context (from discovery)
- **Files involved:**
  - `frontend/src/pages/PlacementDetail.jsx`: `SCREEN_FIELDS` (lines 58-59 hold the two read-only rows),
    `FIELD_HELP`, `FIELD_OPTIONS` / `optionsFor`, `coerceTypes`, `handleCreate` (drops `null` / `''` values
    and *then* runs `coerceTypes`, which writes `null` back for every absent int field — so once the type joins
    `intFields`, an unset type reaches the POST as `"multiplier_source_type_id": null`, which upstream treats as
    absent), `handleSave` (`saveRow(updated, selectedScreen)`
    and the item re-read afterwards), and the modal's field renderer (around lines 830-895: the generic
    `FIELD_OPTIONS` select renders bare string options, and the read-only branch prints `displaySource[field]`).
  - `frontend/src/utils/screenStatus.js`: `PATH_OWNED_KEYS`, `NON_WRITTEN_KEYS` (lines 248-272, with the reasoning
    for dropping the multiplier pair), `softDeleteBody`, `saveRow` (line 327), `screenFormErrors`,
    `validationMessage`, `playerNameTooLong` / `MAX_PLAYER_NAME_LENGTH` (the pattern for a form-only length
    check).
  - `frontend/src/utils/screenStatus.test.js`: the `NON_WRITTEN_KEYS` describe (line 536) and the first `saveRow`
    case (line 555), which assert that Save drops the pair. Both change meaning.
  - `backend/handlers/publishers.go:112-117`: the `PlacementDoohItem` comment says the frontend leaves the pair
    out of every write body. Only the comment changes; the proxy passes POST/PUT bodies through raw
    (`proxyDoohSettings`), so the backend needs no code change.
- **Upstream rules** (`360yield-api-inventory/docs/dooh-settings-api-docs.md`, SSP-1161):
  - `multiplier_source_type_id`: `0`-`3`; an id outside the lookup table fails with
    `placement.dooh.multiplier.source.type.invalid`. **No default.** **Kept when omitted** on update; sending
    `null` keeps the stored value too, so it can be changed but **never cleared**.
  - `multiplier_source_type_id: 1` needs a non-blank `multiplier_vendor` **in the same item**, whatever is stored
    (`placement.dooh.multiplier.vendor.required`).
  - Known gap, accepted upstream: a screen can be stored as type `1` with no vendor.
  - `multiplier_vendor`: at most 255 characters, a bare domain whatever the type
    (`placement.dooh.multiplier.vendor.invalid`). Kept when omitted; `""` or whitespace clears it. Stored
    trimmed. The 255 limit is counted on the **raw** value (`@Size` on `PlacementDoohDto.multiplierVendor`, then
    `vendor.length() > 255` in `PlacementDoohValidatorImpl.validateMultiplierVendor`); only the domain check
    trims. Unlike `player_name`, so the client check must not trim either.
  - The domain check runs on **every** write that carries a non-blank vendor, whatever the type. Before SSP-1161
    the columns existed but no API wrote them, so a legacy stored vendor may not be a bare domain, and the TLD
    list is frozen at commons-validator 1.7.
  - The proxy always returns `multiplier_source_type_id` (`*int32` without `omitempty`,
    `backend/handlers/publishers.go:153`), so an unset type reads back as `null`, never as an absent key.
  - `multiplier_source_type_name` is read-only and ignored in request bodies.
- **Patterns to follow:** every write and validation rule is a pure, vitest-covered function in
  `utils/screenStatus.js`, because vitest runs in the node environment and component logic cannot be tested.
  A form-only length rule lives beside `playerNameTooLong` rather than in `outOfRangeFields`, which the soft
  delete also runs. Every bound in `validationMessage` is quoted from an exported constant.

## Development Approach
- **testing approach**: Regular (code first, then tests in the same task)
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
- maintain backward compatibility

## Testing Strategy
- **unit tests**: vitest (`cd frontend && npm test`) for every new and changed helper in `utils/screenStatus.js`.
- **component code** (`PlacementDetail.jsx`) has no test harness here; it is kept thin over the tested helpers,
  and checked with `npm run build` plus the manual scenarios under Post-Completion.
- **backend**: comment-only change; `cd backend && go test ./...` still runs as a sanity check.
- **e2e**: the project has none.

## Progress Tracking
- mark completed items with `[x]` immediately when done
- add newly discovered tasks with ➕ prefix
- document issues/blockers with ⚠️ prefix
- update plan if implementation deviates from original scope
- keep plan in sync with actual work done

## Solution Overview
- **Options and labels:** the four types are a fixed constant in `screenStatus.js`, not a lookup fetch.
  Upstream has no lookup endpoint for them, and they are the AdCOM 1.0 *DOOH Multiplier Measurement Source
  Types* enumeration, which does not change.
- **No clearing:** the select offers a blank `—` option only while the **stored** value is blank: in the create
  form, and when editing a screen that never had a type. Once a type is stored, upstream cannot clear it, so a
  blank option would look like it clears the type while actually keeping it.
- **Save always sends the pair (user decision).** The backlog item suggested sending it only when it changed;
  the simpler rule was chosen instead. The trade-off: a screen stored as type `1` with no vendor (the upstream
  gap) cannot be saved until a vendor is entered or the type is changed. The form says so through the usual
  required-field marker, the same way as legacy rows with no `state_code`. A second trade-off: every Save now
  re-sends the stored vendor, and upstream domain-checks a non-blank vendor on every write, so a screen whose
  stored vendor is not a bare domain (a pre-SSP-1161 value, or a TLD newer than upstream's frozen list) fails an
  unrelated edit with `placement.dooh.multiplier.vendor.invalid`. It surfaces only after the PUT, since the form
  has no domain check; the fix is in the same dialog (correct the vendor, or empty it under any type other than `1`). No code is
  added for it; it is documented as a known limitation and in `docs/backlog/`.
- **Soft delete unchanged:** `softDeleteBody` still leaves the pair out. Echoing a type-1-no-vendor row there
  would fail the whole all-or-nothing batch, and a delete never needs to change the multiplier.
- **Splitting the key lists:** `NON_WRITTEN_KEYS` keeps its literal meaning, "never written by any body", and
  shrinks to `PATH_OWNED_KEYS` plus the two read-only names (`placement_name`, `multiplier_source_type_name`).
  A new module-private `MULTIPLIER_KEYS` (`multiplier_source_type_id`, `multiplier_vendor`) is dropped by
  `softDeleteBody` only. `saveRow` drops `NON_WRITTEN_KEYS` only, so the pair goes through its existing blank
  rule: a blank is sent only when the stored value was non-blank. The effects:
  - A vendor cleared by the user is sent as `""`, which clears it upstream.
  - A blank type on a never-typed row is not sent, so no default is applied.
  - A type can never become blank once stored (no blank option), so `null` is never sent for it.

## Technical Details
- New exports in `utils/screenStatus.js`:
  - `MULTIPLIER_SOURCE_TYPES`: `[{ id: 0, name: 'Unknown' }, { id: 1, name: 'Measurement Vendor Provided' },
    { id: 2, name: 'Publisher Provided' }, { id: 3, name: 'Exchange Provided' }]`.
  - `VENDOR_MEASURED_SOURCE_TYPE_ID = 1`.
  - `MAX_MULTIPLIER_VENDOR_LENGTH = 255`.
  - `multiplierSourceTypeOptions(storedId)` returns `{ value, label }[]` with string values `'0'`-`'3'`, led by
    `{ value: '', label: '—' }` only when `storedId` is `null`, `undefined` or `''`.
  - `multiplierSourceTypeLabel(screen)` returns the table name for the screen's id, with no fallback (upstream
    validates ids against the lookup table, so an id outside 0-3 cannot be stored; a fallback to the stored
    `multiplier_source_type_name` was dropped in review as dead code). It returns `null` when no type is set, and
    the renderer shows `—` for that. The id is the source of truth, so the view stays right even when the
    post-Save re-read fails and the submitted row (with its stale name) is what is shown.
  - `multiplierVendorRequired(values)` is true when the form's type is `1`. Form values are strings from the
    select (`'1'`) or numbers from a stored row (`1`), so compare with `String(v) === '1'`. **Never use
    `Number(v)`**: `Number('')` is `0`, which would turn a blank into Unknown.
  - `multiplierVendorTooLong(values)`: the **untrimmed** `multiplier_vendor` is longer than
    `MAX_MULTIPLIER_VENDOR_LENGTH` — `String(v ?? '').length`, like `player_id` / `street` in `outOfRangeFields`,
    because upstream's `@Size` measures the raw value. Not `playerNameTooLong`'s trimmed rule.
- `screenFormErrors(values, requiredFields)` adds:
  - `errors.multiplier_vendor = true` when `multiplierVendorRequired(values) && isBlank(values.multiplier_vendor)`;
  - `errors.multiplier_vendor = 'range'` when `multiplierVendorTooLong(values)`, checked second so it wins over
    `true` for a whitespace-only value over 255 characters, which upstream's `@Size` rejects too.
- `validationMessage`: the "Out of range" sentence gains `multiplier vendor at most ${MAX_MULTIPLIER_VENDOR_LENGTH} characters`.
  The `true` case reuses the existing "Please fill in all required fields (marked with *)" sentence. That is
  why the vendor's asterisk must show whenever `multiplierVendorRequired(editValues)` is true.
- `PlacementDetail.jsx`:
  - The `SCREEN_FIELDS` rows become
    `['Multiplier Source Type', 'multiplier_source_type_id', true, 'number', false, 'multiplierSourceType']`
    and `['Multiplier Vendor', 'multiplier_vendor', true, 'text', false, 'multiplierVendor']`.
  - `coerceTypes`: add `multiplier_source_type_id` to `intFields`. `'0'` parses to `0` and `''` to `null`.
    (Review follow-up: `coerceTypes` moved into `utils/screenStatus.js`, exported and tested, together with
    a new `createRow(values)` — `handleCreate`'s drop-blanks-then-coerce body — so the "no default" and
    `'0'`→`0` criteria are covered by vitest rather than a code read.)
  - The renderer gets a dedicated `field === 'multiplier_source_type_id'` select branch that renders
    `multiplierSourceTypeOptions(createMode ? null : selectedScreen?.multiplier_source_type_id)`. Its
    `onChange` also clears the `multiplier_vendor` error, since moving off type 1 removes that requirement.
  - The read-only branch shows `multiplierSourceTypeLabel(displaySource) ?? '—'` for that field.
  - The asterisk condition becomes
    `(required || (field === 'multiplier_vendor' && multiplierVendorRequired(editValues))) && isFormActive`.
  - `FIELD_HELP` gains two entries:
    - `multiplierSourceType`: who measured the screen's impression multiplier (OpenRTB 2.6
      `imp.qty.sourcetype`). There is no default, and once set it can be changed but not cleared. Measurement
      Vendor Provided needs a Multiplier Vendor.
    - `multiplierVendor`: the measurement vendor's top-level business domain, for example
      `vistarmedia.com`, with no scheme or path. Required for Measurement Vendor Provided. Emptying it removes
      the stored vendor.

## What Goes Where
- **Implementation Steps** (`[ ]` checkboxes): tasks achievable within this codebase - code changes, tests, documentation updates
- **Post-Completion** (no checkboxes): items requiring external action - manual testing, changes in consuming projects, deployment configs, third-party verifications

## Implementation Steps

### Task 1: Multiplier constants and pure helpers

**Files:**
- Modify: `frontend/src/utils/screenStatus.js`
- Modify: `frontend/src/utils/screenStatus.test.js`

- [x] add `MULTIPLIER_SOURCE_TYPES`, `VENDOR_MEASURED_SOURCE_TYPE_ID` and `MAX_MULTIPLIER_VENDOR_LENGTH`, with a comment naming upstream's lookup table, the AdCOM enumeration and the no-default / no-clear rules
- [x] add `multiplierSourceTypeOptions(storedId)` (blank option only for a blank stored id; `0` counts as set)
- [x] add `multiplierSourceTypeLabel(screen)` (table name by id, then the stored name; `null` when unset)
- [x] add `multiplierVendorRequired(values)` (string compare, so `''` is not Unknown and `'1'` / `1` both match) and `multiplierVendorTooLong(values)` (untrimmed, inclusive at 255)
- [x] write tests: options with a stored `null` / `undefined` / `''` (blank first) and with stored `0` / `2` (no blank); labels for each id, a stale name with a newer id, an unset type; vendor-required for `1`, `'1'`, `0`, `'0'`, `''`, `null`, `2`; vendor length at 255 (not too long), 256 (too long), and 255 characters plus one surrounding space (too long — upstream counts untrimmed); `null` / absent is not too long
- [x] run `cd frontend && npm test` - must pass before task 2

### Task 2: Let Save write the multiplier pair; keep it out of the soft delete

**Files:**
- Modify: `frontend/src/utils/screenStatus.js`
- Modify: `frontend/src/utils/screenStatus.test.js`
- Modify: `backend/handlers/publishers.go` (comment only)

- [x] add module-private `MULTIPLIER_KEYS` and move the vendor-required reasoning onto it. The reasoning now argues why the **soft delete** must not echo the pair: a type-1-no-vendor row would fail the whole batch
- [x] shrink `NON_WRITTEN_KEYS` to `PATH_OWNED_KEYS` plus `placement_name` and `multiplier_source_type_name`, and rewrite its comment ("never written by any body")
- [x] make `softDeleteBody` drop `NON_WRITTEN_KEYS` and `MULTIPLIER_KEYS`; leave `saveRow` dropping `NON_WRITTEN_KEYS` only, and extend its comment: the pair now rides the blank rule, a cleared vendor goes as `""`, an unset type is never sent (no default), and a type-1-no-vendor row is stopped earlier by `screenFormErrors`
- [x] update the `PlacementDoohItem` comment in `backend/handlers/publishers.go`: the pair is now written by the edit Save and left out of the soft delete only
- [x] update tests: the `NON_WRITTEN_KEYS` describe (the four never-written keys are absent from both bodies; length 4); the soft-delete multiplier case at line 224 stays as is; replace `saveRow`'s first case with "drops NON_WRITTEN_KEYS" and add cases for: a changed type and vendor are sent; an unchanged stored pair is sent; a cleared vendor is sent as `''`; a type that is blank now and was blank when stored is not sent; type `0` is sent; a stored type-1-no-vendor row left unchanged sends `multiplier_source_type_id: 1` and no vendor (documents why `screenFormErrors` must block it first)
- [x] run `cd frontend && npm test` and `cd backend && go test ./...` - must pass before task 3

### Task 3: Form validation for the vendor

**Files:**
- Modify: `frontend/src/utils/screenStatus.js`
- Modify: `frontend/src/utils/screenStatus.test.js`

- [x] extend `screenFormErrors` with the vendor-required (`true`) and vendor-length (`'range'`) checks, and note in its comment that the first mirrors `placement.dooh.multiplier.vendor.required` and catches the stored type-1-no-vendor gap before the PUT
- [x] extend `validationMessage`'s out-of-range sentence with the vendor bound, quoted from `MAX_MULTIPLIER_VENDOR_LENGTH`
- [x] write tests: type `'1'` with a blank or whitespace vendor → `true`; type `'1'` with a vendor → no error; type `2` with a blank vendor → no error; an over-long vendor under any type → `'range'`; a whitespace-only vendor over 255 characters under type `'1'` → `'range'` (the length check wins); the stored-gap row (type `1`, vendor `''`) → `true`
- [x] write tests: `validationMessage` with a vendor `true` error asks for the required fields; with a vendor `'range'` error it names `multiplier_vendor` and contains the exact phrase `multiplier vendor at most ${MAX_MULTIPLIER_VENDOR_LENGTH} characters` (255 alone is too weak an assertion: player id and player name already print it)
- [x] run `cd frontend && npm test` - must pass before task 4

### Task 4: Editable fields in the screen form

**Files:**
- Modify: `frontend/src/pages/PlacementDetail.jsx`

- [x] change the two `SCREEN_FIELDS` rows to editable `multiplier_source_type_id` / `multiplier_vendor` with help keys, and add the two `FIELD_HELP` entries
- [x] add `multiplier_source_type_id` to `coerceTypes`' `intFields`
- [x] add the dedicated source-type `<select>` branch (options from `multiplierSourceTypeOptions` against the stored id, `—` blank only when unset; `onChange` clears both the type's and the vendor's errors — this also clears a vendor `'range'` error that still applies, which is harmless because Save re-validates, so no extra code to tell the two apart)
- [x] show `multiplierSourceTypeLabel(displaySource)` in the read-only view, and the vendor asterisk while `multiplierVendorRequired(editValues)`
- [x] the helpers this task uses are already covered by Tasks 1-3, and the component has no test harness. Run `cd frontend && npm test && npm run build` to confirm the import wiring compiles - must pass before task 5

### Task 5: Verify acceptance criteria
*Only checks the unit tests, the build and a code read can confirm; the browser checks are under Post-Completion.*
- [x] no default: `multiplierSourceTypeOptions(null)` leads with the blank option, and in `handleCreate` an unset type reaches the POST as `null` (`coerceTypes`), which upstream treats as absent — confirm by reading the code path; no code is added to strip the key
- [x] each of `0`-`3` is offered and `coerceTypes` turns `'0'`-`'3'` into integers (`'0'` into `0`, not `null`)
- [x] type `1` without a vendor is a `screenFormErrors` error, and type `1` with a vendor passes (Task 3 tests)
- [x] a stored type gets no blank option; `saveRow` sends a cleared vendor as `''` (Tasks 1-2 tests)
- [x] soft delete bodies still carry neither multiplier key (existing test plus the Task 2 tests)
- [x] run the full suites: `cd frontend && npm test && npm run build` and `cd backend && go test ./...`

### Task 6: [Final] Update documentation
- [x] `AGENTS.md`, Screens selection-mode bullet: reword, not just recount — "plus four keys that are lossless to omit" and the sentence on "the multiplier pair, which is kept" become: `NON_WRITTEN_KEYS` is `PATH_OWNED_KEYS` plus the two read-only names; the multiplier pair is dropped by `softDeleteBody` only (why: a type-1-no-vendor row would fail the batch); the single-screen Save writes the pair. Add a short paragraph on the editable type/vendor rules: no default (an unset type is sent as `null`), no clearing, vendor required for type 1, vendor at most 255 characters counted untrimmed, a type-1-no-vendor row blocked from Save until fixed, and a stored vendor that is not a bare domain failing any Save until corrected
- [x] `AGENTS.md`, Country/State bullet: the form's multiplier rows are editable now, not view-modal read-only rows
- [x] `AGENTS.md`, Frontend Layout row for `utils/screenStatus.js`: add the new exports — `MULTIPLIER_SOURCE_TYPES`, `VENDOR_MEASURED_SOURCE_TYPE_ID`, `MAX_MULTIPLIER_VENDOR_LENGTH`, `multiplierSourceTypeOptions`, `multiplierSourceTypeLabel`, `multiplierVendorRequired`, `multiplierVendorTooLong`
- [x] `README.md` (Screens bullet, line 31): mention that the create/edit form also sets **Multiplier Source Type** and **Multiplier Vendor**
- [x] `CHANGELOG.md` (2026-12-18): a Features entry for the editable **Multiplier Source Type** and **Multiplier Vendor**, and Known limitations entries for (a) screens stored as Measurement Vendor Provided with no vendor and (b) screens whose stored vendor is not a plain domain such as `vistarmedia.com`: neither can be saved until the vendor is entered or corrected in the same form
- [x] `git rm docs/backlog/multiplier-fields-display-only.md` in the same commit as the fix
- [x] move this plan to `docs/plans/completed/` (skipped - the exec harness moves the plan after all tasks finish)

## Post-Completion
*Items requiring manual intervention or external systems - no checkboxes, informational only*

**Manual verification** (acceptance environment, `make up`):
- Create mode: the type select starts on `—`. Create a screen without a type: the POST carries
  `"multiplier_source_type_id": null` and the item GET returns `multiplier_source_type_id: null` (the proxy
  always returns the key).
- Edit a screen with a stored type: no `—` option is offered. Pick type `1` with the vendor empty: Save is blocked,
  and the vendor is marked red and asterisked. Move to type `2`: the asterisk goes away.
- Clear the vendor on a non-`1` screen and save: the re-read shows no vendor.
- Create one with **Publisher Provided**: it is stored as `2`.
- Edit a screen to **Measurement Vendor Provided** with `vistarmedia.com`: it saves, and the view shows the new
  name after the re-read.
- Enter an invalid vendor (`https://vistarmedia.com`): upstream's `multiplier.vendor.invalid` message is
  shown in the dialog as `multiplier_vendor: …`, unlabelled (a single-item request keeps the bare property name,
  so `labelBatchErrors` has nothing to rewrite).
- Open a screen stored as type `1` with no vendor, if acceptance has one: Save is blocked until a vendor is
  entered or the type is changed.
- Soft-delete a type-`1` screen: the batch still succeeds, and restoring the screen keeps its multiplier.
- Edit a screen that never had a type and pick one: the `—` option stays offered until Save (the options follow
  the *stored* id, not the picked one). After the re-read the screen has a type, and editing it again offers no
  `—`.
- Pick type `1` with the vendor empty and Save, so the vendor is marked red; then move to type `2`: the vendor's
  red mark clears with the asterisk.
