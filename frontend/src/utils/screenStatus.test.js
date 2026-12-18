import { describe, it, expect } from 'vitest'
import {
  SCREEN_STATUS_OPTIONS,
  DEFAULT_SCREEN_STATUS_FILTER,
  SOFT_DELETE_REQUIRED_FIELDS,
  screensQuery,
  screenStatusBadge,
  softDeleteBody,
  missingRequiredFields,
  partitionSoftDeletable,
  deleteRequest,
  missingCurrencyPair,
  outOfRangeFields,
  playerNameTooLong,
  NON_WRITTEN_KEYS,
  MIN_CPM,
  AVG_WEEKLY_AUDIENCE_BOUNDS,
  MAX_PLAYER_NAME_LENGTH,
  MAX_MULTIPLIER_VENDOR_LENGTH,
  multiplierSourceTypeOptions,
  multiplierSourceTypeLabel,
  multiplierVendorRequired,
  multiplierVendorTooLong,
  DELETED_STATUS,
  saveRow,
  createRow,
  coerceTypes,
  screenFormErrors,
  validationMessage,
  SCREEN_CSV_COLUMNS,
} from './screenStatus.js'

// Modelled on a real PlacementDoohItem payload: the nullable plain Go strings arrive as ""
// when upstream holds NULL, every nullable numeric arrives as null, and lat/lon/width are
// genuine zeroes that must survive the filter. The multiplier fields are in the shape a
// never-typed screen reads back in: no type (null), no vendor and no type name ("").
function fixtureScreen(overrides = {}) {
  return {
    id: 4711,
    publisher_id: 12,
    placement_id: 34,
    player_id: 'test-player-042',
    status: 'active',
    device_id: '',
    screen_img_url: '',
    orientation: 'landscape',
    resolution_width: 1920,
    resolution_height: 1080,
    venue_type_id: 101,
    venue_type_tax: 'openooh_v1_1',
    lat: 0,
    lon: 0,
    country_code: 'NL',
    state_code: 'NL-NH',
    region: '',
    city: 'Amsterdam',
    zip: '',
    street: '',
    street_number: '',
    width: 0,
    height: null,
    min_duration: null,
    max_duration: null,
    avg_weekly_audience: null,
    cpm: null,
    currency_code: '',
    allowed_content: 'all',
    multiplier_source_type_id: null,
    multiplier_source_type_name: '',
    multiplier_vendor: '',
    ...overrides,
  }
}

describe('SCREEN_STATUS_OPTIONS', () => {
  it('is the four-option table the Screens filter renders, All first', () => {
    expect(SCREEN_STATUS_OPTIONS).toEqual([
      { value: '', label: 'All' },
      { value: 'active', label: 'Active only' },
      { value: 'inactive', label: 'Inactive only' },
      { value: 'deleted', label: 'Deleted only' },
    ])
  })

  it('has exactly one empty value — the absent-parameter "All"', () => {
    expect(SCREEN_STATUS_OPTIONS.filter(o => o.value === '')).toHaveLength(1)
  })

  it('lands on an option the table actually offers', () => {
    expect(SCREEN_STATUS_OPTIONS.map(o => o.value)).toContain(DEFAULT_SCREEN_STATUS_FILTER)
    expect(DEFAULT_SCREEN_STATUS_FILTER).toBe('active')
  })
})

describe('screensQuery', () => {
  const base = { page: 2, limit: 20 }

  it('always carries page and limit', () => {
    expect(screensQuery({ ...base, search: '', status: '' })).toBe('?page=2&limit=20')
  })

  it('omits status entirely for "All" — an empty &status= is a 400 upstream', () => {
    const query = screensQuery({ ...base, search: 'Amsterdam', status: '' })
    expect(query).not.toContain('status')
    expect(query).toBe('?page=2&limit=20&search=Amsterdam')
  })

  it('appends each concrete status token', () => {
    for (const status of ['active', 'inactive', 'deleted']) {
      expect(screensQuery({ ...base, search: '', status })).toBe(`?page=2&limit=20&status=${status}`)
    }
  })

  it('encodes the search term', () => {
    expect(screensQuery({ ...base, search: 'a&b c', status: 'active' }))
      .toBe('?page=2&limit=20&search=a%26b%20c&status=active')
  })

  it('omits an empty search', () => {
    expect(screensQuery({ ...base, search: '', status: 'active' })).toBe('?page=2&limit=20&status=active')
  })

  it('omits state_code when stateCode is absent or empty', () => {
    expect(screensQuery({ ...base, search: '', status: 'active' })).not.toContain('state_code')
    expect(screensQuery({ ...base, search: '', status: 'active', stateCode: '' })).toBe('?page=2&limit=20&status=active')
    expect(screensQuery({ ...base, search: '', status: 'active', stateCode: null })).toBe('?page=2&limit=20&status=active')
  })

  it('ignores a whitespace-only stateCode', () => {
    expect(screensQuery({ ...base, search: '', status: '', stateCode: '   ' })).toBe('?page=2&limit=20')
  })

  it('appends a trimmed state_code', () => {
    expect(screensQuery({ ...base, search: '', status: '', stateCode: '  NL-NH ' }))
      .toBe('?page=2&limit=20&state_code=NL-NH')
  })

  it('encodes the state code', () => {
    expect(screensQuery({ ...base, search: '', status: '', stateCode: 'NL NH&x' }))
      .toBe('?page=2&limit=20&state_code=NL%20NH%26x')
  })

  it('combines state_code with search and status', () => {
    expect(screensQuery({ ...base, search: 'Amsterdam', status: 'deleted', stateCode: 'nl-nh' }))
      .toBe('?page=2&limit=20&search=Amsterdam&status=deleted&state_code=nl-nh')
  })
})

describe('screenStatusBadge', () => {
  it('renders active in green', () => {
    expect(screenStatusBadge('active')).toEqual({ label: 'Active', background: '#dcfce7', color: '#15803d' })
  })

  it('renders deleted in rose', () => {
    expect(screenStatusBadge('deleted')).toEqual({ label: 'Deleted', background: '#ffe4e6', color: '#9f1239' })
  })

  it('renders inactive, null, undefined and an unknown status as grey Inactive', () => {
    const inactive = { label: 'Inactive', background: '#f3f4f6', color: '#6b7280' }
    expect(screenStatusBadge('inactive')).toEqual(inactive)
    expect(screenStatusBadge(null)).toEqual(inactive)
    expect(screenStatusBadge(undefined)).toEqual(inactive)
    expect(screenStatusBadge('something-else')).toEqual(inactive)
  })
})

describe('softDeleteBody', () => {
  it('flips every row to deleted', () => {
    const body = softDeleteBody([fixtureScreen(), fixtureScreen({ id: 4712, status: 'inactive' })])
    expect(body.dooh_settings.map(r => r.status)).toEqual(['deleted', 'deleted'])
  })

  it('keeps id, player_id and numeric zeroes', () => {
    const [row] = softDeleteBody([fixtureScreen()]).dooh_settings
    expect(row.id).toBe(4711)
    expect(row.player_id).toBe('test-player-042')
    expect(row.lat).toBe(0)
    expect(row.lon).toBe(0)
    expect(row.width).toBe(0)
  })

  it('drops the empty strings our proxy sends for NULL columns, and null pointers', () => {
    const [row] = softDeleteBody([fixtureScreen()]).dooh_settings
    for (const key of ['device_id', 'screen_img_url', 'region', 'zip', 'street', 'street_number', 'currency_code']) {
      expect(row).not.toHaveProperty(key)
    }
    expect(row).not.toHaveProperty('cpm')
    expect(row).not.toHaveProperty('height')
  })

  it('drops a NULL required column too — such a row is blocked before it is ever sent', () => {
    const [row] = softDeleteBody([fixtureScreen({ lat: null, country_code: '' })]).dooh_settings
    expect(row).not.toHaveProperty('lat')
    expect(row).not.toHaveProperty('country_code')
    // and that is exactly why partitionSoftDeletable has to stop the row first
    expect(missingRequiredFields(fixtureScreen({ lat: null, country_code: '' }))).toEqual(['lat', 'country_code'])
  })

  it('never sends publisher_id or placement_id — upstream sets both from the path', () => {
    // a NULL publisher_id reaches us as 0 through the Go int64, which is neither null nor ''
    const rows = softDeleteBody([fixtureScreen(), fixtureScreen({ id: 4712, publisher_id: 0, placement_id: 0 })]).dooh_settings
    for (const row of rows) {
      expect(row).not.toHaveProperty('publisher_id')
      expect(row).not.toHaveProperty('placement_id')
    }
    // the rest of the row is untouched by the drop
    expect(rows[0].id).toBe(4711)
    expect(rows[0].player_id).toBe('test-player-042')
  })

  it('drops an empty street pair and keeps a legacy street that has no number', () => {
    const [empty, legacy] = softDeleteBody([
      fixtureScreen(),
      fixtureScreen({ id: 4712, street: 'Damrak 1-5, 1012 LG Amsterdam' }),
    ]).dooh_settings
    expect(empty).not.toHaveProperty('street')
    expect(empty).not.toHaveProperty('street_number')
    expect(legacy.street).toBe('Damrak 1-5, 1012 LG Amsterdam')
    expect(legacy).not.toHaveProperty('street_number')
  })

  it('keeps a set value in a field that is usually empty', () => {
    const [row] = softDeleteBody([fixtureScreen({ region: 'NH', cpm: 1.5, currency_code: 'EUR' })]).dooh_settings
    expect(row.region).toBe('NH')
    expect(row.cpm).toBe(1.5)
    expect(row.currency_code).toBe('EUR')
  })

  it('keeps player_name and state_code — player_name is full-replace, state_code required', () => {
    const [row] = softDeleteBody([fixtureScreen({ player_name: 'Lobby screen' })]).dooh_settings
    expect(row.player_name).toBe('Lobby screen')
    expect(row.state_code).toBe('NL-NH')
  })

  it('never sends the multiplier pair or the read-only names — even for a stored type 1 with no vendor', () => {
    // the accepted upstream gap: echoing this pair back would fail with multiplier.vendor.required
    const screen = fixtureScreen({
      placement_name: 'Amsterdam DOOH',
      multiplier_source_type_id: 1,
      multiplier_source_type_name: 'Measurement Vendor Provided',
      multiplier_vendor: '',
    })
    const [row] = softDeleteBody([screen]).dooh_settings
    for (const key of ['multiplier_source_type_id', 'multiplier_vendor', 'placement_name', 'multiplier_source_type_name']) {
      expect(row).not.toHaveProperty(key)
    }
    // a set vendor is left out just the same — upstream keeps the stored pair when it is omitted
    const [withVendor] = softDeleteBody([{ ...screen, multiplier_vendor: 'vistarmedia.com' }]).dooh_settings
    expect(withVendor).not.toHaveProperty('multiplier_vendor')
    expect(withVendor).not.toHaveProperty('multiplier_source_type_id')
  })

  it('does not mutate its input', () => {
    const screen = fixtureScreen()
    const before = JSON.stringify(screen)
    softDeleteBody([screen])
    expect(JSON.stringify(screen)).toBe(before)
    expect(screen.status).toBe('active')
  })

  it('returns an empty batch for an empty selection', () => {
    expect(softDeleteBody([])).toEqual({ dooh_settings: [] })
  })
})

describe('missingRequiredFields', () => {
  it('reports nothing for a complete row', () => {
    expect(missingRequiredFields(fixtureScreen())).toEqual([])
  })

  it('treats a numeric zero as supplied — lat 0 is a real coordinate', () => {
    expect(missingRequiredFields(fixtureScreen({ lat: 0, lon: 0 }))).toEqual([])
  })

  it('reports a NULL numeric column, which the proxy now sends as null', () => {
    expect(missingRequiredFields(fixtureScreen({ lat: null, venue_type_id: null })))
      .toEqual(['venue_type_id', 'lat'])
  })

  it('reports the empty string our proxy sends for a NULL required string column', () => {
    expect(missingRequiredFields(fixtureScreen({ country_code: '', city: '', allowed_content: '', venue_type_tax: '' })))
      .toEqual(['venue_type_tax', 'country_code', 'city', 'allowed_content'])
  })

  it('reports a whitespace-only value in a @NotBlank field', () => {
    expect(missingRequiredFields(fixtureScreen({ city: '   ', venue_type_tax: '\t', player_id: ' ' })))
      .toEqual(['player_id', 'venue_type_tax', 'city'])
  })

  it('covers exactly the eleven fields upstream requires — state_code since SSP-1202', () => {
    expect(SOFT_DELETE_REQUIRED_FIELDS).toEqual([
      'player_id', 'resolution_width', 'resolution_height', 'venue_type_id', 'venue_type_tax',
      'lat', 'lon', 'country_code', 'state_code', 'city', 'allowed_content',
    ])
  })

  it('reports a legacy row without state_code — absent, or the "" our proxy sends for it', () => {
    expect(missingRequiredFields(fixtureScreen({ state_code: '' }))).toEqual(['state_code'])
    expect(missingRequiredFields(fixtureScreen({ state_code: undefined }))).toEqual(['state_code'])
    expect(missingRequiredFields(fixtureScreen({ state_code: '  ' }))).toEqual(['state_code'])
  })
})

describe('partitionSoftDeletable', () => {
  it('keeps complete rows and blocks incomplete ones, with what each is missing', () => {
    const good = fixtureScreen()
    const bad = fixtureScreen({ id: 4712, city: '' })
    const { deletable, blocked } = partitionSoftDeletable([good, bad])
    expect(deletable).toEqual([good])
    expect(blocked).toEqual([{ row: bad, missing: ['city'] }])
  })

  it('blocks nothing when every row is complete', () => {
    const { deletable, blocked } = partitionSoftDeletable([fixtureScreen(), fixtureScreen({ id: 4712 })])
    expect(deletable).toHaveLength(2)
    expect(blocked).toEqual([])
  })

  it('blocks a whitespace-only required field, which @NotBlank rejects with an unattributable 400', () => {
    const bad = fixtureScreen({ id: 4713, allowed_content: '  ' })
    expect(partitionSoftDeletable([bad]).blocked).toEqual([{ row: bad, missing: ['allowed_content'] }])
  })

  it('blocks either half of the cpm/currency_code pair, naming the absent one', () => {
    const noCurrency = fixtureScreen({ id: 4714, cpm: 2.5 })
    const noCpm = fixtureScreen({ id: 4715, currency_code: 'EUR' })
    expect(partitionSoftDeletable([noCurrency]).blocked).toEqual([{ row: noCurrency, missing: ['currency_code'] }])
    expect(partitionSoftDeletable([noCpm]).blocked).toEqual([{ row: noCpm, missing: ['cpm'] }])
  })

  it('allows both halves set and both halves absent', () => {
    const both = fixtureScreen({ id: 4716, cpm: 2.5, currency_code: 'EUR' })
    const neither = fixtureScreen({ id: 4717 })
    expect(partitionSoftDeletable([both, neither]).blocked).toEqual([])
  })

  // The bean-validation bounds on PlacementDoohDto fail exactly like @NotNull/@NotBlank: at
  // @Valid time, as a 400 on the bare property name, naming no screen, that takes the whole
  // batch with it.
  it('blocks a lat outside the WGS84 bounds, naming lat', () => {
    const tooHigh = fixtureScreen({ id: 4718, lat: 90.5 })
    const tooLow = fixtureScreen({ id: 4719, lat: -91 })
    expect(partitionSoftDeletable([tooHigh]).blocked).toEqual([{ row: tooHigh, missing: ['lat'] }])
    expect(partitionSoftDeletable([tooLow]).blocked).toEqual([{ row: tooLow, missing: ['lat'] }])
  })

  it('blocks a lon outside the WGS84 bounds, naming lon', () => {
    const bad = fixtureScreen({ id: 4720, lon: 180.1 })
    expect(partitionSoftDeletable([bad]).blocked).toEqual([{ row: bad, missing: ['lon'] }])
  })

  it('blocks a player_id longer than @Size(max = 255)', () => {
    const bad = fixtureScreen({ id: 4721, player_id: 'p'.repeat(256) })
    expect(partitionSoftDeletable([bad]).blocked).toEqual([{ row: bad, missing: ['player_id'] }])
  })

  it('blocks a cpm below @DecimalMin(MIN_CPM) — zero and negative included (SSP-1177)', () => {
    for (const cpm of [-0.01, 0, 0.009]) {
      const bad = fixtureScreen({ id: 4722, cpm, currency_code: 'EUR' })
      expect(partitionSoftDeletable([bad]).blocked).toEqual([{ row: bad, missing: ['cpm'] }])
    }
  })

  it('blocks a row without state_code, and lets the same row through once it has one', () => {
    const legacy = fixtureScreen({ id: 4727, state_code: '' })
    const repaired = fixtureScreen({ id: 4727, state_code: 'NL-NH' })
    expect(partitionSoftDeletable([legacy]).blocked).toEqual([{ row: legacy, missing: ['state_code'] }])
    expect(partitionSoftDeletable([repaired])).toEqual({ deletable: [repaired], blocked: [] })
  })

  it('blocks an avg_weekly_audience outside 0..30,000,000 (SSP-1177)', () => {
    for (const avg_weekly_audience of [-1, 30_000_001]) {
      const bad = fixtureScreen({ id: 4728, avg_weekly_audience })
      expect(partitionSoftDeletable([bad]).blocked).toEqual([{ row: bad, missing: ['avg_weekly_audience'] }])
    }
  })

  it('blocks a street or street_number longer than its @Size, naming the field', () => {
    const longStreet = fixtureScreen({ id: 4725, street: 's'.repeat(1025) })
    const longNumber = fixtureScreen({ id: 4726, street: 'Damrak', street_number: '1'.repeat(33) })
    expect(partitionSoftDeletable([longStreet]).blocked).toEqual([{ row: longStreet, missing: ['street'] }])
    expect(partitionSoftDeletable([longNumber]).blocked).toEqual([{ row: longNumber, missing: ['street_number'] }])
  })

  it('allows values at and inside the bounds — both @DecimalMin and @DecimalMax are inclusive', () => {
    const edges = fixtureScreen({ id: 4723, lat: 90, lon: -180, cpm: 0.01, currency_code: 'EUR', avg_weekly_audience: 0 })
    const inside = fixtureScreen({ id: 4724, lat: 52.37, lon: 4.89, player_id: 'p'.repeat(255) })
    expect(partitionSoftDeletable([edges, inside]).blocked).toEqual([])
  })
})

describe('deleteRequest', () => {
  const rows = [fixtureScreen(), fixtureScreen({ id: 4712, player_id: 'test-player-043' })]
  const ctx = { publisherId: 42, placementId: 101 }

  it('sends the checked rows as a soft-delete PUT body, not the ids', () => {
    const { path, options } = deleteRequest({ rows, hardDelete: false, ...ctx })
    expect(path).toBe('/publishers/42/placements/101/dooh-settings')
    expect(options.method).toBe('PUT')
    const body = JSON.parse(options.body)
    expect(body.dooh_settings.map(r => r.id)).toEqual([4711, 4712])
    expect(body.dooh_settings.map(r => r.status)).toEqual(['deleted', 'deleted'])
  })

  it('builds the body from the rows it is handed and nothing else', () => {
    const { options } = deleteRequest({ rows: [rows[1]], hardDelete: false, ...ctx })
    expect(JSON.parse(options.body).dooh_settings.map(r => r.id)).toEqual([4712])
  })

  it('sends only the ids as a hard-delete DELETE selector, with no body', () => {
    const { path, options } = deleteRequest({ rows, hardDelete: true, ...ctx })
    expect(path).toBe('/publishers/42/placements/101/dooh-settings?ids=4711,4712')
    expect(options.method).toBe('DELETE')
    expect(options.body).toBeUndefined()
  })
})

describe('missingCurrencyPair', () => {
  it('reports nothing when both halves are set or both are absent', () => {
    expect(missingCurrencyPair(fixtureScreen({ cpm: 2.5, currency_code: 'EUR' }))).toEqual([])
    expect(missingCurrencyPair(fixtureScreen({ cpm: null, currency_code: '' }))).toEqual([])
  })

  it('names the absent half in either direction', () => {
    expect(missingCurrencyPair(fixtureScreen({ cpm: 2.5, currency_code: '' }))).toEqual(['currency_code'])
    expect(missingCurrencyPair(fixtureScreen({ cpm: null, currency_code: 'EUR' }))).toEqual(['cpm'])
  })

  it('treats a whitespace-only currency_code as absent', () => {
    expect(missingCurrencyPair(fixtureScreen({ cpm: 2.5, currency_code: '   ' }))).toEqual(['currency_code'])
  })

  // the edit form calls it too, with the strings its inputs hold
  it('counts cpm 0 as set, never by truthiness', () => {
    expect(missingCurrencyPair({ cpm: 0, currency_code: '' })).toEqual(['currency_code'])
  })

  it('accepts the form shapes: both empty strings, and the create default', () => {
    expect(missingCurrencyPair({ cpm: '', currency_code: '' })).toEqual([])
    expect(missingCurrencyPair({ cpm: 1, currency_code: 'USD' })).toEqual([])
  })
})

// Exported in its own right because the single-screen edit dialog runs it too: the same seven
// bean-validation bounds fail the same unattributable way on a one-row PUT.
describe('outOfRangeFields', () => {
  it('reports nothing for a row inside every bound', () => {
    expect(outOfRangeFields(fixtureScreen())).toEqual([])
  })

  it('reports a lat or lon outside the WGS84 bounds', () => {
    expect(outOfRangeFields(fixtureScreen({ lat: 999 }))).toEqual(['lat'])
    expect(outOfRangeFields(fixtureScreen({ lon: -181 }))).toEqual(['lon'])
  })

  it('reports a player_id longer than @Size(max = 255)', () => {
    expect(outOfRangeFields(fixtureScreen({ player_id: 'x'.repeat(256) }))).toEqual(['player_id'])
    expect(outOfRangeFields(fixtureScreen({ player_id: 'x'.repeat(255) }))).toEqual([])
  })

  it('reports a cpm below 0.01 — zero now included — and accepts the inclusive floor (SSP-1177)', () => {
    expect(outOfRangeFields(fixtureScreen({ cpm: -0.01, currency_code: 'EUR' }))).toEqual(['cpm'])
    expect(outOfRangeFields(fixtureScreen({ cpm: 0, currency_code: 'EUR' }))).toEqual(['cpm'])
    expect(outOfRangeFields(fixtureScreen({ cpm: 0.009, currency_code: 'EUR' }))).toEqual(['cpm'])
    expect(outOfRangeFields(fixtureScreen({ cpm: 0.01, currency_code: 'EUR' }))).toEqual([])
    expect(outOfRangeFields(fixtureScreen({ cpm: '0.01', currency_code: 'EUR' }))).toEqual([])
  })

  it('reports a non-numeric cpm — NaN fails the bounds test', () => {
    expect(outOfRangeFields({ cpm: 'abc' })).toEqual(['cpm'])
  })

  it('accepts an avg_weekly_audience of 0 and 30,000,000 and rejects -1 and 30,000,001 (SSP-1177)', () => {
    expect(outOfRangeFields(fixtureScreen({ avg_weekly_audience: 0 }))).toEqual([])
    expect(outOfRangeFields(fixtureScreen({ avg_weekly_audience: 30_000_000 }))).toEqual([])
    expect(outOfRangeFields(fixtureScreen({ avg_weekly_audience: 1234.5 }))).toEqual([])
    expect(outOfRangeFields(fixtureScreen({ avg_weekly_audience: -1 }))).toEqual(['avg_weekly_audience'])
    expect(outOfRangeFields(fixtureScreen({ avg_weekly_audience: 30_000_001 }))).toEqual(['avg_weekly_audience'])
    expect(outOfRangeFields({ avg_weekly_audience: '30000001' })).toEqual(['avg_weekly_audience'])
    expect(outOfRangeFields({ avg_weekly_audience: 'abc' })).toEqual(['avg_weekly_audience'])
  })

  it('reports a street longer than @Size(max = 1024) and a street_number longer than @Size(max = 32)', () => {
    expect(outOfRangeFields(fixtureScreen({ street: 's'.repeat(1025) }))).toEqual(['street'])
    expect(outOfRangeFields(fixtureScreen({ street_number: '1'.repeat(33) }))).toEqual(['street_number'])
  })

  it('accepts a street of exactly 1024 and a street_number of exactly 32 — @Size is inclusive', () => {
    expect(outOfRangeFields(fixtureScreen({ street: 's'.repeat(1024), street_number: '1'.repeat(32) }))).toEqual([])
  })

  it('accepts an absent street and street_number — neither is required', () => {
    expect(outOfRangeFields(fixtureScreen({ street: undefined, street_number: undefined }))).toEqual([])
    expect(outOfRangeFields(fixtureScreen({ street: null, street_number: null }))).toEqual([])
  })

  it('accepts the exact bounds — @DecimalMin and @DecimalMax are inclusive', () => {
    expect(outOfRangeFields(fixtureScreen({ lat: 90, lon: 180 }))).toEqual([])
    expect(outOfRangeFields(fixtureScreen({ lat: -90, lon: -180 }))).toEqual([])
  })

  it('reads the strings the edit dialog holds, not just coerced numbers', () => {
    expect(outOfRangeFields({ lat: '999', lon: '0' })).toEqual(['lat'])
    expect(outOfRangeFields({ lat: '52.37', lon: '4.89' })).toEqual([])
  })

  it('reports every field it can, so the form can mark them all at once', () => {
    expect(outOfRangeFields({
      lat: 91, lon: 181, player_id: 'x'.repeat(256), cpm: -1, avg_weekly_audience: -1,
      street: 's'.repeat(1025), street_number: '1'.repeat(33),
    })).toEqual(['lat', 'lon', 'player_id', 'cpm', 'avg_weekly_audience', 'street', 'street_number'])
  })

  it('ignores an absent or blank value — that is missingRequiredFields\' call', () => {
    expect(outOfRangeFields({})).toEqual([])
    expect(outOfRangeFields({ lat: '', lon: null, cpm: '   ', avg_weekly_audience: '' })).toEqual([])
    expect(outOfRangeFields({ avg_weekly_audience: null })).toEqual([])
  })

  it('leaves player_name to playerNameTooLong — upstream reports that one indexed', () => {
    expect(outOfRangeFields(fixtureScreen({ player_name: 'n'.repeat(300) }))).toEqual([])
  })
})

// Form-only: upstream trims before measuring and reports a too-long name indexed.
describe('playerNameTooLong', () => {
  it('measures after trimming — 255 characters with surrounding spaces is fine', () => {
    expect(playerNameTooLong({ player_name: 'n'.repeat(255) })).toBe(false)
    expect(playerNameTooLong({ player_name: `  ${'n'.repeat(255)}\t ` })).toBe(false)
  })

  it('flags 256 characters', () => {
    expect(playerNameTooLong({ player_name: 'n'.repeat(256) })).toBe(true)
    expect(playerNameTooLong({ player_name: ` ${'n'.repeat(256)} ` })).toBe(true)
  })

  it('accepts a null, absent or blank name — stored as no name', () => {
    expect(playerNameTooLong({ player_name: null })).toBe(false)
    expect(playerNameTooLong({})).toBe(false)
    expect(playerNameTooLong(undefined)).toBe(false)
    expect(playerNameTooLong({ player_name: '   ' })).toBe(false)
  })
})

describe('multiplierSourceTypeOptions', () => {
  const typeOptions = [
    { value: '0', label: 'Unknown' },
    { value: '1', label: 'Measurement Vendor Provided' },
    { value: '2', label: 'Publisher Provided' },
    { value: '3', label: 'Exchange Provided' },
  ]

  it('leads with a blank option while nothing is stored — no default', () => {
    for (const stored of [null, undefined, '']) {
      expect(multiplierSourceTypeOptions(stored)).toEqual([{ value: '', label: '—' }, ...typeOptions])
    }
  })

  it('offers no blank once a type is stored, Unknown (0) included — upstream cannot clear it', () => {
    expect(multiplierSourceTypeOptions(0)).toEqual(typeOptions)
    expect(multiplierSourceTypeOptions(2)).toEqual(typeOptions)
  })
})

describe('multiplierSourceTypeLabel', () => {
  it('names each type by its id', () => {
    expect(multiplierSourceTypeLabel({ multiplier_source_type_id: 0 })).toBe('Unknown')
    expect(multiplierSourceTypeLabel({ multiplier_source_type_id: 1 })).toBe('Measurement Vendor Provided')
    expect(multiplierSourceTypeLabel({ multiplier_source_type_id: 2 })).toBe('Publisher Provided')
    expect(multiplierSourceTypeLabel({ multiplier_source_type_id: '3' })).toBe('Exchange Provided')
  })

  it('trusts the id over a stale stored name', () => {
    expect(multiplierSourceTypeLabel({ multiplier_source_type_id: 2, multiplier_source_type_name: 'Unknown' }))
      .toBe('Publisher Provided')
  })

  it('is null when no type is set', () => {
    expect(multiplierSourceTypeLabel({ multiplier_source_type_id: null, multiplier_source_type_name: '' })).toBeNull()
    expect(multiplierSourceTypeLabel({ multiplier_source_type_id: '' })).toBeNull()
    expect(multiplierSourceTypeLabel({})).toBeNull()
    expect(multiplierSourceTypeLabel(undefined)).toBeNull()
  })
})

describe('multiplierVendorRequired', () => {
  it('is true for type 1, whether a stored number or a select string', () => {
    expect(multiplierVendorRequired({ multiplier_source_type_id: 1 })).toBe(true)
    expect(multiplierVendorRequired({ multiplier_source_type_id: '1' })).toBe(true)
  })

  it('is false for every other type and for a blank — a blank is not Unknown', () => {
    for (const id of [0, '0', '', null, 2]) {
      expect(multiplierVendorRequired({ multiplier_source_type_id: id })).toBe(false)
    }
    expect(multiplierVendorRequired({})).toBe(false)
  })
})

// Upstream's @Size counts the raw value, so — unlike playerNameTooLong — no trimming.
describe('multiplierVendorTooLong', () => {
  it('accepts exactly 255 characters', () => {
    expect(multiplierVendorTooLong({ multiplier_vendor: 'v'.repeat(255) })).toBe(false)
  })

  it('flags 256 characters', () => {
    expect(multiplierVendorTooLong({ multiplier_vendor: 'v'.repeat(256) })).toBe(true)
  })

  it('counts surrounding whitespace — 255 characters plus one space is too long', () => {
    expect(multiplierVendorTooLong({ multiplier_vendor: ` ${'v'.repeat(255)}` })).toBe(true)
  })

  it('accepts a null or absent vendor', () => {
    expect(multiplierVendorTooLong({ multiplier_vendor: null })).toBe(false)
    expect(multiplierVendorTooLong({})).toBe(false)
    expect(multiplierVendorTooLong(undefined)).toBe(false)
  })
})

// The written-key rule is asserted through the two bodies that apply it, not against a copy of
// the list: every key that must stay out is checked in both, each holding a non-blank value.
describe('NON_WRITTEN_KEYS', () => {
  const ownedAndReadOnly = {
    publisher_id: 12, placement_id: 34, placement_name: 'Amsterdam DOOH',
    multiplier_source_type_name: 'Measurement Vendor Provided',
  }

  it('keeps every one of them out of the soft delete and the Save alike, set or not', () => {
    const screen = fixtureScreen(ownedAndReadOnly)
    const [deleteRow] = softDeleteBody([screen]).dooh_settings
    const save = saveRow(screen, screen)
    for (const key of Object.keys(ownedAndReadOnly)) {
      expect(deleteRow).not.toHaveProperty(key)
      expect(save).not.toHaveProperty(key)
    }
    expect(NON_WRITTEN_KEYS).toHaveLength(Object.keys(ownedAndReadOnly).length)
  })
})

describe('saveRow', () => {
  it('drops NON_WRITTEN_KEYS even when non-blank and changed', () => {
    const stored = fixtureScreen({ placement_name: 'Old', multiplier_source_type_name: 'Unknown' })
    const row = saveRow(
      { ...stored, publisher_id: 99, placement_id: 98, placement_name: 'New', multiplier_source_type_name: 'Exchange Provided' },
      stored
    )
    for (const key of ['publisher_id', 'placement_id', 'placement_name', 'multiplier_source_type_name']) {
      expect(row).not.toHaveProperty(key)
    }
  })

  it('sends a changed multiplier type and vendor', () => {
    const stored = fixtureScreen({ multiplier_source_type_id: 2, multiplier_vendor: '' })
    const row = saveRow({ ...stored, multiplier_source_type_id: 1, multiplier_vendor: 'vistarmedia.com' }, stored)
    expect(row.multiplier_source_type_id).toBe(1)
    expect(row.multiplier_vendor).toBe('vistarmedia.com')
  })

  it('sends an unchanged stored multiplier pair', () => {
    const stored = fixtureScreen({ multiplier_source_type_id: 1, multiplier_vendor: 'vistarmedia.com' })
    const row = saveRow({ ...stored }, stored)
    expect(row.multiplier_source_type_id).toBe(1)
    expect(row.multiplier_vendor).toBe('vistarmedia.com')
  })

  it("sends a cleared vendor as '' — that is how upstream clears it", () => {
    const stored = fixtureScreen({ multiplier_source_type_id: 2, multiplier_vendor: 'vistarmedia.com' })
    const row = saveRow({ ...stored, multiplier_vendor: '' }, stored)
    expect(row.multiplier_vendor).toBe('')
    expect(row.multiplier_source_type_id).toBe(2)
  })

  it('never sends a type that is blank now and was blank when stored — no default is applied', () => {
    for (const blank of [null, '']) {
      const stored = fixtureScreen({ multiplier_source_type_id: null, multiplier_vendor: '' })
      const row = saveRow({ ...stored, multiplier_source_type_id: blank }, stored)
      expect(row).not.toHaveProperty('multiplier_source_type_id')
      expect(row).not.toHaveProperty('multiplier_vendor')
    }
  })

  it('sends type 0 (Unknown) — zero is a value, not a blank', () => {
    const stored = fixtureScreen({ multiplier_source_type_id: null })
    const row = saveRow({ ...stored, multiplier_source_type_id: 0 }, stored)
    expect(row).toHaveProperty('multiplier_source_type_id', 0)
  })

  it('sends a stored type 1 with no vendor as type 1 alone — screenFormErrors must block it first', () => {
    // the accepted upstream gap: this item would fail on placement.dooh.multiplier.vendor.required
    const stored = fixtureScreen({ multiplier_source_type_id: 1, multiplier_vendor: '' })
    const row = saveRow({ ...stored }, stored)
    expect(row.multiplier_source_type_id).toBe(1)
    expect(row).not.toHaveProperty('multiplier_vendor')
  })

  it('drops a key that is blank now and was blank when stored', () => {
    const stored = fixtureScreen()
    const row = saveRow({ ...stored }, stored)
    for (const key of ['device_id', 'zip', 'street', 'currency_code', 'cpm', 'height', 'multiplier_source_type_id', 'multiplier_vendor']) {
      expect(row).not.toHaveProperty(key)
    }
  })

  it('keeps a blank that replaced a stored value — that is the user clearing the field', () => {
    const stored = fixtureScreen({ zip: '1012 LG', player_name: 'Lobby screen', height: 200 })
    const row = saveRow({ ...stored, zip: '', player_name: '', height: null }, stored)
    expect(row.zip).toBe('')
    expect(row.player_name).toBe('')
    expect(row).toHaveProperty('height', null)
  })

  it('round-trips player_name and state_code, and keeps numeric zeroes', () => {
    const stored = fixtureScreen({ player_name: 'Lobby screen' })
    const row = saveRow({ ...stored, state_code: 'NL-ZH' }, stored)
    expect(row.player_name).toBe('Lobby screen')
    expect(row.state_code).toBe('NL-ZH')
    expect(row.lat).toBe(0)
    expect(row.width).toBe(0)
    expect(row.id).toBe(4711)
  })

  it('does not mutate either input', () => {
    const stored = fixtureScreen()
    const updated = { ...stored, zip: '1012 LG' }
    const before = [JSON.stringify(stored), JSON.stringify(updated)]
    saveRow(updated, stored)
    expect([JSON.stringify(stored), JSON.stringify(updated)]).toEqual(before)
  })
})

describe('coerceTypes', () => {
  it("parses the source type, '0' (Unknown) to 0 rather than null", () => {
    expect(coerceTypes({ multiplier_source_type_id: '0' }).multiplier_source_type_id).toBe(0)
    expect(coerceTypes({ multiplier_source_type_id: '3' }).multiplier_source_type_id).toBe(3)
    expect(coerceTypes({ multiplier_source_type_id: 1 }).multiplier_source_type_id).toBe(1)
  })

  it('turns a blank, absent or unparsable number into null', () => {
    expect(coerceTypes({ multiplier_source_type_id: '' }).multiplier_source_type_id).toBeNull()
    expect(coerceTypes({}).multiplier_source_type_id).toBeNull()
    expect(coerceTypes({ width: 'abc', lat: '' })).toMatchObject({ width: null, lat: null })
  })

  it('parses ints and floats from form strings, keeping zeroes, and leaves strings alone', () => {
    expect(coerceTypes({ width: '0', lat: '0', cpm: '1.5', resolution_width: '1920.7', city: 'Amsterdam' }))
      .toMatchObject({ width: 0, lat: 0, cpm: 1.5, resolution_width: 1920, city: 'Amsterdam' })
  })

  it('does not mutate its input', () => {
    const vals = { multiplier_source_type_id: '2' }
    coerceTypes(vals)
    expect(vals.multiplier_source_type_id).toBe('2')
  })
})

describe('createRow', () => {
  it('sends an unset source type as null — upstream treats it as absent, so no default is stored', () => {
    const row = createRow({ player_id: 'p-1', multiplier_source_type_id: '', multiplier_vendor: '' })
    expect(row).toHaveProperty('multiplier_source_type_id', null)
    expect(row).not.toHaveProperty('multiplier_vendor')
    expect(createRow({ player_id: 'p-1' })).toHaveProperty('multiplier_source_type_id', null)
  })

  it('sends a picked source type as an integer, Unknown included', () => {
    expect(createRow({ multiplier_source_type_id: '0' }).multiplier_source_type_id).toBe(0)
    expect(createRow({ multiplier_source_type_id: '2', multiplier_vendor: 'vistarmedia.com' }))
      .toMatchObject({ multiplier_source_type_id: 2, multiplier_vendor: 'vistarmedia.com' })
  })

  it('drops blank strings and keeps set ones', () => {
    const row = createRow({ player_id: 'p-1', zip: '', player_name: null, city: 'Amsterdam' })
    expect(row).not.toHaveProperty('zip')
    expect(row).not.toHaveProperty('player_name')
    expect(row.city).toBe('Amsterdam')
  })
})

describe('screenFormErrors', () => {
  const required = new Set([...SOFT_DELETE_REQUIRED_FIELDS, 'cpm', 'currency_code'])
  const valid = () => fixtureScreen({ cpm: 1, currency_code: 'USD' })

  it('reports nothing for a valid form', () => {
    expect(screenFormErrors(valid(), required)).toEqual({})
  })

  it('marks a blank or whitespace-only required field true', () => {
    expect(screenFormErrors({ ...valid(), city: '  ', cpm: '' }, required)).toEqual({ city: true, cpm: true })
  })

  it('marks out-of-range fields and a too-long player name as range', () => {
    expect(screenFormErrors({ ...valid(), lat: 91, cpm: 0, player_name: 'n'.repeat(256) }, required))
      .toEqual({ lat: 'range', cpm: 'range', player_name: 'range' })
  })

  it('reports a blank state only as missing, never as a mismatch', () => {
    expect(screenFormErrors({ ...valid(), state_code: '' }, required)).toEqual({ state_code: true })
  })

  it('skips the mismatch for a blank country — that is its own required-field gap', () => {
    expect(screenFormErrors({ ...valid(), country_code: '' }, required)).toEqual({ country_code: true })
  })

  it('marks a state of another country as a mismatch', () => {
    expect(screenFormErrors({ ...valid(), state_code: 'DE-BY' }, required)).toEqual({ state_code: 'mismatch' })
  })

  it('accepts a lower-case state of the same country', () => {
    expect(screenFormErrors({ ...valid(), state_code: 'nl-nh', country_code: 'nl' }, required)).toEqual({})
  })

  it('marks a malformed state as format, before and instead of the country comparison', () => {
    expect(screenFormErrors({ ...valid(), state_code: 'NLNH' }, required)).toEqual({ state_code: 'format' })
    expect(screenFormErrors({ ...valid(), state_code: 'DE-BAYERN' }, required)).toEqual({ state_code: 'format' })
    // upstream checks the pattern even when country_code is blank
    expect(screenFormErrors({ ...valid(), state_code: 'NLNH', country_code: '' }, required))
      .toEqual({ state_code: 'format', country_code: true })
  })

  it('requires a non-blank vendor for type 1, from the select or a stored row', () => {
    expect(screenFormErrors({ ...valid(), multiplier_source_type_id: '1', multiplier_vendor: '' }, required))
      .toEqual({ multiplier_vendor: true })
    expect(screenFormErrors({ ...valid(), multiplier_source_type_id: '1', multiplier_vendor: '   ' }, required))
      .toEqual({ multiplier_vendor: true })
    expect(screenFormErrors({ ...valid(), multiplier_source_type_id: '1', multiplier_vendor: 'vistarmedia.com' }, required))
      .toEqual({})
  })

  it('requires a vendor for type 1 when the form has no vendor key at all, as in the create form', () => {
    expect(screenFormErrors({ ...valid(), multiplier_source_type_id: '1', multiplier_vendor: undefined }, required))
      .toEqual({ multiplier_vendor: true })
    const noVendorKey = { ...valid(), multiplier_source_type_id: '1' }
    delete noVendorKey.multiplier_vendor
    expect(screenFormErrors(noVendorKey, required)).toEqual({ multiplier_vendor: true })
    expect(screenFormErrors({ ...valid(), multiplier_source_type_id: '1', multiplier_vendor: null }, required))
      .toEqual({ multiplier_vendor: true })
  })

  it('does not require a vendor for another type, Unknown, or no type at all', () => {
    for (const type of [0, '0', '', null, undefined, 2, '3']) {
      expect(screenFormErrors({ ...valid(), multiplier_source_type_id: type, multiplier_vendor: '' }, required)).toEqual({})
    }
  })

  it('marks a vendor over the limit as range under any type', () => {
    const tooLong = 'v'.repeat(MAX_MULTIPLIER_VENDOR_LENGTH + 1)
    for (const type of [null, '', '0', '1', 2, 3]) {
      expect(screenFormErrors({ ...valid(), multiplier_source_type_id: type, multiplier_vendor: tooLong }, required))
        .toEqual({ multiplier_vendor: 'range' })
    }
  })

  it('lets the length check win for a whitespace-only vendor over the limit under type 1', () => {
    const spaces = ' '.repeat(MAX_MULTIPLIER_VENDOR_LENGTH + 1)
    expect(screenFormErrors({ ...valid(), multiplier_source_type_id: '1', multiplier_vendor: spaces }, required))
      .toEqual({ multiplier_vendor: 'range' })
  })

  it('blocks a screen stored as type 1 with no vendor (the upstream gap) before the PUT', () => {
    expect(screenFormErrors({ ...valid(), multiplier_source_type_id: 1, multiplier_vendor: '' }, required))
      .toEqual({ multiplier_vendor: true })
  })
})

describe('validationMessage', () => {
  it('is empty for no errors', () => {
    expect(validationMessage({})).toBe('')
  })

  it('names the required-field gap', () => {
    expect(validationMessage({ city: true })).toBe('Please fill in all required fields (marked with *).')
  })

  it('explains a malformed state and a mismatched state differently', () => {
    expect(validationMessage({ state_code: 'format' })).toContain('ISO 3166-2')
    expect(validationMessage({ state_code: 'format' })).not.toContain('selected country')
    expect(validationMessage({ state_code: 'mismatch' })).toContain('must belong to the selected country')
  })

  it('lists the out-of-range fields and quotes the bounds from the exported constants', () => {
    const message = validationMessage({ cpm: 'range', avg_weekly_audience: 'range', player_name: 'range' })
    expect(message).toContain('Out of range: cpm, avg_weekly_audience, player_name')
    expect(message).toContain(`CPM at least ${MIN_CPM}`)
    expect(message).toContain(`between ${AVG_WEEKLY_AUDIENCE_BOUNDS[0].toLocaleString('en-US')} and ${AVG_WEEKLY_AUDIENCE_BOUNDS[1].toLocaleString('en-US')}`)
    expect(message).toContain(`player name at most ${MAX_PLAYER_NAME_LENGTH} characters`)
  })

  it('asks for the required fields for a missing vendor', () => {
    expect(validationMessage({ multiplier_vendor: true })).toBe('Please fill in all required fields (marked with *).')
  })

  it('names a too-long vendor and quotes its bound from the exported constant', () => {
    const message = validationMessage({ multiplier_vendor: 'range' })
    expect(message).toContain('Out of range: multiplier_vendor')
    expect(message).toContain(`multiplier vendor at most ${MAX_MULTIPLIER_VENDOR_LENGTH} characters`)
  })

  it('combines every kind in one message', () => {
    const message = validationMessage({ city: true, state_code: 'mismatch', lat: 'range' })
    expect(message).toMatch(/^Please fill in .* State code must belong .* Out of range: lat/)
  })
})

describe('SCREEN_CSV_COLUMNS', () => {
  const after = (a, b) => SCREEN_CSV_COLUMNS.indexOf(a) === SCREEN_CSV_COLUMNS.indexOf(b) + 1

  it('places each new column next to the field it belongs with, and the multiplier fields last', () => {
    expect(after('placement_name', 'placement_id')).toBe(true)
    expect(after('player_name', 'player_id')).toBe(true)
    expect(after('state_code', 'country_code')).toBe(true)
    expect(SCREEN_CSV_COLUMNS.slice(-3)).toEqual(['multiplier_source_type_id', 'multiplier_source_type_name', 'multiplier_vendor'])
  })

  it('exports every field a stored row carries, once', () => {
    const row = fixtureScreen({ player_name: '', placement_name: '', multiplier_source_type_id: null, multiplier_source_type_name: '', multiplier_vendor: '' })
    expect([...SCREEN_CSV_COLUMNS].sort()).toEqual(Object.keys(row).sort())
  })
})

describe('DELETED_STATUS', () => {
  it('is the one spelling the filter, the badge and the soft-delete body share', () => {
    expect(DELETED_STATUS).toBe('deleted')
    expect(SCREEN_STATUS_OPTIONS.map(o => o.value)).toContain(DELETED_STATUS)
    expect(screenStatusBadge(DELETED_STATUS).label).toBe('Deleted')
    expect(softDeleteBody([fixtureScreen()]).dooh_settings[0].status).toBe(DELETED_STATUS)
  })
})
