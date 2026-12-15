import { useState, useEffect } from 'react'
import { apiFetch } from '../api.js'
import { readApiEnv } from '../utils/apiEnvironment.js'
import { lookupCacheKey, statesPath } from '../utils/geoLookups.js'
import { cachedLoad, fetchList } from '../utils/lookupCache.js'

// Module-level caches of in-flight or settled promises, keyed by `lookupCacheKey`, so the
// catalogue is fetched once per environment (countries) or per environment and country
// (states) for the life of the page. Only successes stay cached: a failed, `!res.ok`, array-less
// or aborted fetch is evicted (see `utils/lookupCache.js`), so the next mount retries.
const countriesCache = new Map()
const statesCache = new Map()

// `{countries, error}`: `countries` is null until the list loads. The fetch is not aborted on
// unmount — the catalogue is wanted for the rest of the page anyway — its result is ignored.
export function useCountries() {
  const key = lookupCacheKey(readApiEnv())
  const [result, setResult] = useState({ key: null, countries: null, error: null })

  useEffect(() => {
    let active = true
    cachedLoad(countriesCache, key, () => fetchList(apiFetch, '/lookup/countries', 'countries'))
      .then(countries => {
        if (active) setResult({ key, countries, error: null })
      })
      .catch(error => {
        if (active) setResult({ key, countries: null, error })
      })
    return () => {
      active = false
    }
  }, [key])

  // A result for another environment is stale: report "loading" until this one lands.
  if (result.key !== key) return { countries: null, error: null }
  return { countries: result.countries, error: result.error }
}

// `{states, loading, error}` for one country. No fetch for a blank or partial code (`states` stays
// null, see `statesPath`); each country change or unmount aborts the previous request.
export function useStates(countryCode) {
  const path = statesPath(countryCode)
  const key = lookupCacheKey(readApiEnv(), countryCode)
  const [result, setResult] = useState({ key: null, states: null, error: null })

  useEffect(() => {
    if (!path) return
    const controller = new AbortController()
    const { signal } = controller
    cachedLoad(statesCache, key, () => fetchList(apiFetch, path, 'states', signal), signal)
      .then(states => {
        if (!signal.aborted) setResult({ key, states, error: null })
      })
      .catch(error => {
        if (!signal.aborted) setResult({ key, states: null, error })
      })
    return () => controller.abort()
  }, [key, path])

  if (!path) return { states: null, loading: false, error: null }
  if (result.key !== key) return { states: null, loading: true, error: null }
  return { states: result.states, loading: false, error: result.error }
}
