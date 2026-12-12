// The Python the app runs beside the user's: what runs a piece of code, lists
// the variables, hands over the figures and completes a name. It is defined
// once, in a namespace of its own, so none of it shows up among the user's
// variables (src/python/python-runtime.js runs it).
//
// Everything here answers with plain text (JSON) or bytes: a Python object
// that crossed to JavaScript would be converted on the way, and the console
// would show something Python never would (1000.0 as 1000).

/** The name tracebacks give this code; python-runtime.js filters its frames. */
export const HELPERS_FILE = '<app-console-runner>';

export const HELPERS_SOURCE = `
import collections.abc, difflib, io, json, linecache, platform, reprlib, sys, types, warnings
from pyodide.code import eval_code_async

# plt.show() has no window to open here: figures leave as images after the run
# (see figures below). The warning matplotlib prints for it would only confuse.
warnings.filterwarnings("ignore", message="FigureCanvasAgg is non-interactive")

_short = reprlib.Repr()
_short.maxstring = _short.maxother = 60
_short.maxlist = _short.maxtuple = _short.maxset = _short.maxdict = 4


async def run(source, namespace, filename, shown):
    try:
        value = await eval_code_async(source, globals=namespace, filename=filename)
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


def _describe(name, value):
    row = {"name": name, "type": type(value).__name__, "kind": "other", "size": "", "preview": ""}
    np = sys.modules.get("numpy")
    pd = sys.modules.get("pandas")
    try:
        if pd is not None and isinstance(value, pd.DataFrame):
            row["kind"] = "frame"
            row["size"] = f"{value.shape[0]} × {value.shape[1]}"
            row["length"] = int(value.shape[0])
            row["index"] = {"kind": _index_kind(value.index), "name": None if value.index.name is None else str(value.index.name)}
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
            row["index"] = {"kind": _index_kind(value.index), "name": None if value.index.name is None else str(value.index.name)}
            row["preview"] = _one_line(np.array2string(value.to_numpy()[:6], precision=4, threshold=6)) if value.shape[0] else "[]"
        elif np is not None and isinstance(value, np.ndarray):
            row["kind"] = "array"
            row["size"] = " × ".join(str(n) for n in value.shape) if value.ndim else "scalar"
            row["dtype"] = str(value.dtype)
            row["shape"] = [int(n) for n in value.shape]
            row["numeric"] = _is_numeric(value.dtype)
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


def figures():
    # The figures the run left open, as PNG, then closed: the console shows
    # them, and the next run starts with none.
    plt = sys.modules.get("matplotlib.pyplot")
    if plt is None:
        return []
    images = []
    for number in plt.get_fignums():
        buffer = io.BytesIO()
        try:
            plt.figure(number).savefig(buffer, format="png", dpi=110, bbox_inches="tight")
            images.append(buffer.getvalue())
        except Exception:
            pass
    plt.close("all")
    return images


def complete(text, namespace):
    # The names that can follow what was typed, asked of the live objects:
    # "np.ar" -> np.arange, np.argmax, ...; "df.re" -> df.resample, ...
    # Not the standard library's rlcompleter: it reads every attribute of the
    # object to tell what can be called, and one that raises (numpy's x.mT on
    # a vector does) leaves it with no answer at all. Here the object is found
    # by its dotted name, never by evaluating what was typed, and only asked
    # for the names it has.
    import builtins, keyword

    def wanted(name, start):
        # Names that start with an underscore only when that is what is typed.
        return name.startswith(start) and (start.startswith("_") or not name.startswith("_"))

    head, dot, tail = text.rpartition(".")
    if dot:
        try:
            first, *rest = head.split(".")
            value = namespace[first] if first in namespace else getattr(builtins, first)
            for part in rest:
                value = getattr(value, part)
            names = dir(value)
        except Exception:
            return "[]"
        found = [head + "." + name for name in sorted({n for n in names if wanted(n, tail)}, key=str.lower)]
    else:
        # The user's own names first, then Python's.
        own = sorted((n for n in namespace if isinstance(n, str) and wanted(n, text)), key=str.lower)
        python = set(dir(builtins)) | set(keyword.kwlist) | set(keyword.softkwlist)
        found = own + sorted((n for n in python if wanted(n, text) and n not in namespace), key=str.lower)
    return json.dumps(found[:300])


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
        return json.dumps(info)


[run, variables, figures, complete, platform.python_version(), Load]
`;
