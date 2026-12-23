// The Python the app runs beside the user's: what runs a piece of code, lists
// the variables, hands over the figures, completes a name and finds its help. It is defined
// once, in a namespace of its own, so none of it shows up among the user's
// variables (src/python/python-runtime.js runs it).
//
// Everything here answers with plain text (JSON) or bytes: a Python object
// that crossed to JavaScript would be converted on the way, and the console
// would show something Python never would (1000.0 as 1000).

/** The name tracebacks give this code; python-runtime.js filters its frames. */
export const HELPERS_FILE = '<app-console-runner>';

export const HELPERS_SOURCE = `
import ast, builtins, collections, collections.abc, difflib, io, itertools, json, linecache, os, platform, reprlib, sys, textwrap, types, warnings
from pyodide.code import CodeRunner

# plt.show() has no window to open here: figures leave as images after the run
# (see figures below). The warning matplotlib prints for it would only confuse.
warnings.filterwarnings("ignore", message="FigureCanvasAgg is non-interactive")

_short = reprlib.Repr()
_short.maxstring = _short.maxother = 60
_short.maxlist = _short.maxtuple = _short.maxset = _short.maxdict = 4


# The name the code a run is given calls to show a value: a builtin, so it is
# never among the user's variables.
_SHOW = "__app_show_value__"


def _is_drawing(value):
    # What matplotlib hands back while a figure is drawn (plt.plot's lines,
    # plt.xlabel's text, df.plot's axes): the figure says it better.
    items = value if isinstance(value, (list, tuple)) and value else [value]
    return all(type(item).__module__.split(".")[0] == "matplotlib" for item in items)


def _show_values(module, source):
    # Every expression that stands alone at the top of the code shows its
    # value where it runs, as each line of a console would: "25 * 4" in the
    # middle of a script needs no print. Not the last statement — Pyodide
    # returns its value, which is the run's answer —, not one a ";" ends, not
    # a bare string (a docstring, a comment) and not what matplotlib returns
    # while drawing. The call keeps the line of the expression: a traceback
    # still points at it.
    lines = source.splitlines()
    for statement in module.body[:-1]:
        if not isinstance(statement, ast.Expr):
            continue
        expression = statement.value
        if isinstance(expression, ast.Constant) and (isinstance(expression.value, str) or expression.value is Ellipsis):
            continue
        line = lines[statement.end_lineno - 1].encode("utf-8")
        if line[statement.end_col_offset:].decode("utf-8", "replace").lstrip().startswith(";"):
            continue
        call = ast.Call(func=ast.Name(id=_SHOW, ctx=ast.Load()), args=[expression], keywords=[])
        statement.value = ast.copy_location(call, expression)


async def run(source, namespace, filename, shown, show=None):
    # The code as Pyodide reads it (it takes the indent common to every line
    # away), so the columns of the tree are columns of this text.
    code = textwrap.dedent(source)

    def show_value(value):
        if value is None or _is_drawing(value):
            return
        # What was printed before the value comes before it.
        sys.stdout.flush()
        sys.stderr.flush()
        show(repr(value) + "\\n")

    try:
        runner = CodeRunner(code, filename=filename, flags=ast.PyCF_ALLOW_TOP_LEVEL_AWAIT, dedent=False)
        if show is not None:
            _show_values(runner.ast, code)
            setattr(builtins, _SHOW, show_value)
        value = await runner.compile().run_async(namespace)
    except (SystemExit, KeyboardInterrupt) as leaving:
        # exit(), sys.exit() and a raised KeyboardInterrupt are meant to end a
        # program. Left alone, the event loop lets them through to the worker,
        # which dies with every variable. In a console they end the run.
        detail = "" if leaving.args in ((), (None,)) else ": " + str(leaving.args[0])
        return ["left", type(leaving).__name__, detail]
    finally:
        # So a traceback shows the line of the user's code it points at, also
        # for a function defined by an earlier run: each run has a name of
        # its own, and its source is kept under it. When the code is a piece
        # of something longer (the editor's selection), the lines are read
        # from the whole text instead: the line numbers are the editor's, and
        # a function defined further up still finds its line. Set here, after
        # Pyodide wrote its own entry and before the traceback is written.
        shown = shown or source
        linecache.cache[filename] = (len(shown), None, shown.splitlines(True), filename)
    return ["value", None if value is None else repr(value)]


def _one_line(text, limit=70):
    text = " ".join(str(text).split())
    return text if len(text) <= limit else text[: limit - 1] + "…"


def _is_numeric(dtype):
    # Real numbers and booleans: what a plot can draw. Not complex, not text.
    return getattr(dtype, "kind", "") in "biuf"


def _index_kind(index):
    kind = getattr(getattr(index, "dtype", None), "kind", "")
    if kind == "M":
        return "datetime"
    if kind in "iuf":
        return "numeric"
    return "other"


# What the last loads handed over, to tell it from what the user made: the
# array given as "t" (by identity) with the class of the file's time and its
# first instant, and the name given to df's index.
# "objects" holds what a load set in the namespace, by name: a name that
# still holds that very object is the app's, not the user's (see clear).
_LOADED = {"t": None, "kind": None, "start": None, "index": None, "objects": {}}


def _from_load(index):
    return index.name is not None and _LOADED["index"] is not None and str(index.name) == _LOADED["index"] and _index_kind(index) != "other"


def _describe(name, value):
    row = {"name": name, "type": type(value).__name__, "kind": "other", "size": "", "preview": ""}
    np = sys.modules.get("numpy")
    pd = sys.modules.get("pandas")
    try:
        if pd is not None and isinstance(value, pd.DataFrame):
            row["kind"] = "frame"
            row["size"] = f"{value.shape[0]} × {value.shape[1]}"
            row["length"] = int(value.shape[0])
            row["index"] = {"kind": _index_kind(value.index), "name": None if value.index.name is None else str(value.index.name), "loaded": _from_load(value.index)}
            columns = [{"name": str(column), "dtype": str(dtype), "numeric": _is_numeric(dtype)} for column, dtype in list(value.dtypes.items())[:200]]
            row["columns"] = columns
            row["moreColumns"] = max(0, int(value.shape[1]) - len(columns))
            row["preview"] = _one_line(", ".join(column["name"] for column in columns))
        elif pd is not None and isinstance(value, pd.Series):
            row["kind"] = "series"
            row["size"] = f"{value.shape[0]}"
            row["dtype"] = str(value.dtype)
            row["length"] = int(value.shape[0])
            row["numeric"] = _is_numeric(value.dtype)
            row["index"] = {"kind": _index_kind(value.index), "name": None if value.index.name is None else str(value.index.name), "loaded": _from_load(value.index)}
            row["preview"] = _one_line(np.array2string(value.to_numpy()[:6], precision=4, threshold=6)) if value.shape[0] else "[]"
        elif np is not None and isinstance(value, np.ndarray):
            row["kind"] = "array"
            row["size"] = " × ".join(str(n) for n in value.shape) if value.ndim else "scalar"
            row["dtype"] = str(value.dtype)
            row["shape"] = [int(n) for n in value.shape]
            row["numeric"] = _is_numeric(value.dtype)
            # Dates can be an axis, not a signal.
            row["datetime"] = value.dtype.kind == "M"
            row["loadedTime"] = value is _LOADED["t"]
            # A column vector is a signal too; anything else with two sizes is a table.
            if value.ndim == 1 or (value.ndim == 2 and value.shape[1] == 1):
                row["length"] = int(value.shape[0])
            row["preview"] = _one_line(np.array2string(value.ravel()[:6], precision=4, threshold=6)) if value.size else "[]"
        elif isinstance(value, Signals):
            # The signals loaded from the app: a table by another name.
            row["kind"] = "signals"
            row["size"] = str(len(value))
            columns = [{"name": name, "dtype": str(array.dtype), "numeric": True} for name, array in list(value.items())[:200]]
            row["columns"] = columns
            row["moreColumns"] = max(0, len(value) - len(columns))
            row["length"] = int(next(iter(value.values())).shape[0]) if len(value) else 0
            row["preview"] = _one_line(", ".join(column["name"] for column in columns))
        elif isinstance(value, (bool, int, float, complex, str, bytes, type(None))) or (np is not None and isinstance(value, np.generic)):
            row["kind"] = "scalar"
            row["preview"] = _one_line(_short.repr(value))
        else:
            try:
                row["size"] = str(len(value))
            except Exception:
                pass
            row["preview"] = _one_line(_short.repr(value))
    except Exception as problem:
        # A variable whose own repr fails must not take the list with it.
        row["preview"] = f"<{type(problem).__name__}>"
    return row


_HIDDEN = (types.ModuleType, types.FunctionType, types.BuiltinFunctionType, types.MethodType, type)


def variables(namespace):
    # What a list of variables is for: the data. Not the modules imported, nor
    # the functions and classes defined, nor the names that start with "_".
    rows = [
        _describe(name, value)
        for name, value in list(namespace.items())
        if not name.startswith("_") and not isinstance(value, _HIDDEN)
    ]
    rows.sort(key=lambda row: row["name"].lower())
    return json.dumps(rows)


def _loaded_by_app(name, value):
    objects = _LOADED["objects"]
    return name in objects and objects[name] is value


def clear(namespace):
    # Deletes the variables the list shows: the data the user's code made.
    # What the app loaded (sig, t, fs, df) stays while the name still holds
    # it, and so do the modules imported and the functions and classes
    # defined, which the list never showed.
    removed = 0
    kept = []
    for name, value in list(namespace.items()):
        if not isinstance(name, str) or name.startswith("_") or isinstance(value, _HIDDEN):
            continue
        if _loaded_by_app(name, value):
            kept.append(name)
            continue
        del namespace[name]
        removed += 1
    return json.dumps({"removed": removed, "kept": sorted(kept, key=str.lower)})


# The last figures the console was given, kept so that one can be asked for
# again as a drawing (SVG, PDF) - see figure_file. A figure holds the data it
# draws, so only a few are kept: an older one can still be saved as the image
# the console has.
_FIGURES = collections.OrderedDict()
_FIGURES_KEPT = 12
_FIGURE_FORMATS = ("svg", "pdf")
# A mark of this Python's own in every key: after a restart, the key of a
# figure of the Python before is not the key of another figure.
_FIGURE_MARK = os.urandom(4).hex()
_figure_numbers = itertools.count(1)


def figures():
    # The figures the run left open, as PNG, then closed: the console shows
    # them, and the next run starts with none. Each comes after its key:
    # [key, png, key, png, ...].
    plt = sys.modules.get("matplotlib.pyplot")
    if plt is None:
        return []
    images = []
    for number in plt.get_fignums():
        buffer = io.BytesIO()
        try:
            figure = plt.figure(number)
            figure.savefig(buffer, format="png", dpi=110, bbox_inches="tight")
        except Exception:
            continue
        key = _FIGURE_MARK + "-" + str(next(_figure_numbers))
        _FIGURES[key] = figure
        images.append(key)
        images.append(buffer.getvalue())
    while len(_FIGURES) > _FIGURES_KEPT:
        _FIGURES.popitem(last=False)
    plt.close("all")
    return images


def figure_file(key, kind):
    # A figure the console was given, drawn again as a file of another kind.
    # None when it is no longer kept. A closed figure still draws: closing
    # only takes it off pyplot's list.
    figure = _FIGURES.get(key)
    if figure is None or kind not in _FIGURE_FORMATS:
        return None
    buffer = io.BytesIO()
    figure.savefig(buffer, format=kind, bbox_inches="tight")
    return buffer.getvalue()


def forget_figures():
    _FIGURES.clear()


_BACKSLASH = chr(92)
_NO_KEY = object()


def _looked_up(holder, key):
    # holder[key], only where [] is a lookup and nothing else: completing a
    # name must not run the user's code (a class of theirs with a __getitem__,
    # a defaultdict that would make the entry it is asked for).
    if isinstance(holder, dict):
        found = dict.get(holder, key, _NO_KEY)
        if found is _NO_KEY:
            raise LookupError(key)
        return found
    if isinstance(holder, (list, tuple, str, bytes, Signals)):
        return holder[key]
    numpy, pandas = sys.modules.get("numpy"), sys.modules.get("pandas")
    if numpy is not None and isinstance(holder, numpy.ndarray):
        return holder[key]
    if pandas is not None and isinstance(holder, (pandas.DataFrame, pandas.Series)):
        return holder[key]
    raise LookupError(key)


def _resolved(expression, namespace):
    # The object that np.linalg, df["speed"] or x[0].real stands for: names
    # looked up, attributes read, subscripts followed when their key is
    # written out (a string or a whole number). Anything else - a call, an
    # operation, a slice - has no answer.
    import ast, builtins

    def value(node):
        if isinstance(node, ast.Name):
            return namespace[node.id] if node.id in namespace else getattr(builtins, node.id)
        if isinstance(node, ast.Attribute):
            return getattr(value(node.value), node.attr)
        if isinstance(node, ast.Subscript):
            key = node.slice
            if isinstance(key, ast.UnaryOp) and isinstance(key.op, ast.USub) and isinstance(key.operand, ast.Constant) and type(key.operand.value) is int:
                key = -key.operand.value
            elif isinstance(key, ast.Constant) and type(key.value) in (str, int):
                key = key.value
            else:
                raise LookupError(expression)
            return _looked_up(value(node.value), key)
        raise LookupError(expression)

    return value(ast.parse(expression, mode="eval").body)


def _keys(holder):
    # The text keys an object can be asked for: a dict's, the loaded signals,
    # a table's columns, the labels of a short Series.
    import itertools
    if isinstance(holder, dict):
        return [key for key in itertools.islice(dict.keys(holder), 200000) if isinstance(key, str)]
    if isinstance(holder, Signals):
        return [key for key in holder if isinstance(key, str)]
    pandas = sys.modules.get("pandas")
    if pandas is not None:
        if isinstance(holder, pandas.DataFrame):
            return [key for key in holder.columns if isinstance(key, str)]
        if isinstance(holder, pandas.Series) and len(holder.index) <= 5000:
            return [key for key in holder.index if isinstance(key, str)]
    return []


def _quoted(key, quote):
    # A key as it is written between two quotes.
    text = key.replace(_BACKSLASH, _BACKSLASH * 2).replace(quote, _BACKSLASH + quote)
    return text.replace(chr(10), _BACKSLASH + "n").replace(chr(13), _BACKSLASH + "r").replace(chr(9), _BACKSLASH + "t")


def _key_target(text):
    # 'df["sp' -> ('df', '"', 'sp'): what is asked for a key, the quote, and
    # what is typed of the key. The first bracket whose string is still open
    # where the text ends (console-helpers.js finds the same one).
    at = text.find("[")
    while at >= 0:
        rest = text[at + 1:].lstrip(" " + chr(9))
        if rest[:1] in ('"', "'"):
            quote, typed = rest[0], rest[1:]
            index = 0
            while index < len(typed):
                if typed[index] == _BACKSLASH:
                    index += 2
                elif typed[index] == quote or typed[index] == chr(10):
                    break
                else:
                    index += 1
            if index == len(typed):
                return text[:at], quote, typed
        at = text.find("[", at + 1)
    return None


def complete(text, namespace):
    # What can follow what was typed, asked of the live objects:
    # "np.ar" -> np.arange, np.argmax, ...; "df.re" -> df.resample, ...;
    # 'df["sp' -> df["speed"], ...; 'df["speed"].me' -> ...mean, ...median.
    # Not the standard library's rlcompleter: it reads every attribute of the
    # object to tell what can be called, and one that raises (numpy's x.mT on
    # a vector does) leaves it with no answer at all. Here the object is found
    # by its name (_resolved), never by evaluating what was typed, and only
    # asked for the names or the keys it has.
    import builtins, keyword

    def wanted(name, start):
        # Names that start with an underscore only when that is what is typed.
        return name.startswith(start) and (start.startswith("_") or not name.startswith("_"))

    key = _key_target(text)
    if key:
        head, quote, typed = key
        try:
            keys = _keys(_resolved(head, namespace))
        except Exception:
            return "[]"
        found = []
        for name in keys:
            written = _quoted(name, quote)
            if written.startswith(typed):
                found.append(head + "[" + quote + written + quote + "]")
                if len(found) >= 300:
                    break
        return json.dumps(found)

    head, dot, tail = text.rpartition(".")
    if dot:
        try:
            names = dir(_resolved(head, namespace))
        except Exception:
            return "[]"
        found = [head + "." + name for name in sorted({n for n in names if wanted(n, tail)}, key=str.lower)]
    else:
        # The user's own names first, then Python's.
        own = sorted((n for n in namespace if isinstance(n, str) and wanted(n, text)), key=str.lower)
        python = set(dir(builtins)) | set(keyword.kwlist) | set(keyword.softkwlist)
        found = own + sorted((n for n in python if wanted(n, text) and n not in namespace), key=str.lower)
    return json.dumps(found[:300])


def _signature_from_doc(name, doc):
    # A function written in C often has no signature Python can read
    # (numpy's ufuncs: np.sin), but its documentation opens with it:
    # "sin(x, /, out=None, *, where=True, ...)". Taken from there, with the
    # kind of each parameter read from the / and the * between them.
    first = doc.split(chr(10), 1)[0].strip()
    if not (first.startswith(name + "(") and first.endswith(")")):
        return None, None
    inner = first[len(name) + 1:-1].replace("[", "").replace("]", "")
    items, depth, start = [], 0, 0
    for index, char in enumerate(inner):
        if char in "([{":
            depth += 1
        elif char in ")]}":
            depth -= 1
        elif char == "," and depth == 0:
            items.append(inner[start:index].strip())
            start = index + 1
    items.append(inner[start:].strip())
    params, keyword_only = [], False
    for item in items:
        if not item:
            continue
        if item == "/":
            for param in params:
                param["kind"] = "POSITIONAL_ONLY"
            continue
        if item == "*":
            keyword_only = True
            continue
        if item.startswith("**"):
            kind = "VAR_KEYWORD"
        elif item.startswith("*"):
            kind, keyword_only = "VAR_POSITIONAL", True
        else:
            kind = "KEYWORD_ONLY" if keyword_only else "POSITIONAL_OR_KEYWORD"
        params.append({"text": item, "name": item.lstrip("*").split("=")[0].split(":")[0].strip(), "kind": kind})
    return first[len(name):], params


def help_on(text, namespace):
    # What the panel's help shows for a name: what it is, how it is called
    # and its documentation, asked of the live object - found by its name, as
    # a completion is, never by running what was typed (_resolved).
    #   {"ok": true, "name", "kind": "module" | "class" | "function" | "value",
    #    "type", "signature", "params": [{"text", "name", "kind"}] | null,
    #    "doc", "value", "size"}
    # "kind" of a parameter is inspect's: POSITIONAL_ONLY, ..., VAR_KEYWORD.
    import inspect
    try:
        found = _resolved(text, namespace)
    except Exception:
        return json.dumps({"ok": False, "name": text})
    if inspect.ismodule(found):
        kind = "module"
    elif inspect.isclass(found):
        kind = "class"
    elif callable(found):
        kind = "function"
    else:
        kind = "value"
    of = type(found)
    module = getattr(of, "__module__", "") or ""
    answer = {
        "ok": True, "name": text, "kind": kind,
        "type": (module + "." if module not in ("builtins", "") else "") + getattr(of, "__qualname__", of.__name__),
        "signature": None, "params": None, "doc": "", "value": "", "size": "",
    }
    try:
        doc = inspect.getdoc(of if kind == "value" else found) or ""
    except Exception:
        doc = ""
    answer["doc"] = doc[:200000]
    if kind in ("class", "function"):
        try:
            signature = inspect.signature(found)
            answer["signature"] = str(signature)
            answer["params"] = [{"text": str(param), "name": param.name, "kind": param.kind.name} for param in signature.parameters.values()]
        except (TypeError, ValueError):
            short = getattr(found, "__name__", "") or text.rpartition(".")[2]
            answer["signature"], answer["params"] = _signature_from_doc(short, doc)
    if kind == "value":
        row = _describe(text, found)
        answer["value"] = row["preview"]
        answer["size"] = row["size"]
    return json.dumps(answer)


def _normalised(name):
    # A package's name as indexes compare it: "Scikit_Learn" is "scikit-learn".
    text = "".join(char if char.isalnum() else "-" for char in str(name).lower())
    while "--" in text:
        text = text.replace("--", "-")
    return text.strip("-")


async def pip(request):
    # "pip install ..." and "pip list" of the console, done by micropip.
    #   request  {"action": "install", "requirements": [...]} | {"action": "list", "loaded"?: true}
    #   answer   {"ok": true, "installed": [[name, version], ...]}
    #            {"ok": true, "packages": [[name, version, source], ...]}
    #            {"ok": false, "code": "no-wheel" | "not-found" | "network" | "failed",
    #             "names": [...], "message": "..."}
    # What micropip prints (verbose) is the run's output, as pip's would be.
    # python-runtime.js has added Pyodide's own builds to the lock before
    # micropip is first imported; if the user imported it earlier, it is told
    # of them here.
    request = json.loads(request)
    # The note on this Python asks only when pip may have added something:
    # without micropip imported nothing was installed, and it is not loaded
    # for the asking.
    if request.get("action") == "list" and request.get("loaded") and "micropip" not in sys.modules:
        return json.dumps({"ok": True, "packages": []})
    import importlib, micropip

    def listed():
        return {_normalised(name): [str(package.name), str(package.version), str(getattr(package, "source", ""))]
                for name, package in micropip.list().items()}

    if request.get("action") == "list":
        return json.dumps({"ok": True, "packages": sorted(listed().values(), key=lambda row: row[0].lower())})

    try:
        import pyodide_js
        lock = pyodide_js._api.lockfile_packages.to_py()
        from micropip import _compat
        if len(lock) > len(getattr(_compat.compatibility_layer, "lockfile_packages", lock)):
            _compat.compatibility_layer.lockfile_packages = lock
            _compat.LOCKFILE_PACKAGES = lock
    except Exception:
        pass

    requirements = [str(item) for item in request.get("requirements", [])]
    before = listed()

    def failed(code, message, names=()):
        return json.dumps({"ok": False, "code": code, "names": list(names), "message": str(message).strip().split(chr(10))[0][:400]})

    try:
        await micropip.install(requirements, verbose=True)
    except ValueError as error:
        text = str(error)
        # "Can't find a pure Python 3 wheel for 'name'.", "Can't fetch
        # metadata for 'name'.": the name is what follows "for".
        named = text.split(" for '", 1)[1].split("'", 1)[0] if " for '" in text else ""
        if "pure Python 3 wheel" in text:
            return failed("no-wheel", text, [named] if named else [])
        if "Can't fetch metadata" in text:
            # No such name, or no way to ask: python-runtime.js tells which.
            return failed("not-found", text, [named] if named else [])
        return failed("failed", text)
    except Exception as error:
        return failed("failed", type(error).__name__ + ": " + str(error))
    importlib.invalidate_caches()
    after = listed()
    installed = [after[name][:2] for name in after if name not in before or before[name][1] != after[name][1]]
    # A package of Pyodide's own that could not be downloaded is reported by
    # its loader as text, not as an exception: what was asked for must be there.
    missing = []
    for requirement in requirements:
        if "://" in requirement:
            continue
        name = requirement
        for mark in "[<>=!~; ":
            name = name.split(mark)[0]
        if _normalised(name) not in after:
            missing.append(name)
    if missing:
        return failed("network", "not installed: " + ", ".join(missing), missing)
    return json.dumps({"ok": True, "installed": sorted(installed, key=lambda row: row[0].lower())})


class SignalNotLoaded(KeyError):
    # A KeyError that reads as a sentence: Python prints a KeyError's message
    # as the repr of its key, quotes and all.
    __module__ = "builtins"

    def __str__(self):
        return str(self.args[0]) if self.args else ""


class Signals(collections.abc.Mapping):
    # The signals the app handed over, by the name they have there:
    # sig["Motor speed [rpm]"]. Read-only: it is what the app shows, and the
    # arrays in it cannot be written to either. A copy is the user's own.
    __slots__ = ("_columns", "_source", "_hint")

    def __init__(self, columns, source, hint):
        self._columns = columns
        self._source = source
        self._hint = hint

    def __getitem__(self, name):
        try:
            return self._columns[name]
        except KeyError:
            # The nearest name, whatever the capitals.
            lowered = {str(column).lower(): column for column in reversed(list(self._columns))}
            near = difflib.get_close_matches(str(name).lower(), list(lowered), n=1)
            detail = f" Did you mean {lowered[near[0]]!r}?" if near else ""
            raise SignalNotLoaded(f"{name!r} is not one of the loaded signals.{detail}") from None

    def __iter__(self):
        return iter(self._columns)

    def __len__(self):
        return len(self._columns)

    def __setitem__(self, name, value):
        raise TypeError(self._hint)

    def __delitem__(self, name):
        raise TypeError(self._hint)

    def __repr__(self):
        names = ", ".join(repr(name) for name in self._columns)
        return f"<signals of {self._source!r}: {names}>"

    def _ipython_key_completions_(self):
        return list(self._columns)


class Load:
    # A file's columns on their way in, a chunk at a time, then set in the
    # user's namespace in one go: as "sig", "t" and "fs" (numpy) or as "df"
    # (pandas). Nothing of the namespace changes before finish().
    def __init__(self, form, names, time_name, time_kind, source, hint):
        import numpy
        self.np = numpy
        self.pd = None
        if form == "pandas":
            import pandas
            self.pd = pandas
        self.form = form
        self.names = [str(name) for name in names]
        self.time_name = str(time_name)
        self.time_kind = str(time_kind)
        self.source = str(source)
        self.hint = str(hint)
        self.time = []
        self.columns = [[] for _ in self.names]

    def _array(self, buffer):
        # A Float64Array of the page's, copied once into Python's memory.
        view = buffer.to_memoryview() if hasattr(buffer, "to_memoryview") else buffer.to_py()
        return self.np.asarray(view, dtype=self.np.float64)

    def push(self, time, columns):
        self.time.append(self._array(time))
        for parts, column in zip(self.columns, columns):
            parts.append(self._array(column))
        return int(self.time[-1].shape[0])

    def _joined(self, parts):
        # One column at a time, its pieces let go as soon as it is whole: the
        # most held at once is the data plus one column.
        np = self.np
        out = np.concatenate(parts) if parts else np.empty(0, dtype=np.float64)
        parts.clear()
        return out

    def finish(self, namespace):
        np = self.np
        raw = self._joined(self.time)
        rows = int(raw.shape[0])
        calendar = self.time_kind == "calendar"
        # The time's unit, in seconds: a calendar time comes in milliseconds.
        unit = 0.001 if calendar else 1.0
        info = {"rows": rows, "fs": None, "stepMin": None, "stepMax": None, "start": float(raw[0]) if rows else None}
        if self.time_kind != "index" and rows >= 2:
            steps = np.diff(raw)
            low, high = float(steps.min()), float(steps.max())
            info["stepMin"], info["stepMax"] = low * unit, high * unit
            step = (float(raw[-1]) - float(raw[0])) / (rows - 1)
            # Uniform within what a file's decimals and floating point leave.
            slack = max(1e-6 * abs(step), 8 * float(np.finfo(np.float64).eps) * max(abs(float(raw[0])), abs(float(raw[-1]))))
            if step > 0 and low >= step - slack and high <= step + slack:
                info["fs"] = float(f"{1.0 / (step * unit):.12g}")
            del steps
        if self.form == "pandas":
            pd = self.pd
            data = {name: self._joined(parts) for name, parts in zip(self.names, self.columns)}
            if calendar:
                index = pd.to_datetime(raw, unit="ms")
            elif self.time_kind == "index":
                index = pd.Index(raw.astype(np.int64))
            else:
                index = pd.Index(raw)
            index.name = self.time_name
            namespace["df"] = pd.DataFrame(data, index=index, copy=False)
            # Code written for the data reads np and pd; a name of the
            # user's own is left as it is.
            namespace.setdefault("np", np)
            namespace.setdefault("pd", pd)
            _LOADED["index"] = self.time_name
            _LOADED["objects"]["df"] = namespace["df"]
        else:
            columns = {}
            for name, parts in zip(self.names, self.columns):
                array = self._joined(parts)
                array.flags.writeable = False
                columns[name] = array
            # Seconds: as the app shows them, or from the first row loaded
            # when the app shows a calendar (the dates are in the pandas form).
            t = (raw - raw[0]) * unit if calendar and rows else raw
            t.flags.writeable = False
            namespace["sig"] = Signals(columns, self.source, self.hint)
            namespace["t"] = t
            namespace["fs"] = info["fs"]
            namespace.setdefault("np", np)
            _LOADED.update(t=t, kind=self.time_kind, start=info["start"])
            _LOADED["objects"].update(sig=namespace["sig"], t=t, fs=namespace["fs"])
        return json.dumps(info)


class _NotPlottable(Exception):
    # Why a variable cannot be drawn; the app says it in its own language.
    def __init__(self, code):
        super().__init__(code)
        self.code = code


def _numbers(value):
    # A signal or an axis as float64: real numbers along one dimension. Dates
    # become milliseconds since 1970, which is how the app holds a calendar.
    np = sys.modules["numpy"]
    pd = sys.modules.get("pandas")
    if pd is not None and isinstance(value, (pd.Series, pd.Index)):
        if value.dtype.kind not in "biufM":
            try:
                value = pd.to_numeric(value)
            except Exception:
                raise _NotPlottable("text") from None
        array = value.to_numpy()
        if array.dtype.kind == "O":
            # A nullable column (Int64, boolean) with holes in it.
            try:
                array = value.to_numpy(dtype="float64", na_value=np.nan)
            except Exception:
                raise _NotPlottable("text") from None
    else:
        array = np.asarray(value)
    if array.ndim == 2 and array.shape[1] == 1:
        array = array[:, 0]
    if array.ndim != 1:
        raise _NotPlottable("shape")
    kind = array.dtype.kind
    if kind == "c":
        raise _NotPlottable("complex")
    if kind == "M":
        missing = np.isnat(array)
        out = array.astype("datetime64[ns]").astype(np.int64) / 1e6
        out[missing] = np.nan
        return out, True
    if kind not in "biuf":
        raise _NotPlottable("text")
    return np.ascontiguousarray(array, dtype=np.float64), False


def _column(frame, name):
    for column in frame.columns:
        if str(column) == name:
            return frame[column]
    raise _NotPlottable("missing")


def _item(namespace, item):
    if item["name"] not in namespace:
        raise _NotPlottable("missing")
    value = namespace[item["name"]]
    pd = sys.modules.get("pandas")
    column = item.get("column")
    if column is not None:
        if isinstance(value, Signals):
            if column not in value:
                raise _NotPlottable("missing")
            return value[column]
        if pd is None or not isinstance(value, pd.DataFrame):
            raise _NotPlottable("missing")
        value = _column(value, column)
    elif pd is not None and isinstance(value, pd.DataFrame):
        raise _NotPlottable("shape")
    return value


def fetch(namespace, request):
    # The values of variables, to draw them: an axis and the signals on it.
    #   request  {"axis": {"kind": "variable", "name"} | {"kind": "loaded"} | {"kind": "rows", "rows"?} | {"kind": "index", "of"},
    #             "items": [{"name", "column"?}], "maxValues"?}
    #   answer   [info as JSON, the axis, then one array per item that is "ok"]
    # A request that cannot be met as a whole says why in info["code"]; an item
    # that cannot be drawn says so in its own entry, and the others come.
    # "rows" is the positions 0, 1, 2…: as many as the first variable has, or
    # as many as the request says — the app then puts an axis of its own in
    # their place (the time of an open file), and each variable is held to
    # that length.
    # "loaded" is the time the app handed over with the signals, whatever "t"
    # names now; a variable that IS that array is the same axis. On a calendar
    # file it comes back as the file's own instants, not as seconds.
    import numpy as np
    request = json.loads(request)
    pd = sys.modules.get("pandas")
    wanted = request["axis"]
    info = {"ok": False, "code": None, "items": []}
    try:
        values = [None] * len(request["items"])
        for position, item in enumerate(request["items"]):
            try:
                value = _item(namespace, item)
                array, dates = _numbers(value)
                if dates:
                    raise _NotPlottable("dates")
                values[position] = (value, array)
                info["items"].append({"ok": True})
            except _NotPlottable as reason:
                info["items"].append({"ok": False, "code": reason.code})
        kept = [pair for pair in values if pair is not None]
        loaded = False
        source = None
        if wanted["kind"] == "loaded":
            source = _LOADED["t"]
            if source is None:
                raise _NotPlottable("axis-missing")
        elif wanted["kind"] == "variable":
            if wanted["name"] not in namespace:
                raise _NotPlottable("axis-missing")
            source = namespace[wanted["name"]]
        if source is not None and source is _LOADED["t"]:
            loaded = "numpy"
            dates = _LOADED["kind"] == "calendar"
            # Back to the file's instants, to the microsecond they were read at.
            axis = np.round(_LOADED["start"] + source * 1000.0, 3) if dates and source.shape[0] else source
            label = None
        elif wanted["kind"] == "rows":
            rows = wanted.get("rows")
            if rows is None:
                rows = kept[0][1].shape[0] if kept else 0
            axis, dates, label = np.arange(int(rows), dtype=np.float64), False, None
        elif wanted["kind"] == "index":
            if wanted["of"] not in namespace or pd is None or not isinstance(namespace[wanted["of"]], (pd.Series, pd.DataFrame)):
                raise _NotPlottable("axis-missing")
            index = namespace[wanted["of"]].index
            if isinstance(index, pd.MultiIndex) or _index_kind(index) == "other":
                raise _NotPlottable("axis-text")
            axis, dates = _numbers(index)
            label = None if index.name is None else str(index.name)
            loaded = "pandas" if _from_load(index) else False
        else:
            try:
                axis, dates = _numbers(source)
            except _NotPlottable as reason:
                raise _NotPlottable("axis-" + reason.code) from None
            label = wanted["name"]
        limit = request.get("maxValues")
        if limit and axis.shape[0] * (len(kept) + 1) > limit:
            info["rows"] = int(axis.shape[0])
            raise _NotPlottable("too-large")
        if axis.shape[0] and not np.all(np.isfinite(axis)):
            raise _NotPlottable("axis-holes")
        if axis.shape[0] > 1 and not np.all(np.diff(axis) >= 0):
            raise _NotPlottable("axis-order")
        arrays = [axis]
        position = 0
        for entry in info["items"]:
            if not entry["ok"]:
                position += 1
                continue
            array = values[position][1]
            position += 1
            if array.shape[0] != axis.shape[0]:
                entry["ok"] = False
                entry["code"] = "length"
                entry["length"] = int(array.shape[0])
                continue
            arrays.append(array)
        info.update(ok=True, rows=int(axis.shape[0]), dates=bool(dates), label=label, loaded=loaded or None)
        return [json.dumps(info)] + arrays
    except _NotPlottable as reason:
        info["code"] = reason.code
        return [json.dumps(info)]


[run, variables, figures, complete, platform.python_version(), Load, fetch, clear, figure_file, forget_figures, pip, help_on]
`;
