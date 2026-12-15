---
worth: later
where: frontend/src/components/DeleteScreensModal.jsx:51
added: 2026-09-24
---
# a soft delete writes back a snapshot taken at selection time

The selection is a `Map<id, screen>` that deliberately survives paging, searching and filter changes, and the
soft-delete `PUT` overwrites the full row. A user who ticks rows, browses for a few minutes and then confirms
writes the pre-browse values of every field over anything another operator changed in the meantime.

This tab's own edit modal refreshes the snapshot on save, so only concurrent edits are exposed (another tab,
another user, a bulk-upload job). The confirmation dialog says outright that confirming rewrites the stored
values. The hard `DELETE ?ids=` carried only ids and had no such failure mode.

Deferred because the only faithful fix is re-fetching every checked row before building the body: up to 1000
sequential `GET .../dooh-settings/{id}` calls inside a click handler. Sending less is strictly worse:
- an omitted key becomes `NULL` upstream, so a minimal body would wipe `player_name` (full-replace since
  SSP-1213), `zip`, `street`, `street_number`, `device_id` and the rest;
- an omitted `cpm`/`currency_code` pair resets the price to 1 USD (SSP-1133).

Possible fixes:
- re-fetch the checked rows in `handleConfirm`, ideally through a bulk by-id read, which upstream does not
  offer yet;
- ask upstream for an endpoint that patches `status` alone, which would also settle
  `soft-delete-recomputes-orientation.md`.

The unknown that decides whether this is worth doing is whether concurrent edits to screens that are being
deleted actually happen.
