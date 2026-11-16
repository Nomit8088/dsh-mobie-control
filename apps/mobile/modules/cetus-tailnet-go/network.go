package tailnet

import (
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/netip"
	"regexp"
	"strings"
	"sync"

	"tailscale.com/net/netmon"
)

// Network facts stay entirely in native code. A feed lease and monotonic revision
// prevent disposed Android callbacks from republishing an old default network.
var networkFeed = struct {
	sync.Mutex
	lease      int64
	revision   int64
	interfaces []netmon.Interface
	backends   map[*tsBackend]bool
}{backends: make(map[*tsBackend]bool)}

var interfaceName = regexp.MustCompile(`^[a-zA-Z0-9_.:-]{1,64}$`)

type networkDTO struct {
	Interfaces       []interfaceDTO `json:"interfaces"`
	DefaultInterface string         `json:"defaultInterface"`
	Gateway          string         `json:"gateway"`
}
type interfaceDTO struct {
	Name         string   `json:"name"`
	Index        int      `json:"index"`
	MTU          int      `json:"mtu"`
	Up           bool     `json:"up"`
	Loopback     bool     `json:"loopback"`
	PointToPoint bool     `json:"pointToPoint"`
	Multicast    bool     `json:"multicast"`
	Addresses    []string `json:"addresses"`
}

// BeginNetworkFeed retires the old process-wide Android interface feed. Call before
// Node.Start; the Android interface getter is installed during package init.
func BeginNetworkFeed() int64 {
	networkFeed.Lock()
	defer networkFeed.Unlock()
	networkFeed.lease++
	networkFeed.revision = 0
	publishNetworkLocked(nil, "", "")
	return networkFeed.lease
}

// UpdateNetworkJSON publishes a bounded Android-only snapshot, never a JS DTO.
// Stale or malformed updates fail without changing the current interface list.
func UpdateNetworkJSON(lease int64, revision int64, value string) error {
	interfaces, name, gateway, err := parseNetwork(value)
	if err != nil {
		return err
	}
	networkFeed.Lock()
	defer networkFeed.Unlock()
	if lease != networkFeed.lease || revision <= networkFeed.revision || revision <= 0 {
		return errors.New("network_feed_retired")
	}
	networkFeed.revision = revision
	publishNetworkLocked(interfaces, name, gateway)
	return nil
}

// EndNetworkFeed removes network facts only if this lease still owns the feed.
func EndNetworkFeed(lease int64) {
	networkFeed.Lock()
	defer networkFeed.Unlock()
	if lease != networkFeed.lease {
		return
	}
	networkFeed.lease++
	networkFeed.revision = 0
	publishNetworkLocked(nil, "", "")
}

func publishNetworkLocked(interfaces []netmon.Interface, name, gateway string) {
	networkFeed.interfaces = interfaces
	updateAndroidDefaultRoute(name, gateway)
	for b := range networkFeed.backends {
		b.server.Sys().NetMon.Get().InjectEvent()
	}
}

func androidInterfaces() ([]netmon.Interface, error) {
	networkFeed.Lock()
	defer networkFeed.Unlock()
	// Return independent objects because SDK callers retain the snapshot.
	out := make([]netmon.Interface, 0, len(networkFeed.interfaces))
	for _, iface := range networkFeed.interfaces {
		ni := *iface.Interface
		clone := netmon.Interface{Interface: &ni, AltAddrs: make([]net.Addr, 0, len(iface.AltAddrs))}
		for _, addr := range iface.AltAddrs {
			ip := addr.(*net.IPNet)
			clone.AltAddrs = append(clone.AltAddrs, &net.IPNet{IP: append(net.IP(nil), ip.IP...), Mask: append(net.IPMask(nil), ip.Mask...)})
		}
		out = append(out, clone)
	}
	return out, nil
}

func parseNetwork(value string) ([]netmon.Interface, string, string, error) {
	invalid := errors.New("invalid_network_snapshot")
	if len(value) > 65536 {
		return nil, "", "", invalid
	}
	var dto networkDTO
	decoder := json.NewDecoder(strings.NewReader(value))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&dto) != nil || decoder.Decode(new(any)) != io.EOF || dto.Interfaces == nil || len(dto.Interfaces) > 16 {
		return nil, "", "", invalid
	}
	seen := make(map[string]bool)
	indices := make(map[int]bool)
	out := make([]netmon.Interface, 0, len(dto.Interfaces))
	for _, item := range dto.Interfaces {
		if !interfaceName.MatchString(item.Name) || seen[item.Name] || item.Index < 1 || item.Index > 2147483647 || indices[item.Index] || item.MTU < 1 || item.MTU > 1048576 || len(item.Addresses) > 64 {
			return nil, "", "", invalid
		}
		seen[item.Name] = true
		indices[item.Index] = true
		flags := net.Flags(0)
		if item.Up {
			flags |= net.FlagUp | net.FlagRunning
		}
		if item.Loopback {
			flags |= net.FlagLoopback
		}
		if item.PointToPoint {
			flags |= net.FlagPointToPoint
		}
		if item.Multicast {
			flags |= net.FlagMulticast
		}
		iface := netmon.Interface{Interface: &net.Interface{Index: item.Index, MTU: item.MTU, Name: item.Name, Flags: flags}, AltAddrs: make([]net.Addr, 0, len(item.Addresses))}
		for _, address := range item.Addresses {
			prefix, err := netip.ParsePrefix(address)
			if err != nil || prefix.Addr().IsUnspecified() || prefix.Addr().IsMulticast() || prefix.Addr().Is4In6() {
				return nil, "", "", invalid
			}
			iface.AltAddrs = append(iface.AltAddrs, &net.IPNet{IP: net.IP(prefix.Addr().AsSlice()), Mask: net.CIDRMask(prefix.Bits(), prefix.Addr().BitLen())})
		}
		out = append(out, iface)
	}
	if dto.DefaultInterface != "" && !seen[dto.DefaultInterface] {
		return nil, "", "", invalid
	}
	if dto.Gateway != "" {
		ip, err := netip.ParseAddr(dto.Gateway)
		if err != nil || ip.Zone() != "" || ip.IsUnspecified() || ip.IsMulticast() || ip.IsLoopback() || dto.DefaultInterface == "" {
			return nil, "", "", invalid
		}
	}
	return out, dto.DefaultInterface, dto.Gateway, nil
}

func (b *tsBackend) attachNetworkMonitor() {
	networkFeed.Lock()
	defer networkFeed.Unlock()
	networkFeed.backends[b] = true
	b.server.Sys().NetMon.Get().InjectEvent()
}
func (b *tsBackend) detachNetworkMonitor() {
	networkFeed.Lock()
	defer networkFeed.Unlock()
	delete(networkFeed.backends, b)
}
