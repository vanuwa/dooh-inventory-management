---
worth: yes
where: frontend/src/pages/PlacementDetail.jsx:997
added: 2026-12-15
---
# a screen whose country has no active states cannot be saved

Since SSP-1202 every `POST` and `PUT` needs a `state_code` naming an active catalogue state whose country part
equals `country_code`. For a legacy country with no active states no such value exists, so neither Save nor
the soft delete can succeed for that screen until its country changes. The only way to remove it is the
admin-only permanent delete.

The form says so ("No states are available for this country, so a screen cannot be saved here") instead of
letting the user earn the 400, and the soft-delete dialog blocks the row as missing `state_code`.

Blocked upstream, since nothing in this repository can supply a state the catalogue does not have. The fix is
to add the missing states to the catalogue, or to exempt such countries from the `state_code` requirement.
