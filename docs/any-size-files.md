# Archivos de cualquier tamaño: lo que se cerró y los límites que quedan

**Estado: cerrado.** Las fases 1 a 5 están implementadas, y la 6 lo está para
los resultados `.mat` de OpenModelica / Dymola y para el netCDF de series; del
`.mat` de MATLAB se decidió no hacerlo por ahora (#396). El modo lazy está
completo para CSV, Parquet, esos `.mat` y el netCDF: todas las filas, los mismos
números que en memoria. Lo que queda son **límites declarados**, no deuda. La
sección 0 es el registro: qué cerró cada tramo, cada límite con su número, y
dónde está dicho cada uno. Continúa `docs/file-size-limits.md`.
Aquel documento estudió los *límites*; este estudia lo que la pregunta de fondo
pedía en realidad: *que la herramienta lea archivos de cualquier tamaño*. Todo lo
que afirma sobre el código fue verificado en la fuente; lo que es propuesta está
marcado como tal.

---

## 0. Dónde estamos: el registro final (28 de noviembre de 2026)

Esta sección era una lista de pendientes. Ya no: el trabajo que el documento
planteaba está hecho, así que ahora dice qué quedó cerrado, qué es un **límite
declarado** —una decisión, no una deuda— y qué formatos elegimos no hacer. El
detalle de cada cosa está más abajo, en la sección que se nombra.

### Cerrado

Para **CSV, Parquet, los resultados `.mat` de OpenModelica / Dymola y el netCDF
de series**, el modo lazy está completo: todas las herramientas de datos, todos
los análisis del menú, las estadísticas del panel, las marcas (muestras,
timestamps repetidos), las exportaciones, las vistas guardadas, la escucha y
los resultados conservados en disco trabajan sobre **todas las filas del
archivo**, con los mismos números que en memoria. Ningún análisis retiene la
página más de 250 ms, y el CI lo comprueba
(`npm run e2e:analysis-responsive-lazy` y `-eager`, `docs/analysis-responsiveness.md`).

Lo que cerró cada tramo:

- el plan de cuatro pasos de noviembre de 2026: #397 (el proyecto de un archivo
  lazy es su vista), #398 (marcas en lazy), #400–#403 (análisis fuera del hilo
  principal y su chequeo), #404 (resultados `.mat` en lazy);
- **#413**: el eje de un archivo lazy sin columna de tiempo es la fila del
  archivo, así que lo que leía filas equivocadas sin avisar lee las que el rango
  nombra ("Implementado: el eje de un archivo lazy sin columna de tiempo");
- **el netCDF de series**: sus series se copian al motor por trozos y el
  archivo abre en modo de ahorro, con los mismos datos que leído entero —
  verificado fila por fila sobre ocho archivos de prueba, incluido el cruce del
  worker ("Implementado: las series de un netCDF por trozos");
- **las fórmulas construidas sobre fórmulas**: una cadena se rendía en el paso
  11 por el largo de su SQL y caía al resumen; ahora el nombre largo que se
  repite se calcula una vez como columna del FROM y la cadena llega al 62
  ("Implementado: una fórmula construida sobre otra");
- **las negativas que ya no aplicaban**: las cuatro cadenas que decían "no
  disponible en modo de ahorro" para cosas que sí funcionan, borradas con el
  código que las alcanzaba, y una prueba que falla si el selector gana una
  herramienta —o el panel un método de detrend— que no funcione en lazy
  (`scripts/test-lazy-tool-coverage.mjs`).

### Límites declarados

Esto no son pendientes: son decisiones tomadas, dichas en la interfaz o
anotadas acá. Un límite dicho es parte del producto.

| Qué | El límite | Dónde |
|---|---|---|
| **Correlación cruzada** | lee las dos columnas enteras hasta 8 M filas (128 MB) y por encima se niega diciendo que hay que remuestrear primero | "Implementado (fase 4b-4)", sección "Global" |
| **Huecos de más de 4 M muestras seguidas** | el relleno y la integral no los cruzan, y lo informan | "Implementado (fase 4b-3)" |
| **La coordenada X de un netCDF** | se lee entera, como la lee el camino en memoria, porque toda decisión sobre el eje sale de sus valores: 8 bytes por paso, unos 250 MB a 30 millones de pasos. Lo que el modo lazy levanta es el costo de las *series*, que es donde está el tamaño de un netCDF | "Implementado: las series de un netCDF por trozos" |
| **La copia de un `.mat` lazy** | ocupa disco del orden de `data_2`, y recargar copia de nuevo; un archivo corto y muy ancho ahorra poca memoria | "Implementado: resultados `.mat` en lazy" |
| **Cargar señales en Python** | Python guarda en memoria lo que recibe: una carga lleva como mucho 50 millones de números (filas × (señales + el tiempo), 400 MB). El cuadro lo dice y no deja cargar más cuando las filas se conocen; con un recorte sobre un archivo lazy avisa, y la carga se detiene al pasarlo, con un mensaje. Por debajo del límite se cargan todas las filas del archivo, las mismas que en memoria (`npm run test:lazy-python-load`, `npm run e2e:python-load`) | `docs/python-scripting-engine.md`, sección 7 |
| **Dibujar variables de Python** | Lo que se dibuja de Python vive en memoria en la app (un conjunto "Python · eje"), venga o no de un archivo lazy: un arrastre lleva como mucho 100 millones de números (filas × (variables del conjunto + el eje)). Más allá no se dibuja y la consola lo dice (`npm run e2e:python-plot` cubre el camino). Cuando el eje X es **el tiempo de un archivo abierto**, la app lo lee del archivo — todas las filas, como se ven, el mismo código en memoria y lazy, bit a bit (`npm run test:lazy-python-load`, `npm run e2e:python-plot`) — con avance y Detener; las filas de un archivo lazy con recorte se cuentan al leerlo, y el cuadro lo dice. Una señal de un archivo que forma par (2D, correlación, 3D, animación de estados) con una variable de Python se copia a ese conjunto, con todas sus filas y dentro del mismo límite. | `docs/python-scripting-engine.md`, sección 8 |
| **Una fórmula sin forma SQL** | un nombre que no resuelve —una columna de texto, el resultado de una herramienta cuya tabla se borró, un índice independiente— vive solo sobre el resumen, y la app lo avisa al crearla. El tope de 20 000 caracteres queda como red, a 62 pasos de profundidad | "Implementado: una fórmula construida sobre otra", al final |
| **La animación de estados** | reproduce las filas del archivo, leídas de él: todas hasta 200 000; con más, la primera, la última y una de cada *n*, y la barra lo dice («Se reproduce 1 de cada n filas: …») igual que la respuesta de `set_animation` (`rows.step`). La derivada de cada fila es la del archivo en esa fila, no la pendiente entre filas reproducidas. Un archivo cuyas filas no están en orden de tiempo, o una variable de estado que no es una columna del archivo, reproduce el resumen en memoria, y la barra lo dice («Resumen: …» con el motivo) | "Implementado: la animación de estados reproduce las filas del archivo" |

### Formatos que no haremos por ahora

| Formato | Qué hay hoy | Si alguna vez se hace |
|---|---|---|
| **`.mat` de MATLAB** (v5/v7 y v7.3) | se cargan enteros, hasta el límite de carga; issue **#396** | el v7.3 es HDF5 y el lector por partes ya existe (`src/gridded/hdf5-input.js`, WORKERFS); falta el v5/v7, inflando cada variable como flujo. El camino está probado dos veces y el sumidero ya aprendió lo que un formato nuevo necesita |
| **pickle, audio** | se cargan enteros (Excel entra por conversión a Parquet) | un lector por columnas por formato, como los otros dos |

### Sin medir con archivos reales

Todo lo del `.mat` lazy se midió con archivos sintéticos (288 MB, 3 000 series,
12 000 pasos: ~20 s, ~260 MB de heap). Falta probarlo con resultados reales del
dueño: con su tamaño, cantidad de variables y pasos se ajustan
`INGEST_GROUP_COLUMNS` e `INGEST_OVERVIEW_VALUES` (`src/data/columnar-ingest.js`).
Lo mismo para un netCDF de eje largo: la fixture más larga del repositorio son
96 pasos por 48 series, que forzada se lee en 96 bloques — el mismo camino que
un millón de filas en mil bloques, pero no la misma escala.

### Fuera del modo lazy

**#394**, un fallo intermitente del CI en `e2e:gridded-netcdf`: la página se
pierde mientras carga un proyecto guardado. Dos de sus tres candidatos están
descartados con evidencia (el chequeo de versión, por construcción; la
re-optimización de dependencias de Vite, por medición). El mismo mensaje en
`e2e:lazy-mat` (PR #575, una corrida de cada tres en el CI) resultó no ser una
navegación: el Chromium 141 de Playwright suelta la promesa que espera un
`page.evaluate` una vez resuelta, y una recolección de basura antes de leerla
da "Promise was collected", que Playwright informa como contexto destruido. El
helper de los e2e (`scripts/support/e2e-navigation-log.mjs`) responde ahora
esas promesas desde una tarea tranquila, y dice si la página fue de verdad
reemplazada; el paso de #394 es un `evaluate` asíncrono como ese. Y la velocidad en memoria: se arregló que la página no se congele, no
el tiempo hasta el resultado.

### Para quien retome

Las reglas están en `CLAUDE.md`: todo cambio termina en un PR fusionado a
`main` con los dos jobs de CI en verde; lo que lee valores de una señal
funciona también en lazy, con prueba de paridad; los textos van en los cinco
idiomas de `src/i18n/translations.js`. En una sesión en la nube:
`npm ci --ignore-scripts`, y siete pruebas (`test:csv`,
`test:csv-robust-duckdb`, `test:csv-to-parquet`, `test:missing-lazy`,
`test:state-band`, `test:temporal-profile-lazy`, `test:time-axis-fixtures`)
necesitan el DuckDB nativo y solo corren en el CI.

Y la regla que evita que esta lista vuelva a existir: lo nuevo nace funcionando
en lazy ("Regla: lo nuevo nace funcionando en lazy").

---

## 1. Qué significa "cualquier tamaño"

La pregunta que lo originó fue *"¿podría leer un CSV de 5 GB entero, sin
lazy?"*. La respuesta corta a esa pregunta literal está en la sección 3 y es no.
Pero la pregunta literal no es la que importa. "Leer cualquier tamaño" son tres
cosas distintas. Cuando se escribió esta sección la app cumplía una y media;
hoy cumple las tres para CSV, Parquet y los `.mat` de OpenModelica / Dymola,
con los bordes que la sección 0 lista. Lo que sigue es el planteo original —
los puntos 2 y 3 se leen como lo que faltaba, no como lo que falta:

1. **Abrir** un archivo de cualquier tamaño. Para CSV y Parquet ya es cierto: el
   camino lazy los abre sin materializarlos, y lo único que crece con el tamaño
   es el tiempo de cada consulta. Para los resultados de simulación `.mat`
   (OpenModelica / Dymola) también, desde "Implementado: resultados `.mat` en
   lazy". Para los `.mat` de MATLAB, Excel, pickle, netCDF y audio no es
   cierto, y no puede serlo por la vía eager (sección 3).
2. **Que todas las funciones trabajen sobre el archivo completo** aunque esté
   abierto en lazy. Al escribirlo, no: en lazy las herramientas de datos
   estaban deshabilitadas salvo una, la FFT tenía tope, la exportación escribía
   el resumen y el proyecto no se guardaba (sección 2, que lleva la cuenta de
   cada una). Hoy sí, con los bordes de la sección 0.
3. **Que el resultado también pueda ser de cualquier tamaño**: la derivada de
   una señal de 200 millones de muestras tiene 200 millones de muestras, y
   tiene que vivir en algún lado que no sea la RAM.

Este documento es sobre 2 y 3. La tesis: la pieza que falta no es "eager más
grande" sino **un lector de columnas por trozos**, y sobre él, una estrategia
por herramienta. El blueprint de optimización ya lo nombra
(`docs/optimization-blueprint.md`, §2.5, "unified column source"); aquí se le da
forma y se recorren los consumidores uno por uno.

---

## 2. Lo que el camino lazy hace y no hace hoy

Verificado en `src/data/duckdb-source.js`, `src/app/methods/data-tools-methods.js`,
`src/app/methods/session-methods.js` y `src/plots/methods/fft-methods.js`.

### Lo que hace

- **Abre como `VIEW`** sobre `read_csv` / `read_parquet` (`_loadIntoLegacy`).
  Nada se materializa en el heap de WASM. El resumen que ve el usuario es un
  **muestreo reservoir de 10 000 filas** (`overviewPoints`), y en VIEW mode ni
  siquiera se cuenta el total de filas para CSV — `totalRows` queda `null` a
  propósito, porque contar es un escaneo completo.
- **Consultas por ventana**: `getColumnsRange` (min/max por bucket, ~4 000
  puntos) para dibujar; `getRawColumnsRange` (filas crudas, `LIMIT maxRows`,
  **sin `ORDER BY`**: orden físico del archivo, porque ordenar millones de filas
  es lo que agota la memoria de DuckDB-WASM) para la FFT y la fase.
- **Análisis exactos empujados a SQL**, sin traer filas a JS: heatmap
  calendario, perfil temporal, trayectoria de fase,
  correlaciones por pares, intervalos faltantes, `countOutOfBounds`. Es el
  patrón que este documento extiende.
- **Una herramienta de datos**: *quitar outliers por cotas*. No como array: como
  **expresión SQL** (`_lazyDataToolDefinition` → `_duckdbDataTool`,
  `_duckdbCol`), una columna virtual que cada consulta por ventana evalúa. Cero
  memoria, exacta, y sobrevive a recargas porque es una definición.
- **Streaming real desde DuckDB**: `_interactiveQueryUnlocked` usa
  `conn.send(sql)` y obtiene un `RecordBatchReader` — DuckDB produce el
  resultado por lotes. Lo que hoy lo desaprovecha es la línea siguiente:
  `reader.readAll()` junta todos los lotes en una tabla Arrow antes de devolver.
  **La mitad del lector por trozos ya existe**; falta iterar el reader en lugar
  de vaciarlo.

### Lo que no hace, con las palabras exactas que ve el usuario

| Función | En lazy | Cadena |
|---|---|---|
| Herramientas de datos (integral, media móvil, picos, relleno, filtro, remuestreo) | ~~deshabilitadas~~ **todas resueltas**: derivada y detrend en la **3b**, integral en la **4a**, media móvil y detrend por media móvil en la **4b-1**, filtro en la **4b-2**, picos, relleno, reemplazo por interpolación e integral con *interpolar* en la **4b-3**, remuestreo, colapsar y correlación cruzada en la **4b-4** | — |
| Outliers por picos | ~~deshabilitados~~ **resueltos en la 4b-3** (IQR: calculado en la fase 3b, pero el menú no lo ofrece para ningún archivo) | — |
| Histograma | ~~rechazado en lazy~~ **exacto sobre todas las filas** (sección "Implementado: histograma exacto"); solo se rechaza una señal que existe únicamente en el resumen | `histogramLazyUnsupported` |
| Heatmap calendario | exacto en SQL desde la 3a para las columnas; las señales derivadas con SQL (derivada, media móvil, integral, fórmulas) ya entraban; **resuelto** lo que faltaba (sección "Implementado: heatmap y perfil temporal exactos"): un eje calendario generado desde una fecha de origen o un eje numérico promovido a calendario se agregan por el eje que el panel muestra, en vez de dibujarse desde el resumen o rechazarse como "aún no disponible"; solo se deja fuera, con aviso, una señal que existe únicamente en el resumen | `heatmapLazyDerivedUnsupported` |
| Perfil temporal | exacto en SQL desde la 3a; **resuelto** lo mismo que el heatmap, más *fines de semana combinados* (que la consulta lazy ignoraba) y los períodos cortados por la selección, que los dos modos cuentan ahora igual | `temporalProfileLazyDerivedUnsupported` |
| Derivadas del eje de tiempo (`index`, `delta`) | ~~calculadas sobre el overview~~ **SQL sobre el archivo desde la 4a** (el número de fila y la diferencia de filas consecutivas, `rowIndexWindow` y `timeAxisDeltaWindows`); esta fila había quedado vieja | — |
| Análisis de tendencia | **exacto sobre todas las filas de cada tramo** (sección "Implementado: análisis de tendencia exacto"): los agregados de las dos pasadas en una consulta por pasada para todos los tramos; un eje generado del número de fila se lee por trozos, con los mismos números que en memoria (#413); se rechaza, diciéndolo, solo una señal que existe únicamente en el resumen | `trendLazyOverviewOnly` |
| FFT | filas crudas hasta `_fftHardMaxNfft`, leídas por trozos con `streamColumns` (antes `getRawColumnsRange`, que congelaba la página: sección "Implementado: la FFT lazy no congela la página") | *"Selection is too large for FFT (live limit {live} NFFT; hard limit {hard})"* |
| Estadísticas del panel (Σ) | ~~calculadas sobre el resumen, sin aviso~~ **exactas sobre todas las filas** (sección "Implementado: estadísticas del panel exactas"); una señal que existe solo en el resumen se nombra debajo de la tabla, sin cifras | `statsLazyOverviewOnly` |
| Comandos de la IA (`get_state`, `describe_signal`) | los extremos del eje de un archivo recortado ~~salían del resumen~~ **se leen del archivo** (`timeExtentOver`: mínimo y máximo del tiempo dentro del recorte); las estadísticas de `describe_signal` son las del Σ, exactas; una señal que existe solo en el resumen se rechaza diciéndolo (`not_available_lazy`) | — |
| Comandos de la IA (`run_data_tool`, `create_formula`) | corre la herramienta con el mismo código que el botón Crear del panel (`_createDataToolVariable`, y para remuestreo, xcorr y colapsar `_finish…Commit`), así que en lazy lee el archivo por trozos con el ejecutor y su sumidero; una fórmula sin forma SQL cubre solo el resumen y la respuesta lo dice (`warning`); `e2e:ai-data-tools` compara las cifras del Σ de cada resultado entre los dos modos (bit a bit; el detrend lineal al redondeo, como la fila del detrend) | — |
| Comandos de la IA (`export`, `save_view`) | `export` llama a `_runExport` del diálogo de exportar: el CSV de un plot lazy trae todas las filas del archivo, no las del resumen (`e2e:ai-view` cuenta las filas y compara la última con la del archivo en memoria); `save_view` guarda la vista, y un proyecto con un archivo lazy hace lo que hace el menú | — |
| Cursores A\|B (y `get_cursors` / `set_cursors` de la IA) | ~~leían la curva como está dibujada a ese zoom; su tope era el último punto dibujado; el salto a máximo/mínimo leía filas crudas solo sin transformación~~ **leen las filas del archivo que rodean cada cursor** (`fetchSourceWindow`, 16 por lado), transformadas como las del panel (`_transformFetchedPhaseTrajectory`), e interpolan con el mismo código que en memoria: las mismas cifras bit a bit, a cualquier zoom (`src/plots/methods/cursor-lazy-methods.js`). Mientras llegan, la cifra es la de la curva dibujada y se marca ≈ (también Δy y la pendiente), con una nota; una posición nueva descarta la consulta de la anterior. El tope es la primera y la última fila del archivo (o del recorte, leídas del archivo). Los saltos (máx., mín., cero, muestra) buscan en las filas del archivo, transformadas, también con transformación. La IA espera las filas y responde `values_from: "file"`. También con la fecha mostrada como número de fila (modo filas, fila siguiente) | `test:lazy-cursors` (paridad con memoria, con y sin transformación, eje de tiempo y eje generado); `e2e:ai-view` (las mismas cifras al acercar y alejar) |
| Eje como número de fila ("Row index") de un archivo con tiempo propio | ~~las filas se ubicaban por su tiempo, en proporción entre el primero y el último: exacto solo con un paso constante; con una pausa o una ráfaga, el resumen se dibujaba miles de filas corrido, y el rango de un análisis o de un cursor nombraba otras filas del archivo, o ninguna (también con una columna numérica mostrada como índice)~~ **modo filas** (`DuckDbSource.enterRowAxis`): el archivo se lee como uno sin columna de tiempo, con su eje el número de cada fila que tiene tiempo, en el orden del archivo, como lo numera la memoria. Cada consulta (resumen, zoom, cursor, análisis) nombra filas, exactas. Al pasar a "Row index" se lee el resumen de nuevo, numerado; al volver, el del tiempo vuelve sin consulta. Al entrar, una pasada cuenta las filas con tiempo y lee el resumen (0,8 s en un CSV de 1,2 M de filas, una vez). Después cada consulta numera las filas del archivo (una ventana `ROW_NUMBER() OVER ()`, la de un archivo sin tiempo) y lee los valores solo de las filas de la ventana; la fecha no se lee si ninguna fila carece de ella. En ese CSV, un zoom tarda 185 ms (283 ms sobre el eje de tiempo) y la ventana de un cursor 309 ms (649); en un Parquet, en cambio, el zoom pierde el salto por *row groups* mientras dure el modo. Solo en ese modo: el eje de tiempo no cambia | `test:lazy-row-index` (resumen, rangos, zoom y cursores, fila por fila contra la memoria, con fecha y con número irregulares y una fila sin tiempo) |
| Exportar CSV | ~~escribe el resumen~~ **resuelto en la fase 2** para series temporales, también con varios archivos lazy y en memoria mezclados; las variables calculadas sobre el resumen siguen exportándolo, ahora con aviso | `csvExportOverviewNotice` |
| Escuchar (🔊) | ~~deshabilitado: solo el resumen está en memoria~~ **lee del archivo cada fila del rango que suena** (sección "Implementado: escuchar un archivo lazy"); la uniformidad del paso se comprueba en el rango al leerlo, no en el archivo entero, y se rechaza, diciéndolo, una señal que existe solo en el resumen | `audioRangeNotUniform`, `audioReasonLazyNoSource` |
| Exportar WAV (#92) | nació en lazy: **cada fila del rango, en dos pasadas por trozos hacia un `Blob` hecho de partes**, sin el tope del búfer de la escucha; los mismos bytes que en memoria | — |
| Marcas de muestras (Marks → Samples) | ~~no se mostraban: "not shown yet for files loaded in memory-saving mode"~~ **los mismos puntos, sobre las mismas filas, que en memoria** (sección "Implementado: marcas de muestras en lazy"); solo queda fuera, dicho, una señal que existe únicamente en el resumen | `timeseriesSamplesLazy` |
| Marcas de timestamps repetidos (Marks → Repeated) | ~~no se marcaban: "not marked yet for files loaded in memory-saving mode"~~ **las mismas barras, el mismo texto y los mismos anillos que en memoria** (sección "Implementado: timestamps repetidos en lazy") | — |
| Abrir en lazy un texto con columnas alineadas con espacios, o que no es UTF-8 | **no hay camino lazy**: DuckDB no lee un delimitador de espacios variables y el texto no UTF-8 va al lector JS (`docs/csv-parsing-backend-parity.md`, sección 4). Por encima del límite, el archivo se abre entero, en memoria, y lo dice: un aviso al usuario y `memory_reason` en `get_state` (#587); antes quedaba en memoria en silencio. Brecha conocida: un archivo así de más de 450 MB no abre | `wholeFileNoticeBodyFormat`, `wholeFileNoticeBodyEncoding` |
| Guardar proyecto | ~~rechazado, con el consejo de subir el límite~~ **el diálogo ofrece guardar la vista**, que es lo que conserva el trabajo sobre un archivo grande (sección "Decidido (fase 5)") | `sessionProjectLazyFilesBody`, `sessionProjectLazyFilesViewHint` |

La última cadena merece una nota: para un CSV de 5 GB, "subí el límite y
recargá" es un consejo que no se puede seguir (sección 3). El mensaje describe
un mundo donde lazy es una preferencia; para archivos grandes es la única
opción. *Resuelto de otra forma que la que este párrafo pedía: sección
"Decidido (fase 5)".*

### Lo que cuesta, en CSV, que no se ve

Una `VIEW` sobre `read_csv` **no tiene índice**. Cada consulta por ventana —
cada zoom — vuelve a escanear el archivo entero desde el disco. Para 500 MB es
imperceptible; para 5 GB son decenas de segundos por zoom; para 50 GB, minutos.
No es un problema de memoria sino de tiempo, y no tiene arreglo dentro del CSV.
Parquet lo tiene: estadísticas por *row group* → *predicate pushdown* → un zoom
lee solo los grupos que caen en la ventana. La app ya ofrece la conversión
(nativa en escritorio, en WASM en la web) antes de abrir un texto grande.
"Cualquier tamaño" para CSV es, honestamente, **"cualquier tamaño, y convertí a
Parquet cuando el zoom empiece a doler"**. Este documento no cambia eso.

---

## 3. Por qué "eager de 5 GB" no es la respuesta

Resumen de lo verificado en `_parseFile`:

- El camino eager hace `CREATE TABLE … AS SELECT * FROM read_csv(…)`: la tabla
  entera dentro del heap de WASM, que es un espacio de 4 GiB (medido en el
  binario, `docs/file-size-limits.md` §Addenda). Un CSV numérico de 5 GB son
  ~500 M valores ≈ 4 GB de tabla: no entra. DuckDB devuelve OOM.
- El respaldo es el parser JS antiguo, que lee el archivo como **un string**:
  tope de V8 medido en 536 870 888 caracteres (~512 MiB).
- Aunque se reescribiera el camino eager para no crear la tabla (es posible:
  `VIEW` + lotes → `Float64Array`), el resultado son ~4 GB de columnas más una
  columna igual por cada herramienta aplicada. Con 16 GB de RAM es posible y
  justo; y cada función seguiría dependiendo del tamaño: exportar, guardar,
  FFT.

La conclusión no es "no se puede" sino "no es por ahí". Lo que escala es
**mantener el archivo en lazy y hacer que cada función sepa trabajar por
trozos**.

---

## 4. La pieza que falta: un lector de columnas por trozos

### Contrato (propuesta)

```js
// src/data/column-stream.js  (nombre tentativo)
for await (const chunk of streamColumns(data, varNames, options)) {
    // chunk = { x: Float64Array, yByVar: Map<name, Float64Array>, rowStart }
}
```

- `options`: `{ t0, t1, chunkRows = 262144, signal }`. Rango opcional; por
  defecto, todo.
- **Lazy**: la misma consulta que `getRawColumnsRange` (proyección, `t`, sin
  `ORDER BY`), pero iterando el `RecordBatchReader` de `conn.send()` en vez de
  `readAll()`. Memoria en JS: un lote a la vez. Cancelación: el `signal` que
  `_interactiveQuery` ya honra.
- **Eager**: trocear el `Float64Array` que ya está en memoria. Los consumidores
  no distinguen un origen del otro; es lo que permite escribir cada herramienta
  una sola vez.
- **Longitud desconocida**: en VIEW mode `totalRows` es `null`. Los consumidores
  no pueden preasignar; acumulan en trozos crecientes o hacen dos pasadas. Un
  `COUNT(*)` previo es un escaneo completo — aceptable si el consumidor va a
  hacer varias pasadas de todas formas.
- **Orden**: físico, no temporal. Es la misma apuesta que `getRawColumnsRange` y
  `getPhaseTrajectory` ya hacen, con la misma red: la compuerta de monotonía de
  la FFT. Un consumidor que necesite orden temporal estricto lo comprueba sobre
  la marcha (`x[i] >= x[i-1]`) y se detiene con un mensaje si no se cumple.

### Un detalle de concurrencia que no es menor

`_withConnectionLock` serializa las consultas sobre **una** conexión. Un stream
que recorra 5 GB tiene el lock durante minutos, y mientras tanto ningún zoom
responde. Dos salidas: ceder el lock entre lotes (cada lote es una consulta
`LIMIT/OFFSET` — caro sobre CSV, que re-escanea), o **una segunda conexión de
DuckDB para trabajos largos**, que duckdb-wasm permite. La segunda es la
correcta; la primera es lo que se haría si no existiera.

### Implementado (fase 1)

- `DuckDBSource.streamColumns(data, vars, { t0, t1, chunkRows, signal })` en
  `src/data/duckdb-source.js`: generador asíncrono que itera el
  `RecordBatchReader` y agrupa lotes en trozos de ~262 144 filas. Corre en una
  **conexión propia** (`_streamConnection`, con su cola `_acquireStreamLock`),
  así que un recorrido largo no bloquea los zoom. Un consumidor que corta antes
  (`break`, `return`, una excepción) cancela la consulta; un `signal` abortado
  lanza `AbortError`.
- La SQL de filas se extrajo a `_rawRowsSql`, que ahora comparten
  `getRawColumnsRange` y el stream: no pueden discrepar sobre qué filas caen en
  un rango. El stream omite la columna `rn` (toda NULL con tiempo real, y
  su extracción es fila a fila).
- `src/data/column-stream.js`: `streamColumns(data, …)` elige el camino; la
  versión eager trocea los arrays en memoria (vistas `subarray` cuando el
  trozo no salta filas) con las mismas reglas que la lazy.
- Cada lote se extrae por separado y se concatena, en vez de construir una
  `arrow.Table`: no depende de que los lotes pasen `instanceof` contra la copia
  de Arrow del módulo.

### Pruebas

`scripts/test-column-stream.mjs` corre el `DuckDBSource` real contra
**DuckDB-WASM en Node** (la build `duckdb-node-blocking` del mismo paquete que
usa la app), no contra DuckDB nativo: es el mismo lector por lotes que recibe
el navegador, y además funciona donde el binario nativo no se puede instalar.
Verifica paridad valor a valor lazy/eager y contra `getRawColumnsRange` sobre
un CSV de 100 003 filas con huecos, cancelación, salida temprana y que un zoom
responde con un stream abierto. Una trampa del entorno de prueba, documentada
en la prueba: en Node la build CJS del motor carga otra copia de Arrow que la
app, y hay que unificarlas en la caché de `require`.

Para las fases siguientes, mismo patrón que `scripts/test-missing-lazy.mjs`: los constructores de SQL como
funciones puras (como `missing-buckets-sql.js`) probados con DuckDB nativo
(`runDuckDb` de `csv-to-parquet-core.js`), y la iteración por lotes probada con
un CSV generado (`scripts/gen-*-large-csv.py` ya existen) contra la lectura
eager del mismo archivo: paridad valor a valor.

---

## 5. Los consumidores, uno por uno

Lo que cada herramienta necesita del *vecindario* de una muestra decide cómo
puede correr sobre trozos. Tres familias:

- **Puntual**: cada salida depende solo de su entrada. Se expresa en SQL como
  columna virtual (el modelo de `_lazyDataToolDefinition`) y no cuesta memoria.
- **Ventana o estado**: cada salida depende de ±*k* vecinos o de todo lo
  anterior. Corre sobre el stream con **solape** de *k* filas entre trozos, o
  con **estado** que se lleva de un trozo al siguiente. El kernel existente se
  reutiliza; lo nuevo es el ejecutor que corta, solapa y pega.
- **Global**: necesita toda la serie a la vez (o un agregado de toda la serie
  antes de empezar). Dos pasadas, o materialización.

| Herramienta (kernel) | Vecindario | Estrategia | Nota |
|---|---|---|---|
| Outliers por cotas (`detectBoundsOutliers`) | puntual | SQL, **ya hecho** | — |
| Derivada (`computeDerivative`) | ±1 (centrada), 1 (diferencia) | SQL `LAG`/`LEAD` como columna virtual, **hecho (3b)** | Exacta bit a bit y en streaming (`STREAMING_WINDOW`). Δt = 0 y no finitos replican el kernel. |
| Media móvil (`computeMovingAverage`) | ventana *w* | forma incremental con estado (suma y conteo corridos), **hecho (4b-1)** | La suma corrida es sensible al orden: se lleva el estado, no se recalcula por trozo. Bit a bit. |
| Integral (`computeIntegral`) | estado (acumulado) | `SUM() OVER (ROWS UNBOUNDED PRECEDING)` en streaming, **hecho (4a)**; la política *interpolar*, forma incremental con mirada hacia adelante al sumidero, **hecho (4b-3)** | Exacta bit a bit. Cada zoom re-escanea desde el inicio del archivo: correcto, y en CSV igual de lento que cualquier zoom. |
| Picos (`detectSpikeOutliers`) | ventana `half` | trozos con solape `half + 2·maxRun + 2` filas, en el pool de workers, **hecho (4b-3)** | Sin estado: la mediana y la MAD de una ventana no dependen del orden de inserción. 10 s por 20 M en JS: por eso en workers. |
| Outliers IQR (`detectIqrOutliers`) | global (cuantiles) | cuantiles exactos por pasadas de histograma, luego predicado puntual en SQL, **hecho (3b)** | `quantile_cont` guardaría la columna entera en memoria: no se usa. Exacto bit a bit. |
| Detrend media / lineal / polinomio (`computeDetrend`) | global (ajuste) + puntual (aplicar) | agregados SQL (`fsum` de potencias), resolver en JS, aplicar como SQL, **hecho (3b)** | El ajuste coincide al redondeo; la resta, bit a bit. |
| Detrend por primera muestra | puntual | **hecho (3b)** | — |
| Detrend por media móvil | como media móvil | **4b-1** | — |
| Filtro IIR hacia adelante (`applyFilter`) | estado | forma incremental con estado, **hecho (4b-2)** | El paso del eje es la pasada de la 4a, sobre el archivo entero; el avance `D` retiene las últimas `D` salidas de cada tramo. Bit a bit. |
| Filtro IIR de fase cero | dos pasadas, la segunda **al revés** | tramos cortos en memoria; los largos, ida a una tabla de trabajo y vuelta leyéndola por rangos de `rn` en orden inverso, que corrige el sumidero en su lugar, **hecho (4b-2)** | Leer un CSV al revés en SQL es `ORDER BY t DESC` = sort completo. Un trozo del sumidero al revés cuesta 11 ms (medido). |
| Rellenar faltantes (`fillMissingValues`) | vecinos a ambos lados del hueco | mirada hacia adelante hasta la próxima muestra finita con tope, en el hilo principal, **hecho (4b-3)** | Los 7 métodos son locales (`data-tool-sampling.md` §2). Un hueco más largo que el tope se omite, como uno más largo que `maxGap`. |
| Remuestreo (`runResample`) | bucket (estado en el borde) | forma incremental con cursor; la salida es un **dataset lazy** cuya tabla es el sumidero, **hecho (4b-4)** | Precedente: *Resample* ya produce **un archivo nuevo**. El tope de 20 M puntos no aplica: la grilla no se materializa. |
| Colapsar timestamps repetidos (`runCollapseRepeats`) | racha (estado) | forma incremental; dataset lazy, **hecho (4b-4)** | — |
| Correlación cruzada (`runCrossCorrelation`) | global (FFT de ambas) | las dos columnas en memoria hasta un presupuesto (8 M filas), como la FFT, **hecho (4b-4)** | La ruta directa O(N·L) no se paga a 20 M × 5 M. |
| FFT | global por definición | tope actual (`_fftHardMaxNfft`), correcto | Para series enormes la respuesta es otra (Welch por trozos), no "más memoria". |
| Exportar CSV/Parquet exacto | puntual | stream → *sink* | Blueprint §2.5. Cierra el defecto de exportar el resumen. |
| Guardar proyecto | — | guardar la **definición**, no los bytes (sección 6) | — |

---

## 6. Dónde vive el resultado: el *sink*

Un resultado de cualquier tamaño necesita tres destinos, elegidos por tamaño:

**(a) Columna virtual SQL.** Cero memoria, exacta, sobrevive a recargas.
Extiende `_lazyDataToolDefinition` de "solo cotas" a toda la familia puntual y
a las ventanas pequeñas expresables (derivada, media móvil si se acepta la
no-paridad, IQR tras la pasada de cuantiles, detrend tras el ajuste). Es el
destino por defecto siempre que exista.

**(b) `Float64Array` en memoria, con presupuesto.** Cuando la salida cabe (por
ejemplo, `filas × 16 bytes` por debajo de un umbral configurable), la variable
nueva es eager aunque el archivo siga lazy. Es la integración más delicada:
hoy `variables[]` de un archivo lazy mezcla overview y `_duckdbCol`, y el
manejador de ventana del plot pide todo por SQL. Una variable "materializada
completa" tiene que servirse desde JS (un `slice` por tiempo, que exige el eje
ordenado — de nuevo la comprobación de monotonía) sin que el resto del panel se
entere. Requiere tocar `plot-manager.js` donde se decide lazy/eager por traza.

**(c) Parquet en disco, y reabrir lazy.** Para todo lo que no cabe. DuckDB-WASM
puede escribir Parquet desde columnas JS sin dependencias nuevas:
`insertArrowTable` (la app aún no lo usa) + `COPY … TO 'x.parquet'` +
`copyFileToBuffer` — el mismo camino que `_convertToParquet` ya recorre para
CSV. En escritorio, DuckDB nativo escribe directo a disco
(`omvDesktop.convertToParquet` existe). El resultado se abre como otro archivo
lazy, con lo que **cualquier herramienta sobre cualquier tamaño produce algo
de cualquier tamaño**, y el ciclo cierra. El precedente en la app es el
remuestreo, que ya crea "un archivo nuevo"; y en la web, donde no hay disco
propio, el archivo nuevo es una descarga que el usuario vuelve a abrir.

**El proyecto** es el caso (a) llevado al archivo entero: para un archivo lazy,
guardar la *ruta o handle*, el perfil CSV, las transformaciones y las
herramientas como definiciones, en vez de los bytes. El blueprint dice lo mismo
de los detectores (§2.6: "store the config, not the trained model"), y los
data tools lazy ya viajan así en la sesión (`_duckdbDataTool`). Lo que cambia
es que el `.zip` deja de prometer autocontención para esos archivos y lo dice:
"este proyecto referencia `results.csv`; volvé a elegirlo si se movió", que es
exactamente lo que el diálogo de recarga ya sabe hacer
(`_promptForReloadReselect`).

---

## 7. Plan por fases

En orden de valor visible por esfuerzo:

| Fase | Qué | Costo | Riesgo |
|---|---|---|---|
| 1 | `streamColumns` (lazy por lotes del reader; eager por `slice`), segunda conexión para trabajos largos, pruebas de paridad con DuckDB nativo | 1–2 días | bajo: no cambia nada visible |
| 2 | **Exportación exacta** para lazy sobre el stream (CSV; Parquet vía `COPY` directo) | 1 día | bajo; cierra el defecto §1.6 del blueprint, visible al usuario desde el primer día |
| 3 | Herramientas puntuales y de ventana como **columnas virtuales SQL**: derivada, IQR, detrend (tras su pasada de agregados) | 1–2 días + paridad eager/lazy por herramienta | medio: semántica de no finitos y Δt = 0 |
| 4a | Integral, índice y paso del eje en SQL — **hecha** | 1 día | — |
| 4b | **Ejecutor por trozos** con solape/estado para los kernels JS (media móvil, IIR, picos, relleno, remuestreo, colapsar) y el **sumidero** (tabla DuckDB con presupuesto; OPFS / Parquet nativo por encima) — diseño abajo; **4b-1 hecha** (ejecutor, sumidero, media móvil), **4b-2 hecha** (filtro digital), **4b-3 hecha** (picos, relleno, reemplazo por interpolación, integral con *interpolar*), **4b-4 hecha** (remuestreo y colapsar como datasets lazy, correlación cruzada con presupuesto), **4b-5 hecha** (los resultados en disco — la base en OPFS — y conservados entre sesiones, la continuación en vivo) | 1,5–2 semanas en cuatro PR | medio: lectura por unión posicional medida; el riesgo que queda es la reescritura de los kernels |
| 5 | ~~Proyecto por definición para archivos lazy~~ — **cerrada sin hacerla**: eso ya es la vista (.json); el diálogo ahora la ofrece ("Decidido (fase 5)") | — | — |
| 6 | Formatos eager-only en lazy (Excel ya, vía Parquet; pickle, netCDF no). **Resultados de OpenModelica / Dymola (`.mat` v4): hecho** ("Implementado: resultados `.mat` en lazy"), leídos por trozos y copiados al motor, contra una interfaz de lector por columnas; los `.mat` de MATLAB (v5/v7 y v7.3) quedan como hueco conocido, #396, y se agregan como lectores de esa interfaz | por formato | — |

Las fases 1–3 son autónomas y baratas, y dejan la app con exportación exacta y
tres herramientas más en lazy sin materializar un solo array. La 4 es la
inversión grande y la que realmente cumple "cualquier tamaño → cualquier
herramienta → cualquier resultado".

---

### Implementado (fase 2)

- `_exportCSV` (panel de series temporales): si todas las trazas son columnas
  de **un** archivo lazy (`_lazyTimeseriesCsvPlan`), `_exportLazyTimeseriesCsv`
  recorre el archivo con `streamColumns` y escribe **todas** las filas.
- Cada trozo pasa por `_transformFetchedPhaseTrajectory` — la transformación
  que ya usaban las filas leídas del archivo para la fase — y la columna de
  tiempo por `_formatTimeColumnForExport`: mismo recorte, desplazamiento, modo
  de tiempo, ganancia, signo y offset que la exportación en memoria. La
  paridad es por construcción y además está probada byte a byte.
- El escritor se partió en `_writeCsvChunks` (consume bloques de filas, de un
  iterable asíncrono) y `_writeCsvFile` (un solo bloque, comportamiento
  idéntico al anterior). Un cancel sale del bucle, lo que termina la iteración
  y cancela la consulta en DuckDB. El progreso muestra "N filas" cuando el
  total no se conoce (una `VIEW` de CSV no lo cuenta).
- **Varios archivos** (fase 2b): un panel que mezcla archivos lazy y en
  memoria también sale exacto. Cada archivo lazy se lee con su propio stream
  para todas sus trazas, cada archivo en memoria desde sus arrays, y el CSV se
  arma de a bloques de 65 536 filas tomando las filas siguientes de cada
  archivo a la par (`_lazyCsvRowFeeder`, `_memoryCsvRowFeeder`). Mismo formato
  que en memoria: una columna de tiempo por traza, y las columnas del archivo
  más corto quedan vacías debajo de su última fila.
- Para eso el lector pasó a abrir **una conexión por stream** en vez de una
  conexión de streams compartida con cola: con la cola, dos streams avanzados a
  la par se esperaban mutuamente y la exportación quedaba colgada. Verificado
  con el motor que dos lecturas intercaladas en conexiones distintas dan los
  datos correctos.
- Lo que no se puede leer del archivo (variables calculadas sobre el resumen,
  variables con eje de filas propio) exporta el resumen como antes, pero **con
  aviso** (`csvExportOverviewNotice`). Un error de lectura no escribe nada y lo
  dice (`csvExportReadFailed`).
- Pendiente de esta fase, a propósito: **Parquet** como formato de exportación
  (necesita una opción en el diálogo) y la exportación exacta de paneles de
  fase (hoy exportan la trayectoria decimada que dibujan).

Prueba: `scripts/test-lazy-csv-export.mjs` carga el mismo CSV lazy (DuckDB-WASM
real) y eager, exporta ambos y exige el mismo archivo byte a byte, también con
recorte, desplazamiento, ganancia, offset y signo invertido activos; y un panel
con un archivo en memoria y dos lazy de longitudes distintas (transformaciones
en uno, signo invertido en otro) contra los tres en memoria, y contra los tres
lazy. Verificado que falla si la exportación lazy escribe el tiempo sin
transformar, o la columna de tiempo de otro archivo.

### Implementado (fase 3a): fórmulas en SQL

El estudio original no incluía las **variables calculadas** (fórmulas), y eran
la mejor candidata. Sobre un archivo lazy se evaluaban en JS sobre el resumen
de ~10 000 filas y nada más: el zoom nunca les agregaba detalle
(`interaction-methods.js` las dibujaba siempre desde el resumen), la
exportación escribía el resumen, y el heatmap y el perfil temporal las
rechazaban.

- `src/expr/sql.js` traduce una fórmula a una expresión DuckDB. En un archivo
  lazy, `_evaluateDerivedFormula` la guarda en la variable (`_duckdbExpr`) y
  `_valueExpressionSql` la usa: zoom, exportación, heatmap, perfil, integral por
  día y correlaciones la evalúan sobre el archivo, sin tocarlos (todos pasan
  por `_valueExpressionSql`, y deciden qué pueden servir con `hasSqlValue`).
- **Semántica**: SQL y JavaScript difieren en muchos casos límite, medidos en el
  DuckDB 1.4.3 de la app — `sqrt`/`log`/`asin` fuera de dominio y `sin(∞)` dan
  **error** (tiraban toda la consulta), `log(0)` da error, `sign(NaN)` es 0,
  `NaN > 0` es verdadero, `least` ignora NaN y NULL, `pow(1, ∞)` es 1,
  `min(0, −0)` es +0. La expresión mantiene un invariante: todo valor es un
  número no-NaN o NULL (NULL hace de NaN), las entradas fuera de dominio se
  filtran **antes** de cada función, y `min`/`max`/`sign`/`root` respetan el
  signo del cero. La tabla completa está en la cabecera de `sql.js`.
- **Rendimiento**: nada de `try()`. Con la mitad de las filas fuera de dominio,
  `try()` evalúa fila por fila: 14 s para `log(a*b)` sobre 5 M filas, contra
  0,37 s con la entrada filtrada. Las subexpresiones compuestas se evalúan una
  vez con una lambda (≈ +25 ms por 5 M filas).
- **Qué no se traduce** (y sigue sobre el resumen): `diff()` y `cumsum()`,
  `root()` con grado variable, y fórmulas construidas sobre esas. Al crearlas
  en un archivo lazy la app **avisa** (`derivedLazyOverviewOnly`).
  *Corrección (fase 3b)*: se escribió aquí que `diff`/`cumsum` necesitaban una
  ventana que DuckDB-WASM materializa. Medido después, es falso: `LAG`, `LEAD`
  y `SUM … ROWS UNBOUNDED PRECEDING` con `OVER ()` corren en streaming. Desde
  la fase 3c se traducen (abajo), y también `root()` con grado variable.
- Las siete cachés de consultas usan ahora la expresión en su clave: editar una
  fórmula bajo el mismo nombre no sirve los valores viejos.

Pruebas:
- `scripts/test-formula-sql.mjs`: paridad contra `compile.js` sobre 1 369
  combinaciones de valores extremos (±0, ±∞, NaN, celdas vacías, 1e±308…).
  73 fórmulas escritas y 400 aleatorias de operaciones exactas coinciden **bit
  a bit**, signo del cero incluido; 674 operaciones de 150 fórmulas aleatorias
  con trascendentales coinciden **una por una** con ≤ 1 ulp (las bibliotecas
  matemáticas de V8 y musl no son idénticas; compuestas, las diferencias se
  amplifican en pasos mal condicionados, por eso se compara operación a
  operación). La única excepción aceptada y contada es el redondeo de `root()`
  por encima de 5e11, donde 1 ulp de `pow` cae a un lado u otro del medio.
- `scripts/test-lazy-csv-export.mjs`: una fórmula creada como la crea la app
  sobre un archivo lazy real se exporta **byte a byte** igual que en memoria, el
  zoom trae todas las filas de la ventana, las fórmulas anidadas se traducen,
  editar una fórmula invalida la caché, y `cumsum` cae al resumen con aviso.
- Verificado que ambas fallan si se quita la fórmula del token de caché, la
  comprobación de NULL de `min`/`max`, o la guarda de `log(0)`.

### Implementado (fase 3b): derivada, IQR y detrend en SQL

Tres herramientas más corren sobre archivos lazy, en todas las filas, sin un
solo array: su salida es una variable con `_duckdbExpr` (como una fórmula de la
3a), así que zoom, exportación exacta, heatmap, perfil y correlaciones la leen
sin cambios. El núcleo es `src/data/lazy-tool-sql.js`; la app,
`src/app/methods/lazy-data-tools-methods.js`.

- **Ventanas en streaming.** Medido en DuckDB-WASM 1.4.3 con un CSV de 20 M
  filas: `LAG`, `LEAD` y la suma acumulada con `OVER ()` (sin partición ni
  orden) son `STREAMING_WINDOW` — memoria residente igual a un escaneo simple,
  orden de filas conservado (`t − LAG(t)` = 1 en las 20 M filas), +50 % de
  tiempo. Con `ORDER BY` sí sería un sort completo.
- **Pero una ventana no se puede mezclar con el filtro de tiempo**: en el mismo
  `SELECT` que un `WHERE t BETWEEN …` vería solo las filas del zoom. Por eso es
  una **columna de una subconsulta** sobre todo el archivo
  (`windowedFromSql`), por niveles (una derivada de derivada está un nivel
  arriba), y `DuckDbSource._fromSql(data, variables)` la usa solo en las
  consultas que leen esas variables. El resto no paga nada: la subconsulta
  impide que DuckDB empuje el filtro al escaneo — en una tabla de 20 M filas un
  zoom pasa de 17 ms a 137 ms; en CSV no cambia (se escanea igual). Las
  fórmulas sobre una derivada heredan sus columnas (`_duckdbWindows`).
- **Derivada**: los 4 métodos, eje numérico, calendario (por segundo) e índice
  (cuenta muestras); Δt = 0 o no finito da NaN como el kernel, `difference` no
  divide.
- **IQR**: `quantile_cont` guardaría toda la columna en memoria. En su lugar,
  `exactOrderStatistics` corta el rango en 1024 cubetas, cuenta con un
  `GROUP BY` y solo vuelve a mirar la cubeta que contiene el rango buscado;
  cuando queda ≤ 1 M de valores, los trae y los ordena. Cuartiles exactos →
  mismas vallas (`iqrFences`, exportada del kernel) → mismo resultado bit a bit.
- **Detrend** media / lineal / polinomio: una pasada para el rango de la
  abscisa, otra para Σuᵖ y Σuᵖ·y (`fsum`, suma compensada), el sistema se
  resuelve con el mismo código del kernel (`solveDetrendFit`, exportado). La
  resta se escribe operación por operación como el kernel. Primera muestra:
  `LIMIT 1` en orden de archivo. Media móvil: fase 4.
- **Estadísticas y sesión.** Lo que la SQL no puede saber sola (vallas,
  coeficientes, ancla) se guarda en la definición (`lazyStats`) con la firma de
  la fuente (su SQL y el eje). Al restaurar una sesión o editar la fuente, la
  herramienta se reconstruye al instante y, si la firma cambió, las
  estadísticas se recalculan en segundo plano y se refrescan sus dependientes.
- **Fuentes**: derivada y detrend aceptan cualquier variable con SQL (columna,
  fórmula, otra herramienta); cotas e IQR, columnas del archivo.
- **IQR y el menú**: el detector IQR existe en el kernel y en las sesiones,
  pero el menú no lo ofrece para ningún archivo (solo picos y cotas). En lazy
  se calcula cuando una sesión lo trae; agregarlo al menú es otra decisión.

Rendimiento, 20 M filas / 360 MB de CSV en Node (DuckDB-WASM), memoria
residente plana (~570 MB, la de un escaneo simple) en todos los casos:

| Crear | Tiempo | Pasadas |
|---|---|---|
| Derivada | 7,8 s | refresco del resumen |
| IQR | 27 s | conteo, histograma, valores de 2 cubetas, conteo de outliers, resumen |
| Detrend lineal | 19 s | rango, sumas, resumen |

Pruebas: `scripts/test-lazy-data-tools.mjs`, sobre un CSV lazy real con Δt = 0,
huecos, valores cerca de ±1e308 y empates:
- derivada: 4 métodos × eje numérico / índice × dos columnas, y dos métodos en
  eje calendario, **bit a bit** con el kernel; un zoom al medio del archivo trae
  la derivada centrada correcta en su primera fila; el plan tiene
  `STREAMING_WINDOW` y ningún sort; derivada de derivada, derivada de fórmula y
  fórmula de derivada, bit a bit.
- IQR con 5 combinaciones (incluido un valor justo en la valla): **bit a bit**,
  y el conteo que informa el panel; estadísticos de orden con cubetas mínimas
  (8 cubetas, 50 valores) para forzar varias pasadas.
- detrend: media, lineal y cúbico en eje numérico e índice, al redondeo
  (1e−9 relativo); con los coeficientes del kernel, la resta es bit a bit;
  primera muestra, bit a bit.
- sesión restaurada (estadísticas recalculadas en segundo plano) y edición de
  la fuente (el detrend sobre la derivada se reajusta).
- `scripts/e2e-lazy-data-tools.mjs` (Chromium, en la cadena `npm run e2e`):
  un CSV de 12 MB abre en lazy; el selector ofrece derivada, detrend y
  outliers (solo cotas), detrend sin media móvil; una derivada y un detrend
  creados con "Crear y graficar" se dibujan y un zoom de 10 s trae las 1001
  filas.
- Verificado que falla si se quita la guarda de Δt = 0, si la ventana no se
  agrega al `FROM`, si la valla IQR es inclusiva, si un estadístico de orden
  se corre un lugar, si `u` se calcula con el recíproco, o si la restauración
  no recalcula.

### Implementado (fase 3c): `diff()`, `cumsum()` y `root()` con grado variable

`diff(x)` es la derivada en modo "diferencia" sin dividir por Δt, y `cumsum`
una suma corrida: con las columnas de ventana de la 3b, `src/expr/sql.js` las
traduce como tales. El traductor devuelve, además de la expresión, las columnas
de ventana que lee (`out.windows`), y la variable las lleva en
`_duckdbWindows`, igual que una derivada: `_fromSql` las agrega al `FROM` solo
en las consultas que las leen.

- `diff`: `x[i] − x[i−1]`; la primera muestra toma la diferencia hacia
  adelante, una sola fila da 0, y `diff` de una constante es una serie de
  ceros (también `diff(1/0)`), como en `compile.js`.
- `cumsum`: `SUM(x) OVER (ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW)`
  suma en orden de fila, secuencialmente — medido: −0 da +0, el desborde da ∞
  sin error, ∞ − ∞ da NaN y queda NaN, como en JavaScript. La única diferencia
  es que `SUM` salta los NULL, mientras que en JavaScript un NaN contamina todo
  lo que sigue: un conteo corrido de NULL lo corrige.
- Anidan: `diff(diff(x))`, `cumsum(diff(x) * y)`, fórmulas sobre ellas, y
  derivadas de la 3b sobre ellas.

- `root(x, g)` con un grado que es una variable: las ramas de `nthRoot`
  (grado entero impar con base negativa, grado cero o no finito) se deciden
  fila por fila en vez de una vez; un grado subnormal hace 1/g infinito, y ahí
  `pow(±1, ±∞)` es NaN en JavaScript y 1 en DuckDB, así que se filtra.

Con esto **toda fórmula** se traduce; solo quedan sobre el resumen las
variables sin SQL propio (índice o paso del eje de tiempo, eje generado) y las
fórmulas construidas sobre ellas.

Pruebas (`scripts/test-formula-sql.mjs`): 17 fórmulas con `diff`/`cumsum` sobre
las 1 369 combinaciones de valores extremos, y 4 sobre 50 000 filas
ordinarias, **bit a bit**; una sola fila; el plan es `STREAMING_WINDOW` sin
sort. `scripts/test-lazy-csv-export.mjs`: `cumsum(speed) + diff(torque)` y una
fórmula encima se exportan byte a byte igual que en memoria. Verificado que
falla sin el conteo de NULL, sin el 0 de una sola fila, sin la diferencia
hacia adelante de la primera fila, o sin el caso de la constante. `root()` con
grado variable: 8 fórmulas sobre las combinaciones extremas y grados
variables en las fórmulas aleatorias, a ≤ 1 ulp por operación; falla sin la
rama impar, sin la guarda de grado 0/∞, o sin la de `pow(1, ∞)`.

### Implementado (fase 4a): integral, índice y paso del eje de tiempo

**Integral acumulada** en archivos lazy, con sus tres métodos (trapecios,
rectángulos, suma) y las políticas de huecos *cero* y *propagar*
(`integralWindows` en `lazy-tool-sql.js`):

- Cada paso del kernel es una columna de ventana: Δt (en segundos en un eje
  de calendario, 1 en uno de índice; un Δt no finito salta el paso), si el
  paso es usable, si es un hueco del eje; la suma corrida
  (`SUM … ROWS UNBOUNDED PRECEDING`) suma en orden de fila como `acc +=`. El
  primer sumando es el valor inicial; un paso que no suma nada suma NULL (sumar
  0 convertiría un −0 acumulado en +0); *propagar* es un conteo corrido de
  pasos malos.
- **Detección de huecos**: `detectSamplingGaps` sobre todo el eje — la mediana
  de los pasos positivos es un estadístico de orden exacto (los pases del IQR,
  generalizados a cualquier expresión: `exactOrderStatisticsOver`), el
  acuerdo del 80 % al 10 % y el umbral de 1,5 × mediana se cuentan con
  agregados. El umbral es el del kernel, al bit.
- Los contadores que muestra el panel (pasos negativos, huecos, celdas vacías,
  tiempo sin cubrir) salen de otra pasada de agregados.
- *Interpolar* queda deshabilitada en lazy (`dataToolLazyIntegralInterpolate`):
  une un hueco hacia la **próxima** muestra finita, una mirada hacia adelante
  que una ventana en streaming no puede hacer.

**Índice y paso del eje de tiempo** (el inspector del eje): en lazy eran el
índice y el Δt de las muestras del *resumen* (de ahí filas 0…9 999 y pasos de
cientos de filas). Ahora son SQL sobre el archivo: el número de fila y la
diferencia de filas consecutivas, en segundos. Y `time` en una fórmula sobre
un eje generado (el número de fila) también se traduce.

**Corrección de la 3c**: una fórmula con `diff`/`cumsum` sobre un archivo lazy
mostraba, sin zoom, su cálculo en JS sobre las muestras del resumen —
diferencias entre muestras separadas por cientos de filas. Ahora una variable
que lee filas vecinas empieza con el resumen vacío y la app lo relee del
archivo (`_refreshLazyOverviewSoon`) al crearla, editarla, restaurarla o
actualizarla en vivo.

Rendimiento: integral por trapecios sobre 20 M filas / 360 MB de CSV, 27 s en
crearse (conteos, mediana de los pasos, acuerdo, contadores y resumen), memoria
residente plana (565 MB).

Pruebas (`scripts/test-lazy-data-tools.mjs`): 3 métodos × 2 políticas × dos
valores iniciales, sobre una grilla de 10 ms con huecos y celdas vacías en eje
numérico y de calendario, más eje de índice, eje irregular y un eje de seis
pasos con medianas distintas: **bit a bit** con el kernel, y los contadores y
el aviso idénticos. Índice y paso bit a bit sobre ambos ejes, y el resumen
releído del archivo. Falla si no se saltan los huecos, sin la propagación, si
el método de rectángulos lee y₁, con la mediana superior en vez del promedio,
sin el refresco del resumen, o si el paso se escala dividiendo por 1000 en vez
de multiplicar por 0,001. El e2e crea una integral desde el panel.

### Diseño (fase 4b): las herramientas que no se escriben en SQL

**Estado: diseño; implementado entero, en cinco sub-fases (secciones "Implementado (fase 4b-1)" a "Implementado (fase 4b-5)", con lo que cambió respecto de este diseño). Los sumideros de desborde a Parquet no se hicieron: los reemplazó la base de DuckDB en OPFS (§10), que la 4b-5 adoptó.** Lo que queda después de la 4a son las
herramientas cuya salida no es una expresión sobre la fila y sus vecinas
inmediatas: media móvil (y el detrend por media móvil), filtro digital (hacia
adelante y de fase cero), picos, rellenar faltantes, las políticas *interpolar*
de la integral y de los outliers, remuestreo, colapsar timestamps repetidos y
correlación cruzada. Este diseño las cubre todas, con una excepción explícita
(la correlación cruzada, sección "Global").

#### Por qué no en SQL

Cada una necesita algo que una ventana en streaming no da:

- **Estado que se arrastra** a lo largo de todo el archivo: el filtro IIR
  (`y[n]` depende de `y[n−1]…`), la suma corrida de la media móvil (que el
  kernel mantiene en un orden de sumas y restas fijado a propósito — dos
  medias móviles escritas de otra forma no son bit a bit iguales).
- **Un estadístico por ventana**: los picos comparan cada muestra con la
  mediana y la MAD de sus 51 vecinas. `median() OVER (ROWS BETWEEN 25 PRECEDING
  AND 25 FOLLOWING)` existe, pero DuckDB no lo evalúa en streaming.
- **Mirar hacia adelante hasta la próxima muestra finita**: rellenar un hueco,
  interpolar un outlier, la política *interpolar* de la integral. La distancia
  no está acotada por una constante sino por el hueco más largo del archivo.
- **Dos pasadas, la segunda al revés**: el filtro de fase cero recorre cada
  tramo hacia adelante y después la salida de esa pasada hacia atrás, y el
  estado inicial de la vuelta es la última muestra de la ida.

En memoria todo esto es un array y un bucle. Sobre un archivo que no entra en
memoria hace falta (1) un **ejecutor** que recorra el archivo por trozos
llevando el estado, el solape y la mirada hacia adelante que cada kernel
necesita, y (2) un **sumidero** donde vive un resultado del tamaño del
archivo. Las dos piezas se diseñan abajo, y después cómo lee la app un
resultado que vive en un sumidero.

#### Principio 1: un kernel, dos conductores

Cada kernel de `src/compute/kernels/` que entra en la 4b se reescribe como una
**forma incremental** — un objeto con `push(chunk)` que devuelve las filas de
salida que ya puede emitir y `flush()` al final — y la función de array
completo que existe hoy (`applyFilter`, `computeMovingAverage`, …) pasa a ser
un conductor que crea el objeto, le hace `push` del array entero y `flush`.
Así:

- la paridad eager/lazy es **por construcción**: el mismo código, con las
  mismas sumas en el mismo orden, corre en memoria y por trozos;
- los tests que ya existen para cada kernel (`test-compute-kernels`,
  `test-detrend-filter`, `test-interpolate-regrid`, …) siguen protegiendo la
  forma incremental, porque la conducen;
- el conductor por trozos solo agrega los tests de **borde de trozo**: correr
  el mismo kernel con `chunkRows` de 1, 7 y 1000 filas y exigir bit a bit lo
  que da con un solo trozo.

No todos los kernels tienen el mismo vecindario. Dos familias, que se tratan
distinto:

| Familia | Herramientas | Cómo corre por trozos | Dónde corre |
|---|---|---|---|
| **Sin estado, con solape** — la salida de la fila *i* depende solo de las filas *i ± k* | picos (k = 25 + tolerancia de la expansión de rachas, ≤ 16), rellenar faltantes (k = 3 vecinos válidos por lado en pchip/akima, `ventana/2` en *smooth*; el hueco es la mirada hacia adelante), reemplazo de outliers por interpolación (prev/next válidos) | cada trozo se procesa con *k* filas de solape a cada lado y se descarta el solape; el resultado de una fila no depende de por dónde se cortó, porque el kernel solo mira un multiconjunto de vecinas (la mediana y la MAD de una ventana no dependen del orden en que se insertó) | en el **pool de workers que ya existe** (`dataTool:pipeline` es petición/respuesta sin estado: cada trozo es una petición independiente, y varios trozos corren en paralelo) — necesario para los picos, que cuestan 10 s por 20 M filas |
| **Con estado** — la salida depende de todo lo anterior | filtro IIR (el vector de estado por sección, `lastValid` para los huecos), media móvil (suma y conteo corridos + las últimas `ventana` filas), integral con *interpolar* (el acumulador), remuestreo (el cursor del par fuente y el bin en curso), colapsar (la racha en curso) | un solo objeto que recibe los trozos en orden y lleva el estado entre uno y otro; la mirada hacia adelante que necesita (`right` de la media móvil, el avance `D` del filtro, el hueco de *interpolar*) la provee el ejecutor | en el **hilo principal**, un `await` por trozo (medido: el IIR cuesta 1,3 s por 20 M filas, 17 ms por trozo de 262 144 — no se nota); un worker con estado es una mejora posterior, no una necesidad |

Lo que se conserva de cada kernel al reescribirlo, con el detalle que decide
la paridad:

- **Media móvil**: la suma corrida `sum += / -=` en el orden exacto del kernel
  actual; el estado es `(sum, count)` y las últimas `left` filas (para las
  restas futuras); la mirada hacia adelante es `right`.
- **Filtro IIR hacia adelante**: `states` por sección, `lastValid`,
  `expectedBetween` para los huecos — que necesita `medianDt` del eje entero:
  es la pasada de `_lazySamplingGapThreshold` de la 4a, ya escrita. El avance
  `D` retrasa la emisión `D` filas dentro de cada tramo; al cerrar un tramo las
  últimas `D` salidas son NaN, como hoy.
- **Filtro de fase cero**: por tramo contiguo de muestras finitas: la ida
  (con el relleno `oddExtend` de `3 × orden` muestras, que necesita las
  primeras `3 × orden` filas del tramo como mirada hacia adelante) escribe a un
  **sumidero de trabajo**; la vuelta lee ese sumidero **al revés**, empezando
  por la última muestra del tramo (que es su estado inicial). Un archivo sin
  NaN es un solo tramo del largo del archivo: por eso la vuelta no puede ser
  "guardar el tramo en memoria".
- **Picos**: `scanSpikeCandidates` sobre el trozo con solape 25 a cada lado, y
  `keepReturningOutlierRuns` sobre los candidatos con solape 25 + 16 (la
  expansión de una racha hasta `maxRun`). Bit a bit: ambas funciones leen
  ventanas, no historial.
- **Rellenar faltantes** y **reemplazo por interpolación**: la mirada hacia
  adelante es "hasta la próxima muestra finita" y por eso el ejecutor la
  extiende trozo a trozo mientras haga falta, con un **tope**
  (`LOOKAHEAD_MAX_ROWS`, propuesta 4 M filas ≈ 32 MB por columna): un hueco más
  largo que el tope no se rellena y se cuenta como *omitido*, igual que uno más
  largo que `maxGap` — el panel ya sabe decirlo. `edges: hold` al final del
  archivo es el `flush()`.
- **Integral con *interpolar***: `bridgeNonFinite` por tramo de NaN, con la
  misma mirada hacia adelante; el acumulador es el estado. Las políticas *cero*
  y *propagar* siguen en SQL (4a).
- **Remuestreo** y **colapsar**: producen **otro eje** (sección "Datasets
  nuevos"); el kernel es secuencial con un cursor, y la grilla no se
  materializa (se genera al vuelo), con lo que el tope de 20 M puntos del
  remuestreo (`RESAMPLE_MAX_POINTS`, que existe para no reservar un array) no
  aplica en lazy. El paso nominal y el rango (primera y última muestra) salen
  de las pasadas de agregados de la 4a.

#### Principio 2: el ejecutor

Un módulo, `src/data/chunk-executor.js`, sin DOM, con un contrato:

```
runChunkedJob({
    data, sourceNames,          // el archivo lazy y las columnas que lee
    kernel,                     // la forma incremental: push(chunk) → filas de salida, flush()
    overlap: { before, after }, // filas de solape (familia sin estado)
    lookahead: { until, cap },  // mirada hacia adelante variable: predicado sobre la fila, y tope
    sink,                       // dónde escribir (abajo)
    chunkRows, signal, onProgress,
})
```

- Lee con `streamColumns` (fase 1), que ya recorre el archivo entero en
  orden físico sin sostenerlo, con una conexión propia para no bloquear el
  zoom.
- **Alineación con el archivo.** El stream de un trabajo pide **todas las
  filas** del relación base — también las que no tienen tiempo y las que el
  perfil CSV filtra — y el sumidero recibe **una fila por fila del archivo**
  (NaN donde el kernel no tiene nada que decir). Sin esto la unión posicional
  de la lectura (abajo) se desalinea. Es una opción nueva del stream
  (`allRows`), no un cambio del contrato de la fase 1.
- Solape y mirada hacia adelante son un **anillo** de filas anteriores y una
  lectura adelantada del trozo siguiente: el ejecutor entrega al kernel el
  trozo *k* recién cuando tiene el trozo *k+1* (o las filas que `until` pide).
- Emite las salidas en orden al sumidero, por trozos; un `AbortSignal` corta el
  stream y descarta el sumidero.
- **Progreso** por filas cuando el total se conoce (Parquet: `totalRows`) y por
  filas leídas cuando no (CSV), con el mismo overlay con botón de cancelar que
  la exportación de la fase 2.
- **Dos pasadas**: el trabajo de fase cero corre la ida con un sumidero de
  trabajo y la vuelta como un segundo stream que lee ese sumidero en orden
  inverso por rangos de `rn` (medido abajo: 11 ms por trozo de 262 144). El
  sumidero de trabajo se borra al terminar.
- **Encadenar**: un trabajo cuya fuente es una variable de sumidero (filtrar
  la señal ya suavizada) lee por el mismo `_fromSql` que todo lo demás: el
  stream ya lo usa desde la 3b.

#### Principio 3: el sumidero

Un resultado del tamaño del archivo vive en una **tabla de DuckDB** en la
memoria de wasm, `omv_sink_<archivo>_<n>(rn BIGINT, t DOUBLE, y DOUBLE, …)`,
escrita por trozos con `insertArrowTable` (medido: 20 M filas en 3,3 s) y
compactada con `CHECKPOINT` al terminar (369 → 221 MB; en una señal suave,
80 → 20 MB por 5 M filas). Lleva `rn` (la fila del archivo, para leerse por
rangos y al revés: los *zone maps* de DuckDB hacen que un trozo cueste 11 ms) y
`t` (la misma expresión de tiempo que el archivo, `timeValueSql`; en un eje
generado, la fila), para que el sumidero **se baste solo** en las lecturas más
frecuentes.

**Presupuesto.** Antes de empezar, `filas × 24 bytes` (medido: 18 B/fila antes
del `CHECKPOINT` y 11 después, para `(rn, t, y)` con un seno; mucho menos con
señales suaves) contra un ajuste nuevo, *Resultados en memoria (MB)*, por
defecto 1024, contando los sumideros ya vivos. El techo de wasm es 4 GiB
(`docs/file-size-limits.md`, addenda) y lo comparten los búferes de escaneo de
DuckDB (~300 MB en un CSV de 360 MB, medido). Con 1 GiB entran ~50 M filas de
salida.

**Medido después de escribir esto (§10): si la base de DuckDB se abre en OPFS
en vez de en memoria, el motor pagina solo los sumideros a disco.** Una tabla
de 431 MB se escribió y leyó con `memory_limit` de 190 MB; en la base en
memoria, la misma tabla falla con *Out of Memory*. Eso convierte el
presupuesto en un `memory_limit` del motor y hace innecesario el desborde a
Parquet en la web (punto 1 de abajo), que queda como respaldo para cuando OPFS
no está. El diseño con la base en memoria sigue valiendo tal cual; §10 dice qué
cambia, qué cuesta y qué hay que medir en la 4b-1 antes de elegir. Con la base
en memoria, por encima del presupuesto:

1. **Web, con la extensión Parquet disponible**: el sumidero se escribe en
   **OPFS** con `COPY … TO 'opfs://…' (FORMAT PARQUET)` (DuckDB-WASM 1.32 lo
   soporta: medido con CSV, 5 M filas en 6,2 s, releído en 3,7 s) y se lee con
   `read_parquet`, que poda *row groups* por estadísticas de `rn` como la
   tabla poda por *zone maps* (documentado por DuckDB; **no medido acá**,
   porque en este entorno de desarrollo la extensión no se puede bajar — ver
   §8; el build de CI sí la trae). Los archivos
   OPFS son de la app y se borran al cerrar el archivo.
2. **Escritorio**: los trozos van por IPC al proceso principal, que ya tiene
   DuckDB nativo (`csv-to-parquet-core.js`) y un directorio de Parquet
   temporales con limpieza al salir; el archivo resultante se registra en el
   renderer por el servidor HTTP de rangos local, como cualquier Parquet local.
3. **Ninguno de los dos**: el trabajo se rechaza antes de empezar, con el
   tamaño estimado y el ajuste que lo permitiría.

**Ciclo de vida.** Un sumidero se borra al eliminar la variable, al cerrar o
recargar el archivo, al cancelar el trabajo y al reemplazarlo por una nueva
edición. **No viaja en la sesión**: viaja la definición (como las `lazyStats`
de la 3b), y al restaurar, el trabajo se vuelve a correr en segundo plano con
el overlay — la variable existe desde el primer momento con el resumen vacío,
como una fórmula con `diff()` en la 3c. En escritorio, un Parquet temporal
podría reutilizarse si la huella de la fuente coincide (misma ruta, tamaño y
fecha): es una mejora de la 4b-4, no de la base.

**Actualización en vivo.** Los sumideros son *append-only* y los kernels con
estado guardan su estado final: cuando el archivo crece, el trabajo **sigue**
desde ahí sobre las filas nuevas y las agrega (medido: 100 k filas en 15 ms).
La familia sin estado recalcula la cola con solape. La fase cero recalcula
entera. Mientras tanto la variable se marca *desactualizada* en la tabla de
transformaciones.

#### Cómo lee la app una variable de sumidero

La variable lleva `_duckdbSink: { table, column, generation }`, y
`hasSqlValue` la acepta. Dos caminos, decididos en `_fromSql` como se decide
hoy la subconsulta de ventanas:

- **Solo variables de un mismo sumidero** (el zoom sobre la señal filtrada,
  su refresco del resumen, su exportación, su heatmap): la consulta lee **el
  sumidero solo**, `FROM omv_sink_…`, porque tiene `t` y `y`. Medido: 4 ms
  por zoom en una tabla de 20 M filas, contra 17 ms del archivo.
- **Mezcla de columnas del archivo y del sumidero** (una correlación entre la
  señal cruda y la filtrada, un diagrama de fase con una de cada, una
  exportación con las dos): `FROM archivo POSITIONAL JOIN sumidero1
  POSITIONAL JOIN sumidero2`. Medido en DuckDB-WASM sobre 20 M filas: cuando
  los dos lados son escaneos simples el plan es `POSITIONAL_SCAN` — fila a
  fila, **sin materializar nada** (la memoria residente no se mueve: 1148 MB
  contra 1149 del escaneo simple) — y cuesta 2,4–2,7 s contra 2,1 s del
  escaneo del CSV; sobre una tabla, un zoom pasa de 17 a 93 ms (la unión no
  deja empujar el filtro de tiempo al escaneo; es el mismo costo que las
  ventanas de la 3b), con dos sumideros 106 ms.

Una condición que la medición dejó clara: si un lado de la unión posicional
no es un escaneo simple — una vista con `WHERE` (el filtro de filas del
perfil CSV), un `UNION ALL` (la vista combinada de un archivo con
actualización en vivo) — el plan pasa a `POSITIONAL_JOIN`, que **materializa**
un lado (+155 MB y 4,1 s en la prueba). Por eso el sumidero se alinea con la
relación de lectura cruda (`readExpr`, que `meta` pasará a guardar) y no con
la vista: `_fromSql` compone `read_csv(…) POSITIONAL JOIN sumidero` y aplica
el filtro de la vista **después**. La vista combinada de la actualización en
vivo queda como el caso que materializa: son archivos chicos por naturaleza, y
se documenta como costo conocido.

El resto cae por su peso: `_dataToolCacheToken` incluye tabla y generación
del sumidero; una fórmula sobre una variable de sumidero lleva el sumidero
consigo (`_duckdbSinks`, como `_duckdbWindows`), y `_fromSql` mezcla ventanas
y sumideros; una herramienta SQL de la 3b sobre una variable de sumidero (la
derivada de la señal filtrada) no cambia nada.

#### Datasets nuevos: remuestreo y colapsar

Producen otro eje, y la app ya decidió (`docs/data-tool-sampling.md` §5) que
eso es **otro archivo**: un *derived dataset* con su receta, su fila en la
tabla de transformaciones y su lugar en el árbol. En lazy, ese archivo es un
archivo lazy cuya tabla **es** el sumidero (`t` + las columnas): un
`DuckDbSource.adoptTable(nombre, tabla, columnaDeTiempo)` construye la forma
`{variables, metadata}` con el `_overviewSql` que ya existe, y de ahí en
adelante es un archivo lazy más (zoom, exportación exacta, herramientas SQL,
sesión por receta). El botón *guardar a disco* del dataset escribe el CSV por
el stream de la fase 2, no por `syntheticBytes()`.

#### Global: correlación cruzada (y la FFT)

`computeCrossCorrelation` es una FFT de las dos series enteras: O(N) de memoria
por definición, y la ruta directa O(N·L) no se puede pagar (N = 20 M y
L = 5 M son 10¹⁴ productos). Igual que la FFT hoy, corre sobre **la selección
en memoria hasta un presupuesto** (`XCORR_MAX_ROWS`, propuesta 8 M filas por
serie), leída con `getRawColumnsRange`, y más allá lo dice con el mismo aviso
que la FFT. No es una herramienta por trozos y no se disfraza de una.

#### Hechos medidos para este diseño

DuckDB-WASM 1.32 (DuckDB 1.4.3); el CSV de 20 M filas / 360 MB de la 3b en
Node, y 5 M filas en Chromium con el bundle `eh` de la app:

| Qué | Medida |
|---|---|
| Escribir un sumidero `(rn, t, y)` por `insertArrowTable`, trozos de 262 144 | 20 M filas en 3,3 s (Node); 5 M en 1,0–1,4 s (Chromium) |
| Memoria del sumidero | 369 MB por 20 M filas, 221 MB tras `CHECKPOINT` (0,6 s); señal suave: 80 → 20 MB por 5 M |
| Leer un trozo por `rn` (*zone maps*) | 21 ms antes / 11 ms después del `CHECKPOINT`; 20 trozos al revés, 178 ms |
| Unión posicional CSV × sumidero, escaneo completo | `POSITIONAL_SCAN`; 2,4–2,7 s contra 2,1 s del escaneo simple; misma memoria |
| Unión posicional con una vista filtrada | `POSITIONAL_JOIN`: 4,1 s, +155 MB |
| Zoom sobre tabla × sumidero / dos sumideros / sumidero solo | 93 / 106 / 4 ms (archivo solo: 17 ms) |
| Agregar 100 k filas a un sumidero | 15 ms |
| OPFS desde DuckDB (`opfs://`, CSV) | escribir 5 M filas (126 MB) 6,2 s; releer 3,7 s. La base entera en OPFS: §10 |
| Kernels en JS, 20 M muestras | IIR adelante 1,3 s; fase cero 1,6 s; media móvil 0,4 s; picos 10,1 s; relleno 0,26 s |
| Extensión Parquet | **no viene en el bundle de DuckDB-WASM**: `duckdb_extensions()` la muestra `NOT_INSTALLED`; la app la sirve ella misma desde el build (§8) |

#### Plan por sub-fases

| Sub-fase | Qué | Costo |
|---|---|---|
| **4b-1** | El ejecutor, el sumidero en tabla con presupuesto y lectura por `_fromSql`, la forma incremental de la **media móvil** (y el detrend por media móvil), overlay con progreso y cancelación, sesión (re-ejecución), tests de borde de trozo, e2e. **Decidir base en OPFS o en memoria** midiendo las pasadas de la 3b y el escaneo de CSV bajo `memory_limit` (§10) | 2–3 días |
| **4b-2** | **Filtro IIR** hacia adelante (estado, huecos con el umbral de la 4a, avance) y de **fase cero** (sumidero de trabajo, vuelta al revés) | 1–2 días |
| **4b-3** | La familia sin estado en el pool de workers: **picos**, **rellenar faltantes**, reemplazo de outliers por interpolación, política *interpolar* de la integral; el tope de mirada hacia adelante — **hecha** | 2 días |
| **4b-4** | **Remuestreo** y **colapsar** como datasets lazy (`adoptTable`); correlación cruzada con presupuesto — **hecho** | 2–3 días |
| **4b-5** | Lo que la 4b-4 dejó: el desborde de los resultados, hecho con la **base en OPFS** en lugar de Parquet (web y escritorio), los resultados **conservados entre sesiones** (lo que el diseño pedía al escritorio con un Parquet temporal), la **actualización en vivo por continuación**, *completar marcas de tiempo* en lazy, el guardado de un dataset por trozos — **hecha**, ver "Implementado (fase 4b-5)" | 2 días |

Cada sub-fase es un PR con paridad bit a bit contra el kernel en memoria (el
mismo patrón que `scripts/test-lazy-data-tools.mjs`), y la 4b-1 deja la
infraestructura que las otras tres solo usan.

#### Riesgos propios de la 4b

- **Orden físico.** Todo — el stream, la alineación del sumidero, la unión
  posicional — asume que DuckDB devuelve las filas del archivo en su orden,
  como ya lo asumen la fase y las ventanas de la 3b (§8). En wasm sin hilos se
  cumple; `preserve_insertion_order=false` está puesto y no lo rompe hoy. Un
  test que compare `rn` con `ROW_NUMBER() OVER ()` tras la unión lo vigila.
- **Memoria de wasm.** Sumideros + búferes de DuckDB + el archivo que se
  escanea comparten 4 GiB. El presupuesto es una estimación; la 4b-1 tiene
  que medir el residente real en Chromium con un archivo grande y ajustar los
  24 B/fila. *Medido en la 4b-1: 7,3 B/fila para `(rn, y)` tras el
  `CHECKPOINT`; el presupuesto cuenta 16 (ver "Implementado (fase 4b-1)").* Con la base en OPFS (§10) el presupuesto lo aplica DuckDB
  (`memory_limit`) y los sumideros dejan de contar contra los 4 GiB; a cambio,
  ese límite acota también los escaneos y las pasadas de estadísticas, que hoy
  usan lo que haya.
- **Parquet y la red.** Los sumideros de desborde en web (si la base queda en
  memoria) dependen de la extensión Parquet, que la app ya sirve ella misma
  (§8). En escritorio dependen de ella para *leer*, no para escribir.
- **Reescribir kernels.** Es la parte con más riesgo de regresión; la
  mitigación es que la forma incremental conduce también el camino eager, así
  que los tests existentes fallan si algo cambia.

### Implementado (fase 4b-1): el ejecutor, el sumidero y la media móvil

**Media móvil** y **detrend por media móvil** en archivos lazy, sobre todas las
filas del archivo, bit a bit con el kernel en memoria. Es la primera
herramienta que no es SQL: el kernel corre en JS sobre el archivo leído por
trozos y escribe su salida a un sumidero.

**El kernel, en su forma incremental** (`createMovingAverage` en
`src/compute/kernels/moving-average.js`): `push(trozo)` devuelve las salidas
que ya puede dar, `flush()` el resto, y `push(trozo, true)` es las dos cosas
en un solo array. `computeMovingAverage` es el conductor de un solo `push`, y
el detrend por media móvil es la misma forma con `residual` (valor − media;
`used` son sus puntos de ajuste: `createMovingAverageDetrend` en
`detrend.js`). Lo que el diseño no había previsto: **la ventana depende del
largo de la serie** (una ventana más ancha que la serie se achica a ella), y
el largo no se conoce hasta el final. Solo importa cuando la serie es más
corta que la ventana, así que el kernel no da nada hasta haber recibido una
ventana entera de muestras; desde ahí la ventana es la pedida sea cual sea el
largo. Retiene una ventana de muestras, nada más.

**El ejecutor** (`runChunkedJob` en `src/data/chunk-executor.js`) lee con
`streamJobColumns`, entrega cada trozo al kernel y escribe lo que sale en el
sumidero, en la posición de su fila; las salidas van detrás de las entradas
(media ventana), así que las posiciones esperan en una cola. Progreso por
trozo y cancelación por `AbortSignal`, que corta el stream y borra el
sumidero. Del contrato del diseño quedan para la 4b-3 el solape y la mirada
hacia adelante (`overlap`, `lookahead`): la media móvil no los necesita.

**La alineación, distinta del diseño.** El diseño proponía que el stream
pidiera *todas* las filas del archivo (`allRows`). No sirve cuando la fuente
lleva ventanas (la media móvil de una derivada): la derivada se calcula sobre
las filas que sirven las consultas lazy (con tiempo, pasado el filtro del
perfil), y un stream de todas las filas no puede dar esos valores. Lo que se
hizo: el stream lee las filas que sirven las consultas, como siempre, pero
cada una con su **posición en el archivo leído** (`__omv_raw_rn`, un
`ROW_NUMBER() OVER ()` en streaming sobre la lectura cruda, antes del filtro y
de las ventanas: `_fromSql(…, { rawRowNumber: true })`). El escritor rellena
con filas NULL las posiciones que se salta, así que el sumidero tiene una fila
por fila del archivo; las filas del final que nadie sirve pueden faltar, y la
unión posicional las lee NULL.

**El sumidero** (`createSink` y `openSinkWriter` en `DuckDbSource`): una tabla
`<archivo>_sink_<n>(__omv_sink_rn_<n> BIGINT, "__omv_w_<hash>" DOUBLE)` en la
memoria del motor, escrita por `insertArrowTable` en trozos de 262 144 filas
por una conexión propia (el `rn` como Int32 mientras entra, NaN como NULL con
el mapa de validez de Arrow, ±∞ tal cual), y compactada con `CHECKPOINT` al
terminar. **Sin columna `t`**: el camino de lectura "solo el sumidero" del
diseño (4 ms por zoom) obligaría a cambiar cómo cada consulta obtiene el
tiempo; queda para cuando haga falta, y toda lectura pasa por la unión
posicional.

**Cómo se lee.** La columna del sumidero viaja en `_duckdbWindows` como una
ventana más (`sinkColumn` en `lazy-tool-sql.js`: nivel 0, con `sink: tabla`),
y la variable es `_duckdbExpr = "__omv_w_<hash>"`. Con eso las fórmulas, la
derivada, la integral y todo lo que ya propagaba ventanas la lleva consigo sin
código nuevo (el `_duckdbSinks` del diseño no hizo falta): el traductor de
fórmulas encuentra la columna por su nombre. `_fromSql` separa sumideros de
ventanas y arma `(SELECT * FROM <lectura cruda> POSITIONAL JOIN sumidero…)
WHERE <filtro del perfil>`, con las ventanas encima; `meta` guarda ahora
`readExpr` y `readWhere`. Con actualización en vivo la lectura cruda es la
lectura `UNION ALL` la tabla de filas agregadas: el caso que materializa,
como estaba previsto. Una variable cuyo sumidero ya no existe no tiene SQL
(`hasSqlValue`): conserva su resumen en vez de hacer fallar toda consulta del
archivo.

**Presupuesto.** `sinkBudgetBytes`, que la app toma del ajuste avanzado nuevo
*Resultados en memoria* (1024 MB por defecto; 0 es sin límite, como en los
demás límites de esa pantalla), cuenta los sumideros de todos los archivos a
`8 × (1 + columnas)` bytes por fila. Con el tamaño conocido (Parquet) el
trabajo se rechaza antes de leer nada; si no (un CSV no se cuenta al abrirlo),
el escritor se detiene al llegar, borra lo escrito y el panel explica qué
ajuste cambiar.

**En la app** (`lazy-data-tools-methods.js`): el selector ofrece la media
móvil y todos los métodos de detrend; la ventana se acota con las filas del
archivo cuando se conocen, no con las del resumen. El trabajo corre detrás del
overlay de la exportación, con "{n} de {total} filas" y Cancelar, que aborta
en el acto. Una ejecución que nadie pidió en ese momento — una sesión
restaurada, filas agregadas en vivo, una fuente editada — muestra el overlay
solo si dura más de un segundo, para que un archivo en vivo no haga aparecer
un diálogo en cada agregado. Los trabajos van en cola de a uno; uno superado
(editado, borrado, recargado mientras corría) se descarta. El sumidero de una
ejecución se compara con la fuente por una firma (la de las estadísticas de la
3b, más la herramienta y sus parámetros); si no coincide, el trabajo se
vuelve a correr y la variable lee el sumidero viejo mientras tanto.

**Ciclo de vida**, como lo pedía el diseño: el sumidero se borra al eliminar
la variable, al reemplazarlo una edición (después de reconstruir lo que lo
lee), al cancelar o fallar el trabajo, al cerrar o recargar el archivo. No
viaja en la sesión: al restaurar, la variable existe de inmediato con el
resumen vacío y el trabajo se vuelve a correr. La actualización en vivo
recalcula todo (la firma incluye las filas agregadas); seguir desde el estado
final es de la 4b-4.

Pruebas:

- `scripts/test-moving-average-chunks.mjs`: la forma incremental contra el
  bucle que reemplazó, copiado tal cual, en 1944 cortes (trozos de 1, 2, 7 y
  1000 filas y de tamaños al azar; series de 0 a 6000 muestras; ventanas de 2
  a 10⁹, inválidas y más anchas que la serie; huecos, ±∞ y sumas que
  desbordan), y el detrend por media móvil con sus puntos de ajuste. Falla si
  se recalcula la suma por trozo, si se emite antes de conocer la ventana, o
  si se suelta una muestra que todavía hay que restar.
- `scripts/test-lazy-sink-tools.mjs` (DuckDB-WASM en Node): bit a bit contra
  el kernel creada como la crea el panel (ventanas hasta 100 000 sobre 30 011
  filas, desbordes a ±∞) y por el ejecutor en trozos de 1, 777 y 5000 filas;
  un archivo con filtro de filas, filas sin tiempo y filas filtradas al final,
  y uno con eje generado; un zoom exacto; el plan con `POSITIONAL_SCAN` y sin
  `POSITIONAL_JOIN`, `ORDER_BY` ni `HASH_JOIN`; el `rn` del sumidero igual al
  `ROW_NUMBER() OVER ()` tras la unión (el test del riesgo "Orden físico");
  cadenas (media móvil de una derivada, derivada y fórmula de una media
  móvil, media móvil de una media móvil, dos sumideros en una consulta);
  cancelar antes y a mitad de camino, el presupuesto (por escritura y antes de
  leer), una edición y un borrado sin sumideros huérfanos; una sesión que
  vuelve a correr el trabajo, y el cierre del archivo que borra sus
  sumideros.
- `scripts/e2e-lazy-data-tools.mjs` (Chromium): media móvil y detrend por
  media móvil creados desde el panel con su overlay, zoom de 1001 filas
  exacto, y un Cancelar en el acto que no deja variable ni tabla.

Medido en Chromium con el bundle de la app (`node bench/lazy-sink-job.mjs`):

CSV de 20 M filas (359 MB) abierto en lazy por la entrada de archivos,
Chromium headless, un hilo. Tiempos en segundos; cada configuración en una
pestaña nueva.

| Qué | Memoria, sin límite | Memoria, 1 GiB | Memoria, 512 MiB | OPFS, 512 MiB | OPFS, 256 MiB |
|---|---|---|---|---|---|
| Abrir en lazy | 8,5 | 9,0 | 8,8 | 9,3 | 8,3 |
| `COUNT` | 2,4 | 2,5 | 2,7 | 2,3 | 2,6 |
| Cuartiles exactos (3b) | 20,6 | 20,2 | 22,8 | 20,4 | 21,9 |
| Sumas del detrend lineal (3b) | 12,0 | 10,4 | 10,3 | 11,0 | 11,1 |
| Umbral de huecos de la integral (4a) | 23,7 | 20,6 | 20,0 | 21,1 | 21,5 |
| **Media móvil, ventana 101: el trabajo entero** | **26,6** | 21,8 | 21,7 | 25,3 | 26,2 |
| Memoria del sumidero (20 M filas) | 145 MB | 145 MB | 145 MB | 152 MB | 152 MB |
| Zoom de 1000 filas con el sumidero | 4,4 | 3,9 | 3,7 | 4,3 | 5,0 |
| Refresco del resumen con el sumidero | 8,2 | 7,2 | 8,8 | 8,1 | 7,9 |

Y aparte, en memoria sin límite: un zoom de 1000 filas **sin** sumidero, 3,9 s
contra 4,3 con él. Un CSV lazy se recorre entero en cada consulta, con
sumidero o sin él (§8, "CSV re-escanea por consulta"): la unión posicional
agrega ~10 %. Con 2 M filas (34 MB) todo escala en proporción (el trabajo,
2,8 s); con un `memory_limit` de **61 MiB**, en memoria o en OPFS, el lector
de CSV no abre el archivo: pide bloques de 30,5 MiB (*could not allocate
block of size 30.5 MiB*).

Lo que dicen:

- **El trabajo cuesta lo que una pasada de la 3b**: ~0,8 M filas/s, del
  orden de los cuartiles o del umbral de huecos sobre el mismo archivo. Lo
  domina leer el CSV, no el kernel (0,4 s por 20 M filas, §"Hechos medidos").
- **El sumidero ocupa 7,3 B/fila** tras el `CHECKPOINT`: el `rn` se comprime a
  casi nada y los valores (5 decimales) bastante. El presupuesto cuenta
  16 B/fila, el doble: con el ajuste por defecto entran ~65 M filas según la
  cuenta y ~140 M de verdad para una señal así. Una señal con todos los
  dígitos de un double no se comprime (~8–9 B/fila), así que la cuenta se
  deja en 16: nunca promete lo que no hay.
- **Un `memory_limit` de 256 MiB a 1 GiB no cambia nada** de lo que ya
  funcionaba: el escaneo del CSV y las pasadas de la 3b y la 4a dan los
  mismos tiempos (±10 %). El que falla es uno mínimo (61 MiB). Ver §10 para lo
  que eso decide.

### Implementado (fase 4b-2): el filtro digital

**Filtro digital** en archivos lazy — hacia adelante y de fase cero, con
coeficientes escritos a mano o diseñados —, sobre todas las filas del
archivo, bit a bit con el kernel en memoria. Corre por el ejecutor y el
sumidero de la 4b-1; lo nuevo es el kernel incremental, una segunda pasada en
el ejecutor y la medición del eje de tiempo sobre el archivo entero.

**El kernel, en su forma incremental** (`src/compute/kernels/iir.js`):
`createForwardFilter` y `createZeroPhaseFilter`, con `push(trozo, tiempos,
final)` y `flush()` como la media móvil; `applyFilter` es el conductor de un
solo `push`. Entre trozos se lleva el estado de cada sección y la fila y el
tiempo de la última muestra finita, que deciden si un hueco reinicia el filtro (`expectedBetween`: las
filas que faltan o, con eje de tiempo, el tiempo del hueco sobre el paso
nominal, contra `restartGap`). Antes de reemplazar el kernel se comparó con el
`iir.js` anterior en 2775 casos, sin una diferencia; los tests que ya había
(`test:detrend-filter`, `test:filter-design`, `test:filter-echo`) pasan sin
tocarlos. Lo que el diseño no había previsto:

- **El paso del eje es el del archivo entero.** `expectedBetween` necesita
  `medianDt` y saber si el eje tiene paso nominal. `_lazyStepStats` es la
  pasada de `_lazySamplingGapThreshold` de la 4a generalizada a lo que
  devuelve `detectSamplingGaps`: el paso (una mediana exacta), si hay paso
  nominal, la razón si no lo hay (`tooFewSamples`, `nonMonotonic`,
  `irregularStep`), y los huecos con sus muestras faltantes. `_lazyAxisSteps`
  la guarda por archivo (tabla, filas agregadas en vivo, eje): un archivo la
  paga una vez. El filtro hacia adelante lee además el tiempo de cada fila del
  trozo (`withTime`); el de fase cero no, porque solo corta en las muestras no
  finitas.
- **El avance `D` es una etapa aparte** (`createAdvanceStage`). Con
  adelanto retiene las últimas `D` salidas de cada tramo hasta saber si el
  tramo sigue (salen corridas `D` filas) o se corta (salen NaN, como en
  memoria); con retraso es un anillo de `D` salidas. Retiene `D` muestras, nada
  más.
- **En fase cero solo los tramos largos van en dos pasadas.** Un tramo
  (muestras finitas contiguas) de hasta `LAZY_FILTER_MEMORY_ROWS` = 2²⁰
  muestras se junta y se filtra entero en memoria, con el mismo
  `filterSegmentZeroPhase` que el kernel en memoria (en el peor caso, el
  tramo de 8 MB y las copias que hace el kernel: ~50 MB de pico). Uno más largo — un archivo sin NaN es uno solo — hace la ida en
  streaming: el relleno `oddExtend` del frente sale de sus primeras
  `3 × orden + 1` muestras (las únicas que espera), el del final de un anillo
  de las últimas, y las salidas de la ida vuelven marcadas `deferred`. Con el
  cierre del tramo queda lo que la vuelta necesita para empezar: la ida sobre
  el relleno del final (`longStretches[s].forwardEnd`).

**El ejecutor, segunda pasada.** Las salidas `deferred` van a una **tabla de
trabajo** `<archivo>_work_<n>(rn, v)` (`createWorkTable`, `openWorkWriter`;
cuenta contra el presupuesto de los sumideros) y el sumidero recibe NaN en
esas filas mientras tanto. Al terminar la lectura, por cada tramo largo,
`kernel.backward(s)` recibe la ida del tramo de la última fila a la primera,
leída de la tabla de trabajo por rangos de `rn` de un trozo (262 144 filas)
en orden descendente (`openSinkUpdater.read`: un `ORDER BY rn` del rango,
dado vuelta en JS), y sus salidas reemplazan esas filas del sumidero con un
`UPDATE … FROM` acotado al rango (`write`). Distinto del diseño, que proponía
que la vuelta escribiera el resultado al revés: **la vuelta corrige el
sumidero en su lugar**, así que el orden físico de sus filas — del que depende
la unión posicional — no cambia, y un test lo vigila. La tabla de trabajo se
borra al terminar, al cancelar y al fallar. El overlay muestra la vuelta con su
propio texto (*Pasada hacia atrás: {n} de {total} filas*).

**El diseñador de filtros** en un archivo lazy diseña contra la frecuencia de
muestreo del archivo entero, no la del resumen en memoria: el resumen es una
muestra de filas y su espaciado no es el del archivo. La primera vez que el
panel la pide se mide en segundo plano (`_lazyAxisStepsNow`); mientras tanto
el panel dice que está midiendo el eje (`dataToolFilterDesignMeasuring`) y se
vuelve a sincronizar cuando llega. La nota sobre huecos o un eje irregular
(`_filterAxisNote`) sale de la misma medición.

**En la app** (`lazy-data-tools-methods.js`): el selector ofrece el filtro en
archivos lazy; el panel informa tramos, reinicios y muestras filtradas como en
memoria (los conteos del kernel quedan en el registro del sumidero y en
`dataTool`, `_lazyFilterDataTool`). La sesión, la cola, la firma, el
presupuesto y el ciclo de vida son los de la 4b-1.

Pruebas:

- `scripts/test-filter-chunks.mjs`: hacia adelante y de fase cero en trozos
  de 1, 3, 64 y 1000 muestras y de tamaños al azar, contra `applyFilter`, bit a
  bit y con los conteos que informa el panel: huecos de filas y de tiempo,
  reinicios, los tres estados iniciales, adelanto y retraso, desborde, las
  secciones de un Butterworth y un eco disperso de orden 150. Fase cero con
  `memoryRows` ∞, 1, 50 y 700 (1625 tramos en dos pasadas) y la vuelta también
  en trozos de todos los tamaños.
- `scripts/test-lazy-filter.mjs` (DuckDB-WASM en Node): `_lazyStepStats`
  contra `detectSamplingGaps` (eje regular con caídas, irregular, hacia
  atrás); 24 filtros hacia adelante y de fase cero creados como los crea el
  panel, contra el kernel en memoria; las dos pasadas por `runChunkedJob` con
  `memoryRows` y `chunkRows` chicos (297 tramos largos), el sumidero alineado y
  ninguna tabla de trabajo que quede; un Cancelar en la segunda pasada que
  borra el sumidero y la tabla de trabajo; un archivo con filtro de filas y uno
  con eje generado; la frecuencia del diseñador, la del archivo entero.
- `scripts/e2e-lazy-data-tools.mjs` (Chromium): un filtro diseñado
  (Butterworth pasabajos de 5 Hz a 100 Hz de muestreo, hacia adelante) y uno
  escrito a mano de fase cero, creados desde el panel, con el zoom exacto.

Medido en Chromium con el bundle de la app (`node bench/lazy-sink-job.mjs
--configs memory`; el mismo CSV de 20 M filas de la 4b-1, sin huecos: la fase
cero es un tramo del largo del archivo, en dos pasadas):

| Qué | Segundos |
|---|---|
| Paso del eje sobre el archivo entero (una vez por archivo) | 21,4 |
| Filtro hacia adelante (primer orden), el trabajo entero | 23,0 |
| Filtro de fase cero, ida y vuelta | 39,0 |
| *Para comparar:* media móvil, ventana 101 | 20,5 |
| *Para comparar:* umbral de huecos de la integral (4a) | 20,1 |

Memoria del motor: 291 MB antes del filtro de fase cero (la media móvil y el
filtro hacia adelante), 442 MB después: 151 MB, su sumidero; la tabla de
trabajo ya no está.

Lo que dicen:

- **El filtro hacia adelante cuesta lo que la media móvil**: una pasada de
  lectura del CSV (~0,9 M filas/s). El kernel no se nota (1,3 s por 20 M
  filas, §"Hechos medidos").
- **La vuelta de fase cero agrega ~16 s** a la ida: escribir 20 M filas a la
  tabla de trabajo, leerlas por rangos al revés y corregir el sumidero en su
  lugar. Es menos que una segunda lectura del CSV, que es lo que habría costado
  leer el archivo al revés.
- **El paso del eje se paga una vez por archivo** (lo guarda
  `_lazyAxisSteps`): el segundo filtro, y el diseñador, ya no lo miden. Es una
  pasada como el umbral de la integral, que mide lo mismo.

### Implementado (fase 4b-3): picos, relleno, reemplazo por interpolación e integral con *interpolar*

Las herramientas que leen el **vecindario** de una muestra y no el pasado
entero: el detector de **picos** (con reemplazo por NaN o por interpolación),
el reemplazo por **interpolación** de cualquier detector (también cotas e
IQR), **rellenar faltantes** con sus siete métodos, y la **integral** con la
política *interpolar* (los tres métodos). Todas corren por el ejecutor y el
sumidero de la 4b-1 sobre todas las filas del archivo, bit a bit con el kernel
en memoria. Con esto, **toda herramienta sobre una variable** está disponible
en un archivo lazy; quedan las de archivo (remuestreo, colapsar, correlación
cruzada: 4b-4).

**Dos adaptadores, en vez de reescribir los kernels**
(`src/compute/kernels/windowed.js`). El diseño pedía la forma incremental de
cada kernel; para esta familia no hace falta: una función sobre un array con
un *núcleo* — `compute(vista)` devuelve las salidas de las filas del núcleo,
dadas las filas que lo rodean — corre igual sobre la serie entera (un solo
núcleo) que sobre un archivo por trozos. Las funciones de array
(`fillMissingValues`, `computeIntegral`) son esa única llamada, así que la
paridad sigue siendo por construcción y los tests que ya existían las protegen.

- **Solape fijo** (`createOverlapKernel`): cada trozo es un núcleo que recibe
  `before` filas guardadas antes y `after` leídas después. Lo usa el detector
  de picos, con `half + 2·maxRun + 2` filas a cada lado: la ventana de la
  mediana y la MAD (`half` = 25), más lo que el filtro de rachas lee alrededor
  de una racha de hasta `maxRun` candidatos (≤ 16), que puede expandirse otro
  `maxRun`. Con eso, `detectSpikeOutliers` sobre el núcleo y sus alrededores
  da para cada fila del núcleo lo que da sobre la serie entera: la ventana de
  una fila es un multiconjunto, y una racha más larga que `maxRun` se descarta
  de un modo u otro (`detectSpikeWindow` en `outliers.js`; la prueba lo
  verifica en 420 cortes). `compute` puede devolver una promesa y hay hasta
  `depth` núcleos **en vuelo**: así los núcleos corren en el **pool de
  workers** que ya existía (`dataTool:spikeWindow` en `compute-worker.js`,
  tres a la vez), solapados con la lectura del CSV, y lo que `push` devuelve son
  las salidas que ya llegaron, en orden. Sin workers (Node, `file://`) corre en
  línea.
- **Mirada hacia adelante** (`createLookaheadKernel`): `compute` recibe todo
  lo guardado y leído hasta ahí y dice cuántas filas **asienta** (`settled`) y
  desde dónde hay que **conservar** (`keepFrom`: el vecino del que se tiende el
  próximo puente, la ventana de suavizado). Un hueco se asienta entero cuando
  la muestra finita que lo cierra está a la vista — con las muestras que el
  método lee después de ella: tres a cada lado en pchip y akima, la ventana en
  *smooth* —; hasta entonces espera. Lo usan el relleno (`createMissingFiller`
  en `interpolate.js`), el reemplazo por interpolación de los outliers
  (`interpolateFlaggedWindow`: la recta entre las muestras finitas vecinas,
  la misma aritmética de `interpolateOutliers`) y la integral
  (`createCumulativeIntegral` en `integral.js`, con estado: el acumulador, la
  fila anterior y la última muestra finita viajan entre llamadas). Corre en el
  hilo principal, en orden.
- **El tope** (`LOOKAHEAD_MAX_ROWS` = 2²² = 4 M filas; 32 MB por columna): lo
  que un kernel puede esperar hacia adelante, y lo que puede guardar hacia
  atrás. Al llegar, la vista se corta y lo dice (`truncatedEnd`,
  `truncatedStart`): un hueco más largo que el tope **no se tiende** — el
  relleno lo deja como está y lo cuenta como omitido (una vez, aunque lo
  atraviesen varios núcleos), la integral no agrega nada a lo largo de él
  (entero, aunque su final llegue a verse después), un outlier cuyo vecino
  finito está más allá queda en NaN —, y pchip/akima con menos vecinos a la
  vista degradan a la secante, como en los bordes de la serie. Es la única
  diferencia con el camino en memoria, y solo aparece con huecos de más de 4 M
  muestras.

**El reemplazo por interpolación, en dos etapas.** Encontrar la muestra
finita *no outlier* más cercana depende de la detección, así que el detector
no puede saber de antemano hasta dónde mirar. Se separó: la etapa 1 (solape
fijo, en workers) devuelve la columna con NaN en los outliers y un **byte por
fila** que los marca (`aux`); la etapa 2 (mirada hacia adelante, en línea)
interpola las filas marcadas entre las muestras finitas vecinas. Cotas e IQR
con interpolación entran por la etapa 2 directamente: la cerca se evalúa sobre
cada muestra del trozo (los cuartiles de IQR son los exactos de la 3b, una
pasada antes del trabajo). IQR con NaN sigue siendo SQL; cotas con NaN siguen
su camino de la fase 1.

**Qué lee cada herramienta del eje**, medido una vez por archivo
(`_lazyAxisSteps`, la pasada de la 4b-2, que ahora devuelve también
`usableAxis`): la integral, el paso nominal → el umbral de huecos de filas,
como `detectSamplingGaps` sobre el array; el relleno, si el eje es **finito y
nunca retrocede** (`interpolationCoordinates` en memoria: con un solo paso
atrás, toda la serie interpola por número de fila, y la nota lo dice). El
diseñador y el filtro ya pagaban esta pasada.

**En la app** (`lazy-data-tools-methods.js`, `data-tools-methods.js`): el
selector ofrece *rellenar faltantes*; outliers ofrece los dos métodos del menú
y los dos reemplazos; la integral las tres políticas; los controles de cada
herramienta se habilitan como en memoria. `_isLazySinkToolConfig` manda al
sumidero el relleno, la integral con *interpolar*, picos, y cualquier outlier
con interpolación; la firma del sumidero incluye ahora método y reemplazo (un
cambio de NaN a interpolación es otra corrida). `dataTool` lleva lo que lleva
en memoria (conteos del relleno, de la integral, `outlierCount`,
`replacement`), y el panel muestra el mismo número y la misma nota
(`_lazySinkCount`, `_lazySinkNote`). El estado en vivo del relleno ("rellenaría
*n* muestras") no se lee del resumen — es una muestra de las filas — sino que
dice que se cuenta al correr. Las fuentes: cualquier variable con SQL propio,
salvo cotas con NaN, que siguen pidiendo una columna del archivo.

**Un error que apareció en el camino, en los dos modos**: una cota vacía
(`null`, "sin máximo") se leía como **0** — `Number(null)` es 0 y
`Number.isFinite(0)` — en el kernel (`detectBoundsOutliers`), en el predicado
SQL (`_boundsPredicateSql`) y al normalizar una definición
(`_normalizeOutlierParams`). Un mínimo sin máximo marcaba todo lo positivo.
Corregido en los tres lugares (`boundValue`): una cota vacía es una cota
abierta.

Pruebas:

- `scripts/test-window-chunks.mjs`: los dos adaptadores contra las funciones
  de array, bit a bit, en trozos de 1, 2, 7, 64, 1000 filas y de tamaños al
  azar: picos a todas las sensibilidades con NaN e interpolación, con huecos,
  rachas, picos junto a huecos, ±∞, y los núcleos respondiendo tarde y en
  desorden como un pool (420 corridas); cotas e IQR con interpolación; el
  relleno con los siete métodos, límites de hueco, bordes, eje regular, con
  jitter, con timestamps repetidos y por índice, con los conteos del panel
  (11 484 corridas); la integral con las tres políticas, tres métodos, ejes
  numérico, calendario e índice, filas faltantes y huecos (3150 corridas); y
  los topes: el hueco más largo que el tope no se tiende, y los conteos lo
  dicen.
- `scripts/test-lazy-window-tools.mjs` (DuckDB-WASM en Node): creadas como
  las crea el panel, contra `_buildDataToolResult` sobre los arrays en memoria,
  con los campos de `dataTool`, el conteo y la nota: 20 corridas de outliers
  (picos a cuatro sensibilidades × dos reemplazos × dos columnas, cotas e IQR
  interpolados, IQR con NaN como SQL), 28 de relleno (siete métodos × límites y
  bordes) más un eje que retrocede (número de fila, y la nota), 12 integrales
  con *interpolar*; las tres herramientas por `runChunkedJob` en trozos de 1,
  777 y 5000 filas con el sumidero alineado con el archivo; un archivo con
  filtro de filas y filas sin tiempo y uno con eje generado; cancelar sin
  dejar sumidero; una edición que cambia el reemplazo vuelve a correr y borra
  el sumidero viejo.
- `scripts/e2e-lazy-data-tools.mjs` (Chromium): el selector ofrece todas las
  herramientas sobre una variable y ninguna de archivo; outliers por picos con
  interpolación (los núcleos en el pool de workers), la integral con
  *interpolar*, y el relleno con pchip, creados desde el panel, con sus
  conteos, dibujados desde el archivo.
- Los tests que ya existían de los kernels (`test:compute-kernels`,
  `test:interpolate-regrid`, `test:integral-analysis`, `test:data-tools`)
  pasan sin tocarlos: `fillMissingValues` y `computeIntegral` conducen ahora
  las formas por trozos, y dan los mismos bits.

Lo que cambió respecto del diseño: el relleno y la integral no van al pool de
workers — cuestan 0,26 s y menos de un segundo por 20 M filas (§"Hechos
medidos"), y su mirada hacia adelante es variable, que en un worker exigiría
ir y volver por trozo —; va solo el detector de picos, que es el que cuesta
(10 s por 20 M). El solape de los picos es `half + 2·maxRun + 2` y no
`25 + 16`: la expansión de una racha puede recorrer `maxRun` filas más allá de
los `half` que lee el filtro. Y la integral con *interpolar* no es "un kernel
con estado más": es el mismo `createCumulativeIntegral` que conduce
`computeIntegral` en memoria para las tres políticas.

### Implementado (fase 4b-4): remuestreo y colapsar como datasets lazy, correlación cruzada con presupuesto

Las tres herramientas de archivo. Con ellas, **toda herramienta de datos**
está disponible en un archivo lazy, y da lo que da en memoria.

**Remuestreo y colapsar timestamps repetidos** producen otro eje, y la app ya
había decidido que eso es **otro archivo** (`data-tool-sampling.md` §5). En
lazy, ese archivo es **un archivo lazy más**: el kernel recorre la fuente por
trozos y escribe sus filas `(t, col, col, …)` a una **tabla de dataset**
(`DuckDbSource.createDatasetTable`, `openDatasetWriter`,
`src/data/chunk-executor.js` `runDatasetJob`), y al terminar la tabla se
**adopta** como archivo lazy propio (`adoptDatasetTable`: el `{ metadata,
variables, tree, _duckdb }` que arma el cargador para un archivo, con el
resumen muestreado de la tabla, el conteo de filas exacto y la tabla como
relación de toda consulta). Desde ahí es un archivo lazy como cualquier otro:
zoom exacto, exportación, todas las herramientas de datos (la derivada de un
remuestreo es SQL sobre su tabla; un remuestreo del remuestreo es otra
tabla), y en el árbol, la lista de archivos y la tabla de transformaciones es
un *derived dataset* con su receta (`entry.derivedDataset`), editable,
recalculado al recargar la fuente y guardado en sesión como receta. Mientras
el trabajo corre, la tabla es un sumidero del archivo fuente — cancelado o
fallido se borra con los demás; cerrar la fuente a mitad de camino lo borra
—; adoptada, pasa a ser el "sumidero" propio del dataset, y `release`
(cerrar el dataset, reemplazarlo por una edición) la borra. **Cuenta contra el
presupuesto de resultados** (`lazyResultsMb`): para un remuestreo el tamaño
se conoce antes de leer nada — la grilla tiene `count` puntos — y el trabajo
se rechaza antes de empezar si no entra; para un colapsar se estima `filas −
repetidos`, y el escritor se detiene al llegar.

**Los kernels, en forma incremental**, bit a bit con las funciones de array
(`scripts/test-dataset-chunks.mjs`: 1296 cortes del remuestreo, 150 del
colapsar):

- `createResampler(layout, params, { columns })` en `regrid.js`: `push(x,
  columnas)` recibe los tiempos y las columnas de un trozo y devuelve `{ t,
  columns }`, los puntos de la grilla que ya puede colocar. La grilla no se
  materializa: `resampleGridLayout` decide `first`, `last`, `step`, `count`
  y si la define el *span* (modos *count* y *complete*) o el *step*, y
  `resampleGridValue(layout, i)` coloca el punto `i` con la misma aritmética
  que `buildResampleGrid` (que ahora la llama). La grilla *calendar* (un valor
  por día, semana, mes o año UTC, #585) lleva en el *layout* el período y el
  comienzo del primero, y coloca cada comienzo sin materializarlos; su bin es
  `[comienzo, comienzo siguiente)` y un bin está completo cuando hay una
  muestra pasado ese borde (`scripts/test-resample-calendar.mjs`, en trozos
  de 1, 2, 3, 7, 97… filas; `scripts/test-lazy-datasets.mjs` contra memoria). Cada pedazo de grilla se
  remuestrea con el propio `resampleValues` sobre las filas guardadas y
  leídas: un método puntual necesita las **dos muestras siguientes** al punto
  (el par que lo encierra y la vecina que lee la pendiente cúbica), y guarda
  hacia atrás las dos anteriores al par; un *bin* necesita una muestra pasado
  su borde derecho, y guarda desde la primera a partir de su borde izquierdo.
  Dos parámetros nuevos de `resampleValues`, para quien le pasa **un pedazo**
  de grilla: `gridStep` (el ancho de los bins es el paso de la grilla entera,
  no el de dos puntos del pedazo) y `closeLastBin` (solo el último bin de la
  grilla entera cierra su borde derecho). Los conteos (`emptyCounts`,
  `bridgedCounts`, `gapLeftCounts`) se suman por columna.
- `createCollapser({ aggregate }, { columns })` en `collapse-repeats.js`: una
  racha puede cruzar dos trozos y se lleva abierta hasta que llega otro
  sello (o el final); las sumas se hacen en el orden de las filas, como
  `aggregateRun`; una racha de una fila es esa fila, con lo que tenga.

**El eje, medido sobre el archivo entero.** `_lazyStepStats` (4a/4b-2)
devuelve ahora también las **filas** servidas, los **sellos repetidos** (pasos
iguales a cero) y los tiempos **no finitos**, en la misma pasada.
`_lazyRealAxisSteps` (`lazy-dataset-methods.js`) la corre sobre la columna de
tiempo real del archivo sea cual sea el modo en que el panel lee el eje —un
eje leído por índice se remuestrea igual sobre sus tiempos reales, como en
memoria—, y un eje generado cuenta las filas. De ahí salen el *span* (los
extremos `MIN`/`MAX` que el cargador ya guarda; para un eje generado, `0` y
`filas − 1`), el paso nominal (la mediana exacta: `medianStep` es la misma
definición), los huecos, los repetidos y el largo. El panel lee todo eso:
el resumen del remuestreo (`_resamplePlan`) y del colapsar
(`_collapsePlan`), el Δt detectado, la nota de huecos, el largo y el Δt de la
correlación; mientras la medición no está, dice que está midiendo
(`dataToolLazyMeasuringAxis`) y se vuelve a sincronizar cuando llega. Lo que
`resampleSourceAxis` rechaza sobre un array —un tiempo no finito, un paso
atrás— se rechaza con los mismos códigos sobre la pasada.

**La correlación cruzada** no es una herramienta por trozos y no se disfraza
de una: es una FFT de las dos series enteras. Sobre un archivo lazy lee **las
dos columnas enteras a memoria** (`_computeLazyXcorrInputs`, detrás del
overlay con Cancelar), hasta `LAZY_XCORR_MAX_ROWS` = 8 M filas (128 MB para
las dos), y corre el mismo kernel; un archivo con más filas se rechaza con la
razón (`dataToolXcorrLazyTooLarge`: remuestrear a un Δt más grueso primero).
El eje de retardos sale del paso medido sobre el archivo entero
(`_lazyXcorrAxis`), no del resumen. El dataset resultante es chico (2·L + 1
retardos) y sigue siendo un archivo en memoria, como antes.

**En la app**: el selector ofrece las tres herramientas en archivos lazy;
`_computeResampleDataset`, `_computeCollapseDataset` y `_computeXcorrDataset`
despachan a la rama lazy, así que editar, recargar la fuente y restaurar una
sesión pasan por el mismo camino (el nombre del dataset viaja hasta el overlay
del trabajo). El botón *guardar a disco* de un dataset lazy escribe el CSV
leyendo su tabla (`_lazyDatasetCsvBytes`, con tope de 60 M celdas como el
de los datasets en memoria; `saveInMemoryFile` espera la promesa). Un
proyecto con archivos lazy sigue rechazándose (fase 5): el dataset es uno de
ellos.

Lo que cambió respecto del diseño:

- El modo *completar timestamps faltantes* del remuestreo **no se ofrece** en
  lazy: su promesa ("todo paso es múltiplo entero de un Δt") se juzga con
  `detectRegularSampling` sobre el array en memoria, y el resumen es una
  muestra. El panel lo decía (`dataToolResampleCompleteLazy`). *Hecho en la
  4b-5*: una pasada SQL lo juzga sobre el archivo.
- El tope de 20 M puntos de la grilla no aplica en lazy (`planResampleGrid`
  acepta `maxPoints`); lo que acota es el presupuesto de resultados.
- El CSV de un dataset lazy se construía en memoria con tope, no por el
  stream de exportación de la fase 2 como proponía el diseño. *Hecho en la
  4b-5*: por trozos, en partes de `Blob` como la exportación.

**Lo que quedaba de la 4b-4 original — hecho en la 4b-5** (sección "Implementado (fase 4b-5)"):

- **Los sumideros de desborde a Parquet** (OPFS en web, nativo en escritorio).
  La base sigue en memoria con presupuesto, como se decidió en la 4b-1 (§10):
  con el ajuste por defecto entran ~65 M filas de resultados, y el presupuesto
  rechaza o detiene lo que no entra con un mensaje que dice qué ajuste
  cambiar. OPFS y Parquet no se pueden verificar en este entorno (la
  extensión Parquet no se puede bajar, §8), y lo que los motivaba —no perder
  un resultado grande— lo cubre el presupuesto a costa de rechazarlo. Vuelve
  cuando un usuario lo pida con un caso.
- **La actualización en vivo por continuación.** Hoy un archivo que crece
  vuelve a correr el trabajo entero: la firma del sumidero incluye las filas
  agregadas (4b-1). Seguir desde el estado final del kernel es una
  optimización, no una diferencia de resultado, y los archivos en vivo son
  chicos por naturaleza.
- Reutilizar en escritorio un Parquet temporal si la huella de la fuente
  coincide: depende del punto anterior.

Pruebas:

- `scripts/test-dataset-chunks.mjs`: el remuestreador contra `runResample`
  en trozos de 1, 2, 7, 64, 1000 filas y al azar: todos los métodos × modos de
  grilla × políticas de huecos, eje con jitter, caídas y sellos repetidos,
  huecos y ±∞ en los valores, dos columnas, la grilla, los valores y los
  conteos (1296 corridas); un pedazo de bins con `gridStep` y `closeLastBin`
  es el pedazo de la llamada entera; el colapsador contra
  `runCollapseRepeats` con los cinco agregados, rachas que cruzan trozos, NaN
  y ±∞ en una racha, un sello no finito (150 corridas).
- `scripts/test-lazy-datasets.mjs` (DuckDB-WASM en Node): la medición del
  eje (filas, extremos, paso, repetidos, huecos, la sincronización del panel);
  33 remuestreos creados por `_computeResampleDataset` contra el dataset en
  memoria — grilla, columnas, conteos, metadata, etiquetas —, un eje
  calendario y un eje generado; el colapsar con los cinco agregados y el
  resumen del panel; la correlación cruzada contra el kernel en memoria (eje
  de retardos incluido) y el rechazo por presupuesto; el dataset como archivo
  lazy (zoom, una derivada sobre él, un remuestreo del remuestreo, el CSV con
  todas sus filas, registrado con su receta, liberado con su tabla); cancelar y
  el presupuesto sin dejar tabla.
- `scripts/e2e-lazy-data-tools.mjs` (Chromium): el selector ofrece todas las
  herramientas; un remuestreo (media, Δt 0,1 s: 42 000 filas), un colapsar
  (430 sellos repetidos) y una correlación cruzada creados desde el panel sobre
  el archivo lazy; los dos primeros son datasets lazy leídos de su tabla, el
  tercero en memoria.

### Implementado: histograma exacto

El histograma de un archivo lazy cuenta **todas las filas del archivo**, no
las ~10 000 del resumen, y sus barras son las del histograma en memoria: las
mismas estadísticas, los mismos bordes, los mismos conteos. Su CSV
(`src/utils/histogram-export.js`) son esas barras — límites, conteo,
porcentaje y densidad —, así que también es el mismo en los dos modos
(`npm run e2e:lazy-histogram`).

El histograma en memoria lee los valores transformados de cada traza
(`_getTransformedVariableData`: recorte, desplazamiento de tiempo, ganancia,
offset, signo), los corta a la selección por el tiempo transformado
(`_histogramSamplesForTrace`) y corre el kernel de `src/utils/histogram.js`:
estadísticas finitas con cuartiles (exactos hasta
`HISTOGRAM_EXACT_QUANTILE_MAX_N` = 2 M valores finitos, una muestra por paso
fijo por encima), bordes compartidos y conteos. En lazy pasa lo mismo sobre el
archivo leído en orden, por trozos (`src/plots/methods/histogram-lazy-methods.js`):
cada trozo se transforma con la función que ya usan la FFT y el plano de
fase lazy para las filas leídas del archivo (`_transformFetchedPhaseTrajectory`),
se corta a la selección con la misma comparación (`lo ≤ t ≤ hi`), y va a la
misma aritmética. Los conteos son sumas de enteros y los cuartiles salen de la
misma muestra ordenada igual, así que no hay redondeo que difiera.

Pasadas sobre el archivo, cada una un stream por archivo con todas las
variables que leen sus trazas:

1. **Estadísticas**: filas en la selección, finitas, mínimo y máximo; y los
   valores finitos mismos mientras no pasen del límite de cuartiles. Si no
   pasan, no se lee nada más: los cuartiles y los conteos salen de ellos.
2. Solo con número de bins **automático** y más de 2 M valores finitos: la
   muestra por paso fijo que toma el kernel en memoria, para los cuartiles.
   Cuando esos cuartiles eligen el ancho (Freedman-Diaconis), la línea de
   estado lo dice («cuartiles de una muestra de 2 000 000 valores», con la
   explicación en su tooltip), en memoria y en lazy: los conteos no cambian.
3. Solo por encima del límite: los **conteos**, contra los bordes compartidos.

Un archivo cuyo eje mostrado es un número de fila (eje generado) se lee
entero, para que cada fila tenga su índice; cualquier otro se lee sobre el
rango de origen al que la selección corresponde
(`_sourceRangeForDisplayRange`), ensanchado un pelo para que el corte exacto
se haga sobre el tiempo transformado, como en memoria. El dominio de la
selección llega a los extremos del archivo (de la metadata), no a los del
resumen. Una traza de un archivo en memoria y otra de uno lazy conviven en el
mismo panel con bordes compartidos. Una señal que existe solo en el resumen
(sin SQL propio) se rechaza con aviso; una fórmula o la salida de una
herramienta de datos sobre el archivo se histograma exacta. El recálculo es
asíncrono: el estado del panel dice cuántas filas va leyendo, y un recálculo
nuevo cancela el anterior.

**Un error encontrado en el camino**, por el bench de 20 M filas: crear
*límites duros* sobre un archivo lazy fallaba con `this._detectBoundsOutliers
is not a function`. El método se había perdido en una refactorización
(`586e8af`, 17 de octubre) y sus cuatro llamadores quedaron. Restaurado y
cubierto por `test:lazy-data-tools`.

Pruebas:

- `scripts/test-lazy-histogram.mjs` (DuckDB-WASM en Node): contra el camino
  en memoria tomado de `histogram-methods.js` tal cual: 80 histogramas — cinco
  modos de bins (automático, por cantidad, por ancho, con rango de valores
  manual), cuatro rangos (todo, una selección entre muestras, una con bordes
  sobre muestras, una más allá de los extremos), con y sin todas las
  transformaciones —; con el límite de cuartiles bajado, la muestra por paso
  fijo y la pasada de conteo, también con desborde por ambos lados, y el
  límite exactamente en `n` y en `n − 1`; dos archivos en un panel; una
  fórmula sobre el archivo; una señal solo del resumen rechazada; un eje
  generado; cancelar; el dominio de la selección. Cuatro errores inyectados a
  propósito (un borde del corte, el límite de cuartiles, el paso de la
  muestra, el desborde) los detecta cada uno.
- `scripts/e2e-lazy-histogram.mjs` (Chromium): un CSV de 12 MB abierto en
  lazy, un panel pasado a Histograma: las barras suman los 419 650 valores
  finitos del archivo y el resumen cuenta los huecos, con el archivo entero y
  con una selección; sin avisos ni errores de página.

### Implementado: estadísticas del panel exactas

El botón Σ (en el escritorio, la barra del panel; en el teléfono, "Estadísticas"
en la hoja Plot) imprimía mínimo, máximo, media, RMS y la cantidad de huecos
de cada señal calculados con `seriesStats(_getTransformedVariableData(…))`. En
un archivo lazy esos arreglos son el resumen: las cifras parecían correctas y
no lo eran (otra media, otro total), sin ningún aviso. El defecto no estaba
anotado en la tabla de arriba.

Ahora, para las señales de un archivo lazy, `_showPanelStats` lee el archivo
(`src/plots/methods/stats-lazy-methods.js`, `_lazyPanelStats`) con la misma
pasada que el histograma exacto (`_lazyHistogramPass`, sin selección: el
archivo entero, con el recorte, el desplazamiento, la ganancia, el offset y el
signo de `_transformFetchedPhaseTrajectory`), y cada trozo va al mismo kernel:
`seriesStats` es ahora `createSeriesStatsAccumulator` alimentado de una vez, y
la pasada lo alimenta trozo a trozo en el mismo orden, así que las sumas son
las mismas, bit a bit. Un stream por archivo con todas sus variables. El eje
de tiempo también puede ser una fila de Σ (un 2D de una señal contra el
tiempo): no se lee como columna, se toma el tiempo transformado que trae cada
trozo; pedido solo, cualquier columna del archivo trae las filas.

Mientras lee, el panel de espera compartido (`onBusyOverlay`) cuenta las filas
leídas, y su **Cancelar** aborta el stream al instante (el `token` del panel
dispara un `AbortController`); cancelado, no se muestra nada, tampoco si el
último trozo ya había llegado. Un error de lectura se dice
(`statsLazyReadFailed`) y no imprime cifras. Una señal que existe solo en el
resumen (sin SQL propio) no se suma desde él: se nombra debajo de la tabla
(`statsLazyOverviewOnly`); una fórmula o la salida de una herramienta de datos
sobre el archivo se calcula exacta. Las señales de archivos en memoria siguen
por el camino de siempre, en el mismo panel.

Pruebas:

- `scripts/test-lazy-panel-stats.mjs` (DuckDB-WASM en Node): contra
  `seriesStats(_getTransformedVariableData(…))` sobre las filas en memoria,
  con `Object.is`: 18 paneles — una señal con huecos y ±∞, otra simple, el eje
  de tiempo solo y junto a una señal, una variable repetida — sin
  transformaciones, con todas, y con un recorte más allá de los extremos y
  ganancia negativa; dos archivos; una fórmula sobre el archivo; una señal
  solo del resumen dejada fuera; un eje generado, con y sin transformaciones;
  el acumulador por trozos de 1 a 5 000 contra el kernel entero; las filas
  informadas; cancelar (también después del último trozo). Comprueba además
  que el resumen habría dado otra media.
- `scripts/e2e-lazy-histogram.mjs` (Chromium): en el CSV de 420 000 filas
  abierto en lazy, Σ sobre la serie temporal imprime el mínimo, el máximo, la
  media, el RMS y los 350 huecos de todas las filas, calculados en Node.

### Implementado: heatmap y perfil temporal exactos

Los dos análisis calendario ya se calculaban en SQL sobre todas las filas de
un archivo lazy (`getCalendarHeatmapAggregates`, `getTemporalProfileAggregates`,
fase 3a), y una señal derivada con SQL propio — una derivada por ventanas, una
media móvil leída de su sumidero, una integral, una fórmula, también con
`diff()` — entraba por el mismo `_fromSql` que el resto de las consultas. Lo
que no era igual al modo estándar estaba en el **eje**, no en los valores:

- Un archivo lazy cuyo eje calendario es **generado desde una fecha de origen**
  (filas × Δt: un CSV sin columna de tiempo, o una columna de tiempo que el
  usuario reindexó) el heatmap lo trataba como en memoria y lo dibujaba
  **desde el resumen** (`traceIsLazy` lo excluía a propósito), 10 000 filas en
  silencio; el perfil lo rechazaba (`generatedTime`) o, peor, agregaba por la
  columna de tiempo detectada mientras el panel mostraba otro eje. Un eje
  **numérico promovido a calendario** (origen + segundos × 1000) se rechazaba
  en los dos.
- Los avisos decían *"aún no disponible para archivos lazy"* en caminos que ya
  eran exactos, y una clave muerta (`heatmapLazyIntegralUnsupported`) seguía en
  las cuatro traducciones.

Ahora el panel le pasa a la consulta **el eje que muestra, como SQL en ms de
época** (`PlotManager._lazyCalendarTimeSql`): la columna datetime tal cual; para
un eje generado, `origen + ((fila × Δt) × 1000)` con la fila como ventana
`ROW_NUMBER()` sobre el archivo (la misma que numera `streamColumns`), operación
por operación como `_generatedIndexDisplayTime`; para un eje numérico promovido,
`origen + (t × 1000)`. Las dos consultas agrupan por él (`options.timeSql`,
`_calendarTimeSql` en `duckdb-source.js`), llevan sus ventanas en el `FROM` y lo
incluyen en su clave de caché; sin la opción, la columna datetime del archivo,
como antes. Un eje que no se muestra como calendario (índice, tiempo
transcurrido, segundos) se rechaza con el mismo texto que en memoria
(`heatmapCalendarRequired`, `temporalProfileCalendarRequired`), y una señal que
existe solo en el resumen se deja fuera con el texto del histograma.

Para colocar ese eje hace falta **cuántas filas tiene el archivo**: un CSV
abierto como vista no se cuenta al cargar (sería otra pasada entera), y sin la
cuenta el resumen de un archivo reindexado se dibujaba comprimido en sus
primeras 10 000 filas y el dominio de los paneles llegaba hasta ahí. Los tres
paneles (heatmap, perfil, histograma) cuentan una vez (`_ensureLazyRowCount`,
un `COUNT(*)` sobre las filas que sirve toda consulta lazy) antes de la primera
pasada cuando el eje es el número de fila y la cuenta falta, y `setFileTransform`
la pide al reindexar y redibuja los paneles del archivo; el dominio de un
archivo lazy es su extensión real en el eje mostrado (`_lazyTimeExtent`,
compartido por los tres), no la del resumen.

**Tres diferencias entre modos que la prueba de paridad encontró**, corregidas:

- La consulta lazy del perfil **ignoraba *fines de semana combinados***: el
  panel lo pedía, el SQL devolvía sábado y domingo por separado.
- Con una selección, el camino en memoria **cortaba los arrays y le decía al
  kernel que no había selección**: un día en el que la selección entra a las
  07:30 contaba como completo, y en lazy (y en el kernel con el rango) como
  parcial. Ahora el camino en memoria pasa los bordes de la selección —no
  descarta ninguna fila, ya están cortadas— y los dos modos coinciden.
- Multianual sin filas en el rango: lazy devolvía un bin **1970** (el año de la
  época 0, `Number(null)`), en memoria ninguno.

Y una fragilidad vista en la e2e: `Plotly.Plots.resize` **lanza** (no rechaza)
sobre un gráfico que no se muestra; una reconstrucción del panel durante un
render en vuelo lo provocaba. Los tres módulos pasan por `_resizePlotlyDiv`,
que no redimensiona lo que no está conectado o visible.

Pruebas:

- `scripts/test-lazy-heatmap-profile.mjs` (DuckDB-WASM en Node): la columna, la
  derivada, la media móvil (sumidero), la integral y dos fórmulas creadas como
  las crea la app sobre el archivo lazy, contra `buildCalendarHeatmap` /
  `buildTemporalProfile` sobre todas las filas transformadas por
  `_transformFetchedPhaseTrajectory`: 72 heatmaps (seis agregaciones, integral
  incluida, dos modos, tres rangos, con y sin recorte, desplazamiento,
  ganancia, offset y signo) y 36 perfiles (los seis períodos, por tipo de día
  con fines de semana combinados, descartando incompletos); una señal solo del
  resumen dejada fuera y nombrada; un eje no calendario rechazado; una columna
  datetime reindexada desde un origen (la cuenta de filas y la extensión
  incluidas), un archivo sin columna de tiempo con eje generado, un eje
  numérico promovido a calendario con signo y desplazamiento. Un eje corrido
  un minuto a propósito lo detecta.
- `scripts/e2e-lazy-heatmap-profile.mjs` (Chromium): un CSV de 14 MB con
  fechas abierto en lazy, una derivada creada desde Herramientas de datos y
  dibujada con `a`; en Heatmap y en Perfil temporal las celdas cuentan las
  300 000 filas del archivo y sus 299 750 valores finitos, sin avisos; el eje
  reindexado desde 2024-01-01 a 1 min pone las filas de enero a julio de 2024
  en los dos paneles; sin errores de página.

### Implementado: la fila del heatmap sigue el paso de muestreo

La geometría *Día × hora* tenía la fila fijada en una hora. Sobre un archivo
escrito cada tres horas —el ejemplo ERA5 que viene con la app, y cualquier
reanálisis— eso deja **dos filas vacías de cada tres**: el lector ve unas
rayas que no están en la señal, y que no vienen de un hueco de datos sino de
la rejilla. Ahora la fila sigue el paso del eje.

La altura se decide con **contadores, no con una mediana ordenada**: cuántos
saltos entre muestras caben en cada altura candidata (1, 2, 3, 4, 6, 8, 12 y
24 h, las horas enteras que dividen el día) y cuántos saltos hay. Gana la más
corta en la que entra al menos la mitad —el bucket en el que cae la mediana—.
Esa regla es la misma en los dos caminos y **se puede escribir igual en los
dos**: una pasada de contadores en `aggregateCalendarHeatmap`
(`chooseCalendarHeatmapRowStepMs`) y ocho `COUNT(*) FILTER` en la consulta
(`_calendarHeatmapRowStepCte`), sin ordenar, sin tope de muestreo y sin
depender de nada más que del orden en que vienen las filas. Con un paso
regular, ninguna fila de la rejilla queda vacía por culpa de la rejilla.

Lo que importa para lazy:

- La consulta **devuelve la altura con la que agrupó** (`row_ms`, y
  `rowStepMs` en el resultado). El panel densifica con esa, no con la suya: si
  los dos caminos no coincidieran, las mismas muestras caerían en filas
  distintas y el dibujo seguiría pareciendo razonable.
- La integral lazy parte sus trapecios en los bordes de la celda, así que su
  `cm` dejó de ser una constante y pasa a ser ese mismo `row_ms`.
- Quien la fija a mano (el control **Altura de fila**: Auto, las horas que
  dividen el día, o un valor propio en minutos) la manda a los dos caminos y
  no se cuenta nada.
- Un valor que no divide el día se redondea al más cercano que sí lo hace y
  **se devuelve a la casilla**, para que el control no diga una cosa mientras
  la rejilla dibuja otra.
- Cuando el paso es más largo que una celda (datos diarios en *Semana × día*,
  o una altura fijada a mano más fina que el instrumento), la celda no se
  puede llenar y el panel lo dice: `heatmapCoarseSampling`. También ahí los
  dos caminos coinciden —la consulta trae la bandera (`coarse`) calculada con
  la misma regla—, para que un archivo lazy y el mismo archivo en memoria no
  avisen cosas distintas.

Pruebas: `scripts/test-calendar-heatmap.mjs` (la regla, el redondeo, las
etiquetas, y que una fila más gruesa suma exactamente lo mismo que las horas
que la componen), el bloque de tres horas de
`scripts/test-lazy-heatmap-profile.mjs` (50 comparaciones celda a celda sobre
DuckDB-WASM: las seis agregaciones, contada y fijada a 1 h, 4 h y 15 min, con
y sin selección) y `scripts/e2e-heatmap-rows.mjs` (Chromium: 8 filas llenas,
el título del eje, y las etiquetas legibles con 8, 15, 24 y 96 filas).

### Implementado: ajuste de curvas exacto sobre todas las filas

Los dos análisis de ajuste (el de pares del gráfico 2D y el de series
temporales) tenían un tope en un archivo lazy. Los modelos con forma SQL del
2D (lineal, cuadrático, potencial) ya eran exactos (`getPhaseRegressionStats`),
pero la familia exponencial del 2D y **todos** los modelos del ajuste temporal
leían las filas del rango en una consulta (`_fetchLazyFitRows`) y, pasados
2 M de filas (`FIT_MAX_LAZY_ROWS`), se negaban: *"Demasiadas filas en este
rango para este ajuste"*. El modo estándar, en cambio, ajustaba siempre.

Ahora cada ajuste está escrito como **las pasadas que hace sobre sus filas**
(`src/utils/fit-passes.js`): un generador que entrega una pasada (un objeto con
`chunk(x, y)`) y, al retomarse, lee lo que acumuló. Las sumas siguen de un
trozo al siguiente, así que darle los arreglos enteros o un stream en trozos
da **los mismos números, bit a bit**:

- lineal y potencial: una pasada (los momentos de `createPairwiseMoments`,
  ahora acumulables, que también usa la correlación); cuadrático: dos;
- exponencial y primer orden (`expFamilyFitSteps`): estadísticas; las filas
  donde se ubica la tasa (todas hasta 20 000, una de cada *k* por encima);
  el pulido de Brent sobre todas las filas, una pasada por evaluación (Brent
  es ahora un generador que pide cada punto); la comparación final, y los
  residuos para el SSE exacto. Con `keepRows`, la segunda pasada guarda las
  filas escaladas y el resto se hace en memoria: es la forma del núcleo
  anterior, que en memoria sigue igual de rápido.
- senoidal amortiguada con offset (`dampedSineFitSteps`,
  `src/utils/damped-sine-fit.js`, y = A·e^(−δx)·sin(ωx − φ) + B):
  estadísticas (con el ruido de las medias por bloques de 1, 4, 16… filas);
  los cruces por la media de esos bloques, que dan las frecuencias candidatas
  (y guardan las filas escaladas cuando `keepRows` lo permite); sin ellas, el
  subconjunto espaciado donde se busca (al menos 40 filas por período); la
  grilla (ω, δ), Brent sobre ω y Levenberg–Marquardt de los cinco coeficientes
  sobre el subconjunto, en memoria; y Levenberg–Marquardt sobre todas las
  filas, una pasada por paso (7–9 pasadas en total a 1,2 M filas). Entre dos
  pasadas el núcleo entrega pasos *idle* (`{ idle: true }`): `runPassesOnChunks`
  espera un tick en cada uno, así la búsqueda en memoria no tiene a la página
  en una sola tarea larga (la más larga, ~130 ms a 1,2 M filas).

En memoria, `fitPair` corre las pasadas sobre los arreglos. En lazy
(`src/plots/methods/fit-lazy-methods.js`, sin Plotly para poder probarlo en
Node): hasta `FIT_MAX_LAZY_ROWS` las filas se leen de una vez y se ajustan
como antes; por encima, **cada pasada es un stream del rango**
(`_lazyFitPass`: la misma consulta que `_fetchLazyFitRows` —las dos usan
`_rawRowsSql`—, las mismas transformaciones, el mismo corte por tiempo
mostrado). Un exponencial de no más de `FIT_KEEP_LAZY_ROWS` filas (6 M: unos
140 MB transitorios) las guarda tras la segunda pasada y pule en memoria; por
encima, cada evaluación del pulido es una lectura más. El ajuste temporal hace
una pasada más para los residuos, diezmados al vuelo
(`createMinMaxDecimator`, igual a `decimateMinMax`).

**"Completo" llega a los extremos del archivo.** El dominio de los dos
ajustes —y el de la correlación— suma la extensión real del archivo lazy
(`_lazyTimeExtent`, el MIN y MAX del escaneo), como el FFT, el histograma o la
integral. Antes tomaba solo el resumen, cuyas primera y última filas no son
las del archivo: un ajuste *Completo* de 300 001 filas dejaba afuera 80 de los
extremos (`scripts/test-lazy-curve-fit.mjs`, `scripts/e2e-damped-sine-fit.mjs`).

Mientras tanto la píldora de cálculo dice *"Ajustando todas las filas del
archivo: pasada 3, 1 234 567 filas leídas…"*. Un pedido nuevo con otra clave cancela el
que reemplaza (`AbortSignal` hasta el stream de DuckDB); el mismo pedido otra
vez (el panel se redibuja por muchas razones) deja seguir al que está en
curso; cerrar el análisis lo detiene (`_stopLazyFits`). El 2D guarda sus
resultados con la versión de los datos en la clave y no vuelve a ajustar un
par cuyo resultado sigue valiendo. El aviso de *"demasiadas filas"* desapareció
de las cinco traducciones.

Medido (Node, DuckDB-WASM, un CSV registrado en memoria, el camino por trozos
llamado directamente sobre todo el rango —en la app, hasta 2 M filas se leen de
una vez—; el costo es casi todo DuckDB leyendo el CSV de nuevo en cada pasada):

| filas | lineal (1 pasada) | primer orden con offset |
|---|---|---|
| 200 000 | 0,2 s | 0,6 s (2 pasadas, filas guardadas); 3,0 s leyendo en cada una (23) |
| 6 M | 6,3 s | 16,4 s (2 pasadas, filas guardadas) |
| 12 M | 17,7 s | 415 s (23 pasadas de ~18 s: pasado `FIT_KEEP_LAZY_ROWS`, cada evaluación del pulido relee el rango) |

Por encima de 6 M filas un exponencial tarda minutos: muestra su progreso en
la píldora de cálculo, cuyo botón **Cancelar** lo detiene y deja el ajuste
anterior a la vista (como en todo análisis: ver "Implementado: cancelar un
análisis"); también lo detiene cambiar el pedido (modelo, rango, señal) o
cerrar el análisis. Bajarlo
sin perder la igualdad bit a bit pide leer más rápido (un Parquet en lugar de
un CSV) o guardar más filas; subir `FIT_KEEP_LAZY_ROWS` cuesta 24 bytes por
fila de memoria transitoria, y queda para cuando se mida en el navegador.

Pruebas:

- `scripts/test-fit-passes.mjs`: los ocho modelos, con huecos e infinitos,
  por debajo y por encima de las 20 000 filas, en arreglos y en trozos de
  tamaño al azar —leyendo en cada pasada, guardando las filas y guardándolas
  solo bajo un límite superado—: los mismos números con `Object.is`. El
  diezmado punto a punto igual al de arreglos.
- `scripts/test-lazy-curve-fit.mjs` (DuckDB-WASM real, 60 013 filas): las filas
  del stream son las de la consulta única; cada modelo del ajuste temporal por
  trozos (guardando y sin guardar) igual al de las filas leídas de una vez y
  al de memoria —coeficientes, métricas, curva, residuos, filas en el
  rango—; cada modelo del 2D igual a `fitPair` en memoria; con recorte,
  desplazamiento, ganancia, offset y signo; en todo el archivo y en una
  selección; en un eje generado; el pulido realmente lee en cada pasada sin
  guardar; cancelar detiene; el cableado de los dos análisis.
- `scripts/test-damped-sine-fit.mjs`: la senoidal amortiguada encuentra sus
  cinco coeficientes sin valor inicial (pocos y muchos períodos, ruido que
  cruza la media, seis filas por período, x lejos de 0), igual en arreglos y
  en trozos, sin un paso propio largo a 1,2 M filas, y su fórmula guardada.
- `scripts/e2e-curve-fit.mjs` (Chromium): sobre el CSV lazy de 300 000 filas,
  el ajuste por trozos en el navegador da el ajuste, los residuos y la curva
  que muestra el panel.

### Implementado: análisis de tendencia exacto sobre todas las filas

El **análisis de tendencia** (`src/plots/methods/trend-methods.js`, el cómputo
en `trend-lazy-methods.js`) parte un registro en **tramos** y, de cada uno, da
su valor medio, su dispersión, su tendencia lineal, su cuadrática y —a pedido—
una exponencial, con una **banda de valores** que deja los outliers afuera. Lo
importante para este documento: cada número sale de **todas las filas del
rango**, nunca del resumen, y el usuario arrastra el rango y los ve cambiar.

- **Dos pasadas de sumas, un agregado por pasada.** El kernel
  (`src/utils/trend-fit.js`) es un generador de pasadas: la primera son los
  momentos de pares de (t′, y) —de ahí la media, el desvío y el ajuste lineal,
  por `linearFromMoments`—, y la segunda las sumas suficientes centradas que
  resuelve `quadraticFromMoments`. Son exactamente las pasadas que ya hacía
  `quadraticFitSteps`: el kernel **conduce ese generador** con las mismas filas
  en vez de volver a resolver el sistema, así que la cuadrática de un tramo es
  la del ajuste de curvas sobre el mismo tramo, bit a bit, y hay un solo solver
  en la app.
- **En lazy, las mismas sumas en SQL** (`src/data/trend-sql.js`,
  `DuckDbSource.getTrendStats`): una consulta de agregados por pasada que
  alimenta la misma función de armado y los mismos solvers. **Todos los tramos
  del archivo entran en una sola consulta** por pasada, cada uno enmascarado
  por su propio rango (`CASE WHEN t BETWEEN lo AND hi …`): en un CSV el costo
  es el escaneo, y un panel con ocho tramos leería el archivo ocho veces por
  pasada si no. Eso es lo que hace que arrastrar un rango sobre un archivo de
  cualquier tamaño se conteste con una consulta y no con una lectura entera a
  JavaScript.
- **Tolerancia.** Las sumas de DuckDB se acumulan en otro orden que el Welford
  del kernel, así que la paridad es al redondeo, no al bit: conteos, extremos y
  el tramo de t′ **exactos**; media, desvío y recta a 1e−9 relativo; parábola a
  1e−6 (la misma tolerancia que la regresión por pares de la fase 3).
- **La banda de outliers** es un predicado sobre el valor en la misma
  subconsulta (`vy >= cota AND vy <= cota`), y las filas que descarta se
  cuentan aparte de las que no tienen valor: la tabla dice `n (−k ∅m)`. El
  criterio es el del detector por cotas de las herramientas de datos
  (`detectBoundsOutliers`), y una cota vacía es abierta — con el cuidado de que
  `Number(null)` es 0, que no debe pasar por una cota de cero.
- **Sin agregados de regresión** (un motor sin `regr_*`), el tramo no se
  rechaza: se **streamea el kernel** por trozos sobre las filas del rango
  (`_streamLazyTrend` sobre `_lazyFitPass`), lo que da los números en memoria
  **bit a bit**, al costo de leerlas.
- **La exponencial** es por tramo y apagada por defecto: es un ajuste iterativo
  (`src/utils/exp-fit.js`), así que en lazy son las filas en una sola pieza
  bajo `FIT_MAX_LAZY_ROWS` y, por encima, las pasadas streameadas del ajuste de
  curvas (`_streamLazyFit`) — una veintena de lecturas del rango. Corre sobre
  las filas que la banda deja (`maskTrendValues`), las mismas que la media.
- **"Todo" quiere decir el archivo entero.** El dominio de un archivo lazy sale
  del MIN y el MAX de su escaneo (`metadata.timeStart/timeEnd`), acotado por el
  recorte, **no de la extensión del resumen**: en modo de ahorro de memoria el
  resumen es un muestreo reservoir y sus filas primera y última no son las del
  archivo, así que tomar el dominio de ahí dejaba "Todo" corto de los dos lados.
- **Progreso y cancelación**: la píldora compartida con su botón Cancelar, un
  `AbortController` por lote de consultas, y los resultados descartados por la
  clave con la que se pidieron (sección "Implementado: cancelar un análisis").

**Huecos conocidos, dichos en la UI** (regla 3 de `CLAUDE.md`):

| Caso | Qué hace | Cadena |
|---|---|---|
| Una señal que en lazy existe **solo en el resumen** (una fórmula que el traductor no escribe) | el tramo no da números: no hay filas que leer, y el resumen daría una respuesta equivocada que parece correcta | `trendLazyOverviewOnly` |
| ~~Un archivo lazy cuyo **eje de tiempo se genera del número de fila**~~ | **resuelto** (#413, sección "Implementado: el eje de un archivo lazy sin columna de tiempo"): ese eje numeraba las filas del *resumen*, así que el tramo en pantalla y las filas del archivo no eran las mismas; ahora el eje es la fila del archivo y el tramo se lee por trozos, bit a bit lo que da en memoria | — |

Pruebas:
- `scripts/test-trend-analysis.mjs`: el kernel contra `linearFit` y
  `quadraticFitCentered` sobre las mismas filas, **bit a bit**; las mismas
  cuentas alimentando el kernel en trozos de 1, 7 y 1000 filas; la banda
  descarta exactamente lo que descarta `detectBoundsOutliers`; el estado se
  normaliza y sobrevive el viaje por una vista guardada; y el SQL de las dos
  pasadas, conducido con los agregados que devolvería DuckDB, cae en los
  números del kernel.
- `scripts/test-lazy-trend.mjs`: el mismo CSV (50 021 filas, con huecos, un
  `inf` y picos) abierto en lazy sobre **DuckDB-WASM real** (la build de Node) y
  en memoria. El camino de agregados contra el kernel, sobre seis rangos y con
  todas las transformaciones puestas (recorte, desplazamiento, ganancia,
  offset, signo invertido); los tres tramos de un archivo en una sola pasada
  dan lo que da uno por consulta; el eje generado se rechaza; sin `regr_*`, el
  kernel streameado da los números en memoria **bit a bit**; la exponencial a
  pedido, bit a bit, con y sin banda; cancelar detiene; y una señal que solo
  está en el resumen se rechaza.
- `scripts/e2e-analysis-cancel.mjs` (Chromium): el análisis de tendencia es uno
  de los nueve que prueba la píldora, el Cancelar, el resultado que queda y los
  ajustes que vuelven.

### Implementado: el eje de un archivo lazy sin columna de tiempo es la fila del archivo (#413)

Un CSV sin columna de tiempo usable abre con un **eje generado**: la fila. En
memoria la fila de un valor y su posición en los arreglos son la misma cosa. En
lazy no lo son: los arreglos son una muestra del archivo (un reservoir), y el
eje se construía con la **posición en la muestra**. Un archivo de 50 021 filas
se dibujaba entonces con un eje de 0…299, y cualquier rango sobre él nombraba
las primeras 300 filas del archivo. El análisis de tendencia era el único que lo
decía (se negaba, con `trendLazyGeneratedAxis`); el ajuste de curvas, la FFT y
todo lo demás que lee filas para un rango de pantalla leían filas equivocadas
sin avisar.

Lo que la proyección guarda como tiempo de cada fila **ya es** su número de fila
en el archivo (`_generatedIndexProjectionSql`: `ROW_NUMBER() OVER () - 1` sobre
todas las filas, antes de muestrear). De ahí las cuatro piezas:

- **El eje es el valor guardado**, no el contador del bucle
  (`_getTransformIndexData`, `src/plots/methods/data-methods.js`). En memoria no
  cambia nada —los dos coinciden—; en lazy cada muestra queda en la fila de la
  que vino y el eje recorre el archivo. Un eje *detectado* que se muestra como
  índice sigue mapeando tiempo → fila aproximada (`_approxRowIndexFromSourceTime`),
  y una columna numérica mostrada como índice sigue usando el contador: su valor
  guardado son segundos, no una fila.
- **El rango de pantalla a filas, sin proporción**
  (`_sourceRangeForDisplayRange`): el tiempo fuente de una fila es su número, así
  que el rango es él mismo, recortado a 0…N−1. La proporción anterior iba entre
  la primera y la última fila que la muestra tuviera (28 y 49 893 en la prueba),
  lo que encogía el archivo entero a sus primeras filas.
- **El archivo se cuenta al abrirlo**: en un eje de fila *todas* las filas
  tienen tiempo, así que el conteo del escaneo de carga es el total del archivo
  (`_loadIntoLegacy`). El dominio del eje (`metadata.timeStart/timeEnd`) es
  0…N−1 desde el primer dibujo, y no hace falta el `COUNT` aparte que
  `_ensureLazyRowCount` pedía para este caso.
- **La tendencia no rechaza nada**: el tramo se lee por trozos con el kernel en
  memoria (SQL no puede filtrar, en la misma pasada que agrega, una ventana
  calculada sobre todas las filas), y da **los mismos números que en memoria,
  bit a bit**. `trendLazyGeneratedAxis` ya no existe en ningún idioma.

Hueco conocido: la ruta de agregados (una consulta por pasada para todos los
tramos) no se usa en este eje; se lee por trozos, que es exacto y más lento.
Cerrarlo es escribir la ventana del número de fila en el `FROM` de
`getTrendStats`, como ya hace el heatmap con un eje calendario generado
(`timeSqlWithWindows` + `_fromSql`).

Pruebas:

- `scripts/test-lazy-trend.mjs` (DuckDB-WASM real, el Node del paquete que
  embarca la app): el eje del panel es 0…N−1 y el mismo que el del archivo en
  memoria; las muestras del resumen llevan la fila de la que vinieron; el
  tramo completo cubre todas las filas (`nScope`); y la tendencia de un rango
  y de todo el archivo es **bit a bit** la de los arreglos en memoria, con y
  sin banda de valores.

### Implementado: el análisis Integral sobre todas las filas, en cualquier eje (#385)

El análisis Integral (el modo del panel, no la herramienta de datos) tenía en
lazy un camino propio en SQL, `getDefiniteIntegralByDay`: una fila por día UTC
con área, tiempo cubierto y huecos, que `reduceDailyIntegral` plegaba en JS.
Tres defectos (medidos en `docs/analysis-responsiveness.md`): a 10 M filas
DuckDB-WASM se quedaba sin memoria (*"Out of Memory Error … 1.4 GiB/1.4 GiB
used"*, tras 12–16 s: la consulta ordenaba todo el archivo para sus `LAG` y su
mediana); en un eje de tiempo numérico se negaba (`integralLazyUnsupported`); y
un cambio hecho mientras corría esperaba a que terminara.

Ahora un archivo lazy corre **el mismo kernel que la memoria**, sobre todas las
filas del rango, en cualquier eje (calendario, numérico, número de fila):

- **El kernel como pasadas.** `computeDefiniteIntegral`
  (`src/compute/kernels/definite-integral.js`) es ahora el conductor en memoria
  de `definiteIntegralPasses`, un generador que entrega pasadas —objetos con
  `chunk(t, v)`— y al retomarse lee lo que acumularon: *scan* (cuántas filas,
  la extensión, el orden del eje, sus pasos), *steps* (solo si la mediana del
  paso no quedó resuelta), *days* (solo con una política de día o el recorte de
  extremos, en un eje calendario) y *area* (la cuadratura y los conteos). Cada
  cantidad sigue de un trozo al siguiente, así que darle los arreglos enteros o
  un stream en trozos da **los mismos doubles, en el mismo orden de suma**. La
  firma y los resultados de `computeDefiniteIntegral` no cambian (una prueba
  diferencial contra el kernel anterior, con entradas al azar, da `Object.is`
  en cada número); su tiempo en memoria es el de antes.
- **La mediana del paso sin guardar todos los pasos** (`src/utils/step-median.js`).
  El veredicto de huecos depende de la mediana de los pasos positivos
  (`detectSamplingGaps` → `medianInPlace`/`selectKth`) y de cuántos están a
  10 % de ella. Hasta 1 M de pasos se guardan y se hace exactamente lo de
  `detectSamplingGaps` (en memoria el límite es infinito: es ese código). Por
  encima, un histograma por los 16 bits altos del double (los doubles positivos
  se ordenan como sus bits), con mínimo y máximo por casilla: si la casilla de
  la mediana tiene mínimo = máximo, ya está (un eje regular: ninguna pasada
  más); si no, una pasada más guarda los pasos de esa casilla o hace el
  histograma de sus 16 bits siguientes (a lo sumo cuatro niveles). El acuerdo
  del 80 % se acota con las casillas y solo se cuenta exacto si la cota cae a
  los dos lados del umbral. Es una estadística de orden: el mismo double.
- **`interpolate` al vuelo.** El puente de `bridgeNonFinite` se hace dentro de
  la cuadratura: una racha de NaN corta se retiene hasta leer su otro extremo;
  una de más de 4 096 filas la anota la primera pasada (dónde termina y con qué
  valor), así que ninguna pasada retiene más que eso.
- **Las mismas filas que en memoria** (`src/plots/methods/integral-lazy-methods.js`,
  sin Plotly para probarlo en Node). En memoria el total se calcula sobre el
  rango más una muestra vecina de cada lado (`_integralSeriesForTrace`) y cada
  período de *Agrupar por* sobre su ventana con sus dos vecinas
  (`_integralEagerGroups`, con el paso del total heredado). En lazy cada pasada
  es un `streamColumns` de las filas desde la vecina anterior a la posterior,
  transformadas por `_transformFetchedPhaseTrajectory` (recorte,
  desplazamiento, ganancia, offset, signo), y un enrutador
  (`createSliceRouter`) las corta sobre el tiempo transformado en esas mismas
  porciones: el total, y un kernel por señal y período que viaja en los mismos
  streams. El stream se corta en cuanto llegó la fila que sigue a la selección.
  Sus límites salen de filas que el panel ya conoce —el resumen en memoria es
  filas del archivo, y los metadatos tienen su primera y su última—: desde la
  última de ellas antes de la selección hasta la primera después, unas filas
  de más que el enrutador descarta, sin una consulta. Solo si el primer trozo
  no empieza en esa fila (no son filas del stream) o no hay ninguna antes de la
  selección se le pregunta al archivo (`DuckDbSource.neighborTimes`, una
  agregación): una lectura entera de un CSV menos por corrida.
  Un eje generado del número de fila se lee entero, cada fila con su posición
  en el archivo, como en la FFT y el histograma. *Full* (y las ventanas de
  *Agrupar por*) llegan a la primera y la última fila del archivo
  (`_integralDomain` suma `_lazyTimeExtent`).
- **Cuántas lecturas.** Por archivo, todas las señales en cada una: dos en un
  eje regular (*scan* y *area*); tres con una política de día; una o dos más
  si la mediana necesita el histograma con un paso que varía en sus últimos
  dígitos. *Descartar el día para todas las señales* espera, antes de la
  cuadratura, a que todas las señales —en memoria y lazy— hayan dicho qué días
  tienen huecos.
- **Lo que se ve.** La píldora de cálculo dice *"Integrando todas las filas del
  archivo: pasada 2, 1 234 567 filas leídas…"*; su botón **Cancelar** corta el
  stream y deja las barras y los ajustes anteriores. Cada corrida lee con una
  señal propia (`_analysisRunSignal`, ranura `_integralRunAbort`) que
  `_scheduleIntegralRecompute` aborta al pedir una nueva, y `_dropAnalysisRuns`
  al cancelar, y cerrar el análisis. Un `AbortError` que la corrida no pidió
  (la agregación de los vecinos, interrumpida por el `cancelActiveQuery` de
  otro) vuelve a lanzar la
  corrida: nunca se dibuja un resultado parcial. Entre trozos el stream cede el
  hilo (cada trozo son 131 072 filas: unos milisegundos de transformación y
  kernel).
- **El orden de las filas ahora se ve**: el stream llega en el orden del
  archivo, así que un archivo desordenado da `unsorted`, como en memoria (la
  consulta anterior lo declaraba "desconocido").

Lo único que sigue sin integrarse en lazy es una señal sin columna fuente en el
archivo (existe solo en el resumen en memoria): `integralLazyUnsupported` la
nombra y no tiene barra, como en el heatmap.

Se fueron `getDefiniteIntegralByDay`, `reduceDailyIntegral`,
`reduceDailyIntegralByPeriod` y `groupDailyIntegralEntries`, y los avisos
cambiaron en las cinco traducciones (`integralLazyUnsupported`,
`integralLazyFailed`, el nuevo `integralLazyStreaming`).

Medido (Chromium headless, el arnés de `docs/analysis-responsiveness.md`,
sección "#385"): a 10 M filas lazy, el eje calendario se integra en 11–12 s
(antes: *Out of Memory* tras 12–16 s) y el numérico en 20–24 s (antes: rechazado;
su eje de 4 kHz pide tres lecturas, la mediana por histograma); a 1,2 M filas,
2,0–2,1 s (antes 3,6–4,7 s) y 1,3–3,2 s. Un arrastre mientras lee aborta la
lectura en curso en 0 ms. La tarea más larga del hilo principal mientras lee:
68 ms de cálculo; lo único más largo es Plotly dibujando las barras al abrir
(hasta 205 ms). En memoria el kernel cuesta lo de antes o menos.

Pruebas:

- `scripts/test-definite-integral.mjs`: el kernel en trozos de 1, 777 y 4 096
  filas y con 0 o 50 pasos guardados, igual (`Object.is`) a los arreglos
  enteros, con cada política; la mediana por pasadas igual a la de
  `detectSamplingGaps` en ejes regulares, con variación en el último dígito,
  irregulares y con huecos.
- `scripts/test-lazy-integral.mjs` (`test:lazy-integral`, DuckDB-WASM real,
  24 007 filas con huecos, celdas vacías, un `inf` y una racha vacía de 5 000
  filas): eje calendario, numérico y de número de fila; total y por día,
  semana y mes; todo el archivo y una selección; las cuatro políticas, los dos
  métodos, el período final, el recorte de extremos y *descartar para todas*
  con dos señales; sin transformaciones y con todas; en trozos de 5 003 filas y
  con la mediana por histograma: 132 configuraciones, cada número igual al de
  memoria. Además: el enrutador corta las porciones de memoria en trozos de
  cualquier tamaño; una selección corta deja de leer después de ella; Cancelar
  detiene la corrida; un abort que la corrida no pidió la vuelve a lanzar, sin
  resultado parcial ni aviso; una señal sin columna fuente se nombra.
- `scripts/e2e-analysis-cancel.mjs`: la Integral con su stream colgado hasta
  que lo aborten: Cancelar lo aborta y devuelve el rango; un pedido nuevo
  aborta el que reemplaza en cuanto se programa.

### Implementado: escuchar un archivo lazy

El reproductor del panel (🔊, `src/plots/methods/audio-methods.js`) no sonaba con
un archivo en modo de ahorro de memoria: el botón quedaba deshabilitado con el
motivo, porque en memoria solo está el resumen. Con #375 (*Todo | Ventana
visible*) suena: el rango que se escucha —todo, la ventana visible o la
selección del análisis— se lee del archivo, cada fila del rango
(`_audioLazyRangeSamples` en `src/plots/methods/audio-lazy-methods.js`).

- **Un núcleo, dos conductores.** Las muestras salen de
  `src/utils/audio-samples.js` en los dos caminos: una pasada que acumula la
  suma, el mínimo, el máximo, los faltantes y los pasos del eje (para quitar la
  media, poner el pico a −1 dBFS y comprobar que el paso es uniforme), y otra
  que escribe cada muestra solo a partir de ese resultado. En memoria recibe
  los arrays; en lazy, los trozos de un stream del archivo (`streamColumns`,
  sobre el rango fuente ensanchado un pelo y con el corte exacto lo ≤ t ≤ hi
  sobre el tiempo transformado, como el histograma; un eje generado del número
  de fila se lee entero). Mismas filas, mismo orden: las mismas muestras, bit a
  bit, y donde se corten los trozos no cambia nada.
- **La compuerta, sin leer el archivo**: una columna que la consulta del
  archivo puede dar (la salida de una herramienta de datos en SQL cuenta; una
  fórmula calculada sobre el resumen no, y lo dice: `audioReasonLazyNoSource`),
  un eje en segundos, y la tasa de las filas con tiempo del archivo
  (`numTimesteps`, del escaneo de la carga) sobre su lapso dentro de lo que
  acepta la salida de audio. *Todo* va del primer al último instante del
  archivo según el escaneo (`metadata.timeStart/timeEnd`), recortado por el
  *crop*, no del resumen, que es una muestra y puede no llegar a los extremos.
- **Hueco que queda, dicho en la UI.** El resumen no puede decir si todos los
  pasos son iguales, así que la uniformidad se comprueba sobre las filas del
  rango al leerlas: un rango que cruza un hueco se rechaza entonces
  (`audioRangeNotUniform`). En memoria se rechaza de entrada la señal entera si
  tiene un hueco en cualquier parte; en lazy suena un tramo que no lo toca.
  Comprobar el archivo entero antes de la primera nota sería leerlo todo.
- **El límite es el del búfer, como en memoria**: `MAX_BUFFER_SAMPLES` (32 M
  muestras, unos doce minutos a 44,1 kHz) en un único `AudioBuffer`; el rango
  se tiene en memoria mientras se lee (8 B por muestra). Al pasarlo la lectura
  se detiene y la tira lo dice (`audioRangeTooLong`, o `audioWindowTooLong`
  con la ventana visible), igual que en memoria. No es un tope nuevo del modo
  lazy.
- **Progreso y Cancelar.** Mientras lee, la tira dice cuántas muestras lleva de
  cuántas, con un botón Cancelar; Stop, Pausa, otro rango u otro panel que se
  pone a sonar abortan la lectura (el `AbortSignal` llega a la consulta). Una
  ventana que cambia mientras suena en bucle se lee por adelantado y empieza
  donde termina la vuelta, sin cortar la que suena.

**Exportar WAV (#92).** La exportación de lo que suena
(`src/plots/methods/audio-wav-methods.js`) usa las mismas filas y el mismo núcleo,
pero no junta el rango: una primera pasada por el stream cuenta las filas y halla
la media y el pico de cada canal; la segunda escribe cada trozo como una parte de
un `Blob` (`src/utils/wav-encode.js`), detrás de una cabecera que ya sabe cuántas
muestras hay. Así un WAV no tiene el tope de la escucha: lo limita solo el formato
(4 GB, que se dice antes de guardar). Muestra el progreso en la capa de espera, con
Cancelar, que aborta la lectura del archivo. Si el archivo cambia entre las dos
pasadas (actualización en vivo) se detiene y lo dice.

Pruebas: `scripts/test-lazy-audio.mjs` (DuckDB-WASM real en Node): el mismo CSV
a 8 kHz cargado en lazy y en memoria da las mismas muestras de 32 bits, byte a
byte, y la misma tasa, inicio, ganancia, media y faltantes, para todo el
registro, una selección, una ventana visible y una que se sale del final; con
y sin quitar la media; con todas las transformaciones (crop, desplazamiento,
ganancia, offset, signo); en trozos de 1, 777 y 4096 filas. La compuerta lee la
tasa y el lapso del archivo, rechaza la fórmula sin SQL, un rango que pasa el
límite detiene la lectura, uno de menos de 50 ms se rechaza, uno que cruza un
hueco se rechaza como en memoria y uno que no lo toca suena, y cancelar
detiene la lectura. El WAV escrito desde el archivo es, byte a byte, el escrito
desde memoria: mono y estéreo, 16 bits y flotante, con y sin transformaciones,
en trozos de cualquier tamaño, con la tasa de la señal en la cabecera; sus
muestras son las que suenan; cancelar lo detiene. `scripts/e2e-audio-window.mjs`
(Chromium): un CSV de 80 s abierto en lazy suena, y la ventana visible que se
reproduce es, muestra a muestra, la que dan las filas del CSV.
`scripts/e2e-wav-export.mjs`: la ventana visible de ese archivo se exporta, con
progreso, y el WAV descargado es byte a byte el de las filas del CSV; Cancelar no
descarga nada.

### Implementado: cancelar un análisis

Todo análisis (FFT, histograma, heatmap, perfil temporal, integral, ajuste de
curvas; correlación y ajuste en el gráfico 2D) muestra, mientras recalcula, la
misma píldora sobre su resultado (`src/plots/methods/analysis-busy-methods.js`),
con un botón **Cancelar**. El resultado anterior sigue dibujado mientras tanto
y se puede seguir explorando: la píldora deja pasar el puntero, solo su botón
lo toma. Antes solo FFT, perfil e integral tenían píldora, sin botón, y el
ajuste de curvas y el ajuste 2D borraban la curva anterior mientras esperaban
la nueva en un archivo lazy; ahora la conservan.

Cancelar detiene el trabajo de verdad, no solo lo ignora:

- las consultas de análisis de `DuckDbSource` (`getRawColumnsRange`,
  `getCalendarHeatmapAggregates`, `getTemporalProfileAggregates`,
  `getPairCorrelations`,
  `getPhaseRegressionStats`) aceptan `signal`, que cada análisis toma de
  `_analysisSignal(plot)` y que `_interactiveQuery` convierte en una
  cancelación de la consulta en DuckDB;
- los streams (histograma, ajustes por trozos) se cortan por la misma vía, el
  worker de la FFT se termina, y lo que esperaba el temporizador o el cuadro de
  pintado se descarta (`_dropAnalysisRuns`, que también usa
  `_cancelPanelAnalysis` al cerrar un panel o quitar un archivo, y que ahora
  aborta además el histograma y los ajustes, que antes seguían).

El resultado queda, y también sus parámetros: cada vez que un resultado queda
a la vista, su línea de estado anota los parámetros con que se calculó
(`_rememberAnalysisSettings`, sin la disposición del panel), y Cancelar los
devuelve al estado del análisis, a su panel de opciones y a su selección de
rango (`_restoreAnalysisSettings`). Así el panel nunca dice una cosa y muestra
otra. En el ajuste de curvas y el 2D el resultado anterior vuelve a quedar
guardado bajo la clave de esos parámetros, para que ningún refresco lo pida de
nuevo. La línea de estado dice *"Cálculo cancelado: vuelven el resultado
anterior y sus parámetros"*, y nada se relanza hasta que cambie lo pedido. En
el menú Análisis, elegir el análisis que ya está activo no hace nada; solo
*Ninguno* lo apaga. Un cálculo en memoria que ya empezó corre en el hilo principal y no
puede interrumpirse: la píldora aparece antes de que empiece, y cancelado
entonces no empieza. Una consulta compartida por caché entre dos paneles
(heatmap, perfil) que se cancela en uno hace que el otro la vuelva a pedir.

Prueba: `scripts/e2e-analysis-cancel.mjs` (Chromium, archivo lazy): para cada
uno de los ocho análisis, las consultas que llevan la señal se cuelgan hasta
abortarse —lo que prueba que la llevan—, se pide un recálculo, la píldora
aparece sobre el resultado anterior, Cancelar aborta la consulta, quita la
píldora, deja el resultado, devuelve el parámetro que se había cambiado (el
rango, el modelo) y lo dice; nada se relanza solo, y luego el análisis vuelve
a calcular. Elegir de nuevo el análisis activo en el menú lo deja como está.

### Implementado: la FFT lazy no congela la página (#174)

El informe (0.3.0): un archivo de ~350 MB abierto en lazy, la FFT abierta; al
cambiar el rango la app se congelaba hasta terminar la FFT — no se podía mover
otra vez el rango y el puntero quedaba en la flecha de redimensionar. La
transformada ya corría en un worker; lo que congelaba era **la lectura de las
filas**, en el hilo principal y de un bloque:

- `getRawColumnsRange` traía el resultado entero y lo convertía de Arrow a
  `Float64Array`. La columna `rn` de un eje de tiempo real es toda NULL, y una
  columna con NULL se leía fila por fila con `get(i)`: 1,0–1,6 s para 8 M filas;
- `_transformFetchedPhaseTrajectory` volvía a preguntar por cada fila lo que es
  igual para todas (el modo del eje, el paso, el signo de la variable): unos
  500 ns por fila, 4–6 s para 8 M;
- `selectFftRange` copiaba otra vez el rango, y `_finiteExtent` recorría los
  8 M bins del espectro con `for…of`;
- y un rango nuevo **no abortaba** la lectura en curso: una corrida superada se
  descartaba por su token, pero su consulta seguía y la nueva esperaba detrás
  en la conexión compartida.

Lo que cambia, con los mismos números bit a bit:

- **la lectura es un stream** (`_fftLazySeries`, `streamColumns`, las mismas
  filas que `getRawColumnsRange`: los dos son `_rawRowsSql`), en su propia
  conexión, y cada trozo de 131 072 filas se transforma al llegar, con una
  vuelta del bucle de eventos entre trozos (un `MessageChannel`, no
  `setTimeout`, que se recorta a 4 ms). Pasado el tope de filas deja de leer
  en el acto, en vez de traer el tope más una fila para enterarse;
- **los trozos van al worker tal cual** (transferidos, no copiados), y el
  worker los une y corta el rango (`selectFftRangeFromParts`, que es
  `selectFftRange` sobre la unión) antes de la transformada; también calcula
  ahí el extremo del eje Y del espectro lineal (`finiteExtent`, el mismo
  recorrido que `_finiteExtent`). Debajo del umbral del worker se hace lo mismo
  en el hilo principal, con el mismo código;
- `_transformFetchedPhaseTrajectory` pregunta una vez por archivo, no por fila
  (`_timeDisplayMapperForVar`, `_generatedIndexDisplayMapper`), con las mismas
  expresiones en el mismo orden; `_extractColumnAsFloat64` lee una columna
  DOUBLE con NULL directamente de sus buffers y su mapa de validez
  (`float64WithNulls`). Las dos cosas aceleran a todos los que leen filas
  crudas (fase, ajustes, histograma), no solo la FFT;
- **cada corrida tiene su señal** (`_fftRunSignal`), atada a la del panel: la
  aborta Cancelar, la aborta la corrida que la reemplaza y la aborta
  `_scheduleFftRecompute` en cuanto se pide otro rango, antes del debounce. La
  lectura de la FFT no se comparte con nadie (no hay caché de por medio), así
  que abortarla no le quita nada a otro panel;
- **un stream abortado termina en el acto** (`_streamSql`): la espera del
  próximo lote compite con la señal, y la conexión propia del stream se
  interrumpe (`cancelSent`) y se cierra después, sin hacer esperar al
  consumidor. Antes un abort se notaba recién cuando DuckDB entregaba el
  siguiente lote — segundos, si el escaneo saltaba millones de filas antes del
  rango.

Medido en Chromium headless (4 núcleos compartidos, cargados), CSV de 10 M
filas × 3 columnas (269 MB), abierto en lazy, rango tecleado de 10 % a 90 %
(8 M muestras):

| | antes | después |
|---|---|---|
| Tarea más larga del hilo principal mientras se leen las filas | 7 957 ms (una sola: conversión 1,5 s + transformación 6,3 s + corte) | 70 ms |
| Mayor hueco entre cuadros (rAF) en el recálculo | 7 960 ms | ~400–500 ms, en el pintado final (abajo) |
| Abortar la lectura superada al soltar el deslizador | no se abortaba: la nueva esperaba detrás (12,8 s hasta su primer resultado) | 5 ms |

Con 1,2 M filas (el archivo de la prueba e2e) la tarea más larga de la lectura
pasa de 1 268 ms a 0–51 ms. Lo que queda por encima de 200 ms es el pintado del
resultado: `Plotly.react` del espectro (12 000 puntos `scattergl`) y el dibujo
WebGL que sigue, que Chromium headless hace por software (SwiftShader): un
`Plotly.react` del mismo espectro sin nada más da una tarea de ~320 ms en esta
máquina. Con una GPU es otra cosa; no es trabajo de la lectura y pasa una vez
por resultado, no por trozo.

Pruebas: `scripts/test-lazy-fft.mjs` (DuckDB-WASM real, Node) compara el
espectro de tres caminos — en memoria, la lectura de un bloque de antes y el
stream con los trozos unidos en el módulo real del worker — frecuencia por
frecuencia y amplitud por amplitud, sin transformaciones y con todas (recorte,
desplazamiento, ganancia, offset, signo), sobre todo el archivo y una
selección, con eje de tiempo real y generado (sección siguiente); el tope de filas, el abort a
mitad de lectura y antes del primer lote, la señal por corrida, y la columna
con NULL leída como la lee el bucle de Arrow.
`scripts/e2e-lazy-fft-responsive.mjs` (Chromium, 1,2 M filas): ninguna tarea
del hilo principal pasa de 250 ms mientras se leen las filas de un rango
tecleado (antes: 1,3 s); arrastrar el deslizador durante la lectura la aborta
al soltarlo, con un `AbortError`, el espectro que sale es el del rango
arrastrado y no queda ninguna conexión de stream abierta.

La misma medición para todos los demás análisis, en lazy y en memoria, antes
de arreglarlos: `docs/analysis-responsiveness.md` (el arnés es
`scripts/bench-analysis-responsiveness.mjs`). El trabajo que pide está
repartido en los issues #381 a #389, listados allí ("The work, by issue").

Huecos conocidos que esa medición encontró en lazy, abiertos hasta que su
issue se cierre:

| Hueco | Qué pasa hoy | Issue |
|---|---|---|
| ~~Integral (análisis) sobre 10 M filas, eje calendario~~ | **resuelto**: la integral lazy lee el archivo por trozos con el kernel de memoria (11–12 s a 10 M filas, sin la consulta SQL que agotaba la memoria) | #385 |
| ~~Integral (análisis) con eje de tiempo numérico~~ | **resuelto**: el mismo camino por trozos sirve para cualquier eje (20–24 s a 10 M filas) | #385 |
| ~~Histograma~~ | **resuelto**: los cuartiles y el conteo de los valores leídos se calculan en el worker de cómputo, y los cuartiles solo cuando un número de bins automático los lee (21 ms de tarea más larga) | #383 |
| ~~Ajustes exponenciales (curve fit, trend, ajuste 2D) con hasta 6 M filas en el rango~~ | **resuelto**: las filas se leen por trozos y se entregan al worker de cómputo, que las une y corre el núcleo de memoria (10 s → 13 ms de tarea más larga con 4 M filas en el rango); un ajuste en vuelo que ya no se pide se detiene al programarse el cambio | #382 |
| ~~Heatmap, perfil temporal, correlación de pares~~ | **resuelto**: un cambio nuevo aborta la consulta que reemplaza (una señal por corrida, `_analysisRunSignal`); una consulta compartida con otro panel no se corta para ese panel | #384 |
| ~~Trend~~ | **resuelto**: la interrupción de DuckDB llega como `AbortError` y el estado dice "cancelado" | #384 |
| ~~Herramienta de correlación cruzada, archivo por encima de 8 M filas~~ | **resuelto**: el presupuesto de filas se comprueba antes de medir el eje (rechazo en ~17 ms, sin consultas), y las consultas del eje llevan señal de cancelación | #388 |

#### *Full* lee todas las filas del archivo

Al medir apareció otra diferencia con el modo estándar, más vieja que #174:
*Full* era el rango `_fftDomain`, los extremos del tiempo del **resumen** en
memoria, que es una muestra. En el CSV de 10 M filas el resumen empieza en
1,68 s y termina en 9 999,228 s, así que *Full* dejaba fuera 2 451 filas (leía
9 997 549 de 10 000 000). En un eje generado (número de fila) era peor: el rango
de origen se deducía de los extremos del resumen, y una selección leía filas
corridas.

Ahora la FFT lee como el histograma (`_lazyHistogramPass`):

- *Full* lee **todas las filas** del archivo, sin rango, y no corta nada;
- en un eje generado del número de fila se lee el archivo entero, cada fila con
  su posición en el archivo (`rowStart + i`), y la selección se corta por
  trozos sobre el tiempo transformado, con el mismo corte que
  `selectFftRange`; solo las filas de la selección cuentan para el tope;
- el dominio de los controles de rango (`_fftDomain`) suma el del archivo
  (`_lazyTimeExtent`, el mismo que usa el histograma), así que los deslizadores
  llegan a sus extremos.

Esto sí cambia el resultado de *Full* en lazy: ahora es el del modo estándar,
bit a bit (`scripts/test-lazy-fft.mjs`, *Full* y selecciones, eje real y
generado, contado y sin contar; `scripts/e2e-lazy-fft-responsive.mjs`
comprueba que *Full* transforma las 1 200 000 filas).

### Decidido (fase 5): el proyecto de un archivo lazy es su vista

La fase 5 proponía guardar, para un archivo lazy, "la definición y no los
bytes". Revisado con una pregunta práctica —*¿para qué sirve un proyecto
completo con un archivo inmenso adentro?*— la respuesta es que para nada que
la vista no dé ya:

- **La vista (.json) ya es el proyecto por definición.** Guarda paneles,
  pestañas, zooms, fórmulas, herramientas de datos y datasets derivados como
  receta, y se carga sobre el archivo abierto; si no está, pide elegirlo.
  Funciona en lazy desde la 3b.
- **Lo único propio del .zip es llevar los bytes**, y con un archivo grande eso
  no lo hace más portátil (un .zip de 5 GB se comparte igual que el CSV de
  5 GB más un .json de pocos KB), duplica el archivo en disco en cada guardado
  y obliga a extraerlo para reabrirlo en lazy. Además el .zip se arma entero en
  memoria (`zipSync`).

Así que no se escribió un formato nuevo. Lo que se hizo:

- **El diálogo** de *Guardar proyecto completo* con un archivo lazy abierto ya
  no aconseja "subí el límite y recargá" (imposible con un archivo que no entra
  en memoria): dice que esos archivos no se copian, los nombra, explica qué
  guarda una vista y **su botón la guarda** (`saveProjectSession` →
  `saveViewSession`). Cancelar no guarda nada.
- **Un defecto encontrado al probarlo**: la vista de un archivo lazy guardaba,
  dentro de cada traza, `_lazyDetailCache` — las filas leídas para la ventana
  visible, ~260 KB por traza —, es decir datos en un archivo que promete no
  llevarlos, y que cargado sobre *otro* archivo podían dibujarse como suyos.
  Ahora una traza se guarda sin su estado de trabajo (`_sessionTrace`: fuera
  todo campo que empieza con `_`), y se limpia también al cargar, por las
  vistas ya guardadas. La vista de la prueba pasó de 875 KB a 11 KB.

Pruebas: `scripts/test-session-project-save.mjs` (el diálogo ofrece la vista,
no menciona el límite, Cancelar no descarga, el botón descarga un .json sin
datos; una traza se guarda y se carga sin estado de trabajo) y
`scripts/e2e-lazy-project-view.mjs` (Chromium: un CSV de 12 MB en lazy con una
derivada, un detrend lineal y un zoom; el diálogo, la vista descargada, y en
una página nueva con el mismo archivo abierto en lazy, la vista devuelve las
dos variables como expresiones sobre el archivo, las trazas, el zoom y los
mismos valores del detrend leídos del archivo).

**Hueco conocido, abierto: `.mat` de MATLAB en lazy (#396).** Un `.mat`
guardado desde MATLAB (v5/v7 o v7.3) se carga siempre entero: abre hasta el
límite de carga completa y nunca por encima de 1536 MB inflados. La salida de
hoy es exportar a Parquet desde MATLAB (`parquetwrite`). Se difirió a
propósito: primero fueron los resultados de OpenModelica / Dymola (v4, la
sección que sigue), escritos contra una interfaz de lector por columnas
(`src/parsers/mat-v4-stream.js` la describe) a la que los dos lectores de
MATLAB se agregan después: un lector que entregue esa forma se abre en lazy
con la misma ingesta, sin tocar nada más (el diseño está en el issue).

### Implementado: resultados `.mat` en lazy (OpenModelica / Dymola)

Un `.mat` por encima de su límite de carga completa era una pregunta: cargarlo
entero igual, o no abrirlo. Un resultado de simulación (MAT v4, *trajectory*,
escrito `binTrans`: lo que escriben OpenModelica y Dymola) ahora abre en modo
de ahorro de memoria, sin preguntar, como un CSV grande.

**Por qué no como un CSV.** Un CSV o un Parquet se quedan donde están y DuckDB
los lee. DuckDB no tiene lector de MAT, así que las muestras se **copian una
vez** al motor, por trozos, y esas tablas se adoptan como dataset lazy: el
mismo `{ metadata, variables, tree, _duckdb }` que leen todas las consultas,
análisis, herramientas y exportaciones. Nada aguas abajo sabe que las filas
vinieron de un `.mat`. La copia vive donde viven los resultados de las
herramientas (la base en OPFS cuando el navegador da disco; si no, la memoria
con su presupuesto) y se va al cerrar el archivo.

**Las piezas.**

- `src/parsers/mat-v4-stream.js` — el lector por trozos. Recorre las cabeceras
  de las matrices con `File.slice` (nunca lee `data_2` entera), lee enteras las
  matrices chicas que describen las variables (`name`, `description`,
  `dataInfo`, `data_1`) y entrega los pasos de tiempo de `data_2` en bloques
  de 8 MB: en un archivo `binTrans` cada paso de tiempo es contiguo, así que un
  tramo del archivo es un tramo de tiempo. Qué es cada variable (nombre, tipo,
  fila, signo) lo decide `MatParser.describeTrajectory`, **el mismo código** que
  corre el camino en memoria. Doble y simple precisión, los dos órdenes de bytes.
- `src/data/columnar-ingest.js` — la ingesta. Copia los bloques a tablas del
  motor (`createDatasetTable` / `openDatasetWriter`) y adopta la primera como
  dataset (`adoptDatasetTable`).
- `src/app/methods/file-methods.js` — `_lazyMatReader` (¿este archivo abre
  así?) y `_openLazyMat` (la copia, con su progreso en el cartel de carga y su
  Cancelar).

**El ancho.** Un resultado de simulación suele ser *ancho*: miles de series.
Una sola tabla de miles de columnas es lo que peor hace DuckDB-WASM. Medido en
Chromium, con la base en OPFS:

| Series (columnas) | Una tabla | Tablas de 250 |
| --- | --- | --- |
| 200 | 320 MB en 8,5 s | — |
| 1 000 | 400 MB en 9–26 s | — |
| 2 000 – 5 000 | **falla al confirmar** (1,4 GiB de memoria del motor agotados) | 5 000 series, 400 MB en 17 s |

Por eso las series se reparten en tablas de `INGEST_GROUP_COLUMNS` (250)
columnas. La primera lleva el tiempo y es la tabla del dataset: sus series son
columnas llanas (`_duckdbCol`). Las series de las demás se leen como **columnas
de sumidero**: unidas a la primera por posición (`_fromSql`, `POSITIONAL
JOIN`), el mecanismo que ya usa la salida de una herramienta de datos sobre un
archivo lazy — así una fórmula o una herramienta sobre ellas no necesita nada
nuevo, y cada consulta paga solo las tablas que lee (12–60 ms la unión de dos
tablas sobre el archivo de 5 000 series).

**Alias, signo y parámetros.** Dos nombres que apuntan a la misma fila de
`data_2` leen la misma columna; un alias con el signo cambiado es la expresión
`(-columna)`. Los parámetros (`data_1`) son constantes: quedan en memoria, como
en el camino eager, y se dibujan desde ahí (no van a la consulta del zoom).
Para los análisis, que en memoria leen un parámetro como su valor en cada fila,
llevan además ese valor como constante SQL sobre las filas del archivo: el
histograma de un parámetro cuenta las mismas filas en los dos modos.

**El overview.** Un archivo lazy tiene en memoria un resumen decimado de cada
serie. Con 10 000 puntos por serie, el de un archivo ancho sería otra vez el
archivo; por eso los puntos son menos cuantas más series hay
(`ingestOverviewPoints`: 20 M de valores en total, nunca menos de 1 000 por
serie). Se toma de los bloques a medida que pasan — una fila cada tantas, y la
última — sin releer nada.

**Lo que decide que un `.mat` abra así** (`_lazyMatReader`): supera el *límite
de carga completa de MATLAB MAT* de los ajustes, hay motor, y es un resultado
que este lector toma. Si no — un `.mat` general de MATLAB, uno escrito
`binNormal`, uno con muestras en una tercera matriz, uno cortado — o si la
copia no entra en el presupuesto de resultados o falla, el archivo sigue el
camino de siempre: la pregunta "¿cargarlo entero igual?". Nunca se pierde la
posibilidad de abrirlo.

**Medido** (Chromium, base en OPFS): un resultado de 288 MB con 3 000 series y
12 000 pasos abre en ~20 s, en 12 tablas, y deja ~260 MB de heap (144 MB son el
overview: 6 001 puntos por serie). Cargado entero, el mismo archivo pasa por
arreglos de JavaScript de varias veces su tamaño.

**Pruebas.** `scripts/test-lazy-mat.mjs` (el mismo archivo leído entero por
`MatParser` y por trozos a un DuckDB-WASM real: variables, orden, tipos,
árbol, parámetros, y **cada fila de cada serie** idéntica — alias, alias
negados, NaN e ±∞ incluidos —; tres tablas, bloques chicos, simple precisión,
big endian, un resultado escrito por OpenModelica; cancelar no deja tablas;
lo que no es un resultado `binTrans` devuelve `null`) y
`scripts/e2e-lazy-mat.mjs` (en el navegador: abre lazy sin preguntar, las
mismas filas dibujadas que en memoria, el mismo histograma, una herramienta de
datos sobre una serie de la segunda tabla, la recarga (🔄, tras simular de
nuevo) vuelve a leerlo por trozos y conserva las trazas y la herramienta, un
archivo chico sigue en memoria, Cancelar durante la copia no deja archivo ni
tabla).

**Huecos conocidos.**

- La copia ocupa disco (o memoria del motor) del orden del tamaño de `data_2`;
  sin lugar, el archivo cae a la pregunta de carga completa. No es un límite
  silencioso: la pregunta lo dice.
- Un archivo corto y muy ancho (menos filas que puntos de overview) tiene en
  memoria, como overview, todas sus filas: el modo lazy no le ahorra memoria
  frente a un lector eager que usara arreglos tipados. No se pierde nada
  respecto de antes, pero el ahorro grande es para archivos con muchos pasos.
- Recargar (🔄) copia el archivo de nuevo, entero: no hay continuación de
  las filas agregadas, como la hay en CSV. Mientras dura, las tablas de la
  copia anterior siguen ocupando su lugar; se sueltan al terminar.

### Implementado: marcas de muestras en lazy

*Marks → Samples* dibuja un punto por fila cuando el zoom les da lugar. En
memoria las filas están ahí. Un archivo lazy se dibuja desde el resumen y, con
zoom, desde cubetas de mínimo y máximo: ninguna de las dos cosas son sus filas,
y por eso el ítem respondía "todavía no".

Al mirarlo apareció por qué ni siquiera con mucho zoom llegaban las filas: la
consulta de ventana (`_queryColumnsRange`) solo devuelve filas crudas cuando
puede **estimar** que la ventana tiene pocas, y la estimación sale de
`totalRows`, que en un CSV abierto como `VIEW` es `null` a propósito (contar es
un escaneo). Así que un CSV lazy siempre recibía cubetas — dos puntos por
cubeta, que emparejan el instante más temprano con el valor mínimo, no una
fila.

- `getColumnsRange(…, { rows: true })`: la consulta de cubetas cuenta las filas
  de cada cubeta (`COUNT(*)`, en el mismo escaneo). Con eso sabe cuántas filas
  tiene la ventana de verdad. Hasta ~1,2 × el presupuesto visual devuelve las
  filas (`exactRows`): directamente de las cubetas si cada una tiene una fila
  (su mínimo es esa fila; sin segundo escaneo), y si alguna tiene varias —
  timestamps repetidos— leyéndolas, un escaneo más de la ventana.
- Solo se pide con *Samples* activo: sin él la consulta y su respuesta son las
  de antes, y se guardan en caché aparte.
- Las filas quedan en la traza con la ventana que cubren (tres veces la
  visible); mover o acercar la vista dentro de ellas no consulta el archivo.
- La decisión de dibujar puntos es la misma función que en memoria
  (`sampleMarkersVisible`, con su histéresis), alimentada con el gemelo lazy de
  `sampleWindow`: exacta, leída del archivo, e instantes distintos a la vista.

**Hueco que queda, dicho en la UI**: una señal que existe solo en el resumen (sin
columna ni expresión en el archivo) no tiene filas que marcar; si es todo lo
que hay en el panel, el ítem lo dice (`timeseriesSamplesLazy`).

Costo: con *Samples* activo y la ventana ya chica, un CSV con timestamps
repetidos en la ventana paga un segundo escaneo por zoom nuevo (en Parquet, con
*pushdown*, es despreciable). Sin repetidos, ninguno.

Pruebas: `scripts/test-lazy-sample-rows.mjs` (DuckDB-WASM real: las filas de una
ventana chica, bit a bit contra el archivo en memoria — una fila por cubeta,
filas que comparten instante, huecos e ±inf, dos señales, eje generado, el
límite y la caché) y `scripts/e2e-lazy-sample-markers.mjs` (Chromium: el mismo
CSV de 12 MB entero y en lazy, los mismos puntos sobre las mismas filas con los
mismos zooms, y ninguna consulta nueva al moverse dentro de las filas leídas).

### Implementado: timestamps repetidos en lazy

*Marks → Repeated* marca dónde el eje de tiempo tiene un mismo instante en
varias filas seguidas: barras rojas arriba con el zoom alejado, y un anillo en
cada punto repetido cuando se ven las muestras. En memoria sale de las rachas
de la columna de tiempo; un archivo lazy no la tiene.

- **Las rachas las encuentra DuckDB** (`src/data/repeated-buckets-sql.js`), con
  la definición del núcleo: filas *consecutivas* con el mismo instante finito.
  Con ventanas en streaming sobre todo el archivo (`LAG`, `LEAD`, `ROW_NUMBER`
  y un `MAX` corrido de la fila donde empezó la racha): sin ordenar y sin
  agrupar las filas, memoria plana. El plan lo confirma
  (`STREAMING_WINDOW`, y el único sort es el de la respuesta).
- **La respuesta es una fila por columna de pantalla** con algún instante
  repetido: cuántos, la racha más larga y su instante. Es exactamente a lo que
  `repeatedMarksForView` reduce las rachas de un archivo en memoria, y esa
  misma función las mezcla (`columnMarks`), así que un panel con un archivo
  lazy y otro en memoria da un solo juego de marcas.
- La misma pasada cuenta los instantes repetidos de **todo** el archivo, que es
  lo que le dice al ítem del menú si hay algo que marcar.
- Con zoom, los anillos se cuentan en las filas leídas para los puntos (sección
  anterior).
- Una petición por panel y archivo, con `AbortSignal`; una vista nueva reemplaza
  a la que supera y las barras de la vista anterior quedan hasta que llega la
  respuesta.

**El ítem del menú**: hasta leer el archivo no se sabe si repite algún
instante, así que se ofrece; activado, espera con "Leyendo los timestamps
repetidos del archivo…" y después muestra las marcas o dice que no hay (y se
puede desactivar). El texto `timeseriesRepeatedLazy` cambió de "todavía no" a
ese.

**Tolerancia declarada**: la columna de un instante se calcula sobre los
valores de tiempo del archivo. Con un desplazamiento de tiempo o una unidad de
visualización aplicados, un instante que cae justo en el borde de una columna
puede dibujarse una columna (3 px) al lado de donde lo pone el camino en
memoria; sin transformación las marcas son idénticas.

Costo: cada vista nueva con *Repeated* activo y sin puntos es una pasada por el
archivo (en CSV, un re-escaneo, como cada zoom).

Pruebas: `scripts/test-lazy-repeated-marks.mjs` (DuckDB-WASM real: marcas y
barras iguales a las del núcleo en memoria — archivo entero y ventanas, varios
anchos, rachas de 2 a 7 filas, empates, filas sin tiempo, columna desordenada,
racha mínima más larga, panel mixto, eje generado, plan en streaming y
cancelación) y `scripts/e2e-lazy-repeated-marks.mjs` (Chromium: el mismo CSV de
12 MB entero y en lazy, las mismas barras, textos y anillos con los mismos
zooms; un archivo lazy sin repetidos).

### Implementado: las series de un netCDF por trozos

El lector de netCDF ya no tiene el archivo en memoria —netCDF3 por rangos de
bytes (`src/gridded/nc3-reader.js`), netCDF4 por h5wasm montado con WORKERFS
(`src/gridded/hdf5-input.js`, que lee por `File.slice` y nunca copia el
archivo)— pero sí las series que construye, un `Float64Array` cada una. Ese es
el muro: un subconjunto de 500 puntos de rejilla por un millón de pasos son
cuatro gigabytes de arreglos, así que el archivo se rechaza antes de leerlo
(`checkLoadLimit`, y los topes de `netcdf-parser.js`: 32 M de valores por
lectura entera, 10 000 series, y un subconjunto espacial espaciado de una
variable reticulada).

`src/parsers/netcdf-columns.js` entrega esas mismas series por trozos de pasos
de tiempo, con la forma que `src/data/columnar-ingest.js` copia a tablas del
motor y adopta como dataset lazy: la misma que habla el lector del `.mat` de
OpenModelica. Nada de lo que viene después sabe que las filas salieron de un
netCDF.

**Las mismas series, exactamente.** Qué coordenada es el eje X, qué variables
se alinean con ella, en cuántas series se abre cada una y cuáles se quedan lo
decide `_planGeneric` —la misma función que corre el camino en memoria, no una
segunda lectura de las reglas— y cada bloque de valores pasa por el mismo
`decodeNumeric`, cuyo `_FillValue` y `scale_factor` son por valor, así que un
bloque tiene los dobles que la serie entera habría tenido en esas filas.
`_readSeriesSlab` es la aritmética de `_readSeriesBatch` para las filas de un
trozo: una lectura del archivo por variable por trozo, y todas las series de
esa variable salen de esa lectura, así que una variable comprimida se
descomprime una vez y no una vez por serie (el error que costó 75 s en un
archivo de 3,6 MB cuando las series se leían de a una).

El sumidero aprendió las tres cosas que un netCDF necesita y una trayectoria
no:

- `extra` en una variable declarada, para lo que la forma genérica no tiene
  campo: el nombre que se muestra, las unidades, la procedencia netCDF y, para
  el eje, el tipo de dato que decidió el camino en memoria (la conjetura del
  propio dataset, hecha sobre una columna de una tabla, llama "real" a un eje
  de tiempo);
- `timeKind`, para que un eje CF de milisegundos siga siendo un calendario en
  vez de leerse como un número;
- `buildTree`, para que el árbol agrupe las series por el dataset del que se
  cortó cada una, bajo las dimensiones del archivo y sus atributos globales,
  como en memoria.

**Cómo llega al motor.** El archivo se lee en el worker de parsing, que es el
único lugar donde se puede leer por partes (`FileReaderSync`, y el WORKERFS
sobre el que se monta h5wasm, no existen fuera de un worker), y DuckDB-WASM
vive en el hilo principal. Los bloques cruzan **de a uno y a pedido**: el
sumidero pide el siguiente solo cuando terminó de insertar el anterior, así que
el worker nunca se adelanta al motor y no se acumula ninguna cola. Esa es toda
la contrapresión, y es la razón de que sean tres pedidos comunes
(`netcdf-columns:open`, `:block`, `:close` en `src/workers/parse-handlers.js`)
y no un canal propio — la misma forma que usan los datasets reticulados para
sus mapas. El lector queda abierto en el worker entre pedido y pedido, bajo el
id que el hilo principal le dio, y se cierra haya terminado la copia, fallado o
cancelado. Del otro lado, `src/data/netcdf-columns-client.js` arma con eso el
lector que el sumidero lee.

El árbol viaja como **datos**: el esqueleto que el lector entrega lleva una
marca en lugar de cada variable que el sumidero construye, y
`netcdfTreeFromSkeleton` pone las construidas en su lugar del otro lado. Una
hoja que no es una marca —los metadatos del archivo, sus atributos globales,
las coordenadas que no se grafican— viaja como está.

**Dónde se engancha.** Un netCDF no se juzga por el tamaño del archivo sino por
lo que sus series cargarían, así que el modo lazy se pide **donde ese límite se
descubre**: en el `NETCDF_OVER_LIMIT` de `_parseNetcdfFileByParts`, antes de
preguntarle al usuario si lo carga entero. Si hay dataset lazy, no hay pregunta
que hacer; la pregunta queda para cuando no lo hay (sin motor, sin worker, un
archivo que el lector no toma, o sin lugar en el motor para la copia). La copia
en sí la hace `_openLazyColumnar`, que es el `_openLazyMat` de antes
generalizado: los dos formatos comparten el presupuesto de disco, el progreso
(`lazyIngestCopying`, renombrada de `lazyMatCopying` en los cinco idiomas) y el
camino de cancelación.

**Huecos conocidos:**

- la coordenada X se lee entera, como la lee el camino en memoria, porque toda
  decisión sobre el eje se toma de sus valores: 8 bytes por paso, unos 250 MB a
  30 millones de pasos. Lo que esto levanta es el costo de las *series*, que es
  donde está el tamaño de un netCDF (una por variable y por punto de rejilla);
- una variable que no se puede leer por trozos (sin `supportsSlice`) y una red
  PyPSA se dejan al camino en memoria, enteras;
- las fixtures del repositorio tienen ejes cortos: la más larga es la descarga
  tipo ERA5 chunkeada en el tiempo, de 96 pasos y 48 series, que forzada a
  bloques de ocho valores se lee en 96 bloques —el mismo camino que un millón de
  filas en mil bloques, chunk por chunk— pero ninguna tiene un eje de miles de
  pasos. Medirlo con un archivo real queda pendiente.

**Pruebas:** `scripts/test-lazy-netcdf.mjs` (`npm run test:lazy-netcdf`) lee
cinco fixtures dos veces —entera y por trozos sobre un DuckDB-WASM real— y
compara las variables y su orden, el tipo, la descripción, el nombre mostrado,
las unidades, el tipo de dato, si es constante, la interpolación y la
procedencia de cada una; los metadatos, hasta las notas de las variables
salteadas o cargadas en parte; **todas las filas de todas las series**; y el
árbol. netCDF3 clásico y de 64 bits, un netCDF4 agrupado, un calendario CMIP
sin años bisiestos, una descarga tipo ERA5 cuyas 144 series son un subconjunto,
y un cutout de atlite. Sin el `decodeNumeric` por bloque la prueba falla, así
que no está comparando nada.

Del cableado, en la misma prueba: **el cruce del worker**, con la descripción
del lector y cada bloque pasados por `structuredClone` —lo que `postMessage`
les hace, así que una función o cualquier otra cosa que no se pueda clonar
falla acá y no en el navegador— y los bloques pedidos de a uno por
`netcdf-columns-client.js`; y una guardia que falla si la carga deja de pedir
el dataset lazy donde encuentra el límite, o lo pide después de preguntarle al
usuario. Y en el navegador, `scripts/e2e-lazy-netcdf.mjs`
(`npm run e2e:lazy-netcdf`): el mismo archivo abierto dos veces, entero y en
modo de ahorro, con las mismas variables, los mismos nombres mostrados, tipos y
unidades, el mismo árbol, el mismo eje de calendario, las mismas estadísticas
del panel y las mismas filas dibujadas — y sin una pregunta. Lo único que esa
prueba sustituye es el límite (64 bytes, porque ninguna fixture carga más de
unos kilobytes y Settings toma megabytes enteros); todo lo que viene después
—el worker, los bloques, el motor, el dataset— es lo de verdad.
### Implementado: una fórmula construida sobre otra, sobre todas las filas

De las dos causas que dejaban una fórmula sobre el resumen, una la alcanzaba
cualquiera.

En un archivo lazy una variable derivada no es un arreglo: es su SQL. Y un
nombre, al resolverse, devuelve **el SQL de lo que lee**, que el traductor
trata como barato de repetir. Eso es cierto de una columna
(`"velocidad"::DOUBLE`) y no de una fórmula construida sobre otra, que lleva
adentro el SQL entero de la de abajo. Así que una fórmula que menciona dos
veces a la anterior **duplicaba el texto**, y una cadena —el resultado
anterior y un poco de aritmética, lo que uno escribe explorando— lo duplicaba
en cada paso. Medido sobre una cadena de ese tipo: 183, 379, 997, 2149, 2317,
2513, 5265, 10 685, 10 853, 11 049 caracteres, y **el paso 11 se rendía** por
los 20 000 de `MAX_SQL_LENGTH`: esa variable y todo lo que se construyera
encima se quedaban sobre el resumen, con los siete rechazos que eso arrastra.

Ahora un nombre cuyo SQL pasa los 600 caracteres y se menciona más de una vez
**se calcula una vez como columna del FROM** (`asColumn`, el mismo mecanismo
que usan `diff()` y `cumsum()`), y cada mención lee esa columna. La misma
cadena llega al **paso 62** antes de rendirse, y la de la prueba —cuyas columnas tienen nombres más cortos, así que se apoya más en el texto— del paso 8 al 35, contando el texto de las
columnas que el FROM calcula, que es lo que el traductor mide.

**Por qué no un lambda.** El traductor ya tiene `share()`, que ata un valor
calculado a una variable de lambda (`list_transform([x], lambda v: …)[1]`) y
sirve para que `log(log(log(x)))` no crezca como 2^n. Atar así cada paso de la
cadena deja el FROM intacto y conserva el empuje del filtro de rango, pero
anida un lambda por paso: con dieciséis, la primera consulta **se quedó sin
memoria** en DuckDB-WASM. Medido, y por eso la columna.

**Lo que cuesta.** Una columna del FROM se calcula sobre las filas del archivo
*antes* del filtro de rango de la consulta —tiene que ser así para que una
ventana vea todas las filas—, así que un zoom sobre una fórmula de ese tipo
lee el archivo entero. Es exactamente lo que ya le pasa a cualquier fórmula
con un `diff()` adentro, y solo lo paga la mención que de otro modo se
escribiría dos veces.

**Lo que sigue sin forma SQL**, y queda como límite declarado: un nombre que no
resuelve —una columna de texto (una 0/1 sí la tiene: "las señales 0/1 en
lazy"), el resultado de una herramienta
cuya tabla se borró, una variable de índice independiente— y el tope de 20 000
caracteres como red, ahora a 62 pasos de profundidad en vez de 11.

**Pruebas:** el bloque de la cadena en `scripts/test-formula-sql.mjs`
(`npm run test:formula-sql`): dieciséis pasos, cada uno calculado en memoria
desde el anterior y en SQL desde el SQL anterior con sus columnas, comparados
fila por fila sobre el DuckDB-WASM real y **exactos** (toda la cadena es de la
familia exacta: + − × ÷, `sqrt`, `abs`, `min`), sobre los valores de borde del
archivo de prueba: ceros con signo, los dos infinitos, NaN y los dobles
extremos. Y el largo total medido, que falla si la duplicación vuelve.

### Regla: lo nuevo nace funcionando en lazy

Este ajuste se escribió después de la fase 4 sin pensar en lazy, y reabrió una
diferencia que la fase 4 había cerrado en todo lo demás. Para que no vuelva a
pasar, la regla está escrita donde se lee al trabajar —`CLAUDE.md` para las
sesiones de Claude Code y `CONTRIBUTING.md` para las personas—: **todo
análisis, herramienta de datos o exportación nueva trabaja sobre todas las
filas de un archivo lazy y da el resultado del modo estándar**, leyendo el
archivo (SQL, o un stream por trozos con un núcleo que acumula), nunca el
resumen en memoria; sin topes ni muestras silenciosas; con la píldora de
cálculo y su botón Cancelar mientras trabaja, sin borrar el resultado
anterior; y con su prueba de paridad sobre DuckDB-WASM real. Lo que no
pueda ser exacto lo dice en la interfaz y queda anotado aquí.

### Implementado: ruido en las fórmulas (`rand()`, `randn()`), idéntico en lazy

Las fórmulas tienen ahora `rand()` (uniforme en [0, 1)) y `randn()` (normal
estándar), y dos funciones más, `floor()` y `mod()`. Las cuatro tienen forma
SQL, así que una variable calculada con ruido sobre un archivo lazy cubre
**todas las filas**, y da **los mismos doubles** que en memoria.

`floor()`, `mod()` y `step(a - b)` leen como entero (o como iguales) un valor
que lo es con 14 cifras —`50*0.58` da 28.999999999999996 y cuenta como 29—,
para que el salto de un diente de sierra o de una onda cuadrada caiga en su
muestra (`docs/data-generator.md`, «A jump falls on the sample it was asked
for»). La forma SQL escribe las mismas operaciones en el mismo orden: los
mismos doubles, también en las filas que quedan a un pelo de un ciclo entero
(`scripts/test-formula-sql.mjs`).

- El ruido no es una secuencia sino una función de la posición: la muestra *i*
  depende solo de (semilla, flujo, *i*) — `src/expr/noise.js`. Un hash entero
  de 32 bits de la fila, luego 53 bits uniformes, y la normal por Box–Muller
  escrita solo con aritmética entera y las operaciones que IEEE 754 fija
  (+ − × ÷ √): ni `Math.log` ni `Math.cos`, que difieren en el último bit
  entre motores, ni sus equivalentes de DuckDB.
- En SQL (`noiseSql`) es la misma aritmética, operación por operación: enteros
  `UBIGINT` (el producto de dos números de 32 bits cabe en 64 sin signo; DuckDB
  da error al desbordar en vez de envolver), y cada paso compartido como una
  columna del FROM, igual que `diff()`. La posición es el número de fila, una
  columna de ventana (`rowIndexWindow`), así que una consulta con zoom sobre
  una fórmula con ruido lee el archivo entero — lo mismo que ya pasa con
  `diff()`.
- La semilla vive en la definición de la variable (`derivedByFile`) y se guarda
  con la vista. `rand(7)` nombra la suya.
- Medido sobre 2 M filas en DuckDB-WASM (Node): `rand()` 0,3 s, `randn()`
  0,4 s; en JavaScript, 0,02 s y 0,07 s. `randn()` son unos 3 700 caracteres
  de SQL; seis ruidos en una fórmula caben bajo el límite de 20 000.
- Paridad: `scripts/test-noise.mjs` (forma SQL contra la compilada, bit a bit,
  200 000 filas) y `scripts/test-lazy-noise.mjs` (el mismo CSV lazy y en
  memoria, por el código de variables calculadas de la app: columnas, fórmula
  sobre fórmula, `cumsum(randn())`, filas filtradas, eje generado, un rango).

Un **conjunto de datos generado** (Crear datos, `docs/data-generator.md`) vive
siempre en memoria: no hay archivo que dejar en DuckDB, y su límite (16 M de
valores, puntos × señales) está por debajo de donde el modo de ahorro de
memoria empieza a hacer falta. Por eso `t` —los segundos desde el inicio del
conjunto, el operando de sus fórmulas— no tiene ni necesita forma SQL; `exp()`,
añadida con él, sí la tiene (y está en `scripts/test-formula-sql.mjs`).

### Implementado: las señales 0/1 en lazy, como en memoria

Una serie que sólo vale 0 y 1 (el estado de una llave en un resultado de
Modelica, un `step()` de fórmula) es "booleana" para la app: se dibuja en
escalones. En lazy quedaba afuera de tres caminos, aunque en el motor es una
columna DOUBLE (la copia de `columnar-ingest.js`) o una expresión numérica:
el panel de herramientas no la ofrecía como fuente (y el asistente se negaba
a correr una), una fórmula que la leía no tenía forma SQL y vivía sólo sobre
el resumen, y `refreshOverview` no la volvía a leer, así que su resumen
quedaba con los instantes viejos mientras el eje de tiempo tomaba los
nuevos. Ahora entra en los tres como cualquier número (`castDouble`); sólo
el texto queda afuera. `npm run e2e:lazy-mat` abre el mismo resultado en
memoria y en lazy y compara, fila por fila sobre una ventana del archivo,
la serie 0/1, un filtro y una fórmula sobre ella (bit a bit) y una media
móvil (a 1e-12: SQL suma en otro orden), y que su resumen sigue al eje.

### Implementado: outliers elegidos a mano, y la sensibilidad de los picos hasta 20

*Quitar outliers → Manual*: los puntos se eligen en el gráfico con
rectángulos (añadir, o quitar con Alt o con *Deseleccionar*) y clics (un clic
cambia un punto de lado). Lo que se guarda es la **lista de acciones, en
orden, en coordenadas de los datos** — el tiempo de la fila tal como lo leen
los kernels (el eje, o la posición de la fila si el archivo no tiene tiempo) y
el valor de la variable —, no en las del gráfico
(`src/compute/kernels/outliers.js`, `manualOutlierFlags`). Cada fila se juzga
sola, así que en lazy es un núcleo sin estado más del ejecutor por trozos
(`_lazyOutlierKernel`, rama `manual`: el tiempo de cada fila del stream, o su
número entre las filas servidas), y el reemplazo por interpolación es el de
siempre. Mismos bits que en memoria.

Lo que el modo lazy muestra de otra forma, y la UI lo dice: antes de crear la
variable, el panel no cuenta los puntos elegidos de un archivo lazy (dice
cuántas acciones hay y que el conteo se hace sobre todas las filas al
crearla); los anillos que marcan los puntos elegidos se dibujan sobre los
puntos que el gráfico tiene en pantalla, que con el zoom son las filas del
archivo. La selección, el conteo final y el resultado cubren todas las filas.

La sensibilidad del detector de picos va ahora de 1 a 20: 1–10 sin cambios
(ventana de 51), 11–20 con ventanas más estrechas y umbrales más bajos
(`spikeParamsFromSensitivity`); el solape de los trozos lazy
(`spikeOverlapRows`) sigue la ventana.

Paridad: `scripts/test-lazy-window-tools.mjs` (elegidos a mano con NaN e
interpolación, por el ejecutor en trozos de 1, 777 y 5000 filas, con filtro de
filas y con eje generado; picos a las sensibilidades nuevas) y
`scripts/test-window-chunks.mjs`; la semántica en
`scripts/test-outliers-manual.mjs`; en el navegador,
`scripts/e2e-outliers-manual.mjs` (en memoria, con el puntero) y
`scripts/e2e-lazy-data-tools.mjs` (lazy, el conteo sobre el archivo).

### Implementado (fase 4b-5): los resultados en disco, conservados entre sesiones, y la continuación en vivo

Lo que la 4b-4 dejó sin hacer, más dos cosas que su sección había apuntado
como trabajo futuro.

#### El desborde de los resultados: la base de DuckDB en OPFS

El diseño pedía, por encima del presupuesto en memoria, escribir los
sumideros como Parquet: en OPFS en la web y por el DuckDB nativo del proceso
principal en el escritorio. No se hizo así. Lo que se hizo es lo que el §10
proponía como reemplazo: **la base entera en un archivo de OPFS**, donde
DuckDB pagina solo a disco las tablas que no entran en `memory_limit`. Las
razones:

- **Sirve igual en el escritorio.** La ventana de Electron carga la página
  desde `http://127.0.0.1:<puerto>` (`electron/main.cjs`): un contexto
  seguro, con el mismo OPFS que Chromium. Un camino para los dos, sin IPC.
- **Se puede verificar acá.** El módulo Parquet de DuckDB-WASM no se puede
  bajar en este entorno (§8: el proxy responde 403), así que leer un
  sumidero Parquet en el navegador no se habría podido probar; la base en
  OPFS sí (`e2e:lazy-disk-results`).
- **No cambia cómo se leen los resultados.** Un sumidero sigue siendo una
  tabla, unida por posición al archivo (`_joinedRelationSql`): ni el
  ejecutor, ni los escritores, ni las consultas saben dónde vive la base.

Lo que hace `DuckDbSource`:

- **Abrir.** `_openDatabase` prueba `opfs://omv-db-0.db`, `-1`, …, hasta seis
  *ranuras*: un archivo de OPFS lo tiene abierto una sola pestaña, así que la
  primera pestaña toma la 0 y una segunda la 1. Si OPFS no existe (contexto no
  seguro, navegador viejo), lo niega o todas están tomadas, la base se abre en
  memoria, como antes. La detección no puede preguntar por
  `createSyncAccessHandle`, que existe solo dentro de los *workers* (el de
  DuckDB); lo decide la apertura misma.
- **`memory_limit` de 1,5 GiB** con la base en disco (en memoria no se fija,
  como antes). La 4b-1 midió que de 256 MiB para arriba los escaneos y las
  pasadas corren igual; 1,5 GiB deja entrar una carga completa dentro de los
  límites de la app y deja lugar en el *heap* de wasm para lo que DuckDB no
  cuenta.
- **La carga completa escribe una tabla `TEMP`**: con la base en disco, una
  tabla normal pasaría por el disco filas que se leen una vez y se borran.
- **Una base abierta de nuevo** (una recarga) trae lo que dejó la sesión
  anterior. Sus tablas y vistas se borran (sus nombres chocarían con los de
  esta sesión), salvo los resultados conservados (abajo); los archivos de
  ranuras que ninguna pestaña tiene se borran también.
- **El presupuesto pasa a ser el disco**: antes de cada trabajo,
  `refreshDiskBudget` lee `navigator.storage.estimate()` y **mide lo que el
  almacenamiento admite de verdad** (abajo); los resultados pueden tomar el
  80 % de lo menor. El mensaje es otro (`dataToolSinkDiskBudget`).
  "Resultados en memoria" sigue valiendo cuando la base está en memoria.
- **Una ventana privada no es un disco.** Encontrado con el bench: en una
  ventana de incógnito (y en los contextos de Playwright, que lo son) el
  navegador guarda el almacenamiento del origen **en memoria**, con un tope
  propio — medido en Chromium: ~940 MB en una máquina de 16 GB, mientras
  `estimate()` decía 3,2 GB —, y pasado ese tope **una escritura en OPFS no
  falla: no está cuando se relee**. La base de DuckDB deja de crecer y sus
  lecturas se cuelgan; el bench se trabó en el sexto sumidero de 20 M filas,
  y la misma prueba en un perfil persistente escribió 1,27 GB de tablas no
  comprimibles y releyó sus 180 M filas exactas. Chrome no deja saber si una
  ventana es privada, así que se mide: un *worker*
  (`src/workers/opfs-probe-worker.js`) estira un archivo de prueba al tamaño
  (`truncate`), escribe un byte al final y lo relee. En un disco es un archivo
  disperso y tarda un milisegundo; en memoria se rechaza pasado lo que hay, y
  partiendo a la mitad se acota a 16 MB. Un almacenamiento que admite 2 GiB es
  un disco y no se pregunta más. Así, un trabajo que no entra se rechaza con
  el mensaje del disco en vez de trabar el motor.
- **Un ajuste**: *Resultados de las herramientas de datos*, "En el disco
  (almacenamiento del navegador)" o "En memoria". Se lee al arrancar el motor;
  Ajustes dice dónde están ahora (y por qué en memoria, si no se eligió).

#### Conservados de una sesión a la otra

Lo que el diseño proponía para el escritorio — reutilizar un Parquet
temporal si la huella de la fuente coincide — está hecho para la web y el
escritorio con la misma base en OPFS: **un resultado sobrevive a la pestaña**,
y una recarga, una sesión restaurada o el mismo archivo abierto otra vez lo
adoptan en lugar de volver a correr el trabajo (20–30 s por herramienta en
20 M filas, sección siguiente).

- **La clave**: la versión y el *build* de la app (un kernel que cambió con
  una actualización no debe servir lo que calculó el anterior), la **huella
  del archivo** (`fileFingerprint`: nombre, tamaño, fecha, ruta en el
  escritorio, y un SHA-256 de sus primeros y últimos 64 KiB, para que un
  archivo reescrito con el mismo tamaño y fecha no pase por el mismo), **cómo
  se lee** (el perfil CSV, la proyección, el filtro de filas, la expresión de
  tiempo) y **qué calculó el trabajo** (el SQL de su fuente, el eje y los
  ajustes normalizados). El SQL que arma la app nombra sus variables lambda
  con un contador de la sesión (`__omv_0`, …, `__omv_a`): en la clave se
  renumeran en orden de aparición.
- **El nombre**: el resultado se escribe en `omv_kept_<hash de la clave>`. Como
  las columnas de un sumidero toman su nombre del de la tabla, el SQL de lo
  construido encima es el mismo de una sesión a la otra: **una herramienta
  sobre un resultado conservado se conserva a su vez** (la media móvil de una
  señal rellenada).
- **El catálogo** (`omv_kept_results`) guarda la clave, la tabla, su forma, sus
  filas y lo que el panel dice del trabajo (sus conteos), y cuándo se usó.
  Sumideros y datasets de remuestreo y colapsar por igual; un dataset
  conservado recibe la clave como huella, así lo calculado sobre él se
  conserva también.
- **Cerrar el archivo no lo borra**, y una tabla conservada que leen dos
  archivos se cuenta por archivo. Juntos pueden ocupar 4 GiB y la mitad de la
  cuota; por encima se van los menos usados, nunca uno que un archivo lee.
  Ajustes dice cuánto hay y tiene un botón para borrarlo.
- **No se conserva**: un archivo con actualización en vivo (no es lo que era),
  ni nada con la base en memoria. Un resultado que una continuación va a
  reescribir deja de estar conservado antes.

#### La actualización en vivo por continuación

Un archivo que crece volvía a correr cada herramienta desde la primera fila.
Ahora sigue desde donde quedó:

- **Toda salida que da un `push` es final**: espera las filas que necesita. Lo
  provisorio es solo lo que da el `flush` del final — las filas que el kernel
  seguía esperando, resueltas como si la serie terminara ahí.
- **Cada kernel guarda y repone su estado** (`save()`/`load()`): la media
  móvil y su detrend, el filtro hacia adelante y su adelanto/retardo, la
  integral, el relleno, el tiempo entre flancos, y los adaptadores de solape y
  de mirada hacia adelante. `cloneKernelState` copia solo la vista de cada
  arreglo, no su buffer entero.
- **El ejecutor**, con `resumable`, guarda el estado justo antes del `flush`
  (dando antes los núcleos de picos en vuelo, que no son estado copiable),
  hace el `flush` y repone el estado: ese es el *resume*, con la cola de filas
  que el `flush` respondió. `continueChunkedJob` lee el archivo desde la fila
  siguiente a la última leída, empuja en ese estado, vuelve a hacer el
  `flush`, y **reescribe el sumidero desde la primera fila provisoria**.
- **En una transacción**: el escritor borra la cola y escribe lo nuevo en su
  propia conexión dentro de `BEGIN … COMMIT`, así una consulta ve el
  sumidero de antes o el de después; un fallo hace `ROLLBACK` y la
  herramienta corre de nuevo desde la primera fila.
- **Cuándo continúa**: solo en un archivo con actualización en vivo (el
  estado vive en memoria), y cuando nada de lo que el kernel leyó puede haber
  cambiado: la misma carga, el mismo SQL de la fuente y los mismos ajustes;
  una fuente estable al agregar filas (una columna, o SQL fila por fila — no
  una ventana como la derivada o `diff()`, cuya última fila cambia, ni la
  salida de otra herramienta, cuya cola reescribe su propia continuación); el
  mismo paso del eje para el filtro, la integral y el relleno. El filtro de
  fase cero (su vuelta recorre todo) y una corrida IQR (cada fila mueve sus
  cotas) corren de nuevo.

#### *Completar marcas de tiempo* y el guardado de un dataset

- El modo *completar marcas de tiempo faltantes* del remuestreo se ofrece en
  lazy: `_lazyRegularSampling` juzga sobre el archivo lo que
  `detectRegularSampling` juzga sobre el arreglo — los pasos en orden (`LAG`),
  el primero no finito o hacia atrás decide cuál de los dos se informa, la
  mediana exacta de los pasos positivos, el múltiplo redondeado de cada paso —.
  El panel dice que está midiendo y ofrece el modo cuando el veredicto llega.
  La grilla ya salía de la misma mediana.
- *Guardar como archivo* de un dataset lazy lee su tabla por trozos y junta el
  texto en partes de `Blob` de 32 MB, como la exportación exacta: sin más
  límite que el disco (antes, 60 M celdas en un arreglo). Los bytes que pide
  un proyecto conservan el tope.

#### Errores encontrados en el camino

- La continuación borraba la cola desde la fila *siguiente* a la escrita (el
  `DELETE` leía el cursor del escritor cuando ya había avanzado): la prueba de
  paridad lo encontró en la primera corrida.
- La clave de continuación se calculaba con los ajustes como se crearon, y la
  app los normaliza después (un detrend gana `method` y `order`): ninguna
  continuación habría coincidido. Se calcula sobre los normalizados.
- Dos archivos que adoptan la misma tabla conservada: cerrar el primero la
  sacaba de los sumideros vivos y el segundo la borraba. Se cuentan.
- En una ventana privada, pasado el tope de su almacenamiento en memoria, el
  motor se trababa sin error (arriba). La sonda lo mide antes de cada
  trabajo.
- La detección de OPFS preguntaba por `createSyncAccessHandle`, que solo existe
  dentro de los *workers*: en la página daba "no hay OPFS" siempre. La decide
  la apertura.

#### Pruebas

- `scripts/test-lazy-live-continuation.mjs` (DuckDB-WASM en Node): 17
  herramientas (media móvil con dos ventanas, detrend, filtro con adelanto y
  con retardo, integral que puentea huecos con sus tres métodos, relleno
  lineal, pchip y suavizado con límite, tiempo entre flancos retenido y en el
  flanco, picos con NaN e interpolados, límites duros interpolados) sobre
  cuatro agregados (1, 37, 2500 y 3455 filas, uno que cierra un hueco abierto
  al final de la primera parte): **bit a bit** con una corrida sobre el
  archivo crecido entero, los conteos incluidos; el sumidero en el orden del
  archivo y leído por la variable; una continuación que falla y una
  reescritura abortada; lo que no continúa. Dos errores inyectados (no reponer
  la suma de la media móvil; no reponer los contadores del filtro) los detecta
  cada uno.
- `scripts/test-lazy-kept-results.mjs` (DuckDB-WASM en Node, la base marcada
  "en disco" a mano): cinco trabajos y un remuestreo y un colapsar adoptados en
  la segunda sesión con los valores y conteos de una corrida; otro archivo,
  otros ajustes, otra lectura: corren; una base abierta de nuevo; el lugar y
  el desalojo; borrar; un archivo en vivo no conserva.
- `scripts/test-lazy-regular-sampling.mjs`: 14 ejes juzgados como
  `detectRegularSampling` los juzga.
- `scripts/e2e-lazy-disk-results.mjs` (Chromium, OPFS real): un CSV de 7 MB en
  lazy con "Resultados en memoria" en 1 MB; la base en la ranura 0; una media
  móvil de 400 000 filas calculada igual (en disco), bit a bit con el kernel;
  un filtro continuado en vivo sobre la base en disco, bit a bit sobre la
  columna crecida; el almacenamiento privado medido por debajo de la cuota
  que informa, y un trabajo que no entra rechazado con el mensaje del disco;
  una segunda pestaña en la ranura 1; tras recargar, la media móvil adoptada,
  no corrida; Ajustes; con "En memoria", la misma media rechazada por el
  límite; un perfil persistente reconocido como disco.

#### Medido: resultados más allá de la memoria

`node bench/disk-results.mjs --rows 20000000 --sinks 8 --limit 512MB`: el CSV
`t,a` de 20 M filas (359 MB) en lazy, el presupuesto de la app apagado
(`lazyResultsMb` 0) para que decida el motor, y medias móviles de todas las
filas una tras otra, cada una un sumidero tan largo como el archivo. Chromium
headless, **un perfil persistente** por configuración (el almacenamiento de un
navegador común, en disco), un hilo de DuckDB.

| Qué | En disco, límite de la app (1,4 GiB) | En disco, 512 MB | En memoria, 512 MB |
|---|---|---|---|
| Abrir en lazy | 12,5 s | 12,4 s | 11,8 s |
| Media móvil 1 / 2 / 3 | 17,5 / 17,8 / 17,2 s | 17,3 / 18,2 / 18,0 s | 16,7 / 17,2 s / ***Out of Memory*** |
| Medias móviles 4 a 8 | 17,1–18,8 s cada una | 17,6–18,5 s cada una | — |
| Memoria del motor con 8 (2 en memoria) | 1188 MB | **462 MB** | 291 MB |
| Archivo de la base | 1274 MB | 1274 MB | — |
| Zoom de 1000 filas leyendo todos los sumideros | 4,6 s (9 columnas) | 4,7 s (9 columnas) | 4,0 s (3 columnas) |
| Refresco del resumen | 9,1 s | 8,9 s | 8,5 s |
| Recargar la página y la media móvil 1 otra vez | **adoptada**, 7,6 s | **adoptada**, 7,8 s | — |

Lo que dicen:

- **Con la base en disco, los resultados no los limita la memoria**: con 512
  MB de límite entraron ocho sumideros de 20 M filas (1,3 GB en disco), con el
  motor quieto en 462 MB; con la base en memoria y el mismo límite, el
  tercero falla. Cada trabajo cuesta lo mismo en las tres (17–19 s: lo domina
  leer el CSV), y paginar no encarece el zoom ni el resumen.
- **Un resultado conservado se adopta en 7–8 s** contra 17 s de calcularlo:
  lo que queda es el refresco del resumen, que lee el archivo.
- **El sumidero ocupa ~7,4 B/fila** en el disco (147 MB por 20 M filas), lo
  mismo que en memoria; el presupuesto sigue contando 16.

### Medido: la 4b-3 y la 4b-4 sobre 20 M filas, en Chromium

`node bench/lazy-sink-job.mjs --rows 20000000 --configs memory`, ampliado con
los trabajos de la 4b-3 y la 4b-4: el CSV `t,a` de 20 M filas (359 MB) de la
4b-1, con un pico en `a` cada 5003 filas y un sello repetido cada 997. Los
huecos para el relleno y la integral salen de la app misma: `ah` es `a` con
sus crestas cortadas por límites duros (SQL sobre el archivo), rachas de
algunas decenas de filas, 664 284 en total. Una tercera columna habría
llevado el archivo a 527 MB, por encima de los 500 MB donde la app ofrece
convertir a Parquet primero, que acá necesita la red. Chromium headless, un
hilo para DuckDB, dos workers de cómputo; la base en memoria, sin
`memory_limit`. Segundos:

| Qué | Segundos | Salida |
|---|---|---|
| Abrir en lazy | 8,2 | — |
| Pasada del eje del archivo entero (la 4a, la 4b-2 y la 4b-4 la comparten) | 34,2 | una vez por archivo |
| Media móvil, ventana 101 (4b-1, para comparar) | 17,9 | 20 M filas |
| Filtro hacia adelante / de fase cero (4b-2) | 18,0 / 31,7 | 20 M filas |
| Picos, reemplazo por NaN | 20,8 | 3998 picos |
| Picos, reemplazo por interpolación | 21,1 | 3998 picos |
| Límites duros (los huecos de `ah`) | 13,7 | 664 284 valores |
| Rellenar faltantes, lineal / pchip, sin límite de hueco | 21,4 / 21,3 | 664 284 muestras |
| Integral con *interpolar* | 22,2 | 20 M filas |
| Remuestreo, media por bins, Δt 0,01 (10× menos) | 19,6 | 2 M filas × 10 columnas |
| Remuestreo, lineal, Δt 0,002 (2× menos) | 27,5 | 10 M filas × 10 columnas |
| Colapsar sellos repetidos, media | 37,1 | 19 979 940 filas × 10 columnas |
| Correlación cruzada con 20 M filas | 0,0 | rechazada por el presupuesto, con la razón |

Lo que dicen:

- **Toda herramienta por trozos cuesta lo que una lectura del CSV**: 18–22 s
  por 20 M filas, ~1 M filas/s. Los picos, que en un hilo cuestan 10 s de JS
  por 20 M filas, quedan a 3 s de la media móvil porque sus núcleos corren en
  los dos workers mientras se lee el archivo. Rellenar faltantes y la
  integral con *interpolar* no se notan sobre la lectura.
- **Un dataset de remuestreo o colapsar lleva todas las variables numéricas
  del archivo** — acá la original y las nueve salidas que las herramientas
  anteriores dejaron —, y cuesta más que una herramienta de una columna
  porque escribe diez. Sus tablas ocupan **4,1 a 6,6 bytes por valor** tras
  la compresión de DuckDB; el presupuesto de resultados cuenta 8 por columna,
  más la del tiempo: no promete lo que no hay. Un zoom sobre el dataset lee
  su tabla, no el CSV: 3–7 ms.
- **La pasada del eje cuesta 34 s** en esta máquina (la doc de la 4b-2 midió
  20–24 s en otra). Medida la versión anterior a la 4b-3 contra la actual
  sobre 3 M filas en Node: 4,8–5,1 s las dos; los conteos que agregaron la
  4b-3 y la 4b-4 (filas, repetidos, tiempos no finitos) no la encarecen.

Tres cosas que el bench encontró, corregidas en la misma rama:

- **Colapsar 20 M filas agotaba la memoria del motor** (*Out of Memory: 3.1
  GiB/3.1 GiB used*, a los 100 s). Al adoptar la tabla del dataset, el
  resumen se armaba con `_overviewSql`, que numera las filas `ORDER BY
  tiempo` y ordena la tabla entera. La tabla ya está escrita en orden de
  tiempo: ahora se numera en orden de inserción (`ROW_NUMBER() OVER ()`, en
  streaming) y solo se ordenan las filas del resumen. Colapsar pasó a 37 s y
  la memoria del motor al final del bench, de 1679 a 784 MB.
- **La pasada del eje se hacía tres veces** por archivo (34 s cada una): el
  umbral de huecos de la integral (4a), el paso del filtro (4b-2) y la
  medición de los datasets (4b-4) tenían cada uno su propia caché o
  ninguna. Ahora las tres leen la de `_lazyAxisSteps`, y la segunda y la
  tercera cuestan 0 s.
- **El colapsador creaba seis arrays por racha**, casi uno por fila: ahora su
  estado vive en arrays asignados una vez y se reinicia en su lugar, con la
  misma aritmética (`test:dataset-chunks` lo sigue sosteniendo bit a bit). En
  300 000 filas, de 1,6 a 0,6 s.

Y uno que no es de estas fases: crear límites duros sobre un archivo lazy
fallaba (sección "Implementado: histograma exacto"), corregido ya en `main`.

### Implementado: la derivada del estado en la animación

La flecha de dx/dt de la animación de estados leía solo la señal que el archivo
llama `der(x)` (Modelica); con cualquier otro archivo —un CSV de un simulador,
el de Bloquitos— decía "not found". Ahora cada componente de dx/dt sale, en
este orden, de: la señal `der(x)`; si no existe, **la señal del archivo cuyos
valores son la derivada numérica de x** (etiqueta *auto*); si ninguna coincide,
**la derivada calculada** a partir de x (etiqueta *calculada*). Cada derivada
de la barra es un botón con su menú: la señal encontrada, la calculada,
ninguna, u otra señal del archivo, con filtro. Lo elegido viaja con las vistas
guardadas (`stateSlots.dxChoice`).

- **El núcleo** es uno (`src/utils/state-derivative.js`): la derivada centrada
  de las herramientas de datos (`computeDerivative`), las sumas de la
  comparación (`derivativeMatchSums`) y el criterio (`derivativeMatch`): la
  diferencia RMS relativa `sqrt(Σ(c−d)²/Σd²)` ≤ 0,05, sobre al menos el 90 % de
  las filas donde la derivada existe y no menos de 3; gana la menor, y la
  primera en caso de empate.
- **En memoria**, las dos cosas corren en el worker de cómputo cuando las filas
  son muchas (`analysis:derivativeMatch`, `analysis:stateDerivative`,
  `_analysisKernelOnRows`) y donde están cuando son pocas: los mismos bits.
- **En modo de ahorro**, nada sale del resumen:
  - la búsqueda es un agregado SQL sobre **todas las filas**
    (`DuckDbSource.getDerivativeMatchSums`): las mismas sumas, con la derivada
    centrada de las herramientas de datos (`derivativeWindows`), de a 100
    candidatas por consulta. Tolerancia declarada contra el camino en memoria:
    1e-9 relativo en las sumas (el orden de la suma es otro); la señal
    encontrada es la misma;
  - la derivada calculada se lee del archivo **en los instantes que la
    animación muestra** (`getDerivativeAtTimes`): cada instante del resumen es
    el tiempo de una fila real, y su derivada es la de las filas vecinas del
    archivo, no la pendiente entre dos puntos del resumen. Idéntica bit a bit a
    la del archivo en memoria en esas filas.
- **Progreso y cancelación**: la píldora compartida con su Cancelar
  (`_setAnalysisComputing`, `_analysisSignal`). Cancelar una búsqueda deja la
  derivada calculada; cancelar una lectura deja la etiqueta *cancelada* y
  ninguna flecha de dx/dt inventada. Nada vuelve a empezar solo: el menú ofrece
  buscar de nuevo, y elegir otra vez la calculada la lee.
- **IA**: `set_animation` con `derivatives` (auto, signal, computed, none), y
  `get_state`, `add_signal` y `get_analysis_result` dicen de dónde se lee cada
  derivada (`derivative_from`).
- **Pruebas**: `test:lazy-state-derivative` (paridad sobre DuckDB-WASM real:
  sumas, señal encontrada, derivada en los instantes de un resumen por reserva
  y de uno por tramos, huecos, eje generado, cancelación),
  `test:state-derivative`, `test:analysis-jobs`, `e2e:state-derivative` (en
  memoria, teléfono y modo de ahorro con Cancelar) y `e2e:ai-dashboard-anim`.

### Implementado: la animación de estados reproduce las filas del archivo

La animación de estados (2D y 3D) de un archivo en modo de ahorro reproducía
los instantes del **resumen** en memoria (unas 10 000 filas, o los mínimos y
máximos por tramo), sin decirlo. Ahora lee su trayectoria del archivo
(`src/plots/methods/state-trajectory-methods.js`,
`DuckDbSource.getStateTrajectory`):

- **Todas las filas de su rango**: las del archivo, en su orden y dentro del
  recorte, cuando son como mucho 200 000 (`STATE_ANIM_FRAMES`). Con más, la
  primera, la última y una de cada *n* — el mismo paso por filas que
  `getPhaseTrajectory` da al plot 2D —, y **se dice**: la barra muestra «Se
  reproduce 1 de cada n filas: m de N», y `set_animation`/`get_state` lo
  devuelven (`rows`, `state_rows`). Es un límite declarado (tabla de arriba),
  no una muestra callada.
- **Los mismos números**: los instantes y los valores de cada fila son los del
  archivo, bit a bit los del camino en memoria en esas filas
  (`_transformFetchedPhaseTrajectory`, el mismo código que el plot 2D). La
  **derivada** se lee sobre las mismas filas: los valores de la señal, o la
  derivada centrada calculada con las filas vecinas **del archivo** (no con las
  filas reproducidas) — una columna de ventana de `_stateDerivativeSql`.
- **Mientras se lee** la animación muestra el resumen («Resumen: m filas —
  leyendo el archivo…») con la píldora y su Cancelar; al llegar, el gráfico
  toma las filas en el instante que mostraba y sigue reproduciendo si
  reproducía. Las columnas de derivada se leen aparte de las de estado, así que
  cambiar una derivada no vuelve a leer la trayectoria.
- **Cancelar** detiene la lectura (`AbortSignal` hasta la consulta) y deja el
  resumen, con el botón «Leer el archivo»; la derivada calculada no se lee
  para el resumen mientras tanto, y nada vuelve a leer el archivo hasta que se
  pide (el botón, una nueva elección de derivada, `set_animation` con
  `read_file`).
- **Lo que queda sobre el resumen, dicho en la barra**: un archivo cuyas filas
  no están en orden de tiempo (no hay paso por filas que tenga sentido) y una
  variable de estado sin forma SQL.
- De paso: `getPhaseTrajectory` ya no falla en un archivo **sin columna de
  tiempo** (eje generado): la consulta filtraba por una función de ventana.
- **Exportar CSV** de la animación da las filas que se reproducen.
- **Pruebas**: `test:lazy-state-derivative` (la trayectoria contra el archivo
  en memoria sobre DuckDB-WASM real: todas las filas, el paso, la derivada del
  archivo en cada fila, un recorte, huecos, eje generado, cancelar y leer de
  nuevo) y `e2e:state-derivative` (filas e instantes del archivo en pantalla,
  el paso y su aviso, la derivada en cada cuadro, seguir reproduciendo,
  Cancelar, el botón y `read_file`).
- **Lo que no cambia**: la animación sigue reproduciendo el resumen ("Hueco
  abierto", en la sección 0).

## 8. Riesgos y decisiones abiertas

- **Parquet es una extensión que se descarga en tiempo de ejecución.
  Resuelto: la app la sirve ella misma.** Encontrado midiendo la 4b: en
  DuckDB-WASM 1.32 (DuckDB v1.4.3) el bundle no incluye el lector ni el
  escritor de Parquet; `duckdb_extensions()` lo muestra `NOT_INSTALLED`, y el
  primer `read_parquet` o `COPY … (FORMAT PARQUET)` bajaba
  `parquet.duckdb_extension.wasm` de `extensions.duckdb.org`. Sin acceso a ese
  host, **solo fallaban las operaciones con Parquet**, con errores crípticos:
  `read_parquet` daba `null function or function signature mismatch`, el
  `COPY` daba `table index is out of bounds`, y la conversión CSV → Parquet del
  navegador dejaba la página colgada. La misma instancia seguía leyendo CSV
  (medido en Chromium: un `COPY` a CSV después del fallo funciona). Una
  versión anterior de este documento decía que el motor caía entero; era
  incorrecto.

  Lo que se hizo:
  - `scripts/fetch-duckdb-extensions.mjs` baja el módulo en el build (lo
    llama `build:web`), para `wasm_eh` y `wasm_mvp`, con la versión que
    reporta el propio motor (`SELECT version()`), a
    `public/duckdb-extensions/<versión>/<plataforma>/`, con un
    `manifest.json` que lista archivo, tamaño y sha256. No se versiona en
    git. CI, Pages y el release de escritorio lo exigen
    (`OMV_REQUIRE_DUCKDB_EXTENSIONS=1`): sin módulo no hay deploy.
  - `DuckDbSource.ensureParquet()` corre antes de abrir un Parquet y antes de
    convertir: lee el manifiesto, y si lista el módulo para esta versión y
    plataforma, apunta `custom_extension_repository` a la copia de la app
    (URL absoluta: el motor pide desde su worker) solo durante el `LOAD
    parquet`, y lo restaura. Si no está o falla, prueba la descarga pública
    (así un checkout de desarrollo sin el módulo sigue como antes). Si
    también falla, lanza un error con `code =
    PARQUET_EXTENSION_UNAVAILABLE`, que el diálogo de carga traduce a los
    cuatro idiomas; el texto del motor queda en "Detalles técnicos".
  - La firma no se desactiva: el archivo servido es byte a byte el que
    publica DuckDB y el motor sigue rechazando módulos sin firma.
  - Pruebas: `test:fetch-duckdb-extensions` (servidor local en lugar de
    `extensions.duckdb.org`: ubicación, manifiesto, caché, versión vieja
    borrada, respuesta que no es wasm, fallo que corta un build exigente) y
    `e2e:parquet-offline` (Chromium con `extensions.duckdb.org` sin resolver:
    con el módulo, convertir y abrir Parquet sin pedir nada afuera; sin el
    módulo, el mensaje traducido y el CSV que sigue abriendo). En este
    entorno el módulo real no se puede bajar, así que acá se verificó el
    cableado (el motor pide exactamente
    `<app>/duckdb-extensions/v1.4.3/wasm_eh/parquet.duckdb_extension.wasm`) y
    el camino sin módulo; la carga real la verifica CI.

- **La base de DuckDB en OPFS. Resuelto en la 4b-5**: es donde la app la
  abre cuando puede. Medido (§10): con la base en el disco del
  navegador, DuckDB pagina solo las tablas que no entran en `memory_limit`,
  y lo demás (archivos registrados, tablas temporales, vistas) sigue igual.
  Es la alternativa al presupuesto en memoria y al desborde a Parquet de la
  4b. Lo que decide es qué hace un `memory_limit` con las pasadas de la 3b y
  con el escaneo de CSV, y eso se mide en la 4b-1. Un archivo OPFS lo tiene
  una sola pestaña a la vez, así que la base es por pestaña y los huérfanos
  se borran al arrancar. `ATTACH` a OPFS no funciona en 1.32, así que es la
  base principal la que va a OPFS, no una segunda.

- **Orden físico ≠ orden temporal.** Toda la sección 5 asume que el archivo está
  ordenado por tiempo, como ya lo asumen `getRawColumnsRange` y la fase. Un
  archivo desordenado se detecta sobre la marcha y se rechaza con mensaje; no
  se ordena, porque ordenar es lo que no cabe.
- **Paridad numérica SQL/kernel.** Las sumas flotantes en distinto orden no dan
  el mismo bit. Donde importe (media móvil, remuestreo), stream con el kernel;
  donde no (derivada, cotas, cuantiles), SQL. La prueba de paridad es por
  herramienta y con tolerancia declarada.
- **CSV re-escanea por consulta.** El stream lo paga una vez por pasada; las
  columnas virtuales lo pagan en cada zoom. Para archivos donde eso duela, el
  mensaje correcto es la conversión a Parquet, que ya existe.
- **`totalRows` desconocido** en VIEW mode. Preasignar exige un `COUNT` (un
  escaneo); acumular exige trozos crecientes (2× transitorio). Decisión por
  consumidor.
- **Presupuesto del sink (b).** Un número en Ajustes, en MB, con el mismo
  espíritu de "0 = nunca en memoria, siempre a Parquet" que la Opción A dio a
  los avisos. No hay que inventarlo ahora.
- **La web no tiene disco.** El sink (c) en el navegador es una descarga.
  Aceptable para exportar; incómodo para "aplicá una integral y seguí
  trabajando". En escritorio no hay fricción. Es una razón más para que la
  versión de escritorio sea la de los archivos grandes, y para que la ayuda lo
  diga.

---

## 9. Preguntas para decidir antes de implementar

1. **Prioridad**: ¿exportación exacta primero (fase 2, un día, visible) o
   herramientas (fases 3–4)?
2. **Presupuesto en memoria** para el sink (b): ¿un ajuste más, o directamente
   "todo lo que no sea columna virtual va a Parquet"? Lo segundo es más simple y
   más honesto; lo primero es más rápido para archivos medianos. (§10 cambia
   la pregunta: con la base en OPFS el presupuesto es el `memory_limit` del
   motor y el desborde lo hace DuckDB, sin Parquet ni ajuste nuevo.)
3. **Web**: ¿vale la pena el sink (c) como descarga, o las fases 4–5 son de
   escritorio y la web se queda en 1–3?

---

## 10. OPFS: la base de DuckDB en el disco del navegador

Los navegadores traen desde marzo de 2023 el *Origin Private File System*
(OPFS): un sistema de archivos por origen, aislado, con lectura y escritura por
posición. DuckDB-WASM lo usa de dos maneras: como destino de archivos
(`COPY … TO 'opfs://…'`, medido más arriba con CSV) y como **respaldo de la
base entera** (`open({ path: 'opfs://x.db' })`): la base sobrevive a recargas
y a cerrar el navegador. Para esta app la persistencia importa poco (los datos
son del archivo del usuario, no de una base); lo que importa es lo otro que
trae una base en disco: **DuckDB puede sacar de memoria lo que no entra**.

**Desde la 4b-5 la app lo usa**: `DuckDbSource._bootstrap` abre la base en
OPFS cuando el navegador lo da, con `memory_limit`, y en memoria si no
(sección "Implementado (fase 4b-5)"). Lo que sigue es la medición y la
propuesta que llevaron a eso.

### Medido

Chromium headless (Playwright) con el bundle `eh` de la app, DuckDB-WASM
1.32.0 (DuckDB v1.4.3), un hilo, `preserve_insertion_order=false`. Tabla
`(rn BIGINT, t DOUBLE, y DOUBLE)` con `y = sin(rn)`, como el sumidero de la
4b. Se reproduce con `node bench/opfs-database.mjs [--rows N] [--limit 100MB]`.

| Qué | Medida |
|---|---|
| Base en OPFS, `memory_limit` 100 MB, `CREATE TABLE AS` de 20 M filas | 6,7 s; archivo 144 MB (7 B/fila); memoria del motor 100 MB (= el límite); `count + sum` 0,8 s; zoom de 1001 filas por `rn` 8 ms |
| Ídem, 60 M filas, límite 190 MB | 20 s; 431 MB; `count + sum` 2,3 s; zoom 11 ms; memoria 200 MB |
| La misma tabla en la base **en memoria**, mismo límite | *Out of Memory Error* al llegar al límite (con 95 MB y con 190 MB) |
| Recargar la página y reabrir el mismo archivo | 35–40 ms; la tabla está; `count + sum` 1,1 s (20 M) / 2,7 s (60 M) |
| Escritura por trozos (77 × 262 144 filas: tabla temporal en memoria → `INSERT INTO`), límite 100 MB | 8,4 s; `CHECKPOINT` 3,4 s; 397 MB en disco (20 B/fila: los bloques escritos durante la transacción no se recomprimen en el `CHECKPOINT`); orden físico = `rn`, 0 filas fuera de lugar |
| Archivo × sumidero por rangos de `rn` (unión posicional, **los dos lados filtrados**) | zoom de 1001 filas 70–117 ms; el archivo entero en 77 trozos 7,6–8,0 s |
| Archivo × sumidero, unión posicional **sin filtrar** | *Out of Memory*: el plan materializa un lado (sección "Cómo lee la app una variable de sumidero") y el límite no lo deja |
| Archivo del navegador registrado (`read_csv` sobre un `File`) con la base en OPFS | funciona igual |
| Tabla `TEMP` | queda en el catálogo `temp`, en memoria, no en el archivo |
| `ATTACH 'opfs://…'` (una segunda base, la principal en memoria) | **no funciona en 1.32.0**: con registro manual del nombre, "exists, but it is not a valid DuckDB database file"; con `opfs.fileHandling: 'auto'`, "No OPFS access handle registered" |
| Segunda pestaña sobre el mismo archivo | falla al abrir: `createSyncAccessHandle` → "another open Access Handle" |
| Reabrir en el mismo *worker* un nombre ya abierto antes (tras pasar por memoria) | abre, pero **en solo lectura**: "Failed to commit: File is not opened in write mode"; con un nombre nuevo, todo normal |
| Borrar el archivo | imposible mientras la pestaña dueña lo tiene abierto; posible tras volver a memoria (`open({})`) más `dropFile`, y desde otra pestaña cuando la dueña se cerró |
| Cuota (`navigator.storage.estimate()`) | ~1 GB en el Chromium headless de este entorno; depende del navegador y del disco libre |

Lo que no se pudo medir acá: `COPY … TO 'opfs://…' (FORMAT PARQUET)`, porque
en este entorno de desarrollo la extensión Parquet no se puede bajar (§8).

### Qué cambia para la 4b (propuesta)

- **La base principal se abre en `opfs://omv-<pestaña>.db`** cuando OPFS
  está disponible, con un `memory_limit` explícito. Los sumideros son tablas
  normales y DuckDB los pagina; el ajuste *Resultados en memoria* deja de ser
  un tope duro y pasa a ser ese `memory_limit`; el desborde a Parquet en la
  web (Principio 3, punto 1) deja de hacer falta. Antes de empezar un trabajo
  se compara el tamaño estimado con la cuota de OPFS, no con la memoria.
- **Un archivo por apertura, y limpieza al arrancar.** Un archivo OPFS lo
  tiene una sola pestaña a la vez, y un nombre ya abierto en el mismo *worker*
  vuelve en solo lectura, así que cada apertura usa un nombre nuevo (pestaña
  más contador). Al cerrar el archivo o la pestaña, la base vuelve a memoria
  (`open({})`) y se borra el archivo con `dropFile`; al arrancar, se borran
  los que quedaron de pestañas que murieron (los que una pestaña viva tiene
  abiertos no se dejan borrar, y eso es justo la señal para dejarlos).
- **Lo que hoy es `CREATE TABLE` transitorio pasa a `TEMP`.** El camino eager
  de `_loadIntoLegacy` crea una tabla y la borra al terminar; con la base en
  disco tiene que ser temporal para no pasar por OPFS. Las vistas y los
  archivos registrados no cambian.
- **Sin OPFS** (navegador que lo niega, cuota chica, versión vieja) queda el
  diseño tal como está: base en memoria y presupuesto.
- **La lectura por rangos con los dos lados filtrados es obligatoria**, no una
  optimización: bajo `memory_limit` una unión posicional del archivo entero
  falla en vez de crecer. El ejecutor ya lee por trozos; lo que hay que
  vigilar son las consultas globales (correlación cruzada, exportación con
  columnas de las dos fuentes), que tienen que ir por trozos también.

### Decidido en la 4b-1: la base sigue en memoria, por ahora (cambiado en la 4b-5)

Medido en la 4b-1 (tabla en "Implementado (fase 4b-1)"): un `memory_limit`
de 256 MiB a 1 GiB deja el escaneo de un CSV de 359 MB y las pasadas de la
3b y la 4a como estaban, en memoria o con la base en OPFS, y la base en OPFS
da los mismos tiempos para todo, el trabajo de la media móvil incluido. Con
61 MiB el lector de CSV ya no abre el archivo. La condición que esta sección
ponía — que el límite no rompa lo que funciona — se cumple con un límite de
256 MiB o más.

Aun así **la base sigue en memoria** en la 4b-1:

1. Un sumidero ocupa 7–8 B/fila comprimido: el presupuesto por defecto
   (1 GB) guarda la media móvil de cualquier archivo que esta app abre hoy en
   un navegador, varias veces.
2. OPFS trae costos que la app tendría que cargar (los medidos arriba): un
   archivo por pestaña, la reapertura en solo lectura dentro del mismo
   *worker*, borrar huérfanos al arrancar, la cuota y el desalojo del
   almacenamiento temporal, `TEMP` para la carga eager. No vale la pena
   mientras nada necesite más memoria que la que hay.
3. El cambio es local cuando haga falta: `_bootstrap` abre la base en OPFS y
   el presupuesto pasa a ser el `memory_limit` del motor (≥ 256 MiB); el
   ejecutor, los sumideros y su lectura no cambian.

Cuándo volver: en la 4b-4 (los datasets de remuestreo y colapsar, que son
tablas enteras, y varias salidas a la vez), o cuando alguien llegue al
presupuesto. Lo que no se midió acá: un CSV de varios GB (el disco de este
entorno), la cuota y el desalojo de OPFS bajo presión de disco, y el costo de
catálogos y vistas en una base en disco.

### Lo que había que medir en la 4b-1 antes de elegir

- **`memory_limit` contra lo que ya funciona.** Hoy el motor usa hasta el
  *heap* de wasm; con un límite, las pasadas de estadísticas de la 3b
  (histogramas de refinamiento), la comprobación de monotonía y los búferes
  del escaneo de CSV (~300 MB medidos en un archivo de 360 MB) tienen que
  caber. Un límite alto (2 GiB, por ejemplo) los deja como están y sigue
  sacando los sumideros a disco; hay que confirmarlo con un CSV de varios GB.
- **El costo de la base en disco para lo que no es sumidero.** Los catálogos
  y las vistas escriben en OPFS; debería ser despreciable, pero no está
  medido.
- **Cuota y comportamiento bajo presión de disco.** El almacenamiento de OPFS
  es *temporal* salvo que se pida persistencia: el navegador puede borrarlo si
  le falta espacio. Para sumideros es aceptable (se recalculan de la
  definición, como al restaurar una sesión), pero la app tiene que detectar
  el archivo perdido y volver a correr el trabajo, no fallar.

### Otros usos, fuera de la 4b

- **Convertir CSV a Parquet en el navegador sin techo de tamaño.** Hoy
  `_convertToParquet` escribe el Parquet en el sistema de archivos en memoria
  del motor, lo copia a JS (`copyFileToBuffer`) y de ahí a un `Blob` o
  `File`: dos o tres copias del Parquet en memoria, y por eso el botón
  *convertir temporalmente* no existe en la web. Escribiendo
  `COPY … TO 'opfs://…'` y copiando por streaming al destino elegido, el
  techo desaparece y el Parquet temporal puede abrirse desde OPFS. Requiere
  la extensión Parquet (la app ya la sirve, §8). Sin medir.
- **Caché de conversiones.** La persistencia entre recargas serviría para
  guardar el Parquet de un CSV ya convertido, con la huella del archivo
  (nombre, tamaño, fecha) como clave. Es la mejora que la 4b-4 propone para
  escritorio, en la web. Depende de la cuota.

### Lo que OPFS no cambia

- El techo de 4 GiB de memoria de DuckDB-WASM: OPFS es disco, no memoria.
- La lectura de archivos: ya recorre el archivo sin que la memoria crezca con
  el tamaño.
- El escritorio, donde el plan es DuckDB nativo escribiendo al disco.

