package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"reflect"
	"regexp"
	"strconv"
	"strings"
	"testing"

	"dooh-backend/config"
	"dooh-backend/handlers"
)

// Improve Digital token response shape (non-standard).
const (
	mockTokenBody    = `{"value":"mock-access-token","refreshToken":{"value":"mock-refresh-token"}}`
	mockNewTokenBody = `{"value":"new-access-token","refreshToken":{"value":"new-refresh-token"}}`
	mockUserBody     = `{"id":1,"username":"testuser","email":"test@example.com"}`
)

// mockUpstream starts a test server simulating the Improve Digital API.
func mockUpstream(t *testing.T, routes map[string]http.HandlerFunc) *httptest.Server {
	t.Helper()
	mux := http.NewServeMux()
	for path, h := range routes {
		mux.HandleFunc(path, h)
	}
	s := httptest.NewServer(mux)
	t.Cleanup(s.Close)
	return s
}

// appServer builds the full application handler with both environments pointed at the
// same upstream, for tests that do not care which one a request selected.
func appServer(t *testing.T, upstreamURL string) *httptest.Server {
	t.Helper()
	return appServerEnvs(t, upstreamURL, upstreamURL)
}

// appServerEnvs builds the application handler with two upstream instances configured, so
// a test can assert which one a request actually reached. The acceptance OAuth client is
// deliberately different from the production one: the environments share a client today,
// so only distinct fixtures can prove the credentials follow the selected environment.
func appServerEnvs(t *testing.T, prodURL, acceptanceURL string) *httptest.Server {
	t.Helper()
	cfg := &config.Config{
		Environments: map[string]config.Environment{
			config.EnvProduction: {
				BaseURL:      prodURL,
				ClientID:     "test-client-id",
				ClientSecret: "test-client-secret",
			},
			config.EnvAcceptance: {
				BaseURL:      acceptanceURL,
				ClientID:     "acc-client-id",
				ClientSecret: "acc-client-secret",
			},
		},
		FrontendOrigin: "http://localhost:3000",
		Port:           "0",
	}
	s := httptest.NewServer(newHandler(cfg))
	t.Cleanup(s.Close)
	return s
}

// --- Auth ---

func TestLogin_Success(t *testing.T) {
	upstream := mockUpstream(t, map[string]http.HandlerFunc{
		"/oauth/token": func(w http.ResponseWriter, r *http.Request) {
			if err := r.ParseForm(); err != nil {
				t.Fatalf("parse form: %v", err)
			}
			if got := r.FormValue("grant_type"); got != "password" {
				t.Errorf("grant_type: want %q, got %q", "password", got)
			}
			if got := r.FormValue("client_id"); got != "test-client-id" {
				t.Errorf("client_id: want %q, got %q", "test-client-id", got)
			}
			w.Header().Set("Content-Type", "application/json")
			w.Write([]byte(mockTokenBody))
		},
	})

	app := appServer(t, upstream.URL)

	resp, err := http.Post(app.URL+"/api/auth/login", "application/json",
		strings.NewReader(`{"username":"user","password":"pass"}`))
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status: want 200, got %d", resp.StatusCode)
	}

	var body map[string]string
	if err := json.NewDecoder(resp.Body).Decode(&body); err != nil {
		t.Fatal(err)
	}
	if body["access_token"] != "mock-access-token" {
		t.Errorf("access_token: want %q, got %q", "mock-access-token", body["access_token"])
	}
	if body["refresh_token"] != "mock-refresh-token" {
		t.Errorf("refresh_token: want %q, got %q", "mock-refresh-token", body["refresh_token"])
	}
}

func TestLogin_InvalidCredentials(t *testing.T) {
	upstream := mockUpstream(t, map[string]http.HandlerFunc{
		"/oauth/token": func(w http.ResponseWriter, _ *http.Request) {
			w.WriteHeader(http.StatusUnauthorized)
		},
	})

	app := appServer(t, upstream.URL)

	resp, err := http.Post(app.URL+"/api/auth/login", "application/json",
		strings.NewReader(`{"username":"bad","password":"creds"}`))
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusUnauthorized {
		t.Errorf("status: want 401, got %d", resp.StatusCode)
	}
}

func TestLogin_MethodNotAllowed(t *testing.T) {
	app := appServer(t, "http://unused")

	resp, err := http.Get(app.URL + "/api/auth/login")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusMethodNotAllowed {
		t.Errorf("status: want 405, got %d", resp.StatusCode)
	}
}

func TestLogin_EmptyBody(t *testing.T) {
	app := appServer(t, "http://unused")

	resp, err := http.Post(app.URL+"/api/auth/login", "application/json",
		strings.NewReader(`{}`))
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusBadRequest {
		t.Errorf("status: want 400, got %d", resp.StatusCode)
	}
}

func TestRefresh_Success(t *testing.T) {
	upstream := mockUpstream(t, map[string]http.HandlerFunc{
		"/oauth/token": func(w http.ResponseWriter, r *http.Request) {
			if err := r.ParseForm(); err != nil {
				t.Fatalf("parse form: %v", err)
			}
			if got := r.FormValue("grant_type"); got != "refresh_token" {
				t.Errorf("grant_type: want %q, got %q", "refresh_token", got)
			}
			if got := r.FormValue("refresh_token"); got != "mock-refresh-token" {
				t.Errorf("refresh_token: want %q, got %q", "mock-refresh-token", got)
			}
			w.Header().Set("Content-Type", "application/json")
			w.Write([]byte(mockNewTokenBody))
		},
	})

	app := appServer(t, upstream.URL)

	resp, err := http.Post(app.URL+"/api/auth/refresh", "application/json",
		strings.NewReader(`{"refresh_token":"mock-refresh-token"}`))
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status: want 200, got %d", resp.StatusCode)
	}

	var body map[string]string
	if err := json.NewDecoder(resp.Body).Decode(&body); err != nil {
		t.Fatal(err)
	}
	if body["access_token"] != "new-access-token" {
		t.Errorf("access_token: want %q, got %q", "new-access-token", body["access_token"])
	}
	if body["refresh_token"] != "new-refresh-token" {
		t.Errorf("refresh_token: want %q, got %q", "new-refresh-token", body["refresh_token"])
	}
}

func TestRefresh_MissingToken(t *testing.T) {
	app := appServer(t, "http://unused")

	resp, err := http.Post(app.URL+"/api/auth/refresh", "application/json",
		strings.NewReader(`{}`))
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusBadRequest {
		t.Errorf("status: want 400, got %d", resp.StatusCode)
	}
}

func TestRefresh_UpstreamRejects_Returns401(t *testing.T) {
	upstream := mockUpstream(t, map[string]http.HandlerFunc{
		"/oauth/token": func(w http.ResponseWriter, _ *http.Request) {
			w.WriteHeader(http.StatusUnauthorized)
		},
	})

	app := appServer(t, upstream.URL)

	resp, err := http.Post(app.URL+"/api/auth/refresh", "application/json",
		strings.NewReader(`{"refresh_token":"expired-refresh-token"}`))
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusUnauthorized {
		t.Errorf("status: want 401, got %d", resp.StatusCode)
	}
}

// postLogout sends POST /api/auth/logout with body, selecting env when it is not empty.
func postLogout(t *testing.T, appURL, env, body string) *http.Response {
	t.Helper()
	req, err := http.NewRequest(http.MethodPost, appURL+"/api/auth/logout", strings.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Content-Type", "application/json")
	if env != "" {
		req.Header.Set(handlers.EnvHeader, env)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { resp.Body.Close() })
	return resp
}

func TestLogout_RevokesAccessTokenWithClientCredentials(t *testing.T) {
	revoked := 0
	upstream := mockUpstream(t, map[string]http.HandlerFunc{
		"/oauth/logout/": func(w http.ResponseWriter, r *http.Request) {
			revoked++
			if r.Method != http.MethodPost {
				t.Errorf("method: want POST, got %s", r.Method)
			}
			if r.URL.Path != "/oauth/logout/mock-access-token" {
				t.Errorf("path: want /oauth/logout/mock-access-token, got %s", r.URL.Path)
			}
			id, secret, ok := r.BasicAuth()
			if !ok || id != "test-client-id" || secret != "test-client-secret" {
				t.Errorf("basic auth: want test-client-id/test-client-secret, got %q/%q (ok=%v)", id, secret, ok)
			}
			w.WriteHeader(http.StatusNoContent)
		},
		"/oauth/token": func(w http.ResponseWriter, _ *http.Request) {
			t.Error("a live access token must be revoked directly, without a refresh")
		},
	})
	app := appServer(t, upstream.URL)

	resp := postLogout(t, app.URL, "", `{"access_token":"mock-access-token","refresh_token":"mock-refresh-token"}`)

	if resp.StatusCode != http.StatusNoContent {
		t.Errorf("status: want 204, got %d", resp.StatusCode)
	}
	if revoked != 1 {
		t.Errorf("upstream revocations: want 1, got %d", revoked)
	}
	if got := resp.Header.Get("Clear-Site-Data"); got != `"cache"` {
		t.Errorf("Clear-Site-Data: want %q, got %q", `"cache"`, got)
	}
}

// An expired access token is unknown upstream (404), which would leave its refresh token
// alive. The proxy trades the refresh token for a fresh access token and revokes that.
func TestLogout_ExpiredAccessTokenIsRevokedThroughTheRefreshToken(t *testing.T) {
	var revoked []string
	upstream := mockUpstream(t, map[string]http.HandlerFunc{
		"/oauth/logout/": func(w http.ResponseWriter, r *http.Request) {
			token := strings.TrimPrefix(r.URL.Path, "/oauth/logout/")
			revoked = append(revoked, token)
			if token == "expired-access-token" {
				w.WriteHeader(http.StatusNotFound)
				return
			}
			w.WriteHeader(http.StatusNoContent)
		},
		"/oauth/token": func(w http.ResponseWriter, r *http.Request) {
			if err := r.ParseForm(); err != nil {
				t.Fatalf("parse form: %v", err)
			}
			if got := r.FormValue("grant_type"); got != "refresh_token" {
				t.Errorf("grant_type: want refresh_token, got %q", got)
			}
			if got := r.FormValue("refresh_token"); got != "mock-refresh-token" {
				t.Errorf("refresh_token: want mock-refresh-token, got %q", got)
			}
			w.Header().Set("Content-Type", "application/json")
			w.Write([]byte(mockNewTokenBody))
		},
	})
	app := appServer(t, upstream.URL)

	resp := postLogout(t, app.URL, "", `{"access_token":"expired-access-token","refresh_token":"mock-refresh-token"}`)

	if resp.StatusCode != http.StatusNoContent {
		t.Errorf("status: want 204, got %d", resp.StatusCode)
	}
	want := []string{"expired-access-token", "new-access-token"}
	if !reflect.DeepEqual(revoked, want) {
		t.Errorf("revoked: want %v, got %v", want, revoked)
	}
}

// Both tokens already dead upstream: nothing is left to revoke, which is a success.
func TestLogout_TokensUnknownUpstreamIsSuccess(t *testing.T) {
	upstream := mockUpstream(t, map[string]http.HandlerFunc{
		"/oauth/logout/": func(w http.ResponseWriter, _ *http.Request) {
			w.WriteHeader(http.StatusNotFound)
		},
		"/oauth/token": func(w http.ResponseWriter, _ *http.Request) {
			w.WriteHeader(http.StatusUnauthorized)
		},
	})
	app := appServer(t, upstream.URL)

	resp := postLogout(t, app.URL, "", `{"access_token":"gone","refresh_token":"gone-too"}`)

	if resp.StatusCode != http.StatusNoContent {
		t.Errorf("status: want 204, got %d", resp.StatusCode)
	}
}

func TestLogout_UpstreamFailureIs502(t *testing.T) {
	upstream := mockUpstream(t, map[string]http.HandlerFunc{
		"/oauth/logout/": func(w http.ResponseWriter, _ *http.Request) {
			w.WriteHeader(http.StatusUnauthorized)
		},
	})
	app := appServer(t, upstream.URL)

	resp := postLogout(t, app.URL, "", `{"access_token":"mock-access-token"}`)

	if resp.StatusCode != http.StatusBadGateway {
		t.Errorf("status: want 502, got %d", resp.StatusCode)
	}
}

func TestLogout_NoTokensCallsNothing(t *testing.T) {
	upstream := mockUpstream(t, map[string]http.HandlerFunc{
		"/": func(w http.ResponseWriter, r *http.Request) {
			t.Errorf("unexpected upstream call: %s %s", r.Method, r.URL.Path)
		},
	})
	app := appServer(t, upstream.URL)

	resp := postLogout(t, app.URL, "", `{}`)

	if resp.StatusCode != http.StatusNoContent {
		t.Errorf("status: want 204, got %d", resp.StatusCode)
	}
}

func TestLogout_InvalidBodyIs400(t *testing.T) {
	app := appServer(t, "http://unused")

	resp := postLogout(t, app.URL, "", `not json`)

	if resp.StatusCode != http.StatusBadRequest {
		t.Errorf("status: want 400, got %d", resp.StatusCode)
	}
}

// The token is one path segment upstream; a value carrying / or ? must stay inside it.
func TestLogout_EscapesTheTokenIntoOnePathSegment(t *testing.T) {
	upstream := mockUpstream(t, map[string]http.HandlerFunc{
		"/oauth/logout/": func(w http.ResponseWriter, r *http.Request) {
			if got := r.URL.EscapedPath(); got != "/oauth/logout/a%2Fb%3Fc" {
				t.Errorf("escaped path: want /oauth/logout/a%%2Fb%%3Fc, got %s", got)
			}
			if r.URL.RawQuery != "" {
				t.Errorf("query: want none, got %q", r.URL.RawQuery)
			}
			w.WriteHeader(http.StatusNoContent)
		},
	})
	app := appServer(t, upstream.URL)

	resp := postLogout(t, app.URL, "", `{"access_token":"a/b?c"}`)

	if resp.StatusCode != http.StatusNoContent {
		t.Errorf("status: want 204, got %d", resp.StatusCode)
	}
}

func TestLogout_RevokesOnTheSelectedEnvironment(t *testing.T) {
	prod := mockUpstream(t, map[string]http.HandlerFunc{
		"/": func(w http.ResponseWriter, r *http.Request) {
			t.Errorf("production must not be called: %s %s", r.Method, r.URL.Path)
		},
	})
	acceptance := mockUpstream(t, map[string]http.HandlerFunc{
		"/oauth/logout/": func(w http.ResponseWriter, r *http.Request) {
			id, secret, _ := r.BasicAuth()
			if id != "acc-client-id" || secret != "acc-client-secret" {
				t.Errorf("basic auth: want the acceptance client, got %q/%q", id, secret)
			}
			w.WriteHeader(http.StatusNoContent)
		},
	})
	app := appServerEnvs(t, prod.URL, acceptance.URL)

	resp := postLogout(t, app.URL, config.EnvAcceptance, `{"access_token":"acc-token"}`)

	if resp.StatusCode != http.StatusNoContent {
		t.Errorf("status: want 204, got %d", resp.StatusCode)
	}
}

// --- Caching ---

// Every API response must say no-store: proxied data, token responses, the proxy's own
// errors and preflights alike.
func TestNoStore_EveryResponseIsUncacheable(t *testing.T) {
	upstream := mockUpstream(t, map[string]http.HandlerFunc{
		"/common/v1/user-details": func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			w.Header().Set("Cache-Control", "max-age=600")
			w.Write([]byte(mockUserBody))
		},
		"/oauth/token": func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			w.Write([]byte(mockTokenBody))
		},
	})
	app := appServer(t, upstream.URL)

	request := func(method, path, env, body string) *http.Request {
		req, err := http.NewRequest(method, app.URL+path, strings.NewReader(body))
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("X-Access-Token", "mock-access-token")
		if env != "" {
			req.Header.Set(handlers.EnvHeader, env)
		}
		return req
	}
	cases := map[string]*http.Request{
		"proxied GET":         request(http.MethodGet, "/api/user/details", "", ""),
		"login":               request(http.MethodPost, "/api/auth/login", "", `{"username":"u","password":"p"}`),
		"unknown environment": request(http.MethodGet, "/api/user/details", "nowhere", ""),
		"read-only refusal":   request(http.MethodPost, "/api/publishers", "", ""),
		"preflight":           request(http.MethodOptions, "/api/user/details", "", ""),
	}
	for name, req := range cases {
		t.Run(name, func(t *testing.T) {
			resp, err := http.DefaultClient.Do(req)
			if err != nil {
				t.Fatal(err)
			}
			defer resp.Body.Close()
			if got := resp.Header.Values("Cache-Control"); !reflect.DeepEqual(got, []string{"no-store"}) {
				t.Errorf("Cache-Control: want [no-store], got %v (status %d)", got, resp.StatusCode)
			}
		})
	}
}

// --- Proxy / user details ---

func TestUserDetails_Success(t *testing.T) {
	upstream := mockUpstream(t, map[string]http.HandlerFunc{
		"/common/v1/user-details": func(w http.ResponseWriter, r *http.Request) {
			if got := r.Header.Get("Authorization"); got != "Bearer mock-access-token" {
				t.Errorf("Authorization: want %q, got %q", "Bearer mock-access-token", got)
			}
			w.Header().Set("Content-Type", "application/json")
			w.Write([]byte(mockUserBody))
		},
	})

	app := appServer(t, upstream.URL)

	req, _ := http.NewRequest(http.MethodGet, app.URL+"/api/user/details", nil)
	req.Header.Set("X-Access-Token", "mock-access-token")

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status: want 200, got %d", resp.StatusCode)
	}
	body, _ := io.ReadAll(resp.Body)
	if string(body) != mockUserBody {
		t.Errorf("body: want %q, got %q", mockUserBody, string(body))
	}
}

// Refresh is client-driven: the backend passes upstream 401s through untouched
// so the frontend can refresh via POST /api/auth/refresh and retry.
func TestUserDetails_Upstream401PassesThrough(t *testing.T) {
	refreshCalled := false

	upstream := mockUpstream(t, map[string]http.HandlerFunc{
		"/common/v1/user-details": func(w http.ResponseWriter, _ *http.Request) {
			w.WriteHeader(http.StatusUnauthorized)
		},
		"/oauth/token": func(w http.ResponseWriter, _ *http.Request) {
			refreshCalled = true
			w.WriteHeader(http.StatusUnauthorized)
		},
	})

	app := appServer(t, upstream.URL)

	req, _ := http.NewRequest(http.MethodGet, app.URL+"/api/user/details", nil)
	req.Header.Set("X-Access-Token", "expired-token")

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusUnauthorized {
		t.Errorf("status: want 401, got %d", resp.StatusCode)
	}
	if refreshCalled {
		t.Error("backend must not call /oauth/token; refresh is client-driven")
	}
}

// --- Publishers ---

const (
	mockPublisherListBody    = `{"publishers":[{"id":42,"name":"Pub One","active":true,"business_unit_name":"Test BU","seller_type":"PUBLISHER","azerion_owned":false}],"totalNumberOfElemements":1}`
	mockPublisherItemBody    = `{"id":42,"name":"Pub One"}`
	mockPubPlacementsBody    = `{"publisher_placements_v2":[{"id":101,"name":"Screen A","placement_status":true,"type":"display"},{"id":102,"name":"Screen B","placement_status":false,"type":"video"}]}`
	mockDoohSettingsBody     = `{"dooh_settings":[{"id":1,"player_id":"PL-001","status":"active","device_id":"DEV-001","orientation":"LANDSCAPE","resolution_width":1920,"resolution_height":1080,"country_code":"NL","city":"Amsterdam","cpm":5.0,"currency_code":"EUR"}],"totalNumberOfElemements":1}`
	mockReportPreviewBody    = `{"column_order":[{"id":"day","display":"Day"},{"id":"impressions","display":"Impressions"}],"rows":[{"day":"2026-05-20","impressions":"5000"}]}`
	mockGenerationStatusBody = `{"report_generation_id":"abc123","status_name":"FINISHED_OK","report_download_url":"https://cdn.example.com/report.csv"}`
)

func TestPublishers_Success(t *testing.T) {
	upstream := mockUpstream(t, map[string]http.HandlerFunc{
		"/admin/v1/publishers": func(w http.ResponseWriter, r *http.Request) {
			if got := r.Header.Get("Authorization"); got != "Bearer mock-access-token" {
				t.Errorf("Authorization: want %q, got %q", "Bearer mock-access-token", got)
			}
			if got := r.URL.Query().Get("sort"); got != "-id" {
				t.Errorf("sort: want %q, got %q", "-id", got)
			}
			w.Header().Set("Content-Type", "application/json")
			w.Write([]byte(mockPublisherListBody))
		},
	})

	app := appServer(t, upstream.URL)

	req, _ := http.NewRequest(http.MethodGet, app.URL+"/api/publishers", nil)
	req.Header.Set("X-Access-Token", "mock-access-token")

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status: want 200, got %d", resp.StatusCode)
	}

	var body struct {
		Publishers []map[string]any `json:"publishers"`
		Total      int              `json:"total"`
		Page       int              `json:"page"`
		Limit      int              `json:"limit"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&body); err != nil {
		t.Fatal(err)
	}
	if len(body.Publishers) != 1 {
		t.Errorf("publishers: want 1, got %d", len(body.Publishers))
	}
	if body.Total != 1 {
		t.Errorf("total: want 1, got %d", body.Total)
	}
	if body.Page != 1 {
		t.Errorf("page: want 1, got %d", body.Page)
	}
}

func TestPublishers_SearchPassthrough(t *testing.T) {
	upstream := mockUpstream(t, map[string]http.HandlerFunc{
		"/admin/v1/publishers": func(w http.ResponseWriter, r *http.Request) {
			if got := r.URL.Query().Get("search"); got != "test pub" {
				t.Errorf("search: want %q, got %q", "test pub", got)
			}
			w.Header().Set("Content-Type", "application/json")
			w.Write([]byte(mockPublisherListBody))
		},
	})

	app := appServer(t, upstream.URL)

	req, _ := http.NewRequest(http.MethodGet, app.URL+"/api/publishers?search=test+pub", nil)
	req.Header.Set("X-Access-Token", "mock-access-token")

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status: want 200, got %d", resp.StatusCode)
	}
}

func TestPublishers_ActivePassthrough(t *testing.T) {
	upstream := mockUpstream(t, map[string]http.HandlerFunc{
		"/admin/v1/publishers": func(w http.ResponseWriter, r *http.Request) {
			if got := r.URL.Query().Get("active"); got != "false" {
				t.Errorf("active: want %q, got %q", "false", got)
			}
			w.Header().Set("Content-Type", "application/json")
			w.Write([]byte(mockPublisherListBody))
		},
	})

	app := appServer(t, upstream.URL)

	req, _ := http.NewRequest(http.MethodGet, app.URL+"/api/publishers?active=false", nil)
	req.Header.Set("X-Access-Token", "mock-access-token")

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status: want 200, got %d", resp.StatusCode)
	}
}

func TestPublisherDetail_Success(t *testing.T) {
	upstream := mockUpstream(t, map[string]http.HandlerFunc{
		"/admin/v1/publishers/42": func(w http.ResponseWriter, r *http.Request) {
			if got := r.Header.Get("Authorization"); got != "Bearer mock-access-token" {
				t.Errorf("Authorization: want %q, got %q", "Bearer mock-access-token", got)
			}
			w.Header().Set("Content-Type", "application/json")
			w.Write([]byte(mockPublisherItemBody))
		},
	})

	app := appServer(t, upstream.URL)

	req, _ := http.NewRequest(http.MethodGet, app.URL+"/api/publishers/42", nil)
	req.Header.Set("X-Access-Token", "mock-access-token")

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status: want 200, got %d", resp.StatusCode)
	}

	var body map[string]any
	if err := json.NewDecoder(resp.Body).Decode(&body); err != nil {
		t.Fatal(err)
	}
	if body["name"] != "Pub One" {
		t.Errorf("name: want %q, got %v", "Pub One", body["name"])
	}
}

func TestPublisherPlacements_Success(t *testing.T) {
	upstream := mockUpstream(t, map[string]http.HandlerFunc{
		"/publisher/v2/publishers/42/placements": func(w http.ResponseWriter, r *http.Request) {
			if got := r.Header.Get("Authorization"); got != "Bearer mock-access-token" {
				t.Errorf("Authorization: want %q, got %q", "Bearer mock-access-token", got)
			}
			w.Header().Set("Content-Type", "application/json")
			w.Write([]byte(mockPubPlacementsBody))
		},
	})

	app := appServer(t, upstream.URL)

	req, _ := http.NewRequest(http.MethodGet, app.URL+"/api/publishers/42/placements", nil)
	req.Header.Set("X-Access-Token", "mock-access-token")

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status: want 200, got %d", resp.StatusCode)
	}

	var body struct {
		Placements []map[string]any `json:"placements"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&body); err != nil {
		t.Fatal(err)
	}
	if len(body.Placements) != 2 {
		t.Errorf("placements: want 2, got %d", len(body.Placements))
	}
}

func TestGetPublisherPlacement_IncludesAppnexus(t *testing.T) {
	upstream := mockUpstream(t, map[string]http.HandlerFunc{
		"/publisher/v2/publishers/42/placements": func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			w.Write([]byte(`{"publisher_placements_v2":[{"id":101,"name":"Screen A","placement_status":true,"inventory_id":100,"zone_id":200}]}`))
		},
		"/publisher/v1/publishers/42/inventories/100": func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			w.Write([]byte(`{"url":"example.com","max_defaults":3}`))
		},
		"/publisher/v1/publishers/42/inventories/100/zones/200/placements/101": func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			w.Write([]byte(`{"appnexus":true}`))
		},
	})
	app := appServer(t, upstream.URL)

	req, _ := http.NewRequest(http.MethodGet, app.URL+"/api/publishers/42/placements/101", nil)
	req.Header.Set("X-Access-Token", "mock-access-token")

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status: want 200, got %d", resp.StatusCode)
	}
	var body map[string]any
	if err := json.NewDecoder(resp.Body).Decode(&body); err != nil {
		t.Fatal(err)
	}
	if got := body["appnexus"]; got != true {
		t.Errorf("appnexus: want true, got %v", got)
	}
}

// --- Placement dooh-settings ---

func TestPlacementDoohSettings_Success(t *testing.T) {
	upstream := mockUpstream(t, map[string]http.HandlerFunc{
		"/publisher/v1/placements/101/dooh-settings": func(w http.ResponseWriter, r *http.Request) {
			if got := r.Header.Get("Authorization"); got != "Bearer mock-access-token" {
				t.Errorf("Authorization: want %q, got %q", "Bearer mock-access-token", got)
			}
			w.Header().Set("Content-Type", "application/json")
			w.Write([]byte(mockDoohSettingsBody))
		},
	})

	app := appServer(t, upstream.URL)

	req, _ := http.NewRequest(http.MethodGet, app.URL+"/api/publishers/42/placements/101/dooh-settings", nil)
	req.Header.Set("X-Access-Token", "mock-access-token")

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status: want 200, got %d", resp.StatusCode)
	}

	var body struct {
		DoohSettings []map[string]any `json:"dooh_settings"`
		Total        int64            `json:"total"`
		Page         int              `json:"page"`
		Limit        int              `json:"limit"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&body); err != nil {
		t.Fatal(err)
	}
	if len(body.DoohSettings) != 1 {
		t.Errorf("dooh_settings: want 1, got %d", len(body.DoohSettings))
	}
	if body.Total != 1 {
		t.Errorf("total: want 1, got %d", body.Total)
	}
	if body.Page != 1 {
		t.Errorf("page: want 1, got %d", body.Page)
	}
	if got := body.DoohSettings[0]["status"]; got != "active" {
		t.Errorf("status: want %q, got %v", "active", got)
	}
}

// TestPlacementDoohSettings_PreservesNullColumns pins the round trip for the columns that
// are nullable on the upstream PlacementDooh entity: they must stay JSON null rather than
// decode into a zero value. A NULL lat/lon arriving as 0 would be a valid WGS84 coordinate
// that the soft delete writes straight back, relocating the screen to Null Island; a NULL
// resolution or venue type arriving as 0 would be written back as a bogus positive-number
// failure. The soft-delete body builder drops a null but keeps a 0, so this is what makes
// its filter sufficient.
func TestPlacementDoohSettings_PreservesNullColumns(t *testing.T) {
	const upstreamBody = `{"dooh_settings":[{"id":4711,"player_id":"p-1","status":"active","lat":null,"lon":null,"resolution_width":null,"resolution_height":null,"venue_type_id":null,"country_code":"NL","city":"Amsterdam"}],"totalNumberOfElemements":1}`

	upstream := mockUpstream(t, map[string]http.HandlerFunc{
		"/publisher/v1/placements/101/dooh-settings": func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			w.Write([]byte(upstreamBody))
		},
	})

	app := appServer(t, upstream.URL)

	req, _ := http.NewRequest(http.MethodGet, app.URL+"/api/publishers/42/placements/101/dooh-settings", nil)
	req.Header.Set("X-Access-Token", "mock-access-token")

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()

	var body struct {
		DoohSettings []map[string]any `json:"dooh_settings"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&body); err != nil {
		t.Fatal(err)
	}
	if len(body.DoohSettings) != 1 {
		t.Fatalf("dooh_settings: want 1, got %d", len(body.DoohSettings))
	}
	for _, key := range []string{"lat", "lon", "resolution_width", "resolution_height", "venue_type_id"} {
		value, present := body.DoohSettings[0][key]
		if !present {
			t.Errorf("%s: key missing from the proxied row", key)
			continue
		}
		if value != nil {
			t.Errorf("%s: want null, got %v", key, value)
		}
	}
}

// getDoohSettingRow fetches path through the proxy and returns the single screen row it
// carries, from either the list ("dooh_settings") or the item ("dooh_setting") envelope.
func getDoohSettingRow(t *testing.T, appURL, path string) map[string]any {
	t.Helper()
	req, _ := http.NewRequest(http.MethodGet, appURL+path, nil)
	req.Header.Set("X-Access-Token", "mock-access-token")

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status: want 200, got %d", resp.StatusCode)
	}

	var body struct {
		DoohSettings []map[string]any `json:"dooh_settings"`
		DoohSetting  map[string]any   `json:"dooh_setting"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&body); err != nil {
		t.Fatal(err)
	}
	if body.DoohSetting != nil {
		return body.DoohSetting
	}
	if len(body.DoohSettings) != 1 {
		t.Fatalf("dooh_settings: want 1, got %d", len(body.DoohSettings))
	}
	return body.DoohSettings[0]
}

// TestPlacementDoohSettings_CarriesStreetFields pins SSP-1134: street / street_number replaced
// address, and both the list and the item GET must carry them. The soft delete and the
// single-screen Save are full-replace PUTs built from these rows, so a field the proxy drops
// here is a field those writes silently wipe upstream.
func TestPlacementDoohSettings_CarriesStreetFields(t *testing.T) {
	const row = `{"id":4711,"player_id":"p-1","status":"active","street":"Damrak","street_number":"12a"}`

	upstream := mockUpstream(t, map[string]http.HandlerFunc{
		"/publisher/v1/placements/101/dooh-settings": func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			w.Write([]byte(`{"dooh_settings":[` + row + `],"totalNumberOfElemements":1}`))
		},
		"/publisher/v1/placements/101/dooh-settings/4711": func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			w.Write([]byte(row))
		},
	})

	app := appServer(t, upstream.URL)

	for _, path := range []string{
		"/api/publishers/42/placements/101/dooh-settings",
		"/api/publishers/42/placements/101/dooh-settings/4711",
	} {
		t.Run(path, func(t *testing.T) {
			got := getDoohSettingRow(t, app.URL, path)
			if got["street"] != "Damrak" {
				t.Errorf("street: want %q, got %v", "Damrak", got["street"])
			}
			if got["street_number"] != "12a" {
				t.Errorf("street_number: want %q, got %v", "12a", got["street_number"])
			}
			if _, present := got["address"]; present {
				t.Errorf("address: want no key, got %v", got["address"])
			}
		})
	}
}

// TestPlacementDoohSettings_AbsentStreetIsEmptyString pins the contract softDeleteBody relies
// on: a row with no street from upstream comes back as "" (not null, not absent), which the
// drop-empty-string rule then removes so the PUT sends no key and the NULL round-trips.
// The item GET is covered in both upstream envelopes, since the single-screen Save is built
// from whichever one the handler decoded.
func TestPlacementDoohSettings_AbsentStreetIsEmptyString(t *testing.T) {
	const row = `{"id":4711,"player_id":"p-1","status":"active","street":null}`

	upstream := mockUpstream(t, map[string]http.HandlerFunc{
		"/publisher/v1/placements/101/dooh-settings": func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			w.Write([]byte(`{"dooh_settings":[` + row + `],"totalNumberOfElemements":1}`))
		},
		"/publisher/v1/placements/101/dooh-settings/4711": func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			w.Write([]byte(row))
		},
		"/publisher/v1/placements/101/dooh-settings/4712": func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			w.Write([]byte(`{"dooh_setting":` + row + `}`))
		},
	})

	app := appServer(t, upstream.URL)

	for _, path := range []string{
		"/api/publishers/42/placements/101/dooh-settings",
		"/api/publishers/42/placements/101/dooh-settings/4711",
		"/api/publishers/42/placements/101/dooh-settings/4712",
	} {
		t.Run(path, func(t *testing.T) {
			got := getDoohSettingRow(t, app.URL, path)
			for _, key := range []string{"street", "street_number"} {
				value, present := got[key]
				if !present {
					t.Errorf("%s: key missing from the proxied row", key)
					continue
				}
				if value != "" {
					t.Errorf("%s: want \"\", got %v", key, value)
				}
			}
		})
	}
}

func TestPlacementDoohSettings_SearchPassthrough(t *testing.T) {
	upstream := mockUpstream(t, map[string]http.HandlerFunc{
		"/publisher/v1/placements/101/dooh-settings": func(w http.ResponseWriter, r *http.Request) {
			if got := r.URL.Query().Get("search"); got != "Amsterdam" {
				t.Errorf("search: want %q, got %q", "Amsterdam", got)
			}
			w.Header().Set("Content-Type", "application/json")
			w.Write([]byte(mockDoohSettingsBody))
		},
	})

	app := appServer(t, upstream.URL)

	req, _ := http.NewRequest(http.MethodGet, app.URL+"/api/publishers/42/placements/101/dooh-settings?search=Amsterdam", nil)
	req.Header.Set("X-Access-Token", "mock-access-token")

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status: want 200, got %d", resp.StatusCode)
	}
}

// TestPlacementDoohSettings_StatusPassthrough covers every token the Screens status filter
// can send, plus the case that matters most: the "All" option sends no status at all, and the
// proxy must forward none either, so the list inherits upstream's own default (which excludes
// soft-deleted rows). An empty status=  would be a 400 upstream, not the default.
func TestPlacementDoohSettings_StatusPassthrough(t *testing.T) {
	tests := []struct {
		name  string
		query string
		want  string // "" means: the status parameter must be absent upstream
	}{
		{"active", "?status=active", "active"},
		{"inactive", "?status=inactive", "inactive"},
		{"deleted", "?status=deleted", "deleted"},
		{"absent", "", ""},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			upstream := mockUpstream(t, map[string]http.HandlerFunc{
				"/publisher/v1/placements/101/dooh-settings": func(w http.ResponseWriter, r *http.Request) {
					values, ok := r.URL.Query()["status"]
					switch {
					case tc.want == "" && ok:
						t.Errorf("status: want no parameter, got %q", values)
					case tc.want != "" && !ok:
						t.Errorf("status: want %q, got no parameter", tc.want)
					case tc.want != "" && values[0] != tc.want:
						t.Errorf("status: want %q, got %q", tc.want, values[0])
					}
					w.Header().Set("Content-Type", "application/json")
					w.Write([]byte(mockDoohSettingsBody))
				},
			})

			app := appServer(t, upstream.URL)

			req, _ := http.NewRequest(http.MethodGet, app.URL+"/api/publishers/42/placements/101/dooh-settings"+tc.query, nil)
			req.Header.Set("X-Access-Token", "mock-access-token")

			resp, err := http.DefaultClient.Do(req)
			if err != nil {
				t.Fatal(err)
			}
			defer resp.Body.Close()

			if resp.StatusCode != http.StatusOK {
				t.Fatalf("status: want 200, got %d", resp.StatusCode)
			}
		})
	}
}

// documentedDoohSettingsItems is the full "201 Created" response example from upstream's
// 360yield-api-inventory/docs/dooh-settings-api-docs.md (the POST section, ~:478-531), copied
// verbatim. PlacementDoohItem is a typed struct, so it cannot notice a field upstream adds on
// its own: a key it lacks is silently dropped from every screen GET, and the full-replace Save
// and soft-delete PUTs built from those rows then wipe it. Refreshing this fixture from the
// upstream doc whenever upstream documents a new field is how that is caught — the round-trip
// test below fails until the struct carries the new key.
const documentedDoohSettingsItems = `[
    {
      "id": 101,
      "publisher_id": 55,
      "placement_id": 12345,
      "placement_name": "Amsterdam Station Screens",
      "player_id": "screen-001",
      "player_name": "STATION_NL_North Holland_Amsterdam__Damrak 1_LS_FA_NL10001",
      "resolution_width": 1920,
      "resolution_height": 1080,
      "venue_type_id": 101,
      "venue_type_tax": "OpenOOH Venue Taxonomy 1.1",
      "lat": 52.3676,
      "lon": 4.9041,
      "country_code": "NL",
      "state_code": "NL-NH",
      "region": "North Holland",
      "city": "Amsterdam",
      "zip": "1012",
      "street": "Damrak",
      "street_number": "1",
      "orientation": "landscape",
      "allowed_content": "BANNER,VIDEO",
      "min_duration": 5,
      "max_duration": 30,
      "cpm": 4.50,
      "currency_code": "EUR",
      "multiplier_source_type_id": 1,
      "multiplier_source_type_name": "Measurement Vendor Provided",
      "multiplier_vendor": "vistarmedia.com",
      "status": "active"
    },
    {
      "id": 102,
      "publisher_id": 55,
      "placement_id": 12345,
      "placement_name": "Amsterdam Station Screens",
      "player_id": "screen-002",
      "resolution_width": 1080,
      "resolution_height": 1920,
      "venue_type_id": 201,
      "venue_type_tax": "OpenOOH Venue Taxonomy 1.1",
      "lat": 51.9225,
      "lon": 4.4792,
      "country_code": "NL",
      "state_code": "NL-ZH",
      "region": "South Holland",
      "city": "Rotterdam",
      "orientation": "portrait",
      "allowed_content": "VIDEO",
      "cpm": 1.0,
      "currency_code": "USD",
      "status": "active"
    }
  ]`

// assertDocumentedKeysSurvive checks that every key of the upstream row reaches the browser
// with the same value.
func assertDocumentedKeysSurvive(t *testing.T, want, got map[string]any) {
	t.Helper()
	for key, wantValue := range want {
		gotValue, present := got[key]
		if !present {
			t.Errorf("row %v: key %q dropped by the proxy", want["id"], key)
			continue
		}
		if !reflect.DeepEqual(gotValue, wantValue) {
			t.Errorf("row %v: %s: want %v, got %v", want["id"], key, wantValue, gotValue)
		}
	}
}

// TestPlacementDoohSettings_DocumentedResponseRoundTrips feeds the full documented upstream
// response through the list and the single GET and asserts that no key is lost or altered.
// See documentedDoohSettingsItems for why the fixture must track the upstream doc.
func TestPlacementDoohSettings_DocumentedResponseRoundTrips(t *testing.T) {
	var documented []map[string]any
	if err := json.Unmarshal([]byte(documentedDoohSettingsItems), &documented); err != nil {
		t.Fatal(err)
	}
	firstItem, err := json.Marshal(documented[0])
	if err != nil {
		t.Fatal(err)
	}

	upstream := mockUpstream(t, map[string]http.HandlerFunc{
		"/publisher/v1/placements/12345/dooh-settings": func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			w.Write([]byte(`{"dooh_settings":` + documentedDoohSettingsItems + `,"totalNumberOfElemements":2}`))
		},
		"/publisher/v1/placements/12345/dooh-settings/101": func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			w.Write(firstItem)
		},
	})

	app := appServer(t, upstream.URL)

	t.Run("list", func(t *testing.T) {
		req, _ := http.NewRequest(http.MethodGet, app.URL+"/api/publishers/55/placements/12345/dooh-settings", nil)
		req.Header.Set("X-Access-Token", "mock-access-token")
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("status: want 200, got %d", resp.StatusCode)
		}
		var body struct {
			DoohSettings []map[string]any `json:"dooh_settings"`
		}
		if err := json.NewDecoder(resp.Body).Decode(&body); err != nil {
			t.Fatal(err)
		}
		if len(body.DoohSettings) != len(documented) {
			t.Fatalf("dooh_settings: want %d, got %d", len(documented), len(body.DoohSettings))
		}
		for i := range documented {
			assertDocumentedKeysSurvive(t, documented[i], body.DoohSettings[i])
		}
	})

	t.Run("item", func(t *testing.T) {
		got := getDoohSettingRow(t, app.URL, "/api/publishers/55/placements/12345/dooh-settings/101")
		assertDocumentedKeysSurvive(t, documented[0], got)
	})
}

// TestPlacementDoohSettings_AbsentNewFieldsAreBlank pins the wire shape for the SSP-1161 /
// 1162 / 1202 / 1213 fields on a legacy row that lacks them (absent or explicit null): the
// strings arrive as "" and multiplier_source_type_id as null — never dropped, and never 0.
// softDeleteBody and isBlank are written against exactly that shape, and a legacy row with
// no state_code is what the soft-delete pre-check has to recognise as blocked.
func TestPlacementDoohSettings_AbsentNewFieldsAreBlank(t *testing.T) {
	const absentRow = `{"id":4711,"player_id":"p-1","status":"active"}`
	const nullRow = `{"id":4711,"player_id":"p-1","status":"active","placement_name":null,"player_name":null,"state_code":null,"multiplier_source_type_id":null,"multiplier_source_type_name":null,"multiplier_vendor":null}`

	for name, row := range map[string]string{"absent": absentRow, "null": nullRow} {
		t.Run(name, func(t *testing.T) {
			upstream := mockUpstream(t, map[string]http.HandlerFunc{
				"/publisher/v1/placements/101/dooh-settings": func(w http.ResponseWriter, _ *http.Request) {
					w.Header().Set("Content-Type", "application/json")
					w.Write([]byte(`{"dooh_settings":[` + row + `],"totalNumberOfElemements":1}`))
				},
				"/publisher/v1/placements/101/dooh-settings/4711": func(w http.ResponseWriter, _ *http.Request) {
					w.Header().Set("Content-Type", "application/json")
					w.Write([]byte(row))
				},
				"/publisher/v1/placements/101/dooh-settings/4712": func(w http.ResponseWriter, _ *http.Request) {
					w.Header().Set("Content-Type", "application/json")
					w.Write([]byte(`{"dooh_setting":` + row + `}`))
				},
			})

			app := appServer(t, upstream.URL)

			for _, path := range []string{
				"/api/publishers/42/placements/101/dooh-settings",
				"/api/publishers/42/placements/101/dooh-settings/4711",
				"/api/publishers/42/placements/101/dooh-settings/4712",
			} {
				t.Run(path, func(t *testing.T) {
					got := getDoohSettingRow(t, app.URL, path)
					for _, key := range []string{"placement_name", "player_name", "state_code", "multiplier_source_type_name", "multiplier_vendor"} {
						value, present := got[key]
						if !present {
							t.Errorf("%s: key missing from the proxied row", key)
							continue
						}
						if value != "" {
							t.Errorf("%s: want \"\", got %v", key, value)
						}
					}
					value, present := got["multiplier_source_type_id"]
					if !present {
						t.Errorf("multiplier_source_type_id: key missing from the proxied row")
					} else if value != nil {
						t.Errorf("multiplier_source_type_id: want null, got %v", value)
					}
				})
			}
		})
	}
}

// TestPlacementDoohSettings_StateCodePassthrough covers the Screens toolbar's state filter: a
// set value is forwarded verbatim as state_code (upstream matches it exactly and
// case-insensitively), and an empty or absent one sends no parameter at all, so the list is
// not narrowed to rows with a blank state. It also checks that the filter travels alongside
// search and status rather than replacing them.
func TestPlacementDoohSettings_StateCodePassthrough(t *testing.T) {
	page := url.Values{"offset": {"0"}, "limit": {"20"}}
	with := func(extra url.Values) url.Values {
		q := url.Values{}
		for k, v := range page {
			q[k] = v
		}
		for k, v := range extra {
			q[k] = v
		}
		return q
	}
	tests := []struct {
		name      string
		query     string
		wantQuery url.Values // the whole upstream query: exactly one state_code, or none
	}{
		{"set", "?state_code=NL-NH", with(url.Values{"state_code": {"NL-NH"}})},
		{"lower case kept verbatim", "?state_code=nl-nh", with(url.Values{"state_code": {"nl-nh"}})},
		{"with search and status", "?search=Damrak&status=active&state_code=NL-ZH",
			with(url.Values{"search": {"Damrak"}, "status": {"active"}, "state_code": {"NL-ZH"}})},
		{"repeated, first one only", "?state_code=NL-NH&state_code=NL-ZH", with(url.Values{"state_code": {"NL-NH"}})},
		{"empty", "?state_code=", page},
		{"absent", "", page},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			upstream := mockUpstream(t, map[string]http.HandlerFunc{
				"/publisher/v1/placements/101/dooh-settings": func(w http.ResponseWriter, r *http.Request) {
					if got := r.URL.Query(); !reflect.DeepEqual(got, tc.wantQuery) {
						t.Errorf("upstream query: want %v, got %v", tc.wantQuery, got)
					}
					w.Header().Set("Content-Type", "application/json")
					w.Write([]byte(mockDoohSettingsBody))
				},
			})

			app := appServer(t, upstream.URL)

			req, _ := http.NewRequest(http.MethodGet, app.URL+"/api/publishers/42/placements/101/dooh-settings"+tc.query, nil)
			req.Header.Set("X-Access-Token", "mock-access-token")

			resp, err := http.DefaultClient.Do(req)
			if err != nil {
				t.Fatal(err)
			}
			defer resp.Body.Close()

			if resp.StatusCode != http.StatusOK {
				t.Fatalf("status: want 200, got %d", resp.StatusCode)
			}
		})
	}
}

func TestPublishers_ContentRangeFallback(t *testing.T) {
	upstream := mockUpstream(t, map[string]http.HandlerFunc{
		"/admin/v1/publishers": func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			w.Header().Set("X-360-Content-Range", "0 | 20 | 868")
			// totalNumberOfElemements is 0 — real total is only in the header
			w.Write([]byte(`{"publishers":[],"totalNumberOfElemements":0}`))
		},
	})

	app := appServer(t, upstream.URL)

	req, _ := http.NewRequest(http.MethodGet, app.URL+"/api/publishers", nil)
	req.Header.Set("X-Access-Token", "mock-access-token")

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()

	var body struct {
		Total int `json:"total"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&body); err != nil {
		t.Fatal(err)
	}
	if body.Total != 868 {
		t.Errorf("total: want 868, got %d", body.Total)
	}
}

func TestPlacementDoohSettings_ContentRangeFallback(t *testing.T) {
	upstream := mockUpstream(t, map[string]http.HandlerFunc{
		"/publisher/v1/placements/101/dooh-settings": func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			w.Header().Set("X-360-Content-Range", "0 | 20 | 450")
			w.Write([]byte(`{"dooh_settings":[],"totalNumberOfElemements":0}`))
		},
	})

	app := appServer(t, upstream.URL)

	req, _ := http.NewRequest(http.MethodGet, app.URL+"/api/publishers/42/placements/101/dooh-settings", nil)
	req.Header.Set("X-Access-Token", "mock-access-token")

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()

	var body struct {
		Total int64 `json:"total"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&body); err != nil {
		t.Fatal(err)
	}
	if body.Total != 450 {
		t.Errorf("total: want 450, got %d", body.Total)
	}
}

func TestPostPlacementDoohSettings_Success(t *testing.T) {
	const reqBody = `{"dooh_settings":[{"player_id":"TST-001","resolution_width":1920,"resolution_height":1080,"venue_type_id":302,"venue_type_tax":"OpenOOH Venue Taxonomy 1.1","lat":48.19,"lon":16.36,"country_code":"AT","city":"Vienna","allowed_content":"VIDEO"}]}`
	const respBody = `{"dooh_settings":[{"id":999,"player_id":"TST-001","resolution_width":1920,"resolution_height":1080}]}`

	var gotMethod string
	var gotBody []byte
	var gotToken string

	upstream := mockUpstream(t, map[string]http.HandlerFunc{
		"/publisher/v1/placements/101/dooh-settings": func(w http.ResponseWriter, r *http.Request) {
			gotMethod = r.Method
			gotToken = r.Header.Get("Authorization")
			gotBody, _ = io.ReadAll(r.Body)
			if r.URL.RawQuery != "" {
				t.Errorf("upstream query: want empty, got %q", r.URL.RawQuery)
			}
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusCreated)
			w.Write([]byte(respBody))
		},
	})

	app := appServer(t, upstream.URL)

	req, _ := http.NewRequest(http.MethodPost, app.URL+"/api/publishers/42/placements/101/dooh-settings", bytes.NewReader([]byte(reqBody)))
	req.Header.Set("X-Access-Token", "mock-access-token")
	req.Header.Set("Content-Type", "application/json")

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("status: want 201, got %d", resp.StatusCode)
	}
	if gotMethod != http.MethodPost {
		t.Errorf("upstream method: want POST, got %s", gotMethod)
	}
	if gotToken != "Bearer mock-access-token" {
		t.Errorf("Authorization: want %q, got %q", "Bearer mock-access-token", gotToken)
	}
	if !bytes.Equal(gotBody, []byte(reqBody)) {
		t.Errorf("body forwarded: want %s, got %s", reqBody, gotBody)
	}

	var body struct {
		DoohSettings []map[string]any `json:"dooh_settings"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&body); err != nil {
		t.Fatal(err)
	}
	if len(body.DoohSettings) != 1 {
		t.Errorf("dooh_settings: want 1, got %d", len(body.DoohSettings))
	}
	if id := body.DoohSettings[0]["id"]; id != float64(999) {
		t.Errorf("id: want 999, got %v", id)
	}
}

func TestPutPlacementDoohSettings_Success(t *testing.T) {
	const reqBody = `{"dooh_settings":[{"id":999,"status":"inactive"}]}`
	const respBody = `{"dooh_settings":[{"id":999,"status":"inactive"}]}`

	var gotMethod string
	var gotBody []byte
	var gotToken string

	upstream := mockUpstream(t, map[string]http.HandlerFunc{
		"/publisher/v1/placements/101/dooh-settings": func(w http.ResponseWriter, r *http.Request) {
			gotMethod = r.Method
			gotToken = r.Header.Get("Authorization")
			gotBody, _ = io.ReadAll(r.Body)
			if r.URL.RawQuery != "" {
				t.Errorf("upstream query: want empty, got %q", r.URL.RawQuery)
			}
			w.Header().Set("Content-Type", "application/json")
			w.Write([]byte(respBody))
		},
	})

	app := appServer(t, upstream.URL)

	req, _ := http.NewRequest(http.MethodPut, app.URL+"/api/publishers/42/placements/101/dooh-settings", bytes.NewReader([]byte(reqBody)))
	req.Header.Set("X-Access-Token", "mock-access-token")
	req.Header.Set("Content-Type", "application/json")

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status: want 200, got %d", resp.StatusCode)
	}
	if gotMethod != http.MethodPut {
		t.Errorf("upstream method: want PUT, got %s", gotMethod)
	}
	if gotToken != "Bearer mock-access-token" {
		t.Errorf("Authorization: want %q, got %q", "Bearer mock-access-token", gotToken)
	}
	if !bytes.Equal(gotBody, []byte(reqBody)) {
		t.Errorf("body forwarded: want %s, got %s", reqBody, gotBody)
	}
}

func TestDeletePlacementDoohSettings_Success(t *testing.T) {
	const respBody = `{"dooh_settings":[{"id":1,"player_id":"p1"},{"id":2,"player_id":"p2"}]}`

	var gotMethod, gotQuery, gotToken string

	upstream := mockUpstream(t, map[string]http.HandlerFunc{
		"/publisher/v1/placements/101/dooh-settings": func(w http.ResponseWriter, r *http.Request) {
			gotMethod = r.Method
			gotQuery = r.URL.RawQuery
			gotToken = r.Header.Get("Authorization")
			w.Header().Set("Content-Type", "application/json")
			w.Write([]byte(respBody))
		},
	})

	app := appServer(t, upstream.URL)

	req, _ := http.NewRequest(http.MethodDelete, app.URL+"/api/publishers/42/placements/101/dooh-settings?ids=1,2", nil)
	req.Header.Set("X-Access-Token", "mock-access-token")

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status: want 200, got %d", resp.StatusCode)
	}
	if gotMethod != http.MethodDelete {
		t.Errorf("upstream method: want DELETE, got %s", gotMethod)
	}
	if gotQuery != "ids=1,2" {
		t.Errorf("upstream query: want %q, got %q", "ids=1,2", gotQuery)
	}
	if gotToken != "Bearer mock-access-token" {
		t.Errorf("Authorization: want %q, got %q", "Bearer mock-access-token", gotToken)
	}
	got, _ := io.ReadAll(resp.Body)
	if string(got) != respBody {
		t.Errorf("body: want %s, got %s", respBody, got)
	}
}

// testDoohIDsLimit must track handlers.doohIDsLimit, which is unexported.
const testDoohIDsLimit = 1000

// maxDoohSelector builds the largest selector the UI can send: doohIDsLimit ids at the
// widest id width seen in production (8 digits).
func maxDoohSelector() string {
	ids := make([]string, testDoohIDsLimit)
	for i := range ids {
		ids[i] = strconv.Itoa(10000000 + i)
	}
	return strings.Join(ids, ",")
}

// nginxCommentPattern strips `#` comments so a commented-out directive is not mistaken
// for a live one.
var nginxCommentPattern = regexp.MustCompile(`(?m)#.*$`)

// nginxAPILocationPattern captures the body of the `location /api/ { ... }` block, so a
// directive that only counts inside it is not satisfied by a copy sitting in `location /`,
// where it would have no effect on a proxied request.
var nginxAPILocationPattern = regexp.MustCompile(`(?s)location\s+/api/\s*\{(.*?)\n\s*\}`)

// readNginxConf returns frontend/nginx.conf with its comments stripped, or skips the test
// so `go test ./...` stays usable in a backend-only checkout.
func readNginxConf(t *testing.T) []byte {
	t.Helper()
	path := filepath.Join("..", "frontend", "nginx.conf")
	conf, err := os.ReadFile(path)
	if err != nil {
		t.Skipf("skipping: %s not readable: %v", path, err)
	}
	return nginxCommentPattern.ReplaceAll(conf, nil)
}

// nginxOperand parses the numeric operand of a directive plus its unit suffix, applying
// the multipliers the caller accepts. A directive nginx documents as "0 means unlimited"
// is reported as math.MaxInt so a floor check treats it as generous, not as too small.
func nginxOperand(t *testing.T, pattern *regexp.Regexp, conf []byte, multipliers map[string]int, zeroIsUnlimited bool) (int, bool) {
	t.Helper()
	m := pattern.FindSubmatch(conf)
	if m == nil {
		return 0, false
	}
	value, err := strconv.Atoi(string(m[1]))
	if err != nil {
		t.Fatal(err)
	}
	if value == 0 && zeroIsUnlimited {
		return math.MaxInt, true
	}
	suffix := strings.ToLower(string(m[2]))
	if multiplier, ok := multipliers[suffix]; ok {
		value *= multiplier
	}
	return value, true
}

// byteSuffixes are the size multipliers nginx accepts on a size operand (an absent suffix
// means bytes).
var byteSuffixes = map[string]int{"k": 1024, "m": 1024 * 1024, "g": 1024 * 1024 * 1024}

// timeSuffixes are the multipliers nginx accepts on a time operand — a bare number is
// seconds, and `m` means minutes rather than the size suffix's megabytes.
var timeSuffixes = map[string]int{"s": 1, "m": 60, "h": 3600}

// nginxHeaderBufferPattern captures the size operand of large_client_header_buffers.
var nginxHeaderBufferPattern = regexp.MustCompile(`large_client_header_buffers\s+\d+\s+(\d+)([kKmMgG]?)\s*;`)

// nginxBodySizePattern captures the operand of client_max_body_size.
var nginxBodySizePattern = regexp.MustCompile(`client_max_body_size\s+(\d+)([kKmMgG]?)\s*;`)

// nginxReadTimeoutPattern captures the operand of proxy_read_timeout.
var nginxReadTimeoutPattern = regexp.MustCompile(`proxy_read_timeout\s+(\d+)([smhSMH]?)\s*;`)

// TestNginxAllowsMaxDoohSelector guards the one hop this repo controls: the selector
// travels in the request line, so the bundled nginx must be configured with a
// large_client_header_buffers size that fits the worst case (its 8k default would answer
// 414 before the request ever reached Go). The other hops already fit it — see the
// request-line budget in AGENTS.md.
//
// frontend/nginx.conf is installed as /etc/nginx/conf.d/default.conf, which the stock
// image includes inside the http block, so the directive can only live in server context.
func TestNginxAllowsMaxDoohSelector(t *testing.T) {
	conf := readNginxConf(t)

	size, ok := nginxOperand(t, nginxHeaderBufferPattern, conf, byteSuffixes, false)
	if !ok {
		t.Fatal("frontend/nginx.conf: large_client_header_buffers not set; the default 8k buffer rejects a 1000-id delete with 414")
	}
	// "DELETE /api/publishers/{id}/placements/{id}/dooh-settings?ids=<selector> HTTP/1.1"
	requestLine := len("DELETE /api/publishers/999999/placements/9999999/dooh-settings?ids= HTTP/1.1") + len(maxDoohSelector())
	if size < requestLine {
		t.Errorf("large_client_header_buffers size %d is too small for a %d byte request line", size, requestLine)
	}
}

// TestNginxAllowsSoftDeletePut guards the two nginx defaults the soft delete crosses. The
// soft delete sends the selected rows back as a PUT .../dooh-settings body, so the worst
// case is doohIDsLimit (1000) whole screen rows at roughly 1 KB each — ~1 MB, straddling
// nginx's 1 MB client_max_body_size default, which would answer 413 before the request
// reached Go. Upstream then validates, looks up and history-writes all 1000 rows in one
// transaction, and handlers/proxy.go uses http.DefaultClient with no timeout of its own,
// so nginx's 60s proxy_read_timeout default is the binding limit — a 504 there would
// report failure on a delete that committed.
//
// Both thresholds are floors, not exact matches, so an operator raising them later does
// not fail the suite. The timeout is looked for inside `location /api/` only: elsewhere it
// would not apply to a proxied request.
func TestNginxAllowsSoftDeletePut(t *testing.T) {
	conf := readNginxConf(t)

	size, ok := nginxOperand(t, nginxBodySizePattern, conf, byteSuffixes, true)
	if !ok {
		t.Fatal("frontend/nginx.conf: client_max_body_size not set; the default 1m rejects a 1000-row soft-delete PUT with 413")
	}
	// The Go hop caps the same body with http.MaxBytesReader, so nginx must not be the
	// stricter of the two: read that constant rather than restating the number here.
	if size < handlers.DoohSettingsMaxBody {
		t.Errorf("client_max_body_size %d is below the proxy's own cap; want at least %d", size, handlers.DoohSettingsMaxBody)
	}

	apiLocation := nginxAPILocationPattern.FindSubmatch(conf)
	if apiLocation == nil {
		t.Fatal("frontend/nginx.conf: no `location /api/` block found")
	}
	seconds, ok := nginxOperand(t, nginxReadTimeoutPattern, apiLocation[1], timeSuffixes, false)
	if !ok {
		t.Fatal("frontend/nginx.conf: proxy_read_timeout not set in `location /api/`; the default 60s can 504 on a 1000-row soft-delete PUT that commits upstream")
	}
	const minTimeoutSeconds = 120
	if seconds < minTimeoutSeconds {
		t.Errorf("proxy_read_timeout %ds is too short for a 1000-row soft-delete PUT; want at least %ds", seconds, minTimeoutSeconds)
	}
}

func TestDeletePlacementDoohSettings_ForwardsLongSelector(t *testing.T) {
	selector := maxDoohSelector()

	var gotQuery string
	upstream := mockUpstream(t, map[string]http.HandlerFunc{
		"/publisher/v1/placements/101/dooh-settings": func(w http.ResponseWriter, r *http.Request) {
			gotQuery = r.URL.RawQuery
			w.Header().Set("Content-Type", "application/json")
			w.Write([]byte(`{"dooh_settings":[]}`))
		},
	})

	app := appServer(t, upstream.URL)

	req, _ := http.NewRequest(http.MethodDelete, app.URL+"/api/publishers/42/placements/101/dooh-settings?ids="+selector, nil)
	req.Header.Set("X-Access-Token", "mock-access-token")

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status: want 200, got %d", resp.StatusCode)
	}
	if gotQuery != "ids="+selector {
		t.Errorf("upstream query truncated: got %d bytes, want %d", len(gotQuery), len("ids="+selector))
	}
}

// TestPutPlacementDoohSettings_ProxiesUpstreamError pins the error path the soft delete's
// whole UX rests on: the dialog names the offending screen by rewriting the indexed
// property_name of the upstream body, so that body has to reach the browser byte for byte.
func TestPutPlacementDoohSettings_ProxiesUpstreamError(t *testing.T) {
	tests := []struct {
		name    string
		status  int
		errBody string
	}{
		{"indexed batch validation", http.StatusBadRequest, `{"type":"ValidationException","messages":[{"error_code":"placement.dooh.venue.type.tax.notfound","property_name":"dooh_settings[7].venue_type_tax","description":"Venue type tax not found"}]}`},
		{"row not found", http.StatusBadRequest, `{"type":"ValidationException","messages":[{"error_code":"placement.dooh.unknown","property_name":"dooh_settings[0]","description":"DOOH setting not found with id 4711 for placement 101"}]}`},
		{"forbidden", http.StatusForbidden, `{"type":"ForbiddenException","messages":[{"error_code":"access.denied","description":"Not allowed"}]}`},
		{"empty body", http.StatusBadRequest, ``},
		{"unknown placement", http.StatusNotFound, `{"type":"NotFoundException","messages":[{"error_code":"placement.unknown","property_name":"placementId","description":"Unknown placement"}]}`},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			upstream := mockUpstream(t, map[string]http.HandlerFunc{
				"/publisher/v1/placements/101/dooh-settings": func(w http.ResponseWriter, r *http.Request) {
					w.Header().Set("Content-Type", "application/json")
					w.WriteHeader(tc.status)
					w.Write([]byte(tc.errBody))
				},
			})

			app := appServer(t, upstream.URL)

			req, _ := http.NewRequest(http.MethodPut, app.URL+"/api/publishers/42/placements/101/dooh-settings",
				bytes.NewReader([]byte(`{"dooh_settings":[{"id":4711,"status":"deleted"}]}`)))
			req.Header.Set("X-Access-Token", "mock-access-token")
			req.Header.Set("Content-Type", "application/json")

			resp, err := http.DefaultClient.Do(req)
			if err != nil {
				t.Fatal(err)
			}
			defer resp.Body.Close()

			if resp.StatusCode != tc.status {
				t.Fatalf("status: want %d, got %d", tc.status, resp.StatusCode)
			}
			got, _ := io.ReadAll(resp.Body)
			if string(got) != tc.errBody {
				t.Errorf("body: want %s, got %s", tc.errBody, got)
			}
		})
	}
}

func TestDeletePlacementDoohSettings_ProxiesUpstreamError(t *testing.T) {
	tests := []struct {
		name    string
		status  int
		errBody string
	}{
		{"validation", http.StatusBadRequest, `{"type":"ValidationException","messages":[{"error_code":"placement.dooh.unknown","property_name":"ids","description":"Unknown dooh setting id 7"}]}`},
		{"forbidden", http.StatusForbidden, `{"type":"ForbiddenException","messages":[{"error_code":"access.denied","property_name":"ids","description":"Administrator module required"}]}`},
		{"forbidden empty body", http.StatusForbidden, ``},
		{"unknown placement", http.StatusNotFound, `{"type":"NotFoundException","messages":[{"error_code":"placement.unknown","property_name":"placementId","description":"Unknown placement"}]}`},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			var gotMethod, gotQuery string
			upstream := mockUpstream(t, map[string]http.HandlerFunc{
				"/publisher/v1/placements/101/dooh-settings": func(w http.ResponseWriter, r *http.Request) {
					gotMethod = r.Method
					gotQuery = r.URL.RawQuery
					w.Header().Set("Content-Type", "application/json")
					w.WriteHeader(tc.status)
					w.Write([]byte(tc.errBody))
				},
			})

			app := appServer(t, upstream.URL)

			req, _ := http.NewRequest(http.MethodDelete, app.URL+"/api/publishers/42/placements/101/dooh-settings?ids=7", nil)
			req.Header.Set("X-Access-Token", "mock-access-token")

			resp, err := http.DefaultClient.Do(req)
			if err != nil {
				t.Fatal(err)
			}
			defer resp.Body.Close()

			if resp.StatusCode != tc.status {
				t.Fatalf("status: want %d, got %d", tc.status, resp.StatusCode)
			}
			if gotMethod != http.MethodDelete {
				t.Errorf("upstream method: want DELETE, got %s", gotMethod)
			}
			if gotQuery != "ids=7" {
				t.Errorf("upstream query: want %q, got %q", "ids=7", gotQuery)
			}
			got, _ := io.ReadAll(resp.Body)
			if string(got) != tc.errBody {
				t.Errorf("body: want %s, got %s", tc.errBody, got)
			}
		})
	}
}

func TestDeletePlacementDoohSettings_RejectsInvalidIds(t *testing.T) {
	tooMany := make([]string, testDoohIDsLimit+1)
	for i := range tooMany {
		tooMany[i] = strconv.Itoa(i + 1)
	}

	tests := []struct {
		name  string
		query string
	}{
		{"missing", ""},
		{"empty", "?ids="},
		{"non-numeric", "?ids=abc"},
		{"empty element", "?ids=1,,2"},
		{"wrong separator", "?ids=1;2"},
		{"trailing comma", "?ids=1,2,"},
		{"whitespace", "?ids=1,%202"},
		{"repeated parameter", "?ids=1&ids=2"},
		{"over limit", "?ids=" + strings.Join(tooMany, ",")},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			called := false
			upstream := mockUpstream(t, map[string]http.HandlerFunc{
				"/": func(w http.ResponseWriter, r *http.Request) {
					called = true
					w.Write([]byte(`{}`))
				},
			})

			app := appServer(t, upstream.URL)

			req, _ := http.NewRequest(http.MethodDelete, app.URL+"/api/publishers/42/placements/101/dooh-settings"+tc.query, nil)
			req.Header.Set("X-Access-Token", "mock-access-token")

			resp, err := http.DefaultClient.Do(req)
			if err != nil {
				t.Fatal(err)
			}
			defer resp.Body.Close()

			if resp.StatusCode != http.StatusBadRequest {
				t.Fatalf("status: want 400, got %d", resp.StatusCode)
			}
			if called {
				t.Error("upstream was called for an invalid ids selector")
			}
			var body struct {
				Message string `json:"message"`
			}
			if err := json.NewDecoder(resp.Body).Decode(&body); err != nil {
				t.Fatalf("decode error body: %v", err)
			}
			if body.Message == "" {
				t.Error("error body: want a non-empty message field")
			}
		})
	}
}

func TestDeletePlacementDoohSettings_AcceptsSingleID(t *testing.T) {
	var gotQuery string
	upstream := mockUpstream(t, map[string]http.HandlerFunc{
		"/publisher/v1/placements/101/dooh-settings": func(w http.ResponseWriter, r *http.Request) {
			gotQuery = r.URL.RawQuery
			w.Header().Set("Content-Type", "application/json")
			w.Write([]byte(`{"dooh_settings":[{"id":7}]}`))
		},
	})

	app := appServer(t, upstream.URL)

	req, _ := http.NewRequest(http.MethodDelete, app.URL+"/api/publishers/42/placements/101/dooh-settings?ids=7", nil)
	req.Header.Set("X-Access-Token", "mock-access-token")

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status: want 200, got %d", resp.StatusCode)
	}
	if gotQuery != "ids=7" {
		t.Errorf("upstream query: want %q, got %q", "ids=7", gotQuery)
	}
}

func TestCORS_PreflightAllowsDelete(t *testing.T) {
	upstream := mockUpstream(t, map[string]http.HandlerFunc{})
	app := appServer(t, upstream.URL)

	req, _ := http.NewRequest(http.MethodOptions, app.URL+"/api/publishers/42/placements/101/dooh-settings?ids=1", nil)
	req.Header.Set("Origin", "http://localhost:3000")
	req.Header.Set("Access-Control-Request-Method", http.MethodDelete)

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusNoContent {
		t.Fatalf("status: want 204, got %d", resp.StatusCode)
	}
	if got := resp.Header.Get("Access-Control-Allow-Methods"); !strings.Contains(got, http.MethodDelete) {
		t.Errorf("Access-Control-Allow-Methods: want it to contain DELETE, got %q", got)
	}
}

// --- API environment selection ---

func TestApiEnv_UnknownEnvironmentIsRejected(t *testing.T) {
	upstream := mockUpstream(t, map[string]http.HandlerFunc{
		"/common/v1/user-details": func(w http.ResponseWriter, _ *http.Request) {
			t.Error("upstream must not be called for an unknown environment")
			w.Write([]byte(mockUserBody))
		},
	})

	app := appServer(t, upstream.URL)

	req, _ := http.NewRequest(http.MethodGet, app.URL+"/api/user/details", nil)
	req.Header.Set("X-Access-Token", "mock-access-token")
	req.Header.Set("X-Api-Env", "bogus")

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusBadRequest {
		t.Fatalf("status: want 400, got %d", resp.StatusCode)
	}
	body, _ := io.ReadAll(resp.Body)
	if !strings.Contains(string(body), "unknown api environment") {
		t.Errorf("body: want it to mention the unknown environment, got %q", string(body))
	}
}

func TestApiEnv_AbsentHeaderUsesProduction(t *testing.T) {
	called := false
	upstream := mockUpstream(t, map[string]http.HandlerFunc{
		"/common/v1/user-details": func(w http.ResponseWriter, r *http.Request) {
			called = true
			if got := r.Header.Get("X-Api-Env"); got != "" {
				t.Errorf("X-Api-Env must not be forwarded upstream, got %q", got)
			}
			w.Header().Set("Content-Type", "application/json")
			w.Write([]byte(mockUserBody))
		},
	})

	app := appServer(t, upstream.URL)

	req, _ := http.NewRequest(http.MethodGet, app.URL+"/api/user/details", nil)
	req.Header.Set("X-Access-Token", "mock-access-token")

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status: want 200, got %d", resp.StatusCode)
	}
	if !called {
		t.Error("upstream: want the production mock to be called, it was not")
	}
}

func TestCORS_PreflightAdvertisesApiEnvHeader(t *testing.T) {
	upstream := mockUpstream(t, map[string]http.HandlerFunc{})
	app := appServer(t, upstream.URL)

	req, _ := http.NewRequest(http.MethodOptions, app.URL+"/api/user/details", nil)
	req.Header.Set("Origin", "http://localhost:3000")
	req.Header.Set("Access-Control-Request-Method", http.MethodGet)
	req.Header.Set("Access-Control-Request-Headers", "X-Api-Env")

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusNoContent {
		t.Fatalf("status: want 204, got %d", resp.StatusCode)
	}
	if got := resp.Header.Get("Access-Control-Allow-Headers"); !strings.Contains(got, "X-Api-Env") {
		t.Errorf("Access-Control-Allow-Headers: want it to contain X-Api-Env, got %q", got)
	}
}

func TestApiEnv_AcceptanceHeaderRoutesToAcceptanceUpstream(t *testing.T) {
	production := mockUpstream(t, map[string]http.HandlerFunc{
		"/admin/v1/publishers": func(w http.ResponseWriter, _ *http.Request) {
			t.Error("production upstream must not be called for X-Api-Env: acceptance")
			w.Write([]byte(mockPublisherListBody))
		},
	})
	acceptanceCalled := false
	acceptance := mockUpstream(t, map[string]http.HandlerFunc{
		"/admin/v1/publishers": func(w http.ResponseWriter, r *http.Request) {
			acceptanceCalled = true
			if got := r.Header.Get("X-Api-Env"); got != "" {
				t.Errorf("X-Api-Env must not be forwarded upstream, got %q", got)
			}
			w.Header().Set("Content-Type", "application/json")
			w.Write([]byte(mockPublisherListBody))
		},
	})

	app := appServerEnvs(t, production.URL, acceptance.URL)

	req, _ := http.NewRequest(http.MethodGet, app.URL+"/api/publishers", nil)
	req.Header.Set("X-Access-Token", "mock-access-token")
	req.Header.Set("X-Api-Env", "acceptance")

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status: want 200, got %d", resp.StatusCode)
	}
	if !acceptanceCalled {
		t.Error("upstream: want the acceptance mock to be called, it was not")
	}
}

func TestApiEnv_PublishersWithoutHeaderRouteToProduction(t *testing.T) {
	productionCalled := false
	production := mockUpstream(t, map[string]http.HandlerFunc{
		"/admin/v1/publishers": func(w http.ResponseWriter, _ *http.Request) {
			productionCalled = true
			w.Header().Set("Content-Type", "application/json")
			w.Write([]byte(mockPublisherListBody))
		},
	})
	acceptance := mockUpstream(t, map[string]http.HandlerFunc{
		"/admin/v1/publishers": func(w http.ResponseWriter, _ *http.Request) {
			t.Error("acceptance upstream must not be called without X-Api-Env")
			w.Write([]byte(mockPublisherListBody))
		},
	})

	app := appServerEnvs(t, production.URL, acceptance.URL)

	req, _ := http.NewRequest(http.MethodGet, app.URL+"/api/publishers", nil)
	req.Header.Set("X-Access-Token", "mock-access-token")

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status: want 200, got %d", resp.StatusCode)
	}
	if !productionCalled {
		t.Error("upstream: want the production mock to be called, it was not")
	}
}

// TestApiEnv_ResponsesVaryOnApiEnvHeader pins the cache-safety header on both response
// helpers: aggregated lists go out through writeJSON, proxied bodies through
// writeProxyResponse, and both return different data per environment at the same URL.
func TestApiEnv_ResponsesVaryOnApiEnvHeader(t *testing.T) {
	upstream := mockUpstream(t, map[string]http.HandlerFunc{
		"/admin/v1/publishers": func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			w.Write([]byte(mockPublisherListBody))
		},
		"/admin/v1/publishers/42": func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			w.Write([]byte(mockPublisherItemBody))
		},
		"/common/v1/user-details": func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			w.Write([]byte(mockUserBody))
		},
	})

	app := appServer(t, upstream.URL)

	for _, path := range []string{"/api/publishers", "/api/publishers/42", "/api/user/details"} {
		req, _ := http.NewRequest(http.MethodGet, app.URL+path, nil)
		req.Header.Set("X-Access-Token", "mock-access-token")

		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()

		if resp.StatusCode != http.StatusOK {
			t.Fatalf("%s status: want 200, got %d", path, resp.StatusCode)
		}
		if got := resp.Header.Get("Vary"); got != "X-Api-Env" {
			t.Errorf("%s Vary: want %q, got %q", path, "X-Api-Env", got)
		}
	}
}

// TestApiEnv_WriteRouteHonoursAcceptance covers a write path: the read-only allowlist is
// keyed by path, so it must still admit the delete regardless of which environment the
// request selects.
func TestApiEnv_WriteRouteHonoursAcceptance(t *testing.T) {
	const respBody = `{"dooh_settings":[{"id":1,"player_id":"p1"},{"id":2,"player_id":"p2"}]}`

	production := mockUpstream(t, map[string]http.HandlerFunc{
		"/publisher/v1/placements/101/dooh-settings": func(w http.ResponseWriter, _ *http.Request) {
			t.Error("production upstream must not be called for X-Api-Env: acceptance")
			w.Write([]byte(respBody))
		},
	})
	var gotMethod, gotQuery string
	acceptance := mockUpstream(t, map[string]http.HandlerFunc{
		"/publisher/v1/placements/101/dooh-settings": func(w http.ResponseWriter, r *http.Request) {
			gotMethod = r.Method
			gotQuery = r.URL.RawQuery
			w.Header().Set("Content-Type", "application/json")
			w.Write([]byte(respBody))
		},
	})

	app := appServerEnvs(t, production.URL, acceptance.URL)

	req, _ := http.NewRequest(http.MethodDelete,
		app.URL+"/api/publishers/42/placements/101/dooh-settings?ids=1,2", nil)
	req.Header.Set("X-Access-Token", "mock-access-token")
	req.Header.Set("X-Api-Env", "acceptance")

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status: want 200, got %d", resp.StatusCode)
	}
	if gotMethod != http.MethodDelete {
		t.Errorf("acceptance upstream method: want DELETE, got %s", gotMethod)
	}
	if gotQuery != "ids=1,2" {
		t.Errorf("acceptance upstream query: want %q, got %q", "ids=1,2", gotQuery)
	}
	got, _ := io.ReadAll(resp.Body)
	if string(got) != respBody {
		t.Errorf("body: want %s, got %s", respBody, got)
	}
}

// TestApiEnv_LoginMintsTokenOnSelectedEnvironment pins that a token is always minted by
// the instance it will be spent on: the shared OAuth client is posted to the acceptance
// host, never to production.
func TestApiEnv_LoginMintsTokenOnSelectedEnvironment(t *testing.T) {
	production := mockUpstream(t, map[string]http.HandlerFunc{
		"/oauth/token": func(w http.ResponseWriter, _ *http.Request) {
			t.Error("production upstream must not mint a token for X-Api-Env: acceptance")
			w.Write([]byte(mockTokenBody))
		},
	})
	acceptanceCalled := false
	acceptance := mockUpstream(t, map[string]http.HandlerFunc{
		"/oauth/token": func(w http.ResponseWriter, r *http.Request) {
			acceptanceCalled = true
			// t.Errorf, not t.Fatalf: this runs on the server goroutine, where a
			// Fatal aborts the response instead of the test.
			if err := r.ParseForm(); err != nil {
				t.Errorf("parse form: %v", err)
				return
			}
			if got := r.FormValue("grant_type"); got != "password" {
				t.Errorf("grant_type: want %q, got %q", "password", got)
			}
			if got := r.FormValue("client_id"); got != "acc-client-id" {
				t.Errorf("client_id: want %q, got %q", "acc-client-id", got)
			}
			if got := r.FormValue("client_secret"); got != "acc-client-secret" {
				t.Errorf("client_secret: want %q, got %q", "acc-client-secret", got)
			}
			w.Header().Set("Content-Type", "application/json")
			w.Write([]byte(mockTokenBody))
		},
	})

	app := appServerEnvs(t, production.URL, acceptance.URL)

	req, _ := http.NewRequest(http.MethodPost, app.URL+"/api/auth/login",
		strings.NewReader(`{"username":"user","password":"pass"}`))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Api-Env", "acceptance")

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status: want 200, got %d", resp.StatusCode)
	}
	if !acceptanceCalled {
		t.Error("upstream: want the acceptance mock to mint the token, it was not called")
	}
}

func TestApiEnv_LoginWithoutHeaderMintsTokenOnProduction(t *testing.T) {
	productionCalled := false
	production := mockUpstream(t, map[string]http.HandlerFunc{
		"/oauth/token": func(w http.ResponseWriter, _ *http.Request) {
			productionCalled = true
			w.Header().Set("Content-Type", "application/json")
			w.Write([]byte(mockTokenBody))
		},
	})
	acceptance := mockUpstream(t, map[string]http.HandlerFunc{
		"/oauth/token": func(w http.ResponseWriter, _ *http.Request) {
			t.Error("acceptance upstream must not mint a token without X-Api-Env")
			w.Write([]byte(mockTokenBody))
		},
	})

	app := appServerEnvs(t, production.URL, acceptance.URL)

	resp, err := http.Post(app.URL+"/api/auth/login", "application/json",
		strings.NewReader(`{"username":"user","password":"pass"}`))
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status: want 200, got %d", resp.StatusCode)
	}
	if !productionCalled {
		t.Error("upstream: want the production mock to mint the token, it was not called")
	}
}

// TestApiEnv_RefreshUsesSelectedEnvironment is the backend half of the silent-refresh
// path: an acceptance refresh token must be redeemed on acceptance, not on production.
func TestApiEnv_RefreshUsesSelectedEnvironment(t *testing.T) {
	production := mockUpstream(t, map[string]http.HandlerFunc{
		"/oauth/token": func(w http.ResponseWriter, _ *http.Request) {
			t.Error("production upstream must not refresh a token for X-Api-Env: acceptance")
			w.Write([]byte(mockNewTokenBody))
		},
	})
	acceptanceCalled := false
	acceptance := mockUpstream(t, map[string]http.HandlerFunc{
		"/oauth/token": func(w http.ResponseWriter, r *http.Request) {
			acceptanceCalled = true
			// t.Errorf, not t.Fatalf: this runs on the server goroutine, where a
			// Fatal aborts the response instead of the test.
			if err := r.ParseForm(); err != nil {
				t.Errorf("parse form: %v", err)
				return
			}
			if got := r.FormValue("grant_type"); got != "refresh_token" {
				t.Errorf("grant_type: want %q, got %q", "refresh_token", got)
			}
			if got := r.FormValue("refresh_token"); got != "old-refresh-token" {
				t.Errorf("refresh_token: want %q, got %q", "old-refresh-token", got)
			}
			if got := r.FormValue("client_id"); got != "acc-client-id" {
				t.Errorf("client_id: want %q, got %q", "acc-client-id", got)
			}
			w.Header().Set("Content-Type", "application/json")
			w.Write([]byte(mockNewTokenBody))
		},
	})

	app := appServerEnvs(t, production.URL, acceptance.URL)

	req, _ := http.NewRequest(http.MethodPost, app.URL+"/api/auth/refresh",
		strings.NewReader(`{"refresh_token":"old-refresh-token"}`))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Api-Env", "acceptance")

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status: want 200, got %d", resp.StatusCode)
	}
	if !acceptanceCalled {
		t.Error("upstream: want the acceptance mock to refresh the token, it was not called")
	}

	var body map[string]string
	if err := json.NewDecoder(resp.Body).Decode(&body); err != nil {
		t.Fatal(err)
	}
	if body["access_token"] != "new-access-token" {
		t.Errorf("access_token: want %q, got %q", "new-access-token", body["access_token"])
	}
}

// TestApiEnv_MultiCallHandlerStaysOnOneEnvironment pins the riskiest shape in the
// migration: handlers that resolve the base URL once and then issue several upstream
// calls. Mixing environments mid-operation (read the placement from acceptance, PUT the
// zone on production) would corrupt data on both instances, so every call of the
// five-call placement update must land on the selected one.
func TestApiEnv_MultiCallHandlerStaysOnOneEnvironment(t *testing.T) {
	production := mockUpstream(t, map[string]http.HandlerFunc{
		"/": func(w http.ResponseWriter, r *http.Request) {
			t.Errorf("production upstream must not be called for X-Api-Env: acceptance, got %s %s", r.Method, r.URL.Path)
			w.WriteHeader(http.StatusInternalServerError)
		},
	})
	var acceptancePaths []string
	acceptance := mockUpstream(t, map[string]http.HandlerFunc{
		"/publisher/v2/publishers/42/placements": func(w http.ResponseWriter, r *http.Request) {
			acceptancePaths = append(acceptancePaths, r.Method+" "+r.URL.Path)
			w.Header().Set("Content-Type", "application/json")
			w.Write([]byte(`{"publisher_placements_v2":[{"id":101,"name":"Screen A","placement_status":true,"inventory_id":100,"zone_id":200}]}`))
		},
		"/publisher/v1/publishers/42/inventories/100": func(w http.ResponseWriter, r *http.Request) {
			acceptancePaths = append(acceptancePaths, r.Method+" "+r.URL.Path)
			w.Header().Set("Content-Type", "application/json")
			w.Write([]byte(`{"name":"Screen A","url":"example.com","max_defaults":1}`))
		},
		"/publisher/v1/publishers/42/inventories/100/zones/200/placements/101": func(w http.ResponseWriter, r *http.Request) {
			acceptancePaths = append(acceptancePaths, r.Method+" "+r.URL.Path)
			w.Header().Set("Content-Type", "application/json")
			if r.Method == http.MethodGet {
				w.Write([]byte(`{"name":"Screen A","placement_status":true,"appnexus":false}`))
				return
			}
			w.Write([]byte(`{"id":101}`))
		},
	})

	app := appServerEnvs(t, production.URL, acceptance.URL)

	body, _ := json.Marshal(map[string]any{
		"name": "Screen A", "url": "example.com", "max_defaults": 1, "appnexus": false, "placement_status": false,
	})
	req, _ := http.NewRequest(http.MethodPut, app.URL+"/api/publishers/42/placements/101", bytes.NewReader(body))
	req.Header.Set("X-Access-Token", "mock-access-token")
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Api-Env", "acceptance")

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status: want 200, got %d", resp.StatusCode)
	}
	if len(acceptancePaths) != 5 {
		t.Errorf("acceptance upstream calls: want all 5 of them, got %d: %v", len(acceptancePaths), acceptancePaths)
	}
}

// TestApiEnv_ReportRouteHonoursAcceptance covers the /api/report/* family, whose
// handlers resolve the environment separately from the publisher handlers.
func TestApiEnv_ReportRouteHonoursAcceptance(t *testing.T) {
	production := mockUpstream(t, map[string]http.HandlerFunc{
		"/report/preview": func(w http.ResponseWriter, _ *http.Request) {
			t.Error("production upstream must not be called for X-Api-Env: acceptance")
			w.Write([]byte(mockReportPreviewBody))
		},
	})
	acceptanceCalled := false
	acceptance := mockUpstream(t, map[string]http.HandlerFunc{
		"/report/preview": func(w http.ResponseWriter, _ *http.Request) {
			acceptanceCalled = true
			w.Header().Set("Content-Type", "application/json")
			w.Write([]byte(mockReportPreviewBody))
		},
	})

	app := appServerEnvs(t, production.URL, acceptance.URL)

	req, _ := http.NewRequest(http.MethodPost, app.URL+"/api/report/placement/42/101",
		strings.NewReader(`{"date_range":{"quick":"LAST_7_DAYS"}}`))
	req.Header.Set("X-Access-Token", "mock-access-token")
	req.Header.Set("X-Api-Env", "acceptance")

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status: want 200, got %d", resp.StatusCode)
	}
	if !acceptanceCalled {
		t.Error("upstream: want the acceptance mock to serve the report preview, it was not called")
	}
}

// TestApiEnv_UnknownEnvironmentIsRejectedBeforeReadOnly pins the middleware order:
// apiEnvMiddleware wraps readOnlyMiddleware, so a typo'd environment is reported as
// such (400) even on a path the read-only allowlist would otherwise reject with 405.
func TestApiEnv_UnknownEnvironmentIsRejectedBeforeReadOnly(t *testing.T) {
	upstream := mockUpstream(t, map[string]http.HandlerFunc{
		"/": func(w http.ResponseWriter, _ *http.Request) {
			t.Error("upstream must not be called for an unknown environment")
			w.WriteHeader(http.StatusInternalServerError)
		},
	})
	app := appServer(t, upstream.URL)

	req, _ := http.NewRequest(http.MethodPost, app.URL+"/api/publishers/42", nil)
	req.Header.Set("X-Access-Token", "mock-access-token")
	req.Header.Set("X-Api-Env", "bogus")

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusBadRequest {
		t.Errorf("status: want 400, got %d", resp.StatusCode)
	}
	// The 400 is written inside corsMiddleware, so a browser can actually read it.
	if got := resp.Header.Get("Access-Control-Allow-Origin"); got != "http://localhost:3000" {
		t.Errorf("Access-Control-Allow-Origin: want the configured origin, got %q", got)
	}
}

// --- Publisher users ---

const mockUsersListBody = `{"users":[{"id":101,"first_name":"Ivan","last_name":"Test","email":"ivan@test.com","user_type":"Publisher","user_access":"Console","active":true,"lastLoginTime":"2026-06-01T09:00:00Z"}],"totalNumberOfElemements":1}`

func TestPublisherUsers_Success(t *testing.T) {
	upstream := mockUpstream(t, map[string]http.HandlerFunc{
		"/admin/v2/users": func(w http.ResponseWriter, r *http.Request) {
			if got := r.Header.Get("Authorization"); got != "Bearer mock-access-token" {
				t.Errorf("Authorization: want %q, got %q", "Bearer mock-access-token", got)
			}
			if got := r.URL.Query().Get("sort"); got != "-id" {
				t.Errorf("sort: want %q, got %q", "-id", got)
			}
			w.Header().Set("Content-Type", "application/json")
			w.Write([]byte(mockUsersListBody))
		},
	})

	app := appServer(t, upstream.URL)

	req, _ := http.NewRequest(http.MethodGet, app.URL+"/api/publishers/42/users", nil)
	req.Header.Set("X-Access-Token", "mock-access-token")

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status: want 200, got %d", resp.StatusCode)
	}

	var body struct {
		Users []map[string]any `json:"users"`
		Total int64            `json:"total"`
		Page  int              `json:"page"`
		Limit int              `json:"limit"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&body); err != nil {
		t.Fatal(err)
	}
	if len(body.Users) != 1 {
		t.Errorf("users: want 1, got %d", len(body.Users))
	}
	if body.Total != 1 {
		t.Errorf("total: want 1, got %d", body.Total)
	}
	if body.Page != 1 {
		t.Errorf("page: want 1, got %d", body.Page)
	}
	if u := body.Users[0]; u["last_login"] != "2026-06-01T09:00:00Z" {
		t.Errorf("last_login: want %q, got %v", "2026-06-01T09:00:00Z", u["last_login"])
	}
}

func TestPublisherUsers_EntityParam(t *testing.T) {
	upstream := mockUpstream(t, map[string]http.HandlerFunc{
		"/admin/v2/users": func(w http.ResponseWriter, r *http.Request) {
			if got := r.URL.Query().Get("entity"); got != "99" {
				t.Errorf("entity: want %q, got %q", "99", got)
			}
			w.Header().Set("Content-Type", "application/json")
			w.Write([]byte(mockUsersListBody))
		},
	})

	app := appServer(t, upstream.URL)

	req, _ := http.NewRequest(http.MethodGet, app.URL+"/api/publishers/99/users", nil)
	req.Header.Set("X-Access-Token", "mock-access-token")

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status: want 200, got %d", resp.StatusCode)
	}
}

func TestPublisherUsers_FiltersPassthrough(t *testing.T) {
	upstream := mockUpstream(t, map[string]http.HandlerFunc{
		"/admin/v2/users": func(w http.ResponseWriter, r *http.Request) {
			if got := r.URL.Query().Get("search"); got != "Ivan" {
				t.Errorf("search: want %q, got %q", "Ivan", got)
			}
			if got := r.URL.Query().Get("user_access"); got != "Console" {
				t.Errorf("user_access: want %q, got %q", "Console", got)
			}
			if got := r.URL.Query().Get("active"); got != "true" {
				t.Errorf("active: want %q, got %q", "true", got)
			}
			w.Header().Set("Content-Type", "application/json")
			w.Write([]byte(mockUsersListBody))
		},
	})

	app := appServer(t, upstream.URL)

	req, _ := http.NewRequest(http.MethodGet, app.URL+"/api/publishers/42/users?search=Ivan&user_access=Console&active=true", nil)
	req.Header.Set("X-Access-Token", "mock-access-token")

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status: want 200, got %d", resp.StatusCode)
	}
}

// --- Create publisher user ---

func validCreateUserBody() map[string]any {
	return map[string]any{
		"user_access": "CONSOLE",
		"first_name":  "Jane",
		"last_name":   "Doe",
		"email":       "jane@pub.com",
		"publishers":  []map[string]any{{"id": 42, "name": "Test Pub"}},
		"accesses": map[string]string{
			"reports":    "Show",
			"operations": "Hide",
			"settings":   "Hide",
			"invoices":   "Hide",
			"inventory":  "Hide",
			"clients":    "Hide",
		},
	}
}

func postCreateUser(t *testing.T, appURL string, body map[string]any) *http.Response {
	t.Helper()
	raw, err := json.Marshal(body)
	if err != nil {
		t.Fatal(err)
	}
	req, _ := http.NewRequest(http.MethodPost, appURL+"/api/publishers/42/users", bytes.NewReader(raw))
	req.Header.Set("X-Access-Token", "mock-access-token")
	req.Header.Set("Content-Type", "application/json")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	return resp
}

func roleNames(payload map[string]any) map[string]bool {
	names := map[string]bool{}
	roles, _ := payload["roles"].([]any)
	for _, r := range roles {
		role := r.(map[string]any)
		names[role["name"].(string)] = true
		if rt := role["role_type"]; rt != "PUBLISHER" {
			names["BAD_ROLE_TYPE:"+role["name"].(string)] = true
		}
	}
	return names
}

func TestCreatePublisherUser_ConsoleSuccess(t *testing.T) {
	var upstreamPayload map[string]any
	upstream := mockUpstream(t, map[string]http.HandlerFunc{
		"/admin/v2/users": func(w http.ResponseWriter, r *http.Request) {
			if r.Method != http.MethodPost {
				t.Errorf("method: want POST, got %s", r.Method)
			}
			if got := r.Header.Get("Authorization"); got != "Bearer mock-access-token" {
				t.Errorf("Authorization: want %q, got %q", "Bearer mock-access-token", got)
			}
			if err := json.NewDecoder(r.Body).Decode(&upstreamPayload); err != nil {
				t.Fatal(err)
			}
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusCreated)
			w.Write([]byte(`{"id":555,"first_name":"Jane"}`))
		},
	})
	app := appServer(t, upstream.URL)

	body := validCreateUserBody()
	body["accesses"].(map[string]string)["settings"] = "Read Only"
	resp := postCreateUser(t, app.URL, body)
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("status: want 201, got %d", resp.StatusCode)
	}

	if got := upstreamPayload["user_type"]; got != "PUBLISHER" {
		t.Errorf("user_type: want PUBLISHER, got %v", got)
	}
	if got := upstreamPayload["user_access"]; got != "CONSOLE" {
		t.Errorf("user_access: want CONSOLE, got %v", got)
	}
	if got := upstreamPayload["status"]; got != "Regular" {
		t.Errorf("status: want Regular, got %v", got)
	}
	if got := upstreamPayload["active"]; got != true {
		t.Errorf("active: want true, got %v", got)
	}
	if got := upstreamPayload["exempt_remote_address_rule"]; got != true {
		t.Errorf("exempt_remote_address_rule: want true, got %v", got)
	}
	if _, present := upstreamPayload["destination_email"]; present {
		t.Error("destination_email must be omitted for CONSOLE users")
	}

	wantRoles := map[string]bool{
		"REPORTS_READ_ONLY_PUBLISHER":  true,
		"CHARTS_READ_ONLY_PUBLISHER":   true,
		"SETTINGS_READ_ONLY_PUBLISHER": true,
	}
	if got := roleNames(upstreamPayload); !reflect.DeepEqual(got, wantRoles) {
		t.Errorf("roles: want %v, got %v", wantRoles, got)
	}

	pubs, _ := upstreamPayload["publishers"].([]any)
	if len(pubs) != 1 {
		t.Fatalf("publishers: want 1, got %d", len(pubs))
	}
	if pub := pubs[0].(map[string]any); pub["id"] != float64(42) || pub["name"] != "Test Pub" {
		t.Errorf("publisher: want {42 Test Pub}, got %v", pub)
	}

	var created map[string]any
	if err := json.NewDecoder(resp.Body).Decode(&created); err != nil {
		t.Fatal(err)
	}
	if created["id"] != float64(555) {
		t.Errorf("created id: want 555, got %v", created["id"])
	}
}

func TestCreatePublisherUser_APISuccess(t *testing.T) {
	var upstreamPayload map[string]any
	upstream := mockUpstream(t, map[string]http.HandlerFunc{
		"/admin/v2/users": func(w http.ResponseWriter, r *http.Request) {
			if err := json.NewDecoder(r.Body).Decode(&upstreamPayload); err != nil {
				t.Fatal(err)
			}
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusCreated)
			w.Write([]byte(`{"id":556,"clientId":"abc"}`))
		},
	})
	app := appServer(t, upstream.URL)

	body := validCreateUserBody()
	body["user_access"] = "API"
	body["destination_email"] = "ops@improvedigital.com"
	body["accesses"] = map[string]string{
		"reports":    "Show",
		"operations": "Hide",
		"settings":   "Create",
		"invoices":   "Show",
		"inventory":  "Create",
		"clients":    "Hide",
	}
	resp := postCreateUser(t, app.URL, body)
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("status: want 201, got %d", resp.StatusCode)
	}
	if got := upstreamPayload["user_access"]; got != "API" {
		t.Errorf("user_access: want API, got %v", got)
	}
	if got := upstreamPayload["destination_email"]; got != "ops@improvedigital.com" {
		t.Errorf("destination_email: want ops@improvedigital.com, got %v", got)
	}

	wantRoles := map[string]bool{
		"REPORTS_READ_ONLY_PUBLISHER":   true,
		"CHARTS_READ_ONLY_PUBLISHER":    true,
		"SETTINGS_PUBLISHER":            true,
		"SETTINGS_READ_ONLY_PUBLISHER":  true,
		"INVOICES_READ_ONLY_PUBLISHER":  true,
		"INVENTORY_PUBLISHER":           true,
		"INVENTORY_READ_ONLY_PUBLISHER": true,
	}
	if got := roleNames(upstreamPayload); !reflect.DeepEqual(got, wantRoles) {
		t.Errorf("roles: want %v, got %v", wantRoles, got)
	}
}

func TestCreatePublisherUser_ValidationErrors(t *testing.T) {
	upstream := mockUpstream(t, map[string]http.HandlerFunc{
		"/admin/v2/users": func(_ http.ResponseWriter, _ *http.Request) {
			t.Error("upstream must not be called for invalid requests")
		},
	})
	app := appServer(t, upstream.URL)

	cases := []struct {
		name   string
		mutate func(map[string]any)
	}{
		{"bad user_access", func(b map[string]any) { b["user_access"] = "Publisher" }},
		{"missing first_name", func(b map[string]any) { b["first_name"] = " " }},
		{"missing email", func(b map[string]any) { b["email"] = "" }},
		{"missing destination_email for API", func(b map[string]any) { b["user_access"] = "API" }},
		{"no publishers", func(b map[string]any) { b["publishers"] = []map[string]any{} }},
		{"all accesses Hide", func(b map[string]any) { b["accesses"].(map[string]string)["reports"] = "Hide" }},
		{"invalid access value", func(b map[string]any) { b["accesses"].(map[string]string)["invoices"] = "Create" }},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			body := validCreateUserBody()
			tc.mutate(body)
			resp := postCreateUser(t, app.URL, body)
			defer resp.Body.Close()

			if resp.StatusCode != http.StatusBadRequest {
				t.Fatalf("status: want 400, got %d", resp.StatusCode)
			}
			var errBody struct {
				Message string `json:"message"`
			}
			if err := json.NewDecoder(resp.Body).Decode(&errBody); err != nil {
				t.Fatal(err)
			}
			if errBody.Message == "" {
				t.Error("error message must not be empty")
			}
		})
	}
}

func TestCreatePublisherUser_DeleteStillBlocked(t *testing.T) {
	upstream := mockUpstream(t, nil)
	app := appServer(t, upstream.URL)

	req, _ := http.NewRequest(http.MethodDelete, app.URL+"/api/publishers/42/users", nil)
	req.Header.Set("X-Access-Token", "mock-access-token")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusMethodNotAllowed {
		t.Errorf("status: want 405, got %d", resp.StatusCode)
	}
}

// --- Create placement ---

func TestCreatePublisherPlacement_ForwardsAppnexusFlag(t *testing.T) {
	for _, appnexus := range []bool{true, false} {
		t.Run(fmt.Sprintf("appnexus=%v", appnexus), func(t *testing.T) {
			var placementPayload map[string]any
			upstream := mockUpstream(t, map[string]http.HandlerFunc{
				"/publisher/v1/publishers/42/inventories": func(w http.ResponseWriter, r *http.Request) {
					w.Header().Set("Content-Type", "application/json")
					w.WriteHeader(http.StatusCreated)
					w.Write([]byte(`{"id":100}`))
				},
				"/publisher/v1/publishers/42/inventories/100/zones": func(w http.ResponseWriter, r *http.Request) {
					w.Header().Set("Content-Type", "application/json")
					w.WriteHeader(http.StatusCreated)
					w.Write([]byte(`{"id":200}`))
				},
				"/publisher/v1/publishers/42/inventories/100/zones/200/placements": func(w http.ResponseWriter, r *http.Request) {
					if err := json.NewDecoder(r.Body).Decode(&placementPayload); err != nil {
						t.Fatal(err)
					}
					w.Header().Set("Content-Type", "application/json")
					w.WriteHeader(http.StatusCreated)
					w.Write([]byte(`{"id":999}`))
				},
			})
			app := appServer(t, upstream.URL)

			body, _ := json.Marshal(map[string]any{
				"name": "Test Placement", "url": "example.com", "max_defaults": 1, "appnexus": appnexus,
			})
			req, _ := http.NewRequest(http.MethodPost, app.URL+"/api/publishers/42/placements", bytes.NewReader(body))
			req.Header.Set("X-Access-Token", "mock-access-token")
			req.Header.Set("Content-Type", "application/json")
			resp, err := http.DefaultClient.Do(req)
			if err != nil {
				t.Fatal(err)
			}
			defer resp.Body.Close()

			if resp.StatusCode != http.StatusCreated {
				t.Fatalf("status: want 201, got %d", resp.StatusCode)
			}
			if got := placementPayload["appnexus"]; got != appnexus {
				t.Errorf("appnexus: want %v, got %v", appnexus, got)
			}
		})
	}
}

func TestUpdatePublisherPlacement_ForwardsAppnexusAndStatus(t *testing.T) {
	var placementPayload map[string]any
	upstream := mockUpstream(t, map[string]http.HandlerFunc{
		"/publisher/v2/publishers/42/placements": func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			w.Write([]byte(`{"publisher_placements_v2":[{"id":101,"name":"Screen A","placement_status":true,"inventory_id":100,"zone_id":200}]}`))
		},
		"/publisher/v1/publishers/42/inventories/100": func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			w.Write([]byte(`{"name":"Screen A","url":"example.com","max_defaults":1}`))
		},
		"/publisher/v1/publishers/42/inventories/100/zones/200/placements/101": func(w http.ResponseWriter, r *http.Request) {
			if r.Method == http.MethodGet {
				w.Header().Set("Content-Type", "application/json")
				w.Write([]byte(`{"name":"Screen A","placement_status":true,"appnexus":true,"appnexus_name":"Some AppNexus Name","placement_type":"multiformat","position":"unknown","primary_size":"1x1 (Pixel)"}`))
				return
			}
			if err := json.NewDecoder(r.Body).Decode(&placementPayload); err != nil {
				t.Fatal(err)
			}
			w.Header().Set("Content-Type", "application/json")
			w.Write([]byte(`{"id":101}`))
		},
	})
	app := appServer(t, upstream.URL)

	body, _ := json.Marshal(map[string]any{
		"name": "Screen A", "url": "example.com", "max_defaults": 1, "appnexus": false, "placement_status": false,
	})
	req, _ := http.NewRequest(http.MethodPut, app.URL+"/api/publishers/42/placements/101", bytes.NewReader(body))
	req.Header.Set("X-Access-Token", "mock-access-token")
	req.Header.Set("Content-Type", "application/json")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status: want 200, got %d", resp.StatusCode)
	}
	if got := placementPayload["appnexus"]; got != false {
		t.Errorf("appnexus: want false, got %v", got)
	}
	if got := placementPayload["placement_status"]; got != false {
		t.Errorf("placement_status: want false, got %v", got)
	}
	if got := placementPayload["appnexus_name"]; got != "" {
		t.Errorf("appnexus_name: want cleared to empty string when appnexus is false, got %v", got)
	}
}

func TestUpdatePublisherPlacement_ProxiesUpstreamValidationError(t *testing.T) {
	upstream := mockUpstream(t, map[string]http.HandlerFunc{
		"/publisher/v2/publishers/42/placements": func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			w.Write([]byte(`{"publisher_placements_v2":[{"id":101,"name":"Screen A","placement_status":true,"inventory_id":100,"zone_id":200}]}`))
		},
		"/publisher/v1/publishers/42/inventories/100": func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			w.Write([]byte(`{"name":"Screen A","url":"example.com","max_defaults":1}`))
		},
		"/publisher/v1/publishers/42/inventories/100/zones/200/placements/101": func(w http.ResponseWriter, r *http.Request) {
			if r.Method == http.MethodGet {
				w.Header().Set("Content-Type", "application/json")
				w.Write([]byte(`{"name":"Screen A","placement_status":true,"appnexus":true,"placement_type":"multiformat","position":"unknown","primary_size":"1x1 (Pixel)"}`))
				return
			}
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusBadRequest)
			w.Write([]byte(`{"type":"ValidationException","messages":[{"error_code":"placement.appnexus.inactive","property_name":"appnexus","description":"Cannot enable appnexus on an inactive placement"}]}`))
		},
	})
	app := appServer(t, upstream.URL)

	body, _ := json.Marshal(map[string]any{
		"name": "Screen A", "url": "example.com", "max_defaults": 1, "appnexus": true, "placement_status": false,
	})
	req, _ := http.NewRequest(http.MethodPut, app.URL+"/api/publishers/42/placements/101", bytes.NewReader(body))
	req.Header.Set("X-Access-Token", "mock-access-token")
	req.Header.Set("Content-Type", "application/json")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusBadRequest {
		t.Fatalf("status: want 400, got %d", resp.StatusCode)
	}
	var errBody struct {
		Messages []struct {
			Description string `json:"description"`
		} `json:"messages"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&errBody); err != nil {
		t.Fatal(err)
	}
	if len(errBody.Messages) != 1 || errBody.Messages[0].Description != "Cannot enable appnexus on an inactive placement" {
		t.Errorf("expected upstream validation description to be proxied through, got %+v", errBody)
	}
}

// --- Get / update publisher user ---

// Upstream UserV2Dto for user 77: mapped roles (reports Show, settings Create,
// inventory Read Only) plus PUBLISHER_DEFAULT and an unmanaged custom role.
const mockUserDetailBody = `{
	"id": 77,
	"first_name": "Old",
	"last_name": "Name",
	"email": "old@pub.com",
	"user_type": "PUBLISHER",
	"user_access": "CONSOLE",
	"status": "Regular",
	"active": true,
	"exempt_remote_address_rule": true,
	"business_unit": {"id": 3, "name": "Test BU"},
	"roles": [
		{"name": "PUBLISHER_DEFAULT", "role_type": "PUBLISHER"},
		{"name": "REPORTS_READ_ONLY_PUBLISHER", "role_type": "PUBLISHER"},
		{"name": "CHARTS_READ_ONLY_PUBLISHER", "role_type": "PUBLISHER"},
		{"name": "SETTINGS_PUBLISHER", "role_type": "PUBLISHER"},
		{"name": "SETTINGS_READ_ONLY_PUBLISHER", "role_type": "PUBLISHER"},
		{"name": "INVENTORY_READ_ONLY_PUBLISHER", "role_type": "PUBLISHER"},
		{"name": "SOME_CUSTOM_ROLE", "role_type": "PUBLISHER"}
	],
	"publishers": [{"id": 42, "name": "Test Pub"}]
}`

func validUpdateUserBody() map[string]any {
	return map[string]any{
		"first_name": "New",
		"last_name":  "Name",
		"email":      "new@pub.com",
		"active":     false,
		"publishers": []map[string]any{{"id": 43, "name": "Other Pub"}},
		"accesses": map[string]string{
			"reports":    "Show",
			"operations": "Hide",
			"settings":   "Hide",
			"invoices":   "Show",
			"inventory":  "Hide",
			"clients":    "Hide",
		},
	}
}

func putUpdateUser(t *testing.T, appURL string, body map[string]any) *http.Response {
	t.Helper()
	raw, err := json.Marshal(body)
	if err != nil {
		t.Fatal(err)
	}
	req, _ := http.NewRequest(http.MethodPut, appURL+"/api/publishers/42/users/77", bytes.NewReader(raw))
	req.Header.Set("X-Access-Token", "mock-access-token")
	req.Header.Set("Content-Type", "application/json")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	return resp
}

func TestGetPublisherUser_Success(t *testing.T) {
	upstream := mockUpstream(t, map[string]http.HandlerFunc{
		"/admin/v2/users/77": func(w http.ResponseWriter, r *http.Request) {
			if got := r.Header.Get("Authorization"); got != "Bearer mock-access-token" {
				t.Errorf("Authorization: want %q, got %q", "Bearer mock-access-token", got)
			}
			w.Header().Set("Content-Type", "application/json")
			w.Write([]byte(mockUserDetailBody))
		},
	})
	app := appServer(t, upstream.URL)

	req, _ := http.NewRequest(http.MethodGet, app.URL+"/api/publishers/42/users/77", nil)
	req.Header.Set("X-Access-Token", "mock-access-token")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status: want 200, got %d", resp.StatusCode)
	}

	var body map[string]any
	if err := json.NewDecoder(resp.Body).Decode(&body); err != nil {
		t.Fatal(err)
	}
	if body["id"] != float64(77) {
		t.Errorf("id: want 77, got %v", body["id"])
	}
	if body["user_type"] != "PUBLISHER" || body["user_access"] != "CONSOLE" {
		t.Errorf("type/access: want PUBLISHER/CONSOLE, got %v/%v", body["user_type"], body["user_access"])
	}
	if body["active"] != true {
		t.Errorf("active: want true, got %v", body["active"])
	}

	wantAccesses := map[string]any{
		"reports":    "Show",
		"operations": "Hide",
		"settings":   "Create",
		"invoices":   "Hide",
		"inventory":  "Read Only",
		"clients":    "Hide",
	}
	if got := body["accesses"]; !reflect.DeepEqual(got, wantAccesses) {
		t.Errorf("accesses: want %v, got %v", wantAccesses, got)
	}

	pubs, _ := body["publishers"].([]any)
	if len(pubs) != 1 {
		t.Fatalf("publishers: want 1, got %d", len(pubs))
	}
	if pub := pubs[0].(map[string]any); pub["id"] != float64(42) || pub["name"] != "Test Pub" {
		t.Errorf("publisher: want {42 Test Pub}, got %v", pub)
	}
}

func TestUpdatePublisherUser_Success(t *testing.T) {
	var upstreamPayload map[string]any
	upstream := mockUpstream(t, map[string]http.HandlerFunc{
		"/admin/v2/users/77": func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			w.Write([]byte(mockUserDetailBody))
		},
		"/admin/v2/users": func(w http.ResponseWriter, r *http.Request) {
			if r.Method != http.MethodPut {
				t.Errorf("method: want PUT, got %s", r.Method)
			}
			if err := json.NewDecoder(r.Body).Decode(&upstreamPayload); err != nil {
				t.Fatal(err)
			}
			w.Header().Set("Content-Type", "application/json")
			w.Write([]byte(`{"id":77,"first_name":"New"}`))
		},
	})
	app := appServer(t, upstream.URL)

	resp := putUpdateUser(t, app.URL, validUpdateUserBody())
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status: want 200, got %d", resp.StatusCode)
	}

	// Editable fields overridden.
	if upstreamPayload["first_name"] != "New" || upstreamPayload["last_name"] != "Name" || upstreamPayload["email"] != "new@pub.com" {
		t.Errorf("profile: got %v %v %v", upstreamPayload["first_name"], upstreamPayload["last_name"], upstreamPayload["email"])
	}
	if upstreamPayload["active"] != false {
		t.Errorf("active: want false, got %v", upstreamPayload["active"])
	}

	// Untouched fields echoed from the fetched user.
	if upstreamPayload["id"] != float64(77) {
		t.Errorf("id: want 77, got %v", upstreamPayload["id"])
	}
	if upstreamPayload["user_type"] != "PUBLISHER" || upstreamPayload["user_access"] != "CONSOLE" {
		t.Errorf("type/access: want PUBLISHER/CONSOLE, got %v/%v", upstreamPayload["user_type"], upstreamPayload["user_access"])
	}
	if upstreamPayload["status"] != "Regular" {
		t.Errorf("status: want Regular, got %v", upstreamPayload["status"])
	}
	if upstreamPayload["exempt_remote_address_rule"] != true {
		t.Errorf("exempt_remote_address_rule: want true, got %v", upstreamPayload["exempt_remote_address_rule"])
	}
	if bu, _ := upstreamPayload["business_unit"].(map[string]any); bu == nil || bu["id"] != float64(3) {
		t.Errorf("business_unit must be echoed, got %v", upstreamPayload["business_unit"])
	}

	// Roles rebuilt from accesses; unmanaged role preserved; PUBLISHER_DEFAULT
	// and the previous settings/inventory roles gone.
	wantRoles := map[string]bool{
		"REPORTS_READ_ONLY_PUBLISHER":  true,
		"CHARTS_READ_ONLY_PUBLISHER":   true,
		"INVOICES_READ_ONLY_PUBLISHER": true,
		"SOME_CUSTOM_ROLE":             true,
	}
	if got := roleNames(upstreamPayload); !reflect.DeepEqual(got, wantRoles) {
		t.Errorf("roles: want %v, got %v", wantRoles, got)
	}

	// Publishers replaced wholesale.
	pubs, _ := upstreamPayload["publishers"].([]any)
	if len(pubs) != 1 {
		t.Fatalf("publishers: want 1, got %d", len(pubs))
	}
	if pub := pubs[0].(map[string]any); pub["id"] != float64(43) || pub["name"] != "Other Pub" {
		t.Errorf("publisher: want {43 Other Pub}, got %v", pub)
	}
}

func TestUpdatePublisherUser_RejectsNonPublisher(t *testing.T) {
	upstream := mockUpstream(t, map[string]http.HandlerFunc{
		"/admin/v2/users/77": func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			w.Write([]byte(`{"id":77,"user_type":"ADMIN","roles":[],"publishers":[]}`))
		},
		"/admin/v2/users": func(_ http.ResponseWriter, _ *http.Request) {
			t.Error("upstream PUT must not be called for non-Publisher users")
		},
	})
	app := appServer(t, upstream.URL)

	resp := putUpdateUser(t, app.URL, validUpdateUserBody())
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusBadRequest {
		t.Fatalf("status: want 400, got %d", resp.StatusCode)
	}
	var errBody struct {
		Message string `json:"message"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&errBody); err != nil {
		t.Fatal(err)
	}
	if errBody.Message == "" {
		t.Error("error message must not be empty")
	}
}

func TestUpdatePublisherUser_ValidationErrors(t *testing.T) {
	upstream := mockUpstream(t, map[string]http.HandlerFunc{
		"/admin/v2/users/77": func(_ http.ResponseWriter, _ *http.Request) {
			t.Error("upstream must not be called for invalid requests")
		},
		"/admin/v2/users": func(_ http.ResponseWriter, _ *http.Request) {
			t.Error("upstream must not be called for invalid requests")
		},
	})
	app := appServer(t, upstream.URL)

	cases := []struct {
		name   string
		mutate func(map[string]any)
	}{
		{"missing first_name", func(b map[string]any) { b["first_name"] = " " }},
		{"missing email", func(b map[string]any) { b["email"] = "" }},
		{"no publishers", func(b map[string]any) { b["publishers"] = []map[string]any{} }},
		{"all accesses Hide", func(b map[string]any) {
			b["accesses"].(map[string]string)["reports"] = "Hide"
			b["accesses"].(map[string]string)["invoices"] = "Hide"
		}},
		{"invalid access value", func(b map[string]any) { b["accesses"].(map[string]string)["reports"] = "Create" }},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			body := validUpdateUserBody()
			tc.mutate(body)
			resp := putUpdateUser(t, app.URL, body)
			defer resp.Body.Close()

			if resp.StatusCode != http.StatusBadRequest {
				t.Fatalf("status: want 400, got %d", resp.StatusCode)
			}
			var errBody struct {
				Message string `json:"message"`
			}
			if err := json.NewDecoder(resp.Body).Decode(&errBody); err != nil {
				t.Fatal(err)
			}
			if errBody.Message == "" {
				t.Error("error message must not be empty")
			}
		})
	}
}

func TestUpdatePublisherUser_DeleteStillBlocked(t *testing.T) {
	upstream := mockUpstream(t, nil)
	app := appServer(t, upstream.URL)

	req, _ := http.NewRequest(http.MethodDelete, app.URL+"/api/publishers/42/users/77", nil)
	req.Header.Set("X-Access-Token", "mock-access-token")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusMethodNotAllowed {
		t.Errorf("status: want 405, got %d", resp.StatusCode)
	}
}

// --- Placement report ---

func TestPlacementReport_Success(t *testing.T) {
	upstream := mockUpstream(t, map[string]http.HandlerFunc{
		"/report/preview": func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			w.Write([]byte(mockReportPreviewBody))
		},
	})
	app := appServer(t, upstream.URL)

	req, _ := http.NewRequest(http.MethodPost, app.URL+"/api/report/placement/42/101",
		strings.NewReader(`{"date_range":{"quick":"LAST_7_DAYS"}}`))
	req.Header.Set("X-Access-Token", "mock-access-token")

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status: want 200, got %d", resp.StatusCode)
	}

	var body struct {
		ColumnOrder []map[string]string `json:"column_order"`
		Rows        []map[string]string `json:"rows"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&body); err != nil {
		t.Fatal(err)
	}
	if len(body.ColumnOrder) != 2 {
		t.Errorf("column_order: want 2, got %d", len(body.ColumnOrder))
	}
	if len(body.Rows) != 1 {
		t.Errorf("rows: want 1, got %d", len(body.Rows))
	}
}

func TestPlacementReport_QuickRange(t *testing.T) {
	var capturedBody []byte
	upstream := mockUpstream(t, map[string]http.HandlerFunc{
		"/report/preview": func(w http.ResponseWriter, r *http.Request) {
			capturedBody, _ = io.ReadAll(r.Body)
			w.Header().Set("Content-Type", "application/json")
			w.Write([]byte(mockReportPreviewBody))
		},
	})
	app := appServer(t, upstream.URL)

	req, _ := http.NewRequest(http.MethodPost, app.URL+"/api/report/placement/42/101",
		strings.NewReader(`{"date_range":{"quick":"LAST_7_DAYS"}}`))
	req.Header.Set("X-Access-Token", "mock-access-token")

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()

	var upstreamReq struct {
		Request struct {
			DateRange struct {
				Quick string `json:"quick"`
			} `json:"date_range"`
		} `json:"report_generation_request"`
	}
	if err := json.Unmarshal(capturedBody, &upstreamReq); err != nil {
		t.Fatal(err)
	}
	if upstreamReq.Request.DateRange.Quick != "LAST_7_DAYS" {
		t.Errorf("quick: want %q, got %q", "LAST_7_DAYS", upstreamReq.Request.DateRange.Quick)
	}
}

func TestPlacementReport_FixedRange(t *testing.T) {
	var capturedBody []byte
	upstream := mockUpstream(t, map[string]http.HandlerFunc{
		"/report/preview": func(w http.ResponseWriter, r *http.Request) {
			capturedBody, _ = io.ReadAll(r.Body)
			w.Header().Set("Content-Type", "application/json")
			w.Write([]byte(mockReportPreviewBody))
		},
	})
	app := appServer(t, upstream.URL)

	req, _ := http.NewRequest(http.MethodPost, app.URL+"/api/report/placement/42/101",
		strings.NewReader(`{"date_range":{"fixed":{"start_date":"2026-05-01","end_date":"2026-05-20"}}}`))
	req.Header.Set("X-Access-Token", "mock-access-token")

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()

	var upstreamReq struct {
		Request struct {
			DateRange struct {
				Fixed *struct {
					StartDate string `json:"start_date"`
					EndDate   string `json:"end_date"`
				} `json:"fixed"`
			} `json:"date_range"`
		} `json:"report_generation_request"`
	}
	if err := json.Unmarshal(capturedBody, &upstreamReq); err != nil {
		t.Fatal(err)
	}
	if upstreamReq.Request.DateRange.Fixed == nil {
		t.Fatal("fixed: want non-nil")
	}
	if upstreamReq.Request.DateRange.Fixed.StartDate != "2026-05-01" {
		t.Errorf("start_date: want %q, got %q", "2026-05-01", upstreamReq.Request.DateRange.Fixed.StartDate)
	}
	if upstreamReq.Request.DateRange.Fixed.EndDate != "2026-05-20" {
		t.Errorf("end_date: want %q, got %q", "2026-05-20", upstreamReq.Request.DateRange.Fixed.EndDate)
	}
}

func TestPlacementReport_PlacementFilter(t *testing.T) {
	var capturedBody []byte
	upstream := mockUpstream(t, map[string]http.HandlerFunc{
		"/report/preview": func(w http.ResponseWriter, r *http.Request) {
			capturedBody, _ = io.ReadAll(r.Body)
			w.Header().Set("Content-Type", "application/json")
			w.Write([]byte(mockReportPreviewBody))
		},
	})
	app := appServer(t, upstream.URL)

	req, _ := http.NewRequest(http.MethodPost, app.URL+"/api/report/placement/42/101",
		strings.NewReader(`{"date_range":{"quick":"LAST_7_DAYS"}}`))
	req.Header.Set("X-Access-Token", "mock-access-token")

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()

	var upstreamReq struct {
		Request struct {
			Filters []struct {
				Column string `json:"column"`
				Value  string `json:"value"`
			} `json:"filters"`
		} `json:"report_generation_request"`
	}
	if err := json.Unmarshal(capturedBody, &upstreamReq); err != nil {
		t.Fatal(err)
	}
	if len(upstreamReq.Request.Filters) == 0 {
		t.Fatal("filters: want at least 1")
	}
	if upstreamReq.Request.Filters[0].Column != "placement_id" {
		t.Errorf("filter column: want %q, got %q", "placement_id", upstreamReq.Request.Filters[0].Column)
	}
	if upstreamReq.Request.Filters[0].Value != "101" {
		t.Errorf("filter value: want %q, got %q", "101", upstreamReq.Request.Filters[0].Value)
	}
}

// --- Placement report generation ---

func TestGeneratePlacementReport_Success(t *testing.T) {
	upstream := mockUpstream(t, map[string]http.HandlerFunc{
		"/report/generation": func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			w.Write([]byte(mockGenerationStatusBody))
		},
	})
	app := appServer(t, upstream.URL)

	req, _ := http.NewRequest(http.MethodPost, app.URL+"/api/report/generate/placement/42/101",
		strings.NewReader(`{"date_range":{"quick":"LAST_7_DAYS"}}`))
	req.Header.Set("X-Access-Token", "mock-access-token")

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status: want 200, got %d", resp.StatusCode)
	}

	var body map[string]any
	if err := json.NewDecoder(resp.Body).Decode(&body); err != nil {
		t.Fatal(err)
	}
	if body["report_generation_id"] != "abc123" {
		t.Errorf("report_generation_id: want %q, got %v", "abc123", body["report_generation_id"])
	}
}

func TestGeneratePlacementReport_ReportFormatIsCSV(t *testing.T) {
	var capturedBody []byte
	upstream := mockUpstream(t, map[string]http.HandlerFunc{
		"/report/generation": func(w http.ResponseWriter, r *http.Request) {
			capturedBody, _ = io.ReadAll(r.Body)
			w.Header().Set("Content-Type", "application/json")
			w.Write([]byte(mockGenerationStatusBody))
		},
	})
	app := appServer(t, upstream.URL)

	req, _ := http.NewRequest(http.MethodPost, app.URL+"/api/report/generate/placement/42/101",
		strings.NewReader(`{"date_range":{"quick":"LAST_7_DAYS"}}`))
	req.Header.Set("X-Access-Token", "mock-access-token")

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()

	var upstreamReq struct {
		ReportFormat string `json:"report_format"`
	}
	if err := json.Unmarshal(capturedBody, &upstreamReq); err != nil {
		t.Fatal(err)
	}
	if upstreamReq.ReportFormat != "CSV" {
		t.Errorf("report_format: want %q, got %q", "CSV", upstreamReq.ReportFormat)
	}
}

func TestPlacementReportStatus_Success(t *testing.T) {
	upstream := mockUpstream(t, map[string]http.HandlerFunc{
		"/report/generation-status/abc123": func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			w.Write([]byte(mockGenerationStatusBody))
		},
	})
	app := appServer(t, upstream.URL)

	req, _ := http.NewRequest(http.MethodGet, app.URL+"/api/report/status/abc123", nil)
	req.Header.Set("X-Access-Token", "mock-access-token")

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status: want 200, got %d", resp.StatusCode)
	}

	var body map[string]any
	if err := json.NewDecoder(resp.Body).Decode(&body); err != nil {
		t.Fatal(err)
	}
	if body["status_name"] != "FINISHED_OK" {
		t.Errorf("status_name: want %q, got %v", "FINISHED_OK", body["status_name"])
	}
	if body["report_download_url"] == "" {
		t.Error("report_download_url: want non-empty")
	}
}

// --- Read-only middleware ---

func TestReadOnly_BlocksPost(t *testing.T) {
	app := appServer(t, "http://unused")

	resp, err := http.Post(app.URL+"/api/user/details", "application/json", strings.NewReader("{}"))
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusMethodNotAllowed {
		t.Errorf("status: want 405, got %d", resp.StatusCode)
	}
}

func TestReadOnly_BlocksPut(t *testing.T) {
	app := appServer(t, "http://unused")

	req, _ := http.NewRequest(http.MethodPut, app.URL+"/api/user/details", strings.NewReader("{}"))
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusMethodNotAllowed {
		t.Errorf("status: want 405, got %d", resp.StatusCode)
	}
}

func TestReadOnly_BlocksDelete(t *testing.T) {
	app := appServer(t, "http://unused")

	req, _ := http.NewRequest(http.MethodDelete, app.URL+"/api/user/details", nil)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusMethodNotAllowed {
		t.Errorf("status: want 405, got %d", resp.StatusCode)
	}
}

func TestReadOnly_AllowsGetOnProxy(t *testing.T) {
	upstream := mockUpstream(t, map[string]http.HandlerFunc{
		"/common/v1/user-details": func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			w.Write([]byte(mockUserBody))
		},
	})

	app := appServer(t, upstream.URL)

	req, _ := http.NewRequest(http.MethodGet, app.URL+"/api/user/details", nil)
	req.Header.Set("X-Access-Token", "tok")

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		t.Errorf("status: want 200, got %d", resp.StatusCode)
	}
}

func TestReadOnly_AuthLoginExemptFromReadOnly(t *testing.T) {
	upstream := mockUpstream(t, map[string]http.HandlerFunc{
		"/oauth/token": func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			w.Write([]byte(mockTokenBody))
		},
	})

	app := appServer(t, upstream.URL)

	// POST to /api/auth/login must not be blocked by read-only middleware.
	resp, err := http.Post(app.URL+"/api/auth/login", "application/json",
		strings.NewReader(`{"username":"u","password":"p"}`))
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()

	if resp.StatusCode == http.StatusMethodNotAllowed {
		t.Error("read-only middleware incorrectly blocked POST /api/auth/login")
	}
}

// TestProxyDoohSettings_RejectsOversizeBody pins the Go half of the pair
// TestNginxAllowsSoftDeletePut guards: proxyDoohSettings bounds its io.ReadAll with
// http.MaxBytesReader, so `npm run dev` (Vite proxies straight to :8080 with no nginx in
// front) and any direct caller share the in-Docker ceiling instead of buffering an
// unbounded body. Over it the answer is 413, the same status the nginx hop gives, and not
// the 400 a truncated or malformed body earns.
func TestProxyDoohSettings_RejectsOversizeBody(t *testing.T) {
	reached := false
	upstream := mockUpstream(t, map[string]http.HandlerFunc{
		"/publisher/v1/placements/101/dooh-settings": func(w http.ResponseWriter, r *http.Request) {
			reached = true
			w.Write([]byte(`{}`))
		},
	})

	app := appServer(t, upstream.URL)

	body := bytes.Repeat([]byte("x"), handlers.DoohSettingsMaxBody+1)
	req, _ := http.NewRequest(http.MethodPut, app.URL+"/api/publishers/42/placements/101/dooh-settings", bytes.NewReader(body))
	req.Header.Set("X-Access-Token", "mock-access-token")
	req.Header.Set("Content-Type", "application/json")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("request failed: %v", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusRequestEntityTooLarge {
		t.Errorf("status: want %d, got %d", http.StatusRequestEntityTooLarge, resp.StatusCode)
	}
	if reached {
		t.Error("an over-cap body was forwarded upstream; it must be rejected at the proxy")
	}
}

// A body at the cap is forwarded: the limit is the ceiling, not a body size the proxy
// refuses to carry.
func TestProxyDoohSettings_ForwardsBodyAtTheCap(t *testing.T) {
	var got int
	upstream := mockUpstream(t, map[string]http.HandlerFunc{
		"/publisher/v1/placements/101/dooh-settings": func(w http.ResponseWriter, r *http.Request) {
			b, _ := io.ReadAll(r.Body)
			got = len(b)
			w.Header().Set("Content-Type", "application/json")
			w.Write([]byte(`{}`))
		},
	})

	app := appServer(t, upstream.URL)

	body := bytes.Repeat([]byte("x"), handlers.DoohSettingsMaxBody)
	req, _ := http.NewRequest(http.MethodPut, app.URL+"/api/publishers/42/placements/101/dooh-settings", bytes.NewReader(body))
	req.Header.Set("X-Access-Token", "mock-access-token")
	req.Header.Set("Content-Type", "application/json")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("request failed: %v", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		t.Errorf("status: want 200, got %d", resp.StatusCode)
	}
	if got != handlers.DoohSettingsMaxBody {
		t.Errorf("forwarded body: want %d bytes, got %d", handlers.DoohSettingsMaxBody, got)
	}
}

// --- DOOH metadata ---

const doohMetadataUpstreamPath = "/demand-partner/v1/dooh-metadata"

// getDoohMetadata calls the proxy's metadata route with the given query string.
func getDoohMetadata(t *testing.T, appURL, query string) *http.Response {
	t.Helper()
	req, _ := http.NewRequest(http.MethodGet, appURL+"/api/dooh-metadata"+query, nil)
	req.Header.Set("X-Access-Token", "mock-access-token")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { resp.Body.Close() })
	return resp
}

// doohMetadataItems builds an upstream list body holding n minimal items.
func doohMetadataItems(n int) string {
	items := make([]string, n)
	for i := range items {
		items[i] = fmt.Sprintf(`{"id":%d,"screen_id":"s-%d"}`, i+1, i+1)
	}
	return `{"dooh_metadata_list":[` + strings.Join(items, ",") + `]}`
}

// TestDoohMetadata_ForwardsSnakeCaseFilters pins the translation of our own query contract
// (country, publisherId) to the demand-partners names. Upstream silently ignores any other
// parameter, so a camelCase key reaching it would not fail — it would just stop filtering.
func TestDoohMetadata_ForwardsSnakeCaseFilters(t *testing.T) {
	var got url.Values
	upstream := mockUpstream(t, map[string]http.HandlerFunc{
		doohMetadataUpstreamPath: func(w http.ResponseWriter, r *http.Request) {
			// demand-partners answers 403 without the bearer token, and the gateway route needs
			// the JSON Accept header
			if auth := r.Header.Get("Authorization"); auth != "Bearer mock-access-token" {
				t.Errorf("Authorization: want %q, got %q", "Bearer mock-access-token", auth)
			}
			if accept := r.Header.Get("Accept"); accept != "application/json" {
				t.Errorf("Accept: want %q, got %q", "application/json", accept)
			}
			got = r.URL.Query()
			w.Header().Set("Content-Type", "application/json")
			w.Write([]byte(doohMetadataItems(0)))
		},
	})

	app := appServer(t, upstream.URL)
	resp := getDoohMetadata(t, app.URL, "?page=3&limit=50&country=NL&publisherId=42&sort=screen_id")
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status: want 200, got %d", resp.StatusCode)
	}

	want := url.Values{
		"offset":       {"100"},
		"limit":        {"51"},
		"country_code": {"NL"},
		"publisher_id": {"42"},
		"sort":         {"screen_id"},
	}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("upstream query: want %v, got %v", want, got)
	}
}

// TestDoohMetadata_OmitsBlankFilters: with no filter, or an empty one, upstream gets only the
// default page window — an empty country_code= or publisher_id= is never forwarded.
func TestDoohMetadata_OmitsBlankFilters(t *testing.T) {
	for _, query := range []string{"", "?country=&publisherId="} {
		t.Run(query, func(t *testing.T) {
			var got url.Values
			upstream := mockUpstream(t, map[string]http.HandlerFunc{
				doohMetadataUpstreamPath: func(w http.ResponseWriter, r *http.Request) {
					got = r.URL.Query()
					w.Header().Set("Content-Type", "application/json")
					w.Write([]byte(doohMetadataItems(0)))
				},
			})

			app := appServer(t, upstream.URL)
			resp := getDoohMetadata(t, app.URL, query)
			if resp.StatusCode != http.StatusOK {
				t.Fatalf("status: want 200, got %d", resp.StatusCode)
			}

			want := url.Values{"offset": {"0"}, "limit": {"21"}}
			if !reflect.DeepEqual(got, want) {
				t.Errorf("upstream query: want %v, got %v", want, got)
			}
		})
	}
}

// TestDoohMetadata_LimitStaysWithinUpstreamCap guards the has-more sentinel at the largest page
// size: upstream clamps limit to 10000, so asking for 10001 would silently drop the sentinel and
// has_more could never be true. The offset must come from the clamped limit too.
func TestDoohMetadata_LimitStaysWithinUpstreamCap(t *testing.T) {
	tests := []struct {
		query      string
		wantOffset string
	}{
		{"?limit=10000", "0"},
		{"?limit=50000", "0"},
		{"?limit=10000&page=2", strconv.Itoa(handlers.DoohMetadataMaxLimit)},
	}

	for _, tc := range tests {
		t.Run(tc.query, func(t *testing.T) {
			var got url.Values
			upstream := mockUpstream(t, map[string]http.HandlerFunc{
				doohMetadataUpstreamPath: func(w http.ResponseWriter, r *http.Request) {
					got = r.URL.Query()
					w.Header().Set("Content-Type", "application/json")
					w.Write([]byte(doohMetadataItems(0)))
				},
			})

			app := appServer(t, upstream.URL)
			resp := getDoohMetadata(t, app.URL, tc.query)
			if resp.StatusCode != http.StatusOK {
				t.Fatalf("status: want 200, got %d", resp.StatusCode)
			}

			if l := got.Get("limit"); l != "10000" {
				t.Errorf("upstream limit: want 10000, got %s", l)
			}
			if o := got.Get("offset"); o != tc.wantOffset {
				t.Errorf("upstream offset: want %s, got %s", tc.wantOffset, o)
			}
			var body struct {
				Limit int `json:"limit"`
			}
			if err := json.NewDecoder(resp.Body).Decode(&body); err != nil {
				t.Fatal(err)
			}
			if body.Limit != handlers.DoohMetadataMaxLimit {
				t.Errorf("limit: want %d, got %d", handlers.DoohMetadataMaxLimit, body.Limit)
			}
		})
	}
}

// TestDoohMetadata_PassesItemsThroughVerbatim pins the pass-through: fields the proxy has never
// heard of reach the client unchanged, and absent fields stay absent rather than gaining a zero.
func TestDoohMetadata_PassesItemsThroughVerbatim(t *testing.T) {
	const item = `{"id":7,"screen_id":"s-7","placement_id":101,"placement_name":"Lobby","street":"Damrak","street_number":"12a","status":"active","venue_type_name":"Airport","future_field":{"nested":[1,2]}}`
	upstream := mockUpstream(t, map[string]http.HandlerFunc{
		doohMetadataUpstreamPath: func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			w.Write([]byte(`{"dooh_metadata_list":[` + item + `]}`))
		},
	})

	app := appServer(t, upstream.URL)
	resp := getDoohMetadata(t, app.URL, "")

	var body struct {
		Items []map[string]any `json:"items"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&body); err != nil {
		t.Fatal(err)
	}
	var want map[string]any
	if err := json.Unmarshal([]byte(item), &want); err != nil {
		t.Fatal(err)
	}
	if len(body.Items) != 1 || !reflect.DeepEqual(body.Items[0], want) {
		t.Errorf("items: want [%v], got %v", want, body.Items)
	}
}

func TestDoohMetadata_HasMore(t *testing.T) {
	tests := []struct {
		name      string
		upstreamN int
		wantItems int
		wantMore  bool
	}{
		{"sentinel present", 21, 20, true},
		{"exactly one page", 20, 20, false},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			upstream := mockUpstream(t, map[string]http.HandlerFunc{
				doohMetadataUpstreamPath: func(w http.ResponseWriter, _ *http.Request) {
					w.Header().Set("Content-Type", "application/json")
					w.Write([]byte(doohMetadataItems(tc.upstreamN)))
				},
			})

			app := appServer(t, upstream.URL)
			resp := getDoohMetadata(t, app.URL, "?limit=20")

			var body struct {
				Items   []json.RawMessage `json:"items"`
				HasMore bool              `json:"has_more"`
			}
			if err := json.NewDecoder(resp.Body).Decode(&body); err != nil {
				t.Fatal(err)
			}
			if len(body.Items) != tc.wantItems {
				t.Errorf("items: want %d, got %d", tc.wantItems, len(body.Items))
			}
			if body.HasMore != tc.wantMore {
				t.Errorf("has_more: want %v, got %v", tc.wantMore, body.HasMore)
			}
		})
	}
}

// TestDoohMetadata_EmptyListIsAnArray: the frontend maps over items, so an empty result must
// serialise as [] rather than null, whether upstream sent an empty list or no list at all.
func TestDoohMetadata_EmptyListIsAnArray(t *testing.T) {
	for _, upstreamBody := range []string{`{"dooh_metadata_list":[]}`, `{}`} {
		t.Run(upstreamBody, func(t *testing.T) {
			upstream := mockUpstream(t, map[string]http.HandlerFunc{
				doohMetadataUpstreamPath: func(w http.ResponseWriter, _ *http.Request) {
					w.Header().Set("Content-Type", "application/json")
					w.Write([]byte(upstreamBody))
				},
			})

			app := appServer(t, upstream.URL)
			resp := getDoohMetadata(t, app.URL, "")

			raw, _ := io.ReadAll(resp.Body)
			if !strings.Contains(string(raw), `"items":[]`) {
				t.Errorf("body: want \"items\":[], got %s", raw)
			}
		})
	}
}

func TestDoohMetadata_RejectsNonIntegerPublisherID(t *testing.T) {
	called := false
	upstream := mockUpstream(t, map[string]http.HandlerFunc{
		doohMetadataUpstreamPath: func(w http.ResponseWriter, _ *http.Request) {
			called = true
			w.Write([]byte(doohMetadataItems(0)))
		},
	})

	app := appServer(t, upstream.URL)
	for _, raw := range []string{"abc", "1,2", "4.2"} {
		resp := getDoohMetadata(t, app.URL, "?publisherId="+url.QueryEscape(raw))
		if resp.StatusCode != http.StatusBadRequest {
			t.Errorf("publisherId=%s: want 400, got %d", raw, resp.StatusCode)
		}
	}
	if called {
		t.Error("upstream must not be called for an invalid publisherId")
	}
}

// The metadata page's silent refresh relies on a gateway 401 reaching it as a 401, and the
// error renderer on the body arriving intact with its JSON content type.
func TestDoohMetadata_ProxiesUpstreamError(t *testing.T) {
	const errBody = `{"type":"ValidationException","messages":[{"error_code":"invalid.sort","property_name":"sort","description":"Unknown sort field"}]}`
	for _, status := range []int{http.StatusBadRequest, http.StatusUnauthorized, http.StatusForbidden} {
		t.Run(strconv.Itoa(status), func(t *testing.T) {
			upstream := mockUpstream(t, map[string]http.HandlerFunc{
				doohMetadataUpstreamPath: func(w http.ResponseWriter, _ *http.Request) {
					w.Header().Set("Content-Type", "application/json")
					w.WriteHeader(status)
					w.Write([]byte(errBody))
				},
			})

			app := appServer(t, upstream.URL)
			resp := getDoohMetadata(t, app.URL, "?sort=nope")

			if resp.StatusCode != status {
				t.Fatalf("status: want %d, got %d", status, resp.StatusCode)
			}
			if ct := resp.Header.Get("Content-Type"); ct != "application/json" {
				t.Errorf("Content-Type: want application/json, got %q", ct)
			}
			got, _ := io.ReadAll(resp.Body)
			if string(got) != errBody {
				t.Errorf("body: want %s, got %s", errBody, got)
			}
		})
	}
}

func TestDoohMetadata_UnparseableUpstreamBody(t *testing.T) {
	for _, upstreamBody := range []string{`not json`, `{"dooh_metadata_list":{}}`} {
		t.Run(upstreamBody, func(t *testing.T) {
			upstream := mockUpstream(t, map[string]http.HandlerFunc{
				doohMetadataUpstreamPath: func(w http.ResponseWriter, _ *http.Request) {
					w.Header().Set("Content-Type", "application/json")
					w.Write([]byte(upstreamBody))
				},
			})

			app := appServer(t, upstream.URL)
			resp := getDoohMetadata(t, app.URL, "")

			if resp.StatusCode != http.StatusInternalServerError {
				t.Errorf("status: want 500, got %d", resp.StatusCode)
			}
		})
	}
}

// --- Lookups ---

const (
	mockCountriesBody = `{"countries":[{"id":1,"code":"DE","name":"Germany"},{"id":2,"code":"NL","name":"The Netherlands"}]}`
	mockStatesBody    = `{"states":[{"id":2001,"name":"Noord-Brabant","code":"NB","iso_code":"NL-NB","country_id":2,"country_code":"NL"},{"id":2002,"name":"Noord-Holland","code":"NH","iso_code":"NL-NH","country_id":2,"country_code":"NL"}]}`
)

// getLookup issues an authenticated GET against the app, optionally naming an environment.
func getLookup(t *testing.T, appURL, pathAndQuery, env string) *http.Response {
	t.Helper()
	req, _ := http.NewRequest(http.MethodGet, appURL+pathAndQuery, nil)
	req.Header.Set("X-Access-Token", "mock-access-token")
	if env != "" {
		req.Header.Set("X-Api-Env", env)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { resp.Body.Close() })
	return resp
}

// TestLookups_ForwardPathAndQuery pins what reaches upstream: the countries route forwards no
// parameter at all, and the states route forwards a non-empty country_code and nothing else.
func TestLookups_ForwardPathAndQuery(t *testing.T) {
	tests := []struct {
		name         string
		path         string
		upstreamPath string
		wantQuery    url.Values
		body         string
	}{
		{"countries", "/api/lookup/countries", "/lookup/v1/countries", url.Values{}, mockCountriesBody},
		{"countries drops every parameter", "/api/lookup/countries?search=nl&code=NL&sort=-name", "/lookup/v1/countries", url.Values{}, mockCountriesBody},
		{"states with country_code", "/api/lookup/states?country_code=NL", "/lookup/v1/states", url.Values{"country_code": {"NL"}}, mockStatesBody},
		{"states keeps the code verbatim", "/api/lookup/states?country_code=nl", "/lookup/v1/states", url.Values{"country_code": {"nl"}}, mockStatesBody},
		{"states encodes the code", "/api/lookup/states?country_code=N%26L", "/lookup/v1/states", url.Values{"country_code": {"N&L"}}, mockStatesBody},
		{"states without country_code", "/api/lookup/states", "/lookup/v1/states", url.Values{}, mockStatesBody},
		{"states with empty country_code", "/api/lookup/states?country_code=", "/lookup/v1/states", url.Values{}, mockStatesBody},
		{"states with whitespace-only country_code", "/api/lookup/states?country_code=%20%09", "/lookup/v1/states", url.Values{}, mockStatesBody},
		{"states drops other parameters", "/api/lookup/states?country_code=NL&country_id=5&sort=name", "/lookup/v1/states", url.Values{"country_code": {"NL"}}, mockStatesBody},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			called := false
			upstream := mockUpstream(t, map[string]http.HandlerFunc{
				tc.upstreamPath: func(w http.ResponseWriter, r *http.Request) {
					called = true
					if auth := r.Header.Get("Authorization"); auth != "Bearer mock-access-token" {
						t.Errorf("Authorization: want %q, got %q", "Bearer mock-access-token", auth)
					}
					if got := r.URL.Query(); !reflect.DeepEqual(got, tc.wantQuery) {
						t.Errorf("upstream query: want %v, got %v", tc.wantQuery, got)
					}
					w.Header().Set("Content-Type", "application/json")
					w.Write([]byte(tc.body))
				},
			})

			app := appServer(t, upstream.URL)
			resp := getLookup(t, app.URL, tc.path, "")

			if resp.StatusCode != http.StatusOK {
				t.Fatalf("status: want 200, got %d", resp.StatusCode)
			}
			if !called {
				t.Fatalf("upstream %s was not called", tc.upstreamPath)
			}
			if got := resp.Header.Get("Vary"); got != "X-Api-Env" {
				t.Errorf("Vary: want %q, got %q", "X-Api-Env", got)
			}
			if ct := resp.Header.Get("Content-Type"); ct != "application/json" {
				t.Errorf("Content-Type: want application/json, got %q", ct)
			}
			got, _ := io.ReadAll(resp.Body)
			if string(got) != tc.body {
				t.Errorf("body: want %s, got %s", tc.body, got)
			}
		})
	}
}

// TestLookups_AcceptanceHeaderRoutesToAcceptanceUpstream: the catalogue is per instance, so a
// lookup must reach the environment the request selected.
func TestLookups_AcceptanceHeaderRoutesToAcceptanceUpstream(t *testing.T) {
	tests := []struct {
		path          string
		upstreamPath  string
		upstreamQuery string
	}{
		{"/api/lookup/countries", "/lookup/v1/countries", ""},
		{"/api/lookup/states?country_code=NL", "/lookup/v1/states", "country_code=NL"},
	}
	for _, tc := range tests {
		t.Run(tc.path, func(t *testing.T) {
			production := mockUpstream(t, map[string]http.HandlerFunc{
				"/lookup/v1/": func(w http.ResponseWriter, _ *http.Request) {
					t.Error("production upstream must not be called for X-Api-Env: acceptance")
				},
			})
			acceptanceCalled := false
			var gotPath, gotQuery string
			acceptance := mockUpstream(t, map[string]http.HandlerFunc{
				"/lookup/v1/": func(w http.ResponseWriter, r *http.Request) {
					acceptanceCalled = true
					gotPath, gotQuery = r.URL.Path, r.URL.RawQuery
					w.Header().Set("Content-Type", "application/json")
					w.Write([]byte(`{}`))
				},
			})

			app := appServerEnvs(t, production.URL, acceptance.URL)
			resp := getLookup(t, app.URL, tc.path, "acceptance")

			if resp.StatusCode != http.StatusOK {
				t.Fatalf("status: want 200, got %d", resp.StatusCode)
			}
			if !acceptanceCalled {
				t.Fatal("upstream: want the acceptance mock to be called, it was not")
			}
			if gotPath != tc.upstreamPath {
				t.Errorf("acceptance path: want %q, got %q", tc.upstreamPath, gotPath)
			}
			if gotQuery != tc.upstreamQuery {
				t.Errorf("acceptance query: want %q, got %q", tc.upstreamQuery, gotQuery)
			}
		})
	}
}

// TestLookups_ProxiesUpstreamError: a 400 (bad sort) or a gateway 403 (missing api_resource
// grant) must reach the browser with its status and body unchanged, so the failure is visible.
func TestLookups_ProxiesUpstreamError(t *testing.T) {
	const errBody = `{"type":"BadRequestApiException","messages":[{"description":"Invalid sort value"}]}`
	for _, path := range []string{"/api/lookup/countries", "/api/lookup/states?country_code=NL"} {
		for _, status := range []int{http.StatusBadRequest, http.StatusForbidden} {
			t.Run(path+" "+strconv.Itoa(status), func(t *testing.T) {
				upstream := mockUpstream(t, map[string]http.HandlerFunc{
					"/lookup/v1/": func(w http.ResponseWriter, _ *http.Request) {
						w.Header().Set("Content-Type", "application/json")
						w.WriteHeader(status)
						w.Write([]byte(errBody))
					},
				})

				app := appServer(t, upstream.URL)
				resp := getLookup(t, app.URL, path, "")

				if resp.StatusCode != status {
					t.Fatalf("status: want %d, got %d", status, resp.StatusCode)
				}
				if ct := resp.Header.Get("Content-Type"); ct != "application/json" {
					t.Errorf("Content-Type: want application/json, got %q", ct)
				}
				if got := resp.Header.Get("Vary"); got != "X-Api-Env" {
					t.Errorf("Vary: want %q, got %q", "X-Api-Env", got)
				}
				got, _ := io.ReadAll(resp.Body)
				if string(got) != errBody {
					t.Errorf("body: want %s, got %s", errBody, got)
				}
			})
		}
	}
}

// --- Bulk upload jobs ---

const mockBulkUploadJobsBody = `{"bulk_upload_jobs":[{"id":7,"job_type":"DOOH_MULTIPLIER","file_name":"m.csv","job_status":"FINISHED","owner_object_id":42,"tasks":[]},{"id":6,"job_type":"PLACEMENT_DOOH","file_name":"p.xlsx","job_status":"FINISHED","owner_object_id":42,"tasks":[]}],"totalNumberOfElemements":12}`

// getBulkUploadJobs calls the jobs list proxy for publisher 42 with the given query string.
func getBulkUploadJobs(t *testing.T, appURL, query string) *http.Response {
	t.Helper()
	req, _ := http.NewRequest(http.MethodGet, appURL+"/api/publishers/42/bulk-upload-jobs"+query, nil)
	req.Header.Set("X-Access-Token", "mock-access-token")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { resp.Body.Close() })
	return resp
}

// TestBulkUploadJobs_JobTypeFilter covers the Upload Jobs grid's type filter: our camelCase
// jobType reaches upstream as job-type (hyphen; upstream silently ignores any other name), and
// an empty or absent one sends no type parameter at all, so the list keeps every type. The old
// job_type parameter must never be sent.
func TestBulkUploadJobs_JobTypeFilter(t *testing.T) {
	base := url.Values{"sort": {"-id"}, "offset": {"20"}, "limit": {"10"}}
	with := func(jobType string) url.Values {
		q := url.Values{}
		for k, v := range base {
			q[k] = v
		}
		q.Set("job-type", jobType)
		return q
	}
	tests := []struct {
		name      string
		query     string
		wantQuery url.Values // the whole upstream query
	}{
		{"DOOH_MULTIPLIER", "?page=3&limit=10&jobType=DOOH_MULTIPLIER", with("DOOH_MULTIPLIER")},
		{"PLACEMENT_DOOH", "?page=3&limit=10&jobType=PLACEMENT_DOOH", with("PLACEMENT_DOOH")},
		{"absent", "?page=3&limit=10", base},
		{"empty", "?page=3&limit=10&jobType=", base},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			called := false
			upstream := mockUpstream(t, map[string]http.HandlerFunc{
				"/publisher/v1/publishers/42/bulk-upload-jobs": func(w http.ResponseWriter, r *http.Request) {
					called = true
					if got := r.URL.Query(); !reflect.DeepEqual(got, tc.wantQuery) {
						t.Errorf("upstream query: want %v, got %v", tc.wantQuery, got)
					}
					w.Header().Set("Content-Type", "application/json")
					w.Write([]byte(mockBulkUploadJobsBody))
				},
			})

			app := appServer(t, upstream.URL)
			resp := getBulkUploadJobs(t, app.URL, tc.query)

			if resp.StatusCode != http.StatusOK {
				t.Fatalf("status: want 200, got %d", resp.StatusCode)
			}
			if !called {
				t.Fatal("upstream: want the jobs list to be called, it was not")
			}

			var body struct {
				Jobs []struct {
					ID      int64  `json:"id"`
					JobType string `json:"job_type"`
				} `json:"jobs"`
				Total int `json:"total"`
				Page  int `json:"page"`
				Limit int `json:"limit"`
			}
			if err := json.NewDecoder(resp.Body).Decode(&body); err != nil {
				t.Fatalf("decode: %v", err)
			}
			if len(body.Jobs) != 2 || body.Jobs[0].ID != 7 || body.Jobs[0].JobType != "DOOH_MULTIPLIER" ||
				body.Jobs[1].ID != 6 || body.Jobs[1].JobType != "PLACEMENT_DOOH" {
				t.Errorf("jobs: want ids 7 (DOOH_MULTIPLIER), 6 (PLACEMENT_DOOH), got %+v", body.Jobs)
			}
			if body.Total != 12 || body.Page != 3 || body.Limit != 10 {
				t.Errorf("paging: want total 12, page 3, limit 10, got %d, %d, %d", body.Total, body.Page, body.Limit)
			}
		})
	}
}

// TestBulkUploadJobs_InvalidJobTypeIs400 covers the allowlist: anything but the two DOOH types
// the UI offers is refused before upstream is called. It is narrower than upstream, which
// upper-cases the value and accepts every BulkUploadJobType (so DSP_BUYER and dooh_multiplier
// would pass there), and it is not trimmed.
func TestBulkUploadJobs_InvalidJobTypeIs400(t *testing.T) {
	for _, jobType := range []string{"DSP_BUYER", "foo", "dooh_multiplier", " DOOH_MULTIPLIER "} {
		t.Run(jobType, func(t *testing.T) {
			called := false
			upstream := mockUpstream(t, map[string]http.HandlerFunc{
				"/": func(w http.ResponseWriter, r *http.Request) {
					called = true
					w.Write([]byte(mockBulkUploadJobsBody))
				},
			})

			app := appServer(t, upstream.URL)
			resp := getBulkUploadJobs(t, app.URL, "?jobType="+url.QueryEscape(jobType))

			if resp.StatusCode != http.StatusBadRequest {
				t.Fatalf("status: want 400, got %d", resp.StatusCode)
			}
			if called {
				t.Error("upstream was called for an invalid jobType")
			}
			b, _ := io.ReadAll(resp.Body)
			if !strings.Contains(string(b), "invalid jobType") {
				t.Errorf("body: want it to mention invalid jobType, got %q", b)
			}
		})
	}
}

// TestBulkUploadJobs_CreateJobForwardsMultipart covers the upload path a DOOH_MULTIPLIER .csv
// takes: the POST passes readOnlyMiddleware (the /bulk-upload-jobs suffix in writeAllowed), the
// multipart Content-Type with its boundary and the body bytes reach upstream unchanged with the
// bearer token, and upstream's status, Content-Type and body come back as they were.
func TestBulkUploadJobs_CreateJobForwardsMultipart(t *testing.T) {
	var sent bytes.Buffer
	mw := multipart.NewWriter(&sent)
	if err := mw.WriteField("body", `{"job_type":"DOOH_MULTIPLIER","owner_object_id":42}`); err != nil {
		t.Fatal(err)
	}
	fw, err := mw.CreateFormFile("file", "m.csv")
	if err != nil {
		t.Fatal(err)
	}
	fw.Write([]byte("player_id,multiplier\np1,1.5\n"))
	mw.Close()
	contentType := mw.FormDataContentType()
	const created = `{"id":99,"job_type":"DOOH_MULTIPLIER","file_name":"m.csv"}`

	called := false
	upstream := mockUpstream(t, map[string]http.HandlerFunc{
		"/publisher/v1/publishers/42/bulk-upload-jobs": func(w http.ResponseWriter, r *http.Request) {
			called = true
			if r.Method != http.MethodPost {
				t.Errorf("method: want POST, got %s", r.Method)
			}
			if got := r.Header.Get("Content-Type"); got != contentType {
				t.Errorf("Content-Type: want %q, got %q", contentType, got)
			}
			if got := r.Header.Get("Authorization"); got != "Bearer mock-access-token" {
				t.Errorf("Authorization: want %q, got %q", "Bearer mock-access-token", got)
			}
			got, _ := io.ReadAll(r.Body)
			if !bytes.Equal(got, sent.Bytes()) {
				t.Errorf("body: want the multipart bytes unchanged, got %q", got)
			}
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusCreated)
			w.Write([]byte(created))
		},
	})

	app := appServer(t, upstream.URL)
	req, _ := http.NewRequest(http.MethodPost, app.URL+"/api/publishers/42/bulk-upload-jobs", bytes.NewReader(sent.Bytes()))
	req.Header.Set("X-Access-Token", "mock-access-token")
	req.Header.Set("Content-Type", contentType)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()

	if !called {
		t.Fatal("upstream: want the upload to be forwarded, it was not")
	}
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("status: want 201, got %d", resp.StatusCode)
	}
	if ct := resp.Header.Get("Content-Type"); ct != "application/json" {
		t.Errorf("Content-Type: want application/json, got %q", ct)
	}
	if got, _ := io.ReadAll(resp.Body); string(got) != created {
		t.Errorf("body: want %s, got %s", created, got)
	}
}
