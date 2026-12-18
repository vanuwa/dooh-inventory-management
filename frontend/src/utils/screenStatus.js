// Everything this app decides about a DOOH screen's `status`, and every rule for what a screen
// write may carry, lives here as pure functions: vitest runs in the node environment in this repo,
// so a rule inside a component cannot be tested at all — a rule in this module can. That covers the
// request shaping of the screens fetch, the soft and hard delete, the edit dialog's Save and the
// create dialog's POST row, the required-field and bound checks the delete dialog and the screen
// form share (with the form's own `screenFormErrors` / `validationMessage`), and the CSV export's
// column order: each is a part whose regressions would otherwise be invisible. Rendering an
// upstream error body is not a screen rule and lives in `utils/formatApiError.js`.
//
// Visibility rule for the file: every named rule helper is exported and tested directly,
// so which round a rule landed in is not visible in the export surface.
import { ACTIVE_BADGE_COLORS, INACTIVE_BADGE_COLORS } from '../constants/statusColors.js'
import { isBlank } from './format.js'
import { isStateCodeWellFormed, stateMatchesCountry } from './geoLookups.js'

// Upstream's third status, spelled once: it is a filter option, a badge key, the value the
// soft delete writes and the option the create dialog removes.
export const DELETED_STATUS = 'deleted'

// `isBlank` counts `null`, `undefined`, `''` and whitespace-only as blank. Trimmed, because five of
// the eleven required fields — player_id, venue_type_tax, country_code, city, allowed_content —
// are `@NotBlank` upstream, which rejects `"   "` as well. That rejection is bean validation:
// a 400 reported on the bare property name, with no `dooh_settings[i]` index even in a
// multi-row batch, so `labelBatchErrors` cannot tie it to a screen — exactly the
// unattributable failure the pre-checks exist to prevent. `softDeleteBody`'s filter
// deliberately does NOT use this; see the note at its call site.

// The Screens status filter, in display order.
//
// The empty "All" value is load-bearing: `screensQuery` only appends `status` when the
// value is truthy, so "All" sends *no* status parameter and inherits upstream's own
// default, which is the deny-list `status_id IS NULL OR status_id <> 3`. Two
// consequences, both by design:
//   - "All" therefore excludes deleted rows; they are reached through "Deleted only".
//   - rows carrying a NULL or unmapped status_id keep listing exactly as they do today,
//     which an explicit active,inactive,deleted allow-list would have hidden with no
//     option able to ask for them back.
export const SCREEN_STATUS_OPTIONS = [
  { value: '', label: 'All' },
  { value: 'active', label: 'Active only' },
  { value: 'inactive', label: 'Inactive only' },
  { value: DELETED_STATUS, label: 'Deleted only' },
]

// The filter value the Screens tab lands on. Exported so the default and the option table
// cannot drift apart unnoticed.
export const DEFAULT_SCREEN_STATUS_FILTER = 'active'

// Query string for a page of the Screens grid. `status` is appended only when it is
// truthy, which is what makes "All" mean "no parameter" — an empty `&status=` would be
// rejected upstream with a 400, and the screens fetch has no `res.ok` check, so the only
// symptom would be a bare "Failed to load screens."
//
// `stateCode` (SSP-1202) is sent trimmed and only when non-blank: upstream's `state_code`
// filter is an exact, case-insensitive match, so a padded or whitespace-only value would
// silently return an empty list rather than an error.
export function screensQuery({ page, limit, search, status, stateCode }) {
  let query = `?page=${page}&limit=${limit}`
  if (search) query += `&search=${encodeURIComponent(search)}`
  if (status) query += `&status=${encodeURIComponent(status)}`
  if (!isBlank(stateCode)) query += `&state_code=${encodeURIComponent(stateCode.trim())}`
  return query
}

// Grey "Inactive" is the fall-through, not a mapped case: it reproduces today's
// rendering for `inactive`, for a null status and for an unmapped one, so only
// genuinely deleted rows change appearance. Rose rather than the delete button's
// #dc2626, so a grid of deleted rows does not read as a grid of errors.
//
// The green and the grey are the app-wide pair from `constants/statusColors.js`, shared with
// the binary `StatusBadge`; only the rose is a screen-status colour and lives here.
const INACTIVE_BADGE = { label: 'Inactive', ...INACTIVE_BADGE_COLORS }

const SCREEN_STATUS_BADGES = {
  active: { label: 'Active', ...ACTIVE_BADGE_COLORS },
  [DELETED_STATUS]: { label: 'Deleted', background: '#ffe4e6', color: '#9f1239' },
}

export function screenStatusBadge(status) {
  return SCREEN_STATUS_BADGES[status] || INACTIVE_BADGE
}

// The fields upstream refuses a screen without, in the order the edit dialog shows them.
//
// The first ten are required twice over, though not equally: `placement-dooh-settings.json` marks
// all ten `required`, but it is draft-03 and its `dooh_settings.items` is a one-element *array*
// — tuple validation — so the schema only ever checks `dooh_settings[0]`. Rows 1..n are
// reached by `PlacementDoohDto`'s `@NotNull`/`@NotBlank` instead, which `@Valid @RequestBody`
// enforces for every element of the batch. Either way a row missing one of these cannot be
// updated at all — not by dropping the key (absent fails `@NotNull`) and not by keeping the
// stored string (`""` and `"   "` alike fail `@NotBlank`). Rows like that exist: the upstream
// test suite has helpers that "simulate legacy/pre-existing data where the FK is null".
//
// `state_code` is the eleventh (SSP-1202), listed after `country_code` as the dialog shows it:
// required on every POST and PUT, but by `PlacementDoohValidatorImpl` rather than the schema or a
// bean annotation, so its `placement.dooh.state.code.required` *is* indexed
// (`dooh_settings[i].state_code`) and `labelBatchErrors` could name the screen. It is pre-checked
// all the same, because the batch is all-or-nothing: one legacy row without a state — the key is
// absent from its response, which our proxy turns into "" — would still take every other ticked row
// down with it. A whitespace-only value counts as missing upstream too. Such a row is repaired by
// picking a state in the edit dialog, never by the permanent delete.
export const SOFT_DELETE_REQUIRED_FIELDS = [
  'player_id',
  'resolution_width',
  'resolution_height',
  'venue_type_id',
  'venue_type_tax',
  'lat',
  'lon',
  'country_code',
  'state_code',
  'city',
  'allowed_content',
]

// The required fields a row cannot supply. `isBlank` rather than the plain `null`/`''`
// softDeleteBody filters by, so a whitespace-only value counts as missing here even though
// softDeleteBody would have kept the key — see `isBlank`.
// Numeric 0 counts as supplied: `lat: 0` is a real coordinate, and `String(0).trim()` is '0'.
export function missingRequiredFields(screen) {
  return SOFT_DELETE_REQUIRED_FIELDS.filter(field => isBlank(screen?.[field]))
}

// `cpm` and `currency_code` require each other upstream (`validateCurrency`) in *both*
// directions, and the whole all-or-nothing batch dies on either: a floor price with no
// currency raises `placement.dooh.cpm.currency.required`, a currency with no floor price
// `placement.dooh.cpm.required`. Both are reachable here, because `cpm` is a Go pointer (an
// upstream NULL arrives as null and softDeleteBody drops it) while `currency_code` is a plain
// string (a stored value is kept). The pair is decidable from data already in hand, so decide
// it here rather than in a 400. The name reported is the half that is absent.
// Since SSP-1133 a write without the pair stores 1 USD and the backfill gave every screen both
// halves, so on the soft-delete path this guards only legacy rows the backfill has not reached.
// (The edit form needs no pair check: it makes both fields required.)
export function missingCurrencyPair(screen) {
  const hasCpm = !isBlank(screen?.cpm)
  const hasCurrency = !isBlank(screen?.currency_code)
  if (hasCpm && !hasCurrency) return ['currency_code']
  if (hasCurrency && !hasCpm) return ['cpm']
  return []
}

// `PlacementDoohDto` carries seven bounds beside its `@NotNull`/`@NotBlank` set, and they fail the
// same way: they are bean-validation constraints, so they run at `@Valid @RequestBody` time, before
// the controller body, and come back as a 400 reported on the bare property name (`lat`, `street`)
// — bean-validation errors never carry the `dooh_settings[i]` index, even in a multi-row batch — so
// `labelBatchErrors` cannot tie one to a screen, and it kills the whole all-or-nothing batch. The
// values are copied from `PlacementDoohDto` / `DoohScreenFields` (both @DecimalMin and @DecimalMax
// are inclusive by default, so exactly ±90 / ±180 / 0.01 / 0 / 30,000,000 pass; @Size is inclusive
// too):
//
//   lat                  @DecimalMin("-90.0")  @DecimalMax("90.0")
//   lon                  @DecimalMin("-180.0") @DecimalMax("180.0")
//   player_id            @Size(max = 255)
//   cpm                  @DecimalMin(MIN_CPM)                   0.01 (SSP-1177)
//   avg_weekly_audience  @DecimalMin(MIN_AVG_WEEKLY_AUDIENCE)   0    (SSP-1177)
//                        @DecimalMax(MAX_AVG_WEEKLY_AUDIENCE)   30000000
//   street               @Size(max = MAX_STREET_LENGTH)         1024 (SSP-1134)
//   street_number        @Size(max = MAX_STREET_NUMBER_LENGTH)  32   (SSP-1134)
//
// Rows that violate the first five are not hypothetical: `BulkUploadPlacementDoohDtoBase` carries
// no bean-validation annotations at all, so an xlsx-written row predating SSP-1117's shared
// `validateSharedRules` can hold an out-of-range coordinate or an over-length player_id, and every
// row written before SSP-1177 was held only to the old `cpm >= 0.0` floor (with `validatePositive`
// rejecting 0) and to no audience bound at all — so a stored cpm below 0.01 or an audience over
// 30,000,000 can still be carried by a soft delete. One such row takes the whole PUT down, so —
// like the currency pair — decide it here from data already in hand rather than in an
// unattributable 400. The street bounds equal the column widths, so a stored row cannot exceed
// them; those two only matter in the edit form.
//
// Only *present* values are tested: an absent lat/lon/player_id is `missingRequiredFields`'s call,
// and an absent cpm, avg_weekly_audience, street or street_number is legal; numeric 0 is a valid
// audience. A non-numeric lat, lon, cpm or avg_weekly_audience fails the bounds test (`NaN` compares
// false) and is reported here too — the Go proxy types those four as numbers, so it cannot occur,
// and upstream's Jackson would reject it just as flatly.
//
// `validationMessage` below quotes these values rather than a copy; they are exported, like every
// named rule, so the tests pin the same values.
export const MAX_PLAYER_ID_LENGTH = 255
export const LAT_BOUNDS = [-90, 90]
export const LON_BOUNDS = [-180, 180]
export const MAX_STREET_LENGTH = 1024
export const MAX_STREET_NUMBER_LENGTH = 32
export const MIN_CPM = 0.01
export const AVG_WEEKLY_AUDIENCE_BOUNDS = [0, 30_000_000]

export function outOfRangeFields(screen) {
  const outOfRange = []
  const inBounds = (value, [min, max]) => Number(value) >= min && Number(value) <= max
  if (!isBlank(screen?.lat) && !inBounds(screen.lat, LAT_BOUNDS)) outOfRange.push('lat')
  if (!isBlank(screen?.lon) && !inBounds(screen.lon, LON_BOUNDS)) outOfRange.push('lon')
  if (String(screen?.player_id ?? '').length > MAX_PLAYER_ID_LENGTH) outOfRange.push('player_id')
  if (!isBlank(screen?.cpm) && !inBounds(screen.cpm, [MIN_CPM, Infinity])) outOfRange.push('cpm')
  if (!isBlank(screen?.avg_weekly_audience) && !inBounds(screen.avg_weekly_audience, AVG_WEEKLY_AUDIENCE_BOUNDS)) {
    outOfRange.push('avg_weekly_audience')
  }
  if (String(screen?.street ?? '').length > MAX_STREET_LENGTH) outOfRange.push('street')
  if (String(screen?.street_number ?? '').length > MAX_STREET_NUMBER_LENGTH) outOfRange.push('street_number')
  return outOfRange
}

// `player_name` (SSP-1213) may be at most 255 characters *after trimming*: upstream trims before it
// measures and before it stores, so 255 characters with surrounding spaces is accepted. This is a
// form-only check, deliberately kept out of `outOfRangeFields`, whose contract is "unattributable
// bean bounds": a too-long name is rejected by `PlacementDoohValidatorImpl` as an *indexed*
// `placement.dooh.field.too.long` on `dooh_settings[i].player_name`, which `labelBatchErrors` can
// tie to a screen, and since names are stored trimmed to the column width a stored row can never
// exceed it, so the soft delete has nothing to pre-check. The edit form runs it only to mark the
// field before sending. A blank name is legal (stored as no name) and is not flagged.
export const MAX_PLAYER_NAME_LENGTH = 255

export function playerNameTooLong(screen) {
  return String(screen?.player_name ?? '').trim().length > MAX_PLAYER_NAME_LENGTH
}

// The four rows of upstream's `dooh_multiplier_source_type` lookup table (SSP-1161), which are the
// AdCOM 1.0 "DOOH Multiplier Measurement Source Types" enumeration (OpenRTB 2.6
// `imp.qty.sourcetype`). Upstream has no lookup endpoint for them and the enumeration does not
// change, so they are a constant here rather than a fetch; an id outside the table fails with
// `placement.dooh.multiplier.source.type.invalid`, so no other id can be stored.
//
// `multiplier_source_type_id` has **no default**: a write that does not carry it (or carries `null`)
// stores none on create and keeps the stored value on update. That last rule also means a stored
// type can be changed but **never cleared**, which is why `multiplierSourceTypeOptions` offers a
// blank only while nothing is stored.
export const MULTIPLIER_SOURCE_TYPES = [
  { id: 0, name: 'Unknown' },
  { id: 1, name: 'Measurement Vendor Provided' },
  { id: 2, name: 'Publisher Provided' },
  { id: 3, name: 'Exchange Provided' },
]

// The type whose item must carry a non-blank `multiplier_vendor` in the same write
// (`placement.dooh.multiplier.vendor.required`).
export const VENDOR_MEASURED_SOURCE_TYPE_ID = 1

// `multiplier_vendor` may be at most 255 characters counted on the *raw* value: `@Size` on
// `PlacementDoohDto.multiplierVendor`, then `vendor.length() > 255` in
// `PlacementDoohValidatorImpl.validateMultiplierVendor`; only the bare-domain check trims. So
// unlike `playerNameTooLong` this check does not trim.
export const MAX_MULTIPLIER_VENDOR_LENGTH = 255

// The source-type select's `{ value, label }` options, values as strings ('0'-'3'). A blank `—`
// option leads only when the *stored* id is blank (the create form, or a screen that never had a
// type); once a type is stored upstream cannot clear it, so a blank would look like a clear while
// actually keeping the type. Stored `0` (Unknown) is a set type.
export function multiplierSourceTypeOptions(storedId) {
  const options = MULTIPLIER_SOURCE_TYPES.map(({ id, name }) => ({ value: String(id), label: name }))
  return isEmptyValue(storedId) ? [{ value: '', label: '—' }, ...options] : options
}

// The display name of a screen's source type: the table's name for its id; `null` when no type is
// set. The id is the source of truth, so the view stays right even when it shows a submitted row
// whose stored `multiplier_source_type_name` is stale. No other id can be stored (see above), so
// there is no fallback.
export function multiplierSourceTypeLabel(screen) {
  const id = screen?.multiplier_source_type_id
  if (isEmptyValue(id)) return null
  return MULTIPLIER_SOURCE_TYPES.find(t => String(t.id) === String(id))?.name ?? null
}

// Whether the form's type requires a vendor. Form values are strings from the select ('1') or
// numbers from a stored row (1), hence the string compare — never `Number(v)`, which would turn a
// blank ('' → 0) into Unknown.
export function multiplierVendorRequired(values) {
  return String(values?.multiplier_source_type_id ?? '') === String(VENDOR_MEASURED_SOURCE_TYPE_ID)
}

// Untrimmed, like `player_id` / `street` in `outOfRangeFields`; inclusive at the limit.
export function multiplierVendorTooLong(values) {
  return String(values?.multiplier_vendor ?? '').length > MAX_MULTIPLIER_VENDOR_LENGTH
}

// Splits a selection into the rows the soft delete can carry and the rows it cannot. A row in
// `blocked` has to be unticked (or repaired through the edit dialog); the permanent delete is not
// an escape hatch for it, because that purges the whole ticked selection rather than the blocked
// rows alone. `missing` names the offending fields whatever the rule was — absent, blank, half a
// cpm/currency pair or out of range — since the user's move is the same for all of them.
export function partitionSoftDeletable(rows) {
  const deletable = []
  const blocked = []
  for (const row of rows) {
    const missing = [...missingRequiredFields(row), ...missingCurrencyPair(row), ...outOfRangeFields(row)]
    if (missing.length === 0) deletable.push(row)
    else blocked.push({ row, missing })
  }
  return { deletable, blocked }
}

// The two keys upstream fills in from the path itself, so an update body must never carry
// them. `ApiPlacementDoohSettingsServiceImpl.updateAll` does
// `item.setPlacementId(placementId); item.setPublisherId(actualPublisherId)` before it
// converts, `applyDtoFields` never writes the entity's publisher association on the update
// path, `validateAll` falls back to the path's placement id when the key is absent, and the
// JSON schema marks both `required: false`. Dropping them is therefore lossless.
//
// Sending them is not. `PlacementDoohValidatorImpl.validate` compares any *non-null* value
// against the path's owner, and `placement_dooh.publisher_id` is nullable in production (the
// upstream notes record drifted rows and dangling placements as known to exist), where our
// proxy decodes a NULL int64 into `0`. `"publisher_id": 0` is neither null nor '', so it
// would survive the filter below and raise `placement.dooh.publisher.id.mismatch` — killing
// the whole all-or-nothing batch on precisely the rows a delete exists to clear. A merely
// drifted, non-null value fails the same way. `placement_id` has the identical shape.
//
// Module-private: it is one part of `NON_WRITTEN_KEYS`, the rule the write bodies apply and the
// tests exercise.
const PATH_OWNED_KEYS = ['publisher_id', 'placement_id']

// Every key no write body ever carries — neither the soft delete's nor the edit dialog's Save.
// Each is lossless to omit:
//   - `PATH_OWNED_KEYS`: filled in from the path, as above.
//   - `placement_name` (SSP-1162), `multiplier_source_type_name` (SSP-1161): read-only, and
//     ignored in request bodies anyway.
export const NON_WRITTEN_KEYS = [
  ...PATH_OWNED_KEYS,
  'placement_name',
  'multiplier_source_type_name',
]

// The multiplier pair (SSP-1161): writable, and *kept when omitted* — upstream leaves the stored
// values alone when an item does not carry them. The edit dialog's Save writes it (the form edits
// both fields); only `softDeleteBody` leaves it out.
//
// Echoing the pair back in a soft delete is not merely redundant but harmful. Upstream requires a
// non-blank `multiplier_vendor` *in the same item* whenever it carries
// `multiplier_source_type_id: 1`, and does not consult the stored row for it
// (`placement.dooh.multiplier.vendor.required`). Its own docs record the accepted gap that lets a
// screen be stored as type 1 with no vendor (dooh-settings-api-docs.md, Validation Rules, the
// "Known gap (accepted)" note). Copying such a row's stored pair into the PUT would fail it — killing
// the whole all-or-nothing soft-delete batch — and a delete never needs to change the multiplier.
//
// Module-private: the tests exercise it through `softDeleteBody` and `saveRow`.
const MULTIPLIER_KEYS = ['multiplier_source_type_id', 'multiplier_vendor']

// The "empty" test of the write filters in `softDeleteBody`, `saveRow` and `createRow`.
// Deliberately NOT `isBlank`: trimming would turn stored whitespace in a nullable, non-required
// column into a NULL write, which is the very loss these filters avoid.
const isEmptyValue = v => v == null || v === ''

// Body for the soft delete: the selected rows, flipped to `status: 'deleted'`.
//
// Keys whose value is null or '' are dropped, exactly as the edit dialog's save does,
// and for the same reason: upstream's PUT is a full overwrite — `applyScreenFields` writes
// every column it is handed unconditionally (and `updateAll` writes `player_id` and
// `device_id` beside it), so an absent key becomes NULL while an empty-string key becomes
// ''. The *nullable* string columns upstream writes — device_id, screen_img_url, zip, street,
// street_number, currency_code, player_name (SSP-1213) and state_code (SSP-1202) — are plain
// non-omitempty Go strings in `PlacementDoohItem`, so an upstream NULL already reaches us as "".
// Copying a row whole would therefore rewrite each such NULL column as '' on every soft delete,
// across up to 1000 rows, each landing in that row's UPDATE history diff. Dropping empty keys is
// the round-trip-faithful option. (`region` is a plain string too, but since SSP-1202 upstream
// derives it from `state_code` and ignores it in a request body, so what is sent for it is moot.)
//
// `player_name` is full-replace, so a stored name has to be carried back or the PUT clears it —
// which this filter does, since only a blank one is dropped. A legacy row's absent `state_code`
// arrives as "" and would be dropped, but such a row never gets this far:
// `partitionSoftDeletable` blocks it as missing a required field.
//
// Every nullable *numeric* column is a pointer in `PlacementDoohItem` and arrives as null,
// so the same rule covers them: lat, lon, resolution_width, resolution_height,
// venue_type_id, width, height, min_duration, max_duration, avg_weekly_audience and cpm.
// Numeric zero survives on purpose — lat: 0 / lon: 0 is a real coordinate and width: 0 is
// storable — so the test is `!= null && !== ''`, never truthiness.
//
// `NON_WRITTEN_KEYS` and `MULTIPLIER_KEYS` are dropped whatever they hold, for the reasons given
// above them.
//
// This shapes the body only; whether a row *can* be sent is `partitionSoftDeletable`.
//
// Never mutates its input — the caller's rows are the dialog's live selection snapshot.
export function softDeleteBody(screens) {
  const rows = screens.map(screen => {
    const row = Object.fromEntries(
      Object.entries(screen).filter(([k, v]) =>
        !NON_WRITTEN_KEYS.includes(k) && !MULTIPLIER_KEYS.includes(k) && !isEmptyValue(v)
      )
    )
    row.status = DELETED_STATUS
    return row
  })
  return { dooh_settings: rows }
}

// The row the edit dialog's Save sends (one element of `dooh_settings`), from the coerced form
// values and the stored row the dialog opened on. `NON_WRITTEN_KEYS` are left out whatever they
// hold, for the same reasons as in `softDeleteBody`. Unlike the soft delete, a blank value is kept
// when it *replaced* a stored one: that is the user clearing a field, and since the PUT is a full
// overwrite, sending the blank (or omitting it) is how the column gets cleared — keeping it makes
// the intent explicit. A blank that was blank already is dropped, as in `softDeleteBody`, so
// opening and saving a screen does not rewrite its NULL columns as ''.
//
// Unlike the soft delete, the multiplier pair (`MULTIPLIER_KEYS`) is written here, through the
// same blank rule: a vendor the user cleared goes as `""`, which clears it upstream; a type that
// is blank and was blank when stored is never sent, so no default is applied (and the form offers
// no blank option once a type is stored, since upstream cannot clear one). A stored type-1 row
// with no vendor would therefore send `multiplier_source_type_id: 1` without a vendor and fail on
// `placement.dooh.multiplier.vendor.required`; `screenFormErrors` stops it before the PUT.
export function saveRow(updated, stored) {
  return Object.fromEntries(
    Object.entries(updated).filter(([k, v]) =>
      !NON_WRITTEN_KEYS.includes(k) && (!isEmptyValue(v) || !isEmptyValue(stored?.[k]))
    )
  )
}

// The form's values as the write bodies need them: the select and the inputs hand over strings,
// so the int and float columns are parsed, and a blank or unparsable one becomes `null`. Parsed,
// never `Number(x) || null`: `'0'` is Unknown for `multiplier_source_type_id` (and a real zero for
// lat/lon/width), so it must become `0`, not `null`. Never mutates its input.
const INT_FIELDS = ['publisher_id', 'placement_id', 'resolution_width', 'resolution_height', 'venue_type_id', 'width', 'height', 'min_duration', 'max_duration', 'multiplier_source_type_id']
const FLOAT_FIELDS = ['lat', 'lon', 'avg_weekly_audience', 'cpm']

export function coerceTypes(vals) {
  const out = { ...vals }
  for (const f of INT_FIELDS) {
    if (out[f] === '' || out[f] == null) { out[f] = null; continue }
    const n = parseInt(out[f], 10)
    out[f] = isNaN(n) ? null : n
  }
  for (const f of FLOAT_FIELDS) {
    if (out[f] === '' || out[f] == null) { out[f] = null; continue }
    const n = parseFloat(out[f])
    out[f] = isNaN(n) ? null : n
  }
  return out
}

// The row the create dialog's POST sends (one element of `dooh_settings`): the form values minus
// every blank one, *then* coerced. The order matters: `coerceTypes` writes `null` back for every
// absent int or float field, so an unset `multiplier_source_type_id` reaches the POST as `null`,
// which upstream treats as absent and so stores no type (there is no default).
export function createRow(values) {
  return coerceTypes(Object.fromEntries(Object.entries(values).filter(([, v]) => !isEmptyValue(v))))
}

// The edit/create form's field errors: `true` for a missing required field, `'range'` for an
// out-of-range one, and `'format'` / `'mismatch'` for a bad `state_code`. `requiredFields` is the
// form's own required set (it includes the cpm/currency pair, which the soft delete does not).
//
// Required is trimmed, not a bare `=== ''`: player_id, venue_type_tax, country_code, city and
// allowed_content are `@NotBlank` upstream, so a whitespace-only value is rejected by `@Valid` — a
// 400 reported on the bare property name, naming no screen. `outOfRangeFields` is the same rule set
// the bulk soft delete pre-checks, for the same reason. `player_name` is form-only — see
// `playerNameTooLong`. The two state checks mirror upstream's `validateStateCode` order: a
// malformed code is `placement.dooh.state.code.invalid` whatever the country, and only a
// well-formed one is compared with a non-blank country (`...state.code.country.mismatch`, which
// upstream also skips for a blank country_code — that is its own required-field gap).
//
// The vendor-required check mirrors `placement.dooh.multiplier.vendor.required`: type 1 needs a
// non-blank vendor in the same item, whatever is stored. It is also what stops a screen stored as
// type 1 with no vendor (an upstream gap) before the PUT, since `saveRow` sends its type 1 alone.
// The vendor length is checked second so it wins over `true` for a whitespace-only value over
// the limit, which upstream's untrimmed `@Size` rejects too.
export function screenFormErrors(values, requiredFields) {
  const errors = {}
  for (const field of requiredFields) {
    if (isBlank(values[field])) errors[field] = true
  }
  for (const field of outOfRangeFields(values)) errors[field] = 'range'
  if (playerNameTooLong(values)) errors.player_name = 'range'
  if (multiplierVendorRequired(values) && isBlank(values.multiplier_vendor)) errors.multiplier_vendor = true
  if (multiplierVendorTooLong(values)) errors.multiplier_vendor = 'range'
  if (!isBlank(values.state_code)) {
    if (!isStateCodeWellFormed(values.state_code)) errors.state_code = 'format'
    else if (!isBlank(values.country_code) && !stateMatchesCountry(values.state_code, values.country_code)) {
      errors.state_code = 'mismatch'
    }
  }
  return errors
}

// The sentence(s) shown above the form for `screenFormErrors`' result. Missing, out-of-range and
// bad-state errors read differently to a user, so the message names which happened, and the
// bounds are quoted from the constants above rather than from a copy.
export function validationMessage(errors) {
  const parts = []
  if (Object.values(errors).some(reason => reason === true)) parts.push('Please fill in all required fields (marked with *).')
  if (errors.state_code === 'format') parts.push('State code must be an ISO 3166-2 code: the two-letter country code, a dash and one to three letters or digits (e.g. NL-NH).')
  if (errors.state_code === 'mismatch') parts.push('State code must belong to the selected country (its first two letters must equal the country code).')
  const outOfRange = Object.keys(errors).filter(field => errors[field] === 'range')
  if (outOfRange.length > 0) parts.push(`Out of range: ${outOfRange.join(', ')} — latitude within ±${LAT_BOUNDS[1]}, longitude within ±${LON_BOUNDS[1]}, player id at most ${MAX_PLAYER_ID_LENGTH} characters, street at most ${MAX_STREET_LENGTH} characters, street number at most ${MAX_STREET_NUMBER_LENGTH} characters, CPM at least ${MIN_CPM}, avg weekly audience between ${AVG_WEEKLY_AUDIENCE_BOUNDS[0].toLocaleString('en-US')} and ${AVG_WEEKLY_AUDIENCE_BOUNDS[1].toLocaleString('en-US')}, player name at most ${MAX_PLAYER_NAME_LENGTH} characters, multiplier vendor at most ${MAX_MULTIPLIER_VENDOR_LENGTH} characters.`)
  return parts.join(' ')
}

// The Screens CSV export's columns, in order: the stored row's fields as the grid and the view
// modal read them, with placement_name after placement_id, player_name after player_id,
// state_code after country_code and the multiplier fields at the end.
export const SCREEN_CSV_COLUMNS = [
  'id', 'publisher_id', 'placement_id', 'placement_name', 'player_id', 'player_name', 'status',
  'device_id', 'screen_img_url', 'orientation', 'resolution_width', 'resolution_height',
  'venue_type_id', 'venue_type_tax', 'lat', 'lon', 'country_code', 'state_code', 'region', 'city',
  'zip', 'street', 'street_number', 'width', 'height', 'min_duration', 'max_duration',
  'avg_weekly_audience', 'cpm', 'currency_code', 'allowed_content',
  'multiplier_source_type_id', 'multiplier_source_type_name', 'multiplier_vendor',
]

// The one place the two delete modes diverge, lifted out of the dialog so the branch is
// testable: the soft delete is a PUT carrying the checked rows, the permanent one a DELETE
// carrying only their ids. `rows` is always the *checked* subset — passing the full listing
// would soft-delete rows the user never ticked while `onDeleted` reported only the ticked
// ones, and the refetch would hide it.
export function deleteRequest({ rows, hardDelete, publisherId, placementId }) {
  const path = `/publishers/${publisherId}/placements/${placementId}/dooh-settings`
  if (hardDelete) {
    return { path: `${path}?ids=${rows.map(row => row.id).join(',')}`, options: { method: 'DELETE' } }
  }
  return { path, options: { method: 'PUT', body: JSON.stringify(softDeleteBody(rows)) } }
}
