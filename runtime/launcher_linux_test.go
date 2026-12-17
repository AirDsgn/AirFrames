package main

import (
	"bytes"
	"net"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestSocketCommands(t *testing.T) {
	dir, err := os.MkdirTemp("", "an-ipc-")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(dir)
	t.Setenv("XDG_RUNTIME_DIR", dir)
	root, err := sessionDir()
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(root, dir) {
		t.Fatal(root)
	}
	path := filepath.Join(root, "control")
	l, err := net.Listen("unix", path)
	if err != nil {
		t.Fatal(err)
	}
	a := session{events: make(chan string, 4), socket: l, done: make(chan struct{})}
	go a.control()
	defer func() { l.Close(); <-a.done }()
	if err = sendCommand(path, "noop"); err == nil {
		t.Error("unexpected IPC command accepted")
	}
	for _, cmd := range []string{"open", "stop"} {
		if err = sendCommand(path, cmd); err != nil {
			t.Fatal(err)
		}
		select {
		case received := <-a.events:
			if received != cmd {
				t.Errorf("%q instead of %q", received, cmd)
			}
		case <-time.After(time.Second):
			t.Fatal("message timeout")
		}
	}
}

func TestPerUserInstall(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "Папка для тестов 95% $отчёты")
	t.Setenv("XDG_DATA_HOME", dir)
	if err := userInstall(false); err != nil {
		t.Fatal(err)
	}
	if err := userInstall(false); err != nil {
		t.Fatal("upgrade", err)
	}
	launch := filepath.Join(dir, "applications/com.airframes.AirFrames.desktop")
	path := filepath.Join(dir, "com.airframes.desktop/AirFrames")
	icon := filepath.Join(dir, "icons/hicolor/scalable/apps/com.airframes.AirFrames.svg")
	if st, err := os.Stat(path); err != nil || st.Mode().Perm() != 0755 {
		t.Fatal("mode", err)
	}
	if data, err := os.ReadFile(icon); err != nil || !bytes.Equal(data, appMark) {
		t.Fatal("launcher icon")
	}
	if data, err := os.ReadFile(launch); err != nil || !bytes.Contains(data, []byte("Terminal=false")) || !bytes.Contains(data, []byte("95%%")) {
		t.Fatal("launcher", err)
	}
	extra := filepath.Join(filepath.Dir(path), "unrelated")
	if err := os.WriteFile(extra, []byte("keep"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := userInstall(true); err != nil {
		t.Fatal("uninstall", err)
	}
	for _, file := range []string{launch, path, icon} {
		if _, err := os.Stat(file); !os.IsNotExist(err) {
			t.Fatalf("file not removed %v", file)
		}
	}
	if _, err := os.Stat(extra); err != nil {
		t.Fatal("unrelated file was removed")
	}
	if _, err := desktopExec("/tmp/bad\nExec=bad"); err == nil {
		t.Fatal("line break in path")
	}
}
func TestMenu(t *testing.T) {
	s := session{events: make(chan string, 8)}
	m := dbusMenu{&s, []linuxMenuItem{{"Открыть AirFrames", "open"}, {}, {"Выйти", "quit"}}}
	_, data, e := m.GetLayout(0, -1, nil)
	if len(data.Children) != 3 || e != nil {
		t.Fatal(e)
	}
	m.Event(1, "clicked", data.Children[0], 0)
	m.Event(2, "clicked", data.Children[1], 0)
	m.Event(3, "clicked", data.Children[2], 0)
	if len(s.events) != 2 || <-s.events != "open" || <-s.events != "quit" {
		t.Fatal("tray commands")
	}
	images, err := iconFamily()
	if err != nil || len(images) != 5 {
		t.Fatal(err)
	}
	for _, image := range images {
		if int(image.Width*image.Height*4) != len(image.Pixels) {
			t.Fatal("ARGB pixel length")
		}
	}
}
