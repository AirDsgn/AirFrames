//go:build darwin

// A tiny AppKit status-bar app. All Cocoa UI, including events from other
// invocations, is confined to the original macOS main thread.
package main

import (
	"fmt"
	"os"
	"os/signal"
	"runtime"
	"structs"
	"syscall"
	"time"

	"github.com/ebitengine/purego"
	"github.com/ebitengine/purego/objc"
)

func init()                     { runtime.LockOSThread() }
func sel(name string) objc.SEL  { return objc.RegisterName(name) }
func class(name string) objc.ID { return objc.ID(objc.GetClass(name)) }
func str(s string) objc.ID      { return class("NSString").Send(sel("stringWithUTF8String:"), s) }

type menuSize struct {
	_    structs.HostLayout
	W, H float64
}
type macUI struct {
	app, delegate, status objc.ID
	session               *session
	last                  time.Time
	closing, modal        bool
}

func (ui *macUI) alert(title, body string, buttons ...string) int {
	if ui.modal {
		return -1
	}
	ui.modal = true
	defer func() { ui.modal = false }()
	ui.app.Send(sel("activateIgnoringOtherApps:"), true)
	alert := class("NSAlert").Send(sel("new"))
	defer alert.Send(sel("release"))
	alert.Send(sel("setMessageText:"), str(title))
	alert.Send(sel("setInformativeText:"), str(body))
	for _, title := range buttons {
		alert.Send(sel("addButtonWithTitle:"), str(title))
	}
	return int(alert.Send(sel("runModal"))) - 1000
}
func (ui *macUI) open() {
	if ui.closing || ui.modal || time.Since(ui.last) < 600*time.Millisecond {
		return
	}
	ui.last = time.Now()
	u := class("NSURL").Send(sel("URLWithString:"), str(ui.session.host.launchURL()))
	w := class("NSWorkspace").Send(sel("sharedWorkspace"))
	if !objc.Send[bool](w, sel("openURL:"), u) {
		ui.alert("AirFrames запущен", "Откройте "+ui.session.host.URL()+" в браузере.", "ОК")
	}
}
func (ui *macUI) copyURL() {
	paste := class("NSPasteboard").Send(sel("generalPasteboard"))
	paste.Send(sel("clearContents"))
	if !objc.Send[bool](paste, sel("setString:forType:"), str(ui.session.host.URL()), str("public.utf8-plain-text")) {
		ui.alert("Адрес AirFrames", ui.session.host.URL(), "ОК")
	}
}
func (ui *macUI) end() {
	if ui.closing {
		return
	}
	ui.closing = true
	ui.session.close()
	ui.app.Send(sel("terminate:"), ui.delegate)
}
func (ui *macUI) confirm() {
	if ui.alert("Завершить AirFrames?", quitText, "Отмена", "Остановить сервер и выйти") == 1 {
		ui.end()
	}
}
func (ui *macUI) prepare() error {
	delegate, err := objc.RegisterClass("AirFramesDesktopDelegate", objc.GetClass("NSObject"), nil, nil,
		[]objc.MethodDef{
			{Cmd: sel("applicationDidFinishLaunching:"), Fn: func(_ objc.ID, _ objc.SEL, _ objc.ID) { ui.open() }},
			{Cmd: sel("applicationShouldHandleReopen:hasVisibleWindows:"), Fn: func(_ objc.ID, _ objc.SEL, _ objc.ID, _ bool) bool { ui.open(); return true }},
			{Cmd: sel("applicationWillTerminate:"), Fn: func(_ objc.ID, _ objc.SEL, _ objc.ID) { ui.session.close() }},
			{Cmd: sel("showAirFrames:"), Fn: func(_ objc.ID, _ objc.SEL, _ objc.ID) { ui.open() }},
			{Cmd: sel("copyAirFramesURL:"), Fn: func(_ objc.ID, _ objc.SEL, _ objc.ID) { ui.copyURL() }},
			{Cmd: sel("aboutAirFrames:"), Fn: func(_ objc.ID, _ objc.SEL, _ objc.ID) {
				ui.alert("О программе AirFrames", ui.session.host.aboutText(), "ОК")
			}},
			{Cmd: sel("quitAirFrames:"), Fn: func(_ objc.ID, _ objc.SEL, _ objc.ID) { ui.confirm() }},
			{Cmd: sel("stopAirFrames:"), Fn: func(_ objc.ID, _ objc.SEL, _ objc.ID) { ui.end() }},
			{Cmd: sel("serverError:"), Fn: func(_ objc.ID, _ objc.SEL, description objc.ID) {
				ui.alert("Локальный сервер AirFrames", objc.Send[string](description, sel("UTF8String")), "Закрыть")
				ui.end()
			}},
		})
	if err != nil {
		return err
	}
	ui.delegate = objc.ID(delegate).Send(sel("new"))
	ui.app.Send(sel("setDelegate:"), ui.delegate)
	bar := class("NSStatusBar").Send(sel("systemStatusBar"))
	ui.status = bar.Send(sel("statusItemWithLength:"), float64(-2))
	ui.status.Send(sel("retain"))
	btn := ui.status.Send(sel("button"))
	icon := ui.app.Send(sel("applicationIconImage")).Send(sel("copy"))
	if btn == 0 || icon == 0 {
		return fmt.Errorf("не удалось добавить AirFrames в строку меню")
	}
	icon.Send(sel("setSize:"), menuSize{W: 18, H: 18})
	btn.Send(sel("setImage:"), icon)
	icon.Send(sel("release"))
	btn.Send(sel("setToolTip:"), str("AirFrames · "+ui.session.host.URL()))
	menu := class("NSMenu").Send(sel("alloc")).Send(sel("initWithTitle:"), str("AirFrames"))
	menu.Send(sel("setAutoenablesItems:"), false)
	for _, entry := range [][3]string{
		{"Открыть AirFrames", "showAirFrames:", "o"},
		{"Скопировать адрес", "copyAirFramesURL:", ""},
		{"Об AirFrames", "aboutAirFrames:", ""},
		{},
		{"Остановить сервер и выйти…", "quitAirFrames:", "q"},
	} {
		if entry[0] == "" {
			menu.Send(sel("addItem:"), class("NSMenuItem").Send(sel("separatorItem")))
			continue
		}
		item := class("NSMenuItem").Send(sel("alloc")).Send(sel("initWithTitle:action:keyEquivalent:"), str(entry[0]), sel(entry[1]), str(entry[2]))
		item.Send(sel("setTarget:"), ui.delegate)
		menu.Send(sel("addItem:"), item)
		item.Send(sel("release"))
	}
	ui.status.Send(sel("setMenu:"), menu)
	menu.Send(sel("release"))
	return nil
}
func (ui *macUI) relay() {
	notifications := make(chan os.Signal, 1)
	signal.Notify(notifications, os.Interrupt, syscall.SIGTERM, syscall.SIGHUP)
	defer signal.Stop(notifications)
	for {
		name, detail := "", ""
		select {
		case <-ui.session.done:
			return
		case cmd := <-ui.session.events:
			if cmd == "open" {
				name = "showAirFrames:"
			} else {
				name = "stopAirFrames:"
			}
		case err := <-ui.session.fault:
			name = "serverError:"
			detail = err.Error()
		case <-notifications:
			name = "stopAirFrames:"
		}
		runtime.LockOSThread()
		pool := class("NSAutoreleasePool").Send(sel("new"))
		ui.delegate.Send(sel("performSelectorOnMainThread:withObject:waitUntilDone:"), sel(name), str(detail), false)
		pool.Send(sel("drain"))
		runtime.UnlockOSThread()
	}
}
func main() {
	if commandLine() {
		return
	}
	if _, err := purego.Dlopen("/System/Library/Frameworks/Cocoa.framework/Cocoa", purego.RTLD_GLOBAL|purego.RTLD_LAZY); err != nil {
		fmt.Fprintln(os.Stderr, err)
		return
	}
	pool := class("NSAutoreleasePool").Send(sel("new"))
	defer pool.Send(sel("drain"))
	ui := &macUI{app: class("NSApplication").Send(sel("sharedApplication"))}
	ui.app.Send(sel("setActivationPolicy:"), 1)
	cmd := "open"
	if len(os.Args) > 1 && os.Args[1] == "--stop" {
		cmd = "stop"
	}
	for {
		s, err := newSession(cmd)
		if err != nil {
			if ui.alert("AirFrames", err.Error(), "Повторить", "Закрыть") == 0 {
				continue
			}
			return
		}
		if s == nil {
			return
		}
		ui.session = s
		break
	}
	defer ui.session.close()
	if err := ui.prepare(); err != nil {
		ui.alert("AirFrames", err.Error(), "Закрыть")
		return
	}
	go ui.relay()
	ui.app.Send(sel("run"))
}
