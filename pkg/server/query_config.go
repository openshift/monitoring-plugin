package server

import (
	"context"
	"encoding/json"
	"net/http"
	"time"
)

// QueryConfig contains settings for one signal's queries, independent of the
// shared HTTP server timeout. A nil Timeout leaves the client's default intact;
// an explicit zero disables the query timeout. YAML durations use Go duration
// strings; the frontend receives seconds, matching LoggingConfig.
type QueryConfig struct {
	Timeout *time.Duration `json:"timeout,omitempty" yaml:"timeout,omitempty"`
}

// withQueryTimeout propagates cancellation into Kubernetes discovery and the
// Tempo reverse proxy. Unlike http.TimeoutHandler it preserves streaming and
// ResponseWriter capabilities needed by the proxy.
func withQueryTimeout(next http.Handler, config *QueryConfig) http.Handler {
	if config == nil || config.Timeout == nil || *config.Timeout <= 0 {
		return next
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ctx, cancel := context.WithTimeout(r.Context(), *config.Timeout)
		defer cancel()
		next.ServeHTTP(w, r.WithContext(ctx))
	})
}

// MarshalJSON encodes the timeout in seconds, preserving explicit zero and omitting an unset timeout.
func (config QueryConfig) MarshalJSON() ([]byte, error) {
	var seconds *float64
	if config.Timeout != nil {
		value := config.Timeout.Seconds()
		seconds = &value
	}
	return json.Marshal(struct {
		Timeout *float64 `json:"timeout,omitempty"`
	}{Timeout: seconds})
}
