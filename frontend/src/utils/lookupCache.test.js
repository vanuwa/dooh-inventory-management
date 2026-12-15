import { describe, it, expect } from 'vitest'
import { cachedLoad, fetchList } from './lookupCache.js'

// A load whose promise the test settles by hand.
function deferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const response = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body })

describe('cachedLoad', () => {
  it('keeps a success cached and returns the same promise to the next caller', async () => {
    const cache = new Map()
    let calls = 0
    const load = async () => {
      calls++
      return ['NL']
    }
    const first = cachedLoad(cache, 'k', load)
    await expect(first).resolves.toEqual(['NL'])
    const second = cachedLoad(cache, 'k', load)
    expect(second).toBe(first)
    expect(calls).toBe(1)
  })

  it('evicts a rejection, so the next call loads again', async () => {
    const cache = new Map()
    let calls = 0
    const load = async () => {
      calls++
      if (calls === 1) throw new Error('403')
      return ['NL']
    }
    await expect(cachedLoad(cache, 'k', load)).rejects.toThrow('403')
    expect(cache.has('k')).toBe(false)
    await expect(cachedLoad(cache, 'k', load)).resolves.toEqual(['NL'])
    expect(calls).toBe(2)
  })

  it('evicts synchronously on abort, before the rejection lands', async () => {
    const cache = new Map()
    const controller = new AbortController()
    const pending = deferred()
    const promise = cachedLoad(cache, 'k', () => pending.promise, controller.signal)
    expect(cache.has('k')).toBe(true)
    controller.abort()
    // a StrictMode remount right after the cleanup must miss the cache
    expect(cache.has('k')).toBe(false)
    pending.reject(new DOMException('aborted', 'AbortError'))
    await expect(promise).rejects.toThrow('aborted')
  })

  it('ignores an abort after the promise settled successfully', async () => {
    const cache = new Map()
    const controller = new AbortController()
    const promise = cachedLoad(cache, 'k', async () => ['NL'], controller.signal)
    await promise
    controller.abort()
    expect(cache.get('k')).toBe(promise)
  })

  it('never evicts a newer entry under the same key', async () => {
    const cache = new Map()
    const first = deferred()
    const firstController = new AbortController()
    const stale = cachedLoad(cache, 'k', () => first.promise, firstController.signal)
    first.reject(new Error('boom'))
    await expect(stale).rejects.toThrow('boom')

    const fresh = cachedLoad(cache, 'k', async () => ['NL'])
    firstController.abort()
    expect(cache.get('k')).toBe(fresh)
  })

  it('keeps separate keys apart', async () => {
    const cache = new Map()
    const nl = cachedLoad(cache, 'production:NL', async () => ['NL-NH'])
    const de = cachedLoad(cache, 'production:DE', async () => ['DE-BY'])
    expect(nl).not.toBe(de)
    await expect(de).resolves.toEqual(['DE-BY'])
  })
})

describe('fetchList', () => {
  it('returns the named array of a 200', async () => {
    const fetchFn = async () => response(200, { states: [{ iso_code: 'NL-NH' }] })
    await expect(fetchList(fetchFn, '/lookup/states?country_code=NL', 'states')).resolves.toEqual([{ iso_code: 'NL-NH' }])
  })

  it('returns an empty array when upstream lists none — a country without states', async () => {
    const fetchFn = async () => response(200, { states: [] })
    await expect(fetchList(fetchFn, '/lookup/states?country_code=XX', 'states')).resolves.toEqual([])
  })

  it('throws on a non-2xx response — a gateway 403 is not thrown by apiFetch', async () => {
    const fetchFn = async () => response(403, { message: 'Forbidden' })
    await expect(fetchList(fetchFn, '/lookup/countries', 'countries')).rejects.toThrow('HTTP 403')
  })

  it('throws on a 200 without the array, rather than caching an empty catalogue', async () => {
    for (const body of [{}, null, { countries: 'oops' }, { states: [] }]) {
      const fetchFn = async () => response(200, body)
      await expect(fetchList(fetchFn, '/lookup/countries', 'countries')).rejects.toThrow('no countries array')
    }
  })

  it('passes the signal through only when there is one', async () => {
    const seen = []
    const fetchFn = async (path, options) => {
      seen.push(options)
      return response(200, { countries: [] })
    }
    const { signal } = new AbortController()
    await fetchList(fetchFn, '/lookup/countries', 'countries')
    await fetchList(fetchFn, '/lookup/countries', 'countries', signal)
    expect(seen[0]).toEqual({})
    expect(seen[1].signal).toBe(signal)
  })
})
