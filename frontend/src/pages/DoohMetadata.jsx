import { useState, useEffect, useRef, lazy, Suspense } from 'react'
import { useSearchParams, useLocation, useNavigate } from 'react-router-dom'
import { apiFetch } from '../api.js'
import Layout from '../components/Layout.jsx'
import { tableStyles as ts } from '../styles/tables.js'
import { tabStyles } from '../styles/tabs.js'
import { useDebounce } from '../hooks/useDebounce.js'
import { useCountries } from '../hooks/useGeoLookups.js'
import { canonicalCountryCode, countrySelectOptions } from '../utils/geoLookups.js'
import { fmtNamedId, fmtNameOrId, fmtStreet } from '../utils/format.js'
import ScreenStatusBadge from '../components/ScreenStatusBadge.jsx'
import { MAP_PROVIDER_IDS, DEFAULT_MAP_PROVIDER, GOOGLE_MAPS_AVAILABLE } from '../constants/mapConfig.js'

// Lazy-loaded so the map libraries stay out of the initial bundle and only
// download when the Map tab is opened.
const ScreenMap = lazy(() => import('../components/ScreenMap.jsx'))

// 9999, not 10000: the proxy caps limit there (`DoohMetadataMaxLimit`; it asks upstream for limit+1, which clamps at 10000)
const PAGE_SIZES = [10, 20, 50, 100, 500, 1000, 2000, 5000, 9999]
const MAP_PROVIDER_STORAGE_KEY = 'dooh-metadata-map-provider'

// 10000 was the largest size before the cap moved to 9999; a bookmark or stored choice still
// carrying it keeps the largest page instead of falling back to the default.
const LEGACY_MAX_PAGE_SIZE = 10000

function knownLimit(n) {
  return n === LEGACY_MAX_PAGE_SIZE ? PAGE_SIZES[PAGE_SIZES.length - 1] : n
}

function limitFromParams(searchParams) {
  const fromUrl = knownLimit(Number(searchParams.get('limit')))
  if (PAGE_SIZES.includes(fromUrl)) return fromUrl
  const fromStorage = knownLimit(Number(localStorage.getItem('dooh-metadata-page-size')))
  return PAGE_SIZES.includes(fromStorage) ? fromStorage : 20
}

// A provider is only usable if it's known and actually configured — a shared
// ?mapProvider=google URL (or stale localStorage) must not select Google on a
// build with no API key, or the switcher would disagree with what renders.
function isUsableProvider(id) {
  if (!MAP_PROVIDER_IDS.includes(id)) return false
  return id !== 'google' || GOOGLE_MAPS_AVAILABLE
}

// URL wins, then the remembered choice, then the default.
function mapProviderFromParams(searchParams) {
  const fromUrl = searchParams.get('mapProvider')
  if (isUsableProvider(fromUrl)) return fromUrl
  const fromStorage = localStorage.getItem(MAP_PROVIDER_STORAGE_KEY)
  return isUsableProvider(fromStorage) ? fromStorage : DEFAULT_MAP_PROVIDER
}

export default function DoohMetadata() {
  const [searchParams, setSearchParams] = useSearchParams()
  const location = useLocation()
  const navigate = useNavigate()
  const activeTab = location.pathname.endsWith('/map') ? 'map' : 'table'

  const [user, setUser] = useState(null)
  const [items, setItems] = useState([])
  const [hasMore, setHasMore] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [previewUrl, setPreviewUrl] = useState(null)

  // Initialise from URL; fall back to localStorage / defaults
  const [country, setCountry] = useState(searchParams.get('country') ?? '')
  const [publisherId, setPublisherId] = useState(searchParams.get('publisherId') ?? '')
  // Fix #4: parseInt guards against NaN from malformed ?page=abc.
  const [page, setPage] = useState(() => {
    const n = parseInt(searchParams.get('page'), 10)
    return isNaN(n) || n < 1 ? 1 : n
  })
  const [limit, setLimit] = useState(() => limitFromParams(searchParams))
  const [mapProvider, setMapProvider] = useState(() => mapProviderFromParams(searchParams))

  const debouncedPublisherId = useDebounce(publisherId, 300)

  // The filters the page number was last chosen for. Seeded with the initial
  // values so a shared URL with page > 1 isn't immediately reset to 1.
  const pageFilters = useRef({ country, publisherId: debouncedPublisherId })

  useEffect(() => {
    apiFetch('/user/details').then(r => r.json()).then(setUser).catch(() => {})
  }, [])

  // Reset to page 1 when filters change (not on mount). Compares against the
  // previous values rather than a "first run" flag: a flag reset in a cleanup
  // is also reset before every dependency-change re-run, so it never reached
  // setPage(1). With values, a mount and React StrictMode's remount see
  // unchanged filters and keep the page.
  useEffect(() => {
    const prev = pageFilters.current
    if (prev.country === country && prev.publisherId === debouncedPublisherId) return
    pageFilters.current = { country, publisherId: debouncedPublisherId }
    setPage(1)
  }, [country, debouncedPublisherId])

  // Sync state → URL (replace so filter-typing doesn't pollute history)
  useEffect(() => {
    const next = new URLSearchParams()
    if (country) next.set('country', country)
    if (debouncedPublisherId) next.set('publisherId', debouncedPublisherId)
    next.set('limit', String(limit))
    if (page > 1) next.set('page', String(page))
    if (mapProvider !== DEFAULT_MAP_PROVIDER) next.set('mapProvider', mapProvider)
    setSearchParams(next, { replace: true })
  }, [page, limit, country, debouncedPublisherId, mapProvider])

  // Fetch (table tab only — the Map tab fetches its own set in ScreenMap)
  useEffect(() => {
    if (activeTab === 'map') return
    setLoading(true)
    setError('')

    let path = `/dooh-metadata?page=${page}&limit=${limit}`
    if (country) path += `&country=${encodeURIComponent(country)}`
    if (debouncedPublisherId) path += `&publisherId=${encodeURIComponent(debouncedPublisherId)}`

    const controller = new AbortController()
    apiFetch(path, { signal: controller.signal })
      .then(r => {
        // Fix #2: surface HTTP errors instead of letting .json() throw a
        // SyntaxError on the empty body the backend forwards for non-200s.
        if (!r.ok) throw new Error(`HTTP ${r.status}`)
        return r.json()
      })
      .then(data => {
        setItems(data.items ?? [])
        setHasMore(data.has_more ?? false)
        setLoading(false)
      })
      .catch(err => {
        if (err.name !== 'AbortError') setError('Failed to load DOOH metadata.')
        setLoading(false)
      })
    return () => controller.abort()
  }, [page, country, debouncedPublisherId, limit, activeTab])

  function handleLimitChange(e) {
    const val = Number(e.target.value)
    localStorage.setItem('dooh-metadata-page-size', val)
    setLimit(val)
    setPage(1)
  }

  function handleMapProviderChange(id) {
    localStorage.setItem(MAP_PROVIDER_STORAGE_KEY, id)
    setMapProvider(id)
  }

  function fmt(v, fallback = '—') {
    return v != null && v !== '' ? v : fallback
  }

  function fmtSize(w, h) {
    if (w == null || h == null) return '—'
    return `${w}×${h}`
  }

  function fmtDuration(min, max) {
    if (min == null && max == null) return '—'
    return `${min ?? '?'}–${max ?? '?'} s`
  }

  function fmtCpm(cpm, currency) {
    if (cpm == null) return '—'
    return currency ? `${cpm} ${currency}` : String(cpm)
  }

  function fmtImpressions(v) {
    if (v == null) return '—'
    return Number(v).toLocaleString()
  }

  function fmtLocation(lat, lon) {
    if (lat == null || lon == null) return '—'
    return `${lat}, ${lon}`
  }

  function fmtAllowedContent(arr) {
    if (!arr || arr.length === 0) return '—'
    return arr.join(', ')
  }

  function fmtMultipliers(arr) {
    if (!arr || arr.length === 0) return '—'
    return `${arr.length} rule${arr.length !== 1 ? 's' : ''}`
  }

  const mapView = (
    <Suspense fallback={<p style={s.info}>Loading map…</p>}>
      <ScreenMap
        country={country}
        publisherId={debouncedPublisherId}
        provider={mapProvider}
        onProviderChange={handleMapProviderChange}
      />
    </Suspense>
  )

  const tableView = (
    <>
      {error && <p style={s.error}>{error}</p>}
      {loading && <p style={s.info}>Loading…</p>}
      {!loading && items.length === 0 && !error && <p style={s.info}>No records found.</p>}

      {!loading && items.length > 0 && (
        <>
          <div style={ts.tableWrapper}>
            <table style={ts.table}>
              <thead>
                <tr>
                  <th style={ts.thCompact}>Screen ID</th>
                  <th style={ts.thCompact}>Status</th>
                  <th style={ts.thCompact}>Publisher</th>
                  <th style={ts.thCompact}>Placement</th>
                  <th style={ts.thCompact}>Country</th>
                  <th style={ts.thCompact}>City</th>
                  <th style={ts.thCompact}>Region</th>
                  <th style={ts.thCompact}>ZIP</th>
                  <th style={ts.thCompact}>Address</th>
                  <th style={ts.thCompact}>Venue Type</th>
                  <th style={ts.thCompact}>Location</th>
                  <th style={ts.thCompact}>Size (px)</th>
                  <th style={ts.thCompact}>Resolution</th>
                  <th style={ts.thCompact}>Duration</th>
                  <th style={ts.thCompact}>CPM</th>
                  <th style={ts.thCompact}>Est. Impr/wk</th>
                  <th style={ts.thCompact}>Multiplier Vendor</th>
                  <th style={ts.thCompact}>Multiplier Src</th>
                  <th style={ts.thCompact}>Venue Taxonomy</th>
                  <th style={ts.thCompact}>Allowed Content</th>
                  <th style={ts.thCompact}>Multipliers</th>
                  <th style={ts.thCompact}>Screen Image</th>
                </tr>
              </thead>
              <tbody>
                {items.map((item, i) => (
                  // `id` is the row's own key; `screen_id` is only unique within a placement.
                  <tr key={item.id} style={i % 2 !== 0 ? ts.rowAlt : undefined}>
                    <td style={ts.tdCompact}>{fmt(item.screen_id)}</td>
                    <td style={ts.tdCompact}><ScreenStatusBadge status={item.status} /></td>
                    <td style={ts.tdCompact}>{fmtNamedId(item.publisher_name, item.publisher_id)}</td>
                    <td style={ts.tdCompact}>{fmtNamedId(item.placement_name, item.placement_id)}</td>
                    <td style={ts.tdCompact}>{fmtNamedId(item.country_name, item.country_code)}</td>
                    <td style={ts.tdCompact}>{fmt(item.city)}</td>
                    <td style={ts.tdCompact}>{fmt(item.region)}</td>
                    <td style={ts.tdCompact}>{fmt(item.zip)}</td>
                    <td style={ts.tdCompact}>{fmtStreet(item.street, item.street_number)}</td>
                    <td style={ts.tdCompact}>{fmtNameOrId(item.venue_type_name, item.venue_type_id)}</td>
                    <td style={ts.tdCompact}>{fmtLocation(item.lat, item.lon)}</td>
                    <td style={ts.tdCompact}>{fmtSize(item.width, item.height)}</td>
                    <td style={ts.tdCompact}>{fmtSize(item.resolution_width, item.resolution_height)}</td>
                    <td style={ts.tdCompact}>{fmtDuration(item.min_duration, item.max_duration)}</td>
                    <td style={ts.tdCompact}>{fmtCpm(item.cpm, item.currency_code)}</td>
                    <td style={ts.tdCompact}>{fmtImpressions(item.estimated_weekly_impressions)}</td>
                    <td style={ts.tdCompact}>{fmt(item.multiplier_vendor)}</td>
                    <td style={ts.tdCompact}>{fmt(item.multiplier_source_type_id)}</td>
                    <td style={ts.tdCompact}>{fmtNameOrId(item.venue_type_tax_name, item.venue_type_tax_id)}</td>
                    <td style={ts.tdCompact}>{fmtAllowedContent(item.allowed_content)}</td>
                    <td style={ts.tdCompact}>{fmtMultipliers(item.dooh_multipliers)}</td>
                    <td style={ts.tdCompact}>
                      {item.screen_image_url
                        ? <button style={s.viewBtn} onClick={() => setPreviewUrl(item.screen_image_url)}>View</button>
                        : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div style={{ ...ts.pagination, justifyContent: 'space-between' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '1rem' }}>
              <button style={page === 1 ? s.pageBtnOff : ts.pageBtn} onClick={() => setPage(1)} disabled={page === 1}>First</button>
              <button style={page === 1 ? s.pageBtnOff : ts.pageBtn} onClick={() => setPage(p => p - 1)} disabled={page === 1}>Prev</button>
              <span style={ts.pageInfo}>Page {page}</span>
              <button style={!hasMore ? s.pageBtnOff : ts.pageBtn} onClick={() => setPage(p => p + 1)} disabled={!hasMore}>Next</button>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
              <span style={ts.pageInfo}>Rows per page:</span>
              <select style={s.pageSizeSelect} value={limit} onChange={handleLimitChange}>
                {PAGE_SIZES.map(n => <option key={n} value={n}>{n}</option>)}
              </select>
            </div>
          </div>
        </>
      )}
    </>
  )

  return (
    <Layout user={user}>
      <main style={s.main}>
        <h1 style={s.heading}>DOOH Metadata</h1>

        <div style={tabStyles.tabBar}>
          <button
            style={activeTab === 'table' ? tabStyles.tabActive : tabStyles.tab}
            onClick={() => navigate({ pathname: '/dooh-metadata', search: location.search })}
          >
            Table
          </button>
          <button
            style={activeTab === 'map' ? tabStyles.tabActive : tabStyles.tab}
            onClick={() => navigate({ pathname: '/dooh-metadata/map', search: location.search })}
          >
            Map
          </button>
        </div>

        <div style={s.filters}>
          <CountryFilter value={country} onChange={setCountry} style={s.input} />
          <input
            style={s.input}
            placeholder="Publisher ID"
            type="number"
            value={publisherId}
            onChange={e => setPublisherId(e.target.value)}
          />
        </div>

        {activeTab === 'map' ? mapView : tableView}
      </main>

      {previewUrl && (
        <div style={s.overlay} onClick={() => setPreviewUrl(null)}>
          <div style={s.previewModal} onClick={e => e.stopPropagation()}>
            <button style={s.closeBtn} onClick={() => setPreviewUrl(null)}>×</button>
            <img
              src={previewUrl}
              alt="Screen preview"
              style={s.previewImg}
              onError={e => { e.target.style.display = 'none' }}
            />
          </div>
        </div>
      )}
    </Layout>
  )
}

// Country filter, backed by the countries lookup. A select emits discrete values, so the page
// uses `country` undebounced. Its controlled value is the catalogue's own code, so an old shared
// `?country=nl` link selects `NL`; the URL and the request keep the value as it came, as before.
// If the lookup fails (a gateway 403, say) it falls back to the free-text input it replaced.
function CountryFilter({ value, onChange, style }) {
  const { countries, error } = useCountries()
  if (error) return <CountryTextFilter value={value} onChange={onChange} style={style} />
  return (
    <select style={style} value={canonicalCountryCode(countries, value)} onChange={e => onChange(e.target.value)}>
      <option value="">All countries</option>
      {countrySelectOptions(countries, value).map(opt => (
        <option key={opt.value} value={opt.value}>{opt.label}</option>
      ))}
    </select>
  )
}

// The text fallback debounces its own keystrokes (300ms, as the old text filter did) before
// reporting them: every change of `country` resets the page, rewrites the URL and refetches the
// table and the map, and although the browser aborts the superseded fetches, the Go proxy and
// upstream still run each of them to completion. `value` seeds the input once; the page never
// changes `country` from outside while the fallback is shown. Its placeholder and title say the list
// could not be loaded, as the screen form's fallback note does.
function CountryTextFilter({ value, onChange, style }) {
  const [text, setText] = useState(value)
  const debounced = useDebounce(text, 300)
  useEffect(() => {
    if (debounced !== value) onChange(debounced)
  }, [debounced, value, onChange])
  return (
    <input
      style={style}
      placeholder="Country code (list unavailable)"
      title="The country list could not be loaded — type the two-letter code (e.g. NL)."
      value={text}
      onChange={e => setText(e.target.value)}
    />
  )
}

const s = {
  main: { padding: '2rem 1.5rem' },
  heading: { margin: '0 0 1.5rem', fontSize: '1.375rem', fontWeight: 600, color: '#111827' },
  filters: { display: 'flex', gap: '0.75rem', marginBottom: '1.25rem', flexWrap: 'wrap' },
  input: {
    padding: '0.4rem 0.75rem',
    border: '1px solid #d1d5db',
    borderRadius: 4,
    fontSize: '0.875rem',
    width: 180,
  },
  info: { color: '#6b7280', fontSize: '0.9rem' },
  error: { color: '#b91c1c', fontSize: '0.9rem' },
  viewBtn: { background: 'none', border: 'none', color: '#2563eb', cursor: 'pointer', fontSize: '0.875rem', padding: 0, textDecoration: 'underline' },
  pageSizeSelect: { padding: '0.35rem 0.5rem', border: '1px solid #d1d5db', borderRadius: 4, fontSize: '0.875rem', cursor: 'pointer' },
  pageBtnOff: { padding: '0.375rem 0.875rem', background: '#1a1a2e', color: '#fff', border: 'none', borderRadius: 4, fontSize: '0.8125rem', opacity: 0.35, cursor: 'not-allowed' },
  overlay: { position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000 },
  previewModal: { position: 'relative', background: '#fff', borderRadius: 8, padding: '1rem', boxShadow: '0 8px 32px rgba(0,0,0,0.2)' },
  closeBtn: { position: 'absolute', top: '0.5rem', right: '0.75rem', background: 'none', border: 'none', fontSize: '1.5rem', cursor: 'pointer', lineHeight: 1, color: '#6b7280' },
  previewImg: { display: 'block', maxWidth: '80vw', maxHeight: '75vh', borderRadius: 4 },
}
