# Python de la computadora (Full Desktop) — especificación corta

Estado: **borrador para revisión, 19 de diciembre de 2026.** Sin código todavía.
Es la versión mínima del "Python local" que la especificación original ponía en
la etapa 1 ([python-scripting-spec.md](python-scripting-spec.md), §2) y que las
notas acotadas dejaron "fuera, por ahora"
([python-scripting-scope-notes.md](python-scripting-scope-notes.md), §9) por
dos hallazgos de la revisión:
[H10](python-scripting-review-findings.md) (seguridad) y
[H19](python-scripting-review-findings.md) (plataformas). Este documento
responde a los dos. Lo que ya está construido con Pyodide se describe en
[python-scripting-engine.md](python-scripting-engine.md); se da por conocido.

Marcas: **[acordado]** con el dueño · **[propuesto]** aquí, para revisar ·
**[abierto]** falta decidir (sección 12).

## 1. Para qué

- **[acordado]** En la versión de escritorio, que el usuario pueda usar **su
  propio entorno de Python** (conda, mamba, micromamba, venv, el Python del
  sistema) en lugar del Python incluido.
- Lo que gana, frente a Pyodide en escritorio:
  - **sus paquetes**: `python-control`, `scikit-learn`, `statsmodels`, los de su
    laboratorio. En escritorio `pip install` **no funciona** con Pyodide (la app
    no sale a internet; `docs/desktop-security.md`, "Python");
  - **velocidad nativa** y la memoria de la computadora, no la de un worker de
    WebAssembly;
  - el **disco**: abrir con `open()` o `pd.read_csv()` archivos que no están en
    la app.

## 2. Qué es y qué no

- **[propuesto]** Es un **segundo motor de la misma consola común**: el mismo
  panel, el mismo editor, la misma lista de variables, la misma carga de señales
  (`sig`, `t`, `fs`, `df`) y el mismo arrastre de variables a los gráficos. Lo
  único que cambia es dónde corre Python.
- **[propuesto]** Un solo Python a la vez, como hoy. Cambiar de motor es
  reiniciar: las variables se pierden, y el panel lo dice antes.
- **[propuesto]** Pyodide sigue siendo el motor **por defecto**, y el único de la
  versión web y de la portable.
- **Fuera de esta versión:** el protocolo de Jupyter (descartado en la
  especificación original: obliga a empaquetar ZeroMQ), varios intérpretes a la
  vez, instalar paquetes desde la app (sección 9) y elegir el motor por script.

## 3. Elegir el entorno

- **[propuesto] Dónde.** Un selector en la barra del panel, solo en escritorio:
  **Python incluido** · **Python de esta computadora ▸** (los entornos ya
  elegidos) · **Elegir otro…**.
- **[propuesto] Quién elige.** El **proceso principal**, nunca la página
  (sección 8). "Elegir otro…" abre un diálogo nativo con la lista de entornos
  encontrados y un botón **Buscar archivo…** para indicar `python.exe` o
  `python` a mano.
- **[propuesto] Buscar sin ejecutar nada.** Buscar es leer archivos y carpetas,
  no ejecutar programas, y se hace solo cuando el diálogo se abre:
  - conda y mamba: `~/.conda/environments.txt`, que conda mantiene con la ruta de
    cada entorno creado. Se suman las carpetas habituales de instalación:
    `miniforge3`, `mambaforge`, `miniconda3`, `anaconda3` y `micromamba` en la
    carpeta personal (y `%LOCALAPPDATA%`, `%ProgramData%` en Windows), con sus
    `envs/*`;
  - Python del sistema: en Windows, `%LOCALAPPDATA%\Programs\Python\Python3*`;
    en macOS, `/Library/Frameworks/Python.framework/Versions/*`, `/opt/homebrew/bin` y
    `/usr/local/bin`; en Linux, `/usr/bin/python3`;
  - un venv no se busca: se elige a mano.
  - **Se excluye** `…\Microsoft\WindowsApps\python.exe`, el alias de la Microsoft
    Store, que abre la tienda en lugar de ejecutar (H19).
- **[propuesto] Comprobar.** Al elegir uno, el proceso principal lo ejecuta una
  vez con un script de prueba fijo (de la app, no de la página): 15 s como
  máximo, y la respuesta es un JSON con la versión de Python y la de numpy,
  pandas, scipy y matplotlib. **numpy es obligatorio**; los demás, opcionales.
  El diálogo dice qué falta y con qué orden se instala (`conda install pandas`,
  `pip install pandas`). Versiones mínimas: **[abierto]** (propuesta: Python
  3.9 y numpy 1.22).
- **[propuesto] Qué se guarda.** En `desktop-settings.json`: cada entorno elegido
  con un id, su ruta, su clase (conda, venv, sistema), un nombre visible (el del
  entorno de conda, o la carpeta) y las versiones de la última comprobación.
  La página recibe **solo el id, el nombre y las versiones**.

## 4. Arrancar

- **[propuesto] Activar sin `conda activate`.** Un entorno de conda lanzado sin
  activar puede no encontrar sus DLL en Windows: numpy falla al importar (H19).
  El proceso principal hace lo que la activación hace con las variables:
  - conda (la carpeta tiene `conda-meta/`): antepone al `PATH` la carpeta del
    entorno y, en Windows, `Library\mingw-w64\bin`, `Library\usr\bin`,
    `Library\bin`, `Scripts` y `bin`; en macOS y Linux, `bin`. Fija
    `CONDA_PREFIX` y `CONDA_DEFAULT_ENV`;
  - venv (la carpeta tiene `pyvenv.cfg`): antepone `Scripts` o `bin` y fija
    `VIRTUAL_ENV`.
  - **Límite conocido:** no se ejecutan los guiones `etc/conda/activate.d` de
    cada paquete (GDAL, PROJ y algunos compiladores fijan ahí sus variables).
    Si hace falta, la alternativa es lanzar con `conda run -p <entorno>`:
    **[abierto]** si se ofrece como opción del entorno.
- **[propuesto] La orden.** `<python> -u <tse_bridge.py>`, sin shell, con
  `windowsHide`. Sin `-I`: el usuario puede depender de su `PYTHONPATH` o de sus
  paquetes de usuario. Además: `PYTHONIOENCODING=utf-8`, `MPLBACKEND=Agg` (las
  figuras salen como imágenes, como hoy) y la entrada estándar cerrada.
- **[propuesto] El puente dentro del instalador.** `electron/` va dentro del
  `.asar`, que un Python externo no puede leer (H19). El puente y el Python que
  comparte con Pyodide (sección 6) van en `electron/python/`, que se agrega a
  `asarUnpack` en `package.json`, como ya se hace con
  `electron/mcp-stdio-bridge.cjs`.
- **[propuesto] Carpeta de trabajo.** La carpeta personal del usuario.
  **[abierto]**: si es mejor la del primer archivo abierto en la app, para que
  `pd.read_csv("otro.csv")` encuentre los archivos vecinos.
- **[propuesto] Vida del proceso.** Un proceso a la vez. Termina con Reiniciar,
  al cambiar de motor, al recargar la ventana (`render-process-gone` y una
  navegación nueva de la página) y al cerrar la app (`before-quit`). Se termina
  **el árbol entero**: el código del usuario puede haber lanzado procesos hijos
  (en Windows, `taskkill /T /F`). Si el proceso muere solo, no se relanza: la
  consola dice que Python terminó, con su código de salida y las últimas líneas
  de `stderr`, y que las variables se perdieron.

## 5. El puente y el protocolo

- **[propuesto] El canal.** La salida estándar es del usuario (`print`, avisos
  de las bibliotecas, procesos hijos), así que el protocolo no puede ir por ahí
  (H19). El proceso principal escucha en `127.0.0.1`, en un puerto libre que
  elige el sistema, y le pasa al puente el puerto y un **secreto de 32 bytes**
  en variables de entorno. El primer mensaje del puente tiene que ser el
  secreto; si no lo es, se cierra la conexión. Se acepta **una sola** conexión
  y se deja de escuchar. Es el mismo modelo que el servidor MCP de la app
  (`electron/ai-mcp-server.cjs`: solo loopback y un secreto).
- **[propuesto] Los mensajes.** Son los mismos que hoy cruzan entre la página y
  el worker de Pyodide (lista en `src/workers/python-worker.js` y
  `src/python/python-runtime.js`): `run`, `complete`, `help`, `fetch`, `clear`,
  `figure-file`, `figures-forget` y `load-begin`, `load-chunk`, `load-end`,
  `load-abort`, con sus respuestas. Se agrega `interrupt` (sección 7). Cada
  mensaje es un largo de 4 bytes, una cabecera JSON y los bloques binarios que
  lleve (`Float64Array` en little-endian, que es lo que la app ya transfiere).
- **[propuesto] La salida.** Lo que Python escribe con `print` o `sys.stderr` el
  puente lo manda por el protocolo, con el id de la ejecución, como hoy. Lo que
  llega a los descriptores 1 y 2 sin pasar por Python (bibliotecas en C,
  procesos hijos) el proceso principal lo lee de los pipes y lo muestra en la
  consola sin id. `input()` da un error claro: "este panel no lee del teclado".
- **[propuesto] La página.** Un `LocalPythonEngine` en `src/python/`, con la
  misma interfaz pública que `PythonEngine` (`run`, `load`, `fetch`,
  `complete`, `help`, `clearVariables`, `figureFile`, `forgetFigures`, `stop`,
  `state`, `variables`), más `interrupt()`. `_pythonEngine()`
  (`src/app/methods/python-methods.js`) devuelve el motor elegido; el panel no
  sabe cuál tiene detrás.
- **[propuesto] El preload.** Canales `omv:python-local-*`: listar los entornos
  elegidos, abrir el diálogo para elegir, arrancar por id, enviar un mensaje,
  interrumpir y terminar; y dos eventos, mensaje y salida del proceso. Cada
  handler comprueba `fromMainWindow(event)` como los de la IA. **Ninguno recibe
  una ruta, un argumento ni una variable de entorno desde la página.**

## 6. El mismo Python en los dos motores

- **[propuesto]** El Python que acompaña al del usuario (ejecutar, listar
  variables, figuras, completar, ayuda, cargar señales) vive hoy como texto en
  `HELPERS_SOURCE` (`src/python/python-helpers.js`). Casi todo es Python
  común. Lo propio de Pyodide es poco:
  - `CodeRunner`, que ejecuta con `await` en el nivel superior. En CPython se
    hace con `compile(..., flags=ast.PyCF_ALLOW_TOP_LEVEL_AWAIT)` y un bucle de
    `asyncio`;
  - `micropip`, para `pip install`;
  - `to_memoryview()`/`to_py()`, para los bloques de la carga. En el puente
    llegan como `bytes`.
- **[propuesto]** Pasa a ser un archivo `.py` real con una capa pequeña por
  motor. Pyodide lo importa como texto (`?raw` de Vite) y el puente lo lee del
  disco. **Una sola fuente**: misma lista de variables, mismo completado y
  misma carga. Con eso, la **paridad de números** es por construcción: la
  página manda los mismos bloques `Float64` a los dos motores.

## 7. Detener

- **[propuesto] Interrumpir sin perder variables.** El puente escucha el canal
  en un hilo propio. Ante `interrupt` llama a `_thread.interrupt_main()`, que
  lanza `KeyboardInterrupt` en el código del usuario en la siguiente
  instrucción de Python. Funciona igual en Windows, macOS y Linux. Las
  variables quedan.
- **[propuesto] Forzar.** Una llamada en C que no vuelve (una `np.linalg` larga)
  no oye la interrupción. Si en 5 s la ejecución no terminó, el botón Detener
  pasa a **Forzar**, que termina el proceso, con la consola avisando que las
  variables se perdieron.
- **[propuesto]** La píldora de cálculo y su Cancelar (`CLAUDE.md`) hacen lo
  mismo que Detener: con Pyodide, terminar el worker, como hoy; con Python de la
  computadora, interrumpir.

## 8. Seguridad (responde a H10)

Hoy `electron/claude-code-setup.cjs` es el único lugar donde la app arranca
otro programa, con una orden fija. El Python de la computadora agrega otro, y
este ejecuta **código arbitrario con los permisos del usuario**. La regla de
fondo: **comprometer la página no tiene que alcanzar para ejecutar nada en la
computadora sin que el usuario lo vea en un diálogo nativo.**

- **[propuesto]** La ruta del intérprete nunca viaja desde la página: la eligen
  el diálogo nativo y el proceso principal, que la guardan (secciones 3 y 5).
- **[propuesto]** **Arrancar pide permiso** en un diálogo nativo del proceso
  principal: "Python de esta computadora: `<ruta>`. El código que ejecutes en el
  panel tendrá los permisos de tu usuario: podrá leer y escribir tus archivos y
  usar la red." Pide permiso **una vez por intérprete y por ejecución de la
  app**, con el foco en No.
  - Cambia la propuesta de H10, que pedía permiso **por contenido** (hash) del
    código. En una consola cada línea es contenido nuevo: el diálogo saldría en
    cada Enter y el usuario aprendería a aceptarlo sin leer.
- **[propuesto]** Una sesión o un proyecto guardan "motor: Python de esta
  computadora" y el nombre y las versiones del entorno, **nunca la ruta**. Al
  abrirse **no arrancan nada**: el panel ofrece arrancar, y arrancar pasa por el
  permiso de arriba. En otra computadora, sin ese entorno, ofrece elegir uno.
- **[propuesto]** Código de otra persona: como hoy, un `.py` abierto o soltado
  **nunca se ejecuta solo**.
- **[propuesto] Los asistentes de IA** (`run_python`, por MCP y por el panel del
  asistente): con Pyodide, la app pide permiso una vez por conexión. Con Python
  de la computadora, ese código podría venir de una inyección de instrucciones
  en un documento que el modelo leyó. Se propone pedir permiso **en cada
  ejecución**, en un diálogo nativo que muestra el código. **[abierto]**:
  pedir permiso en cada ejecución, o negar `run_python` mientras el motor sea
  el local.
- **[propuesto]** `docs/desktop-security.md` gana una sección "Python de la
  computadora" con todo lo de arriba. Su frase "the one place the app starts
  another program" deja de ser cierta y se corrige.
- La red: el proceso de Python **no** pasa por el filtro de la página
  (`onBeforeRequest`). Sale a internet como cualquier programa del usuario. El
  diálogo de permiso lo dice, y el documento de seguridad también.

## 9. Paquetes

- **[propuesto]** Con Python de la computadora, `pip install` en la consola **no
  instala**: responde que se instala desde una terminal del entorno
  (`conda install …` o `pip install …`, con el nombre del entorno) y que
  después hay que reiniciar Python en el panel. Instalar con pip dentro de un
  entorno de conda sin que el usuario lo decida puede romper el entorno.
- **[propuesto]** El aviso de un módulo que falta (`import sklearn`) da la misma
  orden, sin consultar el catálogo de Pyodide.

## 10. Plataformas

| Sistema | Qué puede fallar (H19) | Respuesta |
|---|---|---|
| Windows | `python.exe` es el alias de la Microsoft Store | Se excluye de la búsqueda; si se elige a mano, la comprobación falla y lo dice |
| Windows | Entorno de conda sin activar: numpy no encuentra sus DLL | `PATH` de activación (sección 4); probado en CI (sección 11) |
| Windows | Terminar el proceso no termina sus hijos | `taskkill /T /F` sobre el árbol |
| macOS | La app abierta desde el Finder no hereda el `PATH` de la terminal | No se usa el `PATH`: búsqueda por carpetas conocidas y "Buscar archivo…" |
| macOS | Gatekeeper o un Python de Xcode (`/usr/bin/python3`) que pide instalar herramientas | La comprobación tiene tiempo límite y muestra lo que el programa respondió |
| Todos | El `.asar` | `electron/python/` en `asarUnpack` |
| Todos | El proceso muere solo (memoria) | Mensaje con código de salida y `stderr`; no se relanza |

## 11. Pruebas

- **[propuesto]** `test:python-local-bridge`: Node arranca el puente con un
  Python real (en el CI de Ubuntu, `python3` con numpy, pandas y matplotlib
  instalados por pip) y prueba el saludo con el secreto (y que se rechace uno
  equivocado), `run`, la salida de Python y la de C, `input()`, la carga por
  bloques, `interrupt` con las variables que quedan, Forzar y la salida del
  proceso.
- **[propuesto]** Paridad: el mismo CSV cargado en modo lazy sobre DuckDB-WASM
  (Node) y en memoria, cargado en Pyodide y en Python de la computadora, con el
  mismo código, debe dar los mismos números bit a bit. Toma como modelo
  `scripts/test-lazy-python-load.mjs`.
- **[propuesto]** Pruebas puras, con un sistema de archivos falso, como
  `scripts/test-claude-desktop-setup.mjs`: la búsqueda, la exclusión del alias de
  la Store, el `PATH` de activación de conda y de venv en cada sistema, y que
  ningún canal `omv:python-local-*` acepte una ruta.
- **[propuesto]** En `desktop-release.yml`, en Windows y macOS: un entorno de
  micromamba con numpy, y una prueba de humo del instalador ya construido que lo
  elige, lo comprueba, ejecuta `import numpy; numpy.arange(3).sum()` y lo
  termina.
- **[abierto]** Una e2e del panel con el motor local. Hoy no hay e2e que maneje
  Electron, solo `scripts/smoke-test-desktop.mjs`.
- Cada `test:*` nuevo va en `package.json` y cada `e2e:*` en un grupo de
  `scripts/e2e-groups.mjs`.

## 12. Decisiones abiertas

1. Versiones mínimas de Python y de numpy (propuesta: 3.9 y 1.22).
2. `conda run` como alternativa para los entornos que necesitan
   `activate.d` (sección 4).
3. La carpeta de trabajo: la personal o la del primer archivo abierto
   (sección 4).
4. Los asistentes de IA con el motor local: permiso en cada ejecución, o no
   ejecutar (sección 8).
5. Una e2e en Electron (sección 11).
6. El nombre visible en los cinco idiomas: "Python de esta computadora",
   "Python local" u otro.

## 13. Etapas de trabajo

Cada una con su pull request:

1. **El Python común en un `.py`** (sección 6), sin cambiar nada de lo que se
   ve. Las pruebas de Pyodide existentes tienen que seguir pasando igual.
2. **El puente** (`electron/python/tse_bridge.py`) y `test:python-local-bridge`.
3. **El proceso principal:** búsqueda, comprobación, activación, arranque,
   permiso, canales del preload, `asarUnpack` y `docs/desktop-security.md`.
4. **La página:** `LocalPythonEngine`, el selector, Detener e interrumpir,
   `pip`, los textos en los cinco idiomas y el tema **Python** de la Ayuda.
5. **CI de Windows y macOS** con micromamba (sección 11), y
   `docs/python-scripting-engine.md` al día.
