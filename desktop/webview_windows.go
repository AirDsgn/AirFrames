//go:build desktop && windows && (amd64 || arm64)

package main

import (
	"fmt"
	"net/url"
	"runtime"
	"strings"
	"syscall"
	"unsafe"

	cb "github.com/wailsapp/go-webview2/pkg/combridge"
	loader "github.com/wailsapp/go-webview2/webviewloader"
	"golang.org/x/sys/windows"
)

// WebView2's original (unversioned) COM interfaces. The Go loader locates
// the Evergreen runtime and combridge owns IUnknown and callback lifetimes.
// Only the small API surface used by the editor is needed. No DLL search
// in the current directory and no JS-to-Go object exposing arbitrary methods.
type comView struct{ vt *[64]uintptr }

const (
	addRef              = 1
	release             = 2
	envCreateController = 3
	ctrlVisible         = 4
	ctrlBounds          = 6
	ctrlFocus           = 12
	ctrlParentMoved     = 23
	ctrlClose           = 24
	ctrlView            = 25
	viewNavigate        = 5
	viewStart           = 7
	viewAddInit         = 27
	viewPopup           = 44
	eventURI            = 3
	startUser           = 4
	startCancel         = 8
	popHandled          = 6
	popUser             = 8
)

//go:uintptrescapes
func (p *comView) call(slot int, args ...uintptr) error {
	hr, _, _ := syscall.SyscallN(p.vt[slot], append([]uintptr{uintptr(unsafe.Pointer(p))}, args...)...)
	runtime.KeepAlive(p)
	if int32(hr) < 0 {
		return fmt.Errorf("WebView2, метод %d, HRESULT 0x%08x", slot, uint32(hr))
	}
	return nil
}

type onController interface{ controllerCreated(uintptr, *comView) }
type onScript interface{ scriptReady(uintptr) }
type onStarting interface{ starting(*comView) }
type onPopup interface{ popup(*comView) }

func init() {
	cb.RegisterVTable[cb.IUnknown, onController]("{6C4819F3-C9B7-4260-8127-C9F5BDE7F68C}",
		func(this, hr uintptr, c *comView) uintptr {
			cb.Resolve[onController](this).controllerCreated(hr, c)
			return 0
		})
	cb.RegisterVTable[cb.IUnknown, onScript]("{B99369F3-9B11-47B5-BC6F-8E7895FCEA17}",
		func(this, hr uintptr, _ *uint16) uintptr { cb.Resolve[onScript](this).scriptReady(hr); return 0 })
	cb.RegisterVTable[cb.IUnknown, onStarting]("{9ADBE429-F36D-432B-9DDC-F8881FBD76E3}",
		func(this, _ uintptr, args *comView) uintptr { cb.Resolve[onStarting](this).starting(args); return 0 })
	cb.RegisterVTable[cb.IUnknown, onPopup]("{D4C185FE-C81C-4989-97AF-2D3FA7AB5651}",
		func(this, _ uintptr, args *comView) uintptr { cb.Resolve[onPopup](this).popup(args); return 0 })
}

func (a *desktopWindow) EnvironmentCompleted(hr loader.HRESULT, env *loader.ICoreWebView2Environment) loader.HRESULT {
	if a.closing {
		return 0
	}
	if hr < 0 || env == nil {
		a.fail(fmt.Errorf("Не удалось создать окружение WebView2 (0x%08x).", uint32(hr)))
		return 0
	}
	handler := cb.New[onController](a)
	defer handler.Close()
	e := (*comView)(unsafe.Pointer(env))
	a.fail(e.call(envCreateController, a.hwnd, handler.Ref()))
	return 0
}

func (a *desktopWindow) controllerCreated(hr uintptr, controller *comView) {
	if a.closing {
		return
	}
	if int32(hr) < 0 || controller == nil {
		a.fail(fmt.Errorf("Не удалось открыть WebView2 (0x%08x).", uint32(hr)))
		return
	}
	controller.call(addRef)
	a.ctrl = controller
	if err := controller.call(ctrlView, uintptr(unsafe.Pointer(&a.view))); err != nil {
		a.fail(err)
		return
	}
	if a.view == nil {
		a.fail(fmt.Errorf("WebView2 не вернул страницу"))
		return
	}
	start, pop, init := cb.New[onStarting](a), cb.New[onPopup](a), cb.New[onScript](a)
	defer start.Close()
	defer pop.Close()
	defer init.Close()
	var token int64
	if err := a.view.call(viewStart, start.Ref(), uintptr(unsafe.Pointer(&token))); err != nil {
		a.fail(err)
		return
	}
	if err := a.view.call(viewPopup, pop.Ref(), uintptr(unsafe.Pointer(&token))); err != nil {
		a.fail(err)
		return
	}
	a.resize()
	a.fail(controller.call(ctrlVisible, 1))
	js := bridgeScript(a.host.URL(), a.test)
	a.fail(a.view.call(viewAddInit, uintptr(unsafe.Pointer(wide(js))), init.Ref()))
}

func (a *desktopWindow) scriptReady(hr uintptr) {
	if a.closing {
		return
	}
	if int32(hr) < 0 {
		a.fail(fmt.Errorf("WebView2 не подготовил локальный интерфейс (0x%08x).", uint32(hr)))
		return
	}
	a.fail(a.view.call(viewNavigate, uintptr(unsafe.Pointer(wide(a.host.launchURL())))))
	a.ctrl.call(ctrlFocus, 0)
}

func uriOf(args *comView) string {
	var text *uint16
	if args.call(eventURI, uintptr(unsafe.Pointer(&text))) != nil || text == nil {
		return ""
	}
	defer windows.CoTaskMemFree(unsafe.Pointer(text))
	return windows.UTF16PtrToString(text)
}

// Only an explicit link click may open an external site in the system
// browser. It never inherits the local session or a reference to this view.
func (a *desktopWindow) openLink(args *comView, target string, userSlot int) {
	var clicked int32
	if args.call(userSlot, uintptr(unsafe.Pointer(&clicked))) != nil || clicked == 0 {
		return
	}
	u, err := url.Parse(target)
	if err == nil && (u.Scheme == "https" || u.Scheme == "http") && u.Hostname() != "" && u.User == nil &&
		!strings.ContainsAny(target, "\x00\r\n\"") && len(target) < 8192 {
		shellExecute.Call(a.hwnd, uintptr(unsafe.Pointer(wide("open"))), uintptr(unsafe.Pointer(wide(target))), 0, 0, 1)
	}
}

func (a *desktopWindow) starting(args *comView) {
	target := uriOf(args)
	if strings.HasPrefix(target, a.host.URL()) || strings.HasPrefix(target, "blob:"+a.host.URL()) || target == "about:blank" {
		return
	}
	args.call(startCancel, 1)
	a.openLink(args, target, startUser)
}

func (a *desktopWindow) popup(args *comView) {
	args.call(popHandled, 1)
	target := uriOf(args)
	if !strings.HasPrefix(target, a.host.URL()) {
		a.openLink(args, target, popUser)
	}
}

func (a *desktopWindow) resize() {
	if a.ctrl == nil {
		return
	}
	var bounds rect
	ok, _, _ := user.NewProc("GetClientRect").Call(a.hwnd, uintptr(unsafe.Pointer(&bounds)))
	if ok == 0 || bounds.Right <= 0 || bounds.Bottom <= 0 {
		return
	}
	// Win64 x86 passes RECT by reference. Windows ARM64 passes its two
	// consecutive 64-bit halves in registers.
	if runtime.GOARCH == "arm64" {
		pair := *(*[2]uintptr)(unsafe.Pointer(&bounds))
		a.fail(a.ctrl.call(ctrlBounds, pair[0], pair[1]))
	} else {
		a.fail(a.ctrl.call(ctrlBounds, uintptr(unsafe.Pointer(&bounds))))
	}
}

func (a *desktopWindow) detach() {
	a.closing = true
	if a.ctrl != nil {
		a.ctrl.call(ctrlClose)
	}
	if a.view != nil {
		a.view.call(release)
		a.view = nil
	}
	if a.ctrl != nil {
		a.ctrl.call(release)
		a.ctrl = nil
	}
}
