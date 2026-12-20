"use strict";
/* ================================================================
   Saturn Notebook — Python engine worker (Phase 1B)
   Pyodide runs entirely in this Web Worker so the UI never freezes
   and runaway code can be interrupted (SharedArrayBuffer) or the
   worker hard-killed and restarted. Communication is id-based RPC
   over postMessage; streaming output and input() requests are
   events from worker to UI.
   ================================================================ */
importScripts("pyodide/pyodide.js");

let pyodide = null;
let interruptBuf = null;    // Int32Array(1) over SharedArrayBuffer
let inputControl = null;    // Int32Array(2): [state, byteLength]
let inputData = null;       // Uint8Array(64KB) UTF-8 payload
let hasBridge = false;      // native AndroidBridge input path available
let inputSeq = 0;

const RUNNER_PY = `
import ast as __ast, sys as __sys, io as __io, json as __json
import traceback as __tb, base64 as __b64, inspect as __inspect
import builtins as __builtins
import warnings as __warnings
__warnings.filterwarnings(
    "ignore", message=r".*FigureCanvasAgg is non-interactive.*")

__shadow_displays__ = []

def __shadow_describe__(obj):
    if obj is None:
        return None
    html_fn = getattr(obj, "_repr_html_", None)
    if callable(html_fn):
        try:
            html = html_fn()
            if html:
                return {"kind": "html", "html": str(html)}
        except Exception:
            pass
    png_fn = getattr(obj, "_repr_png_", None)
    if callable(png_fn):
        try:
            data = png_fn()
            if data:
                if isinstance(data, tuple):
                    data = data[0]
                return {"kind": "img", "b64": __b64.b64encode(data).decode()}
        except Exception:
            pass
    return {"kind": "result", "text": repr(obj)}

def __shadow_display__(*objs):
    for o in objs:
        d = __shadow_describe__(o)
        if d:
            __shadow_displays__.append(d)

__builtins__.display = __shadow_display__

# --- Arabic shaping (pure Python): presentation forms + simple BiDi ---
import unicodedata as __ud
__shadow_forms__ = {}
for __cp in range(0xFB50, 0x10000):
    __d = __ud.decomposition(chr(__cp))
    if __d.startswith("<"):
        __p = __d.split()
        if len(__p) == 2:
            __shadow_forms__.setdefault(
                chr(int(__p[1], 16)), {})[__p[0].strip("<>")] = chr(__cp)
__shadow_lam_alef__ = {
    "\u0622": ("\ufef5", "\ufef6"), "\u0623": ("\ufef7", "\ufef8"),
    "\u0625": ("\ufef9", "\ufefa"), "\u0627": ("\ufefb", "\ufefc"),
}
def __shadow_is_arabic__(__ch):
    return "\u0600" <= __ch <= "\u06ff" or "\ufb50" <= __ch <= "\ufeff"
def __shadow_transparent__(__ch):
    return "\u064b" <= __ch <= "\u0652" or __ch == "\u0670"
def __shadow_joins_prev__(__ch):
    __f = __shadow_forms__.get(__ch, {})
    return "final" in __f or "medial" in __f
def __shadow_joins_next__(__ch):
    __f = __shadow_forms__.get(__ch, {})
    return "initial" in __f or "medial" in __f or __ch == "\u0640"
def __shadow_shape_run__(__text):
    __out = []
    __i = 0
    while __i < len(__text):
        __ch = __text[__i]
        if __shadow_transparent__(__ch) or __ch not in __shadow_forms__:
            __out.append(__ch)
            __i += 1
            continue
        # previous / next joining neighbours (skipping marks)
        __prev = None
        for __j in range(__i - 1, -1, -1):
            if not __shadow_transparent__(__text[__j]):
                __prev = __text[__j]
                break
        __next = None
        for __j in range(__i + 1, len(__text)):
            if not __shadow_transparent__(__text[__j]):
                __next = __text[__j]
                break
        __join_prev = (__prev is not None
                       and __shadow_joins_next__(__prev)
                       and __shadow_joins_prev__(__ch))
        # lam-alef ligature
        if __ch == "\u0644" and __next in __shadow_lam_alef__:
            __iso, __fin = __shadow_lam_alef__[__next]
            __out.append(__fin if __join_prev else __iso)
            __i += 1
            while __i < len(__text) and __shadow_transparent__(__text[__i]):
                __out.append(__text[__i])
                __i += 1
            __i += 1  # skip the alef
            continue
        __join_next = (__next is not None
                       and __shadow_joins_next__(__ch)
                       and __shadow_joins_prev__(__next))
        __f = __shadow_forms__[__ch]
        if __join_prev and __join_next:
            __out.append(__f.get("medial", __ch))
        elif __join_prev:
            __out.append(__f.get("final", __ch))
        elif __join_next:
            __out.append(__f.get("initial", __ch))
        else:
            __out.append(__f.get("isolated", __ch))
        __i += 1
    # reverse clusters (base + trailing marks) for RTL display
    __clusters = []
    for __ch in __out:
        if __shadow_transparent__(__ch) and __clusters:
            __clusters[-1] += __ch
        else:
            __clusters.append(__ch)
    return "".join(reversed(__clusters))
def __shadow_reshape__(__text):
    if not any(__shadow_is_arabic__(__c) for __c in __text):
        return __text
    if any("\ufb50" <= __c <= "\ufeff" for __c in __text):
        return __text  # already shaped
    __runs = []
    for __ch in __text:
        __kind = "ar" if (__shadow_is_arabic__(__ch)
                          or __shadow_transparent__(__ch)) else "other"
        if __runs and __runs[-1][0] == __kind:
            __runs[-1][1] += __ch
        else:
            __runs.append([__kind, __ch])
    __parts = [__shadow_shape_run__(__r[1]) if __r[0] == "ar" else __r[1]
               for __r in reversed(__runs)]
    return "".join(__parts)
def __shadow_arabize_fig__(__fig):
    try:
        from matplotlib.text import Text as __Text
        from matplotlib.ticker import FixedFormatter as __FixedFormatter
        from matplotlib.ticker import FuncFormatter as __FuncFormatter
    except Exception:
        return
    # Tick labels are rewritten from the axis Formatter at draw/savefig
    # time, wiping set_text() edits, so reshape at the Formatter level.
    for __ax in __fig.axes:
        for __axis in (__ax.xaxis, __ax.yaxis):
            try:
                __fmt = __axis.get_major_formatter()
                if isinstance(__fmt, __FixedFormatter):
                    __orig = getattr(__fmt, "__shadow_orig_seq__", None)
                    if __orig is None:
                        __orig = list(__fmt.seq)
                        __fmt.__shadow_orig_seq__ = __orig
                    __fmt.seq = [__shadow_reshape__(str(__s))
                                 for __s in __orig]
                elif (not getattr(__fmt, "__shadow_wrapped__", False)
                      and any(__shadow_is_arabic__(__c)
                              for __lab in __axis.get_majorticklabels()
                              for __c in __lab.get_text())):
                    __inner = __fmt
                    def __wrapped(__x, __pos=None, __f=__inner):
                        return __shadow_reshape__(str(__f(__x, __pos)))
                    __new_fmt = __FuncFormatter(__wrapped)
                    __new_fmt.__shadow_wrapped__ = True
                    __axis.set_major_formatter(__new_fmt)
            except Exception:
                pass
    for __t in __fig.findobj(match=__Text):
        try:
            __orig = getattr(__t, "__shadow_orig_text__", None)
            if __orig is None:
                __orig = __t.get_text()
                __t.__shadow_orig_text__ = __orig
            if __orig and any(__shadow_is_arabic__(__c) for __c in __orig):
                __t.set_text(__shadow_reshape__(__orig))
                # pandas rotates category labels vertical; Arabic reads
                # badly that way, so keep Arabic labels horizontal.
                if __t.get_rotation() not in (0, 0.0):
                    __t.set_rotation(0)
                    __t.set_ha("center")
                    __t.set_va("top")
        except Exception:
            pass
def __shadow_register_arabic_font__():
    try:
        import matplotlib as __mpl
        from matplotlib import font_manager as __fm
        __fm.fontManager.addfont("/tmp/arabic.ttf")
        __mpl.rcParams["font.family"] = "sans-serif"
        __mpl.rcParams["font.sans-serif"] = [
            "Noto Sans Arabic", "DejaVu Sans"]
        __mpl.rcParams["axes.unicode_minus"] = False
    except Exception:
        pass

def __shadow_capture_figs__():
    __plt = __sys.modules.get("matplotlib.pyplot")
    if __plt is None:
        return
    for __num in list(__plt.get_fignums()):
        __fig = __plt.figure(__num)
        __shadow_arabize_fig__(__fig)
        __buf = __io.BytesIO()
        __fig.savefig(__buf, format="png", dpi=130, bbox_inches="tight")
        __shadow_displays__.append(
            {"kind": "img",
             "b64": __b64.b64encode(__buf.getvalue()).decode()})
    __plt.close("all")

def __shadow_plt_show__(*__a, **__k):
    # Agg has no window: capture open figures inline, in order,
    # so repeated plt.show() calls each produce their figure.
    __shadow_capture_figs__()

def __shadow_patch_pyplot__():
    __plt = __sys.modules.get("matplotlib.pyplot")
    if __plt is not None and getattr(__plt, "__shadow_patched__", False) is False:
        __plt.show = __shadow_plt_show__
        __plt.__shadow_patched__ = True
        __shadow_register_arabic_font__()

class __ShadowImportHook__:
    # Patch pyplot.show right after matplotlib finishes importing,
    # whenever in the cell that import happens.
    def find_spec(self, name, path=None, target=None):
        if not name.startswith("matplotlib"):
            return None
        import importlib.machinery as __ilm
        __spec = __ilm.PathFinder.find_spec(name, path)
        if __spec is None or __spec.loader is None:
            return None
        __orig_exec = __spec.loader.exec_module
        def __exec(__mod, __orig=__orig_exec, __name=name):
            __orig(__mod)
            # Only after pyplot itself finished loading, or its own
            # definitions would overwrite the patch.
            if __name == "matplotlib.pyplot":
                __shadow_patch_pyplot__()
        __spec.loader.exec_module = __exec
        return __spec
__sys.meta_path.insert(0, __ShadowImportHook__())

def __shadow_input__(prompt=""):
    if not globals().get("__shadow_input_available__"):
        raise RuntimeError(
            "input() needs SharedArrayBuffer, which this WebView does not "
            "provide. Please update Android System WebView. / "
            "تتطلب دالة input() تحديث Android System WebView على جهازك.")
    value = __shadow_prompt__(str(prompt) if prompt else "إدخال:")
    if value is None:
        raise KeyboardInterrupt("تم إلغاء الإدخال")
    print(str(prompt) + str(value))
    return str(value)

__builtins__.input = __shadow_input__

def __shadow_complete__(__expr):
    # Attribute names for a dotted expression, e.g. "df" or "pd.DataFrame".
    # The JS side only ever sends identifier/dotted names.
    try:
        __obj = eval(__expr, globals())
    except Exception:
        return __json.dumps([])
    try:
        __names = [n for n in dir(__obj) if not n.startswith("__")]
    except Exception:
        __names = []
    return __json.dumps(__names)

def __shadow_globals__():
    return __json.dumps([n for n in globals()
                         if not n.startswith("_")])

def __shadow_strip_magics__(__src):
    # Replace magic lines with blank lines (keeps traceback line numbers),
    # but never touch lines inside triple-quoted strings.
    __lines = []
    __triple = None  # active triple-quote delimiter, if any
    for __line in __src.splitlines():
        __starts_in_string = __triple is not None
        # Update triple-quote state by scanning this line.
        __i = 0
        while __i < len(__line):
            if __triple:
                if __line[__i] == chr(92):
                    __i += 2  # escaped char cannot close the string
                    continue
                if __line.startswith(__triple, __i):
                    __i += 3
                    __triple = None
                else:
                    __i += 1
                continue
            __ch = __line[__i]
            if __ch == "#":
                break
            if __line.startswith('"""', __i) or __line.startswith("'''", __i):
                __triple = __line[__i:__i + 3]
                __i += 3
                continue
            if __ch == '"' or __ch == "'":
                __q = __ch
                __i += 1
                while __i < len(__line) and __line[__i] != __q:
                    if __line[__i] == chr(92):
                        __i += 1
                    __i += 1
            __i += 1
        if __starts_in_string:
            __lines.append(__line)
            continue
        __s = __line.strip()
        if __s.startswith("%matplotlib"):
            __lines.append("")
        elif __s.startswith("%pip") or __s.startswith("!pip"):
            print("Note: install libraries from the Libraries button, "
                  "so you see the download size first."
                  if globals().get("__shadow_lang__") == "en" else
                  "ملاحظة: تُثبَّت المكتبات من «المكتبات» "
                  "لعرض حجم التنزيل قبل بدئه.")
            __lines.append("")
        elif __s.startswith("%") or __s.startswith("!"):
            print(("Note: this magic is not supported in the educational "
                   "edition: " if globals().get("__shadow_lang__") == "en"
                   else "ملاحظة: هذا الأمر السحري غير مدعوم في النسخة التعليمية: ")
                  + __s)
            __lines.append("")
        else:
            __lines.append(__line)
    return "\\n".join(__lines)

class __ShadowStream__:
    # stdout/stderr wrapper: streams live to the UI (throttled in JS)
    # and caps total output so a runaway print loop cannot kill the
    # WebView. Final text is what gets saved in cell.outputs.
    CAP_CHARS = 80 * 1024
    CAP_LINES = 500
    def __init__(self, kind):
        self.kind = kind
        self.parts = []
        self.chars = 0
        self.lines = 0
        self.capped = False
    def write(self, text):
        if not text:
            return 0
        text = str(text)
        if self.capped:
            return len(text)
        self.chars += len(text)
        self.lines += text.count("\\n")
        if self.chars > self.CAP_CHARS or self.lines > self.CAP_LINES:
            keep = text[:max(0, self.CAP_CHARS - (self.chars - len(text)))]
            # also cap by remaining lines, e.g. print("hi" + chr(10)) * N
            lines_before = self.lines - text.count(chr(10))
            allowed = max(0, self.CAP_LINES - lines_before)
            if keep.count(chr(10)) > allowed:
                parts = keep.split(chr(10))[:allowed]
                keep = chr(10).join(parts)
                if allowed:
                    keep += chr(10)
            if keep:
                self.parts.append(keep)
                __shadow_stream__(self.kind, keep)
            notice = ("\\n… اختُصرت بقية المخرجات للحفاظ على أداء الجهاز"
                      if globals().get("__shadow_lang__") != "en" else
                      "\\n… remaining output truncated to keep the device responsive")
            self.parts.append(notice)
            __shadow_stream__(self.kind, notice)
            self.capped = True
            return len(text)
        self.parts.append(text)
        __shadow_stream__(self.kind, text)
        return len(text)
    def flush(self):
        pass
    def getvalue(self):
        return "".join(self.parts)

async def __shadow_run__(__src):
    global __shadow_displays__
    __shadow_displays__ = []
    __shadow_patch_pyplot__()
    __out, __err = __ShadowStream__("stdout"), __ShadowStream__("stderr")
    __result = None
    __error = None
    __images = []

    # Redirect FIRST so magic notices land in the cell output.
    __old_out, __old_err = __sys.stdout, __sys.stderr
    __sys.stdout, __sys.stderr = __out, __err
    try:
        __src = __shadow_strip_magics__(__src)
    except Exception:
        pass
    try:
        __tree = __ast.parse(__src, filename="<cell>")
        __g = globals()
        __body = __tree.body
        __last = None
        if __body and isinstance(__body[-1], __ast.Expr):
            __last = __body[-1]
            __body = __body[:-1]
        if __body:
            __mod = __ast.Module(body=__body, type_ignores=[])
            __ast.fix_missing_locations(__mod)
            __code = compile(__mod, "<cell>", "exec",
                             flags=__ast.PyCF_ALLOW_TOP_LEVEL_AWAIT)
            __r = eval(__code, __g)
            if __inspect.isawaitable(__r):
                await __r
        if __last is not None:
            __expr = __ast.Expression(body=__last.value)
            __ast.fix_missing_locations(__expr)
            __code = compile(__expr, "<cell>", "eval",
                             flags=__ast.PyCF_ALLOW_TOP_LEVEL_AWAIT)
            __val = eval(__code, __g)
            if __inspect.isawaitable(__val):
                __val = await __val
            # get_source_segment excludes a trailing ";" — inspect the
            # rest of the node's last line instead (ignoring comments).
            __src_lines = __src.splitlines()
            __tail = ""
            if __last.end_lineno and __last.end_lineno <= len(__src_lines):
                # end_col_offset counts UTF-8 bytes, not characters.
                __line_b = __src_lines[
                    __last.end_lineno - 1].encode("utf-8")
                __tail = __line_b[
                    __last.end_col_offset or 0:].decode("utf-8", "ignore")
            __tail = __tail.split("#", 1)[0]
            if ";" not in __tail:
                __result = __shadow_describe__(__val)
        # Capture matplotlib figures, like Jupyter inline backend
        __plt = __sys.modules.get("matplotlib.pyplot")
        if __plt is not None:
            for __num in list(__plt.get_fignums()):
                __fig = __plt.figure(__num)
                __shadow_arabize_fig__(__fig)
                __buf = __io.BytesIO()
                __fig.savefig(__buf, format="png", dpi=130,
                              bbox_inches="tight")
                __images.append(__b64.b64encode(__buf.getvalue()).decode())
            __plt.close("all")
    except BaseException:
        __raw = __tb.format_exc()
        __keep = []
        for __l in __raw.splitlines():
            if "pyodide" in __l or "_pyodide" in __l or "__shadow_run__" in __l:
                continue
            __keep.append(__l)
        __error = "\\n".join(__keep).strip()
    finally:
        __sys.stdout, __sys.stderr = __old_out, __old_err

    return __json.dumps({
        "stdout": __out.getvalue(),
        "stderr": __err.getvalue(),
        "displays": __shadow_displays__,
        "result": __result,
        "images": __images,
        "error": __error,
    })
`;

// ---- streaming output, throttled to ~60ms per kind ----
const streamState = {
  stdout: {buf: "", last: 0},
  stderr: {buf: "", last: 0},
};
function shadowStream(kind, text) {
  const st = streamState[kind];
  if (!st) return;
  st.buf += text;
  const now = Date.now();
  if (now - st.last >= 60 || st.buf.length > 8192) {
    st.last = now;
    const chunk = st.buf;
    st.buf = "";
    self.postMessage({type: "event", event: "stream", kind, text: chunk});
  }
}
function flushStreams() {
  for (const kind of ["stdout", "stderr"]) {
    const st = streamState[kind];
    if (st.buf) {
      self.postMessage({type: "event", event: "stream",
                        kind, text: st.buf});
      st.buf = "";
    }
    st.last = 0;
  }
}

// ---- input(): block on Atomics.wait until the UI answers ----
function shadowPrompt(prompt) {
  flushStreams();  // any print() before input() shows immediately
  if (inputControl && inputData) {
    Atomics.store(inputControl, 0, 0);
    Atomics.store(inputControl, 1, 0);
    self.postMessage({type: "event", event: "input_request",
                      prompt: String(prompt || "")});
    Atomics.wait(inputControl, 0, 0);
    const state = Atomics.load(inputControl, 0);
    if (state !== 1) return null;  // cancelled -> KeyboardInterrupt
    const len = Math.min(Atomics.load(inputControl, 1), inputData.length);
    const bytes = new Uint8Array(len);
    bytes.set(inputData.subarray(0, len));
    Atomics.store(inputControl, 0, 0);
    return new TextDecoder("utf-8").decode(bytes);
  }
  if (hasBridge) {
    // Android WebView has no SharedArrayBuffer: block on a synchronous
    // XHR that the native side holds open until the user answers.
    const id = Date.now() + "-" + (++inputSeq);
    const q = "/__input?id=" + encodeURIComponent(id)
      + "&prompt=" + encodeURIComponent(String(prompt || "").slice(0, 2000));
    try {
      const xhr = new XMLHttpRequest();
      xhr.open("GET", q, false);
      xhr.send();
      const res = JSON.parse(xhr.responseText || "{}");
      return res.ok ? String(res.value ?? "") : null;
    } catch (e) {
      return null;
    }
  }
  return null;
}

async function boot() {
  pyodide = await loadPyodide({indexURL: "pyodide/"});
  try { pyodide.FS.mkdir("/data"); } catch (e) {}
  try { pyodide.FS.mkdir("/output"); } catch (e) {}
  // Agg backend: WebAgg needs `document`, which a Worker does not have.
  pyodide.runPython(
    "import os; os.environ['MPLBACKEND'] = 'Agg'; os.chdir('/output')");
  try {
    const fontBuf = await (await fetch(
      "fonts/NotoSansArabic-Regular.ttf")).arrayBuffer();
    pyodide.FS.writeFile("/tmp/arabic.ttf", new Uint8Array(fontBuf));
  } catch (e) { /* Arabic labels fall back to DejaVu */ }
  pyodide.globals.set("__shadow_prompt__", shadowPrompt);
  pyodide.globals.set("__shadow_stream__", shadowStream);
  pyodide.globals.set("__shadow_input_available__",
                      !!(inputControl && inputData) || hasBridge);
  if (interruptBuf) {
    try { pyodide.setInterruptBuffer(interruptBuf); } catch (e) {}
  }
  await pyodide.runPythonAsync(RUNNER_PY);
  return pyodide.runPython("import sys; sys.version.split()[0]");
}

const handlers = {
  async boot() {
    return {version: await boot()};
  },
  async run({source, lang}) {
    pyodide.globals.set("__shadow_src__", source);
    pyodide.globals.set("__shadow_lang__", lang);
    try {
      const raw = await pyodide.runPythonAsync(
        "await __shadow_run__(__shadow_src__)");
      return JSON.parse(raw);
    } finally {
      flushStreams();
    }
  },
  async loadPackage({name, files, names}) {
    // Wheel packages (openpyxl) install from the on-device cache:
    // same-origin URLs the Android shell serves from pkgcache.
    // `names` loads several packages in one call so Pyodide can
    // unpack them in parallel instead of one after another.
    const target = names && names.length ? names
      : files && files.length ? files.map(f => "pyodide/" + f) : name;
    await pyodide.loadPackage(target, {
      messageCallback: m => self.postMessage(
        {type: "event", event: "pkgMessage",
         name: name || (names || []).join(", "), message: m}),
    });
    return true;
  },
  async micropipInstall({name}) {
    await pyodide.loadPackage("micropip", {
      messageCallback: m => self.postMessage(
        {type: "event", event: "pkgMessage", name, message: m}),
    });
    const micropip = pyodide.pyimport("micropip");
    await micropip.install(name);
    return true;
  },
  async importModule({name}) {
    await pyodide.runPythonAsync("import " + name);
    return true;
  },
  async complete({expr}) {
    pyodide.globals.set("__shadow_expr__", expr);
    return JSON.parse(
      pyodide.runPython("__shadow_complete__(__shadow_expr__)"));
  },
  async globals() {
    return JSON.parse(pyodide.runPython("__shadow_globals__()"));
  },
  async fsWrite({path, bytes}) {
    pyodide.FS.writeFile(path, new Uint8Array(bytes));
    return true;
  },
  async fsList({dir}) {
    const out = [];
    for (const name of pyodide.FS.readdir(dir)) {
      if (name === "." || name === "..") continue;
      try {
        const st = pyodide.FS.stat(dir + "/" + name);
        if (pyodide.FS.isFile(st.mode))
          out.push({name, size: st.size, mtime: st.mtime});
      } catch (e) {}
    }
    return out;
  },
  async fsDelete({path}) {
    try { pyodide.FS.unlink(path); } catch (e) {}
    return true;
  },
  async fsRead({path}) {
    const bytes = pyodide.FS.readFile(path);
    return {bytes: bytes.buffer.slice(
      bytes.byteOffset, bytes.byteOffset + bytes.byteLength)};
  },
};

self.onmessage = async e => {
  const msg = e.data || {};
  if (msg.type === "setBuffers") {
    interruptBuf = msg.interrupt || null;
    inputControl = msg.inputControl || null;
    inputData = msg.inputData || null;
    hasBridge = !!msg.hasBridge;
    if (pyodide) {
      if (interruptBuf) {
        try { pyodide.setInterruptBuffer(interruptBuf); } catch (err) {}
      }
      try {
        pyodide.globals.set("__shadow_input_available__",
                            !!(inputControl && inputData) || hasBridge);
      } catch (err) {}
    }
    return;
  }
  const {id, method, params} = msg;
  const handler = handlers[method];
  if (!handler) {
    self.postMessage({id, ok: false, error: "unknown method " + method});
    return;
  }
  try {
    const result = await handler(params || {});
    const transfer = result && result.bytes instanceof ArrayBuffer
      ? [result.bytes] : [];
    self.postMessage({id, ok: true, result}, transfer);
  } catch (err) {
    self.postMessage({id, ok: false,
                      error: String(err && err.message || err)});
  }
};
