package handlers

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"

	"dooh-backend/config"
)

// tokenResponse is the normalized token shape returned to the frontend.
type tokenResponse struct {
	AccessToken  string `json:"access_token"`
	RefreshToken string `json:"refresh_token"`
}

// improveTokenResponse matches the non-standard 360Yield token response shape.
type improveTokenResponse struct {
	Value        string `json:"value"`
	RefreshToken struct {
		Value string `json:"value"`
	} `json:"refreshToken"`
}

// fetchToken calls /oauth/token and normalizes the response.
// params must contain grant_type and any grant-specific fields (username/password or refresh_token).
func fetchToken(baseURL, clientID, clientSecret string, params url.Values) (*tokenResponse, error) {
	params.Set("client_id", clientID)
	params.Set("client_secret", clientSecret)

	resp, err := http.PostForm(baseURL+"/oauth/token", params)
	if err != nil {
		return nil, fmt.Errorf("token request failed: %w", err)
	}
	defer resp.Body.Close()

	body, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, fmt.Errorf("failed to read token response: %w", err)
	}

	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("token request returned status %d", resp.StatusCode)
	}

	var raw improveTokenResponse
	if err := json.Unmarshal(body, &raw); err != nil {
		return nil, fmt.Errorf("failed to parse token response")
	}

	return &tokenResponse{
		AccessToken:  raw.Value,
		RefreshToken: raw.RefreshToken.Value,
	}, nil
}

// AuthHandler handles authentication endpoints.
type AuthHandler struct {
	cfg *config.Config
}

func NewAuthHandler(cfg *config.Config) *AuthHandler {
	return &AuthHandler{cfg: cfg}
}

type loginRequest struct {
	Username string `json:"username"`
	Password string `json:"password"`
}

// Login handles POST /api/auth/login.
func (h *AuthHandler) Login(w http.ResponseWriter, r *http.Request) {
	var req loginRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil || req.Username == "" || req.Password == "" {
		http.Error(w, "invalid request body", http.StatusBadRequest)
		return
	}

	params := url.Values{}
	params.Set("grant_type", "password")
	params.Set("username", req.Username)
	params.Set("password", req.Password)

	env := upstreamEnv(h.cfg, r)
	tokens, err := fetchToken(env.BaseURL, env.ClientID, env.ClientSecret, params)
	if err != nil {
		http.Error(w, "authentication failed", http.StatusUnauthorized)
		return
	}

	writeJSON(w, tokens)
}

// Refresh handles POST /api/auth/refresh.
func (h *AuthHandler) Refresh(w http.ResponseWriter, r *http.Request) {
	var req struct {
		RefreshToken string `json:"refresh_token"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil || req.RefreshToken == "" {
		http.Error(w, "missing refresh_token", http.StatusBadRequest)
		return
	}

	params := url.Values{}
	params.Set("grant_type", "refresh_token")
	params.Set("refresh_token", req.RefreshToken)

	env := upstreamEnv(h.cfg, r)
	tokens, err := fetchToken(env.BaseURL, env.ClientID, env.ClientSecret, params)
	if err != nil {
		http.Error(w, "token refresh failed", http.StatusUnauthorized)
		return
	}

	writeJSON(w, tokens)
}

// maxLogoutBody bounds the logout body, which carries two opaque tokens and nothing else.
const maxLogoutBody = 16 << 10

// Logout handles POST /api/auth/logout. It revokes the session upstream, so a token
// copied before sign-out stops working then rather than when it expires.
//
// Upstream's POST /oauth/logout/{accessToken} (LogoutSuccessHandlerImpl in the 360yield
// API) authenticates the client with HTTP Basic, removes the access token together with
// its refresh token, and answers 404 for a token it no longer holds. An access token
// that has already expired is therefore swapped for a fresh one with the refresh token
// first, so the refresh token is revoked too instead of outliving the sign-out.
//
// Both tokens unknown upstream counts as success: there is nothing left to revoke.
func (h *AuthHandler) Logout(w http.ResponseWriter, r *http.Request) {
	var req struct {
		AccessToken  string `json:"access_token"`
		RefreshToken string `json:"refresh_token"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxLogoutBody)).Decode(&req); err != nil {
		http.Error(w, "invalid request body", http.StatusBadRequest)
		return
	}
	// The browser drops its own copy of the tokens; this also has it drop any API
	// response it cached while signed in.
	w.Header().Set("Clear-Site-Data", `"cache"`)

	env := upstreamEnv(h.cfg, r)
	status, err := revokeToken(env, req.AccessToken)
	if err == nil && status == http.StatusNotFound && req.RefreshToken != "" {
		status, err = revokeWithRefreshToken(env, req.RefreshToken)
	}
	if err != nil || (status != http.StatusNotFound && (status < 200 || status > 299)) {
		http.Error(w, "token revocation failed", http.StatusBadGateway)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// revokeToken asks upstream to drop accessToken and its refresh token, and returns the
// upstream status. An empty token is reported as 404 without a call: there is nothing
// to revoke.
func revokeToken(env config.Environment, accessToken string) (int, error) {
	if accessToken == "" {
		return http.StatusNotFound, nil
	}
	req, err := http.NewRequest(http.MethodPost, env.BaseURL+"/oauth/logout/"+url.PathEscape(accessToken), nil)
	if err != nil {
		return 0, err
	}
	req.SetBasicAuth(env.ClientID, env.ClientSecret)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return 0, err
	}
	defer resp.Body.Close()
	io.Copy(io.Discard, resp.Body)
	return resp.StatusCode, nil
}

// revokeWithRefreshToken trades refreshToken for a fresh access token and revokes that,
// which removes the refresh token it belongs to. A refused trade is reported as 404:
// upstream no longer honours the refresh token, so it has nothing left to revoke.
func revokeWithRefreshToken(env config.Environment, refreshToken string) (int, error) {
	params := url.Values{}
	params.Set("grant_type", "refresh_token")
	params.Set("refresh_token", refreshToken)
	tokens, err := fetchToken(env.BaseURL, env.ClientID, env.ClientSecret, params)
	if err != nil {
		return http.StatusNotFound, nil
	}
	return revokeToken(env, tokens.AccessToken)
}
