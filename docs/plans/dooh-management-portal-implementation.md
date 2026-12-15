# DOOH Management Portal — Initial Implementation Plan

## Context

Build a DOOH Management Portal (working dir: `/Users/ivan/workspace/sandbox/vc-dooh-management-portal`) that lets internal users manage DOOH placements via the Improve Digital (360Yield) API. This plan covers the foundational layer: authentication (login + token refresh) and a protected dashboard showing user details. Everything else (DOOH settings, inventories, reports) builds on top of this foundation.

**Guiding principle**: minimal external dependencies. Backend uses Go stdlib only. Frontend uses React + built-in browser APIs only — no UI component libraries, no HTTP client libraries.

**Auth model**: Go backend owns token refresh. Frontend stores tokens and sends both on every request. Backend transparently refreshes when Improve API returns 401, retries, and returns new tokens to frontend in response headers. Frontend is dumb — it only stores tokens and reads updated ones from response headers.

---

## Project Structure

```
vc-dooh-management-portal/
├── backend/
│   ├── Dockerfile
│   ├── go.mod
│   ├── main.go
│   ├── config/config.go          # env-var config struct
│   └── handlers/
│       ├── auth.go               # POST /api/auth/login
│       └── proxy.go              # proxy with built-in refresh-and-retry
├── frontend/
│   ├── Dockerfile
│   ├── package.json
│   ├── vite.config.js
│   ├── index.html
│   └── src/
│       ├── main.jsx
│       ├── App.jsx
│       ├── context/
│       │   └── AuthContext.jsx   # token storage in localStorage
│       ├── pages/
│       │   ├── Login.jsx
│       │   └── Dashboard.jsx
│       ├── components/
│       │   └── ProtectedRoute.jsx
│       └── api.js                # fetch wrapper that attaches tokens + reads updated tokens from headers
├── docker-compose.yaml
├── Makefile
└── plans/
    └── dooh-management-portal-implementation.md
```

---

## Backend (Go)

### Dependencies
**Zero external packages.** Uses Go stdlib only: `net/http`, `encoding/json`, `os`, `io`, `fmt`, `log`.

### Go version
Use `golang:1.24-alpine` (latest stable at time of writing; verify `golang:latest` tag in Docker Hub and pin to most recent stable at build time).

### Config (`config/config.go`)
Reads from env vars:
- `IMPROVE_API_BASE_URL` (default: `https://api.360yield.com`)
- `IMPROVE_CLIENT_ID`
- `IMPROVE_CLIENT_SECRET`
- `FRONTEND_ORIGIN` (for CORS, default: `http://localhost:5173`)
- `PORT` (default: `8080`)

### Endpoints

| Method | Path | Proxies to |
|--------|------|------------|
| POST | `/api/auth/login` | `POST /oauth/token` (grant_type=password) |
| GET | `/api/user/details` | `GET /common/v1/user-details` |

No separate `/api/auth/refresh` endpoint — refresh is handled internally by the proxy.

### Auth handler (`handlers/auth.go`)

**POST `/api/auth/login`**
- Accepts JSON body: `{ "username": "...", "password": "..." }`
- Builds form-data with env `client_id`, `client_secret`, `grant_type=password`, username, password
- Calls Improve API `POST /oauth/token`
- Improve API responds (non-standard format): `{ "value": "<token>", "refreshToken": { "value": "<refresh>" }, ... }`
- Normalizes and returns: `{ "access_token": "...", "refresh_token": "..." }`

### Proxy handler (`handlers/proxy.go`)

All proxied routes follow this pattern:

1. Read `X-Access-Token` and `X-Refresh-Token` headers from the incoming request
2. Forward the request to Improve API with `Authorization: Bearer <access_token>`
3. If Improve API returns **401**:
   a. Call `POST /oauth/token` with `grant_type=refresh_token` using env `client_id`/`client_secret` + the `X-Refresh-Token`
   b. On success: retry the original request with the new access token
   c. Return the response to frontend **with** `X-New-Access-Token` and `X-New-Refresh-Token` headers so frontend can update its stored tokens
   d. On refresh failure: return 401 to frontend (forces re-login)
4. If not 401: forward response as-is

**GET `/api/user/details`** — proxies `GET /common/v1/user-details`, applies the refresh-and-retry pattern above.

### CORS
Inline middleware (no external package): allows configured `FRONTEND_ORIGIN`, methods GET/POST/PUT/DELETE/OPTIONS, headers `Authorization`/`Content-Type`/`X-Access-Token`/`X-Refresh-Token`, exposes `X-New-Access-Token`/`X-New-Refresh-Token` headers.

### Dockerfile (backend)
Multi-stage:
1. `golang:1.24-alpine` builder: `go build -o app .`
2. `alpine:latest` runner: copy binary, expose 8080, `./app`

---

## Frontend (React + Vite, plain JavaScript)

### Stack
- **Vite** (build tool)
- **React 19** (latest stable)
- **React Router v7** (history-based routing — not hash-based, for shareable URLs)
- Plain JavaScript (`.jsx`), no TypeScript
- No UI component library — minimal plain CSS inline styles or a single `styles.css`
- `fetch` built-in (no Axios, no external HTTP library)

### Shareable / deep-linkable URLs
- Use `BrowserRouter` / `createBrowserRouter` (history-based, not hash `#`)
- nginx config uses `try_files $uri $uri/ /index.html` so that direct navigation to `/dashboard` serves the React app and React Router handles the route client-side

### Auth flow (minimal frontend responsibility)

1. Login form submits `{ username, password }` to `POST /api/auth/login`
2. Response `{ access_token, refresh_token }` saved to `localStorage` + `AuthContext`
3. Every API call via `api.js` sends `X-Access-Token` and `X-Refresh-Token` headers
4. After each response: if `X-New-Access-Token` header is present, update `localStorage` + context with new tokens
5. If backend returns 401: clear tokens, redirect to `/login`
6. Logout: clear `localStorage`, update context, redirect to `/login`

Frontend has **no refresh logic** — it only reacts to what the backend tells it.

### Pages

**`/login`** (`Login.jsx`)
- Plain HTML form: username + password fields, submit button
- Error message shown inline on failure
- Redirects to `/dashboard` if already authenticated

**`/dashboard`** (`Dashboard.jsx`)
- Protected by `ProtectedRoute` (redirects to `/login` if no token)
- On mount: calls `GET /api/user/details`, displays result
- Simple layout: header with "Logout" button, main content with user details

### `api.js`
- Single `apiFetch(path, options)` function wrapping `fetch`
- Reads tokens from `localStorage`, attaches `X-Access-Token` and `X-Refresh-Token` headers
- After response: reads `X-New-Access-Token`/`X-New-Refresh-Token` and updates `localStorage` if present
- On 401: calls an `onUnauthorized` callback (provided by context) to trigger logout

### Dockerfile (frontend)
Multi-stage:
1. `node:lts-alpine` builder (resolves to the latest LTS release — verify the pinned LTS version at Docker Hub at build time): `npm ci && npm run build` → `dist/`
2. `nginx:alpine` runner: serves `dist/`, custom `nginx.conf` with:
   - `try_files $uri $uri/ /index.html` for React Router deep links
   - Proxy `/api/` to `http://backend:8080/api/`

### Vite dev config (`vite.config.js`)
Proxy `/api` to `http://localhost:8080` for local non-Docker development.

---

## docker-compose.yaml

```yaml
services:
  backend:
    build: ./backend
    ports:
      - "8080:8080"
    environment:
      - IMPROVE_API_BASE_URL=https://api.360yield.com
      - IMPROVE_CLIENT_ID=${IMPROVE_CLIENT_ID}
      - IMPROVE_CLIENT_SECRET=${IMPROVE_CLIENT_SECRET}
      - FRONTEND_ORIGIN=http://localhost:3000
      - PORT=8080

  frontend:
    build: ./frontend
    ports:
      - "3000:80"
    depends_on:
      - backend
```

`IMPROVE_CLIENT_ID` and `IMPROVE_CLIENT_SECRET` come from host environment or a `.env` file at project root (not committed to git; add to `.gitignore`).

---

## Makefile

```makefile
.PHONY: up down

up:
	docker compose up --build --force-recreate

down:
	docker compose down --rmi all --remove-orphans
```

`make up` — full rebuild and start  
`make down` — stop, remove containers, images, networks (no volumes — stateless)

---

## Key Decisions

1. **Zero external dependencies on backend**: pure Go stdlib — no router framework, no middleware library.
2. **Zero external dependencies on frontend**: React 19 + React Router v7 + Vite. No Axios, no UI kit.
3. **Token refresh on the backend**: Go proxy detects 401 from Improve API, refreshes transparently using stored `X-Refresh-Token` from the incoming request, retries, returns new tokens in response headers.
4. **Plain JavaScript**: no TypeScript — reduces tooling complexity for a POC.
5. **Shareable URLs**: history-based routing + nginx `try_files` ensures `/dashboard` works as a direct link or refresh.
6. **Improve API token shape**: non-standard — `response.value` is access token, `response.refreshToken.value` is refresh token. Backend normalizes on login.
7. **`/common/v1/user-details`**: not in the provided swagger spec but confirmed in Postman collection.

---

## Verification Steps

1. `make up` — both containers start cleanly
2. `http://localhost:3000` → redirected to `/login`
3. Valid credentials → dashboard loads with user details
4. Invalid credentials → inline error on login form
5. Directly navigating to `http://localhost:3000/dashboard` while logged out → redirected to `/login`
6. Directly navigating to `http://localhost:3000/dashboard` while logged in → dashboard loads (shareable URL works)
7. `make down` — all containers, images, networks removed
