import { useState, useEffect } from 'react'
import { apiFetch } from '../api.js'
import { readApiEnv } from '../utils/apiEnvironment.js'
import { lookupCacheKey, statesPath } from '../utils/geoLookups.js'

// Module-level caches of in-flight or settled promises, keyed by `lookupCacheKey`, so the
// catalogue is fetched once per environment (countries) or per environment and country
// (states) for the life of the page. Only successes stay cached: a failed, `!res.ok` or
// aborted fetch is evicted before its error reaches a caller, so the next mount retries.
const countriesCache = new Map()
const statesCache = new Map()

// `apiFetch` throws only on a 401 it cannot refresh; a gateway 403 (missing `api_resource`
// grant) comes back as a normal response, so `res.ok` is checked here.
async function fetchList(path, field, signal) {
  const res = await apiFetch(path, signal ? { signal } : {})
  if (!res.ok) throw new Error(`Failed to load ${field} (HTTP ${res.status})`)
  const data = await res.json()
  return Array.isArray(data?.[field]) ? data[field] : []
}

function cached(cache, key, load, signal) {
  const hit = cache.get(key)
  if (hit) return hit
  const evict = () => {
    if (cache.get(key) === promise) cache.delete(key)
  }
  // Evicted synchronously on abort, not when the rejection lands a microtask later: a remount
  // straight after the cleanup (StrictMode, a quick country flip back) must miss the cache
  // rather than await a promise that is about to reject. Only the creator's signal is wired
  // to the fetch, and each picker is the only consumer of its key, so no other caller can be
  // left holding the aborted promise.
  signal?.addEventListener('abort', evict)
  const promise = load()
    .finally(() => signal?.removeEventListener('abort', evict))
    .catch(err => {
      evict()
      throw err
    })
  cache.set(key, promise)
  return promise
}

// `{countries, error}`: `countries` is null until the list loads. The fetch is not aborted on
// unmount — the catalogue is wanted for the rest of the page anyway — its result is ignored.
export function useCountries() {
  const key = lookupCacheKey(readApiEnv())
  const [result, setResult] = useState({ key: null, countries: null, error: null })

  useEffect(() => {
    let active = true
    cached(countriesCache, key, () => fetchList('/lookup/countries', 'countries'))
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

// `{states, loading, error}` for one country. No fetch for a blank code (`states` stays null);
// each country change or unmount aborts the previous request.
export function useStates(countryCode) {
  const path = statesPath(countryCode)
  const key = lookupCacheKey(readApiEnv(), countryCode)
  const [result, setResult] = useState({ key: null, states: null, error: null })

  useEffect(() => {
    if (!path) return
    const controller = new AbortController()
    const { signal } = controller
    cached(statesCache, key, () => fetchList(path, 'states', signal), signal)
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
