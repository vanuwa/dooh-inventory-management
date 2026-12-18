# DOOH Inventory Management Portal

An inventory management portal for Digital Out-of-Home (DOOH) ad inventory managed through an SSP platform.

## What it does

The portal lets operations teams browse the DOOH supply hierarchy without needing direct access to the SSP admin UI:

```
Publishers  →  Publisher detail + Placements  →  Placement detail + Screens (DOOH settings)
```

### Entities

| Entity | Description |
|---|---|
| **Publisher** | A media owner supplying DOOH inventory. Attributes include business unit, seller type (direct / reseller), and active status. |
| **Placement** | A logical ad slot belonging to a publisher. Has a creative type (display, video, etc.) and an active/inactive status. |
| **Screen (DOOH Setting)** | A physical screen linked to a placement. Carries an optional player name, location data (country, state, city, region, street, GPS), technical specs (resolution, orientation, physical size), venue type, slot duration, CPM, and average weekly audience. |

### Features

- Login with SSP credentials (OAuth2 password grant)
- Paginated, searchable publishers list with active/inactive filter
- Publisher detail page with four tabs (URL-reflected):
  - **Placements** — server-side paginated/searchable grid sorted by ID descending; create a new DOOH placement via modal (orchestrates inventory + zone + placement creation in the backend)
  - **Bulk Upload Jobs** — lists jobs, shows per-task breakdown and error messages in a detail modal, upload a new file. The upload form's **Job Type** select picks `PLACEMENT_DOOH` (default, `.xlsx`) or `DOOH_MULTIPLIER` (`.xlsx` or `.csv`); the grid's **Job Type** filter offers **All job types** (default), `PLACEMENT_DOOH` or `DOOH_MULTIPLIER`, and goes back to **All** after a successful upload
  - **Users** — list publisher users; create or edit a user (Console/API access types, role presets) via modal
  - **Reporting** — generate and download a CSV performance report for the publisher
- Placement detail page with two tabs (URL-reflected):
  - **Screens** — server-side paginated grid with a status filter (All, Active only, Inactive only, Deleted only) and a state-code filter (e.g. `NL-NH`); click any row to open a view/edit modal with full screen details — in the create/edit form, **Country** and **State** are picked from the SSP's country and state lists (State is required, and Region is filled in by the SSP from it), and the form also sets **Multiplier Source Type** (no default; once set it can be changed but not cleared) and **Multiplier Vendor** (required for Measurement Vendor Provided) — a screen stored as Measurement Vendor Provided without a vendor, or with a vendor that is not a plain domain such as `vistarmedia.com`, cannot be saved until the vendor is entered or corrected in the same form (the second shows the SSP's error after Save); download all screens as CSV; a **Select** mode turns on a checkbox column so screens can be picked across pages/searches (up to 1000 per delete — the selection stops there and says so) and deleted in bulk via a confirmation dialog. Deleting is a **soft delete** by default: the screens are marked `deleted`, drop out of the default view and off the **DOOH Metadata** page, and can be restored by setting their status back to Active from the edit modal. A **Permanently delete instead** checkbox in the dialog switches to the old irreversible purge (admin-only — see Prerequisites). A screen whose record is missing — or holds an out-of-range value for — one of the fields the SSP requires on every update (including an older screen that has no State yet) is flagged in the dialog with the offending field named, and cannot be soft-deleted at all: untick it and confirm the rest, or repair the field first through the edit modal. **Permanent delete is not the way round this** — it purges every screen that is ticked, not just the flagged ones, and that cannot be undone. Note that **All** shows active and inactive screens but not deleted ones; deleted screens are listed under **Deleted only**. A soft-deleted screen is still exported to the ad server, and so can still serve, until IC-2854 ships
  - **Reporting** — generate and download a CSV performance report for the placement
- **DOOH Metadata** (`/dooh-metadata`) — every non-deleted screen across publishers from the SSP's demand-partner feed, filterable by country (picked from the SSP's country list) and publisher ID, as a table (status, publisher, placement, country, address, venue type/taxonomy, CPM, …) or a clustered map (up to 2000 screens)
- Automatic token refresh — on a 401 the client trades its refresh token for new tokens and retries, so sessions stay alive without re-login
- **Logout** ends the session in this browser for both environments: the tokens are revoked on the SSP, so a copy taken earlier stops working, and the tokens and recent-activity history are removed from the browser
- Switch between the production and acceptance SSP instances from the header (or on the login page) without a rebuild — each environment keeps its own session, so both stay logged in (see [API environments](#api-environments))

---

## Tech stack

| Layer | Technology |
|---|---|
| Backend | Go 1.26 (stdlib `net/http`, no frameworks) |
| Frontend | React 19 + React Router 7 + Vite 6 |
| Upstream API | SSP REST API |
| Container | Docker Compose (nginx SPA + Go binary) |

---

## Running locally

### Prerequisites

- Docker and Docker Compose
- SSP API credentials (`client_id` and `client_secret`)
- For **permanent screen deletion only** (the opt-in checkbox in the delete dialog): the logged-in SSP
  user needs the `ADMINISTRATOR` module, and the role they authenticate with needs a `DELETE` grant on
  the DOOH settings resource in the 360yield gateway. Without either, the confirmation dialog shows a
  `403` from upstream or the gateway — that is a permissions issue, not a bug. Everything else works
  with a normal account.
- For the **Country** and **State** lists (the screen form and the DOOH Metadata country filter): the
  role needs a gateway `api_resource` grant on each of `/lookup/v1/countries` and `/lookup/v1/states`
  (SSP-1208). Without it those fields fall back to plain text inputs where the code is typed — also a
  permissions issue, not a bug.
- **Who can now take screens out of the auction.** The default soft delete is an ordinary screen edit
  (`PUT`, allowed for the `ADMINISTRATOR` *and* `PUBLISHER` modules), so any account that can edit a
  screen can now mark up to 1000 of them `deleted` in one confirmation — taking them out of the
  auction once IC-2854 ships — where bulk removal previously required an `ADMINISTRATOR` account
  plus a gateway `DELETE` grant. It is reversible (set the status back to Active) and upstream
  sanctions it, but it is a wider permission surface than the old delete, so grant screen-edit
  rights accordingly.

### 1. Create a `.env` file

```bash
cp .env.example .env   # if available, otherwise create it manually
```

`.env` contents:

```env
IMPROVE_CLIENT_ID=your_client_id
IMPROVE_CLIENT_SECRET=your_client_secret

# Optional — point either environment at a different upstream; compose.yaml falls
# back to these values when they are unset
#IMPROVE_API_BASE_URL=https://api.360yield.com
#IMPROVE_ACCEPTANCE_API_BASE_URL=https://api.360yielddev.com

# Optional — enables the Google Maps basemap on the DOOH Metadata map tab
GOOGLE_MAPS_API_KEY=your_google_maps_browser_key
GOOGLE_MAPS_MAP_ID=your_cloud_map_id
```

**Google Maps (optional).** The map tab on `/dooh-metadata` offers two basemaps:
OpenStreetMap (always available, no key) and Google Maps. Google Maps is only
enabled when `GOOGLE_MAPS_API_KEY` is set — otherwise that option renders
disabled and OpenStreetMap is used. `GOOGLE_MAPS_MAP_ID` is optional and falls
back to Google's `DEMO_MAP_ID`.

The key is baked into the JS bundle at build time (it is a browser key, so it is
necessarily visible to the client) — restrict it by HTTP referrer and API in the
Google Cloud console. Note that Google dynamic map loads are billed beyond the
free tier, which is why OpenStreetMap remains the default.

For local `npm run dev`, Vite reads `frontend/.env` rather than this root file,
and expects the `VITE_`-prefixed names:

```env
VITE_GOOGLE_MAPS_API_KEY=your_google_maps_browser_key
VITE_GOOGLE_MAPS_MAP_ID=your_cloud_map_id
```

### 2. Start everything

```bash
make up
```

This builds and starts two containers:

| Container | URL |
|---|---|
| React SPA (nginx) | http://localhost:3000 |
| Go API | http://localhost:8080 |

Open http://localhost:3000 and log in with your SSP username and password.

### 3. Stop

```bash
make down
```

---

## API environments

The portal can talk to either SSP instance, chosen in the UI rather than fixed at
container start:

| Environment | Upstream host | Base URL variable | Default |
|---|---|---|---|
| **Production** (default) | `api.360yield.com` | `IMPROVE_API_BASE_URL` | `https://api.360yield.com` |
| **Acceptance** | `api.360yielddev.com` | `IMPROVE_ACCEPTANCE_API_BASE_URL` | `https://api.360yielddev.com` |

Both variables are interpolated in `compose.yaml` with those defaults, so nothing
needs to go in `.env` unless you want to point an environment somewhere else — set
either variable there and `make up` picks it up. The environment labels and hosts shown
in the UI (header strip, login selector) are the defaults hardcoded in
`frontend/src/constants/apiEnvironments.js`; overriding a base URL does not change
them (see `docs/backlog/frontend-duplicates-environment-hosts.md`).

**No extra credentials are needed.** The same `IMPROVE_CLIENT_ID` /
`IMPROVE_CLIENT_SECRET` is valid against both instances, so the acceptance entry
reuses it — there are deliberately no acceptance-specific credential variables. If
that client were ever de-registered on `api.360yielddev.com`, the symptom would be a
`401` at acceptance login only, with production unaffected.

### Switching

Use the environment dropdown in the header, next to the user avatar. The login page
has its own selector, since the header is not rendered there and you need to pick the
instance before typing credentials.

- Switching **from the header** does a **full page reload** to `/recent` — in-flight
  requests and cached page state carry publisher/placement IDs that mean nothing in the
  other instance. The login-page selector does not reload (that would wipe a half-typed
  form); it records the choice and re-reads the tokens for the newly picked instance, so
  if you are already signed in there you go straight through.
- The selection is shared by every tab of the browser, so switching in one tab makes the
  others reload into it too, rather than leave them showing the wrong environment.
- When the active environment is not production, a non-dismissible orange strip under
  the header names it and its host, so an acceptance session cannot be mistaken for a
  production one.
- Access tokens and the recent-activity history are stored **per environment**
  (`access_token:acceptance`, `dooh_recent_activity:production`, …), so you can stay
  logged into both at once and switching never logs the other session out. Pre-existing
  unscoped keys are migrated to production on first load, so the change logs nobody out.

### How it reaches the backend

The frontend sends the selection as an `X-Api-Env: production|acceptance` header on
every `/api/...` call, including the silent token refresh. The Go proxy resolves the
upstream base URL **and** the OAuth client from that header per request — nothing is
stored server-side, so two people sharing one deployment can sit in different
environments. A missing header means production (an older cached bundle keeps working);
a header naming an unconfigured environment is rejected with `400 unknown api
environment` before any upstream call, so a typo can never silently talk to production.

Adding a further instance (e.g. alpha) is one entry in `config.Load()` plus one row in
`frontend/src/constants/apiEnvironments.js`.

### Known limitation — Copy VAST Tag

**Copy VAST Tag** always builds a production `https://ad.360yield.com/...` URL. That is
the ad server, a different host from the API, and it is intentionally not switched — on
acceptance the copied tag therefore points at the production ad server while carrying
acceptance publisher/placement IDs.

---

## Development

### Backend (Go)

```bash
cd backend
go test ./...        # run tests
go build ./...       # compile check
```

### Frontend (React + Vite)

```bash
cd frontend
npm install
npm run dev          # dev server on http://localhost:5173 (proxies /api → localhost:8080)
```

> The Vite dev server proxies `/api/*` to `localhost:8080`, so the Go backend must be running (either via Docker or `go run .` directly).

### Partial rebuilds (Docker)

```bash
make rebuild-api   # rebuild only the Go backend container
make rebuild-ui    # rebuild only the frontend container
```

---

## API routes (backend)

| Method | Path | Description |
|---|---|---|
| `POST` | `/api/auth/login` | OAuth2 password grant → returns access + refresh tokens |
| `GET` | `/api/user/details` | Authenticated user profile |
| `GET` | `/api/publishers` | Paginated publishers list (`page`, `limit`, `search`, `active`) |
| `GET` | `/api/publishers/{id}` | Single publisher detail |
| `GET` | `/api/publishers/{id}/placements` | Paginated placements for a publisher (sorted `-id`) |
| `POST` | `/api/publishers/{id}/placements` | Create a DOOH placement (orchestrates inventory + zone + placement upstream) |
| `GET` | `/api/publishers/{publisherId}/placements/{placementId}/dooh-settings` | Paginated screens for a placement (`page`, `limit`, `search`, `sort`, `status`, `state_code`) |
| `PUT` | `/api/publishers/{publisherId}/placements/{placementId}/dooh-settings` | Edit screens; also the soft delete, which sends the selected rows back with `status: "deleted"` (up to 1000 rows, all-or-nothing) |
| `DELETE` | `/api/publishers/{publisherId}/placements/{placementId}/dooh-settings` | Permanently delete screens (`ids=1,2,3`, validated as a numeric CSV of at most 1000 ids before forwarding; admin-only upstream, all-or-nothing) |
| `POST` | `/api/report/placement/{publisherId}/{placementId}` | Synchronous report preview (up to 500 rows) |
| `POST` | `/api/report/generate/placement/{publisherId}/{placementId}` | Start async CSV report generation |
| `GET` | `/api/report/status/{reportGenerationId}` | Poll generation status until `FINISHED_OK` |
| `GET` | `/api/lookup/countries` | Country catalogue for the screen form's Country picker and the DOOH Metadata country filter |
| `GET` | `/api/lookup/states` | Active states of one country (`country_code`) for the screen form's State picker; each `iso_code` is the value sent as `state_code` |
| `GET` | `/api/publishers/{publisherId}/bulk-upload-jobs` | List bulk upload jobs for a publisher (`page`, `limit`, `jobType` = `PLACEMENT_DOOH` \| `DOOH_MULTIPLIER`; absent = every type; forwarded as-is, and the SSP answers 400 for a value that is not one of its job types) |
| `POST` | `/api/publishers/{publisherId}/bulk-upload-jobs` | Upload a new bulk job file (multipart, max 50 MB; the `body` part's `job_type` is `PLACEMENT_DOOH` or `DOOH_MULTIPLIER`) |

| `GET` | `/api/publishers/{id}/users` | List users for a publisher |
| `POST` | `/api/publishers/{id}/users` | Create a publisher user |
| `GET` | `/api/publishers/{id}/users/{userId}` | Get publisher user details |
| `PUT` | `/api/publishers/{id}/users/{userId}` | Update a publisher user |
| `POST` | `/api/report/publisher/{publisherId}` | Synchronous publisher report preview |
| `POST` | `/api/report/generate/publisher/{publisherId}` | Start async publisher CSV report generation |

Write-capable endpoints (all others are read-only, non-GET returns 405): auth, placement creation, user create/update, DOOH settings edit and bulk delete, report generation, and bulk upload. Token refresh is handled client-side; a 401 triggers a refresh + retry before logging out.

Every route honours the optional `X-Api-Env` header (`production` — the default when absent — or `acceptance`), which picks the upstream instance for that request; an unknown value returns `400` (see [API environments](#api-environments)).
