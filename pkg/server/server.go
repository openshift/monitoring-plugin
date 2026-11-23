package server

import (
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"net"
	"net/http"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/gorilla/handlers"
	"github.com/gorilla/mux"
	"github.com/prometheus/client_golang/prometheus"
	"github.com/prometheus/client_golang/prometheus/collectors"
	"github.com/prometheus/client_golang/prometheus/promhttp"
	"github.com/sirupsen/logrus"
	"gopkg.in/yaml.v2"
	v1 "k8s.io/api/core/v1"
	"k8s.io/apiserver/pkg/server/dynamiccertificates"
	"k8s.io/client-go/dynamic"
	"k8s.io/client-go/kubernetes/scheme"
	"k8s.io/client-go/rest"
	"k8s.io/client-go/tools/clientcmd"
	"k8s.io/client-go/tools/record"

	"github.com/openshift/monitoring-plugin/internal/managementrouter"
	"github.com/openshift/monitoring-plugin/pkg/k8s"
	"github.com/openshift/monitoring-plugin/pkg/management"
	"github.com/openshift/monitoring-plugin/pkg/management/metrics"
	"github.com/openshift/monitoring-plugin/pkg/monitoring"
	"github.com/openshift/monitoring-plugin/pkg/tracing/api"
	"github.com/openshift/monitoring-plugin/pkg/tracing/proxy"
)

var log = logrus.WithField("module", "server")

type Config struct {
	Port                int
	CertFile            string
	PrivateKeyFile      string
	ClientCAFile        string
	Features            map[Feature]bool
	StaticPath          string
	ConfigPath          string
	PluginConfigPath    string
	AlertmanagerUrl     string
	ThanosQuerierUrl    string
	TLSMinVersion       uint16
	TLSMaxVersion       uint16
	TLSCipherSuites     []uint16
	TLSCurvePreferences []tls.CurveID
}

func (c *Config) IsTLSEnabled() bool {
	return c.CertFile != "" && c.PrivateKeyFile != ""
}

type PluginServer struct {
	*http.Server
	Config *Config
	// startLeaderElection starts the alert-metrics leader elector; it is
	// called once the HTTP listener is bound, so a replica that cannot
	// serve never becomes leader. It is nil when alert management metrics
	// are disabled.
	startLeaderElection func()
	// waitForLeaderElection blocks until the alert-metrics leader elector
	// stops and attempts Lease release after server context cancellation.
	// It is nil when alert management metrics are disabled.
	waitForLeaderElection func()
	// httpDrained is closed once the shutdown drain attempt finished; the
	// alert-metrics Lease release waits for it. It is nil when alert
	// management metrics are disabled.
	httpDrained chan struct{}
	drainOnce   sync.Once
}

type PluginConfig struct {
	Logging *LoggingConfig `json:"logging,omitempty" yaml:"logging,omitempty"`
	Timeout time.Duration  `json:"timeout,omitempty" yaml:"timeout,omitempty"`
}

type Feature string

const (
	Logging               Feature = "logging"
	AcmAlerting           Feature = "acm-alerting"
	Alerting              Feature = "alerting"
	LegacyDashboards      Feature = "legacy-dashboards"
	Metrics               Feature = "metrics"
	Targets               Feature = "targets"
	Overview              Feature = "overview"
	PersesDashboards      Feature = "perses-dashboards"
	PersesUICustomization Feature = "perses-ui-customization"
	ClusterHealthAnalyzer Feature = "cluster-health-analyzer"
	AlertManagementAPI    Feature = "alert-management-api"
	Troubleshooting       Feature = "troubleshooting"
	Tracing               Feature = "tracing"
)

func (pluginConfig *PluginConfig) MarshalJSON() ([]byte, error) {
	type Alias PluginConfig
	return json.Marshal(&struct {
		Timeout float64 `json:"timeout,omitempty"`
		*Alias
	}{
		Timeout: pluginConfig.Timeout.Seconds(),
		Alias:   (*Alias)(pluginConfig),
	})
}

func CreateServer(ctx context.Context, cfg *Config) (*PluginServer, error) {
	// Closed once the HTTP server's shutdown drain attempt finished; the
	// alert-metrics leader election waits for it before releasing its Lease.
	httpDrained := make(chan struct{})
	httpServer, startLeaderElection, waitForLeaderElection, err := createHTTPServer(ctx, cfg, httpDrained)
	if err != nil {
		return nil, err
	}

	return &PluginServer{
		Config:                cfg,
		Server:                httpServer,
		startLeaderElection:   startLeaderElection,
		waitForLeaderElection: waitForLeaderElection,
		httpDrained:           httpDrained,
	}, nil
}

// HTTPDrainTimeout bounds the graceful drain of in-flight scrapes, both
// after a shutdown signal and after a terminal serving error.
const HTTPDrainTimeout = 10 * time.Second

func (s *PluginServer) StartHTTPServer() error {
	// Bind the listener before starting the leader election: a replica that
	// cannot bind its port must not acquire (or keep) the metrics Lease.
	listener, err := net.Listen("tcp", s.Addr)
	if err != nil {
		return err
	}
	// ServeTLS can fail before Serve takes ownership of the listener, so
	// this replica keeps ownership until serving ends. Serve closes the
	// listener itself; closing it again here is harmless.
	defer func() { _ = listener.Close() }()
	if s.startLeaderElection != nil {
		s.startLeaderElection()
	}
	var serveErr error
	if s.Config.IsTLSEnabled() {
		log.Infof("listening for https on %s", s.Addr)
		serveErr = s.ServeTLS(listener, s.Config.CertFile, s.Config.PrivateKeyFile)
	} else {
		log.Infof("listening for http on %s", s.Addr)
		serveErr = s.Serve(listener)
	}
	if serveErr != nil && !errors.Is(serveErr, http.ErrServerClosed) {
		// A terminal serving error aborts the caller, but not before the
		// in-flight scrapes get their bounded drain and the metrics Lease
		// is released: without this, the Lease would only expire while
		// this replica is already gone. The drain also unblocks the
		// elector's release wait.
		log.Errorf("serving failed: %v", serveErr)
		drainCtx, cancel := context.WithTimeout(context.Background(), HTTPDrainTimeout)
		defer cancel()
		if err := s.Shutdown(drainCtx); err != nil {
			log.Errorf("failed to drain after the serving error: %v", err)
		}
		s.WaitForLeaderElection()
	}
	return serveErr
}

// Shutdown gracefully stops the HTTP server. Once the drain attempt
// finished, it also unblocks the alert-metrics Lease release, so a newly
// elected replica cannot serve the same series while this one still drains
// in-flight scrapes. When the graceful drain fails, the remaining
// connections are closed before the Lease is released: after that, no
// in-flight scrape can still complete.
func (s *PluginServer) Shutdown(ctx context.Context) error {
	defer s.markHTTPDrained()
	if s.Server != nil {
		if err := s.Server.Shutdown(ctx); err != nil {
			_ = s.Close()
			return err
		}
	}
	return nil
}

// markHTTPDrained unblocks the alert-metrics Lease release. Safe to call
// more than once and when alert management metrics are disabled.
func (s *PluginServer) markHTTPDrained() {
	if s.httpDrained != nil {
		s.drainOnce.Do(func() { close(s.httpDrained) })
	}
}

// WaitForLeaderElection blocks until the alert-metrics leader elector has
// stopped and attempted Lease release after the server context is cancelled
// and the HTTP drain finished, or a timeout elapses. It returns immediately
// when alert management metrics are disabled. Call it after StartHTTPServer
// has returned during shutdown.
func (s *PluginServer) WaitForLeaderElection() {
	if s.waitForLeaderElection != nil {
		s.waitForLeaderElection()
	}
}

func createHTTPServer(ctx context.Context, cfg *Config, httpDrained <-chan struct{}) (*http.Server, func(), func(), error) {
	hasFeatures := false
	for _, enabled := range cfg.Features {
		if enabled {
			hasFeatures = true
			break
		}
	}
	if !hasFeatures {
		return nil, nil, nil, fmt.Errorf("cannot start server without any features selected")
	}

	acmMode := cfg.Features[AcmAlerting]
	alertManagementAPIMode := cfg.Features[AlertManagementAPI]
	tracingMode := cfg.Features[Tracing]
	acmLocationsLength := len(cfg.AlertmanagerUrl) + len(cfg.ThanosQuerierUrl)

	if acmLocationsLength > 0 && !acmMode {
		return nil, nil, nil, fmt.Errorf("alertmanager and thanos-querier cannot be set without the 'acm-alerting' feature flag")
	}
	if acmLocationsLength == 0 && acmMode {
		return nil, nil, nil, fmt.Errorf("alertmanager and thanos-querier must be set to use the 'acm-alerting' feature flag")
	}

	if cfg.Port == int(monitoring.AlertmanagerPort) || cfg.Port == int(monitoring.ThanosQuerierPort) {
		return nil, nil, nil, fmt.Errorf("cannot set default port to reserved port %d", cfg.Port)
	}

	if cfg.ClientCAFile != "" && !cfg.IsTLSEnabled() {
		return nil, nil, nil, fmt.Errorf("client CA file requires TLS to be enabled")
	}

	var k8sconfig *rest.Config
	var err error
	var k8sclient *dynamic.DynamicClient
	if acmMode || alertManagementAPIMode || tracingMode {
		k8sconfig, err = loadKubeConfig()
		if err != nil {
			return nil, nil, nil, fmt.Errorf("cannot load kubernetes config: %w", err)
		}

		k8sclient, err = dynamic.NewForConfig(k8sconfig)
		if err != nil {
			return nil, nil, nil, fmt.Errorf("error creating dynamicClient: %w", err)
		}
	} else {
		k8sclient = nil
	}

	// The Tempo proxy forwards user tokens, so its routes exist only with the tracing feature.
	var tracingClient *dynamic.DynamicClient
	if tracingMode {
		tracingClient = k8sclient
	}

	// Initialize management client if management API feature is enabled.
	// Use a bounded timeout so a slow/unreachable API server doesn't
	// hang the entire server startup indefinitely.
	var managementClient management.Client
	if alertManagementAPIMode {
		// The k8s client must receive the long-lived ctx so that its
		// informers keep running for the lifetime of the server.
		// Do NOT pass a timeout-scoped context here: informers that
		// are started with a cancelled context stop watching and the
		// relabeled-rules cache freezes.
		k8sClient, err := k8s.NewClient(ctx, k8sconfig)
		if err != nil {
			return nil, nil, nil, fmt.Errorf("failed to create k8s client for alert management API: %w", err)
		}

		const initTimeout = 30 * time.Second
		initCtx, initCancel := context.WithTimeout(ctx, initTimeout)
		defer initCancel()

		if err := k8sClient.TestConnection(initCtx); err != nil {
			return nil, nil, nil, fmt.Errorf("failed to connect to kubernetes cluster for alert management API: %w", err)
		}

		managementClient = management.New(ctx, k8sClient)
		log.Info("alert management API enabled")
	}

	// Without TLS (local development only), the /metrics endpoint has no
	// authn/authz. This will never be the case when the plugin is deployed for
	// OCP monitoring: the deploying operator always enables TLS.
	metricsAuthorizer := mux.MiddlewareFunc(func(next http.Handler) http.Handler { return next })
	var clientCA dynamiccertificates.CAContentProvider
	var clientCAWatcher *dynamiccertificates.DynamicFileCAContent
	if cfg.IsTLSEnabled() {
		if cfg.ClientCAFile != "" {
			provider, err := metricsClientCA(cfg.ClientCAFile)
			if err != nil {
				return nil, nil, nil, err
			}
			// Client certificates are verified against the provider at TLS
			// handshake time (see below); authorizeMetrics then checks the
			// scraper identity.
			clientCA = provider
			clientCAWatcher = provider
			metricsAuthorizer = authorizeMetrics
		} else {
			// Fail closed: without a client CA bundle, scrapes cannot be
			// authenticated.
			log.Warning("TLS is enabled but no client CA file is configured: /metrics will reject all scrapes")
			metricsAuthorizer = denyAllMetrics
		}
	}
	router, pluginConfig, startLeaderElection, waitForLeaderElection, err := setupRoutes(ctx, cfg, managementClient, tracingClient, k8sconfig, metricsAuthorizer, httpDrained)
	if err != nil {
		return nil, nil, nil, fmt.Errorf("failed to set up routes: %w", err)
	}

	tlsConfig := &tls.Config{}

	tlsEnabled := cfg.IsTLSEnabled()
	if tlsEnabled {
		baseTLSConfig, err := newBaseTLSConfig(cfg)
		if err != nil {
			return nil, nil, nil, err
		}
		tlsConfig = baseTLSConfig

		// Verify presented client certificates against the operator-managed
		// CA bundle at handshake time; /metrics additionally checks the
		// scraper identity. Connections without a certificate remain valid
		// for every other route. Without a client CA bundle, certificates
		// are only requested (and /metrics fails closed, see above).
		tlsConfig.ClientAuth = tls.RequestClientCert
		if clientCA != nil {
			tlsConfig.ClientAuth = tls.VerifyClientCertIfGiven
		}

		// Build and run the controller which reloads the certificate and key
		// files whenever they change.
		certKeyPair, err := dynamiccertificates.NewDynamicServingContentFromFiles("serving-cert", cfg.CertFile, cfg.PrivateKeyFile)
		if err != nil {
			// The constructor does the initial file read.
			certLoadLogger(err).Fatal("unable to create TLS controller")
		}

		if err := certKeyPair.RunOnce(ctx); err != nil {
			certLoadLogger(err).Fatal("failed to load serving certificate/key pair")
		}

		eventBroadcaster := record.NewBroadcaster()
		eventBroadcaster.StartLogging(func(format string, args ...interface{}) {
			log.Infof(format, args...)
		})

		ctrl := dynamiccertificates.NewDynamicServingCertificateController(
			tlsConfig,
			clientCA,
			certKeyPair,
			nil,
			record.NewEventRecorderAdapter(
				eventBroadcaster.NewRecorder(scheme.Scheme, v1.EventSource{Component: "monitoring-plugin"}),
			),
		)
		// Prime the serving configuration, including the client CA pool,
		// before the server starts accepting connections.
		if err := ctrl.RunOnce(); err != nil {
			return nil, nil, nil, fmt.Errorf("failed to initialize serving certificate controller: %w", err)
		}
		// Configure the server to use the cert/key pair for all client connections.
		tlsConfig.GetConfigForClient = ctrl.GetConfigForClient

		// Notify cert/key and client CA file changes to the controller.
		certKeyPair.AddListener(ctrl)
		if clientCA != nil {
			clientCA.AddListener(ctrl)
			// Start the CA bundle watcher only now, after the serving
			// controller registered as its listener: a file change observed
			// before the registration would not reach anyone.
			go clientCAWatcher.Run(ctx, 1)
		}

		// Start certificate controllers in background
		go ctrl.Run(1, ctx.Done())
		go certKeyPair.Run(ctx, 1)
	}

	timeout := 30 * time.Second
	if pluginConfig != nil {
		timeout = pluginConfig.Timeout
	}

	httpServer := &http.Server{
		Handler:      router,
		Addr:         fmt.Sprintf(":%d", cfg.Port),
		TLSConfig:    tlsConfig,
		ReadTimeout:  timeout,
		WriteTimeout: timeout,
	}

	if logrus.GetLevel() == logrus.TraceLevel {
		loggedRouter := handlers.LoggingHandler(log.Logger.Out, router)
		httpServer.Handler = loggedRouter
	}

	// Start proxy servers if in ACM mode
	if tlsEnabled && acmMode {
		startProxy(cfg, k8sclient, tlsConfig, timeout, monitoring.AlertManagerKind, monitoring.AlertmanagerPort)
		startProxy(cfg, k8sclient, tlsConfig, timeout, monitoring.ThanosQuerierKind, monitoring.ThanosQuerierPort)
	}

	return httpServer, startLeaderElection, waitForLeaderElection, nil
}

func setupRoutes(ctx context.Context, cfg *Config, managementClient management.Client, tracingClient *dynamic.DynamicClient, k8sconfig *rest.Config, metricsAuthorizer mux.MiddlewareFunc, httpDrained <-chan struct{}) (*mux.Router, *PluginConfig, func(), func(), error) {
	configHandlerFunc, pluginConfig := configHandler(cfg)

	router := mux.NewRouter()

	router.Path("/health").HandlerFunc(healthHandler())

	router.Path("/plugin-manifest.json").Handler(manifestHandler(cfg))

	router.Path("/features").HandlerFunc(featuresHandler(cfg))
	router.Path("/config").HandlerFunc(configHandlerFunc)

	var startLeaderElection, waitForLeaderElection func()
	registry := prometheus.NewRegistry()
	registry.MustRegister(collectors.NewGoCollector(), collectors.NewProcessCollector(collectors.ProcessCollectorOpts{}))
	if managementClient != nil {
		managementRouter := managementrouter.New(managementClient)
		router.PathPrefix("/api/v1/alerting").Handler(managementRouter)
		var err error
		startLeaderElection, waitForLeaderElection, err = metrics.Register(ctx, registry, managementClient, k8sconfig, httpDrained)
		if err != nil {
			return nil, nil, nil, nil, fmt.Errorf("failed to register alert management metrics: %w", err)
		}
	}
	if tracingClient != nil {
		router.Path("/api/v1/list-tempo-resources").HandlerFunc(api.ListTempoResourcesHandler(tracingClient))
		router.PathPrefix("/proxy/{namespace}/{name}/{tenant}").Handler(proxy.NewProxyHandler(tracingClient, cfg.CertFile, cfg.TLSMinVersion, cfg.TLSCipherSuites))
	}

	metricsHandler := promhttp.HandlerFor(registry, promhttp.HandlerOpts{})
	router.Path("/metrics").Handler(metricsAuthorizer(metricsHandler))

	router.PathPrefix("/").Handler(filesHandler(http.Dir(cfg.StaticPath)))

	return router, pluginConfig, startLeaderElection, waitForLeaderElection, nil
}

func setupProxyRoutes(cfg *Config, k8sclient *dynamic.DynamicClient, kind monitoring.KindType) *mux.Router {
	router := mux.NewRouter()
	var proxyUrl string
	switch kind {
	case monitoring.AlertManagerKind:
		proxyUrl = cfg.AlertmanagerUrl
	case monitoring.ThanosQuerierKind:
		proxyUrl = cfg.ThanosQuerierUrl
	}

	router.PathPrefix("/").Handler(monitoring.NewProxyHandler(
		k8sclient,
		cfg.CertFile,
		kind,
		proxyUrl,
	))

	return router
}

type headerPreservingWriter struct {
	http.ResponseWriter
	wroteHeader bool
}

func (w *headerPreservingWriter) WriteHeader(statusCode int) {
	if !w.wroteHeader {
		if w.Header().Get("Cache-Control") == "" {
			w.Header().Set("Cache-Control", "no-cache, no-store, must-revalidate")
		}
		if w.Header().Get("Expires") == "" {
			w.Header().Set("Expires", "0")
		}
		w.wroteHeader = true
	}
	w.ResponseWriter.WriteHeader(statusCode)
}

func filesHandler(root http.FileSystem) http.Handler {
	fileServer := http.FileServer(root)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// disable caching for plugin entry point
		if strings.HasPrefix(r.URL.Path, "/plugin-entry.js") {
			fileServer.ServeHTTP(&headerPreservingWriter{ResponseWriter: w}, r)
			return
		}
		fileServer.ServeHTTP(w, r)
	})
}

func healthHandler() http.HandlerFunc {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte("ok"))
	})
}

// certLoadLogger omits the error unless it is a PathError, whose cause is
// logged without the path; other errors may embed the file paths.
func certLoadLogger(err error) *logrus.Entry {
	var pathErr *fs.PathError
	if errors.As(err, &pathErr) {
		return log.WithError(pathErr.Err)
	}
	return log
}

func featuresHandler(cfg *Config) http.HandlerFunc {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		jsonFeatures, err := json.Marshal(cfg.Features)

		if err != nil {
			log.WithError(err).Error("cannot marshal features")
			http.Error(w, "cannot marshal features", http.StatusInternalServerError)
			return
		}

		w.Header().Set("Content-Type", "application/json")
		w.Write(jsonFeatures)
	})
}

func configHandler(cfg *Config) (http.HandlerFunc, *PluginConfig) {
	pluginConfData, err := os.ReadFile(cfg.PluginConfigPath)

	if err != nil {
		log.WithError(errors.Unwrap(err)).Warn("cannot read plugin config file, serving plugin with default configuration")

		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			w.Write([]byte("{}"))
		}), nil
	}

	var pluginConfig PluginConfig
	err = yaml.UnmarshalStrict(pluginConfData, &pluginConfig)

	if err != nil {
		log.WithError(err).Error("unable to unmarshall config data")
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			http.Error(w, "unable to unmarshall config data", http.StatusInternalServerError)
		}), nil
	}

	jsonPluginConfig, err := pluginConfig.MarshalJSON()

	if err != nil {
		log.WithError(err).Error("unable to marshal plugin config data")
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			http.Error(w, "unable to marshall config data", http.StatusInternalServerError)
		}), nil
	}

	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.Write(jsonPluginConfig)
	}), &pluginConfig
}

// loadKubeConfig returns a *rest.Config by preferring KUBECONFIG (useful for
// local development and CI) and falling back to in-cluster service-account config.
func loadKubeConfig() (*rest.Config, error) {
	if kubeconfig := os.Getenv("KUBECONFIG"); kubeconfig != "" {
		cfg, err := clientcmd.BuildConfigFromFlags("", kubeconfig)
		if err != nil {
			return nil, fmt.Errorf("cannot build config from KUBECONFIG: %w", err)
		}
		return cfg, nil
	}
	cfg, err := rest.InClusterConfig()
	if err != nil {
		return nil, fmt.Errorf("cannot get in-cluster config: %w", err)
	}
	return cfg, nil
}

func startProxy(cfg *Config, k8sclient *dynamic.DynamicClient, tlsConfig *tls.Config, timeout time.Duration, kind monitoring.KindType, port monitoring.ProxyPort) {
	proxyRouter := setupProxyRoutes(cfg, k8sclient, kind)
	proxyServer := &http.Server{
		Handler:      proxyRouter,
		Addr:         fmt.Sprintf(":%d", port),
		TLSConfig:    tlsConfig,
		ReadTimeout:  timeout,
		WriteTimeout: timeout,
	}
	log.Infof("%s proxy listening for https on %s", kind, proxyServer.Addr)

	go func() {
		panic(proxyServer.ListenAndServeTLS(cfg.CertFile, cfg.PrivateKeyFile))
	}()
}
