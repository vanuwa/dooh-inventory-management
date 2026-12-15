# Plan: Create Screen (DOOH Settings) from UI

## Context

The Screens tab in PlacementDetail shows a grid of DOOH screens (dooh-settings) and allows viewing/editing them. There's no way to create a new screen from the UI today. The upstream SSP API (`/publisher/v1/placements/{placementId}/dooh-settings`) supports POST for creation, confirmed in the Swagger spec (`360yield_inventory_swagger_spec.json`). We need a thin backend proxy handler and frontend form to expose this.

The creation form should be the existing edit modal extended with: create mode, pre-filled publisher/placement IDs, required-field validation with visual indicators, help tooltips for two fields, and a POST on submit.

---

## Plan

### 1 — Backend: Add POST handler
**File:** `backend/handlers/publishers.go`

Add `PostPlacementDoohSettings` immediately after `PutPlacementDoohSettings` (~line 1138). It is identical to `PutPlacementDoohSettings` except it uses `http.MethodPost` upstream:

```go
func (h *PublishersHandler) PostPlacementDoohSettings(w http.ResponseWriter, r *http.Request) {
    placementID := r.PathValue("placementId")
    accessToken := r.Header.Get("X-Access-Token")
    upstreamPath := fmt.Sprintf("/publisher/v1/placements/%s/dooh-settings", url.PathEscape(placementID))
    bodyBytes, err := io.ReadAll(r.Body)
    if err != nil {
        http.Error(w, "failed to read request body", http.StatusBadRequest)
        return
    }
    respBody, status, _, err := doRequest(h.cfg.ImproveAPIBaseURL, http.MethodPost, upstreamPath, accessToken, bodyBytes, "application/json")
    if err != nil {
        http.Error(w, "upstream request failed", http.StatusBadGateway)
        return
    }
    w.Header().Set("Content-Type", "application/json")
    w.WriteHeader(status)
    w.Write(respBody)
}
```

Note: pass through status and body verbatim (upstream returns 201 on success, 4xx with JSON error on failure). This gives the frontend full error detail.

### 2 — Backend: Register route
**File:** `backend/main.go`, after line 44

```go
mux.HandleFunc("POST /api/publishers/{publisherId}/placements/{placementId}/dooh-settings", publishersHandler.PostPlacementDoohSettings)
```

`writeAllowed` already covers this via `strings.HasSuffix(path, "/dooh-settings")` — no change needed there.

### 3 — Backend: Add test
**File:** `backend/server_test.go`

Add a test mirroring the existing PUT dooh-settings test but for POST, verifying: 201 passthrough, body forwarded to upstream, access token forwarded.

> **No production impact.** `server_test.go` spins up an in-process mock HTTP server that intercepts all upstream calls. The real SSP API (`api.360yield.com`) is never contacted during tests.

---

### 4 — Frontend: Extend `SCREEN_FIELDS` metadata
**File:** `frontend/src/pages/PlacementDetail.jsx`, lines 14–41

Add 5th element (`required: bool`) and 6th element (`helpKey: string|undefined`) to each entry:

```js
const SCREEN_FIELDS = [
  ['ID',                  'id',                  false, undefined, false],
  ['Publisher ID',        'publisher_id',         false, undefined, false],
  ['Placement ID',        'placement_id',         false, undefined, false],
  ['Player ID',           'player_id',            true,  'text',   true],
  ['Device ID',           'device_id',            true,  'text',   false],
  ['Screen Image URL',    'screen_img_url',        true,  'text',   false],
  ['Orientation',         'orientation',           true,  'text',   false],
  ['Resolution Width',    'resolution_width',      true,  'number', true],
  ['Resolution Height',   'resolution_height',     true,  'number', true],
  ['Venue Type ID',       'venue_type_id',         true,  'number', true,  'venueTypeId'],
  ['Venue Type Tax',      'venue_type_tax',        true,  'text',   true],
  ['Latitude',            'lat',                   true,  'number', true],
  ['Longitude',           'lon',                   true,  'number', true],
  ['Country Code',        'country_code',          true,  'text',   true,  'countryCode'],
  ['Region',              'region',                true,  'text',   false],
  ['City',                'city',                  true,  'text',   true],
  ['Zip',                 'zip',                   true,  'text',   false],
  ['Address',             'address',               true,  'text',   false],
  ['Width (cm)',          'width',                 true,  'number', false],
  ['Height (cm)',         'height',                true,  'number', false],
  ['Min Duration (s)',    'min_duration',           true,  'number', false],
  ['Max Duration (s)',    'max_duration',           true,  'number', false],
  ['Avg Weekly Audience', 'avg_weekly_audience',   true,  'number', false],
  ['CPM',                 'cpm',                   true,  'number', false],
  ['Currency Code',       'currency_code',          true,  'text',   false],
  ['Allowed Content',     'allowed_content',        true,  'text',   true],
]
```

Add two constants below SCREEN_FIELDS:

```js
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
    text: 'Country code using ISO 3166-1 alpha-2 standard (e.g., US, FR, CN).',
  },
}
```

### 5 — Frontend: New state variables
Add three state variables next to the existing screen-modal state (around line 92):

```js
const [createMode, setCreateMode] = useState(false)
const [validationErrors, setValidationErrors] = useState({})
const [helpOpen, setHelpOpen] = useState(null)   // helpKey of currently open popup
```

### 6 — Frontend: `validateFields` helper and `handleCreate`
Add these two functions after `handleSave`:

```js
function validateFields(values) {
  const errors = {}
  for (const field of REQUIRED_FIELDS) {
    const v = values[field]
    if (v == null || v === '') errors[field] = true
  }
  return errors
}

async function handleCreate() {
  if (saveLoading) return
  const errors = validateFields(editValues)
  if (Object.keys(errors).length > 0) {
    setValidationErrors(errors)
    setSaveError('Please fill in all required fields (marked with *).')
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
      const detail = errData.errors ? ` — ${errData.errors.join(', ')}` : ''
      setSaveError((errData.message ?? `Create failed (${res.status})`) + detail)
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
```

### 7 — Frontend: Update `handleSave` to also validate
Add validation at the top of the existing `handleSave` (same pattern):

```js
async function handleSave() {
  if (saveLoading) return
  const errors = validateFields(editValues)
  if (Object.keys(errors).length > 0) {
    setValidationErrors(errors)
    setSaveError('Please fill in all required fields (marked with *).')
    return
  }
  setValidationErrors({})
  // ... rest unchanged
```

### 8 — Frontend: Update `closeModal`
Reset create-mode and validation state:

```js
function closeModal() {
  setSelectedScreen(null)
  setCreateMode(false)
  setEditValues({})
  setValidationErrors({})
  setHelpOpen(null)
  setSaveError('')
  setSearchParams({}, { replace: true })
}
```

Also reset validationErrors when cancelling edit mode:
```js
onClick={() => { setEditMode(false); setSaveError(''); setValidationErrors({}) }}
```

### 9 — Frontend: Handle `?screen=new` URL param
In the existing `useEffect` for auto-open (lines 143–159), add a guard at the top before the existing `autoOpenAttemptedRef` check:

```js
useEffect(() => {
  const screenParam = searchParams.get('screen')
  if (!screenParam) return
  if (screenParam === 'new') {
    if (!createMode) {
      setCreateMode(true)
      setEditValues({
        publisher_id: publisherId,
        placement_id: placementId,
        venue_type_tax: 'OpenOOH Venue Taxonomy 1.1',
        allowed_content: 'VIDEO',
      })
    }
    return
  }
  // existing auto-open logic unchanged below...
}, [loading, doohSettings, searchParams, publisherId, placementId, createMode])
```

### 10 — Frontend: "Create Screen" button in controls
In the `s.controls` div (around line 369), add a button after the search input:

```jsx
<button style={s.createBtn} onClick={() => {
  setCreateMode(true)
  setEditValues({
    publisher_id: publisherId,
    placement_id: placementId,
    venue_type_tax: 'OpenOOH Venue Taxonomy 1.1',
    allowed_content: 'VIDEO',
  })
  setValidationErrors({})
  setSaveError('')
  setSearchParams({ screen: 'new' }, { replace: true })
}}>
  + Create Screen
</button>
```

Add `createBtn` style: same color as `primaryBtn` (or a distinct green to differentiate from edit actions).

### 11 — Frontend: Update modal open condition and title
Change the modal open condition from `{selectedScreen && (` to `{(selectedScreen || createMode) && (`.

Update modal title:
```jsx
<h3 style={s.modalTitle}>
  {createMode ? 'Create Screen' : `Screen #${selectedScreen?.id}`}
</h3>
```

Hide the "Copy VAST Tag" / "Edit" buttons when in create mode.

### 12 — Frontend: Update form field rendering

The existing rendering reads non-editable field values from `selectedScreen`. In create mode there's no `selectedScreen`, so use `editValues` as the display source:

```jsx
// Replaces the current inline ternary in the table cell
const isFormActive = editMode || createMode
const displaySource = createMode ? editValues : selectedScreen

{SCREEN_FIELDS.map(([label, field, editable, inputType, required, helpKey]) => (
  <tr key={field} style={s.modalRow}>
    <td style={s.modalLabel}>
      {label}
      {required && isFormActive && <span style={{ color: '#e53e3e', marginLeft: 2 }}>*</span>}
      {helpKey && (
        <span style={{ position: 'relative', display: 'inline-block', marginLeft: 4 }}>
          <button
            style={s.helpIcon}
            onClick={e => { e.stopPropagation(); setHelpOpen(helpOpen === helpKey ? null : helpKey) }}
          >?</button>
          {helpOpen === helpKey && (
            <div style={s.helpPopover}>
              <p style={{ margin: 0 }}>{FIELD_HELP[helpKey].text}</p>
              {FIELD_HELP[helpKey].link && (
                <a href={FIELD_HELP[helpKey].link} target="_blank" rel="noreferrer" style={{ fontSize: '0.8em' }}>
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
        ? <input
            type={inputType}
            value={editValues[field] ?? ''}
            onChange={e => {
              setEditValues(prev => ({ ...prev, [field]: e.target.value }))
              if (validationErrors[field]) setValidationErrors(prev => { const n = { ...prev }; delete n[field]; return n })
            }}
            style={{
              ...s.editInput,
              ...(validationErrors[field] ? { borderColor: '#e53e3e', outline: '1px solid #e53e3e' } : {}),
            }}
            step={inputType === 'number' ? 'any' : undefined}
          />
        : (displaySource?.[field] != null && displaySource?.[field] !== '' ? String(displaySource[field]) : '—')
      }
    </td>
  </tr>
))}
```

### 13 — Frontend: Update modal footer
Replace the current two-branch footer with three branches:

```jsx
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
```

### 14 — Frontend: New inline styles
Add to the `s` styles object (wherever the existing modal styles are defined):

```js
createBtn: { /* green-ish or same as primaryBtn, e.g. backgroundColor: '#2f855a', color: '#fff', ... */ },
helpIcon: {
  display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
  width: 16, height: 16, borderRadius: '50%', border: '1px solid #aaa',
  fontSize: 10, cursor: 'pointer', background: '#f0f2f5', padding: 0,
  verticalAlign: 'middle',
},
helpPopover: {
  position: 'absolute', zIndex: 100, background: '#fff', border: '1px solid #ccc',
  borderRadius: 6, padding: '8px 10px', width: 260, boxShadow: '0 2px 8px rgba(0,0,0,0.15)',
  top: 20, left: 0, fontSize: '0.85em', lineHeight: 1.4,
},
```

---

## Required Fields (from Swagger spec `PlacementDoohDto`)

`player_id`, `resolution_width`, `resolution_height`, `venue_type_id`, `venue_type_tax`, `lat`, `lon`, `country_code`, `city`, `allowed_content`

---

## Verification

1. **Backend unit test:** `cd backend && go test ./... -run TestPostPlacementDoohSettings`
2. **Backend compile check:** `cd backend && go build ./...`
3. **Frontend:** `cd frontend && npm run dev`, navigate to `/publishers/2878/placements/23511846/screens`
   - Click "+ Create Screen" → modal opens titled "Create Screen", publisher_id and placement_id pre-filled, venue_type_tax pre-filled with "OpenOOH Venue Taxonomy 1.1", allowed_content pre-filled with "VIDEO"
   - Click "Create" without filling required fields → red borders + error message
   - Click `?` next to "Venue Type ID" → popup with taxonomy explanation + link
   - Click `?` next to "Country Code" → popup with ISO 3166-1 explanation
   - Fill all required fields → "Create" submits POST, grid refreshes, new entry appears
   - Simulate upstream error → error message from API displayed to user
   - Open existing screen → "Edit" → clear a required field and save → validation fires
