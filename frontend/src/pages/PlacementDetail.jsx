import { useState, useEffect, useRef } from 'react'
import { useParams, useLocation, useNavigate, Link, useSearchParams } from 'react-router-dom'
import { apiFetch } from '../api.js'
import { useRecentActivity } from '../hooks/useRecentActivity.js'
import Layout from '../components/Layout.jsx'
import { StatusBadge } from '../components/StatusBadge.jsx'
import ScreenStatusBadge from '../components/ScreenStatusBadge.jsx'
import ReportingTab from '../components/ReportingTab.jsx'
import EditPlacementModal from '../components/EditPlacementModal.jsx'
import DeleteScreensModal from '../components/DeleteScreensModal.jsx'
import PaginationControls from '../components/PaginationControls.jsx'
import { tabStyles } from '../styles/tabs.js'
import { tableStyles } from '../styles/tables.js'
import { useDebounce } from '../hooks/useDebounce.js'
import { formatApiError, labelBatchErrors } from '../utils/formatApiError.js'
import { fmtStreet, isBlank } from '../utils/format.js'
import {
  SCREEN_STATUS_OPTIONS, DEFAULT_SCREEN_STATUS_FILTER, DELETED_STATUS, NON_WRITTEN_KEYS, screensQuery, outOfRangeFields, playerNameTooLong,
  MAX_PLAYER_ID_LENGTH, LAT_BOUNDS, LON_BOUNDS, MAX_STREET_LENGTH, MAX_STREET_NUMBER_LENGTH,
  MIN_CPM, AVG_WEEKLY_AUDIENCE_BOUNDS, MAX_PLAYER_NAME_LENGTH,
} from '../utils/screenStatus.js'
import {
  canonicalCountryCode, canonicalStateCode, countrySelectOptions, stateSelectOptions, stateMatchesCountry, stateCodeAfterCountryChange,
} from '../utils/geoLookups.js'
import { useCountries, useStates } from '../hooks/useGeoLookups.js'

const SCREEN_FIELDS = [
  ['ID',                  'id',                 false, undefined, false],
  ['Publisher ID',        'publisher_id',        false, undefined, false],
  ['Placement ID',        'placement_id',        false, undefined, false],
  ['Placement Name',      'placement_name',      false, undefined, false],
  ['Player ID',           'player_id',           true,  'text',   true],
  ['Player Name',         'player_name',         true,  'text',   false],
  ['Status',              'status',              true,  'text',   false],
  ['Device ID',           'device_id',           true,  'text',   false],
  ['Screen Image URL',    'screen_img_url',      true,  'text',   false],
  ['Orientation',         'orientation',         true,  'text',   false],
  ['Resolution Width',    'resolution_width',    true,  'number', true],
  ['Resolution Height',   'resolution_height',   true,  'number', true],
  ['Venue Type ID',       'venue_type_id',       true,  'number', true,  'venueTypeId'],
  ['Venue Type Tax',      'venue_type_tax',      true,  'text',   true],
  ['Latitude',            'lat',                 true,  'number', true],
  ['Longitude',           'lon',                 true,  'number', true],
  ['Country Code',        'country_code',        true,  'text',   true,  'countryCode'],
  ['State Code',          'state_code',          true,  'text',   true,  'stateCode'],
  ['Region',              'region',              true,  'text',   false],
  ['City',                'city',                true,  'text',   true],
  ['Zip',                 'zip',                 true,  'text',   false],
  ['Street',              'street',              true,  'text',   false],
  ['Street No.',          'street_number',       true,  'text',   false],
  ['Width (cm)',          'width',               true,  'number', false],
  ['Height (cm)',         'height',              true,  'number', false],
  ['Min Duration (s)',    'min_duration',        true,  'number', false],
  ['Max Duration (s)',    'max_duration',        true,  'number', false],
  ['Avg Weekly Audience', 'avg_weekly_audience', true,  'number', false],
  ['CPM',                 'cpm',                 true,  'number', true,  'pricePair'],
  ['Currency Code',       'currency_code',       true,  'text',   true,  'pricePair'],
  ['Allowed Content',     'allowed_content',     true,  'text',   true],
  ['Multiplier Source Type', 'multiplier_source_type_name', false, undefined, false],
  ['Multiplier Vendor',   'multiplier_vendor',   false, undefined, false],
]

const REQUIRED_FIELDS = new Set(
  SCREEN_FIELDS.filter(([,,,, req]) => req).map(([, key]) => key)
)

const FIELD_HELP = {
  venueTypeId: {
    text: 'Type of out-of-home venue. The taxonomy to be used is defined by the venueTypeTax field.',
    link: 'https://github.com/openooh/venue-taxonomy/blob/main/specification-1.1.md',
    linkLabel: 'OpenOOH Venue Taxonomy 1.1',
  },
  countryCode: {
    text: 'Country of the screen, picked from the platform\'s country list (ISO 3166-1 alpha-2 codes, e.g. US, FR, NL). Changing it clears a state that belongs to another country.',
  },
  stateCode: {
    text: 'State or province of the screen, picked from the selected country\'s states and sent as its ISO 3166-2 code (e.g. NL-NH). Required; Region is derived from it.',
  },
  // required here even though upstream accepts neither half and stores 1 USD (SSP-1133): the
  // form always sends an explicit price rather than relying on that default
  pricePair: {
    text: 'Floor price per thousand impressions and its ISO 4217 currency code (e.g. USD, EUR). New screens start at 1 USD.',
  },
}

const FIELD_OPTIONS = {
  orientation: ['', 'landscape', 'portrait', 'square'],
  status: ['active', 'inactive', DELETED_STATUS],
}

// `deleted` is an edit-only option: a screen cannot sensibly be born deleted, and upstream rejects
// the next POST of a soft-deleted player_id as a duplicate
const CREATE_STATUS_OPTIONS = FIELD_OPTIONS.status.filter(opt => opt !== DELETED_STATUS)

// not offered by the create/edit forms: upstream derives orientation from the resolution and,
// since SSP-1202, region from state_code (a region in a request body is ignored), and device_id
// is not edited here. All three still show in the grid and the view modal, and a Save keeps
// their stored values, because editValues starts as a copy of the whole screen
const FORM_HIDDEN_FIELDS = new Set(['orientation', 'device_id', 'region'])

function optionsFor(field, createMode) {
  if (field === 'status' && createMode) return CREATE_STATUS_OPTIONS
  return FIELD_OPTIONS[field]
}

// Missing required fields and out-of-range ones are both reported as red inputs, but they read
// differently to a user, so the message names which happened.
function validationMessage(errors) {
  const parts = []
  if (Object.values(errors).some(reason => reason === true)) parts.push('Please fill in all required fields (marked with *).')
  const outOfRange = Object.keys(errors).filter(field => errors[field] === 'range')
  if (errors.state_code === 'mismatch') parts.push('State code must belong to the selected country (its first two letters must equal the country code).')
  if (outOfRange.length > 0) parts.push(`Out of range: ${outOfRange.join(', ')} — latitude within ±${LAT_BOUNDS[1]}, longitude within ±${LON_BOUNDS[1]}, player id at most ${MAX_PLAYER_ID_LENGTH} characters, street at most ${MAX_STREET_LENGTH} characters, street number at most ${MAX_STREET_NUMBER_LENGTH} characters, CPM at least ${MIN_CPM}, avg weekly audience between ${AVG_WEEKLY_AUDIENCE_BOUNDS[0].toLocaleString('en-US')} and ${AVG_WEEKLY_AUDIENCE_BOUNDS[1].toLocaleString('en-US')}, player name at most ${MAX_PLAYER_NAME_LENGTH} characters.`)
  return parts.join(' ')
}

function coerceTypes(vals) {
  const intFields = ['publisher_id', 'placement_id', 'resolution_width', 'resolution_height', 'venue_type_id', 'width', 'height', 'min_duration', 'max_duration']
  const floatFields = ['lat', 'lon', 'avg_weekly_audience', 'cpm']
  const out = { ...vals }
  for (const f of intFields) {
    if (out[f] === '' || out[f] == null) { out[f] = null; continue }
    const n = parseInt(out[f], 10)
    out[f] = isNaN(n) ? null : n
  }
  for (const f of floatFields) {
    if (out[f] === '' || out[f] == null) { out[f] = null; continue }
    const n = parseFloat(out[f])
    out[f] = isNaN(n) ? null : n
  }
  return out
}

// Mirrors the upstream placement.dooh.delete.selector.limit (PlacementDoohsDto.MAX_ITEMS),
// which the Go proxy also enforces. Selection stops here rather than at the confirmation
// dialog, so the user can never build a selection the delete would refuse.
const MAX_DELETE_IDS = 1000

export default function PlacementDetail() {
  const { publisherId, placementId } = useParams()
  const location = useLocation()
  const navigate = useNavigate()
  const activeTab = location.pathname.endsWith('/reporting') ? 'reporting' : 'screens'

  const { recordVisit } = useRecentActivity()

  const [user, setUser] = useState(null)
  const [publisherName, setPublisherName] = useState(location.state?.publisherName ?? '')
  const [fetchedPlacement, setFetchedPlacement] = useState(null)
  const placement = fetchedPlacement ?? location.state?.placement ?? null
  const placementName = placement?.name ?? `Placement ${placementId}`

  // screens tab
  const [doohSettings, setDoohSettings] = useState([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const [search, setSearch] = useState('')
  const committedSearch = useDebounce(search, 300)
  const [statusFilter, setStatusFilter] = useState(DEFAULT_SCREEN_STATUS_FILTER)
  const [stateCodeFilter, setStateCodeFilter] = useState('')
  const committedStateCode = useDebounce(stateCodeFilter, 300)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const limit = 20
  const [screensCsvLoading, setScreensCsvLoading] = useState(false)
  const screensCsvInFlightRef = useRef(false)
  const [screensTick, setScreensTick] = useState(0)

  // screens selection mode
  const [selectMode, setSelectMode] = useState(false)
  const [selected, setSelected] = useState(() => new Map())
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false)
  const headerCbRef = useRef(null)

  const [editPlacementOpen, setEditPlacementOpen] = useState(false)

  // screen detail modal
  const [selectedScreen, setSelectedScreen] = useState(null)
  const [hoveredScreenId, setHoveredScreenId] = useState(null)
  const [editMode, setEditMode] = useState(false)
  const [editValues, setEditValues] = useState({})
  const [saveLoading, setSaveLoading] = useState(false)
  const [saveError, setSaveError] = useState('')
  const [createMode, setCreateMode] = useState(false)
  const [validationErrors, setValidationErrors] = useState({})
  const [helpOpen, setHelpOpen] = useState(null)
  const [searchParams, setSearchParams] = useSearchParams()
  const [copiedVast, setCopiedVast] = useState(false)
  const autoOpenAttemptedRef = useRef(false)
  const newScreenInitRef = useRef(false)
  const copiedVastTimerRef = useRef(null)

  useEffect(() => {
    apiFetch('/user/details')
      .then(res => res.json())
      .then(setUser)
      .catch(() => {})
  }, [])

  useEffect(() => {
    if (!publisherName) return
    if (!placement?.name) return
    const url = activeTab === 'reporting'
      ? `/publishers/${publisherId}/placements/${placementId}/reporting`
      : `/publishers/${publisherId}/placements/${placementId}`
    recordVisit({
      url,
      pageType: activeTab,
      publisher: { name: publisherName, id: publisherId },
      placement: { name: placement.name, id: placementId },
    })
  }, [publisherName, activeTab, placement?.name])

  useEffect(() => {
    if (publisherName) return
    apiFetch(`/publishers/${publisherId}`)
      .then(res => res.json())
      .then(data => { if (data.name) setPublisherName(data.name) })
      .catch(() => {})
  }, [publisherId])

  useEffect(() => {
    const controller = new AbortController()
    apiFetch(`/publishers/${publisherId}/placements/${placementId}`, { signal: controller.signal })
      .then(r => r.json())
      .then(pl => { if (pl?.id) setFetchedPlacement(pl) })
      .catch(() => {})
    return () => controller.abort()
  }, [publisherId, placementId])

  useEffect(() => { setPage(1) }, [committedSearch, statusFilter, committedStateCode])

  const initialScreenId = searchParams.get('screen')

  useEffect(() => {
    if (!initialScreenId) {
      newScreenInitRef.current = false
      return
    }
    if (initialScreenId === 'new') {
      if (!newScreenInitRef.current) {
        newScreenInitRef.current = true
        setCreateMode(true)
        setEditValues({
          publisher_id: publisherId,
          placement_id: placementId,
          status: 'active',
          venue_type_tax: 'OpenOOH Venue Taxonomy 1.1',
          allowed_content: 'VIDEO',
          resolution_width: 1920,
          resolution_height: 1080,
          // upstream's own SSP-1133 default, shown so the user sees the price the screen gets
          cpm: 1,
          currency_code: 'USD',
        })
        setValidationErrors({})
        setSaveError('')
      }
      return
    }
    if (autoOpenAttemptedRef.current || loading) return
    const found = doohSettings.find(sc => String(sc.id) === initialScreenId)
    if (found) {
      autoOpenAttemptedRef.current = true
      setSelectedScreen(found)
      return
    }
    autoOpenAttemptedRef.current = true
    apiFetch(screenPath(initialScreenId))
      .then(res => {
        if (!res.ok) { autoOpenAttemptedRef.current = false; return null }
        return res.json()
      })
      .then(data => { if (data?.dooh_setting) setSelectedScreen(data.dooh_setting) })
      .catch(() => { autoOpenAttemptedRef.current = false })
  }, [loading, doohSettings, initialScreenId, publisherId, placementId])

  useEffect(() => {
    setCopiedVast(false)
    return () => { if (copiedVastTimerRef.current) clearTimeout(copiedVastTimerRef.current) }
  }, [selectedScreen])

  function screensPath(forPage, forLimit) {
    return `/publishers/${publisherId}/placements/${placementId}/dooh-settings` +
      screensQuery({ page: forPage, limit: forLimit, search: committedSearch, status: statusFilter, stateCode: committedStateCode })
  }

  function screenPath(id) {
    return `/publishers/${publisherId}/placements/${placementId}/dooh-settings/${id}`
  }

  useEffect(() => {
    if (activeTab !== 'screens') return
    setLoading(true)
    setError('')

    const controller = new AbortController()
    apiFetch(screensPath(page, limit), { signal: controller.signal })
      .then(res => res.json())
      .then(data => {
        setDoohSettings(data.dooh_settings ?? [])
        setTotal(data.total ?? 0)
        setLoading(false)
      })
      .catch(err => {
        if (err.name === 'AbortError') return
        if (err.message !== 'Unauthorized') {
          setError('Failed to load screens.')
          setDoohSettings([])
        }
        setLoading(false)
      })
    return () => controller.abort()
  }, [publisherId, placementId, page, committedSearch, statusFilter, committedStateCode, activeTab, screensTick])

  const totalPages = Math.ceil(total / limit)

  // Selection is scoped to one placement's screens. React Router renders the same
  // PlacementDetail element for all three routes, so it is not remounted when only the
  // path params change — reset on publisher/placement navigation as well as on tab change,
  // or a confirmed delete could list the previous placement's screens.
  useEffect(() => {
    setSelectMode(false)
    setSelected(new Map())
    setDeleteConfirmOpen(false)
  }, [activeTab, publisherId, placementId])

  // The delete is capped at MAX_DELETE_IDS, so selection stops there rather than letting
  // the user build a selection the confirmation dialog would refuse to act on.
  function toggleSelected(sc) {
    setSelected(prev => {
      const next = new Map(prev)
      if (next.has(sc.id)) next.delete(sc.id)
      else if (next.size < MAX_DELETE_IDS) next.set(sc.id, sc)
      return next
    })
  }

  function togglePageSelection() {
    setSelected(prev => {
      const next = new Map(prev)
      const allSelected = doohSettings.length > 0 && doohSettings.every(sc => next.has(sc.id))
      for (const sc of doohSettings) {
        if (allSelected) next.delete(sc.id)
        else if (!next.has(sc.id) && next.size < MAX_DELETE_IDS) next.set(sc.id, sc)
      }
      return next
    })
  }

  function handleDeleted(ids) {
    setSelected(prev => {
      const next = new Map(prev)
      for (const id of ids) next.delete(id)
      return next
    })
    setDeleteConfirmOpen(false)
    // Always go back to page 1: selection spans pages, so a delete can empty the current
    // page or shrink the total below it, and PaginationControls only renders when the page
    // has rows — the user would be stranded on "No screens found." with no way back.
    if (page !== 1) setPage(1)
    else setScreensTick(t => t + 1)
  }

  const pageAllSelected = doohSettings.length > 0 && doohSettings.every(sc => selected.has(sc.id))
  const pageSomeSelected = doohSettings.some(sc => selected.has(sc.id))

  useEffect(() => {
    if (headerCbRef.current) headerCbRef.current.indeterminate = pageSomeSelected && !pageAllSelected
    // doohSettings and selectMode are deps because the header <th> unmounts while loading
    // and when select mode is off, so a fresh checkbox (indeterminate === false) mounts on
    // every page/search/filter change and every time select mode is turned back on.
  }, [pageSomeSelected, pageAllSelected, selectMode, doohSettings])

  function fmt(v, fallback = '—') {
    return v || fallback
  }

  async function downloadScreensCSV() {
    if (screensCsvInFlightRef.current) return
    screensCsvInFlightRef.current = true
    setScreensCsvLoading(true)
    try {
      const all = []
      let p = 1
      let total = Infinity
      while (all.length < total) {
        const res = await apiFetch(screensPath(p, 100))
        const data = await res.json()
        all.push(...(data.dooh_settings ?? []))
        total = data.total ?? all.length
        p++
      }
      const cols = ['id', 'publisher_id', 'placement_id', 'placement_name', 'player_id', 'player_name', 'status', 'device_id', 'screen_img_url', 'orientation', 'resolution_width', 'resolution_height', 'venue_type_id', 'venue_type_tax', 'lat', 'lon', 'country_code', 'state_code', 'region', 'city', 'zip', 'street', 'street_number', 'width', 'height', 'min_duration', 'max_duration', 'avg_weekly_audience', 'cpm', 'currency_code', 'allowed_content', 'multiplier_source_type_id', 'multiplier_source_type_name', 'multiplier_vendor']
      const esc = v => `"${String(v ?? '').replace(/"/g, '""')}"`
      const csv = [cols.join(','), ...all.map(row => cols.map(c => esc(row[c])).join(','))].join('\n')
      const now = new Date()
      const ts = now.getFullYear().toString() +
        String(now.getMonth() + 1).padStart(2, '0') +
        String(now.getDate()).padStart(2, '0') + 'T' +
        String(now.getHours()).padStart(2, '0') +
        String(now.getMinutes()).padStart(2, '0') +
        String(now.getSeconds()).padStart(2, '0')
      const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }))
      const a = document.createElement('a')
      a.href = url
      a.download = `placement_${placementId}_screen_data_${ts}.csv`
      a.style.display = 'none'
      document.body.appendChild(a)
      a.click()
      document.body.removeChild(a)
      URL.revokeObjectURL(url)
    } catch (err) {
      if (err.message !== 'Unauthorized') setError('Failed to download screens CSV.')
    } finally {
      screensCsvInFlightRef.current = false
      setScreensCsvLoading(false)
    }
  }

  function closeModal() {
    setSelectedScreen(null)
    setCreateMode(false)
    setEditValues({})
    setValidationErrors({})
    setHelpOpen(null)
    setSaveError('')
    setSearchParams({}, { replace: true })
  }

  function handleCopyVastTag() {
    const { publisher_id, placement_id, player_id } = selectedScreen
    const vastUrl = `https://ad.360yield.com/${publisher_id}/advast?p=${placement_id}&player_id=${encodeURIComponent(player_id)}&dooh_multiplier=1`
    navigator.clipboard.writeText(vastUrl).catch(() => {})
    if (copiedVastTimerRef.current) clearTimeout(copiedVastTimerRef.current)
    setCopiedVast(true)
    copiedVastTimerRef.current = setTimeout(() => setCopiedVast(false), 2000)
  }

  function handleEdit() {
    setEditValues({ ...selectedScreen })
    setEditMode(true)
    setSaveError('')
  }

  // Trimmed, not a bare `=== ''`: player_id, venue_type_tax, country_code, city and
  // allowed_content are `@NotBlank` upstream, so a whitespace-only value is rejected by
  // `@Valid` — a 400 reported on the bare property name, naming no screen.
  //
  // `outOfRangeFields` is the same rule set the bulk soft delete pre-checks, and for the same
  // reason: lat/lon/player_id/street/street_number/cpm/avg_weekly_audience carry bean-validation
  // bounds that fail that identical unattributable way, so this form decides them from data already
  // in hand rather than sending a value that comes back as a 400 naming no screen.
  function validateFields(values) {
    const errors = {}
    for (const field of REQUIRED_FIELDS) {
      if (isBlank(values[field])) errors[field] = true
    }
    for (const field of outOfRangeFields(values)) errors[field] = 'range'
    // form-only: upstream reports this one indexed — see `playerNameTooLong`
    if (playerNameTooLong(values)) errors.player_name = 'range'
    // upstream's placement.dooh.state.code.country.mismatch (SSP-1202), which it also skips when
    // country_code is blank — that is reported as its own required-field gap
    if (!isBlank(values.state_code) && !isBlank(values.country_code) &&
        !stateMatchesCountry(values.state_code, values.country_code)) errors.state_code = 'mismatch'
    return errors
  }

  async function handleCreate() {
    if (saveLoading) return
    const errors = validateFields(editValues)
    if (Object.keys(errors).length > 0) {
      setValidationErrors(errors)
      setSaveError(validationMessage(errors))
      return
    }
    setValidationErrors({})
    setSaveLoading(true)
    setSaveError('')
    const payload = coerceTypes(
      Object.fromEntries(Object.entries(editValues).filter(([, v]) => v != null && v !== ''))
    )
    try {
      const res = await apiFetch(
        `/publishers/${publisherId}/placements/${placementId}/dooh-settings`,
        { method: 'POST', body: JSON.stringify({ dooh_settings: [payload] }) }
      )
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}))
        setSaveError(formatApiError(errData, `Create failed (${res.status})`))
        return
      }
      setScreensTick(t => t + 1)
      closeModal()
    } catch (err) {
      if (err.message !== 'Unauthorized') setSaveError('Create failed.')
    } finally {
      setSaveLoading(false)
    }
  }

  async function handleSave() {
    if (saveLoading) return
    const errors = validateFields(editValues)
    if (Object.keys(errors).length > 0) {
      setValidationErrors(errors)
      setSaveError(validationMessage(errors))
      return
    }
    setValidationErrors({})
    setSaveLoading(true)
    setSaveError('')
    const updated = coerceTypes(editValues)
    // NON_WRITTEN_KEYS are left out for the same reasons the bulk soft delete leaves them out:
    // upstream overwrites the path-owned pair from the path (sending a drifted — or
    // NULL-decoded-to-0 — value only earns a `placement.dooh.publisher.id.mismatch`), keeps the
    // multiplier pair when it is omitted (echoing a stored type-1-without-vendor row back earns
    // `placement.dooh.multiplier.vendor.required`), and ignores the read-only names.
    const payload = Object.fromEntries(
      Object.entries(updated).filter(([k, v]) =>
        !NON_WRITTEN_KEYS.includes(k) &&
        ((v != null && v !== '') || (selectedScreen[k] != null && selectedScreen[k] !== ''))
      )
    )
    const body = { dooh_settings: [payload] }
    try {
      const res = await apiFetch(
        `/publishers/${publisherId}/placements/${placementId}/dooh-settings`,
        { method: 'PUT', body: JSON.stringify(body) }
      )
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}))
        // Upstream indexes a one-element batch too — `placement.dooh.id.required`,
        // `placement.dooh.duplicate.id` and the not-found `placement.dooh.unknown` all build
        // `dooh_settings[0]` unconditionally — so label this body as the bulk delete does.
        setSaveError(formatApiError(labelBatchErrors(errData, [payload]), `Save failed (${res.status})`))
        return
      }
      setDoohSettings(prev => prev.map(sc => sc.id === updated.id ? updated : sc))
      // keep the selection snapshot in step, so the delete dialog never lists stale values
      setSelected(prev => prev.has(updated.id) ? new Map(prev).set(updated.id, updated) : prev)
      setSelectedScreen(updated)
      setEditMode(false)
      // refetch, since upstream may store values these submitted ones do not show (it renders
      // status lower-case, for one). The grid refetches its page; the
      // open modal and the selection snapshot re-read the stored row, which may be off that page.
      setScreensTick(t => t + 1)
      // non-fatal: the save already succeeded, so a failed re-read just leaves the submitted values
      try {
        const reread = await apiFetch(screenPath(updated.id))
        const stored = reread.ok ? (await reread.json())?.dooh_setting : null
        if (stored) {
          setSelectedScreen(prev => (prev?.id === stored.id ? stored : prev))
          setSelected(prev => (prev.has(stored.id) ? new Map(prev).set(stored.id, stored) : prev))
        }
      } catch { /* keep the submitted values */ }
    } catch (err) {
      if (err.message !== 'Unauthorized') setSaveError('Save failed.')
    } finally {
      setSaveLoading(false)
    }
  }

  const isFormActive = editMode || createMode
  const displaySource = createMode ? editValues : selectedScreen

  return (
    <Layout user={user}>
      <style>{`@keyframes spin { to { transform: rotate(360deg); } }`}</style>
      <main style={s.main}>
        <Link to={'/publishers/' + publisherId + '/placements'} style={s.backLink}>← Publisher{publisherName ? `: ${publisherName}` : ''}</Link>

        <div style={s.heading}>
          <h2 style={s.title}>{placementName}</h2>
        </div>

        {placement && (
          <div style={s.card}>
            <div style={s.cardHeader}>
              <span style={s.cardId}>ID: {placement.id}</span>
              <button style={{ ...s.editBtn, marginLeft: 'auto' }} onClick={() => setEditPlacementOpen(true)} disabled={!fetchedPlacement}>Edit</button>
            </div>
            <div style={s.cardBody}>
              <div style={s.cardRow}>
                <span style={s.cardLabel}>Type</span>
                <span style={s.cardValue}>{placement.placement_type || '—'}</span>
              </div>
              <div style={s.cardRow}>
                <span style={s.cardLabel}>Site</span>
                <span style={s.cardValue}>
                  {placement.inventory_name
                    ? `${placement.inventory_name} (${placement.inventory_id})`
                    : '—'}
                </span>
              </div>
              <div style={s.cardRow}>
                <span style={s.cardLabel}>Platform</span>
                <span style={s.cardValue}>{placement.inventory_platform_type_name || '—'}</span>
              </div>
              {placement.inventory_url && (
                <div style={s.cardRow}>
                  <span style={s.cardLabel}>Site URL</span>
                  <a href={/^https?:\/\//.test(placement.inventory_url) ? placement.inventory_url : `https://${placement.inventory_url}`} target="_blank" rel="noopener noreferrer"
                     style={{ color: '#4338ca', fontSize: '0.9rem' }}>
                    {placement.inventory_url}
                  </a>
                </div>
              )}
              {!!placement.max_defaults && (
                <div style={s.cardRow}>
                  <span style={s.cardLabel}>Max Defaults</span>
                  <span style={s.cardValue}>{placement.max_defaults}</span>
                </div>
              )}
              <div style={s.cardRow}>
                <span style={s.cardLabel}>Status</span>
                <StatusBadge active={placement.placement_status} />
              </div>
              <div style={s.cardRow}>
                <span style={s.cardLabel}>Appnexus</span>
                <StatusBadge active={placement.appnexus} labels={['Enabled', 'Disabled']} />
              </div>
            </div>
          </div>
        )}

        {editPlacementOpen && placement && (
          <EditPlacementModal
            publisherId={publisherId}
            placementId={placementId}
            placement={placement}
            onClose={() => setEditPlacementOpen(false)}
            onSaved={updated => {
              setFetchedPlacement(updated)
              setEditPlacementOpen(false)
            }}
          />
        )}

        <div style={tabStyles.tabBar}>
          <button style={activeTab === 'screens' ? tabStyles.tabActive : tabStyles.tab} onClick={() => navigate(`/publishers/${publisherId}/placements/${placementId}/screens`, { state: { publisherName, placement } })}>Screens</button>
          <button style={activeTab === 'reporting' ? tabStyles.tabActive : tabStyles.tab} onClick={() => navigate(`/publishers/${publisherId}/placements/${placementId}/reporting`, { state: { publisherName, placement } })}>Reporting</button>
        </div>

        {activeTab === 'screens' && (
          <>
            {error && <p style={s.error}>{error}</p>}

            <div style={s.controls}>
              <input
                style={s.searchInput}
                type="text"
                placeholder="Search player ID, name, city…"
                value={search}
                onChange={e => setSearch(e.target.value)}
              />
              <select style={s.select} value={statusFilter} onChange={e => setStatusFilter(e.target.value)}>
                {SCREEN_STATUS_OPTIONS.map(opt => (
                  <option key={opt.value} value={opt.value}>{opt.label}</option>
                ))}
              </select>
              <input
                style={s.stateCodeInput}
                type="text"
                placeholder="State code (e.g. NL-NH)"
                aria-label="Filter by state code"
                value={stateCodeFilter}
                onChange={e => setStateCodeFilter(e.target.value)}
              />
              <button
                style={s.selectBtn}
                onClick={() => {
                  if (selectMode) { setSelectMode(false); setSelected(new Map()) }
                  else setSelectMode(true)
                }}
              >
                {selectMode ? 'Done' : 'Select'}
              </button>
              {selectMode && (
                <button
                  style={selected.size === 0 ? s_deleteBtnDisabled : s.deleteBtn}
                  onClick={() => setDeleteConfirmOpen(true)}
                  disabled={selected.size === 0}
                >
                  Delete ({selected.size})
                </button>
              )}
              <button style={selectMode ? s_createBtnDisabled : s.createBtn} onClick={() => setSearchParams({ screen: 'new' }, { replace: true })} disabled={selectMode}>
                + Create Screen
              </button>
              <button style={screensCsvLoading || selectMode ? s_csvBtnDisabled : s.csvBtn} onClick={downloadScreensCSV} disabled={screensCsvLoading || selectMode}>
                {screensCsvLoading ? <><span style={s.spinnerSm} />Downloading…</> : 'Download CSV'}
              </button>
              <button style={loading || selectMode ? s_refreshBtnDisabled : s.refreshBtn} onClick={() => setScreensTick(t => t + 1)} disabled={loading || selectMode}>
                Refresh
              </button>
            </div>

            {selectMode && selected.size > 0 && (
              <div style={s.selectionSummary}>
                <span>{selected.size} screen{selected.size === 1 ? '' : 's'} selected across pages</span>
                {selected.size >= MAX_DELETE_IDS && (
                  <span style={s.selectionLimit}>Selection limit reached — {MAX_DELETE_IDS} screens is the most one delete can cover.</span>
                )}
                <button style={s.clearLink} onClick={() => setSelected(new Map())}>Clear</button>
              </div>
            )}

            {loading && <p style={s.muted}>Loading screens…</p>}

            {!loading && !error && doohSettings.length === 0 && (
              <p style={s.muted}>No screens found.</p>
            )}

            {!loading && doohSettings.length > 0 && (
              <>
                <div style={s.tableWrapper}>
                  <table style={s.table}>
                    <thead>
                      <tr>
                        {selectMode && (
                          <th style={s.th}>
                            <input
                              type="checkbox"
                              ref={headerCbRef}
                              checked={pageAllSelected}
                              onChange={togglePageSelection}
                              aria-label="Select all screens on this page"
                            />
                          </th>
                        )}
                        <th style={s.th}>ID</th>
                        <th style={s.th}>Player ID</th>
                        <th style={s.th}>Player Name</th>
                        <th style={s.th}>Status</th>
                        <th style={s.th}>Device ID</th>
                        <th style={s.th}>Orientation</th>
                        <th style={s.th}>Resolution</th>
                        <th style={s.th}>Physical Size</th>
                        <th style={s.th}>Venue Type</th>
                        <th style={s.th}>Country</th>
                        <th style={s.th}>State Code</th>
                        <th style={s.th}>City</th>
                        <th style={s.th}>Region</th>
                        <th style={s.th}>Zip</th>
                        <th style={s.th}>Address</th>
                        <th style={s.th}>Duration</th>
                        <th style={s.th}>CPM</th>
                        <th style={s.th}>Avg Weekly Audience</th>
                        <th style={s.th}>Allowed Content</th>
                      </tr>
                    </thead>
                    <tbody>
                      {doohSettings.map((sc, i) => {
                        const resolution = sc.resolution_width && sc.resolution_height
                          ? `${sc.resolution_width}×${sc.resolution_height}`
                          : '—'
                        const physicalSize = sc.width && sc.height
                          ? `${sc.width}×${sc.height}`
                          : '—'
                        const venueType = sc.venue_type_id
                          ? `${sc.venue_type_id}${sc.venue_type_tax ? ` (${sc.venue_type_tax})` : ''}`
                          : '—'
                        const duration = sc.min_duration || sc.max_duration
                          ? `${sc.min_duration}s – ${sc.max_duration}s`
                          : '—'
                        const cpm = sc.cpm != null
                          ? `${sc.cpm.toFixed(2)}${sc.currency_code ? ` ${sc.currency_code}` : ''}`
                          : '—'
                        const audience = sc.avg_weekly_audience != null
                          ? sc.avg_weekly_audience.toLocaleString()
                          : '—'
                        return (
                          <tr
                            key={sc.id}
                            onClick={() => { setSelectedScreen(sc); setEditMode(false); setSearchParams({ screen: String(sc.id) }, { replace: true }) }}
                            onMouseEnter={() => setHoveredScreenId(sc.id)}
                            onMouseLeave={() => setHoveredScreenId(null)}
                            style={{ cursor: 'pointer', background: hoveredScreenId === sc.id ? '#e8edf2' : (selected.has(sc.id) ? '#e6f0fa' : (i % 2 !== 0 ? '#fafafa' : undefined)) }}
                          >
                            {selectMode && (
                              <td style={s.td} onClick={e => e.stopPropagation()}>
                                <input
                                  type="checkbox"
                                  checked={selected.has(sc.id)}
                                  onChange={() => toggleSelected(sc)}
                                  aria-label={`Select screen ${sc.id}`}
                                />
                              </td>
                            )}
                            <td style={s.td}><span style={s.idTag}>{sc.id}</span></td>
                            <td style={s.td}>{fmt(sc.player_id)}</td>
                            <td style={s.td}>{fmt(sc.player_name)}</td>
                            <td style={s.td}><ScreenStatusBadge status={sc.status} /></td>
                            <td style={s.td}>{fmt(sc.device_id)}</td>
                            <td style={s.td}>{fmt(sc.orientation)}</td>
                            <td style={s.td}>{resolution}</td>
                            <td style={s.td}>{physicalSize}</td>
                            <td style={s.td}>{venueType}</td>
                            <td style={s.td}>{fmt(sc.country_code)}</td>
                            <td style={s.td}>{fmt(sc.state_code)}</td>
                            <td style={s.td}>{fmt(sc.city)}</td>
                            <td style={s.td}>{fmt(sc.region)}</td>
                            <td style={s.td}>{fmt(sc.zip)}</td>
                            <td style={s.td}>{fmtStreet(sc.street, sc.street_number)}</td>
                            <td style={s.td}>{duration}</td>
                            <td style={s.td}>{cpm}</td>
                            <td style={s.td}>{audience}</td>
                            <td style={s.td}>{fmt(sc.allowed_content)}</td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>

                <PaginationControls page={page} totalPages={totalPages} onPageChange={setPage} />
              </>
            )}
          </>
        )}

        {deleteConfirmOpen && (
          <DeleteScreensModal
            screens={[...selected.values()]}
            publisherId={publisherId}
            placementId={placementId}
            publisherName={publisherName}
            onClose={() => setDeleteConfirmOpen(false)}
            onDeleted={handleDeleted}
          />
        )}

        {(selectedScreen || createMode) && (
          <div style={s.overlay} onClick={closeModal}>
            <div style={s.modal} onClick={e => e.stopPropagation()}>
              <div style={s.modalHeader}>
                <h3 style={s.modalTitle}>{createMode ? 'Create Screen' : `Screen #${selectedScreen?.id}`}</h3>
                {!editMode && !createMode && (
                  <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
                    <button style={s.vastTagBtn} onClick={handleCopyVastTag} disabled={!selectedScreen.player_id}>
                      {copiedVast ? 'Copied!' : 'Copy VAST Tag'}
                    </button>
                    <button style={s.editBtn} onClick={handleEdit}>Edit</button>
                  </div>
                )}
              </div>

              <div style={s.modalBodyScroll}>
                <table style={s.modalTable}>
                  <tbody>
                    {SCREEN_FIELDS.filter(([, field]) => !(isFormActive && FORM_HIDDEN_FIELDS.has(field))).map(([label, field, editable, inputType, required, helpKey]) => (
                        <tr key={field} style={s.modalRow}>
                          <td style={s.modalLabel}>
                            {label}
                            {required && isFormActive && <span style={{ color: '#e53e3e', marginLeft: 2 }}>*</span>}
                            {helpKey && (
                              <span style={{ position: 'relative', display: 'inline-block', marginLeft: 4 }}>
                                <button
                                  style={s.helpIcon}
                                  onClick={e => { e.stopPropagation(); setHelpOpen(helpOpen === field ? null : field) }}
                                >?</button>
                                {helpOpen === field && (
                                  <div style={s.helpPopover}>
                                    <p style={{ margin: 0 }}>{FIELD_HELP[helpKey].text}</p>
                                    {FIELD_HELP[helpKey].link && (
                                      <a href={FIELD_HELP[helpKey].link} target="_blank" rel="noreferrer" style={{ fontSize: '0.8em', display: 'block', marginTop: 6 }}>
                                        {FIELD_HELP[helpKey].linkLabel ?? 'Learn more'}
                                      </a>
                                    )}
                                  </div>
                                )}
                              </span>
                            )}
                          </td>
                          <td style={s.modalValue}>
                            {isFormActive && editable
                              ? (field === 'country_code'
                                  ? <CountryCodeInput
                                      value={editValues.country_code}
                                      onChange={code => {
                                        setEditValues(prev => ({ ...prev, country_code: code, state_code: stateCodeAfterCountryChange(prev.state_code, code) }))
                                        if (validationErrors[field]) setValidationErrors(prev => { const n = { ...prev }; delete n[field]; return n })
                                      }}
                                      style={validationErrors[field] ? s_editInputError : s.editInput}
                                    />
                                : field === 'state_code'
                                  ? <StateCodeInput
                                      value={editValues.state_code}
                                      countryCode={editValues.country_code}
                                      onChange={code => {
                                        setEditValues(prev => ({ ...prev, state_code: code }))
                                        if (validationErrors[field]) setValidationErrors(prev => { const n = { ...prev }; delete n[field]; return n })
                                      }}
                                      style={validationErrors[field] ? s_editInputError : s.editInput}
                                    />
                                : FIELD_OPTIONS[field]
                                  ? <select
                                      value={editValues[field] ?? ''}
                                      onChange={e => {
                                        setEditValues(prev => ({ ...prev, [field]: e.target.value }))
                                        if (validationErrors[field]) setValidationErrors(prev => { const n = { ...prev }; delete n[field]; return n })
                                      }}
                                      style={validationErrors[field] ? s_editInputError : s.editInput}
                                    >
                                      {optionsFor(field, createMode).map(opt => (
                                        <option key={opt} value={opt}>{opt === '' ? '—' : opt}</option>
                                      ))}
                                    </select>
                                  : <input
                                      type={inputType}
                                      value={editValues[field] ?? ''}
                                      onChange={e => {
                                        setEditValues(prev => ({ ...prev, [field]: e.target.value }))
                                        if (validationErrors[field]) setValidationErrors(prev => { const n = { ...prev }; delete n[field]; return n })
                                      }}
                                      style={validationErrors[field] ? s_editInputError : s.editInput}
                                      step={inputType === 'number' ? 'any' : undefined}
                                    />
                                )
                              : (displaySource?.[field] != null && displaySource?.[field] !== '' ? String(displaySource[field]) : '—')
                            }
                          </td>
                        </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {(editMode || createMode) && saveError && <p style={s.saveError}>{saveError}</p>}

              <div style={s.modalFooter}>
                {createMode ? (
                  <>
                    <button style={s.cancelBtn} onClick={closeModal}>Cancel</button>
                    <button style={s.primaryBtn} onClick={handleCreate} disabled={saveLoading}>
                      {saveLoading ? 'Creating…' : 'Create'}
                    </button>
                  </>
                ) : editMode ? (
                  <>
                    <button style={s.cancelBtn} onClick={() => { setEditMode(false); setSaveError(''); setValidationErrors({}) }}>Cancel</button>
                    <button style={s.primaryBtn} onClick={handleSave} disabled={saveLoading}>
                      {saveLoading ? 'Saving…' : 'Save'}
                    </button>
                  </>
                ) : (
                  <button style={s.primaryBtn} onClick={closeModal}>Close</button>
                )}
              </div>
            </div>
          </div>
        )}

        {activeTab === 'reporting' && (
          <ReportingTab
            previewUrl={`/report/placement/${publisherId}/${placementId}`}
            generateUrl={`/report/generate/placement/${publisherId}/${placementId}`}
          />
        )}
      </main>
    </Layout>
  )
}

// Country Code picker, backed by the countries lookup. Its controlled value is the catalogue's
// own code, so a legacy lower-case `nl` selects `NL`; a code the catalogue does not list stays
// selected and labelled as such. If the lookup fails (a gateway 403, say) the form falls back to
// the free-text input it had before, so it stays usable.
function CountryCodeInput({ value, onChange, style }) {
  const { countries, error } = useCountries()
  if (error) {
    return (
      <>
        <input type="text" value={value ?? ''} onChange={e => onChange(e.target.value)} style={style} />
        <p style={s.fieldNote}>The country list could not be loaded — type the two-letter code (e.g. NL).</p>
      </>
    )
  }
  return (
    <select value={canonicalCountryCode(countries, value)} onChange={e => onChange(e.target.value)} style={style}>
      <option value="">Select…</option>
      {countrySelectOptions(countries, value).map(opt => (
        <option key={opt.value} value={opt.value}>{opt.label}</option>
      ))}
    </select>
  )
}

// State Code picker for the form's country, backed by the states lookup; the option values are
// the catalogue's `iso_code`, exactly what upstream wants as `state_code` (SSP-1208). Falls back
// to a text input when the lookup fails, like the country picker.
function StateCodeInput({ value, countryCode, onChange, style }) {
  const { countries } = useCountries()
  const country = canonicalCountryCode(countries, countryCode)
  const { states, loading, error } = useStates(country)
  if (error) {
    return (
      <>
        <input type="text" value={value ?? ''} onChange={e => onChange(e.target.value)} style={style} />
        <p style={s.fieldNote}>The state list could not be loaded — type the ISO 3166-2 code (e.g. NL-NH).</p>
      </>
    )
  }
  if (!country || loading) {
    return (
      <select value="" disabled style={style}>
        <option value="">{country ? 'Loading states…' : 'Select a country first'}</option>
      </select>
    )
  }
  const options = stateSelectOptions(states, value)
  return (
    <>
      <select value={canonicalStateCode(states, value)} onChange={e => onChange(e.target.value)} disabled={options.length === 0} style={style}>
        <option value="">Select…</option>
        {options.map(opt => (
          <option key={opt.value} value={opt.value}>{opt.label}</option>
        ))}
      </select>
      {states?.length === 0 && (
        <p style={s.fieldWarning}>No states are available for this country, so a screen cannot be saved here.</p>
      )}
    </>
  )
}

const s = {
  ...tableStyles,
  th: tableStyles.thCompact,
  td: tableStyles.tdCompact,
  main: { padding: '2.5rem 1.5rem', maxWidth: '100%', margin: '0 auto' },
  backLink: { display: 'inline-block', marginBottom: '1rem', color: '#4338ca', fontSize: '0.875rem', textDecoration: 'none', fontWeight: 500 },

  heading: { marginBottom: '1rem' },
  title: { margin: '0', fontSize: '1.25rem', fontWeight: 700, color: '#111827' },

  card: { background: '#fff', borderRadius: 8, boxShadow: '0 1px 4px rgba(0,0,0,0.08)', overflow: 'hidden', marginBottom: '1.5rem' },
  cardHeader: { display: 'flex', alignItems: 'baseline', gap: '0.625rem', padding: '0.75rem 1.375rem', borderBottom: '1px solid #f3f4f6' },
  cardId: { fontSize: '0.875rem', color: '#6b7280', fontWeight: 400 },
  cardBody: { padding: '0.25rem 0' },
  cardRow: { display: 'flex', alignItems: 'center', gap: '1rem', padding: '0.625rem 1.375rem', borderBottom: '1px solid #f9fafb' },
  cardLabel: { fontSize: '0.8125rem', color: '#6b7280', fontWeight: 500, minWidth: 120 },
  cardValue: { fontSize: '0.9rem', color: '#111827' },

  controls: { display: 'flex', gap: '0.75rem', marginBottom: '1.25rem' },
  searchInput: {
    flex: 1,
    maxWidth: 320,
    padding: '0.4375rem 0.75rem',
    border: '1px solid #d1d5db',
    borderRadius: 4,
    fontSize: '0.875rem',
    color: '#111827',
    outline: 'none',
  },
  stateCodeInput: {
    width: 170,
    padding: '0.4375rem 0.75rem',
    border: '1px solid #d1d5db',
    borderRadius: 4,
    fontSize: '0.875rem',
    color: '#111827',
    outline: 'none',
  },
  createBtn: { padding: '0.4375rem 1rem', background: '#2f855a', color: '#fff', border: 'none', borderRadius: 4, cursor: 'pointer', fontSize: '0.875rem', fontWeight: 500 },
  csvBtn: { padding: '0.4375rem 1rem', background: '#fff', color: '#1a1a2e', border: '1px solid #d1d5db', borderRadius: 4, cursor: 'pointer', fontSize: '0.875rem', display: 'inline-flex', alignItems: 'center', gap: '0.375rem' },
  refreshBtn: { padding: '0.375rem 0.75rem', background: '#fff', color: '#374151', border: '1px solid #d1d5db', borderRadius: 4, cursor: 'pointer', fontSize: '0.8125rem', marginLeft: 'auto' },
  selectBtn: { padding: '0.4375rem 1rem', background: '#fff', color: '#1a1a2e', border: '1px solid #d1d5db', borderRadius: 4, cursor: 'pointer', fontSize: '0.875rem', fontWeight: 500 },
  deleteBtn: { padding: '0.4375rem 1rem', background: '#dc2626', color: '#fff', border: 'none', borderRadius: 4, cursor: 'pointer', fontSize: '0.875rem', fontWeight: 500 },
  selectionSummary: { display: 'flex', alignItems: 'center', gap: '0.5rem', margin: '-0.5rem 0 1rem', fontSize: '0.8125rem', color: '#374151' },
  selectionLimit: { color: '#b45309' },
  clearLink: { background: 'none', border: 'none', padding: 0, color: '#4338ca', fontSize: '0.8125rem', cursor: 'pointer', textDecoration: 'underline' },
  spinnerSm: { display: 'inline-block', width: 12, height: 12, border: '2px solid rgba(26,26,46,0.2)', borderTopColor: '#1a1a2e', borderRadius: '50%', animation: 'spin 0.7s linear infinite', flexShrink: 0 },

  idTag: { color: '#6b7280', fontWeight: 400 },

  error: { color: '#dc2626', fontSize: '0.875rem' },
  muted: { color: '#6b7280', fontSize: '0.875rem' },

  overlay: { position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000 },
  modal: { background: '#fff', borderRadius: 8, boxShadow: '0 8px 32px rgba(0,0,0,0.2)', padding: '1.75rem', width: '100%', maxWidth: 640, maxHeight: '90vh', display: 'flex', flexDirection: 'column', position: 'relative' },
  modalHeader: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1.25rem', flexShrink: 0 },
  modalTitle: { margin: 0, fontSize: '1rem', fontWeight: 700, color: '#111827' },
  editBtn: { padding: '0.375rem 0.875rem', background: '#1a1a2e', color: '#fff', border: 'none', borderRadius: 4, cursor: 'pointer', fontSize: '0.8125rem', fontWeight: 500 },
  vastTagBtn: { padding: '0.375rem 0.875rem', background: '#fff', color: '#374151', border: '1px solid #d1d5db', borderRadius: 4, cursor: 'pointer', fontSize: '0.8125rem', fontWeight: 500 },
  modalBodyScroll: { overflowY: 'auto', flex: 1 },
  modalTable: { width: '100%', borderCollapse: 'collapse' },
  modalRow: { borderBottom: '1px solid #f3f4f6' },
  modalLabel: { padding: '0.5rem 0.75rem 0.5rem 0', fontSize: '0.8125rem', color: '#6b7280', fontWeight: 500, width: '45%', verticalAlign: 'middle', whiteSpace: 'nowrap' },
  modalValue: { padding: '0.5rem 0', fontSize: '0.875rem', color: '#111827', width: '55%', verticalAlign: 'middle' },
  fieldNote: { margin: '0.25rem 0 0', fontSize: '0.75rem', color: '#6b7280' },
  fieldWarning: { margin: '0.25rem 0 0', fontSize: '0.75rem', color: '#b45309' },
  editInput: { width: '100%', padding: '0.375rem 0.625rem', border: '1px solid #d1d5db', borderRadius: 4, fontSize: '0.875rem', color: '#111827', outline: 'none', boxSizing: 'border-box' },
  modalFooter: { display: 'flex', justifyContent: 'flex-end', gap: '0.5rem', marginTop: '1.25rem', flexShrink: 0 },
  primaryBtn: { padding: '0.4375rem 1.25rem', background: '#1a1a2e', color: '#fff', border: 'none', borderRadius: 4, cursor: 'pointer', fontSize: '0.875rem', fontWeight: 500 },
  cancelBtn: { padding: '0.4375rem 1.25rem', background: '#fff', color: '#1a1a2e', border: '1px solid #d1d5db', borderRadius: 4, cursor: 'pointer', fontSize: '0.875rem' },
  saveError: { color: '#dc2626', fontSize: '0.8125rem', marginTop: '0.5rem', flexShrink: 0, whiteSpace: 'pre-line' },
  helpIcon: { display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 16, height: 16, borderRadius: '50%', border: '1px solid #aaa', fontSize: 10, cursor: 'pointer', background: '#f0f2f5', padding: 0, verticalAlign: 'middle', lineHeight: 1 },
  helpPopover: { position: 'absolute', zIndex: 100, background: '#fff', border: '1px solid #ccc', borderRadius: 6, padding: '8px 10px', width: 260, boxShadow: '0 2px 8px rgba(0,0,0,0.15)', top: 22, left: 0, fontSize: '0.8125rem', lineHeight: 1.4, whiteSpace: 'normal' },
}

const s_editInputError = { ...s.editInput, borderColor: '#e53e3e', outline: '1px solid #e53e3e' }

const s_deleteBtnDisabled = { ...s.deleteBtn, background: '#fca5a5', cursor: 'not-allowed' }
const s_createBtnDisabled = { ...s.createBtn, background: '#9ebfae', cursor: 'not-allowed' }
const s_csvBtnDisabled = { ...s.csvBtn, color: '#9ca3af', cursor: 'not-allowed' }
const s_refreshBtnDisabled = { ...s.refreshBtn, color: '#9ca3af', cursor: 'not-allowed' }
