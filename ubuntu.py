"""Ephemeral GTK desktop shell for the installed local studio.

Uses system PyGObject, outside the audio environment. The server belongs to
this process, binds a random loopback port and dies when its last window closes.
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
import threading
from pathlib import Path
from urllib.parse import urlsplit

import gi

gi.require_version("Gtk", "3.0")
gi.require_version("WebKit2", "4.1")
from gi.repository import Gio, GLib, Gtk
from gi.repository import WebKit2 as Web

ROOT = Path(__file__).resolve().parent
ICON = "io.github.PHJ2000.Sorieum"
PREVIEW = os.environ.get("SORIEUM_PREVIEW") == "1"
# Do not hand a request for this UI preview to the previous ensemble beta.
ID = ICON + (".EnsembleUI" if PREVIEW else "")


def window_title(title):
    return (title or "소리이음") + (" · 새 화면 베타" if PREVIEW else "")


def message(parent, text, detail, question=False):
    box = Gtk.MessageDialog(
        transient_for=parent,
        modal=True,
        message_type=Gtk.MessageType.QUESTION if question else Gtk.MessageType.ERROR,
        buttons=Gtk.ButtonsType.YES_NO if question else Gtk.ButtonsType.CLOSE,
        text=text,
    )
    box.format_secondary_text(detail)
    response = box.run()
    box.destroy()
    return response == Gtk.ResponseType.YES


class Desktop(Gtk.Application):
    __gtype_name__ = "SorieumApplication"

    def __init__(self, record=False):
        super().__init__(
            application_id=ID, flags=Gio.ApplicationFlags.HANDLES_COMMAND_LINE
        )
        self.server = None
        self.origin = None
        self.context = None
        self.path = "/record" if record else "/"
        self.windows = {}
        self.requested = []
        self.exiting = False

    def do_command_line(self, command):
        args = command.get_arguments()
        self.path = (
            "/record"
            if "--record" in args
            else "/studio"
            if "--studio" in args
            else "/"
        )
        self.activate()
        return 0

    def do_activate(self):
        for window, view in self.windows.items():
            if urlsplit(view.get_uri() or "").path == self.path:
                window.present()
                return
        if self.origin:
            self.open_window(self.path)
            return
        self.requested.append(self.path)
        if self.server:
            return
        self.hold()
        python = Path(os.environ.get("SORIEUM_PYTHON", ROOT / ".venv/bin/python"))
        self.server = subprocess.Popen(
            [str(python), "-Es", "launcher.py", "--no-browser", "--managed"],
            cwd=ROOT,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            text=True,
            encoding="utf-8",
        )

        def read():
            origin = ""
            for line in self.server.stdout:
                if line.startswith("소리이음 "):
                    origin = line.split()[-1].rstrip("/")
                    GLib.idle_add(self.ready, origin)
            self.server.wait()
            GLib.idle_add(self.stopped)

        threading.Thread(target=read, daemon=True).start()

    def ready(self, origin):
        parsed = urlsplit(origin)
        if parsed.scheme != "http" or parsed.hostname != "127.0.0.1" or not parsed.port:
            self.server.terminate()
            return False
        self.origin = origin
        self.context = Web.WebContext.new_ephemeral()
        self.context.connect("download-started", self.on_download)
        for path in dict.fromkeys(self.requested):
            self.open_window(path)
        self.requested.clear()
        self.release()
        return False

    def stopped(self):
        if not self.exiting:
            message(
                self.get_active_window(),
                "소리이음 서버가 종료됐어요.",
                "앱을 다시 열어 주세요. 문제가 반복되면 터미널에서 sorieum --doctor로 설치 상태를 확인하세요.",
            )
            self.quit()
        return False

    def open_window(self, path):
        view = self.setup(Web.WebView.new_with_context(self.context))
        view.load_uri(self.origin + path)
        return view

    def setup(self, view):
        window = Gtk.ApplicationWindow(application=self, title=window_title(None))
        window.set_default_size(1340, 860)
        window.set_icon_name(ICON)
        window.add(view)
        self.windows[window] = view
        # WebKit's download action is asynchronous. Let the editor wait
        # for the actual write before clearing an unsaved-project warning.
        view.get_user_content_manager().add_script(
            Web.UserScript.new(
                "window.sorieumSaveFeedback = true;",
                Web.UserContentInjectedFrames.TOP_FRAME,
                Web.UserScriptInjectionTime.START,
                None,
                None,
            )
        )
        config = view.get_settings()
        config.set_enable_webaudio(True)
        config.set_enable_media_stream(True)
        view.connect("create", self.create_popup)
        view.connect("decide-policy", self.policy)
        view.connect("permission-request", self.permission)
        view.connect(
            "notify::title",
            lambda widget, _: window.set_title(window_title(widget.get_title())),
        )
        view.connect(
            "web-process-terminated",
            lambda *_: message(
                window,
                "편집기를 열지 못했어요.",
                "앱을 다시 실행하거나 터미널에서 sorieum --browser를 사용하세요.",
            ),
        )

        # Let the web document raise its unsaved-project prompt before closing.
        def close(*_):
            view.try_close()
            return True

        window.connect("delete-event", close)
        view.connect("close", lambda *_: window.destroy())
        window.connect("destroy", lambda *_: self.windows.pop(window, None))
        window.show_all()
        return view

    def create_popup(self, view, action):
        uri = action.get_request().get_uri()
        if uri and uri.startswith(self.origin + "/"):
            return self.setup(Web.WebView.new_with_related_view(view))
        self.open_external(action)
        return None

    def open_external(self, action):
        url = action.get_request().get_uri()
        parts = urlsplit(url)
        if (
            action.is_user_gesture()
            and parts.scheme == "https"
            and parts.hostname
            in (
                "chiaki.ch",
                "versilian-studios.com",
                "www.gugak.go.kr",
                "www.kogl.or.kr",
            )
        ):
            Gio.AppInfo.launch_default_for_uri(url, None)

    def policy(self, view, decision, kind):
        if kind not in (
            Web.PolicyDecisionType.NAVIGATION_ACTION,
            Web.PolicyDecisionType.NEW_WINDOW_ACTION,
        ):
            return False
        action = decision.get_navigation_action()
        uri = action.get_request().get_uri()
        if (
            uri.startswith((self.origin + "/", "blob:" + self.origin + "/"))
            or uri == "about:blank"
        ):
            return False
        decision.ignore()
        self.open_external(action)
        return True

    def permission(self, view, request):
        # No capture at startup. Permission requests only arise in the recorder
        # after pressing its microphone button. The HTTP policy disallows video.
        if not isinstance(
            request, Web.UserMediaPermissionRequest
        ) or view.get_uri() not in {self.origin + p for p in ("/", "/hum", "/record")}:
            request.deny()
            return True
        if message(
            view.get_toplevel(),
            "소리이음에서 마이크를 사용할까요?",
            "입력 확인과 녹음에 마이크를 사용해요. 처리는 이 기기 안에서 이루어져요.",
            True,
        ):
            request.allow()
        else:
            request.deny()
        return True

    def on_download(self, context, download):
        download.connect("decide-destination", self.save_as)
        result = "saved"

        def failed(item, error):
            nonlocal result
            if error.matches(
                Web.download_error_quark(), Web.DownloadError.CANCELLED_BY_USER
            ):
                result = "cancelled"
                return
            result = "failed"
            message(
                self.get_active_window(), "파일을 저장하지 못했어요.", error.message
            )

        def finished(item):
            # 'finished' also fires after 'failed'. Match the opaque blob URL
            # only, never expose the chosen filesystem path to the page.
            uri = item.get_request().get_uri()
            if not uri.startswith("blob:" + self.origin + "/"):
                return
            detail = json.dumps({"url": uri, "result": result})
            js = (
                "window.dispatchEvent(new CustomEvent('sorieum-save',{detail:"
                + detail
                + "}))"
            )
            for view in list(self.windows.values()):
                if (view.get_uri() or "").startswith(self.origin + "/"):
                    view.evaluate_javascript(js, -1, None, None, None, None, None)

        download.connect("failed", failed)
        download.connect("finished", finished)

    def choose_path(self, filename):
        parent = self.get_active_window()
        dialog = Gtk.FileChooserNative.new(
            "파일 저장", parent, Gtk.FileChooserAction.SAVE, "저장", "취소"
        )
        dialog.set_do_overwrite_confirmation(True)
        default = GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_DOWNLOAD)
        if default and Path(default).is_dir():
            dialog.set_current_folder(default)
        dialog.set_current_name(Path(filename or "소리이음").name)
        try:
            if dialog.run() == Gtk.ResponseType.ACCEPT:
                return dialog.get_filename()
        finally:
            dialog.destroy()

    def save_as(self, download, filename):
        chosen = self.choose_path(filename)
        if chosen:
            download.set_allow_overwrite(True)
            download.set_destination(Path(chosen).as_uri())
        else:
            download.cancel()
        return True

    def do_shutdown(self):
        self.exiting = True
        if self.server:
            self.server.stdin.close()
            try:
                self.server.wait(timeout=2)
            except subprocess.TimeoutExpired:
                self.server.terminate()
                self.server.wait(timeout=3)
        Gtk.Application.do_shutdown(self)


if __name__ == "__main__":
    GLib.set_prgname(ID)
    GLib.set_application_name(window_title(None))
    sys.exit(Desktop().run(sys.argv))
