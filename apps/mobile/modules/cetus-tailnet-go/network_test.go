package tailnet

import (
	"net"
	"strings"
	"testing"
)

const wifiSnapshot = `{"interfaces":[{"name":"wlan0","index":2,"mtu":1500,"up":true,"loopback":false,"pointToPoint":false,"multicast":true,"addresses":["192.168.1.8/24","2001:db8::8/64"]}],"defaultInterface":"wlan0","gateway":"192.168.1.1"}`
const lostSnapshot = `{"interfaces":[],"defaultInterface":"","gateway":""}`

func TestNetworkSnapshotPreservesHostBitsAndOwnsMemory(t *testing.T) {
	lease := BeginNetworkFeed()
	defer EndNetworkFeed(lease)
	if err := UpdateNetworkJSON(lease, 1, wifiSnapshot); err != nil {
		t.Fatal(err)
	}
	interfaces, _ := androidInterfaces()
	if len(interfaces) != 1 || interfaces[0].Name != "wlan0" || !interfaces[0].IsUp() {
		t.Fatal("missing active interface")
	}
	addresses, _ := interfaces[0].Addrs()
	if addresses[0].String() != "192.168.1.8/24" || addresses[1].String() != "2001:db8::8/64" {
		t.Fatal("interface address was masked or lost")
	}
	interfaces[0].Name = "changed"
	addresses[0].(*net.IPNet).IP[0] = 1
	again, _ := androidInterfaces()
	if again[0].Name != "wlan0" || again[0].AltAddrs[0].String() != "192.168.1.8/24" {
		t.Fatal("getter exposed mutable shared data")
	}
}

func TestNetworkFeedRetiresLeaseAndRevision(t *testing.T) {
	old := BeginNetworkFeed()
	if err := UpdateNetworkJSON(old, 1, wifiSnapshot); err != nil {
		t.Fatal(err)
	}
	current := BeginNetworkFeed()
	defer EndNetworkFeed(current)
	if err := UpdateNetworkJSON(old, 2, wifiSnapshot); err == nil {
		t.Fatal("old lease survived")
	}
	if err := UpdateNetworkJSON(current, 2, wifiSnapshot); err != nil {
		t.Fatal(err)
	}
	if err := UpdateNetworkJSON(current, 1, lostSnapshot); err == nil {
		t.Fatal("old revision survived")
	}
	EndNetworkFeed(old)
	interfaces, _ := androidInterfaces()
	if len(interfaces) != 1 {
		t.Fatal("old close cleared current feed")
	}
	if err := UpdateNetworkJSON(current, 3, lostSnapshot); err != nil {
		t.Fatal(err)
	}
	interfaces, _ = androidInterfaces()
	if len(interfaces) != 0 {
		t.Fatal("loss retained addresses")
	}
	EndNetworkFeed(current)
	if err := UpdateNetworkJSON(current, 4, wifiSnapshot); err == nil {
		t.Fatal("disposed callback survived")
	}
}

func TestInvalidNetworkSnapshotCannotReplaceCurrent(t *testing.T) {
	lease := BeginNetworkFeed()
	defer EndNetworkFeed(lease)
	if err := UpdateNetworkJSON(lease, 1, wifiSnapshot); err != nil {
		t.Fatal(err)
	}
	for _, value := range []string{
		`null`, `{}`, lostSnapshot + `{}`, strings.Replace(wifiSnapshot, `"mtu":1500`, `"mtu":0`, 1),
		strings.Replace(wifiSnapshot, `"index":2`, `"index":-1`, 1),
		strings.Replace(wifiSnapshot, `192.168.1.8/24`, `192.168.1.8/33`, 1),
		strings.Replace(wifiSnapshot, `192.168.1.8/24`, `fe80::1%wlan0/64`, 1),
		strings.Replace(wifiSnapshot, `"defaultInterface":"wlan0"`, `"defaultInterface":"rmnet0"`, 1),
		strings.Replace(wifiSnapshot, `192.168.1.1`, `bad-gateway`, 1),
		strings.Replace(wifiSnapshot, `"gateway":`, `"extra":true,"gateway":`, 1),
		strings.Repeat(" ", 65537),
	} {
		if err := UpdateNetworkJSON(lease, 2, value); err == nil || err.Error() != "invalid_network_snapshot" {
			t.Fatalf("invalid snapshot accepted or disclosed details: %v", err)
		}
	}
	// Invalid updates must neither replace data nor consume their revision.
	if err := UpdateNetworkJSON(lease, 2, lostSnapshot); err != nil {
		t.Fatal(err)
	}
}
