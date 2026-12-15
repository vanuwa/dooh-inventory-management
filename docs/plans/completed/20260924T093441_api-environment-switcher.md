# Upstream API Environment Switcher (production / acceptance)

## Overview

The portal talks to exactly one upstream SSP instance, fixed at container start by
`IMPROVE_API_BASE_URL`. Working against acceptance today means editing `compose.yaml`
and rebuilding, which also destroys the production session.

This adds an in-UI switcher that selects the upstream instance **per request**:

- **production** — `https://api.360yield.com` (default, current behaviour)
- **acceptance** — `https://api.360yielddev.com`
- **alpha** — out of scope; the env table is a map, so adding it later is one entry
  plus one env var, no code change

The frontend sends the selection as an `X-Api-Env` header on every call; the Go proxy
maps it to a base URL and the OAuth client credentials that go with it. Nothing is stored
server-side, so two people sharing one deployment can sit in different environments,
and a typo in the header is rejected rather than silently falling back to production.

Because access tokens and entity IDs are environment-specific, browser state that
depends on them (tokens, recent-activity history) is namespaced per environment. You
stay logged into both at once and switching does not corrupt either session.

**Known limitation, accepted deliberately:** Copy VAST Tag
(`frontend/src/pages/PlacementDetail.jsx:376`) builds a hardcoded
`https://ad.360yield.com/...` URL. That is the ad server, a different host from the API,
and it stays production-only. On acceptance the button therefore produces a
production-shaped tag carrying acceptance IDs. This is out of scope by decision; see
Post-Completion.

## Context (from discovery)

**Files/components involved:**
- `backend/config/config.go:5-21` — single `ImproveAPIBaseURL` + one client id/secret pair
- `backend/main.go:56` — `corsMiddleware(cfg.FrontendOrigin, readOnlyMiddleware(mux))`;
  allow-headers at `:113`
- `backend/handlers/proxy.go:54` — `doRequest(baseURL, method, path, accessToken, body, contentType)`;
  the base URL is already the first argument, so `upstreamBaseURL(h.cfg, r)` drops straight in
- `backend/handlers/{publishers,report,bulk_upload_jobs,dooh_metadata,proxy}.go` —
  33 `doRequest(h.cfg.ImproveAPIBaseURL, ...)` call sites
  (publishers 24, report 5, bulk_upload_jobs 2, dooh_metadata 1, proxy 1)
- `backend/handlers/auth.go:29,86,109` — `fetchToken(baseURL, clientID, clientSecret, params)`
  and its two callers
- `backend/server_test.go:41-52` — `appServer(t, upstreamURL)` builds a `config.Config` literal
  with the three current field names
- `frontend/src/api.js` — **two** fetch sites: `refreshTokens` at `:15` (hardcoded headers
  literal, does not go through `apiFetch`) and `apiFetch` at `:46`
- `frontend/src/context/AuthContext.jsx:8-9` — tokens read in a `useState` **initialiser**
- `frontend/src/main.jsx` — module scope, runs before any React code touches storage
- `frontend/src/pages/Login.jsx:20` — raw `fetch('/api/auth/login')`, bypasses `apiFetch`
- `frontend/src/components/Layout.jsx:43,98-108` — `headerRight`; `s.updateBanner` is
  **amber** (`#fef9c3` / `#fde047` / `#713f12`)
- `frontend/src/hooks/useRecentActivity.js:1` — `dooh_recent_activity`, entries keyed by URL
- `compose.yaml:9-13`, `.env.example:1-2`

**Related patterns found:**
- `constants/mapConfig.js` is the precedent for a per-provider constants table driven by
  a UI switcher with a localStorage-persisted selection
- All 33 `doRequest` call sites live inside handler methods that already have
  `r *http.Request` in scope — including the synchronous `cleanup` closure at
  `handlers/publishers.go:948-955`, which captures `r` lexically. No goroutines in
  `handlers/`, so no context plumbing is needed anywhere.
- `utils/formatApiError.js` + `formatApiError.test.js` is the precedent for putting logic
  in a pure `src/utils` module so vitest can cover it without a DOM harness

**Dependencies identified:**
- `frontend/vite.config.js` has no `test` block, so vitest runs in the **node**
  environment (no `localStorage` global) — storage-touching helpers take an optional
  `storage` argument and tests pass a stub
- `frontend/nginx.conf:13-19` sets only `proxy_set_header Host/X-Real-IP` and response
  `proxy_pass_header`s; client request headers pass through by default, so `X-Api-Env`
  needs no nginx change
- Acceptance OAuth client id/secret must be provisioned separately (see Post-Completion)

## Development Approach

- **testing approach**: Regular (code first, then tests)
- complete each task fully before moving to the next
- make small, focused changes
- **every task that changes behaviour MUST include new/updated tests**
  - write unit tests for new and modified functions
  - cover both success and error scenarios
  - **explicit waivers**: tasks 5, 7, 8, 9 and 12 add no tests. Task 5 changes only
    deployment configuration whose defaults are already covered by the task 1 `Load()`
    tests; task 7 only wires up helpers already covered in task 6, with its one uncovered
    path (the silent refresh header) pinned by the task 4 backend test plus the manual
    token-expiry check; tasks 8 and 9 are presentational wiring, and CLAUDE.md scopes
    vitest to pure `src/utils` helpers — this project has no DOM test harness. These five
    are verified manually per Post-Completion.
- **CRITICAL: all tests must pass before starting next task** - no exceptions. Every task
  boundary below leaves the tree compiling; the legacy `Improve*` config fields survive
  until task 4 specifically so that stays true.
- **CRITICAL: update this plan file when scope changes during implementation**
- run tests after each change
- maintain backward compatibility: with no `X-Api-Env` header the proxy behaves exactly
  as it does today (production), so an old cached bundle keeps working

## Testing Strategy

- **unit tests (Go)**: `backend/config/config_test.go` for the environment lookup;
  `backend/server_test.go` for the HTTP surface, using **two** mock upstreams so a test
  can assert which instance actually received the call
- **unit tests (JS)**: `frontend/src/utils/apiEnvironment.test.js` via vitest, covering
  env resolution, key scoping and legacy-key migration with a stub storage object
- **e2e tests**: none in this project (no Playwright/Cypress). UI wiring and the frontend
  refresh path are verified manually — see Post-Completion
- commands: `cd backend && go test ./...`, `cd frontend && npm test`

## Progress Tracking

- mark completed items with `[x]` immediately when done
- add newly discovered tasks with ➕ prefix
- document issues/blockers with ⚠️ prefix
- update plan if implementation deviates from original scope
- keep plan in sync with actual work done

## Solution Overview

**Selected approach: per-request header (Option A).**

```
Layout switcher ──> localStorage 'api_env' ──> every fetch gets X-Api-Env: <name>
                                                        |
                                              nginx (passes headers through)
                                                        |
                                    apiEnvMiddleware: unknown value -> 400
                                                        |
                              handler: doRequest(upstreamBaseURL(cfg, r), ...)
                                                        |
                        production: api.360yield.com  /  acceptance: api.360yielddev.com
```

Key design decisions:

1. **Stateless resolution.** No server-side "current environment" variable, so no mutex,
   no cross-user interference, and the proxy stays a pure passthrough.
2. **Unknown environment is a 400, absent header is production.** Silently falling back
   to production on a typo is the dangerous failure mode (you believe you are on
   acceptance while mutating production data), so only the *absent* header defaults.
   This keeps backward compatibility for a stale bundle while making a bad value loud.
3. **Credentials travel with the base URL.** An `Environment` value carries
   `{Name, BaseURL, ClientID, ClientSecret}`; login and refresh use the whole value, so
   a token is always minted by the instance it will be spent on. Production and
   acceptance currently share **one** OAuth client, so both entries are populated from
   `IMPROVE_CLIENT_ID` / `IMPROVE_CLIENT_SECRET` — the struct still carries them
   per environment, so if the two ever diverge it is a one-line change in `Load()`
   rather than a reshape.
4. **Validation in middleware, not per handler.** One check in front of the mux means the
   33 call sites use a resolver that cannot fail — and that resolver still falls back to
   production rather than returning a zero value, so a handler reached outside the
   middleware (a future direct unit test) degrades to today's behaviour instead of
   issuing a request against an empty base URL.
5. **Per-environment browser state.** Tokens and recent-activity are stored under
   `<key>:<env>`. A one-time migration moves pre-existing unscoped keys to `:production`
   so the change does not log anyone out. It runs at **module scope in `main.jsx`**,
   because `AuthContext.jsx:8` reads storage in a `useState` initialiser — that fires
   during first render, before any `useEffect`, so a mount effect would be too late.
6. **Full page load on switch.** `window.location.assign('/recent')` rather than a React
   state update: in-flight requests, cached page state and the current route all carry
   IDs that mean nothing in the other environment. A reload is both simpler and safer
   than trying to invalidate everything.
7. **Legacy config fields retire last.** Task 1 adds the environment table *alongside* the
   existing `Improve*` fields and task 4 removes them once the final caller is migrated,
   so `go test ./...` passes at every task boundary.

## Technical Details

### Backend config shape

```go
// Environment is one upstream SSP instance: where it lives and which OAuth client
// speaks to it.
type Environment struct {
	Name         string
	BaseURL      string
	ClientID     string
	ClientSecret string
}

type Config struct {
	// Environments is keyed by environment name; EnvProduction is always present.
	Environments   map[string]Environment
	FrontendOrigin string
	Port           string

	// Deprecated: populated from the production entry so handlers still compile
	// while the call sites migrate. Removed in task 4.
	ImproveAPIBaseURL   string
	ImproveClientID     string
	ImproveClientSecret string
}

const (
	EnvProduction = "production"
	EnvAcceptance = "acceptance"
)

// Env returns the upstream instance for name. An empty name selects production.
// ok is false when name is not a configured environment.
func (c *Config) Env(name string) (env Environment, ok bool)
```

There is no `DefaultEnv` field: nothing configures it, so `Env("")` simply returns
`c.Environments[EnvProduction]` and there is no second source of truth to drift.

Env vars (production keeps its existing names, so nothing breaks):

| Variable | Default |
|---|---|
| `IMPROVE_API_BASE_URL` | `https://api.360yield.com` |
| `IMPROVE_CLIENT_ID` / `IMPROVE_CLIENT_SECRET` | `""` |
| `IMPROVE_ACCEPTANCE_API_BASE_URL` | `https://api.360yielddev.com` |

The acceptance entry reuses `IMPROVE_CLIENT_ID` / `IMPROVE_CLIENT_SECRET` — the same
OAuth client is valid on both instances — so it adds exactly one new variable.

### Request-side resolution

```go
// handlers/proxy.go
const EnvHeader = "X-Api-Env"

// upstreamEnv resolves the upstream instance for this request. apiEnvMiddleware
// rejects unknown names before routing, so the fallback here only matters for a
// handler exercised outside the middleware chain — it degrades to production
// rather than to a zero value with an empty base URL.
func upstreamEnv(cfg *config.Config, r *http.Request) config.Environment {
	if env, ok := cfg.Env(r.Header.Get(EnvHeader)); ok {
		return env
	}
	env, _ := cfg.Env("")
	return env
}

func upstreamBaseURL(cfg *config.Config, r *http.Request) string
```

Handlers that issue several upstream calls (`UpdatePublisherPlacement` reaches
`doRequest` five times, `publishers.go:1052-1139`) resolve it once into a local
`base := upstreamBaseURL(h.cfg, r)`, matching how `accessToken` is already hoisted.

Middleware order in `newHandler`:

```go
return corsMiddleware(cfg.FrontendOrigin, apiEnvMiddleware(cfg, readOnlyMiddleware(mux)))
```

CORS is outermost so preflight short-circuits before the env check; `X-Api-Env` is added
to `Access-Control-Allow-Headers`.

### Frontend modules

`src/constants/apiEnvironments.js` — the table the switcher renders:

```js
export const API_ENVIRONMENTS = [
  { name: 'production', label: 'Production', host: 'api.360yield.com' },
  { name: 'acceptance', label: 'Acceptance', host: 'api.360yielddev.com' },
]
export const DEFAULT_API_ENV = 'production'
```

`src/utils/apiEnvironment.js` — pure, vitest-covered:

| Export | Behaviour | Takes `storage`? |
|---|---|---|
| `isKnownApiEnv(name)` | membership test against `API_ENVIRONMENTS` | no |
| `scopedKey(key, env)` | `` `${key}:${env}` `` | no |
| `readApiEnv(storage?)` | stored value if known, else `DEFAULT_API_ENV`; never throws | yes |
| `writeApiEnv(name, storage?)` | persists a known name; ignores unknown | yes |
| `migrateLegacyKeys(storage?)` | moves unscoped `access_token`, `refresh_token`, `dooh_recent_activity` to `:production` once, then removes the originals; idempotent, never overwrites an existing scoped key | yes |

The three storage-touching helpers default to `localStorage` so vitest (node env, no DOM)
can pass a plain object-backed stub.

### Storage keys after this change

| Key | Scoped? |
|---|---|
| `access_token:<env>`, `refresh_token:<env>` | yes — tokens are instance-specific |
| `dooh_recent_activity:<env>` | yes — entries embed publisher/placement IDs |
| `api_env` | no — it *is* the selection |
| `dooh-metadata-page-size`, `dooh-metadata-map-provider` | no — UI preferences, env-independent |

### Login page

`Layout` is not rendered on `/login`, so the login form needs its own compact environment
selector — otherwise there is no way to choose which instance to authenticate against.
It writes the same `api_env` key and sends the same header on the raw `fetch`.

### Non-production visual treatment

When the active environment is not production, `Layout` renders an accent strip beneath
the header, in the same slot as the update banner. The update banner is already **amber**
(`#fef9c3` / `#fde047` / `#713f12`), and both can be on screen at once, so the
environment strip uses a distinctly warmer palette — background `#fff7ed`, border
`#fb923c`, text `#7c2d12` — and reads `<Label> environment — <host>`. It is not
dismissible: its whole job is to stop an acceptance session being mistaken for production.

## What Goes Where

- **Implementation Steps** (`[ ]` checkboxes): code, tests and docs inside this repo
- **Post-Completion** (no checkboxes): acceptance credential provisioning, manual UI
  verification, VAST tag limitation, alpha follow-up

## Implementation Steps

### Task 1: Add the environment table to backend config

**Files:**
- Modify: `backend/config/config.go`
- Create: `backend/config/config_test.go`

- [x] add the `Environment` struct and the `EnvProduction` / `EnvAcceptance` constants
- [x] add `Environments map[string]Environment` to `Config`, populated in `Load()` from the
      four env vars in Technical Details, the acceptance entry reusing the production
      client id and secret
- [x] **keep** `ImproveAPIBaseURL` / `ImproveClientID` / `ImproveClientSecret`, populated
      from the production entry, so all 35 existing callers still compile (task 4 removes them)
- [x] add `func (c *Config) Env(name string) (Environment, bool)` — empty name selects
      production, unknown name returns `ok == false`
- [x] write tests for `Env`: empty name returns production, `"acceptance"` returns the
      acceptance entry, unknown name returns `ok == false`
- [x] write tests for `Load()` defaults: both base URLs fall back to the documented hosts
      when unset, explicit env vars win, and the legacy fields mirror the production entry
- [x] run `cd backend && go test ./...` — must pass (tree still compiles) before task 2

### Task 2: Resolve the upstream environment per request

**Files:**
- Modify: `backend/handlers/proxy.go`
- Modify: `backend/main.go`
- Modify: `backend/server_test.go`

- [x] add `const EnvHeader = "X-Api-Env"` plus `upstreamEnv(cfg, r)` (falling back to
      production when the lookup fails) and `upstreamBaseURL(cfg, r)` to `handlers/proxy.go`
- [x] update `ProxyHandler.proxy` to call `upstreamBaseURL(h.cfg, r)`
- [x] **additively** populate `Environments` in the `appServer` fixture
      (`server_test.go:41-49`) — `{EnvProduction: {Name: EnvProduction, BaseURL: upstreamURL,
      ClientID: "test-client-id", ClientSecret: "test-client-secret"}}` — keeping the legacy
      fields until task 4. This is the only hand-built `config.Config` in the backend
      (`grep -rn "config.Config{" backend/` returns exactly one hit), so `Load()` cannot
      backfill it; leaving its map nil makes `upstreamEnv` resolve to an empty base URL and
      breaks `TestUserDetails_*` the moment `proxy.go` migrates
- [x] add `apiEnvMiddleware(cfg, next)` to `main.go`: a non-empty `X-Api-Env` naming an
      unconfigured environment gets `400 unknown api environment`, everything else passes
- [x] wire it as `corsMiddleware(cfg.FrontendOrigin, apiEnvMiddleware(cfg, readOnlyMiddleware(mux)))`
      and add `X-Api-Env` to `Access-Control-Allow-Headers`
- [x] write a test that an unknown `X-Api-Env` returns 400 and never reaches upstream
      (mock upstream fails the test if called)
- [x] write a test that a request with no `X-Api-Env` header still reaches the mock upstream
- [x] write a test that CORS preflight still succeeds and advertises `X-Api-Env`
- [x] run `cd backend && go test ./...` — must pass before task 3

### Task 3: Route every upstream call through the resolved environment

**Files:**
- Modify: `backend/handlers/publishers.go`
- Modify: `backend/handlers/report.go`
- Modify: `backend/handlers/bulk_upload_jobs.go`
- Modify: `backend/handlers/dooh_metadata.go`
- Modify: `backend/server_test.go`

- [x] replace every `h.cfg.ImproveAPIBaseURL` argument with the resolved base URL across the
      four files (32 call sites; all are inside methods that already hold `r`), hoisting
      `base := upstreamBaseURL(h.cfg, r)` once in any handler that calls `doRequest` more
      than once
- [x] add a two-upstream test helper `appServerEnvs(t, prodURL, acceptanceURL)` to
      `server_test.go`, leaving the existing `appServer` helper working unchanged
- [x] write a test that `X-Api-Env: acceptance` on a read route (publishers list) hits the
      acceptance mock and not the production mock
- [x] write a test that the same route without the header hits the production mock
- [x] write a test covering a write route (`DELETE .../dooh-settings?ids=...`) under
      `X-Api-Env: acceptance`, asserting the acceptance mock received it — the read-only
      allowlist must still apply per path, independent of environment
- [x] run `cd backend && go test ./...` — must pass before task 4

### Task 4: Mint tokens against the selected environment and retire the legacy fields

**Files:**
- Modify: `backend/handlers/auth.go`
- Modify: `backend/config/config.go`
- Modify: `backend/server_test.go`

- [x] `Login` and `Refresh` resolve `env := upstreamEnv(h.cfg, r)` and pass
      `env.BaseURL, env.ClientID, env.ClientSecret` to `fetchToken`
- [x] delete `ImproveAPIBaseURL` / `ImproveClientID` / `ImproveClientSecret` from `Config`
      and drop the assertions covering them from `config_test.go`
- [x] drop the three legacy fields from the `appServer` literal (`server_test.go`), which
      has carried its `Environments` map since task 2
- [x] verify no references remain: `grep -rn "ImproveAPIBaseURL\|ImproveClientID\|ImproveClientSecret" backend`
      returns nothing
- [x] write a test that login with `X-Api-Env: acceptance` posts to the **acceptance**
      mock's `/oauth/token`, carrying the shared `client_id` / `client_secret`
- [x] write a test that login without the header posts to the production mock instead
- [x] write a test that refresh honours `X-Api-Env` the same way — this is the backend half
      of the silent-refresh path fixed in task 7
- [x] run `cd backend && go test ./...` — must pass before task 5

### Task 5: Plumb acceptance settings through compose and env docs

**Files:**
- Modify: `compose.yaml`
- Modify: `.env.example`

- [x] add `IMPROVE_ACCEPTANCE_API_BASE_URL` to the `api` service environment with the
      literal acceptance host — no credential variables, since acceptance reuses the
      existing `IMPROVE_CLIENT_ID` / `IMPROVE_CLIENT_SECRET`
- [x] note in `.env.example` that the existing client id and secret are used against both
      instances, so no extra secrets are needed to switch
- [x] verified the compose file parses (`docker compose config`) and the api builds via
      `cd backend && go build ./...` — `make rebuild-api` skipped, no Docker daemon available
      in this environment
- [x] no new unit tests — deployment configuration only; see the waiver in Development Approach
- [x] run `cd backend && go test ./...` — must pass before task 6

### Task 6: Add the frontend environment table and pure helpers

**Files:**
- Create: `frontend/src/constants/apiEnvironments.js`
- Create: `frontend/src/utils/apiEnvironment.js`
- Create: `frontend/src/utils/apiEnvironment.test.js`

- [x] create `apiEnvironments.js` with `API_ENVIRONMENTS` (name, label, host) and
      `DEFAULT_API_ENV`
- [x] create `apiEnvironment.js` with `isKnownApiEnv`, `scopedKey`, `readApiEnv`,
      `writeApiEnv` and `migrateLegacyKeys`; the last three take an optional `storage`
      argument defaulting to `localStorage`
- [x] make every storage read defensive (try/catch; unknown or absent value falls back to
      `DEFAULT_API_ENV`) so a blocked or cleared store never breaks boot
- [x] write tests for `readApiEnv`: stored known value, stored unknown value, absent value,
      throwing storage
- [x] write tests for `writeApiEnv` (known persisted, unknown ignored) and `scopedKey`
- [x] write tests for `migrateLegacyKeys` covering the two token keys: they move to
      `:production` and the originals are removed; a second call is a no-op; an existing
      scoped key is never overwritten (`dooh_recent_activity` is covered in task 10)
- [x] run `cd frontend && npm test` — must pass before task 7

### Task 7: Send X-Api-Env and scope tokens per environment

**Files:**
- Modify: `frontend/src/api.js`
- Modify: `frontend/src/context/AuthContext.jsx`
- Modify: `frontend/src/main.jsx`

- [x] `api.js`: set `X-Api-Env` on **both** fetch sites — `apiFetch` (`:46`) **and** the
      refresh call inside `refreshTokens` (`:15`), whose headers are a hardcoded literal
      that does not pass through `apiFetch`. Missing the second one sends an acceptance
      refresh token to production and force-logs-out the user on every token expiry.
- [x] `api.js`: read and write `access_token` / `refresh_token` through `scopedKey(...)`,
      resolving the active env per call so no stale value is captured
- [x] `main.jsx`: call `migrateLegacyKeys()` at module scope, before
      `createRoot(...).render(...)` — `AuthContext.jsx:8` reads storage in a `useState`
      initialiser during first render, so a mount effect runs too late
- [x] `AuthContext`: initialise from the scoped keys and scope the `login` / `logout` writes
- [x] `AuthContext`: expose `apiEnv` and `switchApiEnv(name)`, the latter persisting the
      choice and then calling `window.location.assign('/recent')` for a clean reload
- [x] no new vitest cases: the extractable logic (`scopedKey`, `readApiEnv`,
      `migrateLegacyKeys`) is already covered by task 6 and these files only wire it up.
      The refresh-path header is verified by the task 4 backend test plus the manual
      token-expiry check in Post-Completion.
- [x] run `cd frontend && npm test` — must pass before task 8

### Task 8: Let the login page choose an environment

**Files:**
- Modify: `frontend/src/pages/Login.jsx`

- [x] add a compact environment select above the credentials fields, defaulting to the
      persisted value and writing through `writeApiEnv`
- [x] send `'X-Api-Env': readApiEnv()` on the raw `fetch('/api/auth/login')` (`:20`)
- [x] show the selected environment's host beneath the select, so the target is visible
      before credentials are typed
- [x] no new unit tests — see the waiver in Development Approach
- [x] run `cd frontend && npm test` — must pass before task 9

### Task 9: Add the header switcher and the non-production accent bar

**Files:**
- Modify: `frontend/src/components/Layout.jsx`

- [x] add an environment `<select>` to `headerRight` (`:43`), left of the avatar, driven
      by `API_ENVIRONMENTS` and calling `switchApiEnv` on change
- [x] render the accent strip below the header whenever the active environment is not
      production, reading `<Label> environment — <host>`, not dismissible
- [x] use the warm palette from Technical Details (`#fff7ed` / `#fb923c` / `#7c2d12`) so it
      stays distinguishable from the existing amber update banner (`s.updateBanner`,
      `:98-108`), which can appear at the same time
- [x] style inline in the existing `s` object — no CSS files
- [x] no new unit tests — see the waiver in Development Approach
- [x] run `cd frontend && npm test` — must pass before task 10

### Task 10: Namespace recent activity per environment

**Files:**
- Modify: `frontend/src/hooks/useRecentActivity.js`

- [x] scope the storage key with `scopedKey('dooh_recent_activity', readApiEnv())`, resolved
      per call so a switch is picked up without a stale closure
- [x] add a test to `apiEnvironment.test.js` asserting `migrateLegacyKeys` also moves
      `dooh_recent_activity` to `:production` — the one migrated key task 6 leaves uncovered
- [x] run `cd frontend && npm test` — must pass before task 11

### Task 11: Verify acceptance criteria

- [x] verified every requirement from Overview is implemented: the switcher is in
      `Layout.jsx:49-52` (header) and `Login.jsx:57-61` (login page); base URL **and**
      credentials both follow the selection (`config.Environment` carries
      `{Name, BaseURL, ClientID, ClientSecret}`, `auth.go:86,110` resolve `upstreamEnv`
      before `fetchToken`, `proxy.go:29` resolves the base URL); tokens are namespaced per
      environment (`api.js`, `AuthContext.jsx`, `utils/apiEnvironment.js`) so both sessions
      survive; non-production is unmistakable via `s.envBanner`
      (`#fff7ed` / `#fb923c` / `#7c2d12`, `Layout.jsx:66,126-132`)
- [x] verified edge cases: absent header behaves as production
      (`config.Env("")` → production; `TestApiEnv_AbsentHeaderUsesProduction`,
      `TestApiEnv_PublishersWithoutHeaderRouteToProduction`,
      `TestApiEnv_LoginWithoutHeaderMintsTokenOnProduction`); an unknown header returns 400
      without reaching upstream (`apiEnvMiddleware`, `main.go:62-73`;
      `TestApiEnv_UnknownEnvironmentIsRejected`); a cleared or blocked `localStorage` still
      boots (try/catch in every storage helper, `apiEnvironment.js:22-59`; the
      "storage throws" cases in `apiEnvironment.test.js`)
- [x] confirmed `grep -rn "ImproveAPIBaseURL" backend` returns nothing (also
      `ImproveClientID` / `ImproveClientSecret`), and
      `grep -rn "'access_token'\|'refresh_token'" frontend/src` returns only scoped usages —
      every runtime hit goes through `scopedKey(...)`; the remaining hits are the
      `LEGACY_KEYS` migration source list (`apiEnvironment.js:8`) and its test file
- [x] confirmed both `fetch(` sites in `frontend/src/api.js` set `X-Api-Env`, read line by
      line: `refreshTokens` at `:20-22` and `apiFetch` at `:53-55`, both using the same
      per-call `readApiEnv()` value
- [x] ran the full backend suite: `cd backend && go test ./... -count=1` — all packages ok
      (`dooh-backend`, `dooh-backend/config`; `handlers` has no test files), 68 top-level
      test functions, 99 test/subtest runs, 0 failures
- [x] ran the full frontend suite: `cd frontend && npm test` — 2 test files, 29 tests passed,
      0 failures
- [x] ran `cd frontend && npm run build` — succeeded, 141 modules transformed, no warnings
- [x] no e2e suite exists in this project (no Playwright/Cypress, and `vitest` is scoped to
      pure `src/utils` helpers with no DOM harness), so UI verification is **manual** — the
      header switcher, login selector, accent strip, cross-environment session survival and
      the acceptance token-expiry refresh are covered by the Manual verification list in
      Post-Completion, not by an automated test

### Task 12: [Final] Update documentation

- [x] update `README.md`: added an **API environments** section (env var table with both
      base URLs and their defaults, how to switch, per-environment session namespacing,
      the `X-Api-Env` contract and the VAST tag limitation), a Features bullet and a note
      on the routes table. ⚠️ Deviation from the checkbox wording: acceptance does **not**
      need its own OAuth client — it shares `IMPROVE_CLIENT_ID` / `IMPROVE_CLIENT_SECRET`
      per Technical Details and the implemented `Load()`, so the README documents
      "no extra credentials needed" instead
- [x] update `CLAUDE.md`: an "API environments" bullet under Key Implementation Details
      covering the `X-Api-Env` header, the 400-on-unknown rule, `upstreamBaseURL`, the
      per-environment localStorage namespacing, and the production-only VAST tag
- [x] update `CLAUDE.md` Backend Layout table: `config/config.go` now holds the environment
      table, `main.go` now has `apiEnvMiddleware` (also noted `proxy.go`'s `upstreamEnv` /
      `upstreamBaseURL`, and added the two new frontend modules + the `Layout.jsx` switcher
      to the Frontend Layout table)
- [x] note (do not fix) the pre-existing CLAUDE.md drift found during review: the Backend
      Layout table omits `handlers/dooh_metadata.go` and the API Routes list omits the
      placement and user create/update routes — out of scope for this plan. Confirmed still
      present and deliberately left untouched; it predates this feature and belongs to a
      separate documentation change
- [x] add a `CHANGELOG.md` entry
- [x] move this plan to `plans/completed/` — the move is performed by the harness after the
      review phases finish; the file deliberately stays in `plans/` for now

## Post-Completion

*Items requiring manual intervention or external systems - no checkboxes, informational only*

**External prerequisites:**
- No new secrets are required: the existing `IMPROVE_CLIENT_ID` / `IMPROVE_CLIENT_SECRET`
  are valid against acceptance too. Worth confirming once on the first acceptance login —
  if that client were ever de-registered on `api.360yielddev.com`, the symptom is a 401 at
  login only, with production unaffected.
- The acceptance instance must expose the same endpoints this portal uses
  (`/admin/v1/dooh-metadata`, `/admin/v2/users`, `/publisher/v1/...`, `/report/...`). Any
  drift shows up as a 404 on a single page rather than a global failure.

**Accepted limitation — Copy VAST Tag:**
- `PlacementDetail.jsx:376` keeps its hardcoded `https://ad.360yield.com` host. On
  acceptance the copied tag therefore points at the production ad server while carrying
  acceptance publisher/placement IDs. Decided out of scope; revisit by adding an `adHost`
  field to `API_ENVIRONMENTS` if acceptance ever needs working tags.

**Manual verification:**
- Log in against production, confirm the header shows `Production` and no accent strip.
- Switch to acceptance: the page reloads to `/recent`, the orange strip names
  `api.360yielddev.com`, and you are asked to log in (no acceptance token yet).
- Log in against acceptance, browse publishers, then switch back to production and confirm
  the production session is still live — neither environment logged the other out.
- With devtools open, confirm every `/api/...` request carries `X-Api-Env` and that the
  recent-activity list differs between the two environments.
- **Token expiry on acceptance**: let an acceptance access token expire (or clear
  `access_token:acceptance` while keeping `refresh_token:acceptance`) and confirm the
  silent refresh succeeds and does not bounce you to the login page. This is the one path
  no automated test covers end to end.
- Confirm a write path (screen edit or bulk delete) performed on acceptance leaves
  production untouched.
- Send `X-Api-Env: bogus` by hand (curl) and confirm a 400 rather than a production call.

**Deferred:**
- **alpha** — add an `alpha` entry to `config.Load()`, one env var for its base URL, and
  one row in `apiEnvironments.js` once its host is known. If alpha needs its own OAuth
  client rather than the shared one, that is two more env vars in `Load()` and nothing
  else. No other code changes are required.
