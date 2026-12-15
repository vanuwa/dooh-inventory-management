// Pure helpers for the country/state pickers, backed by the lookups (SSP-1208):
// `GET /lookup/v1/countries` → `{countries: [{id, code, name}]}` and
// `GET /lookup/v1/states?country_code=` → `{states: [{id, name, code, iso_code, country_id, country_code}]}`.
// Upstream returns both codes trimmed and upper-case, and a state's `iso_code` (`CC-SSS`) is
// exactly the value to send as the screen's `state_code` (SSP-1202). Stored screen values are
// compared case-insensitively against them, since legacy rows may hold e.g. a lower-case `nl`.
// The fetching and caching live in `hooks/useGeoLookups.js`; everything decidable lives here.

const normalize = v => String(v ?? '').trim().toUpperCase()

// A complete ISO 3166-1 alpha-2 code, case-insensitive and ignoring surrounding whitespace. Every
// catalogue code has this shape; a partial one is what the country text fallback holds mid-typing.
export function isCountryCodeComplete(countryCode) {
  return /^[A-Z]{2}$/.test(normalize(countryCode))
}

// The proxied states path for one country, or null unless the code is a complete two-letter one:
// without `country_code` upstream returns every active state (~3,500), which the UI never wants,
// and a partial code typed into the country text fallback ("N" on the way to "NL") names no
// country, so there is nothing to fetch for either.
export function statesPath(countryCode) {
  if (!isCountryCodeComplete(countryCode)) return null
  return `/lookup/states?country_code=${encodeURIComponent(normalize(countryCode))}`
}

// Cache key for a lookup result. The environment is part of it because logging out and
// switching environment on the login page does not reload the page, so a module cache keyed
// by country alone could serve one instance's catalogue to the other. Omit the code for the
// countries cache.
export function lookupCacheKey(env, countryCode) {
  return `${env}:${normalize(countryCode)}`
}

// The catalogue entry of `list` whose `key` matches `current` case-insensitively, else null.
function findListed(list, key, current) {
  const wanted = normalize(current)
  if (!wanted || !list) return null
  return list.find(item => normalize(item[key]) === wanted) ?? null
}

// The value a country `<select>` is controlled by: the catalogue's own code when `current`
// matches one case-insensitively (so a stored `nl` selects `NL`), otherwise the trimmed
// value unchanged, and '' when blank. Also the code to pass to `useStates`.
export function canonicalCountryCode(countries, current) {
  return canonicalCode(countries, 'code', current)
}

// The same for the state `<select>`: the catalogue's `iso_code` matching `current`
// case-insensitively, else the trimmed value, so the controlled value always names one of
// `stateSelectOptions`' entries.
export function canonicalStateCode(states, current) {
  return canonicalCode(states, 'iso_code', current)
}

function canonicalCode(list, key, current) {
  const listed = findListed(list, key, current)
  if (listed) return listed[key]
  return String(current ?? '').trim()
}

// Shared by both pickers. While the list is still loading (null) only the current value is
// offered, under its bare code, so the select already shows it; once loaded, a current value
// the catalogue does not list is prepended and labelled as such, never silently dropped.
function selectOptions(list, key, current) {
  const value = canonicalCode(list, key, current)
  if (list == null) return value ? [{ value, label: value }] : []
  const options = list.map(item => ({ value: item[key], label: `${item.name} (${item[key]})` }))
  if (value && !findListed(list, key, current)) options.unshift({ value, label: `${value} (not in catalogue)` })
  return options
}

// `[{value: code, label: 'Name (CC)'}]` for the country `<select>`.
export function countrySelectOptions(countries, current) {
  return selectOptions(countries, 'code', current)
}

// `[{value: iso_code, label: 'Name (CC-SSS)'}]` for the state `<select>`.
export function stateSelectOptions(states, current) {
  return selectOptions(states, 'iso_code', current)
}

// Whether a `CC-SSS` state code belongs to the country: upstream requires the country part of
// `state_code` to equal `country_code`. Case-insensitive; a blank state or country never matches.
export function stateMatchesCountry(stateCode, countryCode) {
  const state = normalize(stateCode)
  const country = normalize(countryCode)
  if (!state || !country) return false
  return state.startsWith(`${country}-`)
}

// The state to keep after the country changes: unchanged while it still belongs to the new
// country, otherwise '' so the form asks for a new one rather than sending a mismatch.
//
// `typed` is the country text fallback (the countries lookup failed), which reports every
// keystroke: there only a complete two-letter code is a country change, so correcting a code
// ("NL" → "N" → "NL") or clearing it to retype does not wipe a valid stored state on the way.
export function stateCodeAfterCountryChange(stateCode, newCountry, { typed = false } = {}) {
  if (typed && !isCountryCodeComplete(newCountry)) return stateCode
  return stateMatchesCountry(stateCode, newCountry) ? stateCode : ''
}

// Upstream's `STATE_CODE_PATTERN` (`PlacementDoohValidatorImpl`), checked on the trimmed value
// before the country comparison: a malformed code is `placement.dooh.state.code.invalid`, not a
// mismatch. Only the state text fallback can produce one; the picker offers catalogue codes.
const STATE_CODE_PATTERN = /^[A-Za-z]{2}-[A-Za-z0-9]{1,3}$/

export function isStateCodeWellFormed(stateCode) {
  return STATE_CODE_PATTERN.test(String(stateCode ?? '').trim())
}
