//go:build windows && (amd64 || arm64) && !desktop

package main

import (
	"fmt"
	"syscall"
	"unsafe"
)

func (a *application) notify(op uintptr) bool {
	d := notification{Window: a.window, ID: trayID, Version: 4}
	d.Size = uint32(unsafe.Sizeof(d))
	if op == nimAdd || op == nimModify {
		d.Icon = a.icon
		d.Message = wmTray
		d.Flags = nifMessage | nifIcon | nifTip | nifShowTip
		tip, _ := syscall.UTF16FromString("AirFrames · " + a.host.URL() + "\nЩелчок — открыть. Правая кнопка — меню.")
		copy(d.Tip[:], tip)
	}
	ok, _, _ := notifyIcon.Call(op, uintptr(unsafe.Pointer(&d)))
	return ok != 0
}

func (a *application) refreshIcon() {
	if h, e := appIcon(a.instance, true); e == nil {
		old := a.icon
		a.icon = h
		defer destroyIcon.Call(old)
	}
	a.ensureIcon()
}

// Explorer may not have rebuilt its notification area yet when it broadcasts
// TaskbarCreated. Retry without leaving a permanently inaccessible server.
func (a *application) ensureIcon() {
	if a.quitting || a.host == nil {
		return
	}
	killTimer.Call(a.window, timerID)
	if (a.installed && a.notify(nimModify)) || a.notify(nimAdd) || a.notify(nimModify) {
		a.installed = true
		a.version4 = a.notify(nimSetVersion)
		a.retries = 0
		if !a.launched {
			a.launched = true
			a.openEditor()
		}
		return
	}
	a.installed = false
	a.retries++
	if a.retries <= 10 {
		if ok, _, _ := setTimer.Call(a.window, timerID, 1000, 0); ok != 0 {
			return
		}
	}
	a.retries = 0
	if a.prompt("AirFrames · панель задач",
		"Windows пока не удалось добавить значок рядом с часами.\n\nПовторите попытку, когда панель задач появится. При отмене локальный сервер остановится.",
		mbRetryCancel|mbWarning) == idRetry {
		if ok, _, _ := setTimer.Call(a.window, timerID, 500, 0); ok != 0 {
			return
		}
	}
	a.quit()
}

func (a *application) removeIcon() {
	if a.launched || a.installed {
		a.notify(nimDelete)
	}
	a.installed = false
}

func (a *application) trayEvent(w, l uintptr) {
	if a.menuShown {
		return
	}
	event := l & 0xffff
	// v4 supplies signed virtual screen coordinates in WPARAM and the
	// icon id in HIWORD(LPARAM). Earlier shells put the id in WPARAM.
	modern := a.version4 && (l>>16)&0xffff == trayID
	if !modern && w != trayID {
		return
	}
	switch event {
	case ninSelect, ninKeySelect:
		a.openEditor()
	case wmLeftUp:
		if !modern {
			a.openEditor()
		}
	case wmContextMenu:
		a.showMenu(w, modern)
	case wmRightUp:
		if !modern {
			a.showMenu(w, false)
		}
	}
}

func (a *application) menuPosition(w uintptr, modern bool) point {
	p := point{X: int32(int16(w)), Y: int32(int16(w >> 16))}
	if modern && !(p.X == -1 && p.Y == -1) {
		return p
	}
	if modern && notifyRect.Find() == nil {
		id := iconIdentifier{Window: a.window, ID: trayID}
		id.Size = uint32(unsafe.Sizeof(id))
		var r rect
		hr, _, _ := notifyRect.Call(uintptr(unsafe.Pointer(&id)), uintptr(unsafe.Pointer(&r)))
		if int32(hr) >= 0 {
			return point{(r.Left + r.Right) / 2, (r.Top + r.Bottom) / 2}
		}
	}
	cursorPos.Call(uintptr(unsafe.Pointer(&p)))
	return p
}

// Anchor just outside the taskbar. For overflow icons, keep the menu next
// to the pointer, opening toward the centre of its own monitor.
func menuAnchor(p point) (point, uintptr) {
	const (
		nearestMonitor = 2
		alignRight     = 4
		alignBottom    = 0x20
	)
	var info struct {
		size          uint32
		monitor, work rect
		flags         uint32
	}
	info.size = uint32(unsafe.Sizeof(info))
	// Both supported 64-bit Windows ABIs pass a POINT by value.
	packed := uintptr(uint32(p.X)) | uintptr(uint32(p.Y))<<32
	m, _, _ := monitorAt.Call(packed, nearestMonitor)
	if ok, _, _ := monitorInfo.Call(m, uintptr(unsafe.Pointer(&info))); ok == 0 {
		return p, 0
	}
	r := info.work
	var flags uintptr
	size, _, _ := getMetrics.Call(50) // SM_CYSMICON
	dy := int32(size/2) + 5
	if p.X > r.Left+(r.Right-r.Left)/2 {
		flags |= alignRight
		p.X = min(p.X, r.Right) - 3
	} else {
		p.X = max(p.X, r.Left) + 3
	}
	if p.Y > r.Top+(r.Bottom-r.Top)/2 {
		flags |= alignBottom
		p.Y = min(p.Y-dy, r.Bottom-3)
	} else {
		p.Y = max(p.Y+dy, r.Top+3)
	}
	return p, flags
}

func (a *application) showMenu(w uintptr, modern bool) {
	a.menuShown = true
	defer func() { a.menuShown = false }()
	menu, _, _ := makeMenu.Call()
	if menu == 0 {
		a.confirmExit()
		return
	}
	defer removeMenu.Call(menu)
	const separator = 0x800
	for _, item := range []struct {
		id    uintptr
		label string
	}{
		{menuOpen, "&Открыть AirFrames"},
		{menuCopy, "&Скопировать адрес"},
		{menuAbout, "О &программе"},
		{0, ""},
		{menuExit, "Остановить сервер и &выйти…"},
	} {
		var ok uintptr
		if item.id == 0 {
			ok, _, _ = appendMenu.Call(menu, separator, 0, 0)
		} else {
			ok, _, _ = appendMenu.Call(menu, 0, item.id, uintptr(unsafe.Pointer(wide(item.label))))
		}
		if ok == 0 {
			a.confirmExit()
			return
		}
	}
	defaultMenu.Call(menu, menuOpen, 0)
	p, align := menuAnchor(a.menuPosition(w, modern))
	setForeground.Call(a.window)
	// Stick to the standard popup flags. Some shells interpret the extra
	// TPM_WORKAREA bit as their private signal to close menu tracking.
	const flags = 0x100 | 0x80 | 0x2 // RETURNCMD | NONOTIFY | RIGHTBUTTON
	chosen, _, _ := popup.Call(menu, flags|align, uintptr(p.X), uintptr(p.Y), a.window, 0)
	post.Call(a.window, 0, 0, 0) // WM_NULL, required for notification area menus
	a.notify(nimSetFocus)
	switch chosen {
	case menuOpen:
		a.openEditor()
	case menuCopy:
		if !copyURL(a.window, a.host.URL()) {
			a.prompt(windowName, "Буфер обмена занят. Повторите попытку.\n\nАдрес редактора: "+a.host.URL(), mbInfo)
		}
	case menuAbout:
		a.prompt("О программе AirFrames", fmt.Sprintf("AirFrames %s\nЛокальный фоторедактор\n\n%s\n\nКаталог хранится в профиле браузера. Используйте тот же браузер и профиль, чтобы видеть свои проекты.\n\nЗакрытие вкладки оставляет сервер работающим. Чтобы остановить его, выберите «Остановить сервер и выйти…» в меню значка.", appVersion, a.host.URL()), mbInfo)
	case menuExit:
		a.confirmExit()
	}
}
