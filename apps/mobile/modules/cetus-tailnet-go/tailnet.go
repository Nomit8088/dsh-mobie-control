// Package tailnet exposes the process-local Cetus network node to gomobile.
// It never installs a VPN or exports tsnet's LocalAPI listener.
package tailnet

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net"
	"net/netip"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"

	"tailscale.com/client/local"
	"tailscale.com/envknob"
	"tailscale.com/ipn"
	"tailscale.com/ipn/ipnstate"
	"tailscale.com/logtail"
	"tailscale.com/tsnet"
)

const operationTimeout = 10 * time.Second

// Node owns a single process-local userspace node. Kotlin must share this object
// between foreground and headless consumers, and retire its OkHttp pools before
// Stop or Logout. stateDir must be a dedicated directory under noBackupFilesDir.
type Node struct {
	lifecycle     sync.Mutex
	mu            sync.Mutex
	stateDir      string
	personalID    string
	retired       bool     // protected by mu; a paused personal handle cannot claim a later run
	root          *os.Root // protected by lifecycle
	dirLock       *os.File
	stateIdentity os.FileInfo
	hostname      string
	active        *nodeRun
	generation    uint64
	snapshot      safeSnapshot
	factory       func(string, string, string) backend
}

type safeSnapshot struct {
	State        string `json:"state"`
	BackendState string `json:"backendState,omitempty"`
	Online       bool   `json:"online"`
	DeviceID     string `json:"tailscaleDeviceId,omitempty"`
	Hostname     string `json:"hostname,omitempty"`
	AuthURL      string `json:"authUrl,omitempty"`
	ErrorCode    string `json:"errorCode,omitempty"`
}

type backend interface {
	start() error
	status(context.Context) (*ipnstate.Status, error)
	login(context.Context) error
	logout(context.Context) error
	watch(context.Context, func(*ipn.Notify)) error
	dial(context.Context, string) (net.Conn, error)
	ping(context.Context, netip.Addr) (*ipnstate.PingResult, error)
	close() error
}

type nodeRun struct {
	id             int64
	ctx            context.Context
	cancel         context.CancelFunc
	backend        backend
	proxy          *socksProxy
	ready          bool                     // protected by Node.mu; LocalClient is initialized
	loginRequested bool                     // protected by Node.mu
	lastProbe      map[netip.Addr]time.Time // protected by Node.mu
	closeOnce      sync.Once
	closeErr       error
}

var validHostname = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9-]{0,61}[a-zA-Z0-9]$`)

// NewNode creates a dormant node. Construction performs no network operation.
// Network credentials live only in stateDir/tsnet; Logout removes that child.
func NewNode(stateDir string, hostname string) (*Node, error) {
	clean := filepath.Clean(stateDir)
	if !validRoot(clean) || !validHostname.MatchString(hostname) {
		return nil, errors.New("invalid_node_configuration")
	}
	// Android can alias the application data parent. Keep the original managed directory itself.
	if parent, err := filepath.EvalSymlinks(filepath.Dir(clean)); err == nil {
		clean = filepath.Join(parent, filepath.Base(clean))
		if !validRoot(clean) {
			return nil, errors.New("invalid_node_configuration")
		}
	}
	return &Node{stateDir: filepath.Join(clean, "tsnet"), hostname: hostname,
		snapshot: safeSnapshot{State: "stopped"}, factory: newTSBackend}, nil
}

// Start initializes the node and authenticated loopback proxy. It does not wait
// for enrollment, and only the backend's real state can become running.
func (n *Node) Start() error { return n.start("", "", false) }

// Restart tears down any active node run and restarts using persisted state.
func (n *Node) Restart() error { return n.start("", "", true) }

var enrollmentHostname = regexp.MustCompile(`^cetus-phone-[a-z0-9-]{7}[a-z0-9]$`)

// StartWithAuthKey creates a fresh identity only for an explicit platform enrollment.
// Subsequent Start calls use the persisted hostname and node credentials.
func (n *Node) StartWithAuthKey(authKey, hostname string) error {
	if n.personalID != "" || !strings.HasPrefix(authKey, "tskey-auth-") || len(authKey) <= len("tskey-auth-") || len(authKey) > 4096 || strings.ContainsAny(authKey, " \t\r\n") || !enrollmentHostname.MatchString(hostname) {
		return errors.New("invalid_platform_enrollment")
	}
	return n.start(authKey, hostname, true)
}

func (n *Node) start(authKey, hostname string, force bool) error {
	n.lifecycle.Lock()
	defer n.lifecycle.Unlock()
	if n.factory == nil || (n.personalID != "" && (authKey != "" || hostname != "")) {
		return errors.New("personal_enrollment_unavailable")
	}
	for _, key := range []string{"TS_AUTHKEY", "TS_AUTH_KEY", "TS_CLIENT_SECRET", "TS_CLIENT_ID", "TS_ID_TOKEN", "TS_AUDIENCE", "TS_CONTROL_URL"} {
		if os.Getenv(key) != "" {
			return errors.New("ambient_enrollment_configuration_forbidden")
		}
	}
	n.mu.Lock()
	if n.retired {
		n.mu.Unlock()
		return errors.New("node_retired")
	}
	old := n.active
	generation := n.generation
	if !force && authKey == "" && old != nil && old.ctx.Err() == nil && n.snapshot.State != "error" {
		n.mu.Unlock()
		return nil
	}
	n.mu.Unlock()
	if old != nil {
		if err := n.closeRun(old); err != nil {
			return err
		}
	}
	defer n.releaseIfIdle()
	if err := n.claimDirectory(); err != nil {
		return err
	}
	// tsnet ignores AuthKey if an identity already exists in its store.
	hostnamePath := filepath.Join("tsnet", "platform-hostname")
	if authKey != "" {
		if err := n.root.RemoveAll("tsnet"); err != nil {
			return errors.New("local_state_clear_failed")
		}
		n.stateIdentity = nil
		if err := n.ensureState(); err != nil {
			return errors.New("local_state_create_failed")
		}
		if err := n.root.WriteFile(hostnamePath, []byte(hostname), 0600); err != nil {
			return errors.New("hostname_save_failed")
		}
	} else if n.personalID != "" {
		hostname = n.hostname
	} else {
		hostname = n.hostname
		saved, err := n.root.ReadFile(hostnamePath)
		if err == nil && enrollmentHostname.Match(saved) {
			hostname = string(saved)
		} else if !os.IsNotExist(err) {
			return errors.New("hostname_restore_failed")
		}
	}
	if err := preparePlatformRuntime(n.stateDir); err != nil {
		return err
	}
	// tsnet creates a logtail logger even with discard callbacks. Disable it before
	// the first server starts, including buffering/uploading sensitive SDK logs.
	logtail.Disable()
	envknob.SetNoLogsNoSupport()
	ctx, cancel := context.WithCancel(context.Background())
	r := &nodeRun{id: runSequence.Add(1), ctx: ctx, cancel: cancel, backend: n.factory(n.stateDir, hostname, authKey)}
	n.mu.Lock()
	if n.generation != generation {
		n.mu.Unlock()
		cancel()
		return errors.New("node_stopped")
	}
	n.active = r
	n.snapshot = safeSnapshot{State: "starting"}
	n.mu.Unlock()
	if err := r.backend.start(); err != nil {
		n.failRun(r, "start_failed")
		n.closeRun(r)
		return errors.New("node_start_failed")
	}
	if ctx.Err() != nil {
		n.closeRun(r)
		return errors.New("node_stopped")
	}
	proxy, err := newSocksProxy(ctx, r.backend.dial)
	if err != nil {
		n.failRun(r, "proxy_failed")
		n.closeRun(r)
		return errors.New("proxy_start_failed")
	}
	n.mu.Lock()
	if n.active != r || ctx.Err() != nil {
		n.mu.Unlock()
		proxy.stop()
		n.closeRun(r)
		return errors.New("node_stopped")
	}
	r.proxy = proxy
	r.ready = true
	n.mu.Unlock()
	go func() {
		if err := r.backend.watch(ctx, func(update *ipn.Notify) { n.applyNotify(r, update) }); err != nil && ctx.Err() == nil {
			n.failRun(r, "watch_failed")
		}
	}()
	return nil
}

// Login requests an interactive URL; it never accepts a shared auth key.
func (n *Node) Login() error {
	if n.personalID != "" {
		return errors.New("personal_enrollment_unavailable")
	}
	if err := n.Start(); err != nil {
		return err
	}
	n.lifecycle.Lock()
	defer n.lifecycle.Unlock()
	n.mu.Lock()
	r := n.active
	if r == nil || r.ctx.Err() != nil {
		n.mu.Unlock()
		return errors.New("node_stopped")
	}
	r.loginRequested = true
	n.snapshot.AuthURL = ""
	n.snapshot.ErrorCode = ""
	n.mu.Unlock()
	ctx, cancel := context.WithTimeout(r.ctx, operationTimeout)
	defer cancel()
	if err := r.backend.login(ctx); err != nil {
		return errors.New("interactive_login_failed")
	}
	return nil
}

// SnapshotJSON returns only UI-safe state and an interactive login URL. Never log
// this JSON: authUrl is transient sensitive information for the login screen.
func (n *Node) SnapshotJSON() (string, error) {
	n.mu.Lock()
	r := n.active
	ready := r != nil && r.ready
	n.mu.Unlock()
	if ready && r.ctx.Err() == nil {
		ctx, cancel := context.WithTimeout(r.ctx, 3*time.Second)
		status, err := r.backend.status(ctx)
		cancel()
		n.mu.Lock()
		if n.active == r && r.ctx.Err() == nil {
			if err != nil {
				n.snapshot = safeSnapshot{State: "error", Online: false, ErrorCode: "status_failed"}
			} else {
				n.applyStatusLocked(r, status.BackendState, status.AuthURL)
				if n.snapshot.State == "running" && status.Self != nil {
					n.snapshot.Online = status.Self.Online
					n.snapshot.DeviceID = string(status.Self.ID)
					n.snapshot.Hostname = status.Self.HostName
				} else {
					n.snapshot.Online = false
				}
			}
		}
		n.mu.Unlock()
	}
	n.mu.Lock()
	snapshot := n.snapshot
	n.mu.Unlock()
	data, err := json.Marshal(snapshot)
	return string(data), err
}

// Stop immediately cancels dials and retires both sides of every proxy stream,
// then closes the SDK. Resume a personal node with a fresh handle for the same key reference.
func (n *Node) Stop() error {
	n.mu.Lock()
	n.retired = n.personalID != ""
	n.generation++
	r := n.active
	if r != nil {
		r.cancel()
	}
	n.snapshot = safeSnapshot{State: "stopped"}
	proxy := (*socksProxy)(nil)
	if r != nil {
		proxy = r.proxy
	}
	n.mu.Unlock()
	if proxy != nil {
		proxy.stop()
	}
	n.lifecycle.Lock()
	defer n.lifecycle.Unlock()
	defer n.releaseIfIdle()
	if r != nil {
		return n.closeRun(r)
	}
	return nil
}

// Logout retires transports, requests SDK logout, and erases the dedicated local
// network state. It does not delete business pairing or claim control-plane node
// removal. A failed remote logout still erases local credentials.
func (n *Node) Logout() error {
	n.mu.Lock()
	if n.personalID != "" {
		if n.retired || n.active == nil || !n.active.ready {
			n.mu.Unlock()
			return errors.New("node_retired")
		}
		n.retired = true
	}
	n.generation++
	r := n.active
	if r != nil {
		r.cancel()
	}
	n.snapshot = safeSnapshot{State: "stopped"}
	proxy := (*socksProxy)(nil)
	if r != nil {
		proxy = r.proxy
	}
	n.mu.Unlock()
	if proxy != nil {
		proxy.stop()
	}
	n.lifecycle.Lock()
	defer n.lifecycle.Unlock()
	defer n.releaseIfIdle()
	// Start may have won the lifecycle lock after the initial cancellation.
	n.mu.Lock()
	current := n.active
	n.mu.Unlock()
	if n.personalID != "" && current != r {
		return errors.New("node_retired")
	}
	if current != nil && current != r {
		current.cancel()
		if current.proxy != nil {
			current.proxy.stop()
		}
		r = current
	}
	if r != nil {
		if err := n.claimDirectory(); err != nil {
			n.closeRun(r)
			return err
		}
		ctx, cancel := context.WithTimeout(context.Background(), operationTimeout)
		_ = r.backend.logout(ctx)
		cancel()
		if err := n.closeRun(r); err != nil {
			return err
		}
	}
	if err := n.claimDirectory(); err != nil {
		return err
	}
	if err := n.root.RemoveAll("tsnet"); err != nil {
		return errors.New("local_state_clear_failed")
	}
	return nil
}

// Port is zero while stopped; credentials must remain entirely in native code.
func (n *Node) Port() int {
	n.mu.Lock()
	defer n.mu.Unlock()
	if n.active == nil || n.active.ctx.Err() != nil || n.active.proxy == nil {
		return 0
	}
	return n.active.proxy.port
}
func (n *Node) Username() string {
	n.mu.Lock()
	defer n.mu.Unlock()
	if n.active == nil || n.active.ctx.Err() != nil || n.active.proxy == nil {
		return ""
	}
	return n.active.proxy.username
}
func (n *Node) Password() string {
	n.mu.Lock()
	defer n.mu.Unlock()
	if n.active == nil || n.active.ctx.Err() != nil || n.active.proxy == nil {
		return ""
	}
	return n.active.proxy.password
}

func (n *Node) closeRun(r *nodeRun) error {
	r.closeOnce.Do(func() {
		r.cancel()
		if r.proxy != nil {
			r.proxy.stop()
		}
		r.closeErr = r.backend.close()
	})
	if r.closeErr != nil {
		// Keep the exclusive lease until process exit when SDK retirement is uncertain.
		return errors.New("node_close_failed")
	}
	n.mu.Lock()
	if n.active == r {
		n.active = nil
	}
	n.mu.Unlock()
	return nil
}
func (n *Node) failRun(r *nodeRun, code string) {
	n.mu.Lock()
	defer n.mu.Unlock()
	if n.active == r && r.ctx.Err() == nil {
		n.snapshot = safeSnapshot{State: "error", ErrorCode: code}
	}
}
func (n *Node) applyNotify(r *nodeRun, update *ipn.Notify) {
	n.mu.Lock()
	defer n.mu.Unlock()
	if n.active != r || r.ctx.Err() != nil {
		return
	}
	if update.State != nil {
		n.applyStatusLocked(r, update.State.String(), "")
	}
	if update.BrowseToURL != nil && r.loginRequested && n.snapshot.State != "running" {
		n.snapshot.AuthURL = safeAuthURL(*update.BrowseToURL)
	}
	if update.ErrMessage != nil {
		n.snapshot.ErrorCode = "backend_error"
	}
}
func (n *Node) applyStatusLocked(r *nodeRun, state, authURL string) {
	states := map[string]string{"Running": "running", "NeedsLogin": "needs_login", "NeedsMachineAuth": "needs_machine_auth", "Stopped": "stopped", "Starting": "starting", "NoState": "starting", "InUseOtherUser": "error"}
	mapped, ok := states[state]
	if !ok {
		mapped = "error"
		n.snapshot.BackendState = ""
	} else {
		n.snapshot.BackendState = state
	}
	if mapped != "running" {
		n.snapshot.Online = false
		n.snapshot.DeviceID = ""
		n.snapshot.Hostname = ""
	}
	n.snapshot.State = mapped
	n.snapshot.ErrorCode = ""
	if mapped == "running" || mapped == "stopped" || mapped == "needs_machine_auth" {
		n.snapshot.AuthURL = ""
	} else if r.loginRequested && authURL != "" {
		n.snapshot.AuthURL = safeAuthURL(authURL)
	}
}
func safeAuthURL(value string) string {
	u, err := url.Parse(value)
	if err != nil || u.Scheme != "https" || u.User != nil || u.Port() != "" || (u.Hostname() != "login.tailscale.com" && u.Hostname() != "tailscale.com") || len(value) > 4096 {
		return ""
	}
	return value
}
func randomCredential() (string, error) {
	var bytes [24]byte
	if _, err := rand.Read(bytes[:]); err != nil {
		return "", err
	}
	return hex.EncodeToString(bytes[:]), nil
}

type tsBackend struct {
	server *tsnet.Server
	client *local.Client
}

func newTSBackend(dir, hostname, authKey string) backend {
	discard := func(string, ...any) {}
	return &tsBackend{server: &tsnet.Server{Dir: dir, Hostname: hostname, AuthKey: authKey, UserLogf: discard, Logf: discard}}
}
func (b *tsBackend) start() error {
	// Start consumes AuthKey synchronously. Do not retain it on the long-lived server.
	defer func() { b.server.AuthKey = "" }()
	if err := b.server.Start(); err != nil {
		return err
	}
	client, err := b.server.LocalClient()
	b.client = client
	if err == nil {
		b.attachNetworkMonitor()
	}
	return err
}
func (b *tsBackend) status(ctx context.Context) (*ipnstate.Status, error) {
	return b.client.StatusWithoutPeers(ctx)
}
func (b *tsBackend) login(ctx context.Context) error { return b.client.StartLoginInteractive(ctx) }
func (b *tsBackend) logout(ctx context.Context) error {
	if b.client == nil {
		return nil
	}
	return b.client.Logout(ctx)
}
func (b *tsBackend) close() error {
	b.detachNetworkMonitor()
	return b.server.Close()
}
func (b *tsBackend) watch(ctx context.Context, apply func(*ipn.Notify)) error {
	watcher, err := b.client.WatchIPNBus(ctx, ipn.NotifyInitialState|ipn.NotifyNoPrivateKeys)
	if err != nil {
		return err
	}
	defer watcher.Close()
	for {
		update, err := watcher.Next()
		if err != nil {
			return err
		}
		apply(&update)
	}
}
func (b *tsBackend) dial(ctx context.Context, address string) (net.Conn, error) {
	host, port, err := net.SplitHostPort(address)
	if err != nil || !allowedTarget(host) {
		return nil, errors.New("target_forbidden")
	}
	status, err := b.client.StatusWithoutPeers(ctx)
	if err != nil || status.BackendState != "Running" {
		return nil, errors.New("node_not_running")
	}
	addr, err := netip.ParseAddr(host)
	if err != nil {
		// Resolve MagicDNS only through the authenticated SDK network map. Never let
		// a public DNS answer turn the dedicated tailnet proxy into a general proxy.
		status, err := b.client.Status(ctx)
		if err != nil {
			return nil, errors.New("target_unavailable")
		}
		found := false
		peers := make([]*ipnstate.PeerStatus, 0, len(status.Peer)+1)
		peers = append(peers, status.Self)
		for _, peer := range status.Peer {
			peers = append(peers, peer)
		}
		for _, peer := range peers {
			if peer == nil || !strings.EqualFold(strings.TrimSuffix(peer.DNSName, "."), strings.TrimSuffix(host, ".")) {
				continue
			}
			for _, ip := range peer.TailscaleIPs {
				if allowedIP(ip) {
					addr = ip
					found = true
					break
				}
			}
			if found {
				break
			}
		}
		if !found {
			return nil, errors.New("target_unavailable")
		}
	}
	destination, err := netip.ParseAddrPort(net.JoinHostPort(addr.String(), port))
	if err != nil {
		return nil, errors.New("target_forbidden")
	}
	// v1.104.7 Server.Dial can fall back to the system dialer when a peer
	// disappears. Call its exact netstack branch directly so even that race
	// stays inside the userspace network. Sys is version-sensitive: upgrading
	// Tailscale requires rebuilding and revalidating this adapter.
	return dialTailnetTCP(ctx, destination, b.server.Sys().Dialer.Get().NetstackDialTCP)
}

func dialTailnetTCP(ctx context.Context, destination netip.AddrPort, dial func(context.Context, netip.AddrPort) (net.Conn, error)) (net.Conn, error) {
	if !allowedIP(destination.Addr()) || destination.Port() == 0 || dial == nil {
		return nil, errors.New("target_forbidden")
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	return dial(ctx, destination)
}
