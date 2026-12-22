package main

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

// A browser associates its storage with the host AND port. Prefer the
// last usable origin even after a port conflict has gone away.
const appName = "AirFrames"
const appVersion = "1.2.0"

func (h *localHost) URL() string {
	return fmt.Sprintf("http://localhost:%d/", h.port)
}

func (h *localHost) launchURL() string {
	if h.previous != 0 && h.previous != h.port {
		return h.URL() + "?previousPort=" + strconv.Itoa(h.previous)
	}
	return h.URL()
}

func portFile() (string, error) {
	root, err := os.UserConfigDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(root, appName, "port.txt"), nil
}

// The preference is a number, never a URL, a hostname or a command.
func preferredPort(path string, fallback int) int {
	file, err := os.Open(path)
	if err != nil {
		return fallback
	}
	defer file.Close()
	data, err := io.ReadAll(io.LimitReader(file, 17))
	if err != nil || len(data) > 16 {
		return fallback
	}
	value, err := strconv.Atoi(strings.TrimSpace(string(data)))
	if err == nil && (value == fallback || (value >= 10240 && value <= 65535)) {
		return value
	}
	return fallback
}

func savePort(path string, port int) error {
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	f, err := os.CreateTemp(dir, ".port-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	_, writeErr := fmt.Fprintln(f, port)
	if err = f.Close(); writeErr != nil {
		return writeErr
	}
	if err != nil {
		return err
	}
	return os.Rename(f.Name(), path)
}

func startDesktop(onError func(error)) (*localHost, error) {
	path, err := portFile()
	if err != nil {
		return nil, err
	}
	return startPreferred(path, appPort, onError)
}

func startPreferred(path string, standard int, onError func(error)) (*localHost, error) {
	first := preferredPort(path, standard)
	// Keep the bound listener throughout startHost. No check-then-bind race.
	h, err := startHost(first, onError)
	if err == nil {
		return h, nil
	}
	var op *net.OpError
	if !errors.As(err, &op) || op.Op != "listen" {
		return nil, err
	}
	for tries := 0; tries < 12; tries++ {
		h, err = startHost(0, onError)
		if err != nil {
			if !errors.As(err, &op) || op.Op != "listen" {
				return nil, err
			}
			continue
		}
		// Avoid low service ports and browser-blocked ports.
		if h.port < 10240 || h.port == first {
			h.stop()
			continue
		}
		h.previous = first
		if err = savePort(path, h.port); err != nil {
			h.stop()
			return nil, fmt.Errorf("не удалось сохранить адрес приложения в %s: %w", path, err)
		}
		return h, nil
	}
	return nil, fmt.Errorf("не удалось выбрать доступный локальный порт после конфликта на %d", first)
}

// The smoke check runs the shipped program on an isolated port, including
// the resource checks inside a macOS application bundle. No browser data is touched.
func selfTest() error {
	dir, err := os.MkdirTemp("", "desktop-check-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(dir)
	path := filepath.Join(dir, "port.txt")
	held, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		return err
	}
	defer held.Close()
	first := held.Addr().(*net.TCPAddr).Port
	faults := make(chan error, 2)
	h, err := startPreferred(path, first, func(e error) { faults <- e })
	if err != nil {
		return err
	}
	defer h.stop()
	if h.port == first || preferredPort(path, first) != h.port || h.launchURL() == h.URL() {
		return errors.New("alternate origin was not selected")
	}
	transport := &http.Transport{DisableKeepAlives: true}
	client := &http.Client{Timeout: 12 * time.Second, Transport: transport}
	defer client.CloseIdleConnections()
	resp, err := client.Get(h.launchURL())
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	page, err := io.ReadAll(resp.Body)
	if err != nil {
		return err
	}
	if resp.StatusCode != 200 || !bytes.Contains(page, []byte(appName)) || !strings.HasPrefix(resp.Header.Get("Content-Type"), "text/html") {
		return errors.New("embedded editor did not respond")
	}
	select {
	case err := <-faults:
		return err
	default:
		return nil
	}
}

// Used by local integration checks and by users who prefer no tray. No
// persisted desktop settings are changed in this mode.
func serveOnly() error {
	port := 0
	if len(os.Args) == 3 {
		p, err := strconv.Atoi(os.Args[2])
		if err != nil || p < 0 || p > 65535 {
			return errors.New("invalid loopback port")
		}
		port = p
	} else if len(os.Args) != 2 {
		return fmt.Errorf("usage: %s --serve [port]", appName)
	}
	faults := make(chan error, 2)
	h, err := startHost(port, func(e error) { faults <- e })
	if err != nil {
		return err
	}
	defer h.stop()
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt)
	defer stop()
	fmt.Println(h.URL())
	select {
	case e := <-faults:
		return e
	case <-ctx.Done():
		return nil
	}
}

var airBench func() bool

func commandLine() bool {
	if airBench != nil && airBench() {
		return true
	}
	if len(os.Args) < 2 {
		return false
	}
	var err error
	switch os.Args[1] {
	case "--check":
		err = selfTest()
		if err == nil {
			fmt.Println(appName, appVersion, "OK")
		}
	case "--serve":
		err = serveOnly()
	case "--version":
		fmt.Println(appName, appVersion)
	default:
		return false
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	return true
}
