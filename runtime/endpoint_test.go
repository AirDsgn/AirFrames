package main

import (
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"testing"
	"time"
)

// Simulate an existing service on each loopback family. Never touch the
// user's real config folder or catalog during tests.
func TestPortPreference(t *testing.T) {
	for _, family := range []string{"tcp4", "tcp6"} {
		t.Run(family, func(t *testing.T) {
			addr := "127.0.0.1:0"
			if family == "tcp6" {
				addr = "[::1]:0"
			}
			occupied, err := net.Listen(family, addr)
			if err != nil && family == "tcp6" {
				t.Skip("IPv6 unavailable")
			}
			if err != nil {
				t.Fatal(err)
			}
			defer occupied.Close()
			wanted := occupied.Addr().(*net.TCPAddr).Port
			pref := filepath.Join(t.TempDir(), "Новая папка", "port.txt")
			fail := func(err error) { t.Error(err) }
			h, err := startPreferred(pref, wanted, fail)
			if err != nil {
				t.Fatal(err)
			}
			defer h.stop()
			if h.port == wanted || h.launchURL() != fmt.Sprintf("http://localhost:%d/?previousPort=%d", h.port, wanted) {
				t.Fatal(h.launchURL())
			}
			client := &http.Client{Timeout: 10 * time.Second, Transport: &http.Transport{DisableKeepAlives: true}}
			res, err := client.Get(h.launchURL())
			if err != nil {
				t.Fatal(err)
			}
			_, err = io.Copy(io.Discard, res.Body)
			res.Body.Close()
			if err != nil || res.StatusCode != 200 {
				t.Fatal("wrong editor", err, res.Status)
			}
			h.stop()
			occupied.Close()
			again, err := startPreferred(pref, wanted, fail)
			if err != nil {
				t.Fatal(err)
			}
			defer again.stop()
			if again.port != h.port || again.URL() != again.launchURL() {
				t.Fatal("catalog origin did not persist")
			}
		})
	}
}
func TestMalformedPreference(t *testing.T) {
	filename := filepath.Join(t.TempDir(), "port.txt")
	for _, data := range []string{"", "0", "44", "70000", "../foo", "http://example.invalid/", "-17", "65500\n65502", "00000000000000000000012345"} {
		if err := os.WriteFile(filename, []byte(data), 0600); err != nil {
			t.Fatal(err)
		}
		if got := preferredPort(filename, appPort); got != appPort {
			t.Fatalf("accepted %q", data)
		}
	}
}
