//go:build linux

package main

import (
	"github.com/ebitengine/purego"
	"os"
	"strings"
)

// GTK is optional. D-Bus hosts need no GUI libraries to display the icon or
// menu. Use the GTK3 XEmbed API on legacy X11 panels, plus native dialogs
// when installed. No dedicated polling loop or web view is needed.
type gtkUI struct {
	h, icon, menu    uintptr
	attempted, ready bool
	entries          []linuxMenuItem
	session          *session
	pump             func(int32) int32
	pending          func() int32
	popup            func(uintptr, uintptr, uintptr, uintptr, uintptr, uint32, uint32)
	position         uintptr
	visible          func(uintptr, int32)
}

func (g *gtkUI) bind(sym string, dest any) { purego.RegisterLibFunc(dest, g.h, sym) }
func (g *gtkUI) init() bool {
	if g.attempted {
		return g.ready
	}
	g.attempted = true
	if os.Getenv("DISPLAY") == "" && os.Getenv("WAYLAND_DISPLAY") == "" {
		return false
	}
	handle, err := purego.Dlopen("libgtk-3.so.0", purego.RTLD_LAZY|purego.RTLD_LOCAL)
	if err != nil {
		return false
	}
	g.h = handle
	var init func(uintptr, uintptr) int32
	g.bind("gtk_init_check", &init)
	if init(0, 0) == 0 {
		return false
	}
	g.bind("gtk_main_iteration_do", &g.pump)
	g.bind("gtk_events_pending", &g.pending)
	g.ready = true
	return true
}
func (g *gtkUI) dispatch() {
	if !g.ready {
		return
	}
	for i := 0; i < 64 && g.pending() != 0; i++ {
		g.pump(0)
	}
}
func (g *gtkUI) tray(enabled bool) {
	if g.icon != 0 {
		if enabled {
			g.visible(g.icon, 1)
		} else {
			g.visible(g.icon, 0)
		}
		return
	}
	if !enabled || os.Getenv("DISPLAY") == "" || !g.init() {
		return
	}
	var loaderNew, menuNew, separator func() uintptr
	var load func(uintptr, *byte, uintptr, uintptr) int32
	var complete func(uintptr, uintptr) int32
	var pixbuf, newIcon func(uintptr) uintptr
	var tooltip func(uintptr, string)
	var show, unref func(uintptr)
	var appendTo func(uintptr, uintptr)
	var connect func(uintptr, string, uintptr, uintptr, uintptr, uint32) uintptr
	var itemNew func(string) uintptr
	g.bind("gtk_status_icon_new_from_pixbuf", &newIcon)
	g.bind("gtk_status_icon_set_visible", &g.visible)
	g.bind("gtk_status_icon_set_tooltip_text", &tooltip)
	g.bind("gdk_pixbuf_loader_new", &loaderNew)
	g.bind("gdk_pixbuf_loader_write", &load)
	g.bind("gdk_pixbuf_loader_close", &complete)
	g.bind("gdk_pixbuf_loader_get_pixbuf", &pixbuf)
	g.bind("g_object_unref", &unref)
	g.bind("g_signal_connect_data", &connect)
	g.bind("gtk_menu_new", &menuNew)
	g.bind("gtk_separator_menu_item_new", &separator)
	g.bind("gtk_menu_item_new_with_label", &itemNew)
	g.bind("gtk_menu_shell_append", &appendTo)
	g.bind("gtk_widget_show_all", &show)
	g.bind("gtk_menu_popup", &g.popup)
	g.position, _ = purego.Dlsym(g.h, "gtk_status_icon_position_menu")
	data, err := marks.ReadFile("mark-64.png")
	if err != nil {
		return
	}
	loader := loaderNew()
	defer unref(loader)
	if load(loader, &data[0], uintptr(len(data)), 0) == 0 || complete(loader, 0) == 0 {
		return
	}
	g.icon = newIcon(pixbuf(loader))
	if g.icon == 0 {
		return
	}
	tooltip(g.icon, "AirFrames · "+g.session.host.URL())
	g.menu = menuNew()
	for _, e := range g.entries {
		var item uintptr
		if e.label == "" {
			item = separator()
		} else {
			item = itemNew(e.label)
			action := e.event
			cb := purego.NewCallback(func(_ uintptr, _ uintptr) { g.session.signal(action) })
			connect(item, "activate", cb, 0, 0, 0)
		}
		appendTo(g.menu, item)
	}
	show(g.menu)
	activate := purego.NewCallback(func(_ uintptr, _ uintptr) { g.session.signal("open") })
	context := purego.NewCallback(func(icon uintptr, button, ts uint32, _ uintptr) {
		g.popup(g.menu, 0, 0, g.position, icon, button, ts)
	})
	connect(g.icon, "activate", activate, 0, 0, 0)
	connect(g.icon, "popup-menu", context, 0, 0, 0)
	g.visible(g.icon, 1)
	g.dispatch()
}
func (g *gtkUI) message(title, text string, confirm bool) bool {
	if !g.init() {
		return false
	}
	var dialog func(uintptr, int32, int32, int32, string) uintptr
	var secondary func(uintptr, string)
	var setTitle func(uintptr, string)
	var add func(uintptr, string, int32) uintptr
	var setDefault func(uintptr, int32)
	var run func(uintptr) int32
	var destroy func(uintptr)
	g.bind("gtk_message_dialog_new", &dialog)
	g.bind("gtk_message_dialog_format_secondary_text", &secondary)
	g.bind("gtk_window_set_title", &setTitle)
	g.bind("gtk_dialog_add_button", &add)
	g.bind("gtk_dialog_set_default_response", &setDefault)
	g.bind("gtk_dialog_run", &run)
	g.bind("gtk_widget_destroy", &destroy)
	d := dialog(0, 1, 0, 0, strings.ReplaceAll(title, "%", "%%"))
	if d == 0 {
		return false
	}
	setTitle(d, "AirFrames")
	secondary(d, strings.ReplaceAll(text, "%", "%%"))
	if confirm {
		add(d, "Отмена", -6)
		add(d, "Остановить сервер и выйти", -5)
		setDefault(d, -6)
	} else {
		add(d, "Закрыть", -5)
		setDefault(d, -5)
	}
	accept := run(d) == -5
	destroy(d)
	g.dispatch()
	return accept
}
