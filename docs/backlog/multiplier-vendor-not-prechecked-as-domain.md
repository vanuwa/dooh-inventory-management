---
worth: later
where: frontend/src/utils/screenStatus.js:461
added: 2026-12-18
---
# a stored multiplier vendor that is not a bare domain fails every Save

Upstream checks every non-blank `multiplier_vendor` as a bare domain on every write, whatever the source type,
against commons-validator 1.7's frozen TLD list (`placement.dooh.multiplier.vendor.invalid`). The edit Save
always re-sends the stored vendor, so a screen whose vendor predates SSP-1161 (when no API wrote the column)
or uses a TLD newer than that list fails an unrelated edit.

The form checks only the 255-character limit (`multiplierVendorTooLong`), not the domain, so the SSP's error
shows in the dialog after the `PUT`. The user fixes it there: correct the vendor, or empty it under any type
other than Measurement Vendor Provided.

A client-side domain check was declined in favour of the length check alone: it would have to copy upstream's
frozen TLD list to agree with it. If these screens turn out to be common, sending the vendor only when it
changed would let them save untouched.
