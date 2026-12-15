---
worth: no
where: frontend/src/constants/apiEnvironments.js:8
added: 2026-09-24
---
# the frontend hardcodes the environment hosts the proxy reads from env vars

`api.360yield.com` and `api.360yielddev.com` are hardcoded for the login host note and the non-production
accent strip. The proxy resolves the real base URLs from `IMPROVE_API_BASE_URL` and
`IMPROVE_ACCEPTANCE_API_BASE_URL`, so overriding either variable makes the UI name a host the proxy is not
using.

This is harmless for the default deployment (the values match `compose.yaml`), and the environment label, the
actual safety signal, stays correct either way.

Flagged by the review of the environment switcher. Not fixed because the alternatives were a new endpoint to
expose the resolved base URLs, or dropping the most concrete cue from the accent strip.
