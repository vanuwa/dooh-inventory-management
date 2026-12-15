---
worth: no
where: frontend/src/utils/screenStatus.js:38
added: 2026-09-24
---
# the "All" screen filter excludes deleted screens

The Screens status filter's **All** option sends no `status` parameter, so it inherits upstream's default
deny-list `status_id IS NULL OR status_id <> 3`: it means "everything except deleted" while labelled "All".

Not fixed because sending an explicit `active,inactive,deleted` allow-list instead would hide rows carrying a
`NULL` or unmapped `status_id`, with no option able to ask for them back, and deleted rows have their own
**Deleted only** option directly beneath it. Revisit only if the label confuses someone: relabel the option
"All except deleted", or add a fifth option with the explicit allow-list once a production `status_id` survey
shows nothing else is in use.
