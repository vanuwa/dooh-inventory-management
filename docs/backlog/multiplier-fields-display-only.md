---
worth: later
where: frontend/src/utils/screenStatus.js:266
added: 2026-12-15
---
# the screen multiplier fields cannot be edited in the portal

Upstream made `multiplier_source_type_id` and `multiplier_vendor` writable in SSP-1161. The portal only shows
`multiplier_source_type_name` and `multiplier_vendor` read-only in the view modal and the CSV, and
`NON_WRITTEN_KEYS` leaves both out of every write body.

Leaving them out loses nothing, because upstream keeps them when they are omitted. Echoing them back would do
harm: a type-1 row stored without a vendor (a gap upstream accepts) fails
`placement.dooh.multiplier.vendor.required`, which would kill a whole soft-delete batch. Changing a screen's
multiplier source therefore still needs the bulk upload or another SSP client. Editing them was out of scope
for the SSP-1202 sync.

Possible fix: make the pair editable in the form, send it only when the user changed it, and pre-check the
"type 1 needs a vendor in the same item" rule before sending. The unknown that decides whether this is worth
doing is whether operators need to change a screen's multiplier source from the portal rather than the bulk
upload.
