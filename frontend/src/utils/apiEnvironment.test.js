import { describe, it, expect } from 'vitest'
import {
  ACCESS_TOKEN_KEY,
  API_ENV_KEY,
  RECENT_ACTIVITY_KEY,
  REFRESH_TOKEN_KEY,
  apiEnvBanner,
  clearSignedInData,
  storedSessions,
  apiEnvHost,
  isKnownApiEnv,
  scopedKey,
  readApiEnv,
  readScoped,
  removeScoped,
  writeApiEnv,
  writeScoped,
  migrateLegacyKeys,
} from './apiEnvironment.js'
import { DEFAULT_API_ENV } from '../constants/apiEnvironments.js'

// vitest runs in the node environment here (no jsdom), so there is no localStorage
// global — hence the optional storage argument on the three storage helpers.
function stubStorage(initial = {}) {
  const data = { ...initial }
  return {
    data,
    getItem: key => (key in data ? data[key] : null),
    setItem: (key, value) => { data[key] = String(value) },
    removeItem: key => { delete data[key] },
  }
}

function throwingStorage() {
  return {
    getItem: () => { throw new Error('access denied') },
    setItem: () => { throw new Error('access denied') },
    removeItem: () => { throw new Error('access denied') },
  }
}

describe('isKnownApiEnv', () => {
  it('accepts the configured environments', () => {
    expect(isKnownApiEnv('production')).toBe(true)
    expect(isKnownApiEnv('acceptance')).toBe(true)
  })

  it('rejects anything else', () => {
    expect(isKnownApiEnv('alpha')).toBe(false)
    expect(isKnownApiEnv('')).toBe(false)
    expect(isKnownApiEnv(null)).toBe(false)
    expect(isKnownApiEnv(undefined)).toBe(false)
  })
})

describe('DEFAULT_API_ENV', () => {
  it('is one of the configured environments', () => {
    // If it ever drifts the proxy answers 400 for every request and the accent
    // strip is suppressed, because every environment then looks like the default.
    expect(isKnownApiEnv(DEFAULT_API_ENV)).toBe(true)
  })
})

describe('apiEnvHost', () => {
  it('returns the configured host of a known environment', () => {
    expect(apiEnvHost('production')).toBe('api.360yield.com')
    expect(apiEnvHost('acceptance')).toBe('api.360yielddev.com')
  })

  it('returns null for an unknown environment, so callers render nothing', () => {
    expect(apiEnvHost('bogus')).toBeNull()
    expect(apiEnvHost(undefined)).toBeNull()
  })
})

describe('apiEnvBanner', () => {
  it('names a non-default environment and its host', () => {
    expect(apiEnvBanner('acceptance')).toBe('Acceptance environment — api.360yielddev.com')
  })

  it('returns null for the default environment, so no strip is shown', () => {
    expect(apiEnvBanner(DEFAULT_API_ENV)).toBeNull()
  })

  it('returns null for an unknown environment', () => {
    expect(apiEnvBanner('bogus')).toBeNull()
    expect(apiEnvBanner(undefined)).toBeNull()
  })
})

describe('scopedKey', () => {
  it('suffixes the key with the environment', () => {
    expect(scopedKey('access_token', 'acceptance')).toBe('access_token:acceptance')
    expect(scopedKey('dooh_recent_activity', 'production')).toBe('dooh_recent_activity:production')
  })
})

describe('readApiEnv', () => {
  it('returns a stored known value', () => {
    expect(readApiEnv(stubStorage({ api_env: 'acceptance' }))).toBe('acceptance')
  })

  it('falls back to production for a stored unknown value', () => {
    expect(readApiEnv(stubStorage({ api_env: 'bogus' }))).toBe('production')
  })

  it('falls back to production when nothing is stored', () => {
    expect(readApiEnv(stubStorage())).toBe('production')
  })

  it('falls back to production when storage throws', () => {
    expect(readApiEnv(throwingStorage())).toBe('production')
  })
})

describe('writeApiEnv', () => {
  it('persists a known name', () => {
    const storage = stubStorage()
    writeApiEnv('acceptance', storage)
    expect(storage.data.api_env).toBe('acceptance')
  })

  it('ignores an unknown name and leaves the stored value alone', () => {
    const storage = stubStorage({ api_env: 'acceptance' })
    writeApiEnv('bogus', storage)
    expect(storage.data.api_env).toBe('acceptance')
  })

  it('does not throw when storage throws', () => {
    expect(() => writeApiEnv('acceptance', throwingStorage())).not.toThrow()
  })
})

describe('readScoped / writeScoped / removeScoped', () => {
  it('reads and writes under the environment-scoped key', () => {
    const storage = stubStorage()
    writeScoped(ACCESS_TOKEN_KEY, 'acceptance', 'acc-token', storage)
    expect(storage.data['access_token:acceptance']).toBe('acc-token')
    expect(readScoped(ACCESS_TOKEN_KEY, 'acceptance', storage)).toBe('acc-token')
  })

  it('keeps the two environments apart', () => {
    const storage = stubStorage()
    writeScoped(ACCESS_TOKEN_KEY, 'production', 'prod-token', storage)
    writeScoped(ACCESS_TOKEN_KEY, 'acceptance', 'acc-token', storage)
    expect(readScoped(ACCESS_TOKEN_KEY, 'production', storage)).toBe('prod-token')
    expect(readScoped(ACCESS_TOKEN_KEY, 'acceptance', storage)).toBe('acc-token')
  })

  it('returns null for a key that was never written', () => {
    expect(readScoped(ACCESS_TOKEN_KEY, 'production', stubStorage())).toBeNull()
  })

  it('removes only the scoped key of the given environment', () => {
    const storage = stubStorage({
      'access_token:production': 'prod-token',
      'access_token:acceptance': 'acc-token',
    })
    removeScoped(ACCESS_TOKEN_KEY, 'production', storage)
    expect(readScoped(ACCESS_TOKEN_KEY, 'production', storage)).toBeNull()
    expect(readScoped(ACCESS_TOKEN_KEY, 'acceptance', storage)).toBe('acc-token')
  })

  it('degrades instead of throwing when storage throws', () => {
    // The first token read runs in a useState initialiser during the very first
    // render, where a throw would blank the app rather than log the user out.
    const storage = throwingStorage()
    expect(readScoped(ACCESS_TOKEN_KEY, 'production', storage)).toBeNull()
    expect(() => writeScoped(ACCESS_TOKEN_KEY, 'production', 'x', storage)).not.toThrow()
    expect(() => removeScoped(ACCESS_TOKEN_KEY, 'production', storage)).not.toThrow()
  })
})

describe('migrateLegacyKeys', () => {
  it('moves the unscoped tokens to :production and removes the originals', () => {
    const storage = stubStorage({ access_token: 'a1', refresh_token: 'r1' })
    migrateLegacyKeys(storage)
    expect(storage.data['access_token:production']).toBe('a1')
    expect(storage.data['refresh_token:production']).toBe('r1')
    expect(storage.getItem('access_token')).toBeNull()
    expect(storage.getItem('refresh_token')).toBeNull()
  })

  it('moves the unscoped recent-activity history to :production', () => {
    const history = JSON.stringify([{ url: '/publishers/1', pageType: 'publisher' }])
    const storage = stubStorage({ dooh_recent_activity: history })
    migrateLegacyKeys(storage)
    expect(storage.data['dooh_recent_activity:production']).toBe(history)
    expect(storage.getItem('dooh_recent_activity')).toBeNull()
  })

  it('is a no-op on a second call', () => {
    const storage = stubStorage({ access_token: 'a1', refresh_token: 'r1' })
    migrateLegacyKeys(storage)
    storage.setItem('access_token:production', 'a2')
    migrateLegacyKeys(storage)
    expect(storage.data['access_token:production']).toBe('a2')
    expect(storage.getItem('access_token')).toBeNull()
  })

  it('never overwrites an existing scoped key', () => {
    const storage = stubStorage({ access_token: 'legacy', 'access_token:production': 'current' })
    migrateLegacyKeys(storage)
    expect(storage.data['access_token:production']).toBe('current')
    expect(storage.getItem('access_token')).toBeNull()
  })

  it('leaves scoped keys for other environments untouched', () => {
    const storage = stubStorage({ access_token: 'a1', 'access_token:acceptance': 'acc' })
    migrateLegacyKeys(storage)
    expect(storage.data['access_token:production']).toBe('a1')
    expect(storage.data['access_token:acceptance']).toBe('acc')
  })

  it('does nothing when there is nothing to migrate', () => {
    const storage = stubStorage()
    migrateLegacyKeys(storage)
    expect(storage.data).toEqual({})
  })

  it('does not throw when storage throws', () => {
    expect(() => migrateLegacyKeys(throwingStorage())).not.toThrow()
  })
})

// The default storage argument is resolved inside a try/catch, so a context where
// merely touching localStorage throws (blocked site data, sandboxed iframe — here,
// the node test environment, which has no localStorage global) degrades to the
// default instead of throwing at module scope and blanking the app at boot.
describe('default storage', () => {
  it('readApiEnv falls back to production without throwing', () => {
    expect(readApiEnv()).toBe(DEFAULT_API_ENV)
  })

  it('writeApiEnv does not throw', () => {
    expect(() => writeApiEnv('acceptance')).not.toThrow()
  })

  it('migrateLegacyKeys does not throw', () => {
    expect(() => migrateLegacyKeys()).not.toThrow()
  })

  it('the scoped helpers degrade to a no-op store', () => {
    expect(readScoped(ACCESS_TOKEN_KEY, 'production')).toBeNull()
    expect(() => writeScoped(ACCESS_TOKEN_KEY, 'production', 'x')).not.toThrow()
    expect(() => removeScoped(ACCESS_TOKEN_KEY, 'production')).not.toThrow()
  })
})

describe('storedSessions', () => {
  it('lists every environment holding a token, with both of its tokens', () => {
    const storage = stubStorage({
      'access_token:production': 'prod-access',
      'refresh_token:production': 'prod-refresh',
      'refresh_token:acceptance': 'acc-refresh',
    })
    expect(storedSessions(storage)).toEqual([
      { env: 'production', accessToken: 'prod-access', refreshToken: 'prod-refresh' },
      { env: 'acceptance', accessToken: null, refreshToken: 'acc-refresh' },
    ])
  })

  it('leaves out an environment with no tokens', () => {
    const storage = stubStorage({ 'access_token:acceptance': 'acc-access' })
    expect(storedSessions(storage).map(s => s.env)).toEqual(['acceptance'])
  })

  it('is empty when nothing is stored or storage is blocked', () => {
    expect(storedSessions(stubStorage())).toEqual([])
    expect(storedSessions(throwingStorage())).toEqual([])
  })
})

describe('clearSignedInData', () => {
  it('removes the tokens and recent activity of every environment', () => {
    const storage = stubStorage({
      [scopedKey(ACCESS_TOKEN_KEY, 'production')]: 'a',
      [scopedKey(REFRESH_TOKEN_KEY, 'production')]: 'b',
      [scopedKey(RECENT_ACTIVITY_KEY, 'production')]: '[]',
      [scopedKey(ACCESS_TOKEN_KEY, 'acceptance')]: 'c',
      [scopedKey(REFRESH_TOKEN_KEY, 'acceptance')]: 'd',
      [scopedKey(RECENT_ACTIVITY_KEY, 'acceptance')]: '[]',
    })
    clearSignedInData(storage)
    expect(storage.data).toEqual({})
  })

  it('keeps the environment selection and the UI preferences', () => {
    const storage = stubStorage({
      [API_ENV_KEY]: 'acceptance',
      'dooh-metadata-page-size': '50',
      'dooh-metadata-map-provider': 'osm',
      [scopedKey(ACCESS_TOKEN_KEY, 'acceptance')]: 'c',
    })
    clearSignedInData(storage)
    expect(storage.data).toEqual({
      [API_ENV_KEY]: 'acceptance',
      'dooh-metadata-page-size': '50',
      'dooh-metadata-map-provider': 'osm',
    })
  })

  it('does not throw when storage is blocked', () => {
    expect(() => clearSignedInData(throwingStorage())).not.toThrow()
  })
})
