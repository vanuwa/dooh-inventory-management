# Edit Publisher User — Users tab

## Context

The Users tab can now create Publisher users. Next step: edit existing ones. Clicking a user's grid row opens a URL-shareable modal (same pattern as the screens grid on PlacementDetail) with the user's details. Editable: First Name, Last Name, Email, Active status (activate/deactivate), Publishers (searchable add/remove), and all access selects. **Access Type is shown but disabled** — the access a user was created with must not change (upstream also ignores `user_access` on update). User Type stays Publisher-only, enforced by our backend.

## Verified upstream facts (admin-service source, `ApiUserServiceV2Impl.java:261–341`)

- **Fetch**: `GET /admin/v2/users/{id}` → full `UserV2Dto` incl. `roles`, `publishers`, `user_access`, `status`, `active`, `exempt_remote_address_rule`, `business_unit`. No `destination_email` in response.
- **Update**: `PUT /admin/v2/users` (no id in path; id inside the DTO) with a **FULL `UserV2Dto`** — roles/publishers/sub_publishers are cleared and replaced; omitted collections get **wiped**. So: fetch first, merge, send everything back.
- `user_type` and `user_access` are NOT updated server-side (explicitly skipped). `email`/`first_name`/`last_name`/`publishers`/`roles` update directly.
- `PUBLISHER_DEFAULT` role is auto-managed on update (as on create) — never send it.
- Role changes invalidate the user's tokens upstream (expected side effect). Deactivating (`active` true→false) additionally cleans up the OAuth client and removes tokens upstream (ApiUserServiceV2Impl.java:314–317) — expected side effect of deactivation.
- Same validation as create: ≥1 publisher, ≥1 role, valid email.
- API credentials (`clientId`) are untouched by user update (managed via a separate credentials endpoint — out of scope).

## Backend changes

### 1. `backend/handlers/publishers.go` — two new handlers

**`GetPublisherUser`** — `GET /api/publishers/{id}/users/{userId}`
- Proxy `GET /admin/v2/users/{userId}` via existing `doRequest`.
- Normalize the response for the modal:
  ```json
  {
    "id": 20004, "first_name": "...", "last_name": "...", "email": "...",
    "user_type": "PUBLISHER", "user_access": "API", "active": true,
    "publishers": [{"id": 2838, "name": "2Advise"}],
    "accesses": {"reports": "Show", "operations": "Hide", ...}
  }
  ```
- Reverse-map roles → accesses using the existing `accessRoleMap` (publishers.go:461–490): write role present → "Create"; only read-only role → "Show"/"Read Only" (per area's option set); neither → "Hide". Ignore `PUBLISHER_DEFAULT` and unrecognized roles.
- Non-2xx upstream → passthrough via `writeProxyResponse`.

**`UpdatePublisherUser`** — `PUT /api/publishers/{id}/users/{userId}` (protection by construction, same as create)
- Narrow request body: `{first_name, last_name, email, active, publishers: [{id,name}], accesses: {...}}` — no user_type/access/status/roles accepted. `active` is a plain bool (defaults to false if omitted, so the frontend always sends it).
- Validate (reuse the create validation rules): non-empty trimmed names/email, ≥1 publisher, valid access values, ≥1 non-Hide access. 400 + `{"message"}` via existing `writeErrorJSON`.
- Fetch current user from upstream; **reject with 400 if `user_type != "PUBLISHER"`** ("only Publisher users can be edited").
- Build the full `UserV2Dto`: start from the fetched user (echo `id`, `user_type`, `user_access`, `status`, `exempt_remote_address_rule`, `business_unit`, etc.), override profile fields + `active` + publishers, rebuild `roles` = mapped roles from `accesses` **plus any fetched roles outside our whitelist** (excluding `PUBLISHER_DEFAULT`) so we never silently strip roles we don't manage.
- `PUT /admin/v2/users`, passthrough response.
- Implementation note: unmarshal the fetched user into `map[string]any`, override keys, re-marshal — avoids modeling the whole DTO.

### 2. `backend/main.go`
- Register both routes: `GET`/`PUT /api/publishers/{id}/users/{userId}`.
- `writeAllowed` (main.go:67): current check is `HasSuffix(path, "/users")` which does NOT match `/users/{userId}` — add `strings.Contains(path, "/users/")` to the `/api/publishers/` branch.

### 3. `backend/server_test.go` — new tests (existing `mockUpstream`/`appServer`/`roleNames` helpers)
- `TestGetPublisherUser_Success`: upstream returns a UserV2Dto with roles (incl. `PUBLISHER_DEFAULT` + an unknown role); assert normalized accesses reverse-map ("Create"/"Read Only"/"Show"/"Hide" cases) and publishers passthrough.
- `TestUpdatePublisherUser_Success`: mock upstream GET + PUT; assert PUT payload echoes `id/user_type/user_access/status/exempt`, profile fields + `active` overridden (fetched active=true, request active=false → payload false), publishers replaced, roles rebuilt + unknown role preserved, `PUBLISHER_DEFAULT` absent.
- `TestUpdatePublisherUser_RejectsNonPublisher`: fetched user is ADMIN → 400, upstream PUT never called.
- `TestUpdatePublisherUser_ValidationErrors`: table-driven (blank name, no publishers, invalid access value, all Hide) → 400, upstream never called.
- 405 sanity: `DELETE /api/publishers/42/users/7` still blocked.

## Frontend changes

### 4. Extract shared pieces from `CreateUserModal.jsx`
- New `frontend/src/components/PublisherMultiSelect.jsx`: the chips + debounced search dropdown block (CreateUserModal.jsx:53–64, 84–92, 214–240) as a controlled component `({value, onChange})`; CreateUserModal switches to it.
- Export `ACCESS_FIELDS` (and the shared modal style object) from CreateUserModal (or a tiny `userModalShared.js`) for reuse — no behavior change to create flow.

### 5. New `frontend/src/components/EditUserModal.jsx`
- Props: `{publisherId, userId, onClose, onSaved}`.
- On mount: `GET /publishers/{publisherId}/users/{userId}` (AbortController); loading/error states inside the modal.
- Layout mirrors CreateUserModal:
  - User Type radios — all disabled, Publisher checked.
  - Access Type radios — **disabled**, checked = fetched `user_access`.
  - Profile inputs prefilled (first/last/email) + an **Account Status** radio pair (Active / Inactive) prefilled from fetched `active`.
  - Publishers multi-select prefilled with the user's publishers (`PublisherMultiSelect`).
  - Accesses grid prefilled from fetched `accesses`.
- Save: client-side validation (same rules), `PUT` the narrow payload, double-submit guard, inline `{"message"}` error on failure.
- On success: `onSaved("User {first} {last} updated.")`.

### 6. `frontend/src/components/PublisherUsersTab.jsx`
- Make rows clickable (`className="clickable-row"`, same as placements rows in PublisherDetail.jsx:213): click → `setSearchParams({ user: String(u.id) }, { replace: true })`.
- `editUserId = searchParams.get('user')` renders `<EditUserModal>`; close clears the param. Shareable URL: `/publishers/{id}/users?user={userId}`; direct load auto-opens (modal fetches by id itself). Coexists with the `?create=1` param (mutually exclusive states).
- `onSaved`: close modal, show success message, bump existing `refreshKey` to refetch the grid.

## Verification

1. `cd backend && go vet ./... && go test .` — new tests pass, suite stays green.
2. `cd frontend && npm run build`.
3. Manual UI (`make up` or dev servers):
   - Users tab → click a row → modal opens with details prefilled, URL gets `?user={id}`; reload that URL → modal auto-opens.
   - Edit name/email, add + remove a publisher, change an access level, toggle Active/Inactive → Save → grid refreshes with changes (status badge updates).
   - Access Type and User Type radios are disabled.
   - Error paths: invalid email upstream error shows inline; all-Hide blocked client-side.
   - Create flow regression: `?create=1` modal still works after the multi-select extraction.
