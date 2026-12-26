package tailnet

import (
	"context"
	"crypto/subtle"
	"encoding/binary"
	"errors"
	"io"
	"net"
	"net/netip"
	"strconv"
	"strings"
	"sync"
	"time"
)

var ipv4Tailnet = netip.MustParsePrefix("100.64.0.0/10")
var ipv6Tailnet = netip.MustParsePrefix("fd7a:115c:a1e0::/48")

func allowedIP(ip netip.Addr) bool {
	return ip.Zone() == "" && (ipv4Tailnet.Contains(ip.Unmap()) || ipv6Tailnet.Contains(ip))
}
func allowedTarget(host string) bool {
	if ip, err := netip.ParseAddr(host); err == nil {
		return allowedIP(ip)
	}
	host = strings.ToLower(strings.TrimSuffix(host, "."))
	if len(host) > 253 || !strings.HasSuffix(host, ".ts.net") {
		return false
	}
	for _, label := range strings.Split(host, ".") {
		if len(label) == 0 || len(label) > 63 || label[0] == '-' || label[len(label)-1] == '-' {
			return false
		}
		for _, c := range label {
			if (c < 'a' || c > 'z') && (c < '0' || c > '9') && c != '-' {
				return false
			}
		}
	}
	return true
}

type socksProxy struct {
	ctx         context.Context
	cancel      context.CancelFunc
	listener    net.Listener
	username    string
	password    string
	port        int
	dial        func(context.Context, string) (net.Conn, error)
	mu          sync.Mutex
	connections map[net.Conn]string // original destination for upstream streams, empty for local clients
	clients     int
	stopped     bool
	once        sync.Once
}

func newSocksProxy(parent context.Context, dial func(context.Context, string) (net.Conn, error)) (*socksProxy, error) {
	username, err := randomCredential()
	if err != nil {
		return nil, err
	}
	password, err := randomCredential()
	if err != nil {
		return nil, err
	}
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithCancel(parent)
	p := &socksProxy{ctx: ctx, cancel: cancel, listener: listener, username: username, password: password, port: listener.Addr().(*net.TCPAddr).Port, dial: dial, connections: make(map[net.Conn]string)}
	go p.accept()
	go func() { <-ctx.Done(); p.stop() }()
	return p, nil
}
func (p *socksProxy) accept() {
	for {
		conn, err := p.listener.Accept()
		if err != nil {
			return
		}
		p.mu.Lock()
		if p.stopped || p.clients >= 64 {
			p.mu.Unlock()
			conn.Close()
			continue
		}
		p.connections[conn] = ""
		p.clients++
		p.mu.Unlock()
		go func() {
			defer func() { p.remove(conn); conn.Close(); p.mu.Lock(); p.clients--; p.mu.Unlock() }()
			_ = p.serve(conn)
		}()
	}
}
func (p *socksProxy) track(conn net.Conn, destination string) bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.stopped {
		conn.Close()
		return false
	}
	p.connections[conn] = destination
	return true
}
func (p *socksProxy) remove(conn net.Conn) { p.mu.Lock(); delete(p.connections, conn); p.mu.Unlock() }
func (p *socksProxy) stop() {
	p.once.Do(func() {
		p.cancel()
		p.listener.Close()
		p.mu.Lock()
		p.stopped = true
		connections := make([]net.Conn, 0, len(p.connections))
		for conn := range p.connections {
			connections = append(connections, conn)
		}
		clear(p.connections)
		p.mu.Unlock()
		for _, conn := range connections {
			conn.Close()
		}
	})
}
func readByte(reader io.Reader) (byte, error) {
	var b [1]byte
	_, err := io.ReadFull(reader, b[:])
	return b[0], err
}
func (p *socksProxy) serve(conn net.Conn) error {
	conn.SetDeadline(time.Now().Add(10 * time.Second))
	var hello [2]byte
	if _, err := io.ReadFull(conn, hello[:]); err != nil {
		return err
	}
	if hello[0] != 5 || hello[1] == 0 {
		return errors.New("invalid_socks_greeting")
	}
	methods := make([]byte, int(hello[1]))
	if _, err := io.ReadFull(conn, methods); err != nil {
		return err
	}
	auth := false
	for _, m := range methods {
		if m == 2 {
			auth = true
		}
	}
	if !auth {
		conn.Write([]byte{5, 255})
		return errors.New("proxy_auth_required")
	}
	if _, err := conn.Write([]byte{5, 2}); err != nil {
		return err
	}
	version, err := readByte(conn)
	if err != nil || version != 1 {
		return errors.New("invalid_proxy_auth")
	}
	username, err := readSized(conn)
	if err != nil {
		return err
	}
	password, err := readSized(conn)
	if err != nil {
		return err
	}
	if subtle.ConstantTimeCompare(username, []byte(p.username)) != 1 || subtle.ConstantTimeCompare(password, []byte(p.password)) != 1 {
		conn.Write([]byte{1, 1})
		return errors.New("invalid_proxy_auth")
	}
	if _, err := conn.Write([]byte{1, 0}); err != nil {
		return err
	}
	var request [4]byte
	if _, err := io.ReadFull(conn, request[:]); err != nil {
		return err
	}
	if request[0] != 5 || request[1] != 1 || request[2] != 0 {
		reply(conn, 7)
		return errors.New("unsupported_proxy_command")
	}
	var host string
	switch request[3] {
	case 1:
		var bytes [4]byte
		if _, err := io.ReadFull(conn, bytes[:]); err != nil {
			return err
		}
		host = netip.AddrFrom4(bytes).String()
	case 4:
		var bytes [16]byte
		if _, err := io.ReadFull(conn, bytes[:]); err != nil {
			return err
		}
		host = netip.AddrFrom16(bytes).String()
	case 3:
		bytes, err := readSized(conn)
		if err != nil {
			return err
		}
		host = string(bytes)
	default:
		reply(conn, 8)
		return errors.New("unsupported_proxy_address")
	}
	var portBytes [2]byte
	if _, err := io.ReadFull(conn, portBytes[:]); err != nil {
		return err
	}
	port := binary.BigEndian.Uint16(portBytes[:])
	if !allowedTarget(host) || port == 0 {
		reply(conn, 2)
		return errors.New("target_forbidden")
	}
	ctx, cancel := context.WithTimeout(p.ctx, 20*time.Second)
	// Node Stop cancels an in-flight dial. The 20s bound also covers a client
	// disappearing before target establishment.
	destination := net.JoinHostPort(host, strconv.Itoa(int(port)))
	upstream, err := p.dial(ctx, destination)
	cancel()
	if err != nil {
		reply(conn, 4)
		return errors.New("target_unavailable")
	}
	if !p.track(upstream, destination) {
		return errors.New("proxy_stopped")
	}
	defer func() { p.remove(upstream); upstream.Close() }()
	if err := reply(conn, 0); err != nil {
		return err
	}
	conn.SetDeadline(time.Time{})
	done := make(chan struct{})
	go func() { io.Copy(upstream, conn); upstream.Close(); close(done) }()
	io.Copy(conn, upstream)
	conn.Close()
	upstream.Close()
	<-done
	return nil
}
func readSized(reader io.Reader) ([]byte, error) {
	size, err := readByte(reader)
	if err != nil {
		return nil, err
	}
	if size == 0 {
		return nil, errors.New("invalid_proxy_field")
	}
	value := make([]byte, int(size))
	_, err = io.ReadFull(reader, value)
	return value, err
}
func reply(writer io.Writer, code byte) error {
	_, err := writer.Write([]byte{5, code, 0, 1, 0, 0, 0, 0, 0, 0})
	return err
}
