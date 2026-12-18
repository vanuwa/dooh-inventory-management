# Changelog

## 2026-12-18

### Features
- New bulk upload jobs can now be created as **DOOH_MULTIPLIER** as well as **PLACEMENT_DOOH**, picked in the form's **Job Type** list. A **DOOH_MULTIPLIER** job accepts a **.csv** file as well as **.xlsx**; changing the job type clears a file already chosen
- The **Upload Jobs** list has a **Job Type** filter. It starts on **All job types**, and goes back to it after a successful upload so the new job is always listed
- **Multiplier Source Type** and **Multiplier Vendor** can now be set when creating or editing a screen. The source type is picked from a list (**Unknown**, **Measurement Vendor Provided**, **Publisher Provided** or **Exchange Provided**); a new screen starts with none, and once a screen has one it can be changed but not removed. **Multiplier Vendor** is the measurement vendor's domain, for example `vistarmedia.com`, of at most **255** characters. It is required when the source type is **Measurement Vendor Provided**, and emptying it removes the stored vendor

### Known limitations
- A screen stored as **Measurement Vendor Provided** with no **Multiplier Vendor** cannot be saved until a vendor is entered or the source type is changed in the same form
- A screen whose stored **Multiplier Vendor** is not a plain domain such as `vistarmedia.com` cannot be saved until the vendor is corrected in the same form, or emptied (for any source type other than **Measurement Vendor Provided**). The form does not check this itself, so the SSP's error is shown after **Save**

## 2026-12-15

### Features
- Screens now have a **State** (for example **NL-NH** for North Holland). It is required when creating or editing a screen, and **Region** is now filled in automatically from it, so the form no longer asks for Region
- **Country** and **State** in the screen form are now picked from lists instead of typed in. The State list shows the states of the chosen country, and changing the country clears a state that belongs to another one. If a list cannot be loaded, the field goes back to a text box so the form still works
- Screens can have a **Player Name**, shown and editable in the screen form
- The screen details also show the screen's **Placement Name**, **Multiplier Source Type** and **Multiplier Vendor**
- The Screens list has new **Player Name** and **State Code** columns, and a **State code** filter next to the status filter. The CSV download includes the new fields too
- The **Country** filter on the DOOH Metadata page is now a list of countries instead of a text box. Links shared before this change still open with the same country selected
- The screen form now checks the latest limits before saving: a **CPM** of at least **0.01**, an **average weekly audience** between **0** and **30,000,000**, and a **Player Name** of at most **255** characters

### Bug Fixes
- Creating a screen, saving changes to one and the default (soft) delete work again: the SSP now requires a State on every screen
- Saving or deleting a screen no longer clears its Player Name
- On the DOOH Metadata page, changing the **Country** or **Publisher ID** filter now goes back to page 1 instead of staying on the page you were on. A shared link that names a page still opens on that page

### Security
- **Logout** now ends your session on the SSP as well, so a copy of your login taken earlier stops working. It also signs you out of both production and acceptance and clears the Recent page's history from the browser
- The portal now tells browsers and caches not to store any of its data, so pages you viewed are not kept on disk after you log out

### Known limitations
- Older screens that have no State yet cannot be saved or deleted until one is picked in the screen's edit form. In the delete dialog such a screen is flagged as missing its State; untick it to delete the rest
- Older screens with a **CPM** below **0.01** or an **average weekly audience** above **30,000,000** are flagged the same way in the delete dialog until the value is corrected in the screen's edit form

## 2026-10-09

### Features
- The screen create and edit forms no longer ask for **Orientation** or **Device ID**. Orientation is now worked out automatically from the screen's resolution. Both values still appear in the Screens list, the screen details and the CSV download, and editing a screen keeps whatever they already held

## 2026-10-08

### Features
- Screens now have separate **Street** and **Street No.** fields instead of a single **Address** field — in the screen form, the Screens list and the CSV download. Older screens show their full previous address under **Street** until it is edited
- The **DOOH Metadata** table has new **Status**, **Placement** and **Address** columns, and shows country, venue type and venue taxonomy names instead of bare numbers; the map pop-up now shows the screen's address and venue type too
- **CPM** and **Currency Code** are now required when creating or editing a screen; new screens start at a price of **1 USD**, which you can change. A screen that has no price yet needs one before it can be saved

### Bug Fixes
- The **DOOH Metadata** page and its map load again
- The **Publisher** and **Country** filters on the DOOH Metadata page now narrow the results as expected
- Deleting a screen, or saving changes to one, no longer clears its street details
- The largest page size on the DOOH Metadata page is now **9,999** rows, so moving to the next page works at that size
- After saving a screen, the list and the screen's details show exactly what was stored
- A CPM of 0 is now caught in the form before saving, since a price must be above 0
- The delete confirmation no longer says deleted screens stop serving ads: for now they can still serve
- Deleted screens no longer appear on the **DOOH Metadata** page or its map
- Help tips in the screen form now fit inside their box instead of spilling over the fields below

## 2026-09-24

### Features
- Deleting screens from the placement Screens tab is now a **soft delete**: confirming marks the selected screens as `deleted` instead of removing them, so they stop serving and drop out of every filter except **Deleted only**, but can be brought back at any time by setting their status back to Active. The dialog says outright that it is sent as a full-row update built from the values each screen had when it was ticked, so an edit made to those screens elsewhere in the meantime is overwritten. The screen's publisher and placement ids are deliberately left out of that update — the SSP fills both in from the URL, and sending them made a legacy screen with no stored publisher fail the whole batch; the single-screen **Save** in the edit modal leaves them out too
- The confirmation dialog gained a **Permanently delete instead (cannot be undone)** checkbox that restores the previous irreversible purge; it is unchecked by default and stays the admin-only path, while the soft delete works with any account that can edit screens. It is not offered as the way past a screen the SSP would reject: it purges every ticked screen rather than the blocked ones
- The Screens status filter gained a **Deleted only** option, and deleted screens show a distinct rose **Deleted** badge in the grid and in the delete dialog instead of being labelled Inactive. **All** is unchanged and still lists active and inactive screens only — deleted ones are reached through the new option
- The screen edit modal can now set the status to **deleted** (and back to **active**) for a single screen without going through Select mode; the create form still offers only Active and Inactive
- When a soft delete is rejected because one of the selected screens no longer passes upstream validation, the error names the offending **screen id and player id** instead of the position in the request array, so the row can be unticked and the rest retried
- A selected screen the SSP would reject is flagged in the delete dialog with the fields at fault, and Confirm stays disabled until it is unticked — such a screen would otherwise fail the whole batch with an error naming no screen. The check covers the ten fields the SSP requires on every update (player id, resolution, venue type and taxonomy, coordinates, country, city, allowed content), counting a whitespace-only value as missing, both directions of the floor-price/currency pair, and the SSP's value bounds: latitude within ±90, longitude within ±180, a player id of at most 255 characters and a floor price that is not negative
- The screen edit modal applies those same rules to a single save, marking the offending field red instead of failing with an error that names none
- Soft delete is an ordinary screen edit upstream, so it works with any account that can edit screens — wider than the permanent delete, which stays `ADMINISTRATOR`-only. Grant screen-edit rights with that in mind
- The portal can now talk to either SSP instance without a rebuild: an environment switcher in the header (and on the login page) selects **Production** (`api.360yield.com`) or **Acceptance** (`api.360yielddev.com`), and every `/api/...` call carries the choice as an `X-Api-Env` header that the Go proxy resolves per request
- Both the upstream base URL and the OAuth client used to mint the token follow the selection, so an access token is always issued by the instance it is spent on; the same `IMPROVE_CLIENT_ID` / `IMPROVE_CLIENT_SECRET` is valid on both, so switching needs no extra secrets
- Tokens and recent-activity history are namespaced per environment in localStorage, so you stay logged into production and acceptance at the same time and switching does not log either session out; existing unscoped keys are migrated to production on first load, so nobody is logged out by the upgrade
- An orange accent strip below the header names the active environment and its host whenever it is not production, so an acceptance session cannot be mistaken for a production one; switching from the header does a full reload to `/recent`, because cached page state carries IDs that mean nothing in the other instance, and other open tabs reload into the new selection too rather than keep showing the old one
- A request naming an unconfigured environment is rejected with `400 unknown api environment` before it reaches any upstream, while a request with no header keeps behaving exactly as before (production), so an older cached bundle continues to work

### Known limitations
- Soft-deleted screens still appear on the **DOOH Metadata** page and its map. That page reads a different admin endpoint, which will stop returning deleted rows when SSP-1126 ships; until then its counts include screens the Screens tab lists only under **Deleted only**
- **Copy VAST Tag** still builds a production `https://ad.360yield.com/...` URL. That is the ad server rather than the API, and it is intentionally not switched — on acceptance the copied tag therefore points at the production ad server while carrying acceptance IDs

## 2026-09-23

### Features
- Screens can now be deleted from the placement Screens tab: a **Select** toggle turns on a checkbox column and a red **Delete (N)** button, backed by the inventory API's admin-only bulk delete endpoint
- Selection persists across pages, searches and status-filter changes, so screens from several pages can be collected into one deletion; a summary line shows the running count with a **Clear** link, and the selection stops at 1000 screens (the upstream per-request limit) with a note in that line
- Confirming opens a wide dialog listing every selected screen (ID, Player ID, Status, Placement ID, Publisher, Country) with a checkbox per row, so individual screens can be unticked before deleting
- Upstream validation failures (unknown id, concurrent delete, 404) and a 403 for non-admin users are shown inside the dialog with the upstream wording, and the dialog stays open so the selection can be adjusted and retried
- After a successful delete the grid refetches from page 1 and select mode stays on until **Done**; new backend route `DELETE /api/publishers/{publisherId}/placements/{placementId}/dooh-settings?ids=...` validates the id list (numeric CSV, max 1000) before forwarding it upstream verbatim, and nginx's request-line buffer was raised so a full 1000-id selector is not rejected with a 414

### Improvements
- Screen save and create errors now show the upstream validation text (`property: description`, one line per message) instead of collapsing everything into a generic "Save failed (400)"; the parsing lives in a shared `formatApiError` helper

## 2026-08-14

### Features
- Added a **Status** column (Active/Inactive) to the Screens grid, backed by the upstream `dooh-settings` API's new `status` field
- Create Screen form defaults new screens to Active; the Status dropdown (Active/Inactive) is editable on both create and edit
- Added a Status filter (All, Active only, Inactive only) to the Screens grid, defaulting to "Active only"
- CSV export from the Screens grid now respects the current search and status filters instead of exporting every screen

## 2026-08-06

### Features
- Added a **Basemap** switcher to the DOOH Metadata map tab: screens can now be viewed on either OpenStreetMap (Leaflet, keyless) or Google Maps, which has richer venue/POI data for verifying a screen sits at the expected location
- Google Maps uses `@vis.gl/react-google-maps` with `@googlemaps/markerclusterer`; markers are built imperatively and clustered so up to 2000 screens render without reconciling thousands of React elements
- The chosen basemap is remembered per browser and reflected in the URL as `?mapProvider=google`, so a map link opens on the same provider; it survives Table↔Map tab switches alongside the existing filters
- Each provider loads as its own lazy chunk, so opening the map downloads only the selected one and neither is in the initial bundle
- Google Maps requires `GOOGLE_MAPS_API_KEY` (see README); without it the Google option renders disabled with an explanatory tooltip and OpenStreetMap continues to work. OpenStreetMap stays the default so Google's billed map loads remain opt-in

### Improvements
- Widened the `.gitignore` env pattern to `.env*` (keeping `.env.example` tracked) so a local `frontend/.env.local` holding an API key can no longer be committed

## 2026-07-22

### Features
- Added a Map tab to the DOOH Metadata page (`/dooh-metadata/map`) that plots screens on an interactive Leaflet + OpenStreetMap map with marker clustering; the Table and Map tabs share the country/publisher filters and preserve them across tab switches
- Map screens load from the existing `/dooh-metadata` endpoint (up to a 2000-screen cap), with banners when the set is capped or when screens have no coordinates; clicking a pin shows screen ID, publisher, location, venue type, and coordinates
- Leaflet is lazy-loaded so it stays out of the initial bundle and only downloads when the Map tab is opened; the basemap lives behind a single config seam (`mapConfig.js`) for a later swap to a self-hosted or keyed tile provider

## 2026-07-09

### Features
- Added an "Appnexus" checkbox to the Create Placement modal (defaults to checked); backend now forwards the selected value instead of hardcoding `appnexus: true`, which previously caused creation to fail with `placement.appnexus.forbidden` for publishers without AppNexus enabled
- Placement detail info card now shows an "Appnexus" row (Enabled/Disabled); backend fetches it via an additional upstream call since the placements list endpoint doesn't return it
- Edit Placement modal now exposes "Status" (Active) and "Appnexus" (Enabled) checkboxes; unchecking Active automatically unchecks and disables Appnexus, since a placement can't have AppNexus enabled while inactive
- `StatusBadge` component accepts an optional `labels` prop so it can render "Enabled/Disabled" alongside its existing "Active/Inactive" usage
- Create Screen form now prefills Resolution Width (1920), Resolution Height (1080), and Currency Code (EUR) — all still editable; Orientation defaults to unselected
- Orientation on the Create/Edit Screen form is now a dropdown (empty, landscape, portrait, square) instead of free text

### Bug Fixes
- Fixed Create/Edit Placement modals showing a generic failure message instead of the upstream validation reason; both now parse the SSP's `{messages: [{description}]}` error shape
- Fixed `UpdatePublisherPlacement` discarding the real upstream error body on a failed placement update, always returning "failed to update placement name (site details were saved)" regardless of the actual cause
- Fixed disabling Appnexus on an existing placement failing validation ("appnexus name cannot be defined") because the stale `appnexus_name` field wasn't cleared when `appnexus` was set to false

## 2026-07-02

### Features
- Added "Create Screen" button to the Screens tab on the placement detail page; opens the existing screen modal in create mode with publisher ID and placement ID pre-filled (read-only), venue type taxonomy defaulting to "OpenOOH Venue Taxonomy 1.1", and allowed content defaulting to "VIDEO"
- Required fields (Player ID, Resolution Width/Height, Venue Type ID, Venue Type Tax, Latitude, Longitude, Country Code, City, Allowed Content) are marked with an asterisk and highlighted with a red border if left empty on submission
- `?` help tooltips on Venue Type ID (links to the OpenOOH taxonomy spec) and Country Code (ISO 3166-1 alpha-2 explanation)
- New `POST /api/publishers/{publisherId}/placements/{placementId}/dooh-settings` backend endpoint proxying the upstream create API; upstream validation errors are passed through to the UI verbatim
- On successful creation the screens grid refreshes automatically to show the new entry; the create URL (`?screen=new`) is shareable and reopens the form on load

## 2026-06-29

### Features
- Added hourly grouping option to reporting tabs on placement and publisher pages; backend maps the `hour` group-by to the `date_hour` dimension when forwarding to the upstream API, producing per-hour rows with timestamps like `2026-06-27 15:00:00.0`
- Group-by buttons are now ordered Hourly / Daily / Weekly / Monthly; hourly remains available (not disabled) when "Today" is selected, as it is the most useful granularity for a single-day range

## 2026-06-25

### Features
- Added "Today" quick alias to reporting date range selectors on placement and publisher pages; backend converts it to a fixed single-day range before forwarding to the upstream API
- Custom date range pickers now allow selecting today's date (previously capped at yesterday)

### Improvements
- Weekly and monthly group-by options are automatically reset to daily and disabled when "Today" is selected, since a single-day range is incompatible with multi-day time dimensions
- Date picker `max` constraint now uses the browser's local calendar date rather than UTC, preventing UTC+ users from being unable to select their local today

## 2026-06-24

### Features
- Added Edit button on the placement detail page: opens a pre-filled modal to update placement name, site URL, and max defaults; button is disabled until the full placement detail is loaded to prevent silent data-loss on max defaults
- New `PUT /api/publishers/{id}/placements/{placementId}` backend endpoint that orchestrates a GET-merge-PUT for both the upstream inventory (name + URL + max defaults) and placement (name) to avoid wiping unrelated fields; changing the name updates both resources in sync

## 2026-06-23

### Features
- Added placement info card on the Placement detail page: shows placement ID, type, site (name + ID), platform, site URL, and max defaults above the tabs; visible on both direct URL access and publisher-page navigation
- New `GET /api/publishers/{id}/placements/{placementId}` backend endpoint that facades two upstream calls — v2 placements search (returns inventory and platform fields) followed by inventory detail (returns site URL and max defaults)

### Bug Fixes
- Fixed placement detail page showing no card data on direct URL access (was calling a non-existent upstream endpoint that returned 403)

## 2026-06-22

### Features
- Added DOOH Metadata page (`/dooh-metadata`) with a 19-column scrollable grid of all screens from the upstream admin API; accessible from the top nav between Publishers and Changelog
- Filters by country code and publisher ID (debounced); filter state, page, and page size reflected in the URL for shareable links
- Configurable page size (10–10 000) persisted in localStorage; First/Prev/Next pagination using a limit+1 sentinel to avoid false "next page" prompts on exact-multiple-of-limit datasets
- Screen image preview modal: clicking "View" in the Screen Image column shows the image in an overlay instead of opening a new tab

### Bug Fixes
- Fixed non-200 upstream responses being forwarded with an empty body (frontend now receives the actual error body)
- Fixed `publisherId` filter accepting non-integer values that would cause upstream errors
- Fixed NaN page state when the URL contains a malformed `?page=` parameter
- Fixed page reset incorrectly firing on mount in React StrictMode when navigating to a shared URL with `?page=N`

## 2026-06-15

### Features
- Added Create DOOH Placement on the Publisher's Placements tab: "Create DOOH Placement" button opens a modal (Name, URL, Max Defaults; Creative Type fixed as Multiformat); backend orchestrates inventory → zone → placement creation in a single call with zone-aware rollback on failure
- Placements grid now sorted by ID descending so newly created placements appear at the top

### Bug Fixes
- Fixed path traversal vulnerability: publisher ID is now URL-escaped before interpolation into upstream API paths in the placement creation handler
- Fixed zone not being cleaned up when placement creation fails after the zone was already created
- Fixed stale "Placement created successfully." message reappearing after switching tabs and returning to Placements

## 2026-06-11

### Features
- Added Create User modal on the publisher Users tab: Console/API access types with role presets, searchable publisher multi-select; backend restricts creation to Publisher-type users
- Added Edit User modal opened by clicking a user row (shareable `?user={id}` URL): editable profile, active/inactive status, publishers, and access levels; User Type and Access Type are read-only; backend restricts editing to Publisher-type users

### Improvements
- Replaced stale backend token-refresh tests with coverage matching the client-driven refresh flow

### Bug Fixes
- Fixed "new version available" banner always showing when deployed from a non-main branch (e.g. `dev`); version check now compares against the branch the build was made from

## 2026-06-10

### Features
- Added shareable screen URL and Copy VAST Tag button on placement screens

## 2026-06-08

### Features
- Added Changelog page listing all releases grouped by date with category chips
- Added update notification banner that detects when a newer version is available on the main branch

### Bug Fixes
- Fixed publisher placements grid: switched to server-side pagination and search (was silently truncated to 100 results, breaking search for large publishers)
- Fixed active/inactive filter for placements: forwarded as `placement_status` to match the upstream API field name
- Fixed placement name fallback on direct navigation: increased fetch limit so names resolve correctly for publishers with more than 20 placements
- Fixed double upstream fetch when changing the active filter on the placements tab
- Added error feedback and stale-data clearing on placements fetch failure

### Improvements
- Added missing fields to placements data: `position`, `primary_size`, `zone_id`, `zone_name`

## 2026-06-05

### Features
- Added Publisher's Users tab
- Added Recent Activity page with localStorage-backed visit history and color-coded badges per page type

## 2026-06-03

### Improvements
- Reduced duplication across backend handlers and frontend components; extracted reusable helpers and hooks (useReportTab, ReportingTab, writeJSON, buildDims)

## 2026-06-02

### Features
- Added reporting tab to publisher page with groupBy toggle and date-descending sort

## 2026-05-29

### Features
- Added clickable screens grid with view/edit modal

### Improvements
- Added more columns to placements grid: type, site, platform
- Added favicon, header icon, and publisher name in placement back link

### Bug Fixes
- Deduplicated concurrent token refresh calls

## 2026-05-28

### Features
- Added job detail modal to bulk upload jobs grid with task breakdown and error messages
- Added Download CSV button to placement Screens tab
- Added bulk upload jobs tab to publisher page with URL-reflected tabs

### Improvements
- Moved token refresh responsibility from backend to frontend

### Bug Fixes
- Fixed bulk upload result display and surfaced upstream API errors

## 2026-05-27

### Features
- Added placement reporting tab with CSV export
- Added user profile page

### Improvements
- Added placements pagination and row hover highlight
- Set Publishers as the landing page

## 2026-05-26

### Features
- Added placement detail page with DOOH screens grid
- Added placements list page with backend fan-out and shared Layout

### Improvements
- Replaced flat fan-out placements page with two-level publisher → placement hierarchy
- Removed "#" prefix from all IDs in UI

### Bug Fixes
- Fixed publisher pagination via X-360-Content-Range header fallback

## 2026-05-22

### Features
- Initial release: Go proxy backend + React frontend
- Login page and dashboard with user details
