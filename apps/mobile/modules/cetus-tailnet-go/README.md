# Cetus userspace tailnet core

This module is the Android S1a native prototype. It embeds `tailscale.com/tsnet` in the Cetus process and exports the `tailnet` package through gomobile. It does not create a system VPN, require root, install an external phone client, or expose the SDK LocalAPI over TCP.

## Locked build

- Go `1.27.4`
- Tailscale `v1.104.7`
- `golang.org/x/mobile` `v0.0.0-20261011034528-197770444867`
- JDK 17, Android NDK `27.1.12297006`, minimum Android API 24
- ABIs: `arm64-v8a`, `x86_64`

From the repository root:

```powershell
pwsh -File tools/android-env/build-tailnet.ps1
```

The script uses repository-local caches under `.tmp/tailscale-build`, checks module sums, runs offline tests, builds the pinned binding tools without `gomobile init` or `@latest`, and produces the ignored `android/build/outputs/cetus-tailnet.aar`. It neither starts a node nor installs an APK. `-SkipTests` skips only the offline tests. Environment path parameters are available for another Windows machine.

[go.mod](go.mod) and [go.sum](go.sum) define the dependency graph. The AAR includes the upstream Go runtime and Tailscale dependencies; their licenses and notices must accompany a distributed product. Generating an AAR is not evidence of enrollment, bridge connectivity, Android lifecycle behavior, or Clash compatibility.

## Native contract

The generated Java package is requested as `dev.cetus.tailnet.tailnet` using `-javapkg=dev.cetus.tailnet` and Go package `tailnet`. Kotlin should create exactly one shared `Node` for foreground and Headless consumers:

```text
NewNode(stateDir string, hostname string) (*Node, error)
Node.Start() error
Node.Login() error
Node.SnapshotJSON() (string, error)
Node.Stop() error
Node.Logout() error
Node.Port() int
Node.Username() string
Node.Password() string
```

`stateDir` must be a dedicated absolute directory under Android `noBackupFilesDir`. The SDK owns its `tsnet` child. `Stop` keeps that child for restart; `Logout` attempts SDK logout, shuts down the node, and removes that child even when remote logout is unavailable. Local logout does not claim to delete the control-plane node or the separate Cetus business pairing.

`Start` initializes the SDK and a dedicated SOCKS5 listener on `127.0.0.1` with an ephemeral port and fresh random username/password. It does not wait for the node to become authorized. `Login` requests interactive browser authentication through the SDK LocalClient. No shared auth key is accepted, and ambient enrollment environment variables are rejected.

`SnapshotJSON` exposes only `state`, optional `authUrl`, and optional `errorCode`. States are `stopped`, `starting`, `needs_login`, `needs_machine_auth`, `running`, and `error`. Running is derived from SDK state, never a browser return. Transient login URLs are accepted only from the SDK and only over HTTPS to the default Tailscale login hosts. Never log snapshots containing an auth URL. SDK raw logs are discarded and logtail uploads are disabled before startup.

Proxy port and credentials belong exclusively in native memory; do not expose them to JavaScript or diagnostics. Before Stop/Logout, the Kotlin owner must retire generation-bound OkHttp clients, calls, and WebSockets. The Go side cancels pending dials, closes accepted and outbound streams, and fences late callbacks. Getters return zero/empty values after retirement.

## Android network observation

Android API 30 and newer denies the Go runtime's usual interface enumeration. The package installs `netmon.RegisterInterfaceGetter` at Android initialization, before the first `Node.Start`. The native `TailnetNetworkFeed(context).start()` must synchronously seed the current default `LinkProperties`, then observe default-network availability, link changes, and loss. `close()` unregisters that owner and clears its facts. It never creates a VPN, binds sockets to an underlying network, or calls socket protection to bypass another VPN.

The generated Java API is `Tailnet.beginNetworkFeed(): long`, `Tailnet.updateNetworkJSON(long lease, long revision, String snapshot): void` (throws `Exception`), and `Tailnet.endNetworkFeed(long lease): void`. These are native-only APIs. Interface names, indices, addresses, gateway, and the JSON snapshot must not enter JS state or diagnostics. Snapshots are bounded, validated, copied, and protected by feed lease plus monotonic revision. A disposed callback cannot overwrite a new owner. Android uses only its active default network; stacked links are a hidden Android API and are not accessed. Java `NetworkInterface` enriches known link facts without arbitrary netlink enumeration. When lookup is unavailable, current `LinkProperties` supplies the interface/address snapshot.

Each successful update refreshes the SDK's Android default-interface and gateway cache and injects a change into every active node's `Server.Sys().NetMon.Get()`. Backend close unregisters that monitor before SDK teardown. The Android Go standard logger is discarded at package initialization because upstream route setters otherwise print interface names and gateway addresses; raw SDK logs and logtail remain disabled. No real enrollment or handover has been validated by these offline checks.

## Restricted transport

The dedicated proxy supports authenticated SOCKS5 TCP CONNECT only. It rejects unauthenticated clients, UDP association, public/LAN targets, exit-node use, and general proxy traffic. Numeric addresses must be in `100.64.0.0/10` or `fd7a:115c:a1e0::/48`. Names must end in `.ts.net` and match an exact DNSName in the current SDK network map; the core selects only a tailnet address from that record and never falls back to public DNS. After checking actual SDK `Running` state, the core invokes `Server.Sys().Dialer.Get().NetstackDialTCP`, the exact userspace branch used by `tsnet.Dial`. The locked SDK's general `tsnet.Dial` can fall back to the OS when a peer disappears; using only its netstack branch prevents that race from bypassing the route boundary. `Server.Sys` is version-sensitive, so a Tailscale upgrade requires rebuilding and revalidating this adapter.

There are at most 64 accepted clients, bounded handshake/dial deadlines, and both accepted and outbound connections are tracked for Stop. The SOCKS listener carries raw TCP only: the existing Android OkHttp transport must still verify the bridge's pinned TLS key and retain Cetus binding authentication. Network enrollment is not business authorization.

## Offline tests

The Go tests use fake SDK backends and local sockets. They cover allowed target boundaries, rejection before dialing, mandatory proxy authentication, cancellation during a dial, retirement of both stream ends, actual-state snapshots, late status callbacks, stop during startup, safe login URL handling, local logout preserving unrelated state, Android interface snapshot parsing, preservation of assigned host bits, independent snapshot memory, rejected malformed updates, and stale feed lease/revision retirement. They never start or enroll a real tsnet node.
