//go:build linux || darwin

package main

import (
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"path/filepath"
	"sync"
	"syscall"
	"time"
)

// A per-user lock prevents two launches racing to bind HTTP. A private Unix
// socket carries only two fixed commands. It cannot be reached from the page.
type session struct {
	lock   *os.File
	socket net.Listener
	host   *localHost
	events chan string
	fault  chan error
	stop   sync.Once
	done   chan struct{}
}

func sessionDir() (string, error) {
	base, err := os.UserCacheDir()
	if err != nil {
		return "", err
	}
	if runtimeDir := os.Getenv("XDG_RUNTIME_DIR"); filepath.IsAbs(runtimeDir) {
		if st, e := os.Stat(runtimeDir); e == nil && st.IsDir() && st.Mode().Perm()&0077 == 0 && int(st.Sys().(*syscall.Stat_t).Uid) == os.Geteuid() {
			base = runtimeDir
		}
	}
	dir := filepath.Join(base, "com.airframes.desktop")
	// sockaddr_un has only 104 bytes on macOS. Keep a fixed short path when
	// the user's home or temporary directory is longer than the system limit.
	if len(dir) > 88 {
		dir = fmt.Sprintf("/tmp/airframes-%d", os.Geteuid())
	}
	if err = os.MkdirAll(dir, 0700); err != nil {
		return "", err
	}
	st, err := os.Lstat(dir)
	if err != nil {
		return "", err
	}
	if !st.IsDir() || st.Mode().Perm()&0077 != 0 || int(st.Sys().(*syscall.Stat_t).Uid) != os.Geteuid() {
		return "", errors.New("недоступен личный каталог запуска AirFrames")
	}
	return dir, nil
}
func sendCommand(path, command string) error {
	var last error
	for i := 0; i < 35; i++ {
		c, err := net.DialTimeout("unix", path, 120*time.Millisecond)
		if err == nil {
			defer c.Close()
			_ = c.SetDeadline(time.Now().Add(2 * time.Second))
			if _, err = io.WriteString(c, command); err != nil {
				return err
			}
			var reply [2]byte
			if _, err = io.ReadFull(c, reply[:]); err != nil {
				return err
			}
			if string(reply[:]) == "OK" {
				return nil
			}
			return errors.New("команда отклонена")
		}
		last = err
		time.Sleep(40 * time.Millisecond)
	}
	return last
}
func (a *session) signal(event string) {
	select {
	case a.events <- event:
	default:
	}
}
func (a *session) control() {
	defer close(a.done)
	for {
		c, err := a.socket.Accept()
		if err != nil {
			return
		}
		_ = c.SetDeadline(time.Now().Add(time.Second))
		var b [4]byte
		if _, e := io.ReadFull(c, b[:]); e == nil {
			cmd := string(b[:])
			if cmd == "open" || cmd == "stop" {
				_, _ = io.WriteString(c, "OK")
				a.signal(cmd)
			}
		}
		c.Close()
	}
}
func newSession(command string) (*session, error) {
	dir, err := sessionDir()
	if err != nil {
		return nil, err
	}
	path := filepath.Join(dir, "control")
	lock, err := os.OpenFile(filepath.Join(dir, "lock"), os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		return nil, err
	}
	if err = syscall.Flock(int(lock.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		lock.Close()
		if !errors.Is(err, syscall.EWOULDBLOCK) {
			return nil, err
		}
		return nil, sendCommand(path, command)
	}
	a := &session{lock: lock, events: make(chan string, 4), fault: make(chan error, 1), done: make(chan struct{})}
	if command == "stop" {
		a.close()
		return nil, nil
	}
	// Stale endpoints only survive a crash. Do not remove ordinary files.
	if st, e := os.Lstat(path); e == nil && st.Mode()&os.ModeSocket != 0 {
		if err = os.Remove(path); err != nil {
			a.close()
			return nil, err
		}
	}
	a.socket, err = net.Listen("unix", path)
	if err != nil {
		a.close()
		return nil, err
	}
	go a.control()
	a.host, err = startDesktop(func(failure error) {
		select {
		case a.fault <- failure:
		default:
		}
	})
	if err != nil {
		a.close()
		return nil, fmt.Errorf("Не удалось запустить AirFrames. Проверьте локальный адрес и ресурсы приложения. %w", err)
	}
	return a, nil
}
func (a *session) close() {
	if a == nil {
		return
	}
	a.stop.Do(func() {
		if a.socket != nil {
			a.socket.Close()
			<-a.done
		}
		a.host.stop()
		_ = a.lock.Close()
	})
}
