package tailnet

import (
	"context"
	"io"
	"math"
	"net"
	"net/http"
	"net/netip"
	"strings"
	"testing"
	"time"

	"tailscale.com/client/local"
	"tailscale.com/ipn/ipnstate"
)

type fakePathAPI func(*http.Request) string

func (f fakePathAPI) RoundTrip(r *http.Request) (*http.Response, error) {
	return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(f(r)))}, nil
}

func TestLocalClientPingsOnlyTheExactPeer(t *testing.T) {
	ip := netip.MustParseAddr("100.64.1.7")
	address := "100.64.1.7/32"
	pings := 0
	api := fakePathAPI(func(r *http.Request) string {
		q := r.URL.Query()
		switch {
		case r.URL.Path == "/localapi/v0/whois" && q.Get("addr") == ip.String():
			return `{"Node":{"Addresses":["` + address + `"]}}`
		case r.URL.Path == "/localapi/v0/ping" && q.Get("ip") == ip.String() && q.Get("type") == "disco":
			pings++
			return `{"IP":"100.64.1.7","LatencySeconds":0.022,"PeerRelay":"[2001:db8::1]:1234:vni:9"}`
		default:
			t.Fatalf("unexpected SDK request: %v", r.URL)
			return ""
		}
	})
	b := tsBackend{client: &local.Client{Transport: api, OmitAuth: true}}
	result, err := b.ping(t.Context(), ip)
	if err != nil || pathJSON(result, ip) != `{"path":"peer-relay","latencyMs":22}` {
		t.Fatal("expected the SDK discovery reply", err)
	}
	for _, address = range []string{"100.64.0.0/10", "100.64.1.8/32"} {
		if _, err := b.ping(t.Context(), ip); err == nil || pings != 1 {
			t.Fatal("a routed prefix or different address must not be probed")
		}
	}
}

func TestDiscoveryPathIsMeasuredAndRedacted(t *testing.T) {
	ip := netip.MustParseAddr("100.64.1.7")
	for _, test := range []struct {
		result ipnstate.PingResult
		want   string
	}{
		{ipnstate.PingResult{Endpoint: "192.168.1.5:3000"}, `{"path":"direct","latencyMs":13}`},
		{ipnstate.PingResult{PeerRelay: "192.168.1.6:4000:vni:9"}, `{"path":"peer-relay","latencyMs":13}`},
		{ipnstate.PingResult{DERPRegionID: 1, DERPRegionCode: "private"}, `{"path":"derp","latencyMs":13}`},
		{ipnstate.PingResult{}, unknownPath},
		{ipnstate.PingResult{Endpoint: "192.168.1.5:3000", DERPRegionID: 1}, unknownPath},
		{ipnstate.PingResult{Endpoint: "192.168.1.5:3000", Err: "secret"}, unknownPath},
	} {
		test.result.IP, test.result.NodeName, test.result.LatencySeconds = ip.String(), "private.ts.net", 0.0125
		if got := pathJSON(&test.result, ip); got != test.want {
			t.Errorf("got %s, want %s", got, test.want)
		}
	}
	for _, latency := range []float64{0, -1, 3.1, math.NaN(), math.Inf(1)} {
		if pathJSON(&ipnstate.PingResult{IP: ip.String(), Endpoint: "192.168.1.5:3000", LatencySeconds: latency}, ip) != unknownPath {
			t.Fatal("invalid RTT accepted")
		}
	}
}

type testPeerConn struct {
	net.Conn
	ip net.IP
}

func (c *testPeerConn) RemoteAddr() net.Addr { return &net.TCPAddr{IP: c.ip, Port: 443} }

func TestProbeRequiresLiveUnambiguousStreamAndStopsWithNode(t *testing.T) {
	const host = "host.tail123.ts.net"
	f := &fakeBackend{value: ipnstate.Status{BackendState: "Running", Self: &ipnstate.PeerStatus{Online: true}}}
	n := fakeNode(t, f)
	if err := n.Start(); err != nil {
		t.Fatal(err)
	}
	snapshot(t, n)
	p := n.active.proxy
	add := func(ip string) net.Conn {
		local, remote := net.Pipe()
		t.Cleanup(func() { local.Close(); remote.Close() })
		stream := &testPeerConn{local, net.ParseIP(ip)}
		p.track(stream, host+":443")
		return stream
	}
	if n.ProbePathJSON(host, 443) != unknownPath {
		t.Fatal("node online without any connected peer")
	}
	add("100.64.1.7")
	other := add("100.64.1.8")
	if n.ProbePathJSON(host, 443) != unknownPath {
		t.Fatal("ambiguous MagicDNS resolution")
	}
	p.remove(other)
	if n.ProbePathJSON("100.64.1.7", 443) != unknownPath || n.ProbePathJSON(host, 8443) != unknownPath || n.ProbePathJSON("localhost", 443) != unknownPath {
		t.Fatal("probed a different destination")
	}
	calls := 0
	f.probe = func(ctx context.Context, ip netip.Addr) (*ipnstate.PingResult, error) {
		calls++
		deadline, limited := ctx.Deadline()
		if ip.String() != "100.64.1.7" || !limited || time.Until(deadline) > 3*time.Second {
			t.Fatal("wrong peer or unbounded ping")
		}
		return &ipnstate.PingResult{IP: ip.String(), DERPRegionID: 2, LatencySeconds: 0.025}, nil
	}
	if got := n.ProbePathJSON(host, 443); got != `{"path":"derp","latencyMs":25}` {
		t.Fatal(got)
	}
	if n.ProbePathJSON(host, 443) != unknownPath || calls != 1 {
		t.Fatal("probe bypassed cooldown")
	}
	n.active.lastProbe = nil
	entered := make(chan struct{})
	f.probe = func(ctx context.Context, ip netip.Addr) (*ipnstate.PingResult, error) {
		close(entered)
		<-ctx.Done()
		return &ipnstate.PingResult{IP: ip.String(), Endpoint: "192.168.1.7:1234", LatencySeconds: 0.01}, nil
	}
	done := make(chan string, 1)
	go func() { done <- n.ProbePathJSON(host, 443) }()
	select {
	case <-entered:
	case <-time.After(time.Second):
		t.Fatal("probe did not start")
	}
	n.Stop()
	select {
	case got := <-done:
		if got != unknownPath {
			t.Fatal("retired result published")
		}
	case <-time.After(time.Second):
		t.Fatal("stop did not cancel path probe")
	}
}
