// The promise cache and response check behind `hooks/useGeoLookups.js`, lifted out of the hook so
// they run under vitest's node environment: the eviction rules are what keep a failed or aborted
// lookup from being served for the rest of the page, and a regression there would be invisible.

// `fetchFn` is `apiFetch` in the app. It throws only on a 401 it cannot refresh; a gateway 403
// (missing `api_resource` grant) comes back as a normal response, so `res.ok` is checked here. A
// 200 whose body lacks the array (`{}`, an HTML error page) is a failure too: coercing it to `[]`
// would cache "this country has no states" as a success instead of falling back to the text input.
export async function fetchList(fetchFn, path, field, signal) {
  const res = await fetchFn(path, signal ? { signal } : {})
  if (!res.ok) throw new Error(`Failed to load ${field} (HTTP ${res.status})`)
  const data = await res.json()
  if (!Array.isArray(data?.[field])) throw new Error(`Failed to load ${field} (no ${field} array in the response)`)
  return data[field]
}

// Get-or-set of an in-flight or settled promise. Only successes stay cached: a rejected `load()`
// is evicted before its error reaches a caller, so the next call retries.
//
// An abort of `signal` evicts synchronously, not when the rejection lands a microtask later: a
// remount straight after the cleanup (StrictMode, a quick country flip back) must miss the cache
// rather than await a promise that is about to reject. Only the creator's signal is wired to the
// fetch, and each picker is the only consumer of its key, so no other caller can be left holding
// the aborted promise. The listener is removed once the promise settles, so an abort after that
// changes nothing, and eviction only ever removes its own entry, never a newer one under the key.
export function cachedLoad(cache, key, load, signal) {
  const hit = cache.get(key)
  if (hit) return hit
  const evict = () => {
    if (cache.get(key) === promise) cache.delete(key)
  }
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
