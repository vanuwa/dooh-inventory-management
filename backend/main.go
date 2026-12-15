package main

import (
	"log"
	"net/http"
	"strings"

	"dooh-backend/config"
	"dooh-backend/handlers"
)

func main() {
	cfg := config.Load()
	log.Printf("server starting on :%s", cfg.Port)
	if err := http.ListenAndServe(":"+cfg.Port, newHandler(cfg)); err != nil {
		log.Fatal(err)
	}
}

func newHandler(cfg *config.Config) http.Handler {
	authHandler := handlers.NewAuthHandler(cfg)
	proxyHandler := handlers.NewProxyHandler(cfg)
	publishersHandler := handlers.NewPublishersHandler(cfg)
	reportHandler := handlers.NewReportHandler(cfg)
	bulkUploadJobsHandler := handlers.NewBulkUploadJobsHandler(cfg)
	doohMetadataHandler := handlers.NewDoohMetadataHandler(cfg)

	mux := http.NewServeMux()
	mux.HandleFunc("POST /api/auth/login", authHandler.Login)
	mux.HandleFunc("POST /api/auth/refresh", authHandler.Refresh)
	mux.HandleFunc("POST /api/auth/logout", authHandler.Logout)
	mux.HandleFunc("GET /api/user/details", proxyHandler.UserDetails)
	mux.HandleFunc("GET /api/publishers", publishersHandler.Publishers)
	mux.HandleFunc("GET /api/publishers/{id}", publishersHandler.Publisher)
	mux.HandleFunc("GET /api/publishers/{id}/placements", publishersHandler.PublisherPlacements)
	mux.HandleFunc("GET /api/publishers/{id}/placements/{placementId}", publishersHandler.GetPublisherPlacement)
	mux.HandleFunc("POST /api/publishers/{id}/placements", publishersHandler.CreatePublisherPlacement)
	mux.HandleFunc("PUT /api/publishers/{id}/placements/{placementId}", publishersHandler.UpdatePublisherPlacement)
	mux.HandleFunc("GET /api/publishers/{id}/users", publishersHandler.PublisherUsers)
	mux.HandleFunc("POST /api/publishers/{id}/users", publishersHandler.CreatePublisherUser)
	mux.HandleFunc("GET /api/publishers/{id}/users/{userId}", publishersHandler.GetPublisherUser)
	mux.HandleFunc("PUT /api/publishers/{id}/users/{userId}", publishersHandler.UpdatePublisherUser)
	mux.HandleFunc("GET /api/publishers/{publisherId}/placements/{placementId}/dooh-settings/{screenId}", publishersHandler.GetPlacementDoohSettingItem)
	mux.HandleFunc("GET /api/publishers/{publisherId}/placements/{placementId}/dooh-settings", publishersHandler.GetPlacementDoohSettings)
	mux.HandleFunc("PUT /api/publishers/{publisherId}/placements/{placementId}/dooh-settings", publishersHandler.PutPlacementDoohSettings)
	mux.HandleFunc("POST /api/publishers/{publisherId}/placements/{placementId}/dooh-settings", publishersHandler.PostPlacementDoohSettings)
	mux.HandleFunc("DELETE /api/publishers/{publisherId}/placements/{placementId}/dooh-settings", publishersHandler.DeletePlacementDoohSettings)
	mux.HandleFunc("POST /api/report/placement/{publisherId}/{placementId}", reportHandler.PlacementReport)
	mux.HandleFunc("POST /api/report/generate/placement/{publisherId}/{placementId}", reportHandler.GeneratePlacementReport)
	mux.HandleFunc("GET /api/report/status/{reportGenerationId}", reportHandler.PlacementReportStatus)
	mux.HandleFunc("POST /api/report/publisher/{publisherId}", reportHandler.PublisherReport)
	mux.HandleFunc("POST /api/report/generate/publisher/{publisherId}", reportHandler.GeneratePublisherReport)
	mux.HandleFunc("GET /api/publishers/{publisherId}/bulk-upload-jobs", bulkUploadJobsHandler.ListJobs)
	mux.HandleFunc("POST /api/publishers/{publisherId}/bulk-upload-jobs", bulkUploadJobsHandler.CreateJob)
	mux.HandleFunc("GET /api/dooh-metadata", doohMetadataHandler.DoohMetadata)
	mux.HandleFunc("GET /api/lookup/countries", proxyHandler.Countries)
	mux.HandleFunc("GET /api/lookup/states", proxyHandler.States)

	return noStoreMiddleware(corsMiddleware(cfg.FrontendOrigin, apiEnvMiddleware(cfg, readOnlyMiddleware(mux))))
}

// noStoreMiddleware marks every API response as not to be stored by any cache. They
// carry login tokens, publisher users' names and emails and screen data. The bearer
// token travels in X-Access-Token rather than Authorization, so a shared cache would not
// hold back on its own, and Vary names only X-Api-Env. It is the outermost layer so that
// error responses and preflights are covered too.
func noStoreMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		next.ServeHTTP(w, r)
	})
}

// apiEnvMiddleware rejects a request naming an environment that is not configured.
// An absent header is production, so an older cached bundle keeps working; a typo is
// loud rather than silently talking to production.
func apiEnvMiddleware(cfg *config.Config, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		name := r.Header.Get(handlers.EnvHeader)
		if name != "" {
			if _, ok := cfg.Env(name); !ok {
				http.Error(w, "unknown api environment", http.StatusBadRequest)
				return
			}
		}
		next.ServeHTTP(w, r)
	})
}

// readOnlyMiddleware blocks all non-GET methods except on the paths listed in writeAllowed.
func readOnlyMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if writeAllowed(r.URL.Path) {
			next.ServeHTTP(w, r)
			return
		}
		if r.Method != http.MethodGet && r.Method != http.MethodOptions {
			http.Error(w, "read-only: only GET requests are allowed", http.StatusMethodNotAllowed)
			return
		}
		next.ServeHTTP(w, r)
	})
}

// writeAllowed lists the path prefixes that accept non-GET requests.
// Add new entries here explicitly when registering write-capable routes.
func writeAllowed(path string) bool {
	switch path {
	case "/api/auth/login", "/api/auth/refresh", "/api/auth/logout":
		return true
	}
	for _, pfx := range []string{
		"/api/report/placement/",
		"/api/report/generate/placement/",
		"/api/report/publisher/",
		"/api/report/generate/publisher/",
		"/api/report/status/",
	} {
		if strings.HasPrefix(path, pfx) {
			return true
		}
	}
	if strings.HasPrefix(path, "/api/publishers/") {
		// PUT /api/publishers/{id}/placements/{placementId} — no further segments after the ID.
		if i := strings.Index(path, "/placements/"); i != -1 {
			rest := path[i+len("/placements/"):]
			if len(rest) > 0 && !strings.Contains(rest, "/") {
				return true
			}
		}
		return strings.HasSuffix(path, "/bulk-upload-jobs") ||
			strings.HasSuffix(path, "/dooh-settings") ||
			strings.HasSuffix(path, "/users") ||
			strings.Contains(path, "/users/") ||
			strings.HasSuffix(path, "/placements")
	}
	return false
}

func corsMiddleware(origin string, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Access-Control-Allow-Origin", origin)
		w.Header().Set("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS")
		w.Header().Set("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Access-Token, "+handlers.EnvHeader)

		if r.Method == http.MethodOptions {
			w.WriteHeader(http.StatusNoContent)
			return
		}

		next.ServeHTTP(w, r)
	})
}
