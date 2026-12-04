package providersync

import (
	"net/http"
	"strings"
)

func (s *syncer) artifactClient(location string) *http.Client {
	client := http.DefaultClient
	if s.options.Client != nil {
		client = s.options.Client
	}
	clone := *client
	original := client.CheckRedirect
	clone.CheckRedirect = func(request *http.Request, via []*http.Request) error {
		if len(via) >= 10 {
			return ErrFetchFailed
		}
		if strings.HasPrefix(location, "https://") && request.URL.Scheme != "https" {
			return ErrFetchFailed
		}
		if request.URL.Scheme != "https" && (request.URL.Scheme != "http" || !loopbackHost(request.URL.Hostname())) {
			return ErrFetchFailed
		}
		if original != nil {
			return original(request, via)
		}
		return nil
	}
	return &clone
}

func loopbackHost(host string) bool {
	return host == "localhost" || host == "127.0.0.1" || host == "::1"
}
