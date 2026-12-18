"""One ephemeral, isolated browser, no TCP display ports or persistent profile."""
import contextlib
import os
from pathlib import Path
import re
import select
import signal
import socket
import subprocess
import sys
import tempfile
import time

SOCKET = "/run/codex-browser/channel"
LIFETIME = 600
APP = re.compile(rb"https://chatgpt\.com/apps/[a-z0-9_-]+/connector_[a-zA-Z0-9_-]+")
os.umask(0o077)


def target(fd):
    data = bytearray()
    deadline = time.monotonic() + 8
    while len(data) < 512 and time.monotonic() < deadline:
        if not select.select([fd], [], [], 1)[0]:
            continue
        c = os.read(fd, 1)
        if not c:
            return
        if c == b"\n":
            if APP.fullmatch(data):
                return data.decode("ascii")
            return
        data.extend(c)


def write(fd, chunk):
    while chunk:
        sent = os.write(fd, chunk)
        if sent <= 0:
            raise BrokenPipeError()
        chunk = chunk[sent:]


@contextlib.contextmanager
def applications(env):
    children = []
    def start(*args):
        p = subprocess.Popen(args, env=env, stdin=subprocess.DEVNULL,
                             stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                             start_new_session=True)
        children.append(p)
        return p
    try:
        yield start
    finally:
        for sig in (signal.SIGTERM, signal.SIGKILL):
            for child in reversed(children):
                with contextlib.suppress(ProcessLookupError):
                    os.killpg(child.pid, sig)
            if sig == signal.SIGTERM:
                time.sleep(.25)
        for child in children:
            with contextlib.suppress(subprocess.TimeoutExpired):
                child.wait(timeout=1)


def session(source, sink):
    address = target(source)
    if not address:
        return
    with tempfile.TemporaryDirectory(prefix="login-") as tmp:
        env = {"HOME": tmp, "DISPLAY": ":91", "PATH": "/usr/bin:/bin",
               "LANG": "C.UTF-8", "XDG_RUNTIME_DIR": tmp, "MOZ_ENABLE_WAYLAND": "0"}
        profile = Path(tmp, "profile")
        profile.mkdir()
        profile.joinpath("user.js").write_text(
            'user_pref("signon.rememberSignons",false);\n'
            'user_pref("browser.shell.checkDefaultBrowser",false);\n'
            'user_pref("browser.startup.homepage_override.mstone","ignore");\n'
            'user_pref("browser.aboutwelcome.enabled",false);\n'
            'user_pref("browser.newtabpage.enabled",false);\n'
            'user_pref("browser.privatebrowsing.autostart",true);\n'
            'user_pref("browser.sessionstore.resume_from_crash",false);\n'
            'user_pref("browser.tabs.warnOnClose",false);\n'
            'user_pref("datareporting.policy.dataSubmissionPolicyBypassNotification",true);\n'
        )
        endpoint = tmp + "/rfb"
        with applications(env) as start, socket.socket(socket.AF_UNIX) as display:
            x = start("Xtigervnc", ":91", "-geometry", "1024x760", "-depth", "24",
                      "-SecurityTypes", "None", "-localhost", "-rfbport", "-1",
                      "-rfbunixpath", endpoint, "-rfbunixmode", "0600", "-nolisten", "tcp",
                      "-AcceptCutText=0", "-SendCutText=0", "-MaxConnectionTime", str(LIFETIME))
            for _ in range(100):
                if x.poll() is not None:
                    raise RuntimeError("display startup")
                if os.path.exists(endpoint):
                    break
                time.sleep(.05)
            display.connect(endpoint)
            start("matchbox-window-manager", "-use_titlebar", "no")
            browser = start("firefox-esr", "--no-remote", "--profile", str(profile), address)
            end = time.monotonic()+LIFETIME
            remote = display.fileno()
            while time.monotonic()<end and browser.poll() is None:
                for fd in select.select([source,remote], [], [], 1)[0]:
                    data = os.read(fd,65536)
                    if not data:
                        return
                    write(sink if fd==remote else remote, data)


def run(source, sink):
    signal.alarm(LIFETIME+20)
    try:
        session(source, sink)
    except (OSError, RuntimeError, TimeoutError) as exc:
        print("Browser session ended:", type(exc).__name__, file=sys.stderr)
    finally:
        signal.alarm(0)


def timeout(*_):
    raise TimeoutError()


if __name__=="__main__":
    signal.signal(signal.SIGALRM,timeout)
    if "--stdio" in sys.argv:
        run(0,1)
    else:
        Path(SOCKET).unlink(missing_ok=True)
        with socket.socket(socket.AF_UNIX) as server:
            server.bind(SOCKET)
            server.listen(1)
            while True:
                connection,_=server.accept()
                with connection:
                    run(connection.fileno(),connection.fileno())
