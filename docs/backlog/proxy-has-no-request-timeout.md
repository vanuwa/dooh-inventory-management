---
worth: yes
where: backend/handlers/proxy.go:92
added: 2026-09-24
---
# the Go proxy has no upstream timeout, so nginx's 300s read timeout binds every API call

`proxy_read_timeout 300s` (`frontend/nginx.conf`) was raised for the 1000-row soft-delete `PUT`, but nginx
applies it to every proxied call: login, reports, publishers. A stuck upstream now pins each proxied
connection for five minutes instead of one. Nothing shorter bounds it: `handlers/proxy.go` uses
`http.DefaultClient` with no timeout, and `main.go` calls `http.ListenAndServe` with no `http.Server`
timeouts.

It was accepted on 2026-09-24 because narrowing it in nginx means a second `location` block that duplicates
the proxy headers. The Go-side fix avoids that.

Fix: give `handlers/proxy.go` an `http.Client` with a per-request timeout (long only for the DOOH settings
`PUT`), or add a regex `location` for that one path.
