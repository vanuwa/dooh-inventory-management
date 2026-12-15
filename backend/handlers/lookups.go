package handlers

import (
	"net/http"
	"net/url"
)

// Countries handles GET /api/lookup/countries. No query parameter is forwarded: the UI
// loads the whole catalogue once, and upstream's search/code/sort filters are unused.
func (h *ProxyHandler) Countries(w http.ResponseWriter, r *http.Request) {
	h.proxy(w, r, http.MethodGet, "/lookup/v1/countries")
}

// States handles GET /api/lookup/states?country_code=XX. Only a non-empty country_code is
// forwarded; without it upstream returns every active state (~3,500), which the UI never
// asks for. Bodies, including a gateway 403, pass through unchanged.
func (h *ProxyHandler) States(w http.ResponseWriter, r *http.Request) {
	path := "/lookup/v1/states"
	if code := r.URL.Query().Get("country_code"); code != "" {
		path += "?" + url.Values{"country_code": {code}}.Encode()
	}
	h.proxy(w, r, http.MethodGet, path)
}
