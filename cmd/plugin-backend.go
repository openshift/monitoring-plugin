package main

import (
	"context"
	"crypto/tls"
	"errors"
	"flag"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/sirupsen/logrus"

	server "github.com/openshift/monitoring-plugin/pkg/server"
)

// endpointPropagationDelay keeps the listeners accepting new connections
// after SIGTERM while Kubernetes removes the pod from the Service
// endpoints; kube-proxy, the routers and the console backend need a few
// seconds to catch up, and requests still routed to this pod during that
// window must not be refused.
const endpointPropagationDelay = 5 * time.Second

// shutdownGracePeriod bounds the HTTP server drain after SIGTERM. Together
// with endpointPropagationDelay it stays just under the deployment's
// termination grace period (30 seconds by default) so in-flight requests
// get most of the server's 30 seconds request timeout to finish before the
// kubelet sends SIGKILL. Requests running longer are cut off, including
// requests past a larger (or absent) configured plugin timeout; raise
// terminationGracePeriodSeconds in CMO/COO if a longer drain is needed.
const shutdownGracePeriod = 20 * time.Second

var (
	portArg             = flag.Int("port", 9443, "server port to listen on\nports 9444 and 9445 reserved for other use")
	certArg             = flag.String("cert", "", "cert file path to enable TLS (disabled by default)")
	clientCAFileArg     = flag.String("client-ca-file", "", "client CA bundle file for metrics certificate authentication (it requires TLS to be enabled)")
	keyArg              = flag.String("key", "", "private key file path to enable TLS (disabled by default)")
	featuresArg         = flag.String("features", "", "enabled features, comma separated.\noptions: ['logging', 'acm-alerting', 'alerting', 'alert-management-api', 'legacy-dashboards', 'metrics', 'targets', 'overview', 'perses-dashboards', 'cluster-health-analyzer', 'troubleshooting', 'agent-navigation', 'tracing']")
	staticPathArg       = flag.String("static-path", "/opt/app-root/web/dist", "static files path to serve frontend")
	configPathArg       = flag.String("config-path", "/opt/app-root/config", "config files path")
	pluginConfigArg     = flag.String("plugin-config-path", "/etc/plugin/config.yaml", "plugin yaml configuration")
	logLevelArg         = flag.String("log-level", logrus.InfoLevel.String(), "verbosity of logs\noptions: ['panic', 'fatal', 'error', 'warn', 'info', 'debug', 'trace']\n'trace' level logs every incoming request URI, including query strings; enable it only temporarily for debugging")
	alertmanagerUrlArg  = flag.String("alertmanager", "", "Alertmanager URL to proxy to for ACM mode")
	thanosQuerierUrlArg = flag.String("thanos-querier", "", "Thanos Querier URL to proxy to for ACM mode")
	tlsMinVersionArg    = flag.String("tls-min-version", "VersionTLS12", "minimum TLS version\noptions: ['VersionTLS10', 'VersionTLS11', 'VersionTLS12', 'VersionTLS13']")
	tlsMaxVersionArg    = flag.String("tls-max-version", "", "maximum TLS version\noptions: ['VersionTLS10', 'VersionTLS11', 'VersionTLS12', 'VersionTLS13']\n(default is the highest supported by Go)")
	tlsCipherSuitesArg  = flag.String("tls-cipher-suites", "", "comma-separated list of cipher suites for the server\nvalues are from tls package constants (https://golang.org/pkg/crypto/tls/#pkg-constants)")
	tlsCurvesArg        = flag.String("tls-curves", "", "comma-separated list of TLS curves for the server\nvalues are tls.CurveID names (https://pkg.go.dev/crypto/tls#CurveID) or OpenShift TLS group names")
	log                 = logrus.WithField("module", "main")
)

func main() {
	flag.Parse()

	port := mergeEnvValueInt("PORT", *portArg)
	cert := mergeEnvValue("CERT_FILE_PATH", *certArg)
	key := mergeEnvValue("PRIVATE_KEY_FILE_PATH", *keyArg)
	clientCAFile := mergeEnvValue("CLIENT_CA_FILE_PATH", *clientCAFileArg)
	features := mergeEnvValue("MONITORING_PLUGIN_FEATURES", *featuresArg)
	staticPath := mergeEnvValue("MONITORING_PLUGIN_STATIC_PATH", *staticPathArg)
	configPath := mergeEnvValue("MONITORING_PLUGIN_MANIFEST_CONFIG_PATH", *configPathArg)
	pluginConfigPath := mergeEnvValue("MONITORING_PLUGIN_CONFIG_PATH", *pluginConfigArg)
	logLevel := mergeEnvValue("MONITORING_PLUGIN_LOG_LEVEL", *logLevelArg)
	alertmanagerUrl := mergeEnvValue("MONITORING_PLUGIN_ALERTMANAGER", *alertmanagerUrlArg)
	thanosQuerierUrl := mergeEnvValue("MONITORING_PLUGIN_THANOS_QUERIER", *thanosQuerierUrlArg)
	tlsMinVersion := mergeEnvValue("TLS_MIN_VERSION", *tlsMinVersionArg)
	tlsMaxVersion := mergeEnvValue("TLS_MAX_VERSION", *tlsMaxVersionArg)
	tlsCipherSuites := mergeEnvValue("TLS_CIPHER_SUITES", *tlsCipherSuitesArg)
	tlsCurves := mergeEnvValue("TLS_CURVES", *tlsCurvesArg)

	featuresList := strings.Fields(strings.Join(strings.Split(strings.ToLower(features), ","), " "))

	featuresSet := make(map[server.Feature]bool)
	for _, s := range featuresList {
		featuresSet[server.Feature(s)] = true
	}

	logrusLevel, err := logrus.ParseLevel(logLevel)
	if err != nil {
		logrusLevel = logrus.ErrorLevel
		logrus.WithError(err).Warnf("Invalid log level. Defaulting to %q", logrusLevel.String())
	}
	logrus.SetLevel(logrusLevel)

	log.Infof("enabled features: %+q\n", featuresList)

	// Parse the TLS configuration.
	tlsMinVer := server.ParseTLSVersion(tlsMinVersion)
	log.Infof("Min TLS version: %q", tls.VersionName(tlsMinVer))
	tlsMaxVer := server.ParseTLSVersion(tlsMaxVersion)
	if tlsMaxVer != 0 {
		log.Infof("Max TLS version: %q", tls.VersionName(tlsMaxVer))
	}
	tlsCiphers, err := server.ParseCipherSuites(tlsCipherSuites)
	if err != nil {
		log.WithError(err).Fatal("Invalid TLS cipher suites configuration")
	}
	if len(tlsCiphers) > 0 {
		log.Infof("TLS ciphers: %q", server.CipherSuiteNames(tlsCiphers))
	}
	tlsCurvePrefs, err := server.ParseCurves(tlsCurves)
	if err != nil {
		log.WithError(err).Fatal("Invalid TLS curves configuration")
	}
	if len(tlsCurvePrefs) > 0 {
		log.Infof("TLS curves: %q", tlsCurvePrefs)
	}

	// Cancel the server context on SIGINT/SIGTERM to shut the HTTP server
	// down gracefully instead of letting the signal terminate the process.
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	// The server's background workers (k8s informers, cert reloaders, the
	// relabeled-rules worker) must outlive the signal: the listeners keep
	// serving through endpointPropagationDelay and the drain, and stopping
	// the informers then would serve alert-management reads from a frozen
	// cache. serverCtx is therefore a separate context, cancelled only
	// after the drain finishes. During startup it is tied to the signal
	// context via AfterFunc so a SIGTERM still aborts the informer cache
	// sync; the tie is detached once the server is up.
	serverCtx, cancelServer := context.WithCancel(context.Background())
	defer cancelServer()
	detach := context.AfterFunc(ctx, cancelServer)

	srv, err := server.CreateServer(serverCtx, &server.Config{
		Port:                port,
		CertFile:            cert,
		PrivateKeyFile:      key,
		ClientCAFile:        clientCAFile,
		Features:            featuresSet,
		StaticPath:          staticPath,
		ConfigPath:          configPath,
		PluginConfigPath:    pluginConfigPath,
		AlertmanagerUrl:     alertmanagerUrl,
		ThanosQuerierUrl:    thanosQuerierUrl,
		TLSMinVersion:       tlsMinVer,
		TLSMaxVersion:       tlsMaxVer,
		TLSCipherSuites:     tlsCiphers,
		TLSCurvePreferences: tlsCurvePrefs,
	})

	if err != nil {
		// A SIGTERM during startup cancels serverCtx through the
		// AfterFunc tie and fails the informer cache sync in
		// CreateServer; that is an orderly exit, not a crash.
		if ctx.Err() != nil {
			log.WithError(err).Info("received shutdown signal during startup, exiting")
			return
		}
		panic(err)
	}

	// The server is up: a SIGTERM no longer stops the workers directly,
	// the drain goroutine cancels serverCtx when the drain finishes.
	detach()

	// The goroutine drains in-flight requests when the context is cancelled;
	// StartHTTPServer returns as soon as Shutdown is called, so main has to
	// wait on shutdownDone for the drain to finish before exiting.
	shutdownDone := make(chan struct{})
	go func() {
		defer close(shutdownDone)

		<-ctx.Done()
		// Restore default signal handling so a second SIGINT/SIGTERM
		// terminates the process instead of waiting for the drain.
		stop()

		log.Info("received shutdown signal, draining in-flight requests")

		// Keep accepting connections while the endpoint removal
		// propagates to kube-proxy and routers; closing the listeners
		// right away refuses requests still being routed to this pod.
		time.Sleep(endpointPropagationDelay)

		start := time.Now()

		shutdownCtx, cancel := context.WithTimeout(context.Background(), shutdownGracePeriod)
		defer cancel()

		err := srv.Shutdown(shutdownCtx)
		// Stop the background workers only after the drain so
		// alert-management reads keep coming from live caches while
		// the listeners were still serving.
		cancelServer()
		if err != nil {
			log.WithError(err).Error("HTTP server shutdown did not complete, in-flight requests were dropped")
			os.Exit(1)
		}
		log.Infof("HTTP server shut down gracefully in %s", time.Since(start).Round(time.Millisecond))
	}()

	// http.ErrServerClosed is returned by StartHTTPServer once Shutdown has
	// been called; it is the expected exit path, not an error.
	if err = srv.StartHTTPServer(); err != nil && !errors.Is(err, http.ErrServerClosed) {
		panic(err)
	}

	<-shutdownDone
}

func mergeEnvValue(key string, arg string) string {
	if arg != "" {
		return arg
	}

	return os.Getenv(key)
}

func mergeEnvValueInt(key string, arg int) int {
	if arg != 0 {
		return arg
	}

	envValue := os.Getenv(key)

	i, err := strconv.Atoi(envValue)
	if err != nil {
		return 0
	}

	return i
}
