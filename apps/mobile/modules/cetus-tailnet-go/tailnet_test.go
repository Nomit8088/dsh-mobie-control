package tailnet

import (
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/netip"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"tailscale.com/ipn"
	"tailscale.com/ipn/ipnstate"
)

func TestTargetRestriction(t *testing.T) {
	for _, host := range []string{"100.64.0.1", "100.127.255.254", "fd7a:115c:a1e0::1", "host.tail123.ts.net", "HOST.TAIL123.TS.NET."} {
		if !allowedTarget(host) {
			t.Errorf("rejected %q", host)
		}
	}
	for _, host := range []string{"100.63.255.255", "100.128.0.1", "127.0.0.1", "192.168.1.1", "8.8.8.8", "::1", "fd7a:115c:a1e1::1", "fd7a:115c:a1e0::1%eth0", "ts.net", "badts.net", "x.ts.net.evil", "x..ts.net", "x/evil.ts.net", "-x.ts.net", "x.ts.net:443"} {
		if allowedTarget(host) {
			t.Errorf("allowed %q", host)
		}
	}
}
func proxyClient(t *testing.T, p *socksProxy) net.Conn {
	t.Helper()
	conn, err := net.DialTimeout("tcp", net.JoinHostPort("127.0.0.1", strconv.Itoa(p.port)), time.Second)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { conn.Close() })
	conn.SetDeadline(time.Now().Add(3 * time.Second))
	conn.Write([]byte{5, 1, 2})
	var response [2]byte
	if _, err = io.ReadFull(conn, response[:]); err != nil || response != [2]byte{5, 2} {
		t.Fatalf("greeting: %v %v", response, err)
	}
	auth := append([]byte{1, byte(len(p.username))}, []byte(p.username)...)
	auth = append(auth, byte(len(p.password)))
	auth = append(auth, []byte(p.password)...)
	conn.Write(auth)
	if _, err = io.ReadFull(conn, response[:]); err != nil || response != [2]byte{1, 0} {
		t.Fatalf("auth: %v %v", response, err)
	}
	return conn
}
func requestHost(conn net.Conn, host string) {
	request := append([]byte{5, 1, 0, 3, byte(len(host))}, []byte(host)...)
	var port [2]byte
	binary.BigEndian.PutUint16(port[:], 3780)
	conn.Write(append(request, port[:]...))
}
func TestProxyRejectsPublicAndUnauthenticated(t *testing.T) {
	calls := 0
	p, err := newSocksProxy(context.Background(), func(context.Context, string) (net.Conn, error) { calls++; return nil, errors.New("unexpected") })
	if err != nil {
		t.Fatal(err)
	}
	defer p.stop()
	conn := proxyClient(t, p)
	requestHost(conn, "example.com")
	var reply [10]byte
	if _, err = io.ReadFull(conn, reply[:]); err != nil || reply[1] != 2 {
		t.Fatalf("forbidden target reply: %v %v", reply, err)
	}
	conn2, err := net.Dial("tcp", p.listener.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	defer conn2.Close()
	conn2.SetDeadline(time.Now().Add(time.Second))
	conn2.Write([]byte{5, 1, 0})
	var auth [2]byte
	io.ReadFull(conn2, auth[:])
	if auth != [2]byte{5, 255} {
		t.Fatalf("accepted no-auth: %v", auth)
	}
	if calls != 0 {
		t.Fatal("public target reached dialer")
	}
}
func TestStopCancelsDialAndClosesBothSockets(t *testing.T) {
	t.Run("dial", func(t *testing.T) {
		entered := make(chan struct{})
		cancelled := make(chan struct{})
		p, err := newSocksProxy(context.Background(), func(ctx context.Context, _ string) (net.Conn, error) {
			close(entered)
			<-ctx.Done()
			close(cancelled)
			return nil, ctx.Err()
		})
		if err != nil {
			t.Fatal(err)
		}
		defer p.stop()
		conn := proxyClient(t, p)
		requestHost(conn, "100.100.1.1")
		select {
		case <-entered:
		case <-time.After(time.Second):
			t.Fatal("dial not entered")
		}
		p.stop()
		select {
		case <-cancelled:
		case <-time.After(time.Second):
			t.Fatal("dial not cancelled")
		}
		// Cancellation can race with a final SOCKS failure reply already queued
		// in TCP. Drain it and require EOF rather than mistaking buffered data
		// for a still-open accepted socket.
		buffered, err := io.ReadAll(conn)
		if timeout, ok := err.(net.Error); ok && timeout.Timeout() {
			t.Fatal("accepted socket survived stop")
		}
		if len(buffered) > 10 {
			t.Fatal("unexpected data after cancellation")
		}
	})
	t.Run("stream", func(t *testing.T) {
		server, peer := net.Pipe()
		defer peer.Close()
		p, err := newSocksProxy(context.Background(), func(context.Context, string) (net.Conn, error) { return server, nil })
		if err != nil {
			t.Fatal(err)
		}
		defer p.stop()
		conn := proxyClient(t, p)
		requestHost(conn, "100.100.1.1")
		var response [10]byte
		if _, err := io.ReadFull(conn, response[:]); err != nil || response[1] != 0 {
			t.Fatalf("connect failed %v %v", response, err)
		}
		p.stop()
		peer.SetReadDeadline(time.Now().Add(time.Second))
		var b [1]byte
		if _, err := peer.Read(b[:]); err == nil {
			t.Fatal("outbound socket survived stop")
		}
		if _, err := conn.Read(b[:]); err == nil {
			t.Fatal("accepted socket survived stop")
		}
	})
}

type fakeBackend struct {
	mu            sync.Mutex
	value         ipnstate.Status
	statusWait    <-chan struct{}
	statusEntered chan struct{}
	started       chan struct{}
	releaseStart  <-chan struct{}
	probe         func(context.Context, netip.Addr) (*ipnstate.PingResult, error)
}

func (f *fakeBackend) start() error {
	if f.started != nil {
		close(f.started)
	}
	if f.releaseStart != nil {
		<-f.releaseStart
	}
	return nil
}
func (f *fakeBackend) status(ctx context.Context) (*ipnstate.Status, error) {
	if f.statusEntered != nil {
		close(f.statusEntered)
	}
	if f.statusWait != nil {
		<-f.statusWait
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	copy := f.value
	return &copy, nil
}
func (f *fakeBackend) login(context.Context) error  { return nil }
func (f *fakeBackend) logout(context.Context) error { return nil }
func (f *fakeBackend) watch(ctx context.Context, _ func(*ipn.Notify)) error {
	<-ctx.Done()
	return ctx.Err()
}
func (f *fakeBackend) dial(context.Context, string) (net.Conn, error) {
	return nil, errors.New("offline")
}
func (f *fakeBackend) ping(ctx context.Context, ip netip.Addr) (*ipnstate.PingResult, error) {
	return f.probe(ctx, ip)
}
func (f *fakeBackend) close() error { return nil }
func fakeNode(t *testing.T, f *fakeBackend) *Node {
	t.Helper()
	n, err := NewNode(t.TempDir(), "cetus-test")
	if err != nil {
		t.Fatal(err)
	}
	n.factory = func(string, string, string) backend { return f }
	t.Cleanup(func() { n.Stop() })
	return n
}
func snapshot(t *testing.T, n *Node) map[string]any {
	t.Helper()
	value, err := n.SnapshotJSON()
	if err != nil {
		t.Fatal(err)
	}
	var out map[string]any
	if err := json.Unmarshal([]byte(value), &out); err != nil {
		t.Fatal(err)
	}
	return out
}
func TestSnapshotUsesRealStateAndNeverLeaksIdentity(t *testing.T) {
	f := &fakeBackend{value: ipnstate.Status{BackendState: "NeedsLogin", AuthURL: "https://login.tailscale.com/a/secret", TailscaleIPs: []netip.Addr{netip.MustParseAddr("100.100.1.1")}}}
	n := fakeNode(t, f)
	if err := n.Start(); err != nil {
		t.Fatal(err)
	}
	if got := snapshot(t, n); got["state"] != "needs_login" || got["online"] != false || got["authUrl"] != nil {
		t.Fatalf("unexpected pre-login snapshot %v", got)
	}
	if err := n.Login(); err != nil {
		t.Fatal(err)
	}
	if got := snapshot(t, n); got["state"] != "needs_login" || got["online"] != false || got["backendState"] != "NeedsLogin" || got["authUrl"] == nil || len(got) != 4 {
		t.Fatalf("snapshot did not whitelist auth %v", got)
	}
	f.mu.Lock()
	f.value.BackendState = "Running"
	f.mu.Unlock()
	if got := snapshot(t, n); got["state"] != "running" || got["online"] != false || got["backendState"] != "Running" || got["authUrl"] != nil || len(got) != 3 {
		t.Fatalf("running must clear URL %v", got)
	}
	n.mu.Lock()
	old := n.active
	n.mu.Unlock()
	n.Stop()
	state := ipn.Running
	n.applyNotify(old, &ipn.Notify{State: &state})
	if got := snapshot(t, n); got["state"] != "stopped" || got["online"] != false || len(got) != 2 {
		t.Fatalf("late callback resurrected node %v", got)
	}
}
func TestStopDuringStartAndStatus(t *testing.T) {
	t.Run("start", func(t *testing.T) {
		release := make(chan struct{})
		f := &fakeBackend{started: make(chan struct{}), releaseStart: release}
		n := fakeNode(t, f)
		started := make(chan error, 1)
		go func() { started <- n.Start() }()
		<-f.started
		if got := snapshot(t, n); got["state"] != "starting" {
			t.Fatalf("start state %v", got)
		}
		stopped := make(chan struct{})
		go func() { n.Stop(); close(stopped) }()
		n.mu.Lock()
		r := n.active
		n.mu.Unlock()
		select {
		case <-r.ctx.Done():
		case <-time.After(time.Second):
			t.Fatal("stop failed to cancel initialization")
		}
		close(release)
		if err := <-started; err == nil {
			t.Fatal("cancelled start succeeded")
		}
		<-stopped
		if n.Port() != 0 {
			t.Fatal("cancelled start exposed proxy")
		}
	})
	t.Run("status", func(t *testing.T) {
		release := make(chan struct{})
		f := &fakeBackend{statusWait: release, statusEntered: make(chan struct{}), value: ipnstate.Status{BackendState: "Running"}}
		n := fakeNode(t, f)
		if err := n.Start(); err != nil {
			t.Fatal(err)
		}
		done := make(chan string)
		go func() { value, _ := n.SnapshotJSON(); done <- value }()
		<-f.statusEntered
		n.Stop()
		close(release)
		if value := <-done; strings.Contains(value, "running") {
			t.Fatal("late status resurrected node")
		}
	})
}
func TestLogoutRemovesOnlyDedicatedNetworkState(t *testing.T) {
	f := &fakeBackend{}
	n := fakeNode(t, f)
	if err := os.MkdirAll(n.stateDir, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(n.stateDir, "tailscaled.state"), []byte("secret"), 0600); err != nil {
		t.Fatal(err)
	}
	keep := filepath.Join(filepath.Dir(n.stateDir), "pairing")
	os.WriteFile(keep, []byte("keep"), 0600)
	if err := n.Logout(); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(n.stateDir); !os.IsNotExist(err) {
		t.Fatal("network state survived logout")
	}
	if _, err := os.Stat(keep); err != nil {
		t.Fatal("logout removed unrelated state")
	}
}
func TestTailnetDialFailsClosed(t *testing.T) {
	calls := 0
	dial := func(context.Context, netip.AddrPort) (net.Conn, error) {
		calls++
		return nil, errors.New("netstack_peer_removed")
	}
	for _, address := range []string{"8.8.8.8:443", "127.0.0.1:3780", "[::1]:443"} {
		if _, err := dialTailnetTCP(context.Background(), netip.MustParseAddrPort(address), dial); err == nil {
			t.Fatal("forbidden destination reached netstack")
		}
	}
	if calls != 0 {
		t.Fatal("forbidden destinations were dialed")
	}
	if _, err := dialTailnetTCP(context.Background(), netip.MustParseAddrPort("100.100.1.1:3780"), dial); err == nil || err.Error() != "netstack_peer_removed" {
		t.Fatal("netstack error must be returned without fallback")
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := dialTailnetTCP(ctx, netip.MustParseAddrPort("100.100.1.1:3780"), dial); err == nil {
		t.Fatal("cancelled dial succeeded")
	}
	if calls != 1 {
		t.Fatal("cancelled dial reached netstack")
	}
}

func TestSafeAuthURL(t *testing.T) {
	for _, value := range []string{"http://login.tailscale.com/a", "https://evil.test/a", "https://user@login.tailscale.com/a", "https://login.tailscale.com:8443/a"} {
		if safeAuthURL(value) != "" {
			t.Errorf("accepted unsafe authURL")
		}
	}
}

func TestPlatformEnrollmentAndStateReuse(t *testing.T) {
	const host = "cetus-phone-01abcdef"
	const key = "tskey-auth-testfixture"
	f := &fakeBackend{value: ipnstate.Status{BackendState: "Running", Self: &ipnstate.PeerStatus{ID: "node-id", HostName: host, Online: true}}}
	n := fakeNode(t, f)
	var credentials []string
	var hostnames []string
	n.factory = func(dir, hostname, authKey string) backend {
		if dir != n.stateDir {
			t.Fatal("incorrect enrollment directory")
		}
		credentials = append(credentials, authKey)
		hostnames = append(hostnames, hostname)
		return f
	}
	if err := n.StartWithAuthKey(key, host); err != nil {
		t.Fatal(err)
	}
	got := snapshot(t, n)
	if got["tailscaleDeviceId"] != "node-id" || got["hostname"] != host || got["online"] != true || got["backendState"] != "Running" || len(got) != 5 {
		t.Fatalf("unexpected online status fields %v", got)
	}
	f.mu.Lock()
	f.value.Self.Online = false
	f.mu.Unlock()
	if off := snapshot(t, n); off["state"] != "running" || off["online"] != false || off["backendState"] != "Running" {
		t.Fatalf("expected running+offline snapshot %v", off)
	}
	if err := n.Stop(); err != nil {
		t.Fatal(err)
	}
	marker := filepath.Join(n.stateDir, "node-state-fixture")
	if err := os.WriteFile(marker, []byte("state"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := n.Start(); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(marker); err != nil {
		t.Fatal("restart lost persisted node")
	}
	if len(credentials) != 2 || credentials[0] != key || credentials[1] != "" || hostnames[1] != host {
		t.Fatal("unexpected credentials on restart")
	}
	// Restart tears down an active nodeRun while preserving stateDir and platform-hostname.
	n.mu.Lock()
	beforeRestart := n.active
	n.mu.Unlock()
	if err := n.Restart(); err != nil {
		t.Fatal(err)
	}
	n.mu.Lock()
	afterRestart := n.active
	n.mu.Unlock()
	if afterRestart == nil || afterRestart == beforeRestart || beforeRestart.ctx.Err() == nil {
		t.Fatal("Restart did not replace active run")
	}
	if _, err := os.Stat(marker); err != nil {
		t.Fatal("Restart lost persisted node")
	}
	if len(credentials) != 3 || credentials[2] != "" || hostnames[2] != host {
		t.Fatal("Restart did not reuse persisted identity/hostname")
	}
	// Start recreates a node stuck in error state even while ctx is non-cancelled.
	n.failRun(afterRestart, "watch_failed")
	if err := n.Start(); err != nil {
		t.Fatal(err)
	}
	n.mu.Lock()
	afterErrorRecover := n.active
	n.mu.Unlock()
	if afterErrorRecover == nil || afterErrorRecover == afterRestart {
		t.Fatal("Start did not recreate node from error state")
	}
	if err := n.StartWithAuthKey(key, host); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(marker); !os.IsNotExist(err) {
		t.Fatal("fresh enrollment reused stale state")
	}
	for _, name := range []string{"TS_AUTHKEY", "TS_AUTH_KEY"} {
		t.Run(name, func(t *testing.T) {
			t.Setenv(name, "fixture")
			if n.Start() == nil || n.StartWithAuthKey(key, host) == nil || n.Restart() == nil {
				t.Fatal("accepted ambient key")
			}
		})
	}
	if n.StartWithAuthKey("", host) == nil || n.StartWithAuthKey(key, "cetus-android") == nil {
		t.Fatal("accepted invalid enrollment")
	}
}
