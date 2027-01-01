"""Drives `nexus-agent` through a REAL Windows pseudo console (ConPTY), not a pipe.

Usage: python tools/tty-passphrase-test.py <node.exe> <cli.js> <agent home> <project dir>
Exit code 0 = every check passed. Standard library only. Test passphrases, never real ones.
"""
import ctypes as C
import ctypes.wintypes as W
import re
import subprocess
import sys
import threading
import time

k = C.WinDLL("kernel32", use_last_error=True)


class COORD(C.Structure):
    _fields_ = [("X", W.SHORT), ("Y", W.SHORT)]


class STARTUPINFO(C.Structure):
    _fields_ = [("cb", W.DWORD), ("r1", W.LPWSTR), ("desktop", W.LPWSTR), ("title", W.LPWSTR)] + [
        (n, W.DWORD) for n in ("x", "y", "xs", "ys", "xc", "yc", "fill", "flags")
    ] + [("show", W.WORD), ("cb2", W.WORD), ("r2", C.c_void_p), ("hin", W.HANDLE), ("hout", W.HANDLE), ("herr", W.HANDLE)]


class STARTUPINFOEX(C.Structure):
    _fields_ = [("si", STARTUPINFO), ("attrs", C.c_void_p)]


class PROCESS_INFORMATION(C.Structure):
    _fields_ = [("process", W.HANDLE), ("thread", W.HANDLE), ("pid", W.DWORD), ("tid", W.DWORD)]


k.CreatePipe.argtypes = [C.POINTER(W.HANDLE), C.POINTER(W.HANDLE), C.c_void_p, W.DWORD]
k.CreatePseudoConsole.argtypes = [COORD, W.HANDLE, W.HANDLE, W.DWORD, C.POINTER(C.c_void_p)]
k.CreatePseudoConsole.restype = C.c_long
k.ClosePseudoConsole.argtypes = [C.c_void_p]
k.InitializeProcThreadAttributeList.argtypes = [C.c_void_p, W.DWORD, W.DWORD, C.POINTER(C.c_size_t)]
k.UpdateProcThreadAttribute.argtypes = [C.c_void_p, W.DWORD, C.c_size_t, C.c_void_p, C.c_size_t, C.c_void_p, C.c_void_p]
k.CreateProcessW.argtypes = [W.LPCWSTR, W.LPWSTR, C.c_void_p, C.c_void_p, W.BOOL, W.DWORD, C.c_void_p, W.LPCWSTR, C.c_void_p, C.c_void_p]
k.ReadFile.argtypes = [W.HANDLE, C.c_void_p, W.DWORD, C.POINTER(W.DWORD), C.c_void_p]
k.WriteFile.argtypes = [W.HANDLE, C.c_void_p, W.DWORD, C.POINTER(W.DWORD), C.c_void_p]
k.WaitForSingleObject.argtypes = [W.HANDLE, W.DWORD]
k.GetExitCodeProcess.argtypes = [W.HANDLE, C.POINTER(W.DWORD)]
k.TerminateProcess.argtypes = [W.HANDLE, W.UINT]


def check(ok, what):
    if not ok:
        raise OSError(f"{what} failed: {C.get_last_error()}")


class Terminal:
    def __init__(self, argv):
        in_read, self.input, self.output, out_write = W.HANDLE(), W.HANDLE(), W.HANDLE(), W.HANDLE()
        check(k.CreatePipe(C.byref(in_read), C.byref(self.input), None, 0), "CreatePipe")
        check(k.CreatePipe(C.byref(self.output), C.byref(out_write), None, 0), "CreatePipe")
        self.console = C.c_void_p()
        check(k.CreatePseudoConsole(COORD(200, 50), in_read, out_write, 0, C.byref(self.console)) == 0, "CreatePseudoConsole")
        size = C.c_size_t()
        k.InitializeProcThreadAttributeList(None, 1, 0, C.byref(size))
        self.attrs = C.create_string_buffer(size.value)
        check(k.InitializeProcThreadAttributeList(self.attrs, 1, 0, C.byref(size)), "attribute list")
        check(k.UpdateProcThreadAttribute(self.attrs, 0, 0x00020016, self.console, C.sizeof(C.c_void_p), None, None), "pseudo console attribute")
        si = STARTUPINFOEX()
        si.si.cb = C.sizeof(si)
        si.si.flags = 0x100  # STARTF_USESTDHANDLES with null handles: never inherit the parent's pipes
        si.attrs = C.cast(self.attrs, C.c_void_p)
        self.pi = PROCESS_INFORMATION()
        cmd = C.create_unicode_buffer(subprocess.list2cmdline(argv))
        check(k.CreateProcessW(None, cmd, None, None, False, 0x00080000, None, None, C.byref(si), C.byref(self.pi)), "CreateProcess")
        k.CloseHandle(in_read)
        k.CloseHandle(out_write)
        self.text = ""
        self.pos = 0
        threading.Thread(target=self._read, daemon=True).start()

    def _read(self):
        buf, n = C.create_string_buffer(4096), W.DWORD()
        while k.ReadFile(self.output, buf, len(buf), C.byref(n), None) and n.value:
            self.text += buf.raw[: n.value].decode("utf-8", "replace")

    def plain(self):
        return re.sub(r"\x1b\][^\x07]*\x07|\x1b\[[0-9;?]*[ -/]*[@-~]", "", self.text)

    def expect(self, needle, timeout=90):
        end = time.time() + timeout
        while time.time() < end:
            at = self.plain().find(needle, self.pos)
            if at >= 0:
                self.pos = at + len(needle)
                return
            time.sleep(0.05)
        raise AssertionError(f"did not see {needle!r}; screen so far:\n{self.plain()}")

    def type(self, s):
        time.sleep(0.3)  # let the program switch the terminal to hidden input first
        data, n = s.encode(), W.DWORD()
        check(k.WriteFile(self.input, data, len(data), C.byref(n), None), "WriteFile")

    def finish(self, timeout=120):
        if k.WaitForSingleObject(self.pi.process, timeout * 1000) != 0:
            k.TerminateProcess(self.pi.process, 1)
            raise AssertionError(f"did not exit; screen:\n{self.plain()}")
        code = W.DWORD()
        k.GetExitCodeProcess(self.pi.process, C.byref(code))
        time.sleep(0.5)
        k.ClosePseudoConsole(self.console)
        return code.value


def main(node, cli, home, project):
    good, newer, wrong = "tty passphrase 1234", "tty passphrase 5678", "not the passphrase"
    everything = []

    def run(args, steps, expect_code):
        t = Terminal([node, cli, *args, "--home", home])
        for prompt, answer in steps:
            t.expect(prompt)
            t.type(answer)
        code = t.finish()
        screen = t.plain()
        everything.append(screen)
        assert (code == 0) == expect_code, f"{args}: exit {code}\n{screen}"
        print(f"ok: {' '.join(args[:2])} -> exit {code}")
        return screen

    subprocess.run([node, cli, "init", "--hub-url", "ws://127.0.0.1:1/v1", "--hub-name", "h", "--name", "tty", "--home", home], check=True, capture_output=True, timeout=180)
    out = run(["passphrase", "set"], [("New passphrase", good + "\r"), ("Repeat it", "something else\r")], False)
    assert "differ" in out
    # Backspace must edit the hidden input.
    run(["passphrase", "set"], [("New passphrase", good + "zz\x7f\x7f\r"), ("Repeat it", good + "\r")], True)
    out = run(["project", "add", "p1", project], [("Admin passphrase", wrong + "\r")], False)
    assert "wrong passphrase" in out
    time.sleep(3)  # the failed attempt is throttled
    run(["project", "add", "p1", project], [("Admin passphrase", good + "\r")], True)
    run(["passphrase", "change"], [("Current passphrase", good + "\r"), ("New passphrase", newer + "\r"), ("Repeat it", newer + "\r")], True)
    for screen in everything:
        for secret in (good, newer, wrong, "something else"):
            assert secret not in screen, "a passphrase was echoed to the terminal"
    print("ok: nothing typed was echoed")


if __name__ == "__main__":
    main(*sys.argv[1:5])
