---
worth: later
where: frontend/src/components/DeleteScreensModal.jsx:51
added: 2026-09-24
---
# one invalid legacy row fails the whole soft-delete batch

The soft delete is one all-or-nothing `PUT`, and upstream re-validates every field of every row (the hard
`DELETE` validated none), so one screen that no longer passes current validation takes the whole selection
down with it.

**Caught before sending** by `partitionSoftDeletable`, because it can be decided from the row in hand:
- a missing required field, of the eleven (a whitespace-only value in a `@NotBlank` field included);
- either direction of the `cpm`/`currency_code` pair;
- the seven DTO bounds:
  - `lat` ±90 and `lon` ±180;
  - `player_id` up to 255 characters;
  - `cpm` at least 0.01, and `avg_weekly_audience` from 0 to 30,000,000 (both SSP-1177);
  - `street` up to 1024 characters and `street_number` up to 32.

The first ten required fields and the bounds fail at `@Valid` time with a 400 keyed on the bare property name
and no `dooh_settings[i]` index, so the error names no screen. The pair and `state_code` (SSP-1202) are
indexed `PlacementDoohValidatorImpl` errors, but they still fail the whole batch. `utils/screenStatus.js`
carries the upstream detail.

**Not caught, but attributable.** These need an upstream lookup or a rule the annotations do not capture.
Upstream reports them as indexed errors (`dooh_settings[7].venue_type_tax`), which `labelBatchErrors` rewrites
to `screen <id> (<player_id>) — <field>`, so the row can be unticked and the rest retried:
- an unresolvable or ambiguous `venue_type_tax`;
- an invalid `venue_type_id`;
- a non-URL `screen_img_url`;
- `validatePositive`'s `> 0` rule on `resolution_width`/`_height`, `venue_type_id`, `width` and `height`, and
  the duration rules;
- a malformed `state_code`, or one naming no active catalogue state (see
  `soft-delete-precheck-misses-deactivated-state.md`).

**Not caught, and unattributable.** A `country_code` whose country is no longer `REGULAR_STATUS` is not a
validator rule. `PlacementDoohConverter.applyScreenFields` throws `BadRequestApiException(country.not.found)`
after validation has passed, and `ExceptionHandlerController.createResponse` renders it with no
`property_name`. The operator sees only the rejected country code and cannot tell which of up to 1000 selected
screens holds it.

Ticking hard delete is never the way round this: it purges every ticked screen and cannot be undone. Untick
the named row, or repair it in the edit dialog, and retry.

Possible fix: fall back to per-row requests or chunked batches when a batch fails. The unknown that decides
whether this is worth doing is whether operators would accept losing the all-or-nothing guarantee, so that a
failed delete may have partly committed.
