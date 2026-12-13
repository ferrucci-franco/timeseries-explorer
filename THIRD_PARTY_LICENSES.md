# Principal third-party software

Time Series Explorer is distributed under the MIT License. Third-party
components remain the property of their respective authors and retain their
own licenses. The principal runtime components are:

| Component | Purpose | License |
| --- | --- | --- |
| [Plotly.js](https://github.com/plotly/plotly.js) and its locale files (`plotly.js-locales`) | Interactive 2D and 3D plots | MIT |
| [DuckDB](https://github.com/duckdb/duckdb) and [DuckDB-Wasm](https://github.com/duckdb/duckdb-wasm) | Queries and memory-saving access to large tabular files | MIT |
| [SheetJS Community Edition](https://git.sheetjs.com/SheetJS/sheetjs) | Excel and LibreOffice workbook import | Apache-2.0 |
| [h5wasm](https://github.com/usnistgov/h5wasm) | HDF5/MAT v7.3 access in WebAssembly | NIST software notice and bundled HDF5 license terms |
| [netcdfjs](https://github.com/cheminfo/netcdfjs) | netCDF3 parsing in web and desktop runtimes | MIT |
| [fflate](https://github.com/101arrowz/fflate) | ZIP compression and extraction | MIT |
| [pickleparser](https://github.com/ewfian/pickleparser) | pandas/Python pickle parsing | MIT |
| [Electron](https://github.com/electron/electron) | Full Desktop version runtime | MIT |
| [Simple Icons](https://github.com/simple-icons/simple-icons) | Apple and Linux SVG marks in the Desktop download selector | CC0-1.0; third-party trademarks remain with their owners |
| [GoatCounter](https://github.com/arp242/goatcounter) `count.js` | Cookie-free page-view counting in the web version only | ISC (the wider project is EUPL-1.2) |

Build tools and transitive packages are recorded in `package-lock.json`.
Their inclusion does not change the Time Series Explorer license, and their
copyright and license notices must be preserved as required by each package.

This overview is provided for convenience. The license text distributed with
each dependency is authoritative for that component.

## Python (`pyodide/` in the built app)

Python in the app is [Pyodide](https://github.com/pyodide/pyodide): the CPython
interpreter compiled to WebAssembly, and packages built for it. The build
copies the interpreter from the npm package `pyodide` and downloads the
packages from the folder Pyodide publishes for the same version, checking each
against the hash Pyodide records for it (`scripts/fetch-pyodide.mjs`). All of
it is distributed unchanged, and each package file (a wheel) carries its own
licence texts inside it. The source of each is at the address given.

| Package | Purpose | License |
| --- | --- | --- |
| Pyodide | The interpreter's port to WebAssembly and its loader: <https://github.com/pyodide/pyodide> | MPL-2.0 |
| CPython | The Python interpreter and its standard library, inside Pyodide: <https://github.com/python/cpython> | PSF-2.0 |
| numpy | Arrays: <https://numpy.org> | BSD-3-Clause, with bundled parts under 0BSD, MIT, Zlib and CC0-1.0 |
| pandas | Tables and time series: <https://pandas.pydata.org> | BSD-3-Clause |
| scipy | Signal processing, statistics, optimisation: <https://scipy.org> | BSD-3-Clause, with bundled parts under their own licences |
| matplotlib | Figures: <https://matplotlib.org> | Matplotlib license (PSF-based) |
| contourpy | Needed by matplotlib: <https://github.com/contourpy/contourpy> | BSD-3-Clause |
| cycler | Needed by matplotlib: <https://matplotlib.org/cycler/> | BSD-3-Clause |
| fonttools | Needed by matplotlib: <https://github.com/fonttools/fonttools> | MIT |
| kiwisolver | Needed by matplotlib: <https://github.com/nucleic/kiwi> | BSD-3-Clause |
| packaging | Needed by matplotlib: <https://github.com/pypa/packaging> | Apache-2.0 OR BSD-2-Clause |
| pillow | Needed by matplotlib: <https://github.com/python-pillow/Pillow> | MIT-CMU |
| pyparsing | Needed by matplotlib: <https://github.com/pyparsing/pyparsing> | MIT |
| python-dateutil | Needed by pandas and matplotlib: <https://github.com/dateutil/dateutil> | Apache-2.0 OR BSD-3-Clause |
| pytz | Needed by pandas: <https://pythonhosted.org/pytz> | MIT |
| six | Needed by python-dateutil: <https://github.com/benjaminp/six> | MIT |
| micropip | Runs `pip install` in the console: <https://github.com/pyodide/micropip> | MPL-2.0, with bundled parts (packaging, mousebender) under Apache-2.0 OR BSD-2-Clause and BSD-3-Clause |

`scripts/test-fetch-pyodide.mjs` fails for a package the build ships that this
table does not list.

A package the user installs with `pip install` is not part of the app: it is
downloaded by the user's browser, from Python's package index or from the
folder Pyodide publishes, when they ask for it, under its own licence.

### The name "Python" and the Python logo

The app shows the Python logo (the two snakes) on what opens and names its
Python panel, to say that it contains the Python programming language. The logo
is drawn as the Python Software Foundation provides it — the shapes and colours
of `PC/icons/logo.svg` in <https://github.com/python/cpython>, unaltered — and
always with a "™" beside it (`src/ui/python-logo.js`;
`scripts/test-python-logo.mjs` fails if either changes). That use is the one the
PSF Trademark Usage Policy allows without prior approval
(<https://www.python.org/psf/trademarks/>, "Uses that Never Require Approval").
It does not mean that the PSF sponsors or endorses Time Series Explorer.

"Python" and the Python logos are trademarks or registered trademarks of the
Python Software Foundation, used by Time Series Explorer with permission from
the Foundation.

## Natural Earth coastlines and borders (`public/geo/natural-earth-*.json`)

Coastline and country-border lines at 1:110m and 1:50m, derived from
[Natural Earth](https://www.naturalearthdata.com/) vector data (public domain)
through the TopoJSON redistribution [world-atlas](https://github.com/topojson/world-atlas)
2.0.2 (ISC license, Copyright 2013-2019 Michael Bostock). Converted to plain
polylines for the gridded netCDF map view.

## ERA5 example data (`public/examples/era5-argentina-*.nc`, `public/examples/guide/era5_argentina.nc`)

Surface fields of the ERA5 reanalysis over Argentina for August 2024,
produced by the [Copernicus Climate Change Service](https://climate.copernicus.eu/)
at ECMWF and published under the Creative Commons Attribution 4.0 licence
(CC-BY-4.0). Read from the NSF NCAR curated netCDF4 copy of ERA5 on AWS Open
Data (Research Data Archive dataset `ds633.0`,
[doi:10.5065/BH6N-5N20](https://doi.org/10.5065/BH6N-5N20)).

> Contains modified Copernicus Climate Change Service information, 2024.
> Neither the European Commission nor ECMWF is responsible for any use of the
> Copernicus information or data it contains.

The modification is packaging only — a box cut out of the global grid,
rewritten in the layout the Copernicus CDS writes, and subsampled for the
smaller of the two files; the values are unchanged. See
`docs/era5-argentina-example.md` and the files' own global attributes.


## Real-world CSV corpus (`test-files/csv-real-world`)

Test data for the CSV reader. 72 files are unchanged copies of files published
in public repositories under an explicit licence (MIT, GPL, LGPL, Apache, EPL,
EUPL, CERN-OHL-S, CC-BY, CC-BY-SA, ODC-BY); each stays under the licence of its
source. `test-files/csv-real-world/manifest.jsonl` gives the source URL, the
repository and its licence for every file, and
`test-files/csv-real-world/README.md` lists them. The other 70 files are
synthetic: written by this project in the format of a file that could not be
redistributed, with none of its measurements (see the same README).
