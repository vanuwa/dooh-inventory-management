---
worth: no
where: frontend/nginx.conf:22
added: 2026-09-24
---
# `client_max_body_size 8m` applies to the whole nginx server block

The body-size ceiling was raised for the 1000-row soft-delete `PUT`. The file is installed as
`/etc/nginx/conf.d/default.conf` inside the stock image's `http` block, so the server block is the only
context the directive can sit in here, and every route gets the 8 MB ceiling. That includes
`POST .../bulk-upload-jobs`, which nginx's 1 MB default used to bound. A spreadsheet between 1 MB and 8 MB
that used to get a 413 at the edge now reaches Go and the SSP.

Nothing is unbounded by it: `CreateJob` caps that route at `maxUploadBytes` (50 MB) with its own
`http.MaxBytesReader`, and `proxyDoohSettings` caps at `handlers.DoohSettingsMaxBody` (8 MB, guarded by
`TestProxyDoohSettings_RejectsOversizeBody`).

Not fixed because narrowing it means a second `location` block for `.../dooh-settings` that duplicates the
proxy headers, which is not worth it while Go already bounds both routes.
