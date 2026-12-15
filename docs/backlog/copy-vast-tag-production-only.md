---
worth: no
where: frontend/src/pages/PlacementDetail.jsx:423
added: 2026-09-24
---
# Copy VAST Tag always points at the production ad server

The ad host `https://ad.360yield.com` is hardcoded and does not follow the API environment switcher. On
acceptance, the copied tag therefore points at the production ad server while carrying acceptance publisher
and placement ids.

Kept production-only by decision when the switcher landed: the ad server is a different host from the API
and was out of scope.

If that changes: add an `adHost` field to each row of `API_ENVIRONMENTS`
(`frontend/src/constants/apiEnvironments.js`) and build the URL from it.
