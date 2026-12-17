//go:build desktop && windows && (amd64 || arm64)

package main

import (
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"syscall"
	"time"
	"unsafe"

	loader "github.com/wailsapp/go-webview2/webviewloader"
)

// Direct Win32 host. One independent taskbar group, one STA, one Evergreen
// WebView2 controller. The app owns the listener until its last window closes.
const appID = "AirDsgn." + appName + ".Desktop"
const desktopClass = appID + ".Window"
const gpuOptions = "--enable-gpu-rasterization --enable-webgl --enable-accelerated-video-decode --enable-accelerated-video-encode --enable-zero-copy"

type desktopWindow struct {
	hwnd                 uintptr
	host                 *localHost
	ctrl, view           *comView
	closing, test, ready bool
	err                  error
	failures             chan error
}

func main() {
	if commandLine() {
		return
	}
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	testing := len(os.Args) == 2 && os.Args[1] == "--window-check"
	if err := openDesktop(testing); err != nil {
		if testing {
			fmt.Fprintln(os.Stderr, err)
		} else {
			dialog(0, appName, err.Error(), mbError)
		}
		os.Exit(1)
	}
}

func openDesktop(test bool) error {
	class := desktopClass
	if test {
		class += fmt.Sprintf(".QA.%d", os.Getpid())
	}
	mutex, _, status := createMutex.Call(0, 0, uintptr(unsafe.Pointer(wide("Local\\"+class))))
	if mutex == 0 {
		return status
	}
	defer syscall.CloseHandle(syscall.Handle(mutex))
	if status == syscall.ERROR_ALREADY_EXISTS {
		for i := 0; i < 60; i++ {
			hwnd, _, _ := findWindow.Call(uintptr(unsafe.Pointer(wide(class))), 0)
			if hwnd != 0 {
				var pid uint32
				getWindowProcess.Call(hwnd, uintptr(unsafe.Pointer(&pid)))
				if pid != 0 {
					allowForeground.Call(uintptr(pid))
				}
				post.Call(hwnd, wmOpen, 0, 0)
				return nil
			}
			time.Sleep(50 * time.Millisecond)
		}
		return fmt.Errorf("%s уже запускается или завершает работу.", appName)
	}
	hr, _, _ := initOLE.Call(0)
	if int32(hr) < 0 {
		return fmt.Errorf("Ошибка OLE 0x%08x", uint32(hr))
	}
	defer uninitOLE.Call()
	shell.NewProc("SetCurrentProcessExplicitAppUserModelID").Call(uintptr(unsafe.Pointer(wide(appID))))
	if version, err := loader.GetAvailableCoreWebView2BrowserVersionString(""); err != nil || version == "" {
		if !test && dialog(0, appName, "Для запуска нужен Microsoft Edge WebView2 Runtime. Открыть страницу Microsoft для установки?", mbYesNo|mbInfo) == idYes {
			shellExecute.Call(0, uintptr(unsafe.Pointer(wide("open"))), uintptr(unsafe.Pointer(wide("https://developer.microsoft.com/microsoft-edge/webview2/"))), 0, 0, 1)
		}
		if test {
			return fmt.Errorf("Microsoft WebView2 Runtime: %v", err)
		}
		return nil
	}
	base, err := os.UserCacheDir()
	if err != nil {
		return err
	}
	folder := filepath.Join(base, "AirDsgn", appName, "Desktop")
	if test {
		folder, err = os.MkdirTemp("", "webview-qa-")
		if err != nil {
			return err
		}
		defer os.RemoveAll(folder)
	}
	if err = os.MkdirAll(folder, 0700); err != nil {
		return err
	}
	a := &desktopWindow{test: test, failures: make(chan error, 1)}
	fault := func(e error) {
		select {
		case a.failures <- e:
		default:
		}
	}
	if test {
		a.host, err = startHost(0, fault)
	} else {
		port := 38423
		if appName == "AirFrames" {
			port = 38424
		}
		a.host, err = startPreferred(filepath.Join(folder, "port.txt"), port, fault)
	}
	if err != nil {
		return err
	}
	defer a.host.stop()
	defer stopMedia()
	instance, _, err := getModule.Call(0)
	if instance == 0 {
		return err
	}
	small, err := appIcon(instance, true)
	if err != nil {
		return err
	}
	defer destroyIcon.Call(small)
	large, err := appIcon(instance, false)
	if err != nil {
		return err
	}
	defer destroyIcon.Call(large)
	cursor, _, _ := user.NewProc("LoadCursorW").Call(0, 32512)
	wc := windowClass{Instance: instance, Icon: large, SmallIcon: small, Name: wide(class), Cursor: cursor,
		Callback: syscall.NewCallback(a.wndProc)}
	wc.Size = uint32(unsafe.Sizeof(wc))
	atom, _, err := registerClass.Call(uintptr(unsafe.Pointer(&wc)))
	if atom == 0 {
		return err
	}
	defer unregisterClass.Call(atom, instance)
	// WS_EX_APPWINDOW, WS_OVERLAPPEDWINDOW and WS_CLIPCHILDREN.
	sw, _, _ := getMetrics.Call(0)
	sh, _, _ := getMetrics.Call(1)
	width, height := min(sw*9/10, 1600), min(sh*9/10, 1050)
	a.hwnd, _, err = createWindow.Call(0x40000, atom, uintptr(unsafe.Pointer(wide(appName))),
		0x02cf0000, (sw-width)/2, (sh-height)/2, width, height, 0, 0, instance, 0)
	if a.hwnd == 0 {
		return err
	}
	defer func() {
		if !a.closing {
			a.detach()
			destroyWindow.Call(a.hwnd)
		}
	}()
	send := user.NewProc("SendMessageW")
	send.Call(a.hwnd, 0x80, 1, large)
	send.Call(a.hwnd, 0x80, 0, small)
	if test {
		big, _, _ := send.Call(a.hwnd, 0x7f, 1, 0)
		tiny, _, _ := send.Call(a.hwnd, 0x7f, 0, 0)
		if big != large || tiny != small {
			return fmt.Errorf("WM_GETICON failed")
		}
	}
	user.NewProc("ShowWindow").Call(a.hwnd, 1)
	if ok, _, _ := setTimer.Call(a.hwnd, timerID, 250, 0); ok == 0 {
		return fmt.Errorf("Не удалось создать таймер окна.")
	}
	if err = loader.CreateCoreWebView2EnvironmentWithOptions(a,
		loader.WithUserDataFolder(filepath.Join(folder, "WebView2")),
		loader.WithAdditionalBrowserArguments(gpuOptions)); err != nil {
		return err
	}
	timeout := time.Now().Add(60 * time.Second)
	var msg message
	for {
		r, _, err := getMessage.Call(uintptr(unsafe.Pointer(&msg)), 0, 0, 0)
		if int32(r) < 0 {
			return err
		}
		if r == 0 {
			break
		}
		if msg.ID == wmTimer && !a.ready && time.Now().After(timeout) {
			a.fail(fmt.Errorf("Страница редактора не ответила за минуту."))
		}
		translateMessage.Call(uintptr(unsafe.Pointer(&msg)))
		dispatchMessage.Call(uintptr(unsafe.Pointer(&msg)))
	}
	runtime.KeepAlive(a)
	if test && a.err == nil && !a.ready {
		return fmt.Errorf("WebView2 did not confirm editor startup")
	}
	return a.err
}

func (a *desktopWindow) fail(err error) {
	if err != nil && !a.closing && a.err == nil {
		a.err = err
		post.Call(a.hwnd, wmClose, 0, 0)
	}
}

func (a *desktopWindow) wndProc(hwnd uintptr, msg uint32, w, l uintptr) uintptr {
	switch msg {
	case wmOpen:
		if iconic, _, _ := user.NewProc("IsIconic").Call(hwnd); iconic != 0 {
			user.NewProc("ShowWindow").Call(hwnd, 9)
		}
		setForeground.Call(hwnd)
		if a.ctrl != nil {
			a.ctrl.call(ctrlFocus, 0)
		}
	case 5: // WM_SIZE
		if a.ctrl != nil {
			if w == 1 {
				a.ctrl.call(ctrlVisible, 0)
			} else {
				a.resize()
				a.ctrl.call(ctrlVisible, 1)
			}
		}
	case 3: // WM_MOVE
		if a.ctrl != nil {
			a.ctrl.call(ctrlParentMoved)
		}
	case 7: // WM_SETFOCUS
		if a.ctrl != nil {
			a.ctrl.call(ctrlFocus, 0)
		}
	case wmDPIChanged:
		// Read the proposed screen rectangle through Win32 without retaining LPARAM.
		if l != 0 {
			var r rect
			copyMemory.Call(uintptr(unsafe.Pointer(&r)), l, unsafe.Sizeof(r))
			user.NewProc("SetWindowPos").Call(hwnd, 0, uintptr(r.Left), uintptr(r.Top), uintptr(r.Right-r.Left), uintptr(r.Bottom-r.Top), 0x14)
		}
		a.resize()
	case wmTimer:
		select {
		case <-viewReady:
			a.ready = true
			if a.test {
				fmt.Println(appName, "WebView2 OK")
				post.Call(hwnd, wmClose, 0, 0)
			}
		case e := <-a.failures:
			a.fail(e)
		default:
		}
	case wmQueryEndSession:
		return 1
	case wmClose:
		if !a.closing {
			killTimer.Call(hwnd, timerID)
			a.detach()
			destroyWindow.Call(hwnd)
		}
	case wmDestroy:
		postQuit.Call(0)
	default:
		ret, _, _ := defaultProc.Call(hwnd, uintptr(msg), w, l)
		return ret
	}
	return 0
}
