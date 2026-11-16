package tailnet

import (
	"io"
	"log"
	"tailscale.com/net/netmon"
)

func init() {
	// The upstream Android setters log interface names and gateway addresses via
	// the standard Go logger. This Go runtime is dedicated to the private node;
	// suppress that logger before any SDK initialization or Android feed update.
	log.SetOutput(io.Discard)
	netmon.RegisterInterfaceGetter(androidInterfaces)
}

func preparePlatformRuntime(stateDir string) error { return preparePrivateRuntime(stateDir) }

func updateAndroidDefaultRoute(name, gateway string) {
	netmon.UpdateLastKnownDefaultRouteInterface(name)
	netmon.UpdateLastKnownDefaultGateway(gateway)
}
