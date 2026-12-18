---
worth: no
where: frontend/src/utils/screenStatus.js:460
added: 2026-12-18
---
# a screen stored as Measurement Vendor Provided with no vendor cannot be saved

Upstream needs a non-blank `multiplier_vendor` in the same item whenever it carries
`multiplier_source_type_id: 1` (`placement.dooh.multiplier.vendor.required`), and does not consult the stored
row for it. Its own docs accept a gap that lets a screen be stored as type 1 with no vendor.

The edit Save always sends the stored pair, so such a screen would fail on that rule. `screenFormErrors`
blocks it before the `PUT` instead, marking the vendor required, and it cannot be saved until a vendor is
entered or the source type is changed in the same dialog. The soft delete leaves the pair out and is not
affected.

Kept by decision: the simpler "always send the pair" rule was chosen over sending it only when it changed.
The fix belongs upstream, by closing the gap that stores such rows.
