# Create Publisher User — Users tab

## Context

The portal's Publisher page has a Users tab (read-only grid). Operations needs to create Publisher users (the upstream 360Yield `POST /admin/v2/users` supports all user types, but this portal manages publishers only). Two access types must be supported: **Console** (UI login) and **API** (credentials emailed). The create form opens as a URL-shareable modal so operators can send each other "create a user for publisher X" links.

Protection requirement: the upstream API allows creating Admin/Buyer/DMP users — our backend must make that impossible through this portal.

## Verified upstream facts (from captured user 20004, admin-service source & `UserV2IT.java`)

- Endpoint: `POST /admin/v2/users`, returns 201 + created `UserV2Dto` (incl. `clientId` for API users).
- Minimal payload: `first_name`, `last_name`, `email`, `user_type: "PUBLISHER"`, `user_access: "CONSOLE" | "API"` (exact enum names — `UserType.valueOf` is used server-side), `status: "Regular"`, `active: true`, `roles: [{name, role_type: "PUBLISHER"}]`, `publishers: [{id, name}]`.
- `destination_email` is optional despite the swagger `required` flag (Jackson `required=true` isn't enforced; IT tests omit it). When `user_access=API` and `destination_email` is set, the server generates credentials and emails them during creation (`ApiUserServiceV2Impl.generateUserApiCredentials`). Omit it for Console.
- Console-user onboarding email: for non-API users, `createUser` calls `resetPasswordWhenCompromised(user.getId())`, which emails a password-set link to the user's **profile `email`** (`ApiMailAttributeServiceImpl.createMailAttributeForPasswordReset` sends to `user.getEmail()`). `destination_email` plays no part in the Console flow — omitting it is correct and the new user still gets an initiation email automatically.
- Server auto-adds the `PUBLISHER_DEFAULT` role and forces status — we never send `PUBLISHER_DEFAULT`.
- Upstream validation: ≥1 publisher ("Publisher Id is required for publisher user"), ≥1 role ("Please assign a role to the user."), valid email.
- `exempt_remote_address_rule: true` = the "Exempt 2FA" preset (captured user has it).

### Accesses → role-name mapping (role_type always `"PUBLISHER"`)

All names verified against the live roles list captured in `tmp/get_admin_v1_roles.json` (`GET /admin/v1/roles`).

| Access entry | Show / Read Only | Create |
|---|---|---|
| Reports & Dashboards (Show/Hide) | `REPORTS_READ_ONLY_PUBLISHER` + `CHARTS_READ_ONLY_PUBLISHER` | — |
| Operations (Legacy UI) | `OPERATIONS_READ_ONLY_PUBLISHER` | + `OPERATIONS_PUBLISHER` |
| Settings | `SETTINGS_READ_ONLY_PUBLISHER` | + `SETTINGS_PUBLISHER` |
| Invoices (Show/Hide) | `INVOICES_READ_ONLY_PUBLISHER` | — |
| Inventory | `INVENTORY_READ_ONLY_PUBLISHER` | + `INVENTORY_PUBLISHER` |
| Clients (Legacy UI) | `CLIENTS_READ_ONLY_PUBLISHER` | + `CLIENTS_PUBLISHER` |

"Create" always includes the matching READ_ONLY role (captured user shows both for Settings/Inventory). "Hide" → no roles.

## Design decision: narrow request shape (protection by construction)

Our backend does NOT pass through a raw `UserV2Dto`. It accepts a constrained body and builds the upstream payload itself — `user_type: "PUBLISHER"`, `status: "Regular"`, `active: true`, `exempt_remote_address_rule: true` are hardcoded server-side; roles come only from the whitelist mapping. Creating non-Publisher users or arbitrary roles is structurally impossible.

## Backend changes

### 1. `backend/handlers/publishers.go` — new `CreatePublisherUser` handler

Route: `POST /api/publishers/{id}/users`

Request body:
```json
{
  "user_access": "CONSOLE" | "API",
  "first_name": "...", "last_name": "...", "email": "...",
  "destination_email": "...",            // required iff user_access == "API"
  "publishers": [{"id": 2838, "name": "2Advice"}],   // ≥1 required
  "accesses": {
    "reports": "Show|Hide",
    "operations": "Create|Read Only|Hide",
    "settings": "Create|Read Only|Hide",
    "invoices": "Show|Hide",
    "inventory": "Create|Read Only|Hide",
    "clients": "Create|Read Only|Hide"
  }
}
```

Handler logic:
- Validate: `user_access` ∈ {CONSOLE, API}; non-empty `first_name`/`last_name`/`email`; ≥1 publisher; `destination_email` non-empty when API; each access value in its allowed set; at least one access not "Hide" (upstream requires ≥1 role — fail fast with a clear message). Invalid → 400 with `{"message": "..."}`.
- Build `UserV2Dto` JSON: validated fields + hardcoded `user_type/status/active/exempt_remote_address_rule` + `roles` from a package-level mapping table (`accessRoleMap`) of the table above.
- Forward via existing `doRequest` (`handlers/proxy.go:54`) to `/admin/v2/users`, return upstream response with existing `writeProxyResponse` (`handlers/proxy.go:44`) — the 201 body includes `clientId` for API users.

### 2. `backend/main.go`

- Register: `mux.HandleFunc("POST /api/publishers/{id}/users", publishersHandler.CreatePublisherUser)`
- Extend `writeAllowed` (main.go:82): add `strings.HasSuffix(path, "/users")` to the `/api/publishers/` branch.

### 3. `backend/server_test.go` — new tests (existing `mockUpstream` + `appServer` helpers)

- Success Console: mock upstream `/admin/v2/users` asserts the built payload — `user_type=="PUBLISHER"`, `status=="Regular"`, `active==true`, `exempt_remote_address_rule==true`, no `destination_email`, roles exactly match mapping for given accesses.
- Success API: `destination_email` forwarded; "Create" access yields both role names.
- 400s: bad `user_access`, missing publisher, missing `destination_email` for API, all accesses Hide, invalid access value.
- 405 sanity: `DELETE /api/publishers/1/users` still blocked by read-only middleware.

## Frontend changes

### 4. New `frontend/src/components/CreateUserModal.jsx`

Modal (reuse overlay/modal/form/button style objects from `PlacementDetail.jsx:514–530` pattern; inputs like `editInput`):

- **Row 1 — User Type**: radios Publisher / Admin / Buyer / DMP, all **disabled**, Publisher pre-selected (visibility only; never sent).
- **Row 2 — Access Type**: radios Console (default) / API.
  - When API: extra input "Email API credentials to" (`destination_email`).
- **Profile section**: First Name / Last Name / Email.
  - Console: empty.
  - API: prefilled & editable — First = publisher name, Last = `"API"`, Email = `slug(publisherName) + "_api@improvedigital.com"` where `slug` = lowercase + strip non-alphanumerics (e.g. "2Advise" → `2advise_api@improvedigital.com`).
  - Switching access type re-applies that type's profile prefill and access defaults.
- **Permissions section**:
  - Publishers: searchable multi-select prefilled with the current publisher (chips + text input; options from debounced `GET /api/publishers?search=...&limit=20` reusing `useDebounce` hook; selected entries stored as `{id, name}`).
  - Accesses: one labelled `<select>` per entry with its allowed options.
    - Console defaults: Reports & Dashboards **Show**; Operations, Settings, Invoices, Inventory, Clients **Hide**.
    - API defaults: Reports & Dashboards **Show**, Settings **Create**, Invoices **Show**, Inventory **Create**; Operations, Clients **Hide**.
- Footer: Cancel + Create (double-submit guard, inline error from `{"message"}` of a non-2xx response).
- On success: close modal, trigger users-list refetch; brief success note — API: "credentials emailed to {destination_email}", Console: "password-setup email sent to {email}" (the upstream sends both automatically).

### 5. `frontend/src/components/PublisherUsersTab.jsx`

- "Create User" button top-right above the grid (aligned right in the existing controls row, outside the table).
- URL-shareable modal state via `useSearchParams`, same pattern as the screens modal (`PlacementDetail.jsx:92,142–160,241–244`): open ⇒ `?create=1` (`{replace: true}`), close ⇒ clear param; auto-open on mount when `?create=1` present. Shareable URL: `/publishers/{id}/users?create=1`.
- Needs the publisher name for prefill: `PublisherDetail.jsx` already fetches the publisher — pass `publisherName` (and id) as props to `PublisherUsersTab` → `CreateUserModal`.
- After successful create, refetch page 1 of the users list.

## Verification

1. `cd backend && go test ./...` — new handler tests pass; existing suite green.
2. UI: `make up` (or `npm run dev` + `go run`), then in the browser:
   - Users tab → Create User → modal opens, URL becomes `/publishers/{id}/users?create=1`; reload the URL directly → modal auto-opens.
   - Console flow: defaults correct, create a test user, grid refreshes and shows it.
   - API flow: profile prefilled from publisher name, accesses preset (Settings/Inventory = Create etc.), destination-email input appears and is required.
   - Error paths: upstream 400 (e.g. duplicate email) shows inline message; all-Hide accesses blocked with clear message.
3. Confirm non-GET to other publisher routes still 405 (read-only middleware regression).
