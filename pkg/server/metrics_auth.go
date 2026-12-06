package server

import (
	"context"
	"crypto/x509"
	"fmt"
	"net/http"

	"k8s.io/apiserver/pkg/server/dynamiccertificates"
)

const metricsScraperIdentity = "system:serviceaccount:openshift-monitoring:prometheus-k8s"

// metricsClientCA loads the client CA bundle mounted by the operator and keeps
// it synchronized with the file. Scrapes keep using the last valid bundle in
// memory while the file is missing or invalid.
func metricsClientCA(ctx context.Context, filename string) (dynamiccertificates.CAContentProvider, error) {
	ca, err := dynamiccertificates.NewDynamicCAContentFromFile("metrics-client-ca", filename)
	if err != nil {
		return nil, fmt.Errorf("failed to load metrics client CA bundle: %w", err)
	}
	go ca.Run(ctx, 1)
	return ca, nil
}

// authorizeMetrics verifies the scraper's certificate against the current CA
// bundle on every request, including requests on a connection kept across rotation.
func authorizeMetrics(clientCA dynamiccertificates.CAContentProvider) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.TLS == nil || len(r.TLS.PeerCertificates) == 0 {
				http.Error(w, "client certificate required", http.StatusUnauthorized)
				return
			}
			if _, err := verifyWithClientCA(clientCA, r.TLS.PeerCertificates); err != nil {
				http.Error(w, "client certificate not trusted", http.StatusUnauthorized)
				return
			}
			if r.TLS.PeerCertificates[0].Subject.CommonName != metricsScraperIdentity {
				http.Error(w, "metrics access denied", http.StatusForbidden)
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}

// verifyWithClientCA verifies a client certificate chain, as presented on a
// connection, against the CA bundle the provider currently caches.
func verifyWithClientCA(clientCA dynamiccertificates.CAContentProvider, chain []*x509.Certificate) ([][]*x509.Certificate, error) {
	opts, ok := clientCA.VerifyOptions()
	if !ok {
		return nil, fmt.Errorf("no CA bundle content available")
	}
	// VerifyOptions returns the provider's current options by value; only the
	// intermediates are request-specific.
	opts.Intermediates = x509.NewCertPool()
	for _, cert := range chain[1:] {
		opts.Intermediates.AddCert(cert)
	}
	return chain[0].Verify(opts)
}

// denyAllMetrics rejects every scrape. It is used when TLS is enabled but no
// client CA bundle is configured: client certificates cannot be verified, so
// the endpoint fails closed instead of serving unauthenticated.
func denyAllMetrics(_ http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		http.Error(w, "metrics client CA unavailable", http.StatusUnauthorized)
	})
}
