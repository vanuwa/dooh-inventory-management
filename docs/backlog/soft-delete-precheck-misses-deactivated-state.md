---
worth: later
where: frontend/src/utils/screenStatus.js:220
added: 2026-12-15
---
# the soft-delete pre-check cannot see a deactivated catalogue state

`partitionSoftDeletable` checks only that `state_code` is present; it does not look it up. Upstream
re-validates the stored code on every `PUT`, and a state deactivated in the catalogue counts as unknown, so
the row fails the batch with `placement.dooh.state.code.unknown`. That error is indexed, so `labelBatchErrors`
names the screen and it can be unticked and the rest retried, but only after the batch has failed once. In
the edit dialog the value shows as `CC-SSS (not in catalogue)` once the country's states load, and picking an
active state repairs it.

Deferred because checking this client-side means fetching the states of every distinct country in the
selection before building the body. Upstream also caches each looked-up code for up to 60 minutes per
instance, so a client-side check could disagree with upstream inside that window anyway.

Possible fix: in `DeleteScreensModal`, load `useStates`-style lists for the selection's countries and block
rows whose `state_code` is not listed, as the required fields are blocked. The unknown that decides whether
this is worth doing is whether catalogue states actually get deactivated in practice.
