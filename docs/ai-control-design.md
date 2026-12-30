# Una IA que maneja Unditas: diseño

**Estado: etapa 1 (prototipo) construida, 16 de diciembre de 2026; etapa 2
replanteada tras la primera prueba real; su PR 2a (Python) hecho el 17 de
diciembre, "Conectar una aplicación" de la 2b (Claude Code y Claude Desktop
en un clic) y la 2c (plots, vista, opciones, tipos e imagen), la 2d (todos los
análisis), la 2e (variables, estadísticas, transformaciones, herramientas de
datos, fórmulas y borrar), la 2f (cursores, exportar, guardar, abrir, el
registro de actividad completo y el tema de Ayuda) y, de la 2b, los fragmentos
para Codex CLI, Gemini CLI, Cursor, VS Code, Windsurf, Zed, Cline y LM
Studio. Etapa 2 cerrada el 19 de diciembre (el plugin, diferido); etapa 3
(panel de chat con clave propia) hecha: los adaptadores, el bucle y el lado
del proceso principal (3a) y el panel (3b). Etapa 4 (modelo local) hecha.
Etapa 5 (todo lo que se hace a mano, también por comando) en curso: 5a (el
layout y los tamaños), 5b (opciones y pestañas), 5c (señales y vista), 5d (la vista de
cada análisis, con el tablero y la animación de 5f), 5e (archivos y variables) y 5f
(audio, panel de Python, crear un dataset, el mapa de un archivo de grilla) hechas;
5g (la revisión "por voz": lo que quedaba sin comando, y la Ayuda) hecha.** El dueño revisó la propuesta y
pidió seguir al prototipo con las recomendaciones de la sección 14. Lo
construido, y dónde se aparta de lo propuesto, está en la sección 15. La
sección 16 cuenta la primera prueba con Claude Code y lo que cambia por ella:
Python (6.2, 6.3, 7.1, 8.1), el plan de la etapa 2 (13) y sus decisiones
(14, aceptadas por el dueño).

Marcas, como en las notas de Python: **[decidido]** lo fijó el dueño antes de
este documento; **[propuesto]** es la propuesta de este documento;
**[abierto]** hay que decidirlo en la revisión (sección 14 los junta).

---

## 1. Qué se quiere, en una página

Que un modelo de lenguaje (Claude, ChatGPT, Gemini, un modelo local) pueda
manejar la app como la maneja una persona: abrir un archivo, poner señales en
un plot, elegir el tipo de plot y el análisis con sus parámetros, aplicar
herramientas de datos, mover cursores, exportar y ejecutar Python, y leer lo
que resulta para decidir el paso siguiente.

Lo ya decidido **[decidido]**:

1. **Una capa de comandos con esquema JSON**, no los métodos internos. Los
   métodos que usa la guía animada (`plotManager.addTrace`,
   `_compactSetPlotMode`, …) no son una superficie estable para un modelo.
   Cada comando valida sus argumentos y llama **al mismo código que la GUI**,
   de modo que el modo lazy y la píldora de cálculo con Cancelar sigan valiendo
   (CLAUDE.md).
2. **El modelo recibe un resumen del estado**, nunca los datos crudos.
3. **`run_python(code)`** ejecuta en el Pyodide del panel y devuelve salida,
   error o figura, para que el modelo corrija en bucle.
4. **Primero un servidor MCP en la versión desktop** (Electron), para que el
   usuario use su propia suscripción desde su propio cliente. **Después** una
   clave de API propia con un panel de chat en la app (sirve también en la web).
   **Más adelante**, opcional, un modelo local (Ollama, llama.cpp).
5. **Privacidad**: la app promete "tus datos no se envían por la web". Todo lo
   que mande datos a un proveedor es opt-in y se dice claramente; los comandos
   devuelven resúmenes, no archivos.
6. **Las acciones destructivas piden confirmación** (borrar plots, cerrar
   archivos).

La forma que propone este documento **[propuesto]**:

```
 Cliente del usuario                      Unditas (desktop)
 ┌──────────────────────┐                ┌─────────────────────────────────────────────┐
 │ Claude Desktop ──────┼─ stdio ─┐      │ proceso principal (Electron, Node)          │
 │ Claude Code, Codex,  │         │      │  ┌─────────────────────────┐                │
 │ Gemini CLI, Cursor,  ├─ HTTP ──┼──────┼─▶│ servidor MCP            │                │
 │ VS Code, LM Studio   │  local  │      │  │ 127.0.0.1, token, Origin│                │
 └──────────────────────┘         │      │  └──────────┬──────────────┘                │
        puente stdio ◀────────────┘      │             │ IPC (llamada, resultado,      │
        (el ejecutable de la app         │             │      cancelación)             │
         con ELECTRON_RUN_AS_NODE)       ├─────────────┼───────────────────────────────┤
                                         │ renderer    ▼                               │
 Panel de chat (etapa 3) ───────────────▶│  capa de comandos  src/ai/                  │
 Modelo local  (etapa 4) ───────────────▶│   catálogo + validación + privacidad +      │
                                         │   confirmación + registro de actividad      │
                                         │             │                               │
                                         │             ▼  las mismas funciones que la  │
                                         │   app.*, plotManager.*  GUI (lazy, píldora,│
                                         │   Python (Pyodide)       Cancelar)          │
                                         └─────────────────────────────────────────────┘
```

Una sola capa de comandos, tres maneras de llegar a ella. El catálogo (nombres,
esquemas, anotaciones) es un módulo puro que leen el proceso principal (para
`tools/list`), el renderer (para ejecutar) y los tests.

---

## 2. Lo que hay hoy en el código

Relevado el 16 de diciembre de 2026. Lo que condiciona el diseño:

| Hecho | Dónde | Consecuencia |
|---|---|---|
| No hay una API de acciones. `window.app` es la instancia de `OpenModelicaViewer` y sus métodos se instalan por mixins. | `app.js`, `src/app/viewer-app.js` | La capa de comandos es nueva; no envuelve una API existente. |
| Las herramientas de datos y las exportaciones **leen sus parámetros del formulario** (`document.getElementById`). | `_commitDataToolNow` (`src/app/methods/data-tools-methods.js:1130`), `commitResampleTool`, `commitXcorrTool`, `commitCollapseTool` | Hay que separar "leer el formulario" de "ejecutar con estos parámetros", y que la GUI y el comando llamen al segundo. El núcleo ya existe: `_createDataToolVariable(context, config)` (:1171) y `_normalizeDataToolParams` (:3508). |
| Las confirmaciones destructivas son `Modal.confirm`, una promesa que espera a la persona. | `src/ui/modal.js:24`; `removeFile` (`file-methods.js:4409`) pregunta `closeFileWarning` y, con datasets derivados, `_confirmClosingDerivedDatasets` | Sirve tal cual como compuerta: un comando que la atraviesa espera a que el usuario conteste en la app. Falta que diga **quién** pide. |
| Algunas acciones no confirman nada: cerrar un panel (`layout-manager.js:117`), vaciarlo (`_clearPanel`), quitar una traza. | | El comando pide confirmación aunque la GUI no lo haga (sección 7). |
| `_toggleTimeseriesAnalysisMode` apaga el análisis si ya está puesto; el menú lo evita ("elegir el análisis que ya está no cambia nada"). | `interaction-methods.js:5057`, `marks-methods.js:1325` | El comando llama `_requestModeChange` (:5065), no el toggle, y es idempotente. |
| Un cambio de modo entre familias con trazas muestra un aviso en el panel que no se puede esperar. | `_showModeChangeWarning` (:5092) | Hay que darle una forma esperable (una promesa) a ese aviso. |
| `removeTrace` sólo sirve para una serie temporal; cada análisis tiene su `_remove…FromLegend`. | `plot-manager.js:1701`, tabla `COMPACT_ANALYSES` (`compact-analyses.js:62`) | Un `remove_signal` despacha por modo con esa tabla. |
| **No hay promesa ni evento de "el análisis terminó"**. El banco de respuesta lo deduce mirando la píldora, las ranuras de ejecución y `_analysisSettled`. | `analysis-busy-methods.js:394`, `scripts/bench-analysis-responsiveness.mjs:441-505` | Hace falta `whenAnalysisSettled(panelId, {signal})`, alimentada por `_noteAnalysisStatus` (:427). Le sirve también a los e2e. |
| La lectura de los cursores sólo existe como HTML. | `_updateCursorBox` (`interaction-methods.js:4125`) | Separar un objeto de lectura (valores, Δx, Δy) del dibujo. |
| Un resumen casi listo: `_seenColumnsInfo(fileId)` da tiempo, tipo de eje, lazy, filas y variables con unidad; `_createSessionSnapshot({includeData:false})` da plots, modos y estados de análisis. | `seen-columns-methods.js:76`, `session-methods.js:245` | El resumen de estado se arma con eso, sin recorrer arreglos. |
| El renderer de Electron sólo puede pedir a su propio origen; todo lo demás se cancela. | `onBeforeRequest` en `electron/main.cjs:663`, `navigation-policy.cjs` | El MCP vive en el proceso principal; el panel de chat en desktop también llama al proveedor desde ahí. |
| El servidor local del desktop (`/__omv_local__/file`) sólo comprueba el `Host`; no tiene token. | `electron/local-file-http.cjs:77` | El MCP **no** se monta ahí: escucha aparte, con token (sección 9.1). |
| No hay bloqueo de instancia única ni canal principal → renderer para órdenes. | `electron/main.cjs`, `preload.cjs` | Se agregan (sección 9.1). |
| Python: `app._pythonEngine().run(code, {onOutput})` devuelve `{ok, value}` o `{ok:false, error:{type, message}}`; las figuras llegan como PNG por `onOutput`. Cargar señales: `_pythonLoadFile(fileId, names, form)`. | `src/python/python-engine.js:276`, `python-load-methods.js:124` | `run_python` es una envoltura fina, y corre **en la consola del panel**, a la vista. |

---

## 3. Principios de la capa de comandos

1. **El mismo camino que la GUI.** Un comando nunca reimplementa un cálculo.
   Si la GUI hace "leer formulario → normalizar → ejecutar", el comando hace
   "leer argumentos → la misma normalización → la misma ejecución". Donde hoy
   las dos cosas están pegadas, se separan (sección 8) y la GUI pasa a usar la
   pieza separada. Así un archivo lazy se lee entero por SQL o por stream, la
   píldora aparece, Cancelar funciona y los números son los mismos bits.
2. **Idempotente donde se pueda.** `set_analysis` con el análisis que ya está
   cambia sólo los parámetros; `add_signal` de una señal que ya está no la
   duplica (la app ya lo ignora).
3. **Errores que el modelo pueda corregir.** Un argumento inválido devuelve un
   error con código, mensaje y una pista (`hint`): los valores permitidos, la
   señal más parecida, el id correcto. El modelo reintenta.
4. **Resúmenes, no datos.** Ningún comando devuelve arreglos de valores de una
   señal. Devuelve nombres, unidades, cantidades, rangos y resultados de
   análisis resumidos (sección 5 y 10).
5. **Un comando a la vez** por ventana, en cola. El usuario puede seguir usando
   la app mientras tanto; el resumen de estado lleva un número de revisión para
   que el modelo note que algo cambió por debajo.
6. **Nada de más de 250 ms en el hilo principal** (CLAUDE.md, "Does not hold
   the page"): la capa de comandos no calcula; arma resúmenes con lo que la app
   ya tiene en caché y espera lo que corre en workers o en DuckDB.
7. **Las descripciones para el modelo, en inglés.** Los nombres y descripciones
   de herramientas son texto para el modelo, no interfaz: un solo idioma, el
   que mejor siguen los modelos. Todo lo que ve el usuario (diálogos, ajustes,
   registro de actividad, errores mostrados) va en `translations.js` en los
   cinco idiomas **[propuesto]**.

---

## 4. Identificadores

- **Archivo**: el `fileId` de la app (`f1`, `f2`, …; `file-methods.js:335`).
- **Plot (panel)**: el `panelId` del layout (`p_` + 7 caracteres). Además se
  acepta `"active"` (el panel activo) y un índice 1-based en orden de lectura
  (`{"index": 2}`) porque el modelo suele hablar de "el segundo plot".
- **Señal**: `{ "file": "f1", "name": "pendulum.phi" }`, donde `name` es la
  clave en `data.variables` (la ruta completa en un `.mat`, el nombre de
  columna en un CSV). Si hay un solo archivo abierto, `file` puede faltar.
- **Valores del eje x**: un número en las unidades del eje (segundos, o índice
  de fila) o, en un eje de calendario, una fecha ISO 8601 (`"2024-03-01T00:00:00Z"`;
  la app guarda milisegundos UTC).

Los ids valen mientras dure la sesión de la app. El resumen de estado los da
todos; el modelo no los inventa.

---

## 5. El resumen de estado

`get_state` devuelve esto (ejemplo, nivel `brief`):

```json
{
  "revision": 41,
  "app": { "edition": "desktop", "language": "es", "python": "ready" },
  "files": [
    {
      "id": "f1", "name": "pendulum.mat", "format": "mat",
      "mode": "memory",
      "rows": 5001, "rows_exact": true,
      "time": { "name": "time", "kind": "seconds", "unit": "s",
                "start": 0, "end": 10, "step": "uniform 0.002" },
      "variables": { "count": 37, "first": [
        { "name": "pendulum.phi", "unit": "rad", "kind": "variable" },
        { "name": "pendulum.w",   "unit": "rad/s", "kind": "variable" }
      ], "more": "list_variables(file='f1', offset=20)" },
      "derived": [ { "name": "phi_smooth", "made_by": "movingAverage" } ]
    },
    {
      "id": "f2", "name": "meter_2023.csv", "format": "csv",
      "mode": "lazy", "lazy_reason": "size",
      "rows": 52560000, "rows_exact": true,
      "time": { "name": "timestamp", "kind": "calendar",
                "start": "2023-01-01T00:00:00Z", "end": "2023-12-31T23:59:59Z" },
      "variables": { "count": 4, "first": [ "…" ] }
    }
  ],
  "tabs": { "count": 1, "active": 0 },
  "plots": [
    {
      "id": "p_k3x9a1b", "index": 1, "active": true,
      "type": "timeseries", "analysis": "fft",
      "signals": [ { "file": "f1", "name": "pendulum.phi", "axis": "y" } ],
      "x_range": { "start": 0, "end": 10, "zoomed": false },
      "analysis_state": { "status": "done",
        "settings": { "windowType": "hann", "zeroPaddingFactor": 2 },
        "range": { "full": true } },
      "cursors": null
    }
  ],
  "python": { "panel_open": true, "variables": 3, "internet": false }
}
```

Reglas:

- **Sólo metadatos y configuración.** Nombres, unidades (`_extractUnit` de la
  descripción y los reemplazos de unidad), tipos, cantidades de filas, el
  rango del eje de tiempo, qué muestra cada plot, el análisis activo con sus
  ajustes y su estado (`loading`, `done`, `error`, `cancelled`). Ningún valor
  de una señal.
- **En lazy, del archivo, nunca del resumen en memoria** (CLAUDE.md, regla 1):
  filas de `data._duckdb.totalRows`, extremos del tiempo de un `min/max` en
  DuckDB con la señal de la ejecución. En memoria, de las extensiones en caché
  (`_finiteExtent(..., {cache:true})`).
- **Acotado.** Las variables se listan hasta 20 por archivo; el resto con
  `list_variables` (paginado, con filtro). `detail: "full"` agrega las opciones
  de cada plot (apilado, eje y2, escalas log, marcas NaN/huecos/muestras),
  transformaciones de archivo y el árbol de grupos de un `.mat`. Objetivo: un
  `brief` típico por debajo de 2 000 tokens.
- **Se arma con lo que la app ya tiene**: `_seenColumnsInfo`, `_timeAxisModel`,
  `_createSessionSnapshot({includeData:false})` y `_activeAnalysisId`. Una
  prueba fija que el resumen no recorra arreglos (sección 12).
- Los textos que vienen del archivo (nombres de columna, descripciones,
  atributos de un netCDF) van como **datos**, entre comillas JSON; nunca se
  concatenan a instrucciones (sección 11, inyección).

---

## 6. El catálogo de comandos

### 6.1 Convenciones

- Esquemas en JSON Schema 2020-12, con `additionalProperties: false` en todo
  objeto: un argumento desconocido es un error con pista, no algo que se
  ignora.
- Cada comando lleva anotaciones MCP (`readOnlyHint`, `destructiveHint`,
  `idempotentHint`, `openWorldHint: false`) y dos propias:
  - `confirm`: `never` | `always` | `if-needed` (sección 7);
  - `privacy`: el nivel mínimo que necesita (`structure`, `results`, `python`;
    sección 10).
- **Respuesta**: `structuredContent` con el resultado, y el mismo JSON como
  texto para los clientes que no leen `structuredContent` (lo pide la
  especificación). Las imágenes (figuras de Python, captura de un plot) van
  como contenido `image` aparte.
- **Error**: `isError: true` y
  `{ "error": { "code": "...", "message": "...", "hint": { ... } } }`.
  Códigos: `invalid_arguments`, `unknown_file`, `unknown_plot`,
  `unknown_signal`, `not_available_in_mode`, `incompatible_time_axis`,
  `denied_by_user`, `confirmation_timeout`, `cancelled_by_user`, `superseded`,
  `timeout`, `privacy_level`, `python_unavailable`, `busy`, `paused`,
  `internal`.
- **Trabajo largo**: los comandos que calculan esperan hasta `wait_s`
  (por defecto 60, máximo 300). Si no terminó, devuelven
  `status: "computing"` y el trabajo sigue con la píldora a la vista; el
  modelo lo consulta con `get_analysis_result`. Si el usuario aprieta
  Cancelar, el comando devuelve `cancelled_by_user` y el resumen de los
  ajustes que volvieron (sección 8.3).

Definiciones comunes:

```json
{
  "$defs": {
    "FileRef":   { "type": "string", "pattern": "^f[0-9]+$" },
    "PlotRef":   { "oneOf": [
                    { "type": "string", "pattern": "^p_[a-z0-9]+$" },
                    { "const": "active" },
                    { "type": "object", "properties": { "index": { "type": "integer", "minimum": 1 } },
                      "required": ["index"], "additionalProperties": false } ] },
    "SignalRef": { "type": "object",
                   "properties": { "file": { "$ref": "#/$defs/FileRef" },
                                   "name": { "type": "string", "minLength": 1 } },
                   "required": ["name"], "additionalProperties": false },
    "AxisValue": { "oneOf": [ { "type": "number" }, { "type": "string", "format": "date-time" } ] },
    "Range":     { "oneOf": [
                    { "type": "object", "properties": { "full": { "const": true } },
                      "required": ["full"], "additionalProperties": false },
                    { "type": "object", "properties": { "start": { "$ref": "#/$defs/AxisValue" },
                                                        "end":   { "$ref": "#/$defs/AxisValue" } },
                      "required": ["start", "end"], "additionalProperties": false } ] },
    "Wait":      { "type": "number", "minimum": 0, "maximum": 300, "default": 60 }
  }
}
```

### 6.2 La lista

| Comando | Qué hace | Anot. | Confirma | Privacidad | Llama a |
|---|---|---|---|---|---|
| **Estado** |||||
| `get_state` | El resumen de la sección 5 | RO | no | structure | `_seenColumnsInfo`, `_createSessionSnapshot` |
| `list_variables` | Variables de un archivo, paginadas y filtradas | RO | no | structure | `data.variables`, `_seenColumnsInfo` |
| `describe_signal` | Unidad, tipo, filas, rango; con `stats`, mín/máx (y dónde ocurren: `min_at`, `max_at`, para poner un cursor ahí)/media/desvío/primero/último/NaN sobre **todas** las filas | RO | no | structure; `stats` → results | `_showPanelStats` y su versión lazy (`stats-lazy-methods.js`) |
| `get_analysis_result` | Resultado resumido del análisis de un plot (6.3) | RO | no | results | `plot._fftSpectra`, `_curveFitResults`, … |
| `get_cursors` | Lectura de los cursores A/B (valores, Δx, Δy) | RO | no | results | lectura separada de `_updateCursorBox` |
| `capture_plot` | PNG de un plot o de una de sus vistas | RO | no | python* | `_exportPlotImage` a memoria |
| **Archivos** |||||
| `open_file` | Abre un archivo por ruta (desktop) o un ejemplo; con `workspace`, una vista o un proyecto guardados | — | si la ruta no se abrió antes; un ejemplo que es un proyecto (o que vacía los plots), en el diálogo del asistente, y la app no pregunta otra vez (`_exampleConfirmKey`, `loadExample(id, { confirmed })`) | structure | `_readLocalResultPath` → `loadFiles`; `loadExample`; `loadSessionOrProjectFile` |
| `close_file` | Cierra un archivo (y lo que depende de él) | D | **siempre** | structure | `removeFile` |
| `set_file_transform` | Desplazamiento de tiempo, ganancia, offset, recorte, modo de tiempo; el origen del eje (el tiempo del archivo o un índice de filas), 24 h o AM/PM, segundos como duración o calendario desde un origen, el paso de un índice (de la lista o propio) y cómo se muestra | idem | no | structure | `_updateFileTransform` con los parches de cada control del panel |
| `set_file` | Archivo activo, el modo de Recargar, recargar (o como versión nueva), otra hoja del libro Excel, Δt y factor de los huecos, el índice o el Δt del eje de tiempo como señal, la actualización en vivo (escritorio) y lo que hacen los plots mientras llegan filas | — | no | structure | `setActiveFile`, `_setReloadAsNewVersionMode`, `reloadActiveFile` / `reloadActiveFileAsNewVersion`, `openExcelSheet`, `_setGapSettings`, `_materializeTimeAxisVariable`, `_startLiveUpdate`, `_setLiveUpdateInterval`, `_setLiveViewPolicies` |
| `set_variable` | Unidad, invertir el signo, renombrar (una señal hecha en la app), la fórmula de una señal de fórmula, transponer una matriz de MATLAB | idem | no | structure | `setVariableUnit`, `setVariableSignInverted`, `_renameVariable`, el ✎ del editor de fórmulas (`_editDerivedVariable` + `createDerivedVariable`), `_transposeMatlabMatrixNode` |
| `convert_to_parquet` | Convierte un CSV, texto u hoja de cálculo por su ruta (escritorio) | — | **siempre** (escribe en disco) | structure | `convertFileToParquet` con el archivo dado |
| **Plots** |||||
| `create_plot` | Divide un panel (▶ ◀ ▼ ▲) o arma una grilla | — | la grilla, si hay algún plot con trazas (rehace todo el layout) | structure | `splitPanel`, `resetToGrid` |
| `set_layout` | Tamaños y disposición: la parte de un split que toma un plot (como arrastrar su borde), alturas en px en el área con scroll, scroll sí/no (al activarlo se apaga también el zoom con la rueda, como hace el botón, y al quitarlo vuelve: la respuesta lo dice en `notes`), barra lateral (visible, ancho), barra superior, panel de Python (abierto, alto, vista, editor, columnas o apilado y sus partes), panel Asistente (abierto, posición, tamaño), volver a un plot | idem | `reset` si algún plot tiene trazas | structure | `setPanelShare`, `setPanelScrollHeight`, `reset`, `_setScrollablePlotArea`, `toggleSidebar`/`setSidebarWidth`, `toggleTopBar`, `_pythonSetDock`, `_aiChatSetGeometry` |
| `remove_plot` | Cierra un panel | D | **siempre** | structure | `closePanel` |
| `set_app_options` | Tema, idioma, pantalla completa, los interruptores de Opciones, la leyenda, los ajustes de pantalla (puntos, refresco, separadores, límites de archivo, resultados lazy), el zoom de la ventana (desktop), el layout de teléfono, vaciar los resultados guardados en disco | idem | no | structure | el `change` de cada interruptor, el clic de cada esquina, `toggleTheme`, `chooseLanguage`, `_setDisplaySettings`, `omvDesktop.setZoom`, `_setCompactLayoutOverride`, `clearKeptResults` |
| `copy_to_clipboard` | Aprieta el botón de copiar de un plot: la lectura de los cursores o el resultado de su análisis; el texto va al portapapeles, no al modelo | — | no | structure | `.cursor-copy-btn`, `.copy-results-btn` |
| `show_help` | La Ayuda en un tema (y su texto, para leerlo en voz alta), la guía animada en una demo, los formatos, el formulario de comentarios; `close` cierra lo abierto | — | no | structure | `showHelp`, `openGuide`, `showSupportedFormats`, `showFeedbackForm` |
| `set_tab` | Pestañas: cambiar, agregar, duplicar, cerrar, cerrar todas, renombrar, mover | — | cerrar una con señales; cerrar todas | structure | `switchTab`, `addTab`, `duplicateTab`, `closeTab`, `closeAllTabs`, `renameTab`, `moveTab` |
| `clear_plot` | Vacía un panel | D | **siempre** | structure | `_clearPanel` |
| `set_plot_type` | `timeseries`, `dashboard`, `phase2d`, `phase2dt`, `phase3d`, `state-anim-2`, `state-anim-3` | idem | si cambia de familia con trazas (las borra) | structure | `_requestModeChange` |
| `add_signal` | Pone una o más señales en un plot (en fase, en orden x, y, z); `same_name` lista las señales del mismo nombre de otros archivos abiertos que no dibujó, para que la respuesta diga de cuál archivo es | idem | no | structure | `_handleVariableDrop` / `_addDroppedVariables` con `withActiveFile` |
| `remove_signal` | Quita una señal de un plot, en cualquier modo | — | no | structure | `removeTrace` o el `_remove…FromLegend` del modo |
| `set_x_range` | Zoom en x (o `full`) | idem | no | structure | `Plotly.relayout` → `_onRelayout`, `_autoScalePlot` |
| `set_plot_options` | Por tipo de plot: en el tiempo, apilado, eje y2, log, marcas NaN/huecos/muestras/repetidos, forma de línea, y `apply_to_all` (como Mayús+clic); en 2D, 2D+t y 3D, líneas/puntos, tamaño y opacidad de los puntos, 1:1, log x/y, proyección | idem | no | structure | los toggles de los menús Vista y Marcas, `_setPanelLineShape`, `_setLineShapeOnAllPlots`, `_setPhase2dDisplayMode`, `_setPhase2dMarkerSetting`, `_toggleEqualAspect2D`, `_togglePhase2dLogAxis`, `_toggleProjection` |
| `set_trace` | Una señal de un plot, como su menú en la leyenda: ocultar/mostrar, sólo esta, color, eje y/y2, escalones, lugar en la leyenda; un par por su número | — | no | structure | `_setTimeseriesLegendSelection`, `_setPhaseLegendSelection`, `_setTraceStyleColor`, `_moveTimeseriesTraceToAxis`, `_setTimeseriesTraceLineShape`, `_moveTraceStyle` |
| `set_view` | Encuadre: autoescala (⛶), Ajustar X / Ajustar Y, rango y e y2 de una serie, rangos x e y de un 2D, cámara y giros de un 3D | idem | no | structure | `_autoScalePlot`, `_autoScalePlotAxis`, `_setPlotAxisRange`, `_setCamera`, `_animateRotation` |
| `compare_across_files` | Las mismas señales de los otros archivos abiertos (⧉) | idem | no | structure | `_compareAcrossFiles` |
| `set_animation` | Una animación de estados: reproducir/pausar, velocidad, un instante (pausada), las casillas de su barra (trayectoria, traza, flechas, normalizar, zoom en x) y de dónde lee dx/dt la derivada de cada variable de estado (`derivatives`: `auto`, `signal`, `computed`, `none`); en modo de ahorro dice qué filas reproduce (`rows`) y `read_file` las lee del archivo tras un Cancelar | — | no | structure | los controles de `.state-anim-controls`, `_stateAnimTogglePlay`, `_setStateDerivativeChoice` |
| `set_audio` | La franja de audio (🔊): abrirla o cerrarla, reproducir, pausar, detener, la señal, un instante, bucle, quitar la media, volumen, silencio, Todo o Ventana visible; responde lo que la franja muestra (señales que suenan o por qué no, rango, instante, notas) | — | no | structure | `_toggleAudioStrip` y los controles de `.audio-strip` (los mismos eventos que un clic), `_audioSeekToDataTime`, `_audioCancelLoad` |
| `set_dashboard` | Un tablero: tamaño de las tarjetas, seguir el último valor o un instante, título, descripción, fondo, decimales, ancho y lugar de una tarjeta, separadores (agregar, editar, quitar) | — | no | structure | `_setDashboardSize`, `_setDashboardFollow`, `_setDashboardTime`, `_renderDashboardCards`, `_addDashboardSeparator`, `_removeDashboardSeparator`, `_moveDashboardItem` |
| `undo_view` | Deshace el último cambio de vista de un plot | — | no | structure | `undoView` |
| **Análisis** |||||
| `set_analysis` | Pone (o cambia) un análisis con parámetros y rango; `none` lo apaga | idem | no | results | `_requestModeChange`, `_ensure…State`, `_schedule…Recompute` |
| `set_analysis_view` | La vista de un análisis: apilado o lado a lado, plegar la serie, el panel de opciones, los residuos o la tabla, el divisor, el ajuste o segmento activo, Reset, Actualizar, encuadrar su panel y sus rangos, invertir un par, zoom al segmento y la banda de una tendencia, el eje log, la unidad de período y los límites de la FFT, la parte de las barras junto a la torta de una integral | — | no | structure | `_setIntegralPieSplit`, el `_set…Layout`, `_toggle…TimeSeries`, `_toggle…Options`, `_reset…View` de cada análisis, `_setAnalysisSplit`, `_fitAnalysisPane`, `_setPlotAxisRange`, `_invertCorrelationPair`, `_zoomTrendSegment`, `_seedTrendBandFromResult`, `_applyFftAxisLimits` |
| `save_fit_as_signal` | Guarda el ajuste activo de un ajuste de curvas, o su residuo, como señal nueva | — | no | structure | `_saveCurveFitSignal` |
| `cancel_analysis` | Lo mismo que el botón Cancelar de la píldora | idem | no | structure | `_cancelAnalysisComputation` |
| **Herramientas de datos** |||||
| `create_dataset` | Un dataset hecho en la app, como la página Crear datos: eje (segundos, duración o calendario; paso o frecuencia; duración; inicio), señales por una forma de la página (seno, cuadrada, triangular, diente de sierra, escalón, rampa, chirp, SPWM, ruido, caminata; sus controles, y escalones) o por fórmula de t, y los escenarios de energía (solar, hogar, ciudad, viento) con sus valores | — | no | structure | `_createSharedDataset` (el mismo camino que Crear y que un enlace compartido: el worker para uno grande) |
| `set_map` | El mapa de un archivo de grilla (NetCDF, GRIB), por sus controles: abrir y cerrar, variable, nivel, otra dimensión, paso de tiempo (número, fecha, un salto), salto, velocidad, Play, paleta, escala (a mano, ajustada, robusta, simétrica, siguiendo cada paso), zoom, panel, lista; el inspector fijado en una celda (y copiar su lectura); extraer un punto (vecino o bilineal) o una región en los niveles elegidos, otra variable en un lugar, marcar series y graficarlas | — | no | structure | los controles de `#gridded-view`, `_openGriddedMap`, `_griddedStep`, `_griddedAutofit`, `_griddedZoomTo`, `_griddedPinAt`, `_griddedExtractPoint`, `_griddedExtractRegion`, `_griddedPlotChecked` |
| `remove_map_places` | Quita lugares del mapa (P1, R1…), series de un lugar o todos: sus señales salen del archivo | D | **siempre** | structure | `_griddedRemoveGroup`, `_griddedRemoveSet` |
| `export_map` | Guarda el mapa (PNG, SVG, CSV del campo) o las series extraídas (CSV, o su vista previa en PNG o SVG) | — | **siempre** | structure | `_griddedExportMap`, `_griddedExportSeries` con la respuesta del diálogo dada |
| `run_data_tool` | Aplica una herramienta; crea una variable o un dataset | — | no | structure | `_normalizeDataToolParams` → `_createDataToolVariable` / `_compute…Dataset` |
| `create_formula` | Crea una variable con una fórmula | — | no | structure | `_createFormulaVariableFor` |
| `delete_variable` | Borra una variable derivada o de herramienta | D | **siempre** | structure | `_deleteDataToolVariable`, `_removeDerivedVariable` |
| **Cursores** |||||
| `set_cursors` | Prende/apaga cursores, los ubica, elige trazas, salta (máx, mín, cruce por cero, muestra), secante; devuelve la lectura, y tras un salto `jumped` dice cuál cursor se movió (el modelo leía el otro) | idem | no | results | `_setCursorsFor`, `_jumpCursorTo`, `showSecant` |
| **Exportar** |||||
| `export` | PNG/SVG/CSV/WAV de un plot a un archivo en disco | — | **siempre** (escribe en disco) | structure | `_runExport` con `delivery` a archivo |
| `save_view` | Guarda la vista (JSON), el proyecto (ZIP) o una copia en CSV de un archivo hecho en la app; con un archivo en modo ahorro de memoria, el proyecto se rechaza antes de preguntar (`not_available_in_mode`, ofrece la vista), en lugar de esperar el diálogo propio de la app | — | **siempre** | structure | `saveViewSession`, `saveProjectSession`, `saveInMemoryFile` |
| **Python** |||||
| `run_python` | Carga señales (`load`, como el botón Signals…) y ejecuta código: en la consola para explorar, o como script en una pestaña propia del asistente (`script`) | — | 1.ª vez en la conexión; reemplazar una pestaña del asistente que el usuario editó | python | `_pythonLoadFile`; `_pythonRunCode` en la consola; `_pythonOpenTab` + `_pythonRunTab` para el script |
| `python_panel` | Los botones y las pestañas del panel: listar, mostrar, nueva, cerrar (la app pregunta si hay cambios sin guardar), leer, escribir una pestaña (pregunta siempre; Ctrl+Z lo deshace), Run, Stop, Restart y borrar variables (preguntan), limpiar la consola, refrescar los plots de Python, recargar y correr, guardar (.py), tamaño del texto | — | escribir una pestaña, Restart, borrar variables; la 1.ª vez en la conexión para leer, escribir o correr | python | `_pythonTabs`, `_pythonActivateTab`, `_pythonOpenTab`, `_pythonCloseTab`, `_pythonReplaceTabText`, `_pythonRunTab`, `_pythonStop`, `_pythonRestart`, `_pythonClearConsole`, `_pythonClearVariables`, `_pythonRefreshPlots`, `_pythonReloadAndRun`, `_pythonSaveScript`, `_pythonStepTextSize` |
| `plot_python_variable` | Dibuja una variable de Python en un plot de la app, como arrastrarla del panel; `plot: "new"` abre un panel al lado del activo | — | no | structure | `_pythonPlotVariable` con el eje dado (8.1) |

RO = `readOnlyHint`; D = `destructiveHint`; idem = `idempotentHint`.
\* `capture_plot` es una imagen de los datos: pide el nivel más alto.

Eran 28 herramientas al cerrar la etapa 2 (`load_into_python` pasó a ser el argumento `load` de
`run_python`: sección 16); la etapa 5 suma las que faltan para que todo lo que
se hace a mano se pueda pedir (sección 13). Es un número que los clientes manejan bien; si un modelo
local se confunde con tantas (sección 9.3), se le ofrece un subconjunto.

### 6.3 Esquemas

Sólo `inputSchema`; el `$defs` es el de 6.1.

**Estado**

```json
"get_state":       { "type": "object", "additionalProperties": false,
                     "properties": { "detail": { "enum": ["brief", "full"], "default": "brief" } } }

"list_variables":  { "type": "object", "additionalProperties": false, "required": ["file"],
                     "properties": { "file": { "$ref": "#/$defs/FileRef" },
                                     "filter": { "type": "string", "description": "substring or glob, case-insensitive" },
                                     "offset": { "type": "integer", "minimum": 0, "default": 0 },
                                     "limit":  { "type": "integer", "minimum": 1, "maximum": 200, "default": 50 } } }

"describe_signal": { "type": "object", "additionalProperties": false, "required": ["signal"],
                     "properties": { "signal": { "$ref": "#/$defs/SignalRef" },
                                     "stats":  { "type": "boolean", "default": false },
                                     "range":  { "$ref": "#/$defs/Range" },
                                     "wait_s": { "$ref": "#/$defs/Wait" } } }

"get_analysis_result": { "type": "object", "additionalProperties": false, "required": ["plot"],
                         "properties": { "plot": { "$ref": "#/$defs/PlotRef" },
                                         "wait_s": { "$ref": "#/$defs/Wait" } } }

"get_cursors":     { "type": "object", "additionalProperties": false, "required": ["plot"],
                     "properties": { "plot": { "$ref": "#/$defs/PlotRef" },
                                     "view": { "enum": ["time", "spectrum"], "default": "time" } } }

"capture_plot":    { "type": "object", "additionalProperties": false, "required": ["plot"],
                     "properties": { "plot":  { "$ref": "#/$defs/PlotRef" },
                                     "chart": { "enum": ["plot", "time", "scatter", "spectrum", "histogram",
                                                         "heatmap", "profile", "bars", "pie", "correlation", "residuals"] },
                                     "width": { "type": "integer", "minimum": 200, "maximum": 1600, "default": 900 } } }
```

`get_analysis_result` devuelve, por análisis, un resumen acotado, no la curva:

| Análisis | Resultado |
|---|---|
| `fft` | por señal: los 10 picos (frecuencia o período, amplitud), resolución en frecuencia, ventana, N |
| `histogram` | por señal: bins (cantidad, ancho, límites), muestras finitas y fuera de rango, los 5 bins más altos (la media, el máximo y el desvío estándar los da `describe_signal` con `stats`) |
| `heatmap` | modo, agregación, filas×columnas, mín/máx del color, la celda máxima y la mínima, y la fila (hora del día o día de la semana) de media más alta y más baja: «¿a qué hora es máximo?» se responde con ella, no con una celda |
| `temporal-profile` | período, resolución, el perfil como a lo sumo 24/31/12 valores (ya es un resumen por construcción) |
| `integral` | por señal y grupo: el valor de la integral con su unidad, a lo sumo 60 grupos; si la unidad es «·h», una nota de que sobre segundos es × 3600 (W·h × 3600 = J: el modelo leía «[?]·h» como joules) |
| `curve-fit` | por ajuste: modelo, parámetros (sin incertidumbre: la app no la calcula), R², RMSE, rango; un ajuste exponencial con R² < 0,98 trae una nota para decírsela al usuario: sin offset (`first-order`, `exponential`) nombra el modelo con offset (empieza en 0 al inicio del rango) y pide ajustarlo e informar ese resultado, que sigue siendo de primer orden; con offset, que una respuesta al escalón se ajusta desde el escalón |
| `trend` | por segmento: media, pendientes, banda, curva exponencial si la hay |
| `correlation` | por par: r de Pearson, N, recta de regresión |
| `phase2d-fit` | por par: modelo, parámetros, R² |

**Archivos**

```json
"open_file":   { "type": "object", "additionalProperties": false,
                 "oneOf": [ { "required": ["path"] }, { "required": ["example"] } ],
                 "properties": {
                   "path":    { "type": "string", "description": "absolute path on this computer (desktop only)" },
                   "example": { "enum": ["pendulum", "lorenz", "powergrid-timeseries",
                                         "noisy-chirp-fourier-transform", "correlation-curve-fitting", "era5-argentina"] },
                   "excel_sheet": { "type": "string" },
                   "mat_variables": { "type": "array", "items": { "type": "string" } } } }

"close_file":  { "type": "object", "additionalProperties": false, "required": ["file"],
                 "properties": { "file": { "$ref": "#/$defs/FileRef" } } }

"set_file_transform": { "type": "object", "additionalProperties": false, "required": ["file"],
                 "properties": {
                   "file": { "$ref": "#/$defs/FileRef" },
                   "time_display": { "enum": ["calendar", "elapsedDateTime", "elapsedSeconds", "index"] },
                   "time_shift": { "type": "number" },
                   "gain": { "type": "number" }, "y_offset": { "type": "number" },
                   "crop_start": { "$ref": "#/$defs/AxisValue" }, "crop_end": { "$ref": "#/$defs/AxisValue" },
                   "uncrop": { "type": "boolean" } } }
```

`open_file` no elige memoria o lazy: lo decide la app, como hoy, por tamaño y
por los límites de los ajustes avanzados (`_loadWholeOrLazy`). El resultado
dice cuál fue (`mode`, `lazy_reason`). Un archivo que mandó otra aplicación web
lleva `received_from` (el sitio): no hay archivo en disco que recargar; y, si esa
aplicación dijo cómo leerlo, `format_declared_by_sender` (qué partes dijo). El
permiso a ese sitio lo da sólo el usuario, a propósito sin comando. Los diálogos que hoy pueden aparecer al
abrir (elegir hoja de Excel, variables de un `.mat`, archivo demasiado grande,
convertir un CSV grande a Parquet) se resuelven con los argumentos
(`excel_sheet`, `mat_variables`) o, si faltan, se muestran al usuario como
siempre: el comando espera.

**Plots**

```json
"create_plot":   { "type": "object", "additionalProperties": false,
                   "properties": {
                     "split": { "type": "object", "additionalProperties": false, "required": ["plot", "direction"],
                                "properties": { "plot": { "$ref": "#/$defs/PlotRef" },
                                                "direction": { "enum": ["right", "below"] } } },
                     "grid":  { "type": "object", "additionalProperties": false, "required": ["rows", "cols"],
                                "properties": { "rows": { "type": "integer", "minimum": 1, "maximum": 4 },
                                                "cols": { "type": "integer", "minimum": 1, "maximum": 4 } } } },
                   "oneOf": [ { "required": ["split"] }, { "required": ["grid"] } ] }

"remove_plot":   { "type": "object", "additionalProperties": false, "required": ["plot"],
                   "properties": { "plot": { "$ref": "#/$defs/PlotRef" } } }
"clear_plot":    "idem remove_plot"

"set_plot_type": { "type": "object", "additionalProperties": false, "required": ["plot", "type"],
                   "properties": { "plot": { "$ref": "#/$defs/PlotRef" },
                                   "type": { "enum": ["timeseries", "dashboard", "phase2d", "phase2dt",
                                                      "phase3d", "state-anim-2", "state-anim-3"] } } }

"add_signal":    { "type": "object", "additionalProperties": false, "required": ["plot"],
                   "properties": { "plot": { "$ref": "#/$defs/PlotRef" },
                                   "signals": { "type": "array", "minItems": 1, "maxItems": 24,
                                                "items": { "$ref": "#/$defs/SignalRef" } },
                                   "pairs": { "type": "array", "minItems": 1, "maxItems": 12,
                                              "items": { "$ref": "#/$defs/SignalPair" } },
                                   "axis": { "enum": ["y", "y2"], "default": "y" } } }
                 // "signals" o "pairs", uno de los dos (lo controla el que corre el comando)

"SignalPair":    { "type": "object", "additionalProperties": false, "required": ["x", "y"],
                   "properties": { "x": { "$ref": "#/$defs/SignalRef" }, "y": { "$ref": "#/$defs/SignalRef" },
                                   "z": { "$ref": "#/$defs/SignalRef" } } }

"remove_signal": { "type": "object", "additionalProperties": false, "required": ["plot", "signal"],
                   "properties": { "plot": { "$ref": "#/$defs/PlotRef" },
                                   "signal": { "$ref": "#/$defs/SignalRef" } } }

"set_x_range":   { "type": "object", "additionalProperties": false, "required": ["plot", "range"],
                   "properties": { "plot": { "$ref": "#/$defs/PlotRef" }, "range": { "$ref": "#/$defs/Range" } } }

"set_plot_options": { "type": "object", "additionalProperties": false, "required": ["plot"],
                   "properties": { "plot": { "$ref": "#/$defs/PlotRef" },
                                   "stacked": { "type": "boolean" }, "y2": { "type": "boolean" },
                                   "log_x": { "type": "boolean" }, "log_y": { "type": "boolean" },
                                   "show_nan": { "type": "boolean" }, "show_gaps": { "type": "boolean" },
                                   "show_samples": { "type": "boolean" }, "show_repeated": { "type": "boolean" } } }

"undo_view":     { "type": "object", "additionalProperties": false, "required": ["plot"],
                   "properties": { "plot": { "$ref": "#/$defs/PlotRef" } } }
```

Los análisis no son tipos de plot (en la app tampoco: van por el menú
Análisis), así que no están en `set_plot_type`. En un plot de fase (2D, 2D+t,
3D, y la correlación), `add_signal` toma `pairs`: cada par sus señales x, y (y z
en 3D, sólo ahí) de un mismo archivo, soltadas una tras otra como el arrastre
(`_handleVariableDrop`, que completa el par en `_addPhaseVar`); un par
incompleto es un error con pista, no un `phasePending` colgado. Una señal con un eje de tiempo incompatible devuelve
`incompatible_time_axis` en lugar de la alerta (`_canAddTraceWithFileTime`).

**Análisis**

```json
"set_analysis": {
  "type": "object", "additionalProperties": false, "required": ["plot", "analysis"],
  "properties": {
    "plot": { "$ref": "#/$defs/PlotRef" },
    "analysis": { "enum": ["none", "fft", "histogram", "heatmap", "temporal-profile", "integral",
                           "curve-fit", "trend", "correlation", "phase2d-fit"] },
    "params": { "type": "object", "description": "per analysis, see $defs below; omitted keys keep their value" },
    "range":  { "$ref": "#/$defs/Range" },
    "wait_s": { "$ref": "#/$defs/Wait" }
  },
  "allOf": [
    { "if": { "properties": { "analysis": { "const": "fft" } } },
      "then": { "properties": { "params": { "$ref": "#/$defs/FftParams" } } } },
    { "if": { "properties": { "analysis": { "const": "histogram" } } },
      "then": { "properties": { "params": { "$ref": "#/$defs/HistogramParams" } } } }
    // … uno por análisis
  ]
}

"cancel_analysis": { "type": "object", "additionalProperties": false, "required": ["plot"],
                     "properties": { "plot": { "$ref": "#/$defs/PlotRef" } } }
```

Los parámetros de cada análisis son las claves de su estado (lo que guarda una
vista y lo que Cancelar restaura), con los valores que aceptan sus
normalizadores:

| `$defs` | Claves (valores; por defecto) |
|---|---|
| `FftParams` | `windowType` (`none`, `hann`, `hamming`, `blackman`, `flattop`); `removeMean` (bool; true); `zeroPaddingFactor` (1, 2, 4, 8, 16); `amplitudeScale` (`normal`, `db`, `dbRelative`); `xAxisMode` (`frequency`, `period`); `freqLog` (bool); `periodUnit` (`seconds`, `calendar`); `fMin`, `fMax` (número) |
| `HistogramParams` | `binMode` (`auto`, `count`, `width`); `binCount` (entero ≥ 1; 30); `binWidth` (> 0); `valueRangeMode` (`auto`, `manual`); `valueMin`, `valueMax`; `normalization` (`count`, `percent`, `density`); `barMode` (`overlay`, `stacked`); `yScale` (`linear`, `log`); `cumulative` (bool) |
| `HeatmapParams` | `calendarMode` (`week-day`, `day-hour`); `rowStepMode` (`auto`, `fixed`); `rowStepMinutes` (60); `aggregation` (`mean`, `min`, `max`, `sum`, `count`, `integral`); `colorScale` (`Viridis`, `Cividis`, `RdBu`); `reverseColorScale`; `colorRangeMode` (`auto`, `manual`); `colorMin`, `colorMax` |
| `TemporalProfileParams` | `period` (`day`, `week`, `month`, `year`, `multi-year`); `resolutionMinutes`; `renderMode` (`columns`, `line`, `line-band`); `dayGrouping` (`all`, `day-type`); `yearResolution` (`day`, `month`); `workdays`, `weekends`, `combineWeekends`, `saturdays`, `sundays`, `discardIncomplete` (bool) |
| `IntegralParams` | `method` (`trapezoidal`, `rectangular`); `missingPolicy` (`zero`, `interpolate`, `discard-day-own`, `discard-day-all`); `discardIncompleteEnds`, `extendLastSample` (bool); `integralUnit` (`hour`, `second`); `unitOverride` (≤ 24 caracteres); `groupBy` (`none`, `day`, `week`, `month`, `year`) |
| `CurveFitParams` | `fits`: lista (≤ 12) de `{ signal, model, range }`, `model` ∈ `linear`, `quadratic`, `power`, `exponential`, `exponential-offset`, `first-order`, `first-order-offset`, `damped-sine`; `extrapolate` (bool); `timeUnit` (`s`, `min`, `h`, `d`) |
| `TrendParams` | `segments`: lista (≤ 12) de `{ signal, range, band, lower, upper, expModel }`; `bandSigma` (0.1–10; 3); `curves` (`{mean, linear, quadratic}` bool); `timeUnit` |
| `CorrelationParams` | (sólo el rango: el método es Pearson) |
| `Phase2dFitParams` | `models`: un modelo por par (`none` o los de `CurveFitParams`), en el orden de los pares; `displayMode` (`lines`, `markers`, `lines+markers`); `markerSize` (1–20); `markerOpacity` (0.05–1) |

El esquema se genera de las mismas tablas que usan los normalizadores de cada
análisis, no se escribe a mano dos veces **[propuesto]**: si un análisis gana
una opción, el esquema la gana sola, y una prueba falla si una clave de
`STATE_KEY` no tiene esquema.

Reglas de `set_analysis`:

- En un plot de serie temporal, `fft`…`trend` son análisis de tiempo; en un
  `phase2d`, `correlation` y `phase2d-fit`. Pedir uno que no corresponde
  devuelve `not_available_in_mode` con la lista de los que sí (la misma de
  `_analysisMenuModel`).
- Pedir el que ya está cambia sólo `params` y `range` (como el menú).
  `none` vuelve al modo base (`timeseries` o `phase2d`).
- `range` es el bloque Full / Selection del análisis: se escriben
  `rangeFull`, `x1`, `x2`, se marca `rangeByUser` (para que la vista previa
  automática no lo pise) y se llama `_syncAnalysisRangeControls`, de modo que
  el panel muestra lo mismo que se pidió.
- Después de escribir el estado, se llama al `_schedule…Recompute` del
  análisis, como hacen sus controles; los controles del panel de opciones se
  refrescan con el mismo `_restoreAnalysisSettings` que usa Cancelar.

**Herramientas de datos**

```json
"run_data_tool": {
  "type": "object", "additionalProperties": false, "required": ["tool", "signal"],
  "properties": {
    "tool": { "enum": ["removeOutliers", "interpolate", "collapse", "derivative", "integrate",
                       "movingAverage", "detrend", "filter", "resample", "xcorr", "interarrival"] },
    "signal": { "$ref": "#/$defs/SignalRef" },
    "second": { "$ref": "#/$defs/SignalRef", "description": "xcorr only" },
    "output_name": { "type": "string", "pattern": "^[A-Za-z_][A-Za-z0-9_.]*$" },
    "params": { "type": "object" },
    "plot_result_in": { "$ref": "#/$defs/PlotRef" },
    "wait_s": { "$ref": "#/$defs/Wait" }
  },
  "allOf": [ { "if": { "properties": { "tool": { "const": "movingAverage" } } },
               "then": { "properties": { "params": { "$ref": "#/$defs/MovingAverageParams" } } } }
             /* … uno por herramienta */ ]
}

"create_formula":  { "type": "object", "additionalProperties": false, "required": ["file", "name", "formula"],
                     "properties": { "file": { "$ref": "#/$defs/FileRef" },
                                     "name": { "type": "string" }, "formula": { "type": "string" },
                                     "seed": { "type": "integer" } } }

"delete_variable": { "type": "object", "additionalProperties": false, "required": ["signal"],
                     "properties": { "signal": { "$ref": "#/$defs/SignalRef" } } }
```

| `$defs` | Parámetros (de `_normalizeDataToolParams` y los `_get…Config`) |
|---|---|
| `RemoveOutliersParams` | `method` (`spike`, `bounds`, `iqr`); `sensitivity` (1–20; 6); `lower`, `upper`; `factor` (1.5); `replacement` (`nan`, `interpolate`). El modo `manual` (marcar a mano) no se ofrece al modelo |
| `DerivativeParams` | `method` (`centered`, `forward`, `backward`, `difference`) |
| `IntegrateParams` | `method` (`trapezoidal`, `rectangular`, `sum`); `gapPolicy` (`zero`, `interpolate`, `propagate`); `initial` (0) |
| `MovingAverageParams` | `window` (entero ≥ 2; 21) |
| `InterpolateParams` | `method` (`linear`, `nearest`, `previous`, `next`, `pchip`, `akima`, `smooth`); `maxGap` (≤ 0: sin límite); `edges` (`leave`, `hold`); `window` (3–1001; 21) |
| `DetrendParams` | `method` (`mean`, `linear`, `polynomial`, `movingAverage`, `firstSample`); `order` (2–8); `window` (≥ 3; 101) |
| `FilterParams` | `design`: `{ family: butterworth|chebyshev1|chebyshev2|bessel, response: lowpass|highpass|bandpass|bandstop, order: 1–12, cutoff, cutoff2?, ripple? }` o `manual`: `{ b: [..], a: [..] }`; `mode` (`forward`, `zeroPhase`); `init` (`steady`, `zero`, `level`, `past`). Un filtro inestable es `invalid_arguments` con el motivo |
| `InterarrivalParams` | `edge` (`rising`, `falling`, `both`); `deadband` (≥ 0); `output` (`interval`, `rate`); `placement` (`edge`, `hold`); `rateUnit` (`s`, `min`, `h`) |
| `ResampleParams` | `gridMode` (`step`, `factor`, `count`, `complete`, `calendar`); `method` (`linear`, `pchip`, `akima`, `nearest`, `previous`, `mean`, `median`, `min`, `max`; con `calendar` sólo los de bin, y sin `method` la media); `step` (s), `factor`, `count`; `period` (`day`, `week`, `month`, `year`, con `calendar`: un valor por período UTC, en su comienzo); `gapPolicy` (`leave`, `bridge`) |
| `XcorrParams` | `maxLag` (unidades del eje); `normalization` (`none`, `biased`, `unbiased`, `coeff`); `removeMean` |
| `CollapseParams` | `aggregate` (`mean`, `max`, `min`, `first`, `last`) |

El resultado nombra lo creado: una señal (`{file, name}`) para las ocho
herramientas que crean una variable, un archivo (`{file}`) para `resample`,
`xcorr` y `collapse`, más las advertencias que la herramienta da hoy (la
misma `warning` que muestra el panel).

**Cursores, exportar, Python**

```json
"set_cursors":  { "type": "object", "additionalProperties": false, "required": ["plot"],
                  "properties": { "plot": { "$ref": "#/$defs/PlotRef" },
                                  "enabled": { "type": "boolean", "default": true },
                                  "view": { "enum": ["time", "spectrum"], "default": "time" },
                                  "a": { "$ref": "#/$defs/AxisValue" }, "b": { "$ref": "#/$defs/AxisValue" },
                                  "trace_a": { "$ref": "#/$defs/SignalRef" }, "trace_b": { "$ref": "#/$defs/SignalRef" } } }

"export":       { "type": "object", "additionalProperties": false, "required": ["plot", "format"],
                  "properties": { "plot": { "$ref": "#/$defs/PlotRef" },
                                  "format": { "enum": ["png", "svg", "csv", "wav"] },
                                  "chart": { "type": "string" },
                                  "file_name": { "type": "string", "pattern": "^[^/\\\\:*?\"<>|]+$" },
                                  "range": { "$ref": "#/$defs/Range" },
                                  "scale": { "enum": [1, 2, 3, 4], "default": 2 },
                                  "theme": { "enum": ["light", "dark", "current"], "default": "current" },
                                  "csv_time_layout": { "enum": ["shared", "per-signal"] } } }

A time series' CSV holds every row of its files' crops, whatever the zoom. `range`
writes part of the time: each file's crop is narrowed to it while the table is
written and put back afterwards, so the files are left as they were.

"save_view":    { "type": "object", "additionalProperties": false, "required": ["kind"],
                  "properties": { "kind": { "enum": ["view", "project", "file"] },
                                  "file_name": { "type": "string" } } }

"run_python":   { "type": "object", "additionalProperties": false,
                  "description": "code, load or both",
                  "properties": { "code": { "type": "string", "maxLength": 100000 },
                                  "load": { "type": "object", "additionalProperties": false, "required": ["signals"],
                                            "properties": { "file": { "$ref": "#/$defs/FileRef" },
                                                            "signals": { "oneOf": [ { "const": "all" },
                                                                                    { "type": "array", "items": { "type": "string" }, "minItems": 1 } ] },
                                                            "form": { "enum": ["numpy", "pandas"], "default": "numpy" } } },
                                  "script": { "type": "string", "pattern": "^[^/\\\\:]+\\.py$",
                                              "description": "run the code as this script, in a tab of the assistant's own" },
                                  "timeout_s": { "type": "number", "minimum": 1, "maximum": 600, "default": 120 },
                                  "figures": { "enum": ["none", "png"], "default": "png" } } }

"plot_python_variable": { "type": "object", "additionalProperties": false, "required": ["plot", "name"],
                  "properties": { "plot": { "oneOf": [ { "$ref": "#/$defs/PlotRef" }, { "const": "new" } ] },
                                  "name": { "type": "string" },
                                  "column": { "type": "string" },
                                  "x": { "oneOf": [ { "const": "loaded-time" }, { "const": "rows" },
                                                    { "type": "string", "description": "a Python variable" },
                                                    { "$ref": "#/$defs/FileRef" } ] },
                                  "axis": { "enum": ["y", "y2"], "default": "y" } } }
```

`export` escribe en la carpeta de descargas del sistema, con el nombre pedido
(sin rutas: el patrón no acepta separadores), y devuelve la ruta escrita, no el
contenido. En la web descarga como hoy.

`run_python` devuelve:

```json
{
  "ok": false,
  "stdout": "fitting...\n",
  "stderr": "",
  "value": null,
  "error": { "type": "NameError", "traceback": "Traceback (most recent call last):\n  ...\nNameError: name 'dff' is not defined" },
  "figures": 1,
  "variables": [ { "name": "df", "type": "DataFrame", "shape": [5001, 3] } ],
  "truncated": false,
  "duration_s": 0.84
}
```

más una imagen PNG por figura, y `loaded` cuando hubo `load` (señales,
filas, `fs`, qué variables quedaron, las que no se cargaron y por qué; ya en
la etapa 1). Con `script`, además `script: { "name", "tab", "replaced" }`.

`value` es el `repr()` de la última línea cuando es una expresión; una
expresión sola en una línea anterior escribe su `repr()` en `stdout`, donde
se ejecuta, como la muestra la consola del panel (un `;` final la oculta).

**Consola o script (etapa 2) [decidido].** Sin `script`, el código corre en
la consola, como en la etapa 1: es para explorar (qué hay en `sig`, la forma
de un arreglo, una prueba). Con `script: "energia_pendulo.py"` la app pone el
código en una pestaña **del asistente** con ese nombre y la corre por el
camino del botón Run (`_pythonRunTab`): la consola dice "ran
energia_pendulo.py" como cuando la corre el usuario, y al usuario le queda un
script que puede leer, cambiar, volver a correr y guardar. Las reglas:

- el asistente escribe sólo en pestañas que abrió él en esta sesión de la app;
  si el nombre lo tiene una pestaña del usuario, la suya toma el siguiente
  libre ("energia_pendulo 2.py", `_pythonFreeName`);
- volver a escribir su propia pestaña la reemplaza sin preguntar, salvo que el
  usuario la haya editado desde la última vez: entonces pregunta (7.1);
- la descripción le pide al modelo explorar en la consola y dejar el análisis
  que el usuario pidió como script, con un comentario arriba que diga de
  dónde vienen los datos (`# sig, t, fs: Ekin, Epot, Etot de
  ExampleSimplePendulum.mat, cargados con Signals…`), porque el script no
  puede cargarlos solo y otra sesión que lo corra sin cargar daría
  `NameError`.

**Gráficos de la app antes que matplotlib [decidido].** La descripción de
`run_python` le dice al modelo que, para mostrarle un resultado al usuario,
lo dibuje en la app con `plot_python_variable` (un trazo de verdad: zoom,
cursores, análisis, exportar, marcado como viejo si el archivo cambia), y que
use matplotlib sólo cuando el usuario lo pide o para una figura que la app no
tiene (contornos, subplots armados en Python). Las figuras de matplotlib
siguen volviendo como PNG: es la forma de que el modelo *vea* algo hasta que
exista `capture_plot`. `plot_python_variable` responde un resumen del trazo
(puntos, rango de x y de y, eje), no una imagen. Lo que vuelve al modelo se corta a 20 000
caracteres por corrida (`truncated: true`); la consola sigue mostrando hasta su
propio tope (`OUTPUT_LIMIT`, 300 000 caracteres, en `_pythonOutputSink`). El código corre **en la consola del panel**, que se abre
si estaba cerrada, con una marca "ejecutado por <cliente>": el usuario ve qué
se ejecutó y qué salió. Un error de Python no es un error del comando (es
`ok: false` dentro de un resultado normal) para que el modelo lo lea y
corrija; un `timeout_s` vencido detiene el intérprete como el botón Stop (las
variables se pierden, y el resultado lo dice).

---

## 7. Confirmación

### 7.1 Tres clases de comando

| Clase | Ejemplos | Qué pasa |
|---|---|---|
| Lectura | `get_state`, `get_analysis_result`, `get_cursors` | Corre sin preguntar. |
| Acción reversible | `add_signal`, `set_analysis`, `set_x_range`, `run_data_tool` | Corre sin preguntar; queda en el registro de actividad (7.4). |
| Destructiva o sensible | `close_file`, `remove_plot`, `clear_plot`, `delete_variable`, `export`, `save_view`, `create_plot` con una grilla sobre plots con trazas, `set_plot_type` que cambia de familia con trazas, `open_file` de una ruta nueva o de un ejemplo que reemplaza el espacio de trabajo, el primer `run_python` de la sesión, `run_python` con `script` sobre una pestaña del asistente que el usuario editó | **Pregunta en la app** antes de hacer nada. |

### 7.2 Quién pregunta: la app, siempre

La confirmación que vale es **un diálogo de la propia app**, no la del cliente:

- los clientes muestran su propia aprobación de herramientas, pero el usuario
  puede haberla puesto en "permitir siempre", y cada cliente la hace a su
  modo;
- la elicitación de MCP (que el servidor le pida algo al usuario por el
  cliente) no la soportan todos los clientes, y en la revisión 2026-07-28 de la
  especificación cambió de forma;
- la app ya tiene la compuerta: `Modal.confirm`. `removeFile` sin
  `{confirmed:true}` ya pregunta.

Por eso **[propuesto]**: el comando llama a la misma función que la GUI **sin**
los atajos `confirmed`/`cascade`/`force`, y la pregunta que esa función ya hace
se muestra con un encabezado de quién la pide. Donde la GUI no pregunta
(`closePanel`, `_clearPanel`, `_deleteDataToolVariable` con su confirmación en
línea), la capa de comandos pregunta antes, con el mismo diálogo.

Además se declaran las anotaciones MCP (`destructiveHint: true`), para que los
clientes que lo usan pidan también su aprobación. Son dos capas: la del
cliente es una cortesía, la de la app es la compuerta.

**Permitido de antemano** (pedido del dueño, 19 de diciembre de 2026: una
pregunta a cada rato incomoda, y quitar un gráfico no borra ningún archivo).
Una casilla, en la configuración de IA y en el panel Asistente (las dos
muestran la misma, guardada en `localStorage` como `omv-ai-allow-removals`),
deja que los asistentes **quiten cosas de la app** sin preguntar: los comandos
de `IN_APP_REMOVALS` (`command-catalog.js`): vaciar o cerrar un plot, una
grilla o un layout restablecido sobre plots con trazas, un cambio de tipo que
los vacía, cerrar pestañas, borrar una señal creada, cerrar un archivo (sigue
en el disco), quitar lugares de un mapa. El envoltorio de `hooks.confirm` en
`commands.js` contesta que sí sin mostrar nada y el registro lo anota como
"permitido de antemano". **Siguen preguntando siempre** Python (el primer
`run_python` de cada conexión, reemplazar un script, reiniciar o borrar sus
variables: el código puede tocar los archivos de la computadora) y todo lo
que escribe o abre un archivo en el disco (`export`, `export_map`,
`save_view`, `open_file`, `convert_to_parquet`). Está apagada hasta que el
usuario la marca; `test-ai-catalog` comprueba que Python y el disco no entren
en la lista.

### 7.3 El flujo

```
modelo ──tools/call close_file {file:"f2"}──▶ servidor MCP ──IPC──▶ capa de comandos
                                                                     │ valida argumentos
                                                                     │ comprueba nivel de privacidad
                                                                     ▼
                                                   ┌──────────────────────────────────────┐
                                                   │ Claude Desktop pide:                 │
                                                   │ Cerrar el archivo «meter_2023.csv».  │
                                                   │ Se quitan sus 3 señales de 2 plots.  │
                                                   │        [ No ]   [ Cerrar archivo ]   │
                                                   └──────────────────────────────────────┘
                                                                     │
               ◀── {ok:true, closed:"f2"} ─────────────── Sí ────────┤
               ◀── isError {code:"denied_by_user"} ────── No ────────┤
               ◀── isError {code:"confirmation_timeout"} ─ 120 s ────┘
```

- El diálogo nombra al cliente (`clientInfo.name` del MCP, o "Asistente IA" en
  el panel de chat), la acción y el objetivo en palabras: el nombre del archivo
  o del plot, no el id, y qué más se pierde (las trazas, los datasets
  derivados).
- El botón que hace la acción dice la acción ("Cerrar archivo"), no "Aceptar".
  El foco inicial está en "No".
- Si la ventana no está al frente, la app la trae y, en desktop, hace parpadear
  el ícono de la barra de tareas.
- Sin respuesta en 120 s, es no. El modelo recibe `confirmation_timeout` y
  puede decirle al usuario que mire la app.
- Para lo destructivo no hay "permitir siempre". Para lo sensible no
  destructivo (`open_file` de una ruta, el primer `run_python`, `export`) hay
  "permitir durante esta conexión" **[abierto]**.

### 7.4 Registro de actividad y freno

Mientras haya un asistente conectado:

- una píldora en la barra superior ("IA: Claude Desktop") que abre el
  **registro de actividad**: cada comando, sus argumentos, si preguntó y qué
  se contestó, y **lo que se devolvió al modelo** (sección 10: el usuario ve
  exactamente qué salió);
- un botón **Pausar** que hace que todo comando devuelva `paused` hasta que se
  reanude, y **Desconectar**, que cierra el servidor;
- los comandos que dibujan resaltan un momento el panel que tocaron.

---

## 8. Ejecutar por el mismo código: lo que hay que separar

### 8.1 Refactorizaciones previas

Cada una deja la GUI llamando a la pieza nueva, con sus pruebas actuales en
verde, antes de que un comando la use **[propuesto]**:

| Pieza | Hoy | Después |
|---|---|---|
| Herramientas de datos | `_commitDataToolNow` lee `#data-tool-select`, `#outlier-variable`, `#outlier-output-name` y el formulario | `_readDataToolForm()` → `{context, config}` y `_runDataTool(context, config)`; la GUI llama a las dos, el comando sólo a la segunda tras `_normalizeDataToolParams`. Igual para `commitResampleTool`/`commitXcorrTool`/`commitCollapseTool` → `_compute…Dataset`. **Hecho de otra forma en la 2e** (sección 15): los lectores del formulario pasan por `data-tool-form.js`, que responde los campos del comando mientras arma la configuración; remuestreo, xcorr y colapsar se parten en `_prepare…Commit` y `_finish…Commit` |
| Cambio de modo | `_requestModeChange` muestra un aviso en el panel que no devuelve nada | devuelve una promesa (`true` si se cambió) y acepta `{ confirm }`; el aviso del panel es la confirmación por defecto |
| Fin de un análisis | no existe | `whenAnalysisSettled(panelId, { signal })`: resuelve con `done`, `error` o `cancelled` cuando `_noteAnalysisStatus` anota un estado que no es `loading` y no quedan ranuras ni temporizadores (la misma condición del banco) |
| Quitar una señal | `removeTrace` sólo en serie temporal | `removeSignal(panelId, ref)` que despacha por modo con la tabla de `COMPACT_ANALYSES` y `_removePhaseTraceFromLegend` |
| Lectura de cursores | HTML en `_updateCursorBox` | `_cursorReadout(view)` → objeto; `_updateCursorBox` lo dibuja. **Hecho en la 2f**: `_cursorMeasurements` calcula las cifras, que `_updateCursorBox` dibuja y `_cursorReadout(panelId, view)` devuelve; `_setCursorsFor` los coloca con el mismo recorte que un arrastre |
| Exportar | `_runExport` termina en `downloadFile` | `delivery: 'path'` en desktop: un IPC `omv:save-export` que escribe en Descargas |
| Confirmaciones | `Modal.confirm(texto)` | `Modal.confirm(texto, { requester })`: el encabezado de quién pide |
| Dibujar una variable de Python | `_pythonPlotVariable` pregunta el eje x con un diálogo (`_pythonChooseAxis`) cuando hay más de uno posible | `_pythonPlotVariable(…, { axisSpec })`: con el eje dado no pregunta; la GUI sigue preguntando. Devuelve el trazo creado |
| Correr una pestaña | `_pythonRunScript(tabId)` devuelve `ok` y escribe en la consola | acepta `{ tap, answer }` como `_pythonRunCode`, para que el comando reciba la salida, el error y las figuras |

### 8.2 Modo lazy

Todo comando que lee valores cumple las reglas de CLAUDE.md, porque llama a
las funciones que ya las cumplen:

- `describe_signal` con `stats` usa las estadísticas del panel Σ, que en un
  archivo lazy son SQL sobre todas las filas (`stats-lazy-methods.js`).
- `set_analysis` y `run_data_tool` no tienen camino propio: los análisis leen
  por SQL o por stream, las herramientas van por el ejecutor por trozos.
- `get_state` toma filas y extremos de DuckDB, no del resumen en memoria.
- `load_into_python` usa `_seenColumns`, que en lazy lee el archivo por trozos
  (con su tope de 50 millones de valores, dicho en el resultado).

La prueba de paridad (sección 12) abre el mismo CSV en memoria y en lazy, corre
la misma secuencia de comandos y compara los resultados JSON.

### 8.3 Píldora, Cancelar, comandos que se pisan

- Un comando que calcula deja la píldora a la vista como cualquier cambio de
  parámetro: el resultado anterior sigue dibujado hasta que llega el nuevo.
- Las consultas llevan `_analysisSignal(plot)`. Si el cliente cancela la
  llamada (`notifications/cancelled` en MCP, o el usuario corta en el chat), la
  capa de comandos llama a `_cancelAnalysisComputation`: lo mismo que el
  botón, con los ajustes anteriores restaurados. El resultado es
  `cancelled_by_user` (si fue el botón) o nada (si canceló el cliente).
- Un comando nuevo sobre el mismo plot reemplaza al que estaba calculando,
  como un cambio de parámetro en la GUI; el anterior devuelve `superseded`.
- Si el usuario cambia algo en el plot mientras el comando espera, el comando
  devuelve lo que haya cuando se asiente, con la revisión nueva: el modelo ve
  que el estado no es el que pidió.

---

## 9. Backends

### 9.1 MCP en la versión desktop (etapas 1 y 2)

**Qué clientes aceptan un servidor MCP local hoy** (verificado el 16 de
diciembre de 2026; donde sólo hubo un extracto de la página oficial se marca
"(extracto)"):

| Cliente | stdio | HTTP local | Notas |
|---|---|---|---|
| Claude Desktop (macOS, Windows; Linux en beta desde junio 2026) | sí | no | Config en `claude_desktop_config.json` o un paquete `.mcpb` que se instala con doble clic (Node viene con Claude Desktop). Un conector "remoto" pasa por la infraestructura de Anthropic y no llega a `localhost`. Un administrador de organización puede desactivar los servidores locales. |
| Claude Code | sí | sí (Streamable HTTP) | `claude mcp add --transport http …`; muestra imágenes de los resultados; soporta elicitación y `readOnlyHint`. |
| Codex CLI y la app de escritorio de ChatGPT | sí | sí | Config compartida en `~/.codex/config.toml` (extracto). En el chat común de la app de escritorio, las herramientas stdio locales no se exponen de forma confiable (issue `openai/codex#38162`, abierta); en modo Codex sí. |
| ChatGPT web (modo desarrollador) | no | no | Sólo servidores remotos por URL pública; `localhost` se rechaza. Haría falta un túnel: **no se propone**. |
| Gemini CLI | sí | sí (`httpUrl`) | `~/.gemini/settings.json`; soporta imágenes en resultados. |
| GitHub Copilot en VS Code | sí | sí | Modo agente; en empresas, una política que viene apagada (extracto). |
| Cursor, Windsurf | sí | sí | `~/.cursor/mcp.json`, `mcp_config.json` (extracto). |
| LM Studio (≥ 0.3.17) | sí | sí | Modelos locales con MCP; formato `mcpServers` (extracto). |

Conclusión: **stdio llega a todos los clientes de escritorio; HTTP local, a la
mayoría salvo Claude Desktop.** Se ofrecen las dos, con un único servidor.

**El servidor** **[propuesto]**:

- Vive en el **proceso principal**, con el SDK oficial v2
  (`@modelcontextprotocol/server` 2.5.0, que depende sólo de `zod`, más
  `@modelcontextprotocol/node` para el adaptador HTTP de Node). El SDK 1.x
  (`@modelcontextprotocol/sdk`) arrastra express, hono, jose y otros: no.
  El v2 implementa la revisión 2026-07-28 y sigue atendiendo a los clientes
  que hablan 2025-11-25, que son la mayoría hoy.
- Transporte **Streamable HTTP** en `127.0.0.1`, en un puerto propio (8977 por
  defecto, el siguiente libre si está ocupado), ruta `/mcp`. **No** en el
  servidor que sirve la página (8876).
- **Validación** antes del SDK: `Host` y `Origin` de loopback (la
  especificación lo exige contra el DNS rebinding; el adaptador de Node trae
  `localhostHostValidation`), y un **token portador** aleatorio de 32 bytes,
  generado al activar la función, guardado en `userData/mcp.json` con permisos
  sólo del usuario y regenerable desde Ajustes.
- **Apagado por defecto.** Se activa en Ajustes → "Asistentes de IA"; la
  activación muestra el aviso de privacidad (sección 10) y el nivel. Desactivar
  cierra el puerto.
- **Puente stdio**: `electron/mcp-stdio-bridge.cjs`, que el cliente lanza con
  el **propio ejecutable de la app** y `ELECTRON_RUN_AS_NODE=1`, así el usuario
  no necesita Node. Lee el puerto y el token de `userData/mcp.json`, reenvía
  cada mensaje JSON-RPC por HTTP y devuelve las respuestas por stdout. Si la
  app no está abierta, responde a toda herramienta con un error claro ("abra
  Unditas y active los asistentes de IA") **[abierto: o la lanza]**.
- **Instancia única** (`requestSingleInstanceLock`): dos ventanas con dos
  servidores serían ambiguas.
- **Principal ↔ renderer**: tres canales IPC nuevos.
  `omv:ai-call` (principal → renderer: `{callId, name, args, client}`),
  `omv:ai-result` (renderer → principal) y `omv:ai-cancel`. El preload expone
  sólo `omvDesktop.ai.onCall(handler)` y `omvDesktop.ai.reply(...)`.
- **El catálogo** es un módulo puro (`src/ai/command-catalog.js`, sin DOM) que
  el principal importa para responder `tools/list` sin depender de la ventana,
  y el renderer para validar y ejecutar. Se agrega a la lista `build.files` del
  empaquetado, como ya está `src/data/csv-to-parquet-core.js`.

**Cómo se conecta el usuario.** Ajustes → "Asistentes de IA" muestra, con
botón de copiar, el fragmento de configuración de cada cliente, con la ruta
real del ejecutable:

```json
// Claude Desktop — claude_desktop_config.json
{ "mcpServers": { "timeseries-explorer": {
    "command": "C:\\Program Files\\Unditas\\Unditas.exe",
    "args": ["C:\\Program Files\\Unditas\\resources\\app.asar\\electron\\mcp-stdio-bridge.cjs"],
    "env": { "ELECTRON_RUN_AS_NODE": "1" } } } }
```

```bash
claude mcp add --transport http timeseries-explorer http://127.0.0.1:8977/mcp --header "Authorization: Bearer <token>"
```

y lo mismo para Codex (`config.toml`), Gemini CLI, Cursor y VS Code. En la
etapa 2, un plugin para Claude Code y Cowork y el botón "Agregar a Claude
Code"; el `.mcpb` para el chat de Claude Desktop depende de una prueba (final
de la sección 16: el directorio ya no lo acepta).

### 9.2 Clave de API propia con panel de chat (etapa 3)

Un panel "Asistente" en la app (web y desktop), con el usuario poniendo su
clave de Anthropic, OpenAI o Google:

- **Bucle**: el panel manda la conversación y las herramientas del catálogo
  traducidas al formato de cada proveedor; ejecuta las llamadas a herramientas
  por la misma capa de comandos; devuelve los resultados; repite hasta que el
  modelo contesta en texto. Un adaptador por proveedor: Anthropic Messages
  (`tools` con `input_schema`, bloques `tool_use`/`tool_result`), OpenAI
  Responses (`function_call`/`function_call_output`) y Gemini
  (`functionDeclarations`, `functionCall`/`functionResponse`).
- **Web**: llamadas directas desde el navegador. Anthropic lo permite con la
  cabecera `anthropic-dangerous-direct-browser-access` (verificado: CORS
  abierto). Gemini funciona, con el aviso de Google de que es para prototipos.
  OpenAI: incierto (informes contradictorios sobre CORS); se prueba en la
  etapa 3 y, si no anda, OpenAI se ofrece sólo en desktop. **No se pone un
  servidor proxy propio**: la app no tiene servidor y no tendría por dónde
  pasar la clave.
- **Desktop**: la llamada la hace el proceso principal, no el renderer (cuyo
  filtro de red sigue cerrado), y sólo al host del proveedor elegido, sólo con
  la función activada. Es un cambio deliberado de la frontera de
  `docs/desktop-security.md`, que se documenta allí.
- **La clave**: en la web, en memoria por defecto; "recordar en este
  navegador" la guarda en `localStorage` con un aviso. En desktop, cifrada con
  `safeStorage` de Electron en el proceso principal, que nunca la devuelve al
  renderer.
- El panel muestra tokens y costo estimado por mensaje, y el mismo registro
  de actividad que el MCP.

### 9.3 Modelo local (etapa 4, opcional)

- Ollama y `llama-server` (llama.cpp) exponen `/v1/chat/completions` con
  herramientas al estilo OpenAI: se reusa el adaptador de OpenAI con otra URL.
- **Nada sale de la computadora**: es el único backend que mantiene la promesa
  sin matices. El aviso de privacidad lo dice.
- Desktop: el principal llama a `127.0.0.1:<puerto>` (Ollama 11434;
  llama-server tiene el 9931 por defecto en su README actual, antes 8080: no se
  fija, se pregunta). Web: Ollama acepta orígenes `localhost` por defecto; la
  web publicada necesita `OLLAMA_ORIGINS` con su dominio, y el panel lo explica.
- Los modelos chicos eligen mal entre 29 herramientas: se les ofrece un
  subconjunto (estado, `add_signal`, `set_analysis`, `get_analysis_result`,
  `run_python`) **[hecho, etapa 4]**; esquemas más estrictos, no (sección 15).

---

## 10. Privacidad

### 10.1 Qué sale y a dónde

Con un asistente de IA conectado, **todo lo que devuelve un comando llega al
proveedor del modelo** (Anthropic, OpenAI, Google…), sea por el cliente del
usuario (MCP) o por el panel de chat. Con un modelo local, no sale de la
computadora. Eso es lo que hay que decir, en esas palabras, al activar la
función.

### 10.2 Niveles **[propuesto]**

| Nivel | Qué puede devolver un comando |
|---|---|
| **Estructura** | Nombres de archivos (sin la carpeta), variables y unidades; cantidad de filas; rango del eje de tiempo; qué muestra cada plot; ajustes de los análisis. Ningún valor de una señal ni nada calculado de ellos. |
| **Resultados** (por defecto) | Lo anterior y números **derivados**: resultados de análisis resumidos, estadísticas de una señal, lecturas de cursores, las advertencias de una herramienta. |
| **Python e imágenes** | Lo anterior y la salida de `run_python` (que puede imprimir cualquier valor: lo que el código imprime, sale) y las imágenes (figuras de Python, `capture_plot`). |

- El nivel se elige al activar y se cambia en Ajustes. Un comando que necesita
  más devuelve `privacy_level` con un mensaje para que el modelo se lo explique
  al usuario; nunca degrada en silencio.
- Las rutas completas no salen nunca: el resumen usa el nombre del archivo.
  `open_file` recibe una ruta del modelo, pero no la devuelve.
- Los tamaños de salida están acotados (resumen, listas paginadas, 20 000
  caracteres de Python): no hay forma de pedir "todos los datos" salvo
  imprimirlos desde Python, en el nivel que lo permite y con el aviso.

### 10.3 Lo que no cambia

- Sin activar la función, nada de esto existe: ni puerto, ni panel, ni red.
- La web no tiene MCP. El panel de chat es opt-in, con la clave del usuario.
- Los textos que hoy prometen que los datos no salen se mantienen; donde la
  función está activa, la app lo dice junto a esa promesa ("con un asistente de
  IA conectado, lo que devuelven sus comandos llega a su proveedor").
- El registro de actividad muestra **lo que se devolvió**, para que el usuario
  vea exactamente qué salió.

### 10.4 Python no sale a internet

Lo que `run_python` imprime llega al proveedor del modelo (10.2), pero el
código mismo no puede mandar datos a ningún otro lado: en la web, Python corre
**sin internet** — sólo llega a la app y a los índices de paquetes de
`pip install` — salvo que el usuario marque «Permitir que Python se conecte a
internet» en la nota del estado de Python. Ningún comando la marca; `get_state`
dice `python.internet`, y la descripción de `run_python` le dice al modelo que
no intente esquivarlo. Cubre también al asistente engañado: un archivo cuyo
texto le pida mandar los datos a un servidor (*prompt injection*) no consigue
que el Python salga. En la versión de escritorio la red ya está cerrada para
todo el renderer. Cómo está hecho: `docs/python-scripting-engine.md`, 9 bis.

---

## 11. Seguridad

- **Red**: el servidor escucha sólo en `127.0.0.1`; valida `Host` y `Origin`;
  exige el token. Una página web abierta en el navegador del usuario no puede
  llamarlo (no tiene el token, y el `Origin` la delata).
- **Otros procesos locales**: con el token en un archivo de permisos del
  usuario, sólo procesos de ese usuario lo leen; un proceso así ya puede leer
  los archivos del usuario directamente, así que el servidor no abre nada
  nuevo. (El `/__omv_local__/file` actual, que no tiene token, es otro asunto;
  no se toca acá.)
- **Inyección por los datos**: un nombre de columna, la descripción de una
  variable de un `.mat` o un atributo de un netCDF pueden contener texto que
  parezca una instrucción. Mitigaciones: van siempre como valores JSON, nunca
  como texto libre del servidor; las descripciones de las herramientas lo
  advierten al modelo; y lo que importa no depende del modelo: lo destructivo y
  lo que escribe en disco pasa por el diálogo de la app.
- **Python** corre en el Pyodide del renderer: sin acceso al disco más allá de
  lo que la página le pasa y, en desktop, sin red. Un `run_python` no puede más
  de lo que puede el usuario tecleando en la consola.
- **Escritura en disco**: sólo `export` y `save_view`, sólo en Descargas, sólo
  con nombre sin ruta, y con confirmación.

---

## 12. Pruebas

| Prueba | Qué fija |
|---|---|
| `test:ai-catalog` | Cada comando tiene esquema válido 2020-12, anotaciones y nivel de privacidad; los enums de los esquemas son los mismos que aceptan los normalizadores de la app (análisis, herramientas, tipos de plot); toda clave de `STATE_KEY` tiene su `$defs`. |
| `test:ai-validate` | La validación: argumentos buenos pasan, los malos dan `invalid_arguments` con la pista correcta. |
| `test:ai-mcp-server` | El servidor en Node, sin Electron: un cliente del SDK lista herramientas y llama una contra un despachador falso; sin token o con `Origin` ajeno, 401/403; el puente stdio reenvía y traduce la ausencia de la app en un error. |
| `e2e:ai-commands` | En el navegador, la capa de comandos sobre la app real: cada comando del prototipo; el diálogo de confirmación (No → `denied_by_user`, Sí → hecho); `set_analysis` con las consultas colgadas y Cancelar → `cancelled_by_user`, resultado y ajustes de vuelta (como `e2e-analysis-cancel`). |
| `e2e:ai-commands-lazy` | El mismo CSV en memoria y en lazy, la misma secuencia de comandos, los mismos resultados (CLAUDE.md, regla 5). |
| `e2e:ai-python` | `run_python` con un error y su corrección; figuras; tope de salida. Sin Pyodide en la build, `python_unavailable` (como `e2e:python-engine`). |

Los `e2e:*` nuevos van a un grupo de `scripts/e2e-groups.mjs`; los `test:*`,
a `package.json` (el release los corre todos).

---

## 13. Plan por etapas

**Etapa 0 — este documento.** Revisión del dueño; las decisiones abiertas de
la sección 14.

**Etapa 1 — prototipo** (después de la revisión):

- `src/ai/command-catalog.js` (esquemas, anotaciones), `src/ai/validate.js`
  (validador del subconjunto de JSON Schema que usa el catálogo, sin
  dependencias), `src/ai/commands.js` (ejecución contra `window.app`),
  `src/ai/state-summary.js`.
- **Cinco comandos**: `get_state`, `add_signal`, `set_analysis` (con `fft` e
  `histogram` y sus parámetros completos; los demás análisis en la etapa 2),
  `run_python` y `close_file` (para estrenar la confirmación).
- `whenAnalysisSettled` en `analysis-busy-methods.js` y el `requester` de
  `Modal.confirm`.
- El servidor MCP en el proceso principal (HTTP local con token y validación
  de `Host`/`Origin`), el puente stdio, los canales IPC, la instancia única.
- Ajustes → "Asistentes de IA": activar, nivel de privacidad, token, los
  fragmentos para Claude Desktop y Claude Code. La píldora "IA conectada" con
  Pausar y Desconectar. Textos en los cinco idiomas.
- Pruebas: `test:ai-catalog`, `test:ai-validate`, `test:ai-mcp-server`,
  `e2e:ai-commands` (con memoria y lazy). Docs: este documento al día,
  `docs/desktop-security.md`, `docs/architecture.md`.

**Etapa 2 — el catálogo completo en MCP**: las refactorizaciones de 8.1, el
resto de los comandos, el registro de actividad completo, instalar en un clic
(plugin y botón; el `.mcpb`, según la sección 16), fragmentos para todos los clientes, el tema de Ayuda. Después de la
primera prueba real (sección 16), en seis PR, cada uno con sus comandos, sus
refactorizaciones, sus pruebas (memoria y lazy donde se leen valores), textos
en los cinco idiomas y docs **[decidido]**:

| PR | Qué trae | Por qué en este orden |
|---|---|---|
| 2a Python | `run_python` con `script` (pestaña del asistente); `plot_python_variable` con `plot: "new"`; las descripciones que dicen consola para explorar, script para lo que queda, gráficos de la app antes que matplotlib; las dos refactorizaciones de Python de 8.1 | Es lo que la prueba mostró que falta, y las pestañas del editor ya están (#515) |
| 2b Instalar en un clic | "Agregar a Claude Code" en More ▸ AI assistants (corre `claude mcp add -s user …` si `claude` está en el PATH; si no, muestra el comando); un **plugin** de Unditas (el servidor y una skill que enseña a usar la app) para Claude Code y Cowork, con el puente publicado como paquete npm de versión fija; para el chat de Claude Desktop, lo que resulte de la prueba de la sección 16; fragmentos para Codex, Gemini CLI, Cursor y VS Code | La prueba se trabó más en instalar que en usar; cada PR siguiente se prueba más fácil |
| 2c Plots y vista | `create_plot`, `remove_plot`, `clear_plot`, `set_plot_type`, `remove_signal`, `set_x_range`, `set_plot_options`, `undo_view`, `capture_plot` | Lo que una persona hace primero; `capture_plot` le da ojos al modelo |
| 2d Análisis | El resto de los análisis en `set_analysis`, `cancel_analysis`, `get_analysis_result`; los temporizadores de los demás análisis a `null` al dispararse (sección 15) | Cada análisis con su resumen, su lazy y su Cancelar |
| 2e Datos | `list_variables`, `describe_signal`, `set_file_transform`, `run_data_tool`, `create_formula`, `delete_variable` | Necesita la refactorización de las herramientas de datos (8.1) |
| 2f Cursores, exportar, archivos | `set_cursors`, `get_cursors`, `export`, `save_view`, `open_file`; el registro de actividad completo; el tema de Ayuda | Lo que escribe en disco o abre rutas, al final, con sus confirmaciones |

**Etapa 3 — clave de API y panel de chat** (web y desktop): adaptadores
Anthropic, OpenAI, Gemini; la clave en `safeStorage`; el cambio de frontera de
red del desktop, documentado.

**Etapa 4 — modelo local**: Ollama y llama.cpp por el adaptador
OpenAI-compatible; subconjunto de herramientas.

**Etapa 5 — todo lo que se hace a mano, también por comando** (pedido del
dueño, 19 de diciembre): cada botón, menú y ajuste de la app, incluidos los
tamaños de los paneles y de las ventanas de los plots, se puede pedir a la IA;
la vara es una persona que no puede usar teclado ni mouse y maneja la app por
voz a través del asistente (salvo, quizás, recorrer carpetas para elegir un
archivo: `open_file` toma la ruta). En seis PR:

| PR | Qué trae |
|---|---|
| 5a Layout y tamaños | `set_layout`; `create_plot` a la izquierda y arriba; `get_state` con `detail: "full"` da cada tamaño en px y los splits |
| 5b Opciones de la app | tema, idioma, modo de layout, opciones (ejes sincronizados, hover, rueda, leyenda), ajustes de pantalla, pestañas |
| 5c Trazas y vista | estilo de cada traza (color, forma, eje, orden, visible), autoescala, rango y, saltos de cursor, comparar archivos, estadísticas Σ |
| 5d Análisis | la vista de cada análisis (disposición, residuos, opciones), los parámetros que faltan de la FFT, guardar el ajuste como señal, CSV, pares de la correlación |
| 5e Archivos y variables | recargar, actualización en vivo, Parquet, hojas de Excel, más transformaciones, invertir signo, unidad, editar fórmula, cargar una sesión |
| 5f El resto | tablero, audio, acciones del panel de Python, extensiones de las herramientas de datos, WAV, crear datos, mapa en grilla |
| 5g Por voz | una revisión de cada botón pensando en quien no usa teclado ni mouse: lo que quedaba sin comando (leyenda de un plot, botones de copiar, la Ayuda y la guía, el zoom de la ventana, el layout de teléfono, guardar un archivo hecho en la app, editar una señal hecha por una herramienta, las muestras pasadas y los anclajes del filtro, las opciones del CSV de varios archivos) y la sección "Todo por voz" de la Ayuda |

Cada etapa termina como todo en este repositorio: traducciones, docs, pruebas,
PR mergeado a `main` con CI verde.

---

## 14. Decisiones abiertas

Las nueve de la etapa 1 se cerraron como dice la sección 15. Las de la etapa
2 el dueño las aceptó como se proponen, el 16 de diciembre de 2026
**[decidido]**:

10. **Dónde corre el código del asistente**: consola para explorar y una
    pestaña propia para el script que queda (6.3). Reemplaza la decisión 8.
11. **Una pestaña del asistente editada por el usuario**: preguntar antes de
    reemplazarla.
12. **En qué gráfico va `plot_python_variable`**: el que nombre el modelo,
    con `plot: "new"` para abrir uno al lado del activo.
13. **Matplotlib**: las figuras siguen volviendo al modelo como imagen y la
    descripción prefiere los gráficos de la app para mostrar resultados.
14. **El orden de los PR** de la etapa 2 (sección 13): Python, instalar en un
    clic, plots, análisis, datos, y cursores/exportar/archivos.

Las de la etapa 1, para el registro:

1. **Niveles de privacidad**: ¿tres niveles como en 10.2, con "Resultados" por
   defecto, o elegir sin opción marcada al activar?
2. **`open_file` por ruta**: ¿confirmar siempre la primera vez por ruta, o
   permitir sin preguntar los archivos de una carpeta que el usuario elija?
3. **"Permitir durante esta conexión"** para lo sensible no destructivo
   (`open_file`, `export`, primer `run_python`): ¿sí o no?
4. **El puente sin la app abierta**: ¿error claro, o lanzar la app?
5. **Puerto fijo 8977** (configuración estable para los clientes HTTP) **o
   aleatorio** (que obliga a releer `mcp.json`, cosa que sólo hace el puente).
6. **Dependencia nueva**: el SDK v2 (`@modelcontextprotocol/server` +
   `@modelcontextprotocol/node`, con `zod`) frente a escribir a mano el
   JSON-RPC mínimo (`initialize`, `tools/list`, `tools/call`, cancelación). El
   SDK sigue la especificación cuando cambia, que en 2026 cambió de forma
   (2026-07-28 sin sesión ni `initialize`); escribirlo a mano evita la
   dependencia y su auditoría. Este documento recomienda el SDK.
7. **Descripciones de herramientas en inglés** (principio 7): ¿de acuerdo?
8. **Python sin la consola**: ¿`run_python` siempre a la vista en la consola
   del panel (propuesto), o en un espacio de nombres aparte para no mezclar con
   lo del usuario?
9. **Los cinco comandos del prototipo**: ¿estos (estado, señal, análisis,
   Python, cerrar archivo), o cambiar alguno por `set_plot_type` u `open_file`?

---

## 15. Lo que construyó la etapa 1

**Decisiones de la sección 14, como se aplicaron:** tres niveles con
"Resultados" por defecto (1); "permitir durante esta conexión" para
`run_python` (3); el puente sin la app abierta da un error claro y no la lanza
(4); puerto 8977 o el siguiente libre (5); el SDK v2 (6); descripciones en
inglés (7); `run_python` a la vista en la consola del panel (8); los cinco
comandos propuestos (9). La 2 (`open_file`) queda para la etapa 2.

**Dónde está:**

| Pieza | Archivo |
|---|---|
| Catálogo (6 comandos con `plot_python_variable`, esquemas, anotaciones, confirmación, privacidad) | `src/ai/command-catalog.js` |
| Validador | `src/ai/validate.js` |
| Resumen de estado (`get_state`) | `src/ai/state-summary.js` |
| Resúmenes de resultados, valores del eje | `src/ai/result-summary.js` |
| Ejecución de los comandos | `src/ai/commands.js` |
| Pegamento en la app: IPC, confirmación, diálogo, botón "AI" | `src/app/methods/ai-methods.js`, `src/styles/ai.css` |
| Servidor MCP (proceso principal) | `electron/ai-mcp-server.cjs`, `electron/main.cjs` |
| Puente stdio | `electron/mcp-stdio-bridge.cjs` |
| Setters compartidos GUI/comandos | `_setFftOptions`, `_setFftRange` (`fft-methods.js`); `_setHistogramOptions`, `_setHistogramRange` (`histogram-methods.js`) |
| "Terminó" de un análisis | `whenAnalysisSettled`, `_analysisBusy` (`analysis-busy-methods.js`) |
| Pruebas | `test:ai-catalog`, `test:ai-mcp-server`, `e2e:ai-commands` |

**Diferencias con lo propuesto:**

- **Sin instancia única.** `requestSingleInstanceLock` cambiaría lo que pasa
  al abrir la app dos veces (hoy, dos ventanas con dos servidores de página en
  8876 y 8877). En su lugar, el servidor MCP toma 8977 o el siguiente libre, y
  `mcp.json` lleva el `pid` de quien lo escribió: el puente habla con la
  instancia que activó los asistentes la última vez, y una instancia que se
  apaga borra `mcp.json` sólo si es suyo.
  La que sigue abierta vuelve a escribir el suyo
  (lo revisa cada 2 s): si no, su panel decía "Encendido" y cada llamada
  respondía "no endpoint file" (visto el 24 de diciembre de 2026).
- **El token** vive en `userData/ai-mcp-token` (sólo el usuario lo lee) y se
  copia a `userData/mcp.json` mientras el servidor corre; `mcp.json` se borra
  al apagarlo.
- **Sin `@modelcontextprotocol/node`.** `createMcpHandler(...).fetch(Request)`
  del SDK es web estándar; un servidor `http` de Node le pasa la petición. La
  validación de `Host`/`Origin` y del token es propia, antes del SDK.
- **El puente responde `initialize`, `ping` y `tools/list` él mismo**, con el
  mismo catálogo, y reenvía sólo `tools/call`: el cliente ve las herramientas
  aunque la app esté cerrada (Claude Desktop arranca sus servidores al
  iniciar), y cada llamada dice entonces "abra la app y active los
  asistentes". Nombra al cliente (`x-omv-client`) y a su conexión
  (`x-omv-connection`) ante el servidor.
- **Cancelar desde el cliente.** En modo sin estado el SDK no propaga el corte
  de la petición HTTP ni un `notifications/cancelled` que llega en otra
  petición; el servidor los junta él a la señal que recibe el comando.
- **La píldora "IA conectada"** es un botón "AI" en la barra superior, visible
  mientras el servidor corre (resaltado si un cliente llamó en los últimos diez
  minutos, punteado en pausa), que abre el diálogo de More ▸ AI assistants:
  activar (desconectar = desactivar), nivel de privacidad, Pausa, token (copiar,
  nuevo), los fragmentos para Claude Desktop, Claude Code y clientes HTTP, y
  los últimos comandos. (El diálogo se rehízo después: ver más abajo
  "El diálogo, rehecho" y "El diálogo, revisado". Más tarde el botón "AI" se
  quitó: la barra superior lleva un solo botón de IA, el del Asistente, con el
  signo ✦ —dos destellos, `src/ui/ai-icon.js`—, igual en la web y en el
  escritorio; en el escritorio el estado del servidor es un punto sobre ese
  botón: verde mientras corre, azul si un cliente llamó en los últimos diez
  minutos, naranja en pausa. Donde la barra no tiene lugar para él y el logo
  (1024 px), el botón se aparta (`.top-bar-optional`, `top-bar-scroll.js`):
  ☰ ▸ Assistant (chat) sigue abriendo el panel. ☰ ▸ AI assistants lleva 🔌,
  para no confundirse con el chat. Y después, el 2026-12-21, como las dos
  funciones se confundían —el botón del chat llevaba el estado de la otra—,
  el botón ✦ pasó a ser "IA" y abre un selector entre **Chatear aquí** (el
  chat, con la clave de API del usuario) y **Conectar tu app de IA** (este
  diálogo, por MCP, con la suscripción de la app), cada uno con su estado;
  en la web la segunda entrada dice "Solo en la versión de escritorio" y
  explica por qué. ☰ termina con las mismas entradas bajo un título **IA**
  sólo cuando el botón no entra en la barra (desde el 2026-12-22; antes,
  siempre, y repetía lo del botón), y el diseño de teléfono tiene una sección **IA** en Más.
  `src/app/methods/ai-menu-methods.js`. Debajo de las dos, **¿Cuál me
  conviene?** abre una comparación sobre la página difuminada —qué
  necesita cada una, a quién se paga, dónde funciona, para qué sirve—, con
  la clave gratis de Gemini de Google AI Studio para quien no tiene
  ninguna.)
- **`add_signal`** sólo en un gráfico de serie temporal (o sus análisis) y en
  el tablero; en los demás tipos responde `not_available_in_mode` (llegan con
  `set_plot_type` en la etapa 2). El eje Y derecho sólo si el gráfico lo tiene
  encendido; si no, lo dice en `note`.
- **`set_analysis`** espera con `whenAnalysisSettled`: nada ocupado (la
  píldora, el debounce de FFT e histograma, las corridas en espera de pintura,
  el detalle lazy) durante 400 ms y un estado escrito desde la llamada. Los
  temporizadores de todos los análisis se ponen a `null` al dispararse o al
  borrarse (2d), así que uno puesto es un cálculo que espera, y todos están en
  `BUSY_SLOTS`.
- **`load_into_python` es el argumento `load` de `run_python`**, no un
  comando aparte. En la primera prueba con Claude Code el modelo no tenía
  cómo pasar las señales a Python, buscó el `.mat` en el disco y lo leyó con
  otro Python: justo lo que la app evita. Ahora `run_python` carga primero
  (`{"load": {"file", "signals": [...] | "all", "form": "numpy" | "pandas"},
  "code": ...}`, cualquiera de los dos o ambos) con `_pythonLoadFile`, el
  código del botón Signals…: cada fila, como se ve el archivo, también en
  lazy, y la consola dice lo cargado como con el botón. La respuesta trae
  `loaded` (señales, filas, `fs`, qué variables quedaron, las que no se
  pudieron cargar y por qué); `get_state` dice en `python.loaded` lo que ya
  está. La descripción le dice al modelo que las señales no están en Python
  hasta cargarlas y que ese Python no lee el disco. Errores nuevos:
  `nothing_to_load`, `too_large`, `python_busy`, `cancelled_by_user` (el
  usuario detuvo la carga). Cancelar desde el cliente detiene la carga como el
  botón Stop; Python y sus variables quedan.
- **La etapa 2a (Python), hecha después de la prueba.**
  `plot_python_variable` dibuja una variable con `_pythonPlotVariable`, el
  código de arrastrarla, con el eje X que elegiría el diálogo
  (`_pythonAxisOptions`) o el que nombra `x`; `plot: "new"` parte el panel
  activo hacia abajo. `run_python` con `script` deja el código en una pestaña
  del asistente (`_pythonOpenTab`) y la corre con `_pythonRunTab`, el camino
  de Run, que ahora devuelve la salida al comando (`{ tap, answer }`): la
  consola dice el nombre del script, el valor de la última línea se ve, y los
  gráficos dibujados desde Python se actualizan. El asistente recuerda sus
  pestañas (id y el texto que puso) mientras la app está abierta; volver a
  escribir una que el usuario editó pregunta (No: `denied_by_user`, el texto
  del usuario queda); una pestaña del usuario con ese nombre no se toca, el
  script toma el siguiente libre y la respuesta lo dice. Como un archivo
  abierto, el script ocupa la única pestaña del editor si está vacía. Tras
  recargar la página, las pestañas del asistente cuentan como del usuario.
- **La etapa 2b, primera parte: "Agregar a Claude Code".** En More ▸ AI
  assistants, un botón corre `claude mcp add -s user time-series-explorer …`
  por el usuario (`electron/claude-code-setup.cjs`): busca `claude` en el
  PATH y donde lo ponen sus instaladores (`~/.local/bin`, `%APPDATA%\npm`,
  Homebrew), quita antes el servidor de ese nombre (`add` no acepta un
  nombre tomado) y dice debajo qué pasó: agregado, no encontrado (y que
  corra el comando a mano) o el error de `claude`. El comando que se muestra
  para copiar lleva `-s user`. No escribe `~/.claude.json`: lo hace
  `claude`, el camino documentado. Según la documentación de Claude Code
  (code.claude.com/docs/en/desktop, "Shared configuration"), las sesiones
  Local de la pestaña Code de la app de escritorio leen la misma
  configuración, así que el botón vale también para ellas; queda por
  confirmarlo en la prueba (sección 16).
- **El diálogo, rehecho: "Conectar una aplicación de IA".** Al verlo, al
  dueño no le gustó que el diálogo mostrara siempre el JSON de Claude
  Desktop, el comando de Claude Code y la dirección HTTP, uno debajo del
  otro, y pidió botones y un lugar para muchas otras IA. Ahora:
  - una lista desplegable (`src/ai/clients.js`) con tres grupos: las que se
    conectan con un clic (Claude Code, Claude Desktop), las que se
    configuran a mano (otra aplicación por HTTP) y las que vienen
    (Codex CLI, Gemini CLI, Cursor, VS Code con Copilot, Windsurf, Zed, Cline,
    Goose, LM Studio), en gris y sin poder elegirse;
  - debajo, la aplicación elegida: su estado (conectada, conectada a otra
    copia de la app, no conectada, no instalada), qué hace el botón,
    **Conectar** o **Desconectar** y qué pasó; el modo a mano queda plegado
    ("Hacerlo a mano"), con la ruta del archivo de Claude Desktop cuando se
    conoce. El token y la dirección solo aparecen en "Otra aplicación, por
    HTTP": Claude Code y Claude Desktop no los necesitan (el puente los lee
    de `mcp.json`);
  - mientras el usuario no elige, se muestra la primera conectada; lo que
    elige se recuerda (`omv-ai-client`);
  - el estado de Claude Code se lee de `~/.claude.json` sin escribirlo
    (`claude mcp get` arrancaría el servidor para comprobarlo); el de Claude
    Desktop, de `claude_desktop_config.json`. "Otra copia" es una entrada que
    corre otro ejecutable o puente (una compilación de desarrollo y la
    instalada, por ejemplo): el botón dice "Conectar esta copia";
  - **Claude Desktop en un clic**, que la sección 14 dejaba para después de
    probar su chat: lo pidió el dueño. La app escribe la entrada
    `time-series-explorer` de `mcpServers` y nada más, copia antes el
    archivo a `.bak`, escribe al lado y renombra, y no toca un archivo que
    no sea un objeto JSON (`electron/claude-desktop-setup.cjs`; en Windows,
    primero la carpeta del paquete de la Store, que la app lee antes que
    `%APPDATA%`). Si el chat de Claude Desktop carga el servidor queda por
    ver en la computadora del dueño;
  - la Pausa dice ahora "mientras esté marcada", y el aviso de privacidad
    va debajo de su selector.
- **El diálogo, revisado por experiencia de uso.** Una revisión pensando en
  quien lo abre por primera vez y solo quiere "que Claude vea mi app" (un
  estudiante o un docente, no un programador):
  - **el orden**: el interruptor con su estado y la Pausa debajo (va con él;
    apagado, está deshabilitada); "Qué puede ver la aplicación de IA" (antes
    "Qué pueden llevar las respuestas") con la lista del ancho del diálogo
    —el nivel elegido se leía cortado— y su aviso debajo (decía "se elige
    abajo" con el selector arriba); "Conectar una aplicación de IA";
    "Comandos recientes";
  - **apagado**, la sección Conectar ya no desaparece: queda el título y
    una línea que dice qué la habilita. El nivel de privacidad se ve y se
    elige antes de encender;
  - **menos jerga**: el título ya no dice "(MCP)", el estado dice "Encendido.
    Solo las aplicaciones de esta computadora pueden conectarse" en vez de la
    dirección (que sigue en "Otra aplicación, por HTTP"), y la introducción
    ya no nombra Codex ni Gemini CLI, que la lista marca "Próximamente";
  - **el paso siguiente, siempre a la vista**: bajo el estado, la línea dice
    lo que toca. Conectada: cómo llega a verla la aplicación (reiniciar
    Claude Desktop del todo; `/mcp ▸ Reconnect` en Claude Code) y qué
    pedirle para probar, con Unditas abierto — antes eso solo
    aparecía justo después de pulsar Conectar, y bajo "✓ Conectada" seguía
    la explicación de un botón que ya no estaba. No instalada: instalarla y
    volver. Si no, qué hace el botón;
  - **los estados se leen de nuevo al volver a la ventana** (evento `focus`;
    solo lectura de archivos, como al abrir): quien instala Claude Desktop o
    cambia algo afuera no tiene que cerrar y abrir el diálogo;
  - **accesibilidad**: el verde, el naranja y el rojo del tema, como texto
    chico sobre el tema claro, no llegaban a 3:1 de contraste; en el diálogo
    se mezclan con el color del texto (4,5:1 o más en los dos temas). El
    estado del servidor es `role=status`; la lista de aplicaciones y el
    selector de privacidad se describen con las líneas que los explican
    (`aria-describedby`); Escape cierra solo el diálogo de arriba (antes,
    en la pregunta de "Nuevo token", cerraba los dos).
  La lista desplegable nativa se dejó: con teclado y lector de pantalla
  funciona sola, y los grupos dicen qué se puede hoy.
  Pruebas: `test:claude-code-setup` (el estado leído del archivo, quitar),
  `test:claude-desktop-setup` (rutas, agregar sin tocar el resto, copia,
  archivo inválido intacto, quitar, otra copia, el registro) y el e2e del
  diálogo. Falta de la 2b: el plugin y las aplicaciones de la lista que
  vienen.
- **La etapa 2c, primera mitad: plots y vista.** Seis comandos, cada uno por
  el código de su botón:
  - `create_plot` parte un plot como ▶ y ▼ (`splitPanel`; `direction`
    `below` o `right` del `plot`, por defecto el activo), o con `grid`
    rehace todo con `resetToGrid`, preguntando si algún plot muestra señales.
    El esquema no usa el `oneOf` de 6.3: un `oneOf` arriba de todo lo leen
    mal algunos clientes; el comando rechaza `grid` junto con `plot` o
    `direction`. Su confirmación es `if-needed`, un valor nuevo del catálogo.
  - `clear_plot` (`_clearPanel`) y `remove_plot` (`closePanel`, como ✕)
    preguntan siempre, con las señales que se van; un plot vacío se vacía sin
    preguntar, y el único plot no se cierra (`last_plot`).
  - `remove_signal` usa el `removeTrace` de la tabla de los análisis
    (`compactAnalysisFor`, la de la disposición del teléfono): serie
    temporal y los análisis que listan señales. Los plots de fase quedan para
    `set_plot_type`.
  - `set_x_range` y `undo_view` sobre una serie temporal:
    `_setTimeseriesXRange` (nuevo en `plot-manager.js`) hace el
    `Plotly.relayout` que hace un arrastre, así `_onRelayout` reajusta la Y,
    sincroniza ejes y pide el detalle lazy, y el paso queda en la historia de
    la vista que `undo_view` (`undoView`, el Ctrl+Z) deshace; los dos esperan
    a que la historia se asiente. `{"full": true}` es el botón de autoescala,
    salvo en un archivo lazy: el resumen en memoria no llega a las puntas, así
    que el rango va hasta las del archivo (`_lazyTimeExtent`). El botón de la
    app sigue quedándose corto por eso (unas centésimas en la prueba).
  - `set_plot_options` prende o apaga, sobre una serie temporal, lo del menú
    View y los botones de marcas, con sus mismos toggles: `stacked`, `y2`,
    `log_y`, `log_y2` (nuevo frente a 6.3; `log_x` no está: una serie
    temporal no tiene X logarítmica), `show_nan`, `show_gaps`,
    `show_samples`, `show_repeated`. `y2` va antes que `stacked`, y los dos
    juntos son un error, como en el menú.
  - `capture_plot` devuelve un PNG del plot como lo dibuja su exportación
    PNG: `_exportPlotImage` se partió en `_plotImageDataUrl` (tema, Plotly
    `toImage`, vuelta al tema), que la exportación guarda en un archivo y el
    comando entrega como imagen. `chart` elige el panel de un plot con
    varios (los ids de `_exportableCharts`; sin él, el de la exportación);
    el alto sigue la proporción del panel. Pide el nivel `python`, como las
    figuras: una imagen muestra los datos.
  - `set_plot_type` cambia el tipo como el botón de tipo de plot: entre serie
    temporal (con sus análisis) y tablero las señales pasan, sin preguntar
    (`_requestModeChange`); cualquier otro cambio vacía el plot y pregunta
    antes, con las señales que se van, si el plot muestra algo (`_setMode`,
    como el teléfono). Como `add_signal` todavía no llena un plot de fase ni
    una animación, la respuesta lo dice en `note`: por ahora las señales las
    arrastra el usuario. `add_signal` en esos tipos queda para después (los
    plots de fase llegaron en la 2d, tercera parte, segunda mitad: `pairs`).
  - Con esto la 2c está completa.
- **El histograma**: sin `cumulative` (la interfaz no lo ofrece) y
  `binCount` hasta 500, el tope del campo de la app.
- **Las pruebas** son tres y no seis: el validador se prueba en
  `test:ai-catalog`; memoria y lazy, Cancelar, la confirmación y Python, en un
  solo `e2e:ai-commands` (en `scripts/e2e-groups.mjs`).

- **La 2d, primera parte** (`get_analysis_result`, `cancel_analysis`):
  - `get_analysis_result {plot, wait_s}` responde lo mismo que `set_analysis`
    (ajustes, rango, estado y el resumen): si el análisis calcula, espera hasta
    `wait_s` con `whenAnalysisSettled`; si no, responde enseguida. Un análisis
    que todavía no tiene resumen lo dice en `note` y remite a `capture_plot`.
  - `cancel_analysis {plot}` es el botón Cancelar de la píldora
    (`_cancelAnalysisComputation`): el resultado y sus ajustes quedan, y la
    respuesta los trae. Sin nada calculando responde `cancelled: false`.
  - Los dos (y `get_state`) no hacen cola detrás del comando que cambia la app:
    un `cancel_analysis` que esperara al `set_analysis` que viene a cortar no
    serviría. El `set_analysis` que esperaba responde `cancelled_by_user`.
  - El aviso de `computing` remite a `get_analysis_result`.
- **La 2d, segunda parte** (mapa de calor, perfil temporal, integral en
  `set_analysis`):
  - Cada análisis tiene ahora su `_set…Options(panelId, patch)` y su
    `_set…Range(panelId, {full, x1, x2})`, como FFT e histograma: el panel de
    opciones llama a esas funciones y el comando también
    (`_setCalendarHeatmapOptions`, `_setTemporalProfileOptions`,
    `_setIntegralOptions`). La integral valida cada valor con la lectura de
    estado de la propia app (`_normalizeIntegralState`) y descarta, sin eje
    de calendario, lo que el panel atenúa (agrupar, descartar días, por día).
  - Después de los parámetros, el comando reconstruye el panel de opciones,
    para que los controles muestren lo que se puso (un campo que el usuario
    escribe no se reconstruye bajo su mano, pero un comando no escribe en
    ningún campo).
  - Mapa de calor y perfil temporal piden un eje de calendario: sin él,
    `not_available_in_mode` antes de cambiar el plot.
  - `resolutionMinutes` del perfil es el ancho de bin del período en curso
    (o del que el mismo pedido pone); el estado lo guarda por período.
  - Los resúmenes (`result-summary.js`): el mapa de calor da por señal filas,
    columnas, celdas con datos y la celda máxima y la mínima con su día (el
    lunes de la semana en `week-day`) y su fila (día de la semana o la hora);
    el perfil da cada bin si son a lo sumo 48, y si no los cinco más altos y
    los cinco más bajos; la integral, las filas de su exportación CSV (total,
    por día, media, con unidades y de dónde salió la unidad), a lo sumo 60.
  - La prueba es un e2e propio, `e2e:ai-analyses` (grupo 2), con un CSV de
    calendario en memoria y lazy: los mismos números en los dos modos.
  - De paso: la integral pedía a Plotly redimensionar gráficos que ya no
    estaban en la página (al partir el panel), y Plotly rechazaba la promesa.
- **La 2d, tercera parte, primera mitad** (ajuste de curvas y tendencia en
  `set_analysis`):
  - Los dos son listas: cada ajuste (segmento) tiene su señal, su rango y su
    modelo (su banda de valores y su exponencial). `fits` (`segments`)
    reemplaza la lista entera por la del pedido, con
    `_setCurveFits(panelId, {fits, extrapolate, timeUnit})` y
    `_setTrends(panelId, {segments, curves, timeUnit})`; el cajón del panel
    llama a lo mismo para Extrapolar, las curvas dibujadas y la unidad de t′.
    Un rango que falta se siembra de la vista, como el botón Agregar (en la
    tendencia, sin pisar los otros segmentos).
  - El rango va en cada ajuste o segmento: un `range` suelto se rechaza
    (`invalid_arguments`), y una señal que el plot no muestra también
    (`signal_not_in_plot`: primero `add_signal`).
  - El resumen es la tabla del CSV de resumen que ya exporta cada análisis
    (`_curveFitSummaryCsv`, `_trendSummaryCsv`), en filas con nombre:
    coeficientes, R², RMSE, filas usadas y descartadas por la banda.
  - En lazy, los ajustes y la tendencia son sumas de DuckDB: la prueba compara
    memoria y lazy con una tolerancia relativa de 1e-6.
  - **Correlación y ajuste 2D quedan para la segunda mitad**: trabajan sobre
    pares x/y de un plot de fase, y `add_signal` todavía no arma pares.
- **La 2d, tercera parte, segunda mitad: pares y correlación** (el ajuste 2D
  va en una entrega aparte):
  - `add_signal` toma `pairs` en un plot 2D, 2D+t o 3D (o su correlación):
    `{x, y}` o, en 3D, `{x, y, z}`, de un mismo archivo. Cada señal se suelta
    como en el arrastre (`_handleVariableDrop`), una tras otra, y la última
    completa el par. Un par que el plot ya muestra no se repite. Si el
    usuario había soltado una X sin su Y, se descarta (`cancelPhasePending`)
    y la respuesta lo dice en `note`, porque si no esa X se casaría con la
    nuestra. `signals` en un plot de pares, o `pairs` en una serie
    temporal, devuelven un error que dice cuál va.
  - `set_analysis` en un plot 2D: `correlation` (sólo `range`; la correlación
    no tiene ajustes propios) y `none`. Se encienden con `_pickAnalysis`, la
    elección del menú Análisis sacada a un método que el menú y el comando
    llaman. El rango va por `_setCorrelationRange` y el interruptor
    Completo/Selección del panel por `_setCorrelationRangeMode`, el mismo
    código. Un análisis de serie temporal en un plot 2D, o la correlación en
    una serie temporal, devuelven `not_available_in_mode`.
  - El resumen es la tabla de estadísticas de la correlación: por par, r y
    r², las filas apareadas y excluidas, las medias y desvíos; un par sin r
    (una señal constante) dice por qué en `status`.
  - `get_state` lista los pares de un plot como `{file, x, y[, z]}`.
  - Los esquemas que lee el cliente ya no llevan `allOf`/`oneOf`/`anyOf` en
    su raíz: la API de Claude rechaza la herramienta entera ("input_schema
    does not support oneOf, allOf, or anyOf at the top level"). La regla
    "los parámetros del análisis pedido y ningún otro" (y "`signals` o
    `pairs`") la sigue controlando el que corre el comando, con el esquema
    entero (`validationSchemaOf`); `tools/list` publica `inputSchemaOf`, sin
    esas palabras en la raíz. `params` lista los esquemas de cada análisis
    en un `anyOf` dentro de la propiedad, donde sí se admite.
  - Prueba: `e2e:ai-analyses` suma un plot 2D con dos pares y su correlación
    en memoria y lazy (r = −1 exacto sobre todas las filas del rango; con una
    constante, sin r), y `test:ai-catalog` que ningún esquema publicado tenga
    esas palabras en su raíz.
- **La 2d, tercera parte, segunda mitad: el ajuste 2D** (con esto la 2d está
  completa):
  - `set_analysis` con `phase2d-fit` en un plot 2D abre su espacio de ajuste
    como el menú (`_pickAnalysis`). `models` da un modelo por par, en el orden
    en que `get_state` lista los pares (`none`: sin ajuste); un par que queda
    fuera de la lista conserva el suyo, y más modelos que pares se rechaza.
    `displayMode`, `markerSize` y `markerOpacity` son los del menú Vista del
    plot 2D. Todo pasa por `_setPhase2dFitOptions`, que llama a los mismos
    métodos que el menú y el cajón (`_setPhase2dDisplayMode`,
    `_setPhase2dMarkerSetting`, `fitModel` del par). El rango va por
    `_setPhase2dFitRange` / `_setPhase2dFitRangeMode`, y el interruptor
    Completo/Selección del cajón llama a lo mismo (y muestra el panel de
    tiempo, como antes).
  - El resumen es la tabla del CSV de resumen del ajuste 2D
    (`_phase2dFitSummaryCsv`): coeficientes, R², RMSE, filas por par.
  - De paso, en ese CSV un par de un archivo lazy decía `lazy-unsupported` aun
    con su ajuste ya calculado en DuckDB (la etiqueta era de antes de que
    hubiera ajustes 2D en lazy). Ahora su `status` es el del ajuste, como en
    memoria, y `pending` mientras llega.
  - Prueba: `e2e:ai-analyses` ajusta una recta a q contra r (pendiente −2,
    ordenada 5, R² = 1, todas las filas de diez días) en memoria y lazy, con
    los mismos números.

- **La 2e, primera parte** (`list_variables`, `describe_signal`,
  `set_file_transform`):
  - `list_variables` pagina las variables de un archivo (`offset`, `limit`
    hasta 200) y las filtra por una subcadena o un glob con `*` y `?`, sin
    distinguir mayúsculas. Cada fila es la de `get_state` (la misma función,
    `variableRows`), y `get_state` dice ahora con qué llamada seguir cuando un
    archivo tiene más de veinte.
  - `describe_signal` da unidad, descripción, tipo, filas y cómo la hizo la app
    (herramienta y señal de origen, o la fórmula). Con `stats` agrega las cifras
    del panel Σ (mínimo, máximo, media, RMS, faltantes, total) sobre todas las
    filas tal como se grafican: en memoria `seriesStats` sobre los valores
    transformados, en lazy `_readLazyPanelStats`, que lee el archivo por trozos
    con el mismo acumulador (los mismos bits) y la superposición de ocupado con
    su Cancelar; ahora acepta la señal de la llamada y no muestra el error en un
    diálogo cuando lo pide un comando. Las estadísticas son resultados: piden el
    nivel `results` aunque el comando sea `structure`. No hay `range`: el Σ no
    lo tiene (se apartó del esquema de 6.3).
  - `set_file_transform` escribe los campos del panel de transformación con
    `_updateFileTransform`: recorte (en el eje propio del archivo, antes del
    desplazamiento, como el panel), desplazamiento en segundos (en un eje de
    fechas se guarda como duración, `"3600 s"`, porque ahí un número solo son
    milisegundos), ganancia y offset. `time_display` es el Formato del panel en
    un eje de fecha y hora (calendario, transcurrido d hh:mm:ss o en segundos)
    y, como el panel, entre calendario y transcurrido borra recorte y
    desplazamiento. `reset` limpia primero. Si la app rechaza el cambio (rompería
    un plot que superpone archivos), lo dice.
  - De paso, un error de `get_state` desde la etapa 1: en un archivo lazy con
    recorte, los extremos del eje salían del resumen en memoria
    (`_lazyTimeExtent` transforma la primera y la última fila del archivo, que
    el recorte deja fuera). Ahora se leen del archivo:
    `DuckDbSource.timeExtentOver` (mínimo y máximo del tiempo dentro del
    recorte) y `_lazyTimeExtentExact`, que `get_state` espera antes de armar el
    resumen.
  - Prueba: `e2e:ai-files`, el mismo CSV en memoria y lazy (fecha y hora, 28
    variables, una de texto, huecos): páginas y filtros, las cifras del Σ
    iguales a las calculadas aparte y bit a bit entre los dos modos, ganancia,
    recorte en fechas, desplazamiento, segundos transcurridos y vuelta atrás.
- **La 2e, segunda y tercera parte** (`run_data_tool` con todas las
  herramientas del panel —las ocho que hacen una variable: picos, derivada,
  integral, media móvil, relleno, detrend, filtro, tiempos entre eventos; y
  las tres que hacen un conjunto de datos: remuestreo, correlación cruzada,
  colapsar—, `create_formula` y `delete_variable`):
  - La refactorización de 8.1 se hizo de otra forma, más chica: el panel
    arma la configuración leyendo su formulario en decenas de lugares
    (`_getDataToolConfig`, el diseño del filtro, la medida del paso en lazy).
    En vez de partir cada lector, todos leen ahora por una sola puerta,
    `src/app/methods/data-tool-form.js`: `formValue(id)`, `formChecked`,
    `formRadio` y `formFileId` devuelven el campo del DOM o, mientras corre
    `withDataToolForm(form, fn)`, el que dio el comando. Un campo que el
    comando no da se lee como un elemento que no está: el valor por defecto
    del panel. La puerta sólo se abre de forma síncrona (rechaza una función
    asíncrona), así que nada que haga el usuario lee los campos del comando,
    y el formulario que el usuario está llenando queda como estaba.
  - `_runDataToolFromFields({fileId, tool, sourceName, outputName, fields})`
    arma contexto y configuración dentro de la puerta (y espera la medida del
    paso si un filtro en hercios la necesita en lazy, como el panel), corre
    `_createDataToolVariable` —el mismo código que el botón Crear, en memoria
    o por trozos en lazy— con el panel marcado ocupado, y devuelve el nombre,
    la cuenta, el aviso o el error que el panel habría mostrado.
  - Los parámetros de cada herramienta están en el catálogo (`$defs`
    `…Params`); un `if/then` por herramienta los valida y el esquema publicado
    los muestra como `anyOf`. Las opciones son las del código de la app
    (`test:ai-catalog` lo comprueba); la condición inicial "muestras pasadas"
    del filtro y el método de picos "manual" no se ofrecen. Un filtro lleva
    `design` (familia, respuesta, orden, cortes) o `manual` (coeficientes b y
    a), no los dos. `plot` dibuja la señal nueva, como `add_signal`.
  - Las tres que hacen un conjunto de datos tenían el botón Crear en una sola
    función que leía el formulario, calculaba y registraba. Ahora cada una
    se parte en `_prepare…Commit()` (síncrona: lee el formulario por la
    puerta y arma la receta, o devuelve el veredicto del panel) y
    `_finish…Commit(preparado, opciones)` (calcula y registra). El botón llama
    a las dos; `_runFileDataToolFromFields` llama a la primera dentro de la
    puerta y a la segunda con `command`: un conjunto nuevo, sin tocar el
    borrador del usuario ni el conjunto que esté editando. Antes espera la
    medida del eje que esas herramientas leen de todo el archivo (en lazy, o
    el paso de xcorr en memoria), que el panel muestra como "midiendo".
    Remuestreo y colapsar toman `signal` (una variable) o `file` (todas);
    xcorr toma `second` en `params` (sin él, la autocorrelación) y `maxLag`
    (sin él, un cuarto del lapso, como siembra el panel). La respuesta da el
    id del archivo nuevo, sus variables, las cuentas, y en xcorr el pico (valor
    y retardo, en la unidad del eje).
  - `create_formula` llama a `_createFormulaVariableFor`, lo mismo que usa el
    ajuste de curvas para dejar su curva: una variable de fórmula común,
    editable y guardada con la vista. En lazy, una fórmula sin forma SQL cubre
    sólo el resumen: la respuesta lo dice en `warning` (regla 3 de
    `CLAUDE.md`). `delete_variable` borra sólo lo que hizo la app (fórmula o
    herramienta), pregunta siempre en la app nombrando lo que se va con ella
    (lo construido encima: `_variableDependents`) y llama a
    `_removeDerivedVariable`, que ahora acepta el archivo del comando.
  - Errores: `name_taken` (el nombre existe), `tool_refused` con el motivo
    del panel (un filtro inestable, una ventana más larga que la señal, nada
    que colapsar), `busy` si el panel ya está calculando, `formula_error`,
    `not_deletable`, `denied_by_user`.
  - Prueba: `e2e:ai-data-tools`, el mismo CSV en memoria y lazy: cada
    herramienta da lo que debe (la pendiente de una recta, la integral de una
    constante, un detrend lineal que deja cero, los picos fuera de un límite,
    los huecos rellenos, un pasabajos que quita 30 Hz, los semiperíodos de una
    onda cuadrada; un remuestreo a la mitad y al doble, el retardo de una
    señal atrasada 0,3 s por su correlación cruzada, un archivo con instantes
    repetidos colapsado por media y por último; una fórmula, el aviso de una
    sin forma SQL en lazy, y un borrado con Sí y No que se lleva lo construido
    encima), las cifras del Σ iguales bit a bit entre modos (el detrend lineal
    al redondeo, como dice `docs/any-size-files.md`), los rechazos, el dibujo,
    y el panel del usuario intacto.

**La 2f: cursores, exportar, guardar, abrir; el registro y la Ayuda.** Con
ella el catálogo de la sección 6.2 está completo.

- `get_cursors` y `set_cursors` leen y mueven los cursores A|B de un plot
  (`view: "time"`, o `"spectrum"` en una FFT). La lectura es la del cuadro de
  cursores: `_updateCursorBox` se partió en `_cursorMeasurements` (las cifras)
  y el dibujo, y `_cursorReadout(panelId, view)` devuelve las mismas cifras
  como objeto: A y B (señal, x, y, unidad), Δx, Δy, la pendiente y 1/Δx en el
  tiempo; frecuencia, período, Δf y 1/Δf en el espectro. `set_cursors` pasa
  por `_setCursorsFor`, que enciende los cursores como el botón y recorta una
  posición fuera de la señal como un arrastre. En lazy los cursores leen las
  filas del archivo que los rodean, como el cuadro
  (`src/plots/methods/cursor-lazy-methods.js`): los dos comandos esperan esas
  filas y responden `values_from: "file"` (también con el eje como número de
  fila: esperan a que el archivo entre en modo filas); donde no se pueden
  leer (la consulta falla), `values_from: "drawn"` y una nota
  (`docs/any-size-files.md`, "Cursores").
- `export` guarda un plot como el diálogo de exportar: PNG o SVG de uno de sus
  paneles (`chart`, con los nombres de `capture_plot`), o CSV con sus datos
  (todas las filas en lazy, como el diálogo). Llama a `_runExport` con la
  entrega "descargar": el archivo va adonde la app guarda las descargas, y al
  modelo sólo vuelve el nombre. `save_view` guarda la vista (JSON) o el
  proyecto (ZIP) por `saveViewSession` / `saveProjectSession`, que ahora
  aceptan un nombre de archivo; un proyecto con un archivo lazy hace lo que
  hace el menú (ofrece la vista). Las dos preguntan siempre: escriben en el
  disco.
- `open_file` abre un ejemplo por su id sin preguntar (lo mismo que el menú
  de ejemplos), o un archivo por su ruta absoluta en el desktop, tras
  preguntar. La ruta pasa por `_openLocalPaths`, que se separó de
  `_openResultFilesFromUser`: el diálogo Abrir y el comando abren igual
  (copia por el servidor local con su capa y su Cancelar, después
  `loadFiles`). En la web la respuesta es `not_available_web`. La respuesta
  lista los archivos abiertos como los describe `get_state`.
- **El registro de actividad completo** (7.4): el runner pasa a `onActivity`,
  además del comando y cómo terminó, los argumentos, las preguntas hechas al
  usuario con su respuesta (`hooks.confirm` envuelto: sólo pregunta un comando
  de la cola, y la cola corre uno por vez) y la respuesta entera que volvió al
  modelo. El diálogo muestra las últimas diez llamadas y, con "Ver todas",
  hasta 200; cada línea se abre para ver lo que mandó el asistente, lo que se
  preguntó y lo que se contestó, y el JSON exacto que volvió, con las imágenes
  como imágenes (las conservan las últimas diez llamadas; las más viejas dicen
  su tamaño). Una línea abierta sigue abierta cuando llegan llamadas. El
  registro vive en la memoria de la página, nunca en el disco; "Copiar el
  registro" lo pone en el portapapeles como JSON, las imágenes por su tamaño.
- **El tema de Ayuda** "Asistentes de IA" (sección 19 de la Ayuda y del
  manual, tras Python): qué hace, cómo activarlo y conectar una aplicación,
  qué ve según el nivel, qué pregunta antes, el registro, y los archivos
  lazy. No tiene figura en el manual: el diálogo existe sólo en el desktop,
  como Actualización en vivo. La nota del diálogo, que decía que preguntan
  cerrar un archivo y Python, ahora dice la regla: lo que no se deshace,
  guarda o abre un archivo, o ejecuta Python.
- Errores nuevos: `signal_not_in_plot`, `chart_not_found` (con los paneles que
  hay), `plot_empty`, `open_failed`, `not_available_web`.
- Prueba: `e2e:ai-view`, el mismo CSV en memoria y lazy: los cursores sobre
  una recta (Δy, pendiente, 1/Δx), el recorte, una señal que no está, los del
  espectro de una senoidal de 5 Hz; un PNG y un CSV exportados con No y Sí
  (el CSV con todas sus filas también en lazy, y la misma última fila en los
  dos modos), la vista y el proyecto guardados, un ejemplo abierto, una ruta
  rechazada en la web; y el registro: diez líneas, "Ver todas", la imagen de
  `capture_plot`, la respuesta igual a la que volvió, la pregunta con su Sí o
  su No, una línea abierta que sigue abierta, Copiar y Borrar.

**La 2b, segunda parte: los fragmentos de las demás aplicaciones.** En
"Conectar una aplicación de IA", Codex CLI, Gemini CLI, Cursor, VS Code
(GitHub Copilot), Windsurf, Zed, Cline y LM Studio dejan de estar "en camino"
y pasan al grupo "Configurar a mano" con un tipo nuevo, `how: 'snippet'`
(`src/ai/clients.js`): el panel muestra, abierto, el objeto de configuración
en el formato de cada una (`clientSnippet`: `mcpServers` en JSON para Gemini,
Cursor, Windsurf, Cline y LM Studio; `servers` con `type: "stdio"` para VS
Code; `context_servers` para Zed; una tabla `[mcp_servers.…]` en TOML para
Codex), con el mismo puente stdio que Claude Desktop, y una línea que dice en
qué archivo va (o qué comando lo abre) y que, si ya tiene ese objeto, la
entrada va adentro. No hay botón: escribir en la configuración de cada una
pediría conocer y probar cada archivo como se hizo con Claude Desktop; un
fragmento para pegar no toca nada. Goose sigue "en camino" (su
configuración es interactiva). Prueba: `test:ai-catalog` arma cada formato y
lo lee de vuelta; `e2e:ai-commands` elige Codex, VS Code y Cursor en el
diálogo.

**Codex, en un clic (21 de diciembre de 2026).** La primera prueba con Codex
(docs/ai-qa) se trabó en el mismo lugar que la de Claude: pegar a mano un
fragmento TOML en `%USERPROFILE%\.codex\config.toml`, que un usuario común no
encuentra. Codex pasa a "Conectar en un clic" (`how: 'button'`, nombre
"Codex": la app de escritorio de Codex y Codex CLI leen el mismo
`config.toml`). `electron/codex-setup.cjs` hace lo que hace
`claude-desktop-setup.cjs`, pero sobre TOML sin un parser: lee el archivo
línea por línea, fuera de strings y valores de varias líneas, reemplaza o
quita sólo las tablas `[mcp_servers.time-series-explorer]` y sus
sub-tablas, y deja el resto byte por byte, con sus finales de línea; si el
archivo nombra el servidor de otra forma (tabla en línea, claves con
puntos), no lo toca y lo dice. Copia `.bak` y escritura con renombre, como
Claude Desktop. El bloque que escribe es el fragmento del panel, así que uno
pegado a mano se lee como conectado. La app de chat de ChatGPT sigue sin
entrar: no expone de forma confiable las herramientas MCP locales (9.1).
Prueba: `test:codex-setup`; `e2e:ai-commands` conecta Codex en el diálogo.

**La etapa 2 se cierra sin el plugin de la 2b** (el servidor y una skill
que enseña a usar la app). Pedía publicar el puente como paquete npm de
versión fija, o llevarlo dentro del plugin. El dueño decidió, el 19 de
diciembre de 2026, diferirlo hasta que haya una distribución pública por el
marketplace de plugins de Claude: el botón "Conectar" ya instala el servidor
en Claude Code y Claude Desktop en un clic, y lo que una skill enseñaría está
casi todo en las descripciones de las herramientas.

**La etapa 3, primera parte (3a): la plomería del panel de chat.** Sin
interfaz todavía (la 3b):

- `src/ai/providers.js`: un adaptador por proveedor (Anthropic Messages,
  OpenAI Responses, Gemini `generateContent`), como en 9.2. La historia se
  guarda en el formato de cada proveedor y sólo se le agrega: lo que el
  modelo contestó vuelve igual (el razonamiento cifrado de OpenAI, las firmas
  de Gemini, los bloques de pensamiento de Claude). Las herramientas son las
  del catálogo con los `$ref` resueltos; Gemini recibe el subconjunto de JSON
  Schema que lee (`const` como enum de un valor, `oneOf` como `anyOf`, los
  enums numéricos dichos en la descripción); el validador de la app sigue
  revisando cada llamada contra el esquema entero. Una imagen que devuelve un
  comando va como imagen del resultado (Anthropic) o, después de los
  resultados, como imagen del usuario (OpenAI, Gemini).
- Anthropic: versión de la API `2026-10-21` (no se manda ningún parámetro de
  muestreo), caché de las herramientas, las instrucciones y la conversación
  (`cache_control` de nivel superior), y en los modelos que lo admiten el
  respaldo del servidor (`fallbacks: "default"`), que vuelve a correr en otro
  modelo un pedido que el primero rechaza; la respuesta dice qué modelo
  contestó y el costo se calcula con ese.
- **El modelo más barato y poco esfuerzo, por defecto.** La primera prueba
  real con Opus 5.5 costó unos 0,40 USD por una manipulación simple: las 49
  herramientas (~30.000 tokens) se escriben en la caché en el primer pedido,
  un turno son 4 a 6 pedidos, y el razonamiento se paga como salida. Por eso
  cada proveedor empieza con su modelo más barato —`claude-haiku-5-5`,
  `gpt-6-luna`, `gemini-3.5-flash-lite` (el `gemini-2.5-flash-lite`, más
  barato, ya no se abre a claves nuevas: Google contesta 404), primeros
  también en la lista sugerida— y con esfuerzo **bajo**: la misma tarea cuesta uno o dos
  centavos. El usuario elige otro modelo o más esfuerzo ("Cuánto piensa el
  modelo": bajo, medio, alto) para una tarea difícil; lo que ya eligió se
  respeta. `effortParams` lo manda sólo a los modelos que lo aceptan (otro
  rechazaría el pedido): Anthropic `output_config.effort` (Opus 4.5 y
  posteriores, Sonnet 4.6 y posteriores, Haiku 5, Fable), OpenAI
  `reasoning.effort` (`gpt-5*`, `gpt-6*`, `o*`), Gemini 3 en adelante
  `thinkingConfig.thinkingLevel` (bajo o alto; "medio" deja el del modelo).
  Gemini 2.5 Flash-Lite no razona salvo que se le pida, y no recibe nada.
- **La capa gratuita de Gemini.** Lo único gratis por API desde el
  navegador: una clave de Google AI Studio sin tarjeta, con pocos pedidos por
  minuto y por día. El panel lo dice al elegir Gemini, con lo que implica:
  en esa capa Google puede usar lo que se envía (nombres de señales,
  resultados, salida de Python) para mejorar sus productos, y puede leerlo
  una persona; con la facturación activada no. Un "demasiados pedidos" de
  Gemini agrega que con clave gratuita el límite es por minuto y por día.
  DeepSeek y los demás proveedores chinos no se agregaron: su API se paga
  (gratis es sólo su chat), Haiku cuesta casi lo mismo, y los datos irían a
  servidores en China; sus modelos abiertos (Qwen, DeepSeek, GLM) se usan
  gratis y en local con Ollama.
- **Un solo control para el modelo, y el panel en un teléfono.** El modelo
  se elige en una lista: los sugeridos del proveedor y, al final, "Otro:
  escribir su nombre…", que abre un campo para un modelo que la lista no
  tiene. Antes había un campo de texto y debajo una lista con lo mismo, y no
  se entendía cuál mandaba. "Ver todos los modelos de {proveedor}" (un
  enlace debajo) reemplaza la lista por todos los que la clave puede usar;
  con un modelo local, sin nada que listar hasta preguntarle al servidor,
  queda el campo solo, y al listar se elige el primero. En un teléfono (o en
  el diseño compacto de la app) el panel es una hoja sobre toda la pantalla,
  sin arrastrar ni cambiar de tamaño, y sus campos a 16 px para que iOS no
  haga zoom al tocarlos; minimizado sigue siendo su barra de título abajo.
- **Servicios compatibles con OpenAI.** Mistral, OpenRouter, Groq, DeepSeek y
  xAI hablan el formato Chat Completions de OpenAI; están en la lista de
  proveedores con su host fijo (`AI_PROVIDERS`, `compatible: true`) y usan el
  adaptador del modelo local sin streaming (`compatibleChat`: no todos
  aceptan `stream_options`, y alguno rechaza un campo que no conoce;
  `max_tokens` a lo sumo 8192, lo que acepta DeepSeek). "Otro (compatible
  con OpenAI)" (`custom`) toma una dirección https del usuario (`customBase`)
  para cualquier otro (Together, Fireworks, un gateway propio). La clave sola
  no alcanza: no dice a qué servidor mandarla (las de Mistral o Groq no
  tienen un formato reconocible). La clave de "Otro" queda atada a su
  dirección, en el escritorio y en la web, y no se manda a otra. Modelo por
  defecto: el más barato con herramientas de cada uno según la tabla de
  LiteLLM del 2026-12-20 (`mistral-small-latest`, `openai/gpt-oss-20b`,
  `deepseek-flash`, `grok-4.3`; en OpenRouter su router `openrouter/auto`,
  sin precio fijo), con sus precios. No reciben el ajuste de esfuerzo. El
  panel dice que la app no conoce las condiciones del servicio, y de DeepSeek
  que guarda lo que recibe en China. En la web, un servicio que no acepte
  pedidos desde una página (CORS) no responde; el error lo dice y la versión
  de escritorio sí llega (no se pudo probar cuáles lo aceptan desde acá).
- **La clave gratuita de Groq.** GroqCloud da una clave sin tarjeta, con
  límites por minuto y por día (desde el 14 de diciembre de 2026, unos 10
  pedidos por minuto y 100 por día por modelo, según guías de terceros; la
  consola de cada cuenta dice los suyos). Sus tokens por minuto (unos 8000)
  son menos que un pedido con las 49 herramientas (~30 000), así que Groq
  empieza con las pocas (`fewTools`), y un 413 ("request too large") se dice
  como tal (`too_large`) y sugiere elegir pocas. El panel lo explica al
  elegir Groq, como la capa gratuita de Gemini; un 429 agrega el límite
  diario. Lo de xAI (créditos por compartir datos para entrenamiento,
  irreversible, después de gastar US$5) no se anuncia: las fuentes de 2026
  dicen que terminó en 2025.
- **El catálogo compacto y bajo demanda.** Cada pedido lleva las
  definiciones de todas las herramientas: 95.829 caracteres (~24.000 tokens)
  para las 49, pagados en cada paso de cada turno (con la caché de un
  proveedor, a un décimo del precio). Dos cambios (`src/ai/lean-catalog.js`):
  - **"Todas" va compacta** (`leanTools`). Los tipos que muchas herramientas
    comparten (PlotRef en 28, FileRef en 23, SignalRef en 20, AxisValue,
    Range, NumberRange, Wait) se explican una vez en las instrucciones
    (`SHARED_TYPES_PROMPT`) y cada esquema los nombra con su forma; las
    palabras que sólo acotan un valor (pattern, largos, cantidades,
    `additionalProperties: false`) se dejan al validador, que revisa cada
    llamada contra el esquema completo y dice qué estuvo mal. Las
    descripciones, los enums, los valores por defecto y los límites numéricos
    quedan: el modelo los necesita. Resultado: unos 76.600 caracteres (−20 %;
    ~19.000 tokens). No baja más sin recortar descripciones, que son lo que
    el modelo usa para elegir y llamar bien.
  - **"Todas, bajo demanda"** (`lazy`): se ofrecen get_state y load_tools,
    cuya descripción lista cada herramienta en una línea (unos 9.000
    caracteres, ~2.300 tokens); el modelo carga las que necesita y desde su
    paso siguiente se le ofrecen completas (el bucle pide la lista en cada
    paso). Las cargadas se guardan en la conversación; una que el historial
    nombra se sigue ofreciendo. Es lo que usa Groq de entrada (su capa gratis
    da menos tokens por minuto que un pedido con todas). El modelo local
    sigue con "Unas pocas": el contexto de un modelo local suele ser de pocos
    miles de tokens, y el índice solo ya ocupa más de dos mil.
- **Las herramientas según el nivel de privacidad.** En una prueba real
  (Gemini, nivel "resultados", "generá una SPWM") el modelo intentó primero
  run_python y al final capture_plot, y los dos se rechazaron por el nivel:
  llamadas perdidas, y un desvío. El panel ya no ofrece las herramientas que
  el nivel elegido rechaza (`toolsRefusedAt`; las que el historial nombra se
  siguen ofreciendo), y las instrucciones dicen cuáles faltan y que el
  usuario puede subir el nivel en ⚙ (`privacyPrompt`); load_tools las deja
  fuera de su lista y, si se piden, contesta `not_offered`. Un servidor
  MCP las sigue listando todas: el cliente no es de la app.
- **Python: que existe, para qué, y cómo se activa.** Las instrucciones ya
  decían "usá Python para lo que la app no hace"; pero si el nivel no deja
  correrlo, el modelo no sabía que estaba. Ahora lo sabe (`pythonPrompt`):
  la app tiene Python (numpy, scipy, pandas, matplotlib) para lo que sus
  herramientas no hacen; primero las herramientas de la app, y cuando un
  pedido necesita Python, le dice al usuario que puede activarlo con las
  palabras de la app: ⚙, "Qué puede ver la aplicación de IA": "También
  Python e imágenes". Donde la app no ofrece Python (un teléfono, un
  navegador sin workers: `_pythonIsOffered`) sus herramientas no se ofrecen
  (`PYTHON_TOOLS`, `_aiChatUnavailable`) y el modelo dice que corre en la
  app en una computadora, no que suba el nivel.
- **Fórmulas: lo que hay, dicho.** El mismo modelo creía que el lenguaje de
  fórmulas no alcanzaba para una SPWM (la descripción decía "sin, cos, exp,
  pi …"), y por eso fue a Python; después probó `%`. create_formula lista
  ahora todas las funciones y dice que no hay `%` ni comparaciones (mod(x, y);
  step(a - b)); create_dataset da las ondas (cuadrada, diente de sierra,
  triangular, SPWM como step(m - c)) y pide 20 muestras por período de la
  onda más rápida, como avisa la página de crear datos, o decirle al usuario
  que sus valores dan menos.
  (Después, 21 de diciembre: con eso Gemini armó la SPWM a mano, con tres
  fórmulas, en vez de usar la tarjeta Sine PWM de la página, que no podía
  ver. create_dataset acepta ahora las formas de la página: ver la entrada
  de create_dataset en la sección 15.) El error de `%` o de una comparación dice qué
  escribir en su lugar. El nivel "python" se llama ahora "También Python e
  imágenes": capture_plot también lo necesita.
- **La conversación se selecciona y se copia.** El resto de la app no deja
  seleccionar texto (un toque o un arrastre ahí es un clic o mover algo,
  `base.css`); la conversación del panel sí (`.ai-chat-log` en `ai.css`):
  una pregunta, una respuesta o una fórmula se copian con el mouse o con el
  dedo. Sólo ahí: la barra del panel sigue arrastrándolo.
- **El panel minimizado se arrastra.** En el teléfono, su barra quedaba sobre
  los botones de abajo de la app. Con el dedo o el mouse se lleva a otro
  lugar (unos píxeles siguen siendo un toque, que lo abre), dentro de la
  pantalla, y se recuerda (`omv-ai-chat-minimized`).
- **Sin precios en una clave gratis.** El panel mostraba el costo estimado
  con la tarifa paga aunque la clave fuera gratis, y confundía. La app no
  puede saber si una clave de Gemini o de Groq tiene facturación, así que lo
  dice el usuario: la casilla "Mi clave es de la capa gratis" (`freeTier` en
  el proveedor, `freeTiers` en los ajustes), desmarcada salvo que la marque,
  oculta los precios en la configuración y en cada respuesta, y el total dice
  "capa gratis, sin costo". En el teléfono, el texto del campo de escribir
  no nombra Mayús+Enter (no hay esa tecla) y cabe en dos líneas.
- **Conservar el trabajo del usuario.** En la primera prueba con un modelo
  real (el ejemplo del péndulo, "mostrá el espectro de omega"), el modelo
  reinició el layout —cerrando los cuatro gráficos del ejemplo— para empezar
  de cero, y antes usó el id de un gráfico que el ejemplo ya había
  reemplazado. Desde entonces las instrucciones (las del panel,
  `CHAT_SYSTEM_PROMPT`, y las del servidor MCP) le piden mostrar lo nuevo en
  un gráfico que está en pantalla o en uno abierto al lado (`create_plot`), y
  vaciar, cerrar o reiniciar sólo cuando el usuario lo pide; las
  descripciones de `set_layout` `reset` y de `create_plot` `grid` dicen lo
  mismo. `open_file` contesta también los gráficos que quedan en pantalla,
  con sus ids, como `get_state`.
- **La conversación no se pierde sin preguntar.** La vista de ajustes (⚙)
  tiene **Volver al chat**, que vuelve sin guardar. Cambiar las herramientas
  ofrecidas sigue la misma conversación desde el mensaje siguiente (el pedido
  ofrece además las herramientas que ya llamó, para que su historial nombre
  sólo herramientas definidas). Sólo otro proveedor —que no puede leer el
  historial—, otra dirección del mismo (dos servicios "Otro", dos servidores
  locales: el nuevo no debe recibir lo que se habló con el anterior) y ＋
  empiezan una nueva, y las tres cosas preguntan antes. Se pregunta antes de
  guardar nada: Cancelar deja la conversación, su dirección y su clave como
  estaban (la clave de otra dirección reemplazaría la de "Otro").
- **Minimizar y recargar.** – reduce el panel a su barra de título en la
  esquina inferior derecha (la conversación y un turno en curso siguen; un
  clic en la barra o ✦ lo devuelven donde estaba; `set_layout`
  `assistant_panel.minimized`, y `get_state` lo dice). La conversación —su
  historial y lo que muestra el panel— se guarda en `sessionStorage` al final
  de cada turno: sobrevive a una recarga de la página (el panel lo dice, y
  que los archivos pueden haber cambiado) y se va con la pestaña. Nunca la
  clave. Si no entra (imágenes de gráficos), sólo una recarga la pierde.
- **Acoplado.** ◨ en la barra de título lo acopla a la derecha de los
  gráficos: pasa a ser una columna de la fila principal (`.main-container`)
  y los gráficos se achican para dejarle lugar, así nada queda debajo del
  panel (flotante tapaba parte del gráfico y del panel de su análisis). Se
  ensancha arrastrando su borde izquierdo; los gráficos conservan al menos
  360 px. ❐ lo vuelve a hacer flotar. Minimizado o cerrado, los gráficos
  recuperan el ancho. La elección y el ancho se recuerdan
  (`omv-ai-chat-dock`). En un teléfono es la hoja de siempre, sin el botón.
  `set_layout` `assistant_panel.docked` (y `width_px`), y `get_state` lo dice.
  Vacío y flotante en una pantalla de escritorio, el chat dice que ◨ lo
  acopla (las pruebas de usabilidad: tapaba el panel del análisis o la figura
  de Python y nadie encontraba el botón). `scripts/e2e-ai-chat-dock.mjs`.
- **Ids en las respuestas.** Un modelo chico escribe el id de un plot
  (`p_` y siete letras) aunque se le diga que no: el panel lo muestra como la
  app nombra ese plot en sus diálogos ("plot 2", su lugar en el layout). Sólo
  lo que se ve; la conversación guarda el texto del modelo.
- **Precios.** Los de Anthropic vienen con la app (su lista del 3 de
  noviembre de 2026). De OpenAI y Google, sólo los de los modelos que el
  panel sugiere (`gpt-6-luna`, `gemini-2.5-flash-lite`,
  `gemini-3.5-flash-lite`): sus páginas no se pudieron leer desde donde se
  hizo esto, y se tomaron el 20 de diciembre de 2026 de la tabla de precios
  de LiteLLM, que cita esas páginas. Para los demás modelos de esos
  proveedores la lista se le pide al proveedor (`GET /v1/models`,
  `GET /v1beta/models`) y el usuario puede escribir el precio del modelo que
  usa; sin él, el panel muestra los tokens y no un costo. Los precios propios
  de "Otro" son los de su dirección (`priceScope`): dos servicios pueden
  llamar igual a un modelo y cobrarlo distinto. Los guardados antes, sin
  dirección, no se usan.
- **Uso no informado.** Una respuesta sin sus cuentas (sin `usage`, o sin la
  de entrada o la de salida) no cuenta como cero: el adaptador la marca
  (`usage.unreported`), el panel dice que el servicio no las informó y no
  estima costo, y el total de la conversación dice "al menos" esos tokens y
  ningún costo. Un cero informado es un cero. Gemini omite una cuenta que
  vale cero, así que le basta la del prompt.
- `src/ai/chat-loop.js`: el turno. Cada llamada recibe una respuesta, corra o
  no (Stop, una respuesta cortada por largo, argumentos que no son JSON), así
  la historia siempre está completa y el siguiente mensaje sigue la
  conversación. Un tope de 25 pedidos por turno (`MAX_STEPS`) termina el
  turno con los resultados guardados; el panel lo dice y "seguir" continúa.
- `src/ai/chat-transport.js`: en la web, la llamada sale de la página con la
  clave del usuario; en desktop la hace el proceso principal
  (`omv:ai-chat-request`), que revisa el pedido (`checkProviderRequest`:
  host fijo del proveedor, rutas y cabeceras permitidas, ninguna con clave),
  le pone la clave y lo manda. La clave la guarda `electron/ai-keys.cjs`: en
  memoria, o cifrada con `safeStorage` si el usuario pide recordarla (y
  nunca con el respaldo `basic_text` de Linux sin llavero); la página sólo
  sabe si hay una. `docs/desktop-security.md`, "AI assistants (chat panel)",
  documenta el cambio de frontera.
- Pruebas: `test:ai-chat` (adaptadores con respuestas en el formato de cada
  proveedor, el bucle con un proveedor guionado, Stop, el tope, los costos, el
  transporte y el almacén de claves con un `safeStorage` falso).

**La etapa 3, segunda parte (3b): el panel.** ☰ → "Asistente (chat)", en la
web y en desktop (no en la demo):

- Un panel flotante (`src/app/methods/ai-chat-methods.js`) que se arrastra
  por su título y se agranda desde la esquina. Dos vistas: la de ajustes
  (proveedor, modelo, clave, recordarla, precios propios, qué puede ver) y la
  conversación. La de ajustes abre con el texto de privacidad: qué se manda,
  a quién y a costo de quién, y que nada sale antes de "Enviar". El nivel de
  privacidad es el mismo `omv-ai-privacy` del MCP.
- La clave: en desktop va al proceso principal y la página sólo ve "guardada"
  o "para esta sesión"; en la web queda en la memoria de la página, y en
  `localStorage` sólo si el usuario marca "Recordarla en este navegador" (con
  la advertencia de que queda sin cifrar, legible para quien use ese perfil del
  navegador). "Olvidarla"
  la borra de los dos lados.
- Cada respuesta dice los tokens (y cuántos vinieron de la caché) y, con un
  precio conocido, el costo estimado; la barra de abajo suma la conversación.
  Cada llamada a un comando es una línea plegable con lo que mandó el modelo
  y lo que volvió; las confirmaciones son las de siempre, con el nombre
  "Asistente (proveedor)". El registro de actividad (📋) abre el mismo
  registro que el diálogo de asistentes (`openAiActivityLog`).
- Enter manda, Mayús+Enter es un salto de línea, Esc detiene el turno o
  cierra el panel. Al llegar al tope de pasos, el panel lo dice y ofrece
  "Seguir". "Nueva conversación" descarta la historia (y un turno en curso).
- Prueba: `e2e:ai-chat`, con el proveedor simulado por `page.route`: un turno
  con `get_state` y `add_signal`, el costo, una confirmación rechazada que le
  llega al modelo como error, Stop, una clave rechazada, la lista de
  modelos, recordar y olvidar la clave, el precio propio, y en desktop que la
  clave va al proceso principal y los pedidos no la llevan.

**La etapa 4: un modelo local.** Un proveedor más en el panel, "Modelo local
(Ollama, llama.cpp)", como propone 9.3:

- Adaptador `local` en `providers.js`: el formato Chat Completions de OpenAI
  (`/v1/chat/completions`, `/v1/models`), que hablan Ollama, `llama-server`,
  LM Studio y vLLM. Los argumentos de una llamada llegan como texto JSON
  (Ollama) o como objeto, y se aceptan los dos; una llamada sin id recibe
  `call_n`. Las imágenes no se mandan (la mayoría de los modelos locales no
  las leen y el servidor rechaza el pedido): el resultado dice
  `images_not_sent`.
- La dirección es del usuario (por defecto la de Ollama,
  `http://127.0.0.1:11434`; la de `llama-server` es la que imprime al
  arrancar), pero **sólo una de esta computadora**: `localBase` acepta
  `127.0.0.1`, `localhost` y `[::1]`, sin usuario, consulta ni otra ruta que
  `/` o `/v1`. Lo revisa la página y, en desktop, de nuevo el proceso
  principal, que hace el pedido (el filtro de red del renderer sigue igual).
  Sin clave y sin costo: el panel muestra sólo tokens.
- En la web, una página servida desde otro origen necesita que Ollama se
  inicie con `OLLAMA_ORIGINS` igual a ese origen, y el navegador puede pedir
  permiso para llegar a la red local; el panel lo dice con el origen de la
  página, y un servidor que no contesta se explica en esas palabras.
- **Herramientas**: un selector "Todas (N)" / "Todas, bajo demanda" /
  "Unas pocas, para modelos chicos (5)" (`FEW_TOOLS`), por proveedor; el
  modelo local empieza con las pocas, Groq bajo demanda (ver "El catálogo
  compacto y bajo demanda"). Cambiarlo sigue la misma conversación con las otras herramientas
  (y una que el modelo ya usó se le sigue ofreciendo). El bucle no corre una
  herramienta que no se ofreció: le devuelve `unknown_tool` con la lista de
  las que hay. No se hicieron esquemas "más estrictos": el validador ya
  rechaza lo que no cumple el esquema, con un mensaje que el modelo puede
  corregir.
- **Las pocas, cortas** (`compactTools`, `briefDescriptions`): el modelo
  chico lee de cada una una descripción breve escrita para él (`brief` en el
  catálogo) y el esquema compacto (tipos, nombres, enums, `required` y las
  descripciones del primer nivel, cortadas en una oración; sin cotas ni
  valores por defecto). Las cinco pasan de unos 20.000 caracteres a menos de
  10.000 (de ~6.000 a ~2.500 tokens), lo que importa con el contexto de 4096
  tokens que Ollama usa por defecto. La app sigue validando cada llamada
  contra el esquema entero, y su error dice qué estaba mal.
- **La respuesta mientras llega**: al servidor local se le pide en streaming
  (`stream: true`, `stream_options.include_usage`); `createChatStreamReader`
  arma los eventos en la misma respuesta JSON que sin streaming (y lee JSON
  llano si el servidor no hace streaming). En la web lo lee la página; en
  desktop el proceso principal, que le pasa el progreso a la página
  (`omv:ai-chat-progress`). El panel muestra el texto a medida que llega,
  "Pensando… (N caracteres)" mientras el modelo razona (`reasoning`,
  `reasoning_content` o un bloque `<think>`, que no queda en la respuesta),
  "Escribiendo una llamada a …" y el tiempo del turno (m:ss). Un modelo en
  una CPU tarda minutos: así se ve que trabaja.
- **Un contexto más chico que la conversación** (`promptLooksCut`): si el
  servidor dice haber leído menos de 0,7 × (caracteres enviados / 4) tokens,
  cortó el comienzo; el panel lo dice una vez por conversación, con lo leído,
  lo enviado y cómo darle más contexto (`OLLAMA_CONTEXT_LENGTH=16384`,
  `llama-server -c 16384`).
- Pruebas: `test:ai-chat` (la dirección local, el adaptador, el envío sin
  clave y sólo a esta computadora, el subconjunto) y `e2e:ai-chat` (el panel
  con un servidor local simulado: privacidad, dirección rechazada, lista de
  modelos, un turno con las cinco herramientas cortas y una respuesta en
  streaming, el aviso de contexto chico una sola vez, sin costo, servidor
  caído; en desktop la dirección va al proceso principal). `test:ai-chat`
  arma respuestas en streaming cortadas en cualquier lugar (al estilo de
  OpenAI y de Ollama), las lee de un `ReadableStream` y prueba el aviso.

**La etapa 5a: el layout y los tamaños.** Lo que una persona hace arrastrando
bordes y con los botones ▶ ◀ ▼ ▲ y "Restablecer layout":

- `create_plot` abre un plot en los cuatro lados (`splitPanel` con `before`
  para ◀ y ▲).
- `set_layout` con `plots: [{plot, width, height, height_px}]`: `width` y
  `height` son la parte (0,1–0,9, lo que permite un arrastre) del split más
  cercano de esa dirección que contiene el plot, compartida con lo que está de
  su lado (`setPanelShare` en `layout-manager.js`); si no hay tal split, el
  plot ya ocupa todo ese ancho o alto y la respuesta lo dice en `notes`. En el
  área con scroll, una altura es `height_px` (≥ 260, `setPanelScrollHeight`).
  También `scrollable`, `sidebar` (visible, 200–600 px), `top_bar`,
  `python_panel` (abierto, alto, normal/minimizado/maximizado, editor,
  columnas o apilado y sus partes: `_pythonSetDock`, que guarda lo mismo que
  un arrastre) y `assistant_panel` (abierto, acoplado y su ancho, o posición y tamaño:
  `_aiChatSetGeometry`). `reset` vuelve a un plot vacío y pregunta antes si
  algún plot tiene señales. Cada parte pasa por el código de su control; lo
  que no se puede aplicar va en `notes`, no falla el comando.
- `get_state` con `detail: "full"` agrega `layout`: la ventana, el área de
  plots, el tamaño en px de cada plot (su lugar en el split, lo que un
  arrastre mide), los splits (`side_by_side`/`stacked`, la parte del primero
  y qué plots hay de cada lado), la barra lateral, la barra superior y los dos
  paneles. `set_layout` devuelve lo mismo después del cambio.
- Prueba: `e2e:ai-layout`, en la app real: los cuatro lados, las partes y los
  tamaños medidos, los avisos, el área con scroll en px, la barra lateral y la
  superior, el panel de Python y el Asistente, `reset` con No y con Sí.

**La etapa 5b: las opciones y las pestañas.**

- `set_app_options`: el tema, el idioma, la pantalla completa, los
  interruptores de Opciones de la barra lateral (ejes de tiempo enlazados,
  hover por proximidad, parámetros que difieren entre archivos, hover
  sincronizado y la esquina de su cuadro, zoom con la rueda, rueda en los
  deslizadores), la leyenda (superpuesta en una esquina, arriba, a la derecha
  u oculta; unidades) y los Ajustes de pantalla (puntos por plot de tiempo y
  por trayectoria, refresco del pan/zoom, separadores decimal y de miles,
  límites de tamaño por formato, memoria y lugar de los resultados lazy,
  umbral del formato compacto; `reset`). Un interruptor se pone y se dispara
  su `change`, una esquina se presiona: corre el manejador del control y el
  control muestra lo puesto. Los Ajustes de pantalla pasan por
  `_setDisplaySettings` (`ui-methods.js`), que ahora usa también el diálogo.
  Los cambios van de a uno, cada uno cuando los plots que redibujó están
  dibujados: Plotly pierde un plot que se redibuja mientras se dibuja. Por lo
  mismo, cuando la puntuación nueva redibuja todos los paneles, los puntos
  por plot sólo se anotan (el botón Restablecer del diálogo los redibujaba y
  enseguida reconstruía los paneles: errores de Plotly en la consola). Un
  navegador concede la pantalla completa sólo a un clic o una tecla del
  usuario: la respuesta lo dice en `notes`.
- `set_tab`: `switch`, `add`, `duplicate`, `close` (pregunta si la pestaña
  muestra señales), `close_all` (pregunta siempre; los archivos quedan
  abiertos), `rename`, `move`, por número desde 1. `get_state` lista las
  pestañas cuando hay más de una, y siempre con `detail: "full"`, que suma
  `options`.
- Prueba: `e2e:ai-options`: cada opción y lo que muestran sus controles y el
  diálogo, separadores iguales rechazados, `reset`, la pantalla completa, y
  las pestañas de punta a punta con sus preguntas.

**La etapa 5c: las señales de un plot y su vista.**

- `set_trace`: lo que hace el menú de una señal en la leyenda. En una serie
  de tiempo la señal va por nombre; en un 2D, 2D+t o 3D, el par por su número
  en la leyenda (`get_state` ahora numera los pares, `pair`). `visible`
  oculta (queda en la leyenda) o muestra, `only` deja sólo esa, `color`
  (#rrggbb; una banda de estados no tiene color propio: lo dice en `note`),
  `axis` (y2 prende el eje derecho; en un plot apilado no hay y2), `line`
  (lineal o escalones) y `move` (arriba, abajo, primera, última: el orden de
  la leyenda y del dibujo).
- `set_plot_options` según el tipo de plot. En el tiempo suma `line_shape`
  (auto: escalones para una señal de escalones) y `apply_to_all`, que da a
  todos los plots de tiempo, también de las otras pestañas, las marcas y la
  forma puestas, como Mayús+clic. En 2D, 2D+t y 3D: `display` (líneas,
  puntos, ambos), `marker_size`, `marker_opacity`; en 2D también 1:1 y log x/y
  (1:1 se apaga con un solo eje log, como en el menú); en 2D+t y 3D la
  proyección; en una animación, 1:1 o la proyección. Una opción que no es del
  tipo se rechaza con la lista de las suyas.
- `set_view`: autoescala, Ajustar X / Ajustar Y (por el mismo
  `_runWithEagerDetailLoading` que los botones), los rangos y e y2 de una
  serie (no apilada) y x e y de un 2D, en las unidades del eje, también log
  (`_setPlotAxisRange`, nuevo en `plot-manager.js`: pasa por `_onRelayout`
  como un arrastre y Ctrl+Z vuelve), la cámara de un 2D+t o 3D (inicio,
  arriba, frente, lado) y giros de un cuarto de vuelta. El rango x de una
  serie sigue siendo de `set_x_range`.
- `set_cursors` suma `jump` (los botones del cuadro: máximo, mínimo, cruce
  por cero, muestra siguiente o anterior) y `secant`; `get_cursors` dice si la
  secante está.
- `compare_across_files`: el botón ⧉.
- `get_state` marca oculta una señal que la leyenda ocultó (antes sólo la que
  la app ocultaba) y, con `detail: "full"`, da el color elegido y la línea de
  cada señal, y las opciones de cada plot según su tipo.
- Las estadísticas Σ de un plot las da `describe_signal` con `stats` (todas
  las filas, también en lazy): el asistente las lee; no hace falta abrir el
  cuadro.
- Prueba: `e2e:ai-plot-view`: cada cambio de `set_trace` en la serie y en un
  par, las opciones por tipo y las rechazadas, `apply_to_all` en dos plots,
  los rangos, Ajustar Y y la autoescala, saltos de cursor y secante, comparar
  con un segundo archivo, y la cámara y un giro en 3D.

**La etapa 5d: la vista de cada análisis (y, de 5f, el tablero y la animación).**

- `set_analysis_view`: lo que hacen la barra de un análisis, su divisor y su
  cajón. `layout` (apilado o lado a lado), `time_series` (plegar la serie de
  tiempo), `options_panel`, `residuals` (ajuste de curvas), `table`
  (tendencia), `split` (la parte del análisis, de 0,2 al máximo que permite
  el divisor de ese análisis: `_setAnalysisSplit`, nuevo en
  `analysis-fit-methods.js`), `active` (el ajuste, segmento o par del cajón;
  0 = ninguno en una tendencia), `reset`, `update` (el Actualizar de un
  archivo en vivo), `fit_pane` y `pane_x_range`/`pane_y_range` (el panel del
  análisis; `_setPlotAxisRange` acepta ahora otro div), `swap_pair`
  (correlación), `zoom_active` y `band_sigma` (tendencia) y, en una FFT,
  `fft`: eje de frecuencia log, la unidad de período y los límites de
  frecuencia y amplitud (o `auto`). Un ajuste que no es del análisis se
  rechaza diciendo de cuál es. La respuesta dice cómo quedó todo.
- `set_trace` sobre un análisis: su leyenda (mostrar, ocultar, sólo esta;
  un par de la correlación por su número). El color y lo demás son de la
  serie de tiempo.
- `remove_signal` quita un par por su número (`pair`) de un 2D o una
  correlación, y una tarjeta de un tablero.
- `save_fit_as_signal`: el botón que guarda el ajuste activo (o su residuo)
  como una señal con fórmula; responde su nombre y su fórmula.
- `export` sin otra pregunta que la suya: `csv_table` elige la tabla del CSV
  de un ajuste de curvas o del ajuste 2D (resumen, curva, puntos mostrados),
  que el botón pregunta en un diálogo; `wav` escribe el sonido de una señal
  que la franja de audio puede tocar (mono o estéreo, PCM 16 o float 32, el
  rango que toca la franja). Un ajuste 2D desactualizado se rechaza: primero
  `update`.
- `set_animation` y `set_dashboard` (de 5f): reproducir, la velocidad, un
  instante y las casillas de la barra de una animación; tamaño, instante,
  tarjetas y separadores de un tablero. `add_signal` da a una animación sus
  2 o 3 variables de estado; `get_analysis_result` lee los valores de las
  tarjetas y el estado de la animación en su cuadro.
  La derivada de cada variable de estado (`derivatives` de `set_animation`,
  como el botón de la barra): `auto` —la señal `der(x)`, si no la señal del
  archivo cuyos valores son su derivada, si no la calculada—, otra señal,
  la calculada o ninguna. Las respuestas, y `get_state` (`state` del plot),
  dicen para cada variable `derivative` y `derivative_from` (`file`, `match`,
  `computed`, `signal`, `none`), y `derivative_chosen` si fue elegida.
  En un archivo en modo de ahorro la animación reproduce filas leídas del
  archivo: la respuesta trae `rows` —`source` `file` con `step` (1: todas las
  filas; n: una de cada n), `frames` y `file_rows`, o `overview` con una `note`
  que dice por qué (leyendo, cancelado, filas sin orden de tiempo)— y
  `get_state` trae `state_rows`. `read_file: true` vuelve a leer el archivo
  después de un Cancelar, como el botón «Leer el archivo» de la barra.
- Prueba: `e2e:ai-analysis-view` (FFT, ajuste de curvas, tendencia,
  correlación, CSV por tabla, WAV mono y estéreo) y `e2e:ai-dashboard-anim`.

**La etapa 5e: archivos y variables.**

- `set_file_transform` suma lo que faltaba del panel de transformación:
  `time_source` (el tiempo del archivo o un índice de filas; cambiarlo borra
  recorte y desplazamiento, como el panel), `clock` (24 h o AM/PM en un
  calendario), `numeric_display` (un eje de segundos como segundos, duración
  o calendario desde `origin`), `index_step` (el paso de un índice: la lista
  del panel o `custom` con `custom_step`) y `show_as` (duración, segundos o
  calendario desde `origin`). Un ajuste del otro origen junto con un cambio
  de origen se rechaza antes de cambiar nada.
- `set_file`: archivo activo; el modo del botón Recargar; recargar (o como
  versión nueva); otra hoja del libro Excel; Δt y factor de las marcas de
  huecos; el índice o el Δt del eje de tiempo como señal; y la actualización
  en vivo (sólo escritorio: encenderla, su ruta si la app no la sabe, el
  intervalo) con lo que hacen los plots mientras llegan filas (x, ventana
  deslizante, y, 2D).
- `set_variable`: unidad, signo invertido, renombrar una señal hecha en la
  app (las de un archivo guardan su nombre), editar la fórmula de una señal
  de fórmula (por el mismo ✎ del editor, así lo construido sobre ella se
  recalcula) y transponer una matriz de MATLAB.
- `set_app_options` suma `variable_list`: los botones sobre la lista de
  variables (descripciones, conteos de puntos, sólo numéricas, orden
  alfabético, el filtro, expandir o plegar todo).
- `open_file` con `workspace` abre una vista (.json) o un proyecto (.zip)
  guardados, por su ruta (escritorio; la pregunta dice que reemplaza lo que
  hay en pantalla). `convert_to_parquet` convierte un archivo por su ruta
  (escritorio; pregunta siempre, porque escribe en disco).
- **Los avisos de la app vuelven en la respuesta.** Mientras corre un
  comando, un `Modal.alert` (un aviso con un único botón: "no hay filas
  nuevas", "falló la lectura") no abre un diálogo que espera un clic: su
  título y su texto van en `app_notices` de la respuesta, y el asistente se
  los dice al usuario. Quien maneja la app por voz no queda frente a un
  cuadro que no puede cerrar. Las preguntas (`Modal.confirm`,
  `Modal.choice`) se siguen mostrando: son del usuario, y el asistente nunca
  las contesta.
- Prueba: `e2e:ai-file-variables` (unidad, signo y fórmula en memoria y en
  lazy con los mismos números; cada control del eje de tiempo; `set_file`;
  `variable_list`; un aviso capturado y otro, fuera de un comando, mostrado).

**La etapa 5f, primera parte: audio, el panel de Python y crear un dataset.**

- `set_audio`: la franja de audio de un plot, por sus propios controles
  (el mismo `change`, `input` o clic que el usuario): la abre cualquier
  pedido, y `open: false` la cierra; `action` play, pause o stop; `signal`;
  `time` (un instante en los segundos de la señal); `loop`; `remove_dc`;
  `volume` (que quita el silencio, como el deslizador); `muted`; y en una
  serie de tiempo `window` (todo o la ventana visible). En un archivo en
  modo ahorro de memoria, play espera a que el rango se lea del archivo
  (todas sus muestras). La respuesta dice qué señales suenan o por qué no, el
  rango, el instante y la nota de la franja. En el escritorio (Electron) el
  sonido arranca sin un clic; en el navegador, la página ya tuvo uno (el de
  Enviar en el chat).
- `python_panel`: lo que hacen los botones y las pestañas del panel, sobre
  los scripts del usuario (`run_python` corre código nuevo). Escribir en una
  pestaña pregunta cada vez (y Ctrl+Z lo deshace); Restart y borrar
  variables preguntan; cerrar una pestaña con cambios sin guardar pregunta
  como su ×. Leer, escribir o correr piden antes el permiso de Python de la
  conexión, como `run_python`. `run` responde lo mismo que `run_python` (la
  parte común es `collectRun`).
- `create_dataset`: la página Crear datos sin la página: el eje (segundos,
  duración o calendario; paso o frecuencia; duración; inicio), señales por
  fórmula de t (una puede leer las de arriba) y los escenarios de energía
  con sus valores (uno equivocado se responde con la lista). Va por
  `_createSharedDataset`, el mismo camino que Crear y que un enlace
  compartido: el worker para un dataset grande, cancelable. Un nombre
  repetido, una fórmula mala o un dataset más grande que el límite de la
  página se rechazan antes de hacer nada.
  Una señal es una **forma** de la página o una fórmula (`shape` y `values`,
  o `formula`): seno, tonos, cuadrada, triangular, diente de sierra, escalón,
  rampa, chirp, SPWM, ruido, caminata (`DATASET_SHAPES`, la misma lista que
  las tarjetas). La tarjeta escribe la fórmula (`signalFormula`) y el dataset
  la recuerda (`recipe.cards`), así que el lápiz de su fila abre la señal en
  sus controles, como si el usuario la hubiera hecho en la página. Un ritmo
  se da como `{"frequency_hz"}` o `{"period_s"}` y se guarda en la unidad
  que mejor se lee (100 kHz); un tiempo, en segundos. Un valor equivocado se
  responde con la lista de controles y sus valores por defecto. La
  respuesta trae la fórmula que escribió cada forma y, en `notes`, lo que la
  página avisaría (pocas muestras por período de conmutación,
  sobremodulación, aliasing). `stairs` dibuja la señal en escalones. Surgió
  de una prueba con Gemini que, sin la tarjeta Sine PWM a la vista, armó la
  SPWM con tres fórmulas.
- `set_analysis_view` suma `pie_split`: la parte de las barras de una
  integral junto a su torta (`_setIntegralPieSplit`, que usa también el
  divisor).
- `get_state` dice de cada plot si su franja de audio está abierta y si
  suena.
- Prueba: `e2e:ai-extras` (audio en memoria y en lazy con el buffer de todas
  las muestras de la ventana, una señal que no puede sonar, dos datasets y
  los rechazos, la torta, y el panel de Python con sus preguntas).

**La etapa 5f, segunda parte: el mapa de un archivo de grilla.**

- `get_state` marca un archivo de grilla (`gridded`): si su mapa está
  abierto y sus lugares (P1, R1…).
- `set_map`: lo que hacen los controles del mapa, con los mismos eventos
  que un clic (el menú de variable, el de nivel, el deslizador de tiempo,
  salto, velocidad, paleta, los límites de la escala): lo abre cualquier
  pedido (en su pestaña) y `open: false` lo cierra. El tiempo por número de
  paso, por fecha (el paso más cercano) o un salto; la escala a mano o
  ajustada (una muestra, todos los pasos, el paso, lo visible, o siguiendo
  cada paso); el zoom como lo deja la rueda (`_griddedZoomTo` mueve los
  ejes y el mapa hace lo suyo). El inspector se fija en una celda y lee su
  valor; `copy_inspector` copia la lectura. Las extracciones esperan la
  lectura del archivo (el worker del mapa, cancelable: Cancelar del cliente
  pulsa el Cancelar del mapa) y responden el lugar y sus señales.
- Con el mapa a la vista, los gráficos de su pestaña quedan tapados.
  `add_signal`, `create_plot` y `plot_python_variable` pasan antes a la
  pestaña de gráficos vista por última vez (o a una nueva), como cuando el
  usuario elige otro archivo, y la respuesta (`note`) dice a cuál; si el mapa
  está sobre los gráficos de la misma pestaña (un teléfono), se cierra.
  `plot` abre las marcadas en una pestaña nueva, como su botón.
- `remove_map_places` (pregunta siempre) quita lugares o series, como la ✕
  de la lista; `export_map` (pregunta siempre) guarda el mapa o las series
  con la respuesta del diálogo de exportar dada, sin el diálogo.
- Prueba: `e2e:ai-map` (sobre el ERA5 de prueba: cada control y lo que
  muestra después, el inspector y el portapapeles, un punto en todos los
  niveles, uno bilineal, una región, otra variable en P1 con los valores de
  la fórmula del archivo, graficar, exportar, quitar con su pregunta, y los
  rechazos).

**La etapa 5g: todo por voz.**

El dueño pidió imaginar a quien no puede usar teclado ni mouse y maneja la app
hablándole a una IA, que la maneja por MCP: tiene que poder hacer todo, salvo
quizás buscar un archivo en las carpetas. Se revisó cada botón, menú y diálogo
(una búsqueda por todo `src/`) contra el catálogo. Lo que faltaba:

- `set_view` con `legend`: el botoncito en la esquina de una leyenda
  superpuesta (`legend-toggle.js`), en cada panel del plot.
- `copy_to_clipboard`: los botones de copiar de los cursores y de los
  resultados (ajuste de curvas, tendencia, ajuste 2D, integral, histograma,
  perfil temporal). El texto va al portapapeles de la computadora, no al
  modelo (los valores ya los dan `get_cursors` y `get_analysis_result`); la
  respuesta dice si se copió, por la marca que pone el botón.
- `show_help`: la Ayuda en un tema, con el texto del tema en la respuesta para
  que la IA lo lea en voz alta; la guía animada en una demo; los formatos
  (un aviso que se muestra, no se devuelve como `app_notices`); el formulario
  de comentarios (lo escribe y lo manda el usuario: nada se envía por
  comando); `close`.
- `set_app_options`: `window_zoom` (los botones − 100 % + del menú, sólo
  desktop: en el navegador lo hace su propio zoom, y la respuesta lo dice),
  `phone_layout` (de vuelta al layout de escritorio, como lo pide la pantalla;
  en una pantalla chica se fuerza y se avisa) y `clear_kept_results`.
- `save_view` con `kind: "file"`: una copia en CSV de un archivo hecho en la
  app (un dataset de `create_dataset` o de una herramienta), como el botón de
  guardar de su fila, a Descargas: un comando no tiene el clic que el
  navegador pide para abrir el diálogo de guardar. Pregunta siempre.
- `run_data_tool`: `edit` (calcular de nuevo una señal hecha por una
  herramienta, en su lugar, como su ✎; el mismo `_updateDataToolVariable`), y
  en el filtro `init: "past"` con `past {x, y}`, `anchors {da, db}` y
  `restart_gap`.
  Una señal 0/1 (booleana: un `step()` de fórmula, un PWM hecho a mano)
  entra en las herramientas como cualquier número cuando el archivo está en
  memoria: el panel la ofrece como fuente, así que el ✎ de un filtro que el
  asistente hizo sobre ella abre con su fuente y su nombre (antes mostraba
  "No numeric variables" y un nombre vacío: el comando corría sobre una
  fuente que el panel no ofrecía, y la edición quedaba sin nada que
  actualizar). En modo lazy también, desde que el motor las lee como
  números (`docs/any-size-files.md`, "las señales 0/1 en lazy"). Un argumento que un `not` del esquema excluye
  se nombra en el error (`has "file", which does not apply here: leave it
  out`): Gemini repitió dos veces `file` junto a `signal` con el mensaje
  anterior, que no decía cuál sobraba.
- `export` de CSV de una serie temporal de varios archivos en un eje:
  `csv_boundary` y `csv_source_column`, las opciones del diálogo.
- `open_file`: la descripción decía que un ejemplo no pregunta; uno de
  proyecto reemplaza el espacio de trabajo y la app pregunta.

Lo que sigue necesitando un clic, a propósito:

- **Las confirmaciones de la sección 7.** La IA nunca se confirma a sí misma.
  Quien no usa las manos las cliquea con el control por voz del sistema
  (Acceso por voz en Windows, Control por voz en macOS: «clic en Guardarlo»).
  La Ayuda lo dice, en «Todo por voz».
- **Los diálogos que la app abre mientras trabaja un comando**: elegir hoja
  de Excel o arreglos de un .mat, el aviso de un archivo muy grande, recargar
  un archivo que hay que elegir de nuevo, Live update (elige el archivo), los
  formularios de convertir a Parquet, reutilizar o regenerar un eje de tiempo,
  comprimir el layout, trasponer. Son diálogos de la app, con botones
  nombrados: el control por voz los cliquea igual. Los avisos que sólo
  informan (`Modal.alert`) vuelven al modelo en `app_notices`.
- **Buscar un archivo en las carpetas**: el selector del sistema. En
  desktop `open_file` abre por ruta; en web, `create_dataset` crea datos.

Huecos que quedan, menores, sin comando: volver a interpretar un CSV con otras
opciones de lectura, elegir a mano los arreglos de un .mat ya abierto, editar
un dataset generado y su enlace para compartir, los hallazgos del inspector
del eje de tiempo, la selección manual de atípicos con el mouse, la vista
previa de interpolar, convertir un archivo abierto desde su aviso, copiar o
descargar el modelo Modelica de un ejemplo, la versión en línea, la descarga
del ejecutable, las rutas de las carpetas de OpenModelica y Dymola. Los ajustes
de la propia IA (permitir, nivel de privacidad, pausa, claves) quedan fuera a
propósito: un asistente no se da permisos a sí mismo.

- Prueba: `e2e:ai-voice`, sin elegir ningún archivo: crea los datos con
  `create_dataset`, layout de teléfono ida y vuelta, la leyenda, copiar los
  cursores y un ajuste (y leer el portapapeles), la Ayuda en un tema (y que
  el tema de IA hable de la voz), los formatos, comentarios, la guía, guardar
  el dataset con su pregunta (No y Sí), el filtro con muestras pasadas
  (y[0] = x[0] + 0,5·y[−1]) y adelantado una muestra, y editar una media
  móvil en su lugar.

---

## 16. La primera prueba real (16 de diciembre de 2026)

El dueño probó la etapa 1 en Windows, con la app de escritorio corriendo desde
el repositorio (`npm run desktop`) y Claude Code en una terminal.

**Instalar costó más que usar.**

- `npm install` en PowerShell falla por la política de ejecución de scripts
  (`npm.ps1`); `npm.cmd install` anda. Es de Windows, no de la app, pero es lo
  primero que se encuentra quien prueba.
- El fragmento de Claude Desktop hay que mezclarlo a mano en un
  `claude_desktop_config.json` que ya tiene sus preferencias, con Claude
  cerrado para que no pise el cambio. Es el paso más frágil.
- `claude mcp add` sin `-s user` registra el servidor sólo para la carpeta
  donde se corrió (alcance `local`).
- Un Claude Code en la nube no ve el servidor: escucha en `127.0.0.1` de la
  computadora del usuario, a propósito. Hay que usar Claude Code o Claude
  Desktop en esa computadora.
- Lo que sí anduvo: el puente con el binario de Electron
  (`ELECTRON_RUN_AS_NODE`), `/mcp` con las cinco herramientas, el token y el
  servidor que se enciende solo al abrir la app.

**Al volver a probar (17 de diciembre), con la etapa 2a:**

- `npm run desktop` compiló la app **sin Python**: a `node_modules` le
  faltaba el paquete `pyodide` (una instalación que no terminó), y
  `fetch-pyodide` avisa y sigue, a propósito, para compilar sin red. El aviso
  queda arriba en la salida y no se ve; la app dice después "built without
  Python". `npm.cmd install` lo arregla.
- La pestaña Code de la app de escritorio en modo **Cloud** no puede ver el
  servidor (corre en la nube); en modo **Local** la sesión no tenía las
  herramientas, y `/mcp` ahí abre la página de conectores de la cuenta, que
  no lista los servidores de Claude Code.
- En la terminal, `/mcp` dijo "No MCP servers configured": el registro de
  alcance usuario de la primera prueba ya no estaba, sin causa conocida. Eso
  explica también lo de la sesión Local. De ahí el botón "Agregar a Claude
  Code" (sección 15), que lo vuelve a registrar en un clic.

**Usar.** `get_state` describió bien un `.mat` del péndulo (20 002 filas, 11
señales, 6 parámetros, un gráfico vacío, Python apagado) sin mandar datos;
`add_signal` y `set_analysis` con FFT anduvieron, y el modelo razonó bien
sobre la resolución en frecuencia del tramo que eligió.

**Python mostró tres huecos.**

1. **Las señales no estaban en Python** y `run_python` no podía cargarlas.
   El modelo buscó el `.mat` en el disco del usuario y lo leyó con otro
   Python instalado: lo contrario de lo que promete la app. Arreglado en el
   PR #514: `run_python` acepta `load` y carga con el código del botón
   Signals…; la descripción dice que las señales no están hasta cargarlas y
   que ese Python no lee el disco; `get_state` dice qué hay cargado.
2. **Graficó con matplotlib**, no en la app, porque no tenía cómo:
   `plot_python_variable` (PR 2a, #518).
3. **Todo quedó en la consola**: al usuario no le queda un script. De ahí la
   pestaña del asistente (6.3, PR 2a: `run_python` con `script`), que
   necesitó pestañas en el editor (#515) y el Run que muestra el valor de la
   última línea (#517).

**Lo que se aprende para lo que sigue.** El modelo usa lo que la descripción
le ofrece y, si falta algo, lo resuelve por fuera de la app: cada comando
tiene que decir qué *no* hay (los datos no están en Python, ese Python no ve
el disco) y por dónde se hace bien. Y cada PR de la etapa 2 se prueba con un
cliente real antes de darlo por cerrado, no sólo con los e2e.

**Instalar: lo que cambió en el directorio de Anthropic** (consultado el 16
de diciembre de 2026). El directorio de Claude ya no acepta servidores locales
empaquetados como extensión de escritorio (`.mcpb`): un servidor local se
publica dentro de un **plugin**. Enviar es gratis para cualquier cuenta con
plan pago, persona o empresa, con revisión automática y a veces humana; pide
un repo público con README y licencia, y anotaciones `readOnlyHint` o
`destructiveHint` en cada herramienta (el catálogo ya las tiene). Pero un
plugin con un servidor local **no carga en el chat** (tampoco en el de la app
de escritorio): sí en Claude Code y en Cowork en la computadora del usuario.
Un conector remoto sí llega al chat, pero sacaría los datos de la
computadora, y eso no se hace. Para 2b, entonces:

- el plugin (servidor y skill) es la vía publicable, para Claude Code y
  Cowork; necesita un comando fijo, así que el puente stdio se publica como
  paquete npm con versión fija (hoy vive dentro de la app, en una ruta que
  cambia en cada computadora) y encuentra `mcp.json` en la carpeta de datos
  de la app;
- el botón "Agregar a Claude Code" sigue tal cual (ahora en "Conectar una
  aplicación de IA", sección 15);
- el chat de Claude Desktop: antes de un botón, probar en la computadora del
  dueño si el chat todavía carga un servidor local de
  `claude_desktop_config.json` o de un `.mcpb` instalado a mano. Si no, el
  chat queda para la etapa 3 (el panel de chat dentro de la app). (El dueño
  pidió después el botón de todos modos: está en "Conectar una aplicación de
  IA", sección 15.)

**El chat de Claude Desktop sí carga el servidor** (probado por el dueño en
Windows, 18 de diciembre de 2026): con el botón Conectar de Claude Desktop, que
escribe la entrada en `claude_desktop_config.json`, y Claude Desktop cerrado del
todo y abierto de nuevo, el chat común tiene las herramientas y maneja la app.
Claude Code en la terminal también anduvo, con el botón de Claude Code. El chat
de Claude Desktop no depende entonces de la etapa 3.

Fuentes: [Publish to the directory](https://claude.com/docs/directory/publish),
[Plugins: platform support](https://claude.com/docs/plugins/platform-support.md),
[Plugin pre-submission checklist](https://claude.com/docs/plugins/pre-submission-checklist.md).
