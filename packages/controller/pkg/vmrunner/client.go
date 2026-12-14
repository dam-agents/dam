package vmrunner

import (
	"bytes"
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"sync"
	"syscall"
	"time"
)

var ErrUnauthorized = errors.New("the VM runner refused the controller's token")

// UNIT_BOUNDARY_DESCRIPTION: a 404: the machine is not on the runner, or the runner's release does not serve the route at all, as a runner from before the pressure read does not.
var ErrNotServed = errors.New("404 Not Found")

// UNIT_BOUNDARY_DESCRIPTION: a 503: the runner is closing, as it does for a stop or a hand-off, and did not store the spec.
var ErrUnavailable = errors.New("503 Service Unavailable")

type Client struct {
	URL  string
	HTTP *http.Client

	mu     sync.Mutex
	token  string
	reload func(context.Context) (string, error)
}

// UNIT_BOUNDARY_DESCRIPTION: a runner that is merely busy may take seconds to answer — a put may probe the guest's agent, and a delete waits out the operation in flight — but one that is unreachable must fail fast, because the reconcile worker that calls it serves many owners' agents and would otherwise spend the whole request timeout on each attempt.
func NewClient(url, token, caPEM string) (*Client, error) {
	c := &Client{URL: url, token: token, HTTP: &http.Client{Timeout: 20 * time.Second}}
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.DialContext = (&net.Dialer{Timeout: 3 * time.Second}).DialContext
	if caPEM != "" {
		pool := x509.NewCertPool()
		if !pool.AppendCertsFromPEM([]byte(caPEM)) {
			return nil, fmt.Errorf("VM runner CA: no certificate in PEM")
		}
		transport.TLSClientConfig = &tls.Config{RootCAs: pool, MinVersion: tls.VersionTLS12}
	}
	c.HTTP.Transport = transport
	return c, nil
}

// UNIT_BOUNDARY_DESCRIPTION: where the client reads the token again when the runner refuses the one it holds — the runner re-reads its token file, so the two can briefly disagree after the Secret changes. A refused call reads it once and retries once; a second refusal, or a token that did not change, is ErrUnauthorized.
func (c *Client) WithTokenReload(reload func(context.Context) (string, error)) *Client {
	c.reload = reload
	return c
}

func (c *Client) Ensure(ctx context.Context, id string, spec MachineSpec) (MachineStatus, error) {
	return c.machine(ctx, c.HTTP, http.MethodPut, id, "", spec)
}

func (c *Client) Status(ctx context.Context, id string) (MachineStatus, error) {
	return c.machine(ctx, c.HTTP, http.MethodGet, id, "", nil)
}

// UNIT_BOUNDARY_DESCRIPTION: the long-poll a watcher makes: the runner answers once the machine's status version is no longer `since`, or once `wait` ends with no change. The call's deadline grows by the wait, so a read that sees no change still gets its answer.
func (c *Client) WaitStatus(ctx context.Context, id string, since uint64, wait time.Duration) (MachineStatus, error) {
	hc := *c.HTTP
	hc.Timeout += wait
	query := url.Values{
		"wait":  {strconv.FormatInt(max(int64(wait/time.Second), 1), 10)},
		"since": {strconv.FormatUint(since, 10)},
	}
	return c.machine(ctx, &hc, http.MethodGet, id, "?"+query.Encode(), nil)
}

// UNIT_BOUNDARY_DESCRIPTION: the runner's memory pressure, as a long-poll on its pressure version as WaitStatus is on a machine's.
func (c *Client) WaitPressure(ctx context.Context, since uint64, wait time.Duration) (RunnerPressure, error) {
	hc := *c.HTTP
	hc.Timeout += wait
	query := url.Values{
		"wait":  {strconv.FormatInt(max(int64(wait/time.Second), 1), 10)},
		"since": {strconv.FormatUint(since, 10)},
	}
	var pressure RunnerPressure
	raw, err := c.call(ctx, &hc, http.MethodGet, "/pressure?"+query.Encode(), nil)
	if err != nil {
		return pressure, fmt.Errorf("VM runner: pressure: %w", err)
	}
	return pressure, json.Unmarshal(raw, &pressure)
}
func (c *Client) Usage(ctx context.Context) (RunnerUsage, error) {
	var usage RunnerUsage
	raw, err := c.call(ctx, c.HTTP, http.MethodGet, "/usage", nil)
	if err != nil {
		return usage, fmt.Errorf("VM runner: usage: %w", err)
	}
	return usage, json.Unmarshal(raw, &usage)
}
func (c *Client) List(ctx context.Context) ([]string, error) {
	raw, err := c.call(ctx, c.HTTP, http.MethodGet, "/machines", nil)
	if err != nil {
		return nil, fmt.Errorf("VM runner: list: %w", err)
	}
	var ids []string
	return ids, json.Unmarshal(raw, &ids)
}

// UNIT_BOUNDARY_DESCRIPTION: whether this runner can reach the node's image cache service now. One connect on the runner's side, answered at once; the roll's gate asks it before it holds a changed pod back for a busy agent, since a runner without its cache boots only the trees its own machines already hold.
func (c *Client) ImageCache(ctx context.Context) (RunnerImageCache, error) {
	var cache RunnerImageCache
	raw, err := c.call(ctx, c.HTTP, http.MethodGet, "/image-cache", nil)
	if err != nil {
		return cache, fmt.Errorf("VM runner: image cache: %w", err)
	}
	return cache, json.Unmarshal(raw, &cache)
}

func (c *Client) Release(ctx context.Context) (RunnerRelease, error) {
	var release RunnerRelease
	raw, err := c.call(ctx, c.HTTP, http.MethodGet, "/release", nil)
	if err != nil {
		return release, fmt.Errorf("VM runner: release: %w", err)
	}
	return release, json.Unmarshal(raw, &release)
}

// UNIT_BOUNDARY_DESCRIPTION: names the release the pod's loader should hand the machines to, with the digests its release manifest is published under. The runner answers once it has written the name where the loader reads it; the hand-off itself follows within seconds, and Release reports it.
func (c *Client) NameRelease(ctx context.Context, release string, digests []string) error {
	body, err := json.Marshal(RunnerReleaseName{Release: release, Digests: digests})
	if err != nil {
		return err
	}
	if _, err := c.call(ctx, c.HTTP, http.MethodPost, "/release", body); err != nil {
		return fmt.Errorf("VM runner: name release: %w", err)
	}
	return nil
}

func (c *Client) Delete(ctx context.Context, id string) error {
	_, err := c.machine(ctx, c.HTTP, http.MethodDelete, id, "", nil)
	return err
}

// UNIT_BOUNDARY_DESCRIPTION: a status call whose answer carries no body is a truncated answer rather than a machine that is not ready, so it is unreachable: only a DELETE has nothing to say back. A body the runner stopped sending halfway is that same failure and reads the same way, whether it was close-delimited and ended before any status or declared a length it did not send, so a roll waits and a hand-off is not read as a refused ensure.
func (c *Client) machine(ctx context.Context, hc *http.Client, method, id, query string, body any) (MachineStatus, error) {
	var payload []byte
	if body != nil {
		var err error
		if payload, err = json.Marshal(body); err != nil {
			return MachineStatus{}, err
		}
	}
	raw, err := c.call(ctx, hc, method, "/machines/"+id+query, payload)
	if err != nil {
		return MachineStatus{}, fmt.Errorf("VM runner: %s %s: %w", method, id, err)
	}
	var st MachineStatus
	if len(bytes.TrimSpace(raw)) == 0 {
		if method == http.MethodDelete {
			return st, nil
		}
		return MachineStatus{}, fmt.Errorf("VM runner: %s %s: %w", method, id, &UnreachableError{cause: io.ErrUnexpectedEOF})
	}
	if err := json.Unmarshal(raw, &st); err != nil {
		return MachineStatus{}, fmt.Errorf("VM runner: decoding status: %w", err)
	}
	return st, nil
}

// UNIT_BOUNDARY_DESCRIPTION: an error body only ever becomes a message, and a proxy in front of the runner can answer with a page of any size, so no more of it is read.
const errorBodyMax = 4096

// UNIT_BOUNDARY_DESCRIPTION: one call, retried once with a re-read token if the runner refuses the one held. The body is kept as bytes so the retry sends it again.
func (c *Client) call(ctx context.Context, hc *http.Client, method, path string, body []byte) ([]byte, error) {
	for retried := false; ; retried = true {
		token := c.currentToken()
		req, err := http.NewRequestWithContext(ctx, method, c.URL+path, bytes.NewReader(body))
		if err != nil {
			return nil, err
		}
		req.Header.Set("Authorization", "Bearer "+token)
		if body != nil {
			req.Header.Set("Content-Type", "application/json")
		}
		resp, err := hc.Do(req)
		if err != nil {
			return nil, &UnreachableError{cause: err}
		}
		var body io.Reader = resp.Body
		if resp.StatusCode >= 300 {
			body = io.LimitReader(resp.Body, errorBodyMax)
		}
		raw, readErr := io.ReadAll(body)
		_ = resp.Body.Close()
		switch {
		case resp.StatusCode == http.StatusUnauthorized:
			if retried || !c.refreshToken(ctx, token) {
				return nil, ErrUnauthorized
			}
		case resp.StatusCode == http.StatusNotFound:
			return nil, fmt.Errorf("%w: %s", ErrNotServed, bytes.TrimSpace(raw))
		case resp.StatusCode == http.StatusServiceUnavailable:
			return nil, fmt.Errorf("%w: %s", ErrUnavailable, bytes.TrimSpace(raw))
		case resp.StatusCode >= 300:
			return nil, fmt.Errorf("%s: %s", resp.Status, bytes.TrimSpace(raw))
		default:
			if readErr != nil {
				return nil, &UnreachableError{cause: readErr}
			}
			return raw, nil
		}
	}
}

func (c *Client) currentToken() string {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.token
}

func (c *Client) refreshToken(ctx context.Context, refused string) bool {
	if c.reload == nil {
		return false
	}
	fresh, err := c.reload(ctx)
	if err != nil || fresh == "" || fresh == refused {
		return false
	}
	c.mu.Lock()
	c.token = fresh
	c.mu.Unlock()
	return true
}

// UNIT_BOUNDARY_DESCRIPTION: a runner that could not be reached at all. Its message reaches an Agent's status, which the owner reads, so it says what went wrong in words and never carries the dial error itself, which names the runner's in-cluster host and address. The dial error stays reachable through Unwrap for the controller's own log.
type UnreachableError struct {
	cause error
}

func (e *UnreachableError) Error() string {
	var dns *net.DNSError
	var certErr *tls.CertificateVerificationError
	var unknownAuthority x509.UnknownAuthorityError
	var netErr net.Error
	switch {
	case errors.As(e.cause, &dns):
		return "the VM runner could not be reached: its address does not resolve yet"
	case errors.Is(e.cause, syscall.ECONNREFUSED):
		return "the VM runner could not be reached: it refused the connection"
	case errors.As(e.cause, &certErr), errors.As(e.cause, &unknownAuthority):
		return "the VM runner could not be reached: its TLS certificate is not trusted yet"
	case errors.Is(e.cause, context.DeadlineExceeded), errors.As(e.cause, &netErr) && netErr.Timeout():
		return "the VM runner could not be reached: the connection timed out"
	case errors.Is(e.cause, context.Canceled):
		return "the VM runner could not be reached: the call was cancelled"
	default:
		return "the VM runner could not be reached"
	}
}

func (e *UnreachableError) Unwrap() error {
	return e.cause
}
