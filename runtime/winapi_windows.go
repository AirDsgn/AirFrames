//go:build windows && (amd64 || arm64)

package main

import (
	"fmt"
	"path/filepath"
	"syscall"
	"unsafe"
)

func wide(s string) *uint16 {
	// All strings passed here are constants or formatted application messages.
	v, err := syscall.UTF16PtrFromString(s)
	if err != nil {
		panic(err)
	}
	return v
}

// Resolve the system DLLs independently from the directory in which the user
// unpacks AirFrames. Only kernel32, a KnownDLL, is located by its base name.
func systemDirectory() string {
	var dir [32768]uint16
	n, _, err := kernel.NewProc("GetSystemDirectoryW").Call(uintptr(unsafe.Pointer(&dir[0])), uintptr(len(dir)))
	if n == 0 || n >= uintptr(len(dir)) {
		panic(err)
	}
	return syscall.UTF16ToString(dir[:n])
}

var (
	kernel    = syscall.NewLazyDLL("kernel32.dll")
	systemDir = systemDirectory()
	user      = syscall.NewLazyDLL(filepath.Join(systemDir, "user32.dll"))
	shell     = syscall.NewLazyDLL(filepath.Join(systemDir, "shell32.dll"))
	ole       = syscall.NewLazyDLL(filepath.Join(systemDir, "ole32.dll"))

	getModule        = kernel.NewProc("GetModuleHandleW")
	createMutex      = kernel.NewProc("CreateMutexW")
	alloc            = kernel.NewProc("GlobalAlloc")
	lock             = kernel.NewProc("GlobalLock")
	unlock           = kernel.NewProc("GlobalUnlock")
	free             = kernel.NewProc("GlobalFree")
	copyMemory       = kernel.NewProc("RtlMoveMemory")
	registerClass    = user.NewProc("RegisterClassExW")
	unregisterClass  = user.NewProc("UnregisterClassW")
	registerMessage  = user.NewProc("RegisterWindowMessageW")
	createWindow     = user.NewProc("CreateWindowExW")
	destroyWindow    = user.NewProc("DestroyWindow")
	findWindow       = user.NewProc("FindWindowW")
	defaultProc      = user.NewProc("DefWindowProcW")
	getMessage       = user.NewProc("GetMessageW")
	translateMessage = user.NewProc("TranslateMessage")
	dispatchMessage  = user.NewProc("DispatchMessageW")
	post             = user.NewProc("PostMessageW")
	postQuit         = user.NewProc("PostQuitMessage")
	setForeground    = user.NewProc("SetForegroundWindow")
	getLastPopup     = user.NewProc("GetLastActivePopup")
	allowForeground  = user.NewProc("AllowSetForegroundWindow")
	getWindowProcess = user.NewProc("GetWindowThreadProcessId")
	getMetrics       = user.NewProc("GetSystemMetrics")
	loadImage        = user.NewProc("LoadImageW")
	destroyIcon      = user.NewProc("DestroyIcon")
	setTimer         = user.NewProc("SetTimer")
	killTimer        = user.NewProc("KillTimer")
	ask              = user.NewProc("MessageBoxW")
	makeMenu         = user.NewProc("CreatePopupMenu")
	removeMenu       = user.NewProc("DestroyMenu")
	appendMenu       = user.NewProc("AppendMenuW")
	defaultMenu      = user.NewProc("SetMenuDefaultItem")
	popup            = user.NewProc("TrackPopupMenuEx")
	cursorPos        = user.NewProc("GetCursorPos")
	monitorAt        = user.NewProc("MonitorFromPoint")
	monitorInfo      = user.NewProc("GetMonitorInfoW")
	openClipboard    = user.NewProc("OpenClipboard")
	emptyClipboard   = user.NewProc("EmptyClipboard")
	setClipboard     = user.NewProc("SetClipboardData")
	closeClipboard   = user.NewProc("CloseClipboard")
	notifyIcon       = shell.NewProc("Shell_NotifyIconW")
	notifyRect       = shell.NewProc("Shell_NotifyIconGetRect")
	shellExecute     = shell.NewProc("ShellExecuteW")
	initOLE          = ole.NewProc("OleInitialize")
	uninitOLE        = ole.NewProc("OleUninitialize")
)

const (
	wmClose           = 0x10
	wmDestroy         = 2
	wmEndSession      = 0x16
	wmQueryEndSession = 0x11
	wmTimer           = 0x113
	wmDPIChanged      = 0x2e0
	wmDisplayChange   = 0x7e
	wmContextMenu     = 0x7b
	wmLeftUp          = 0x202
	wmRightUp         = 0x205
	ninSelect         = 0x400
	ninKeySelect      = 0x401
	wmTray            = 0x8001
	wmOpen            = 0x8002
	wmFault           = 0x8003
	wmInitial         = 0x8004
	menuOpen          = 101
	menuCopy          = 102
	menuExit          = 103
	menuAbout         = 104
	trayID            = 1
	timerID           = 7
	nimAdd            = 0
	nimModify         = 1
	nimDelete         = 2
	nimSetFocus       = 3
	nimSetVersion     = 4
	nifMessage        = 1
	nifIcon           = 2
	nifTip            = 4
	nifShowTip        = 0x80
	mbError           = 0x10
	mbInfo            = 0x40
	mbWarning         = 0x30
	mbDefaultNo       = 0x100
	mbRetryCancel     = 5
	mbYesNo           = 4
	mbForeground      = 0x10000
	idYes             = 6
	idRetry           = 4
)

type point struct{ X, Y int32 }
type rect struct{ Left, Top, Right, Bottom int32 }
type message struct {
	Window  uintptr
	ID      uint32
	W, L    uintptr
	Time    uint32
	Point   point
	Private uint32
}
type windowClass struct {
	Size, Style                        uint32
	Callback                           uintptr
	ClassExtra, WindowExtra            int32
	Instance, Icon, Cursor, Background uintptr
	Menu, Name                         *uint16
	SmallIcon                          uintptr
}
type notification struct {
	Size               uint32
	Window             uintptr
	ID, Flags, Message uint32
	Icon               uintptr
	Tip                [128]uint16
	State, StateMask   uint32
	Info               [256]uint16
	Version            uint32
	Title              [64]uint16
	InfoFlags          uint32
	GUID               [16]byte
	Balloon            uintptr
}
type iconIdentifier struct {
	Size   uint32
	Window uintptr
	ID     uint32
	GUID   [16]byte
}

// Both Windows targets use LLP64. Ensure the Win32 structures match the SDK.
var (
	_ [976]byte = [unsafe.Sizeof(notification{})]byte{}
	_ [80]byte  = [unsafe.Sizeof(windowClass{})]byte{}
	_ [48]byte  = [unsafe.Sizeof(message{})]byte{}
	_ [40]byte  = [unsafe.Sizeof(iconIdentifier{})]byte{}
)

func dialog(owner uintptr, title, text string, flags uintptr) uintptr {
	id, _, _ := ask.Call(owner, uintptr(unsafe.Pointer(wide(text))), uintptr(unsafe.Pointer(wide(title))), flags|mbForeground)
	return id
}

func appIcon(instance uintptr, small bool) (uintptr, error) {
	const imageIcon = 1
	var metric uintptr = 11 // SM_CXICON
	if small {
		metric = 49
	} // SM_CXSMICON
	side, _, _ := getMetrics.Call(metric)
	if side == 0 {
		side = 32
	}
	image, _, err := loadImage.Call(instance, 1, imageIcon, side, side, 0)
	if image == 0 {
		return 0, fmt.Errorf("Не удалось загрузить значок AirFrames.\n%v", err)
	}
	return image, nil
}

func copyURL(owner uintptr, url string) bool {
	const movable = 2
	const cfUnicodeText = 13
	text, _ := syscall.UTF16FromString(url)
	n := uintptr(len(text) * 2)
	mem, _, _ := alloc.Call(movable, n)
	if mem == 0 {
		return false
	}
	transferred := false
	defer func() {
		if !transferred {
			free.Call(mem)
		}
	}()
	dst, _, _ := lock.Call(mem)
	if dst == 0 {
		return false
	}
	copyMemory.Call(dst, uintptr(unsafe.Pointer(&text[0])), n)
	unlock.Call(mem)
	ok, _, _ := openClipboard.Call(owner)
	if ok == 0 {
		return false
	}
	defer closeClipboard.Call()
	if ok, _, _ = emptyClipboard.Call(); ok == 0 {
		return false
	}
	ok, _, _ = setClipboard.Call(cfUnicodeText, mem)
	transferred = ok != 0
	return transferred
}
