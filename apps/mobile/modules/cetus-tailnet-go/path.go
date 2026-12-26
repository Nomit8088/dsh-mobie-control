package tailnet

import (
	"context"
	"encoding/json"
	"errors"
	"math"
	"net"
	"net/netip"
	"slices"
	"strconv"
	"time"

	"tailscale.com/ipn/ipnstate"
	"tailscale.com/tailcfg"
)

const unknownPath = `{"path":"unknown"}`

// Use the live netstack TCP peer. A fresh MagicDNS lookup could name a different node.
func (p *socksProxy) peerIP(destination string) netip.Addr {
	p.mu.Lock()
	defer p.mu.Unlock()
	var ip netip.Addr
	for conn, target := range p.connections {
		if target != destination {
			continue
		}
		remote, ok := conn.RemoteAddr().(*net.TCPAddr)
		if !ok || remote == nil {
			return netip.Addr{}
		}
		actual := remote.AddrPort().Addr().Unmap()
		if !allowedIP(actual) || (ip.IsValid() && ip != actual) {
			return netip.Addr{}
		}
		ip = actual
	}
	return ip
}

// ProbePathJSON returns only the observed discovery path and its round-trip time.
// The caller must supply the destination of an open, pinned business WebSocket.
func (n *Node) ProbePathJSON(host string, port int) string {
	if !allowedTarget(host) || port < 1 || port > 65535 {
		return unknownPath
	}
	destination := net.JoinHostPort(host, strconv.Itoa(port))
	n.mu.Lock()
	r := n.active
	if r == nil || !r.ready || r.ctx.Err() != nil || !n.snapshot.Online {
		n.mu.Unlock()
		return unknownPath
	}
	ip := r.proxy.peerIP(destination)
	now := time.Now()
	if !ip.IsValid() || now.Sub(r.lastProbe[ip]) < 5*time.Second {
		n.mu.Unlock()
		return unknownPath
	}
	if r.lastProbe == nil {
		r.lastProbe = make(map[netip.Addr]time.Time)
	}
	for peer, at := range r.lastProbe {
		if now.Sub(at) >= 5*time.Second {
			delete(r.lastProbe, peer)
		}
	}
	r.lastProbe[ip] = now
	n.mu.Unlock()

	ctx, cancel := context.WithTimeout(r.ctx, 3*time.Second)
	defer cancel()
	result, err := r.backend.ping(ctx, ip)
	n.mu.Lock()
	defer n.mu.Unlock()
	if err != nil || ctx.Err() != nil || n.active != r || !n.snapshot.Online || r.proxy.peerIP(destination) != ip {
		return unknownPath
	}
	return pathJSON(result, ip)
}

func (b *tsBackend) ping(ctx context.Context, ip netip.Addr) (*ipnstate.PingResult, error) {
	// Refuse subnet routes even when a node advertises a broader prefix.
	peer, err := b.client.WhoIs(ctx, ip.String())
	if err != nil || peer == nil || peer.Node == nil || !slices.Contains(peer.Node.Addresses, netip.PrefixFrom(ip, ip.BitLen())) {
		return nil, errors.New("peer_unavailable")
	}
	return b.client.Ping(ctx, ip, tailcfg.PingDisco)
}

func pathJSON(p *ipnstate.PingResult, ip netip.Addr) string {
	if p == nil || p.Err != "" || p.IsLocalIP || p.IP != ip.String() || !(p.LatencySeconds > 0 && p.LatencySeconds <= 3) {
		return unknownPath
	}
	var path string
	switch {
	case p.PeerRelay != "" && p.Endpoint == "" && p.DERPRegionID == 0:
		path = "peer-relay"
	case p.DERPRegionID > 0 && p.Endpoint == "" && p.PeerRelay == "":
		path = "derp"
	case p.Endpoint != "" && p.PeerRelay == "" && p.DERPRegionID == 0:
		path = "direct"
	default:
		return unknownPath
	}
	data, _ := json.Marshal(struct {
		Path      string `json:"path"`
		LatencyMs int    `json:"latencyMs"`
	}{path, int(math.Ceil(p.LatencySeconds * 1000))})
	return string(data)
}
