---
worth: no
added: 2026-09-24
---
# a soft delete recomputes the screen's orientation upstream

`orientation` is `READ_ONLY` on the upstream DTO, and upstream's `PlacementDoohConverter.applyScreenFields`
recomputes it from the submitted resolution on any `PUT`. A legacy row whose stored orientation disagrees
with its resolution is therefore normalised as a side effect of being soft-deleted, and the row's history
diff shows the extra field.

Not fixed because nothing in this repository controls it, and the value is corrected rather than corrupted.
It would take an upstream endpoint that patches `status` alone (see
`soft-delete-writes-selection-snapshot.md`).
