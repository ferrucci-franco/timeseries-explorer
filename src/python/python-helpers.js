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
import io, json, linecache, platform, reprlib, sys, types, warnings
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


[run, variables, figures, complete, platform.python_version()]
`;
