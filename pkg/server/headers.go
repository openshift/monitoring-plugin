package server

import "net/http"

func setSecurityHeaders(h http.Header) {
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("Strict-Transport-Security", "max-age=31536000")
}

type securityHeaderWriter struct {
	http.ResponseWriter
	committed bool
}

func (w *securityHeaderWriter) Unwrap() http.ResponseWriter {
	return w.ResponseWriter
}

func (w *securityHeaderWriter) WriteHeader(status int) {
	// ReverseProxy clears the header map after forwarding each informational response.
	if status >= 200 || status == http.StatusSwitchingProtocols {
		w.prepareFinalResponse()
	}
	w.ResponseWriter.WriteHeader(status)
}

func (w *securityHeaderWriter) prepareFinalResponse() {
	if !w.committed {
		setSecurityHeaders(w.Header())
		w.committed = true
	}
}

func (w *securityHeaderWriter) Write(p []byte) (int, error) {
	w.prepareFinalResponse()
	return w.ResponseWriter.Write(p)
}

func (w *securityHeaderWriter) FlushError() error {
	w.prepareFinalResponse()
	return http.NewResponseController(w.ResponseWriter).Flush()
}

func (w *securityHeaderWriter) Flush() {
	if err := w.FlushError(); err != nil {
		log.WithError(err).Debug("failed to flush HTTP response")
	}
}

func securityHeadersMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		sw := &securityHeaderWriter{ResponseWriter: w}
		next.ServeHTTP(sw, r)
		sw.prepareFinalResponse()
	})
}
