import { describe, it, expect } from 'vitest'
import {
  statesPath,
  lookupCacheKey,
  canonicalCountryCode,
  canonicalStateCode,
  countrySelectOptions,
  stateSelectOptions,
  stateMatchesCountry,
  stateCodeAfterCountryChange,
} from './geoLookups.js'

const COUNTRIES = [
  { id: 1, code: 'DE', name: 'Germany' },
  { id: 2, code: 'NL', name: 'The Netherlands' },
]

const STATES = [
  { id: 2001, name: 'Noord-Brabant', code: 'NB', iso_code: 'NL-NB', country_id: 2, country_code: 'NL' },
  { id: 2002, name: 'Noord-Holland', code: 'NH', iso_code: 'NL-NH', country_id: 2, country_code: 'NL' },
]

describe('statesPath', () => {
  it('returns null for a blank code, so no request asks for every state', () => {
    expect(statesPath('')).toBeNull()
    expect(statesPath('   ')).toBeNull()
    expect(statesPath(null)).toBeNull()
    expect(statesPath(undefined)).toBeNull()
  })

  it('upper-cases and trims the code', () => {
    expect(statesPath('nl')).toBe('/lookup/states?country_code=NL')
    expect(statesPath(' Nl ')).toBe('/lookup/states?country_code=NL')
  })

  it('encodes characters that need it', () => {
    expect(statesPath('a&b=c')).toBe('/lookup/states?country_code=A%26B%3DC')
    expect(statesPath('x y')).toBe('/lookup/states?country_code=X%20Y')
  })
})

describe('lookupCacheKey', () => {
  it('separates environments for the same code', () => {
    expect(lookupCacheKey('production', 'NL')).not.toBe(lookupCacheKey('acceptance', 'NL'))
  })

  it('treats code case and surrounding whitespace as the same key', () => {
    expect(lookupCacheKey('production', 'nl')).toBe(lookupCacheKey('production', ' NL '))
    expect(lookupCacheKey('production', 'nl')).toBe('production:NL')
  })

  it('separates different codes in one environment', () => {
    expect(lookupCacheKey('production', 'NL')).not.toBe(lookupCacheKey('production', 'DE'))
  })

  it('accepts an omitted code for the countries cache, still scoped by environment', () => {
    expect(lookupCacheKey('production')).toBe('production:')
    expect(lookupCacheKey('production')).not.toBe(lookupCacheKey('acceptance'))
  })
})

describe('canonicalCountryCode', () => {
  it('maps lower and mixed case to the catalogue code', () => {
    expect(canonicalCountryCode(COUNTRIES, 'nl')).toBe('NL')
    expect(canonicalCountryCode(COUNTRIES, 'dE')).toBe('DE')
  })

  it('trims surrounding whitespace before matching', () => {
    expect(canonicalCountryCode(COUNTRIES, '  nl ')).toBe('NL')
  })

  it('returns a code the catalogue does not list trimmed but otherwise unchanged', () => {
    expect(canonicalCountryCode(COUNTRIES, ' xx ')).toBe('xx')
  })

  it('returns the trimmed value while the catalogue is still loading', () => {
    expect(canonicalCountryCode(null, ' nl ')).toBe('nl')
  })

  it('returns an empty string for a blank value', () => {
    expect(canonicalCountryCode(COUNTRIES, '')).toBe('')
    expect(canonicalCountryCode(COUNTRIES, '   ')).toBe('')
    expect(canonicalCountryCode(COUNTRIES, null)).toBe('')
    expect(canonicalCountryCode(null, undefined)).toBe('')
  })
})

describe('canonicalStateCode', () => {
  it('maps a differently cased code to the catalogue iso_code', () => {
    expect(canonicalStateCode(STATES, 'nl-nh')).toBe('NL-NH')
    expect(canonicalStateCode(STATES, ' Nl-Nb ')).toBe('NL-NB')
  })

  it('returns a code the catalogue does not list trimmed but otherwise unchanged', () => {
    expect(canonicalStateCode(STATES, ' de-by ')).toBe('de-by')
  })

  it('returns the trimmed value while the states are not loaded', () => {
    expect(canonicalStateCode(null, ' nl-nh ')).toBe('nl-nh')
  })

  it('returns an empty string for a blank value', () => {
    expect(canonicalStateCode(STATES, '  ')).toBe('')
    expect(canonicalStateCode(STATES, null)).toBe('')
  })

  it('always names one of the stateSelectOptions entries', () => {
    for (const current of ['nl-nh', 'XX-1', '']) {
      const value = canonicalStateCode(STATES, current)
      if (value) expect(stateSelectOptions(STATES, current).map(o => o.value)).toContain(value)
    }
  })
})

describe('countrySelectOptions', () => {
  it('keeps the catalogue order and labels each entry "Name (CC)"', () => {
    expect(countrySelectOptions(COUNTRIES, '')).toEqual([
      { value: 'DE', label: 'Germany (DE)' },
      { value: 'NL', label: 'The Netherlands (NL)' },
    ])
  })

  it('does not duplicate a listed current value, whatever its case', () => {
    expect(countrySelectOptions(COUNTRIES, 'nl')).toEqual(countrySelectOptions(COUNTRIES, ''))
    expect(countrySelectOptions(COUNTRIES, ' NL ')).toHaveLength(2)
  })

  it('prepends a current value the catalogue does not list', () => {
    expect(countrySelectOptions(COUNTRIES, ' XX ')).toEqual([
      { value: 'XX', label: 'XX (not in catalogue)' },
      { value: 'DE', label: 'Germany (DE)' },
      { value: 'NL', label: 'The Netherlands (NL)' },
    ])
  })

  it('offers only the bare current value while the list is loading, never "not in catalogue"', () => {
    expect(countrySelectOptions(null, 'nl')).toEqual([{ value: 'nl', label: 'nl' }])
    expect(countrySelectOptions(null, '')).toEqual([])
  })

  it('handles a blank current value and an empty catalogue', () => {
    expect(countrySelectOptions([], '')).toEqual([])
    expect(countrySelectOptions([], null)).toEqual([])
    expect(countrySelectOptions([], 'NL')).toEqual([{ value: 'NL', label: 'NL (not in catalogue)' }])
  })

  // A shared `/dooh-metadata?country=nl` link: the select is controlled by the canonical code,
  // which must name one of the options (or be '' for the leading "All countries"), whether the
  // list has loaded, is still loading, or does not list the value.
  it('always offers the canonical value of a shared link as an option', () => {
    for (const countries of [COUNTRIES, null]) {
      for (const link of ['nl', ' Nl ', 'xx', '']) {
        const value = canonicalCountryCode(countries, link)
        const values = countrySelectOptions(countries, link).map(opt => opt.value)
        expect(value === '' || values.includes(value)).toBe(true)
      }
    }
    expect(canonicalCountryCode(COUNTRIES, 'nl')).toBe('NL')
    expect(countrySelectOptions(COUNTRIES, 'nl').filter(opt => opt.value === 'NL')).toHaveLength(1)
  })
})

describe('stateSelectOptions', () => {
  it('keeps the catalogue order and labels each entry "Name (CC-SSS)"', () => {
    expect(stateSelectOptions(STATES, '')).toEqual([
      { value: 'NL-NB', label: 'Noord-Brabant (NL-NB)' },
      { value: 'NL-NH', label: 'Noord-Holland (NL-NH)' },
    ])
  })

  it('does not duplicate a listed current value, whatever its case', () => {
    expect(stateSelectOptions(STATES, 'nl-nh')).toEqual(stateSelectOptions(STATES, ''))
  })

  it('prepends a current value the catalogue does not list', () => {
    expect(stateSelectOptions(STATES, 'NL-ZZ')[0]).toEqual({ value: 'NL-ZZ', label: 'NL-ZZ (not in catalogue)' })
    expect(stateSelectOptions(STATES, 'NL-ZZ')).toHaveLength(3)
  })

  it('offers only the bare current value while the list is loading', () => {
    expect(stateSelectOptions(null, 'NL-NH')).toEqual([{ value: 'NL-NH', label: 'NL-NH' }])
    expect(stateSelectOptions(null, undefined)).toEqual([])
  })

  it('handles a blank current value and a country without states', () => {
    expect(stateSelectOptions([], '  ')).toEqual([])
  })
})

describe('stateMatchesCountry', () => {
  it('matches a state of the country', () => {
    expect(stateMatchesCountry('NL-NH', 'NL')).toBe(true)
  })

  it('ignores case and surrounding whitespace', () => {
    expect(stateMatchesCountry('nl-nh', 'NL')).toBe(true)
    expect(stateMatchesCountry(' NL-NH ', ' nl ')).toBe(true)
  })

  it('rejects a state of another country', () => {
    expect(stateMatchesCountry('DE-BY', 'NL')).toBe(false)
  })

  it('compares the whole country part, not a prefix of it', () => {
    expect(stateMatchesCountry('NLX-1', 'NL')).toBe(false)
    expect(stateMatchesCountry('NL-NH', 'N')).toBe(false)
  })

  it('never matches a blank state or a blank country', () => {
    expect(stateMatchesCountry('', 'NL')).toBe(false)
    expect(stateMatchesCountry(null, 'NL')).toBe(false)
    expect(stateMatchesCountry('NL-NH', '')).toBe(false)
    expect(stateMatchesCountry('NL-NH', undefined)).toBe(false)
  })
})

describe('stateCodeAfterCountryChange', () => {
  it('keeps a state that belongs to the new country, unchanged', () => {
    expect(stateCodeAfterCountryChange('NL-NH', 'NL')).toBe('NL-NH')
    expect(stateCodeAfterCountryChange('nl-nh', 'NL')).toBe('nl-nh')
  })

  it('clears a state of another country', () => {
    expect(stateCodeAfterCountryChange('NL-NH', 'DE')).toBe('')
  })

  it('clears the state when the country is cleared', () => {
    expect(stateCodeAfterCountryChange('NL-NH', '')).toBe('')
  })

  it('returns an empty string for a blank state', () => {
    expect(stateCodeAfterCountryChange('', 'NL')).toBe('')
    expect(stateCodeAfterCountryChange(null, 'NL')).toBe('')
  })
})
