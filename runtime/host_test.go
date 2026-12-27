package main

import (
	"bytes"
	"fmt"
	"io"
	"io/fs"
	"net"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"
)

func TestVolumeHintOnlyForTheLocalEditor(t *testing.T) {
	handler := editorHandler(appPort)
	for _, c := range []struct {
		method, site, request string
		want                  bool
	}{
		{"HEAD", "same-origin", "1", true},
		{"HEAD", "cross-site", "1", false},
		{"HEAD", "same-origin", "", false},
		{"GET", "same-origin", "1", false},
	} {
		r := httptest.NewRequest(c.method, appURL, nil)
		r.Header.Set("Sec-Fetch-Site", c.site)
		r.Header.Set("X-AirFrames-Space", c.request)
		w := httptest.NewRecorder()
		handler(w, r)
		value := w.Header().Get("X-AirFrames-Free-MiB")
		if (value != "") != c.want {
			t.Fatalf("unexpected storage hint for %+v", c)
		}
		if c.want {
			n, err := strconv.ParseUint(value, 10, 64)
			if err != nil || n%16 != 0 || w.Header().Get("Cache-Control") != "no-store" {
				t.Fatal("invalid volume hint")
			}
		}
	}
}

// Exercise the actual staged bundle, including the decoder, fonts and networks.
func TestEditorSnapshot(t *testing.T) {
	files := 0
	var total int
	handler := editorHandler(appPort)
	err := fs.WalkDir(editor, "public", func(name string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() {
			return nil
		}
		files++
		path := strings.TrimPrefix(name, "public/")
		r := httptest.NewRequest("GET", appURL+pathWithEscapes(path), nil)
		w := httptest.NewRecorder()
		handler(w, r)
		expected, err := editor.ReadFile(name)
		if err != nil {
			return err
		}
		if w.Code != 200 || !bytes.Equal(expected, w.Body.Bytes()) {
			t.Errorf("%s: wrong payload, HTTP %d", path, w.Code)
		}
		for k, v := range editorHeaders {
			if w.Header().Get(k) != v {
				t.Errorf("%s: wrong %s", path, k)
			}
		}
		total += len(expected)
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	if files < 1 {
		t.Fatal("empty editor")
	}
	t.Logf("%d assets, %d bytes", files, total)
}

func pathWithEscapes(s string) string { return strings.ReplaceAll(s, " ", "%20") }

func TestHTTPBoundary(t *testing.T) {
	handler := editorHandler(appPort)
	for _, c := range []struct {
		method, host, path, rangeHeader string
		code                            int
	}{
		{"GET", "localhost:3000", "/", "", 200},
		{"GET", "LOCALHOST:3000", "/", "", 200},
		{"HEAD", "localhost:3000", "/index.html", "", 200},
		{"GET", "[::1]:3000", "/wasm/libraw.wasm", "bytes=0-3", 206},
		{"GET", "127.0.0.1:3000", "/wasm/libraw.wasm", "bytes=99999999999-", 416},
		{"GET", "unrelated.invalid:3000", "/", "", 403},
		{"GET", "localhost:3333", "/", "", 403},
		{"GET", "localhost:3000", "/%2E%2E/index.html", "", 404},
		{"GET", "localhost:3000", "/src%5Cmain.js", "", 404},
		{"GET", "localhost:3000", "/tests/lab.html", "", 404},
		{"GET", "localhost:3000", "/server/serve.go", "", 404},
		{"GET", "localhost:3000", "/shutdown", "", 404},
		{"POST", "localhost:3000", "/shutdown", "", 405},
		{"PUT", "localhost:3000", "/index.html", "", 405},
		{"DELETE", "localhost:3000", "/", "", 405},
	} {
		w := httptest.NewRecorder()
		r := httptest.NewRequest(c.method, "http://"+c.host+c.path, nil)
		if c.rangeHeader != "" {
			r.Header.Set("Range", c.rangeHeader)
		}
		handler(w, r)
		if w.Code != c.code {
			t.Fatalf("%+v: got %d", c, w.Code)
		}
		if c.method == "HEAD" && w.Body.Len() != 0 {
			t.Fatal("non-empty HEAD response")
		}
		if c.code == 206 && (w.Body.String() != "\x00asm" || w.Header().Get("Content-Type") != "application/wasm") {
			t.Fatal("incorrect WASM range")
		}
	}
}

func TestStopRestartAndCollision(t *testing.T) {
	if appURL != fmt.Sprintf("http://localhost:%d/", appPort) || appPort != 3000 {
		t.Fatal("catalog origin changed")
	}
	fail := func(err error) { t.Error(err) }
	h, err := startHost(0, fail)
	if err != nil {
		t.Fatal(err)
	}
	defer h.stop()
	n := h.port
	if other, err := startHost(n, fail); err == nil {
		other.stop()
		t.Fatal("extra listener")
	}
	test := func() {
		client := &http.Client{Timeout: 5 * time.Second, Transport: &http.Transport{DisableKeepAlives: true}}
		r, err := client.Get("http://127.0.0.1:" + strconv.Itoa(n) + "/")
		if err != nil {
			t.Fatal(err)
		}
		data, err := io.ReadAll(r.Body)
		r.Body.Close()
		if err != nil || r.StatusCode != 200 || !bytes.Contains(data, []byte("AirFrames")) {
			t.Fatal("missing editor", err)
		}
	}
	test()
	h.stop()
	if conn, err := net.DialTimeout("tcp4", "127.0.0.1:"+strconv.Itoa(n), time.Second); err == nil {
		conn.Close()
		t.Fatal("listening after shutdown")
	}
	second, err := startHost(n, fail)
	if err != nil {
		t.Fatal(err)
	}
	defer second.stop()
	test()
}

func TestIPv6ConflictFreesIPv4(t *testing.T) {
	v6, err := net.Listen("tcp6", "[::1]:0")
	if err != nil {
		t.Skip("IPv6 disabled")
	}
	defer v6.Close()
	p := v6.Addr().(*net.TCPAddr).Port
	if h, err := startHost(p, func(e error) { t.Error(e) }); err == nil {
		h.stop()
		t.Fatal("failed to notice conflicting IPv6 listener")
	}
	v4, err := net.Listen("tcp4", "127.0.0.1:"+strconv.Itoa(p))
	if err != nil {
		t.Fatal(err)
	}
	v4.Close()
}
