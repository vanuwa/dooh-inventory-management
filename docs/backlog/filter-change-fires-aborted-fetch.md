---
worth: yes
where: frontend/src/pages/PlacementDetail.jsx:219
added: 2026-08-14
---
# a Screens filter change off page 1 fires an extra, aborted fetch

The page-reset effect (`useEffect(() => { setPage(1) }, [committedSearch, statusFilter, committedStateCode])`)
and the data-fetch effect are separate. When a filter changes while not on page 1, both fire in the same
commit. The fetch runs first with the new filter but the stale `page`, and its request is aborted as soon as
`setPage(1)` re-renders. The result is one extra request per filter change off page 1, always aborted before
it is used, which the Go proxy and upstream still run to completion.

This predates the status filter (the search filter already had it); the status filter (2026-08-14) and the
state-code filter (2026-12-15) added triggers through the same pattern. `pages/DoohMetadata.jsx`'s
`pageFilters` reset accepts the same one-aborted-fetch trade-off.

Flagged by the `/simplify` efficiency review on 2026-08-14. Deferred because fixing it properly means
restructuring both effects, which changes the existing search-filter behaviour too.

Fix: merge the two effects, or reset `page` synchronously in the fetch effect when a filter changed, so only
one request fires per filter change.
