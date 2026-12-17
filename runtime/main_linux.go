//go:build linux

package main

import (
	"errors"
	"fmt"
	"github.com/godbus/dbus/v5"
	"os"
	"os/exec"
	"os/signal"
	"runtime"
	"syscall"
	"time"
)

type linuxMenuItem struct{ label, event string }

func openBrowser(url string) error {
	var last error
	for _, args := range [][]string{{"xdg-open", url}, {"gio", "open", url}, {"sensible-browser", url}} {
		cmd := exec.Command(args[0], args[1:]...)
		if err := cmd.Run(); err == nil {
			return nil
		} else {
			last = err
		}
	}
	return last
}
func linuxError(g *gtkUI, text string) {
	if !g.message("AirFrames", text, false) {
		fmt.Fprintln(os.Stderr, text)
		if _, err := exec.LookPath("notify-send"); err == nil {
			_ = exec.Command("notify-send", "AirFrames", text).Run()
		}
	}
}
func runLinux() error {
	command := "open"
	if len(os.Args) > 1 {
		switch os.Args[1] {
		case "--stop":
			command = "stop"
		case "--install":
			return userInstall(false)
		case "--uninstall":
			return userInstall(true)
		case "--help":
			fmt.Println("AirFrames · адрес по умолчанию " + appURL + "\nAirFrames --stop\nAirFrames --install\nAirFrames --uninstall\nAirFrames --version\nAirFrames --check\nAirFrames --serve [port]")
			return nil
		default:
			return errors.New("Список команд доступен через AirFrames --help")
		}
	}
	a, err := newSession(command)
	if err != nil || a == nil {
		return err
	}
	defer a.close()
	events := make(chan os.Signal, 2)
	signal.Notify(events, os.Interrupt, syscall.SIGTERM, syscall.SIGHUP)
	defer signal.Stop(events)
	var last time.Time
	launch := func() {
		if time.Since(last) < 600*time.Millisecond {
			return
		}
		last = time.Now()
		go func() {
			if openBrowser(a.host.launchURL()) != nil {
				a.signal("browser")
			}
		}()
	}
	launch()
	entries := []linuxMenuItem{{"Открыть AirFrames", "open"}, {}, {"Остановить сервер и выйти", "quit"}}
	g := &gtkUI{entries: entries, session: a}
	modern := false
	if os.Getenv("DBUS_SESSION_BUS_ADDRESS") != "" {
		if conn, e := dbus.ConnectSessionBus(); e == nil {
			defer conn.Close()
			modern, _ = registerTray(conn, a, entries)
		}
	}
	// There is no timer on a StatusNotifier-only or headless desktop.
	var ticks <-chan time.Time
	var timer *time.Ticker
	defer func() {
		if timer != nil {
			timer.Stop()
		}
		g.tray(false)
	}()
	changeTray := func(on bool) {
		g.tray(on)
		if timer != nil {
			timer.Stop()
			timer = nil
			ticks = nil
		}
		if on && g.icon != 0 {
			timer = time.NewTicker(33 * time.Millisecond)
			ticks = timer.C
		}
	}
	changeTray(!modern)
	for {
		select {
		case <-ticks:
			g.dispatch()
		case <-events:
			return nil
		case err := <-a.fault:
			return err
		case event := <-a.events:
			switch event {
			case "legacy":
				changeTray(true)
			case "modern":
				changeTray(false)
			case "stop":
				return nil
			case "quit":
				if !g.init() || g.message("Завершить AirFrames?", quitText, true) {
					return nil
				}
			case "menu":
				if g.menu != 0 {
					g.popup(g.menu, 0, 0, 0, 0, 0, 0)
				} else {
					linuxError(g, a.host.aboutText()+"\n\nДля остановки выберите действие выхода в меню AirFrames или выполните AirFrames --stop.")
				}
			case "open":
				launch()
			case "browser":
				linuxError(g, "Откройте "+a.host.URL()+" в браузере. Локальный сервер уже запущен.")
			}
		}
	}
}
func main() {
	if commandLine() {
		return
	}
	runtime.LockOSThread()
	if err := runLinux(); err != nil {
		linuxError(&gtkUI{}, err.Error())
		os.Exit(1)
	}
}
