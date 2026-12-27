// The portable build serves a fixed, read-only snapshot of the editor. It has
// no path from an HTTP request to os.Open, a shell, or the tray commands.
package main

import (
	"context"
	"embed"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net"
	"net/http"
	"path"
	"strconv"
	"strings"
	"sync"
	"time"
)

const appPort = 3000
const appURL = "http://localhost:3000/"

// tools/prepare.py creates this tree in a staging directory using a strict allowlist.
//
//go:embed all:public
var editor embed.FS

var fileTypes = map[string]string{
	".wasm": "application/wasm", ".mjs": "text/javascript", ".js": "text/javascript",
	".glsl": "text/plain", ".xmp": "application/rdf+xml", ".woff2": "font/woff2",
	".onnx": "application/octet-stream", ".icc": "application/vnd.iccprofile",
	".css": "text/css; charset=utf-8", ".html": "text/html; charset=utf-8",
	".svg": "image/svg+xml", ".png": "image/png", ".json": "application/json",
}

var editorHeaders = map[string]string{
	"Cross-Origin-Opener-Policy":   "same-origin",
	"Cross-Origin-Embedder-Policy": "require-corp",
	"Cross-Origin-Resource-Policy": "same-origin",
	"X-Content-Type-Options":       "nosniff",
	"Referrer-Policy":              "no-referrer",
	"X-Frame-Options":              "DENY",
	"Cache-Control":                "no-cache",
	"Content-Security-Policy":      "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; img-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; connect-src 'self' blob:; object-src 'none'; base-uri 'none'; form-action 'none'",
}

func editorHandler(port int) http.HandlerFunc {
	suffix := ":" + strconv.Itoa(port)
	return func(w http.ResponseWriter, r *http.Request) {
		for k, v := range editorHeaders {
			w.Header().Set(k, v)
		}
		switch strings.ToLower(r.Host) {
		case "localhost" + suffix, "127.0.0.1" + suffix, "[::1]" + suffix:
		default:
			http.Error(w, "Local origin required", http.StatusForbidden)
			return
		}
		if r.Method != "GET" && r.Method != "HEAD" {
			w.Header().Set("Allow", "GET, HEAD")
			http.Error(w, "Read-only", http.StatusMethodNotAllowed)
			return
		}
		name := strings.TrimPrefix(r.URL.Path, "/")
		if name == "" {
			name = "index.html"
		}
		// Only an explicit same-origin request from the editor can read the
		// coarse storage hint. No path, profile name or file is exposed.
		if name == "index.html" && r.Method == http.MethodHead &&
			r.Header.Get("Sec-Fetch-Site") == "same-origin" && r.Header.Get("X-AirFrames-Space") == "1" {
			if available, err := profileFreeBytes(); err == nil {
				w.Header().Set("X-AirFrames-Free-MiB", strconv.FormatUint(available/(16<<20)*16, 10))
				w.Header().Set("Cache-Control", "no-store")
			}
		}
		typ, allowed := fileTypes[path.Ext(name)]
		if !allowed || !fs.ValidPath(name) || strings.ContainsAny(name, "\\:\x00") {
			http.NotFound(w, r)
			return
		}
		f, err := editor.Open("public/" + name)
		if err != nil {
			http.NotFound(w, r)
			return
		}
		defer f.Close()
		file, ok := f.(io.ReadSeeker)
		if !ok {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", typ)
		http.ServeContent(w, r, path.Base(name), time.Time{}, file)
	}
}

// Bind both loopback addresses on one port before opening the browser.
type localHost struct {
	server   *http.Server
	port     int
	previous int
	wg       sync.WaitGroup
}

func startHost(port int, onError func(error)) (*localHost, error) {
	v4, err := net.Listen("tcp4", "127.0.0.1:"+strconv.Itoa(port))
	if err != nil {
		return nil, err
	}
	port = v4.Addr().(*net.TCPAddr).Port
	ls := []net.Listener{v4}
	v6, err := net.Listen("tcp6", "[::1]:"+strconv.Itoa(port))
	if err == nil {
		ls = append(ls, v6)
	} else if probe, e := net.Listen("tcp6", "[::1]:0"); e == nil {
		// If IPv6 is available but its localhost port is occupied, a
		// browser resolving ::1 first could open a different service.
		probe.Close()
		v4.Close()
		return nil, err
	}
	h := &localHost{port: port, server: &http.Server{
		Handler:           wrapHost(editorHandler(port), port),
		ReadHeaderTimeout: 8 * time.Second, IdleTimeout: 60 * time.Second,
		MaxHeaderBytes: 64 << 10,
	}}
	for _, listener := range ls {
		h.wg.Add(1)
		go func() {
			defer h.wg.Done()
			defer listener.Close()
			if err := h.server.Serve(listener); err != nil && !errors.Is(err, http.ErrServerClosed) {
				onError(fmt.Errorf("AirFrames: %w", err))
			}
		}()
	}
	return h, nil
}

func (h *localHost) stop() {
	if h == nil {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	if err := h.server.Shutdown(ctx); err != nil {
		_ = h.server.Close()
	}
	h.wg.Wait()
}

const quitText = "Дождитесь окончания импорта и экспорта. Убедитесь, что все изменения сохранены.\n\nЧтобы продолжить работу после выхода, снова запустите AirFrames."

func (h *localHost) aboutText() string {
	return appName + " " + appVersion + "\n" + h.URL() + "\n\nЛокальный редактор фотографий\n\nКаталог хранится в профиле браузера."
}
