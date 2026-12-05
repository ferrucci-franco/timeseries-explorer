# Python en la app — hallazgos de la revisión

Revisión de [python-scripting-spec.md](python-scripting-spec.md) pedida en
[python-scripting-review-brief.md](python-scripting-review-brief.md). Diciembre
de 2026, sobre `main` en `879cb36`. **No se programó nada.** El dueño lee y
decide; la especificación se actualiza después con lo decidido.

Qué se leyó: la especificación, `CLAUDE.md`, `docs/architecture.md`,
`docs/desktop-security.md`, `docs/any-size-files.md`, `docs/data-generator.md`,
el código que la especificación toca (árbol, variables derivadas, conjuntos
derivados y generados, transformación del archivo, sesiones y proyectos,
pestañas, disposición de paneles, herramientas lazy y su sumidero, workers,
Electron, `pages.yml`, `ci.yml`) y las cuatro pantallas del mockup.

Cómo leerlo:

- **Gravedad**: *bloquea* = hay que decidirlo antes de programar la etapa 1 ·
  *importante* = hay que decidirlo antes del bloque que toca · *menor*.
- Lo que amplía un punto que la sección 14 ya tiene no está entre los hallazgos:
  va bajo su número, en la parte 2.
- Las líneas citadas son las de `879cb36`.
- Ningún hallazgo propone una función nueva de IDE. Donde una propuesta saca o
  aplaza algo, lo dice.

## 1. Hallazgos

### Bloquean

#### H1 · El panel no tiene dónde vivir: la app destruye y reconstruye los paneles — *bloquea* · §3, §4, §5

La especificación trata el panel como algo estable (editor, consola, un worker,
un espacio de variables). En la app un panel es un `<div>` que se tira y se
vuelve a montar a cada rato, y su estado sobrevive solo si está fuera del DOM.
No se dice dónde viven el texto sin guardar, la consola, el worker y las
variables, ni cuándo mueren.

Evidencia:

- `LayoutManager.render()` vacía el contenedor y remonta **todos** los paneles
  en cada división o cierre (`src/ui/layout-manager.js:33-49`,
  `container.innerHTML = ''`).
- Las pestañas de la app aparcan sus paneles; una pestaña aparcada se conserva
  intacta solo mientras los datos no cambien (`_parkedTabIsCurrent`,
  `src/app/methods/tab-methods.js:124-130`: mismo `data` y mismo `dataEpoch`), y
  si no, o pasadas 12 aparcadas (`MAX_PARKED_TABS`, línea 34), se guarda como
  una vista y **se reconstruye** desde ese snapshot (comentario de las líneas
  5-25, `_disposeParkedTab` 185-200). Pasar una salida al árbol cambia los
  datos: el propio Ejecutar invalida las pestañas aparcadas.
- El teléfono muestra un panel a la vez y no tiene pestañas.
- Cerrar el último archivo reinicia la disposición entera
  (`_resetLayoutWhenNoFilesLeft`, `src/app/methods/file-methods.js:4449` y
  4572-4576; su comentario dice "nothing to lose", lo que deja de ser cierto con
  un script abierto).

Propuesta: un **registro de paneles Python a nivel de la app**, con un id propio
y estable (no el id del panel de la disposición), que es el dueño del texto, la
consola, el motor y las marcas; el panel de la disposición es solo una vista que
se engancha a él. Y una tabla, en la especificación, de qué pasa con el espacio
de variables en cada caso: dividir o cerrar otro panel (sigue), cambiar de
pestaña de la app (sigue; ¿puede seguir corriendo?), pestaña reconstruida
(sigue, porque el registro no es DOM), teléfono, cerrar el último archivo (el
panel Python no se reinicia), recargar la página (muere; queda el borrador).
Costo: es la pieza central de la arquitectura; sin ella, el primer PR pierde el
script al dividir un panel.

#### H2 · "Panel N" y el dueño de una salida no están definidos — *bloquea* · §7, §12

"Python · panel N" supone que los paneles tienen número. No lo tienen: el id es
una cadena al azar (`'p_' + Math.random()…`, `src/ui/layout-manager.js:654`), y
duplicar una pestaña de la app da ids nuevos a sus paneles
(`_withFreshPanelIds`, `src/app/methods/tab-methods.js:364-387`). Además, "lo
marcado queda asociado al script" no dice a cuál: el espacio de variables es del
panel, compartido por todas las pestañas del editor y la consola (§5), y una
variable puede nacer en una pestaña, cambiar en otra o venir de la línea de la
consola, que no se guarda.

Propuesta: la salida es **del panel Python** (el id del registro de H1), no de
un archivo `.py`. `N` es un contador de la sesión que se guarda con ella y no se
reutiliza; el nombre visible se puede cambiar. Duplicar una pestaña de la app
con un panel Python: (a) la copia es un panel nuevo, con el mismo código, **sin
marcas** (propuesta; barato y sin sorpresas), o (b) no se duplica el panel
Python. Lo que no puede pasar es que dos paneles escriban la misma salida.
"Ejecutar <archivo>" (§12) pasa a ser "Ejecutar el panel N", porque no se sabe
qué pestaña produjo cada salida.

#### H3 · No se dice cuándo ni cómo se copian las señales al motor — *bloquea* · §6

"Sus señales llegan como variables por su nombre" no dice si se copian todas al
empezar, en cada Ejecutar, o al usarlas. Copiar todo no escala: un resultado de
OpenModelica tiene miles de variables, cada panel tiene su worker (§2) y cada
copia es memoria nueva. Copiar al usar no se puede en la web: sin
`SharedArrayBuffer` (14.3) el worker de Pyodide no puede pedirle un dato a la
página en mitad de una ejecución, así que `sig["nombre calculado"]`,
`files[x][y]` con claves armadas en el código y la línea de la consola no tienen
de dónde leer. Tampoco se dice si un Ejecutar **pisa** lo que el usuario
reasignó (`x = x - x.mean()` sobre una señal `x`) ni cuándo se refrescan las
entradas (recarga, cambio de archivo principal, cambio de transformación).

Evidencia: `src/core/worker-pool.js:13-15` ("Deliberately NOT included:
SharedArrayBuffer… the app does not set today"); el patrón que ya existe para
llevar filas a un worker sin frenar la página es `_analysisRowsForWorker`
(`src/plots/methods/analysis-busy-methods.js`).

Opciones:

1. **Analizar los nombres antes de ejecutar** (propuesta): la página lee el
   código (y la línea de la consola), copia solo las señales nombradas —por
   nombre, alias o cadena literal en `sig[…]`/`files[…][…]`— y las inyecta. Una
   clave que no es literal da un error claro ("usa el nombre entre comillas").
   Costo: un tokenizador pequeño; la regla hay que explicarla en la ayuda.
2. Copiar todo el archivo principal bajo un umbral (filas × variables) y la
   opción 1 por encima. Costo: dos comportamientos que probar.
3. Lectura bajo demanda con `SharedArrayBuffer`: solo en escritorio (14.3).

En cualquier caso: las entradas se copian **de nuevo en cada Ejecutar** (así
recarga, Live Update y cambios de transformación quedan resueltos sin estado), y
pisan lo que hubiera con ese nombre; la copia va por trozos fuera del hilo de la
página (regla de los 250 ms).

#### H4 · No se dice cuándo se vuelcan las salidas, ni qué cuenta como "desaparece" — *bloquea* · §5, §7

Hay cinco maneras de correr código (archivo, sección, selección, "hasta aquí",
la consola) y una de fallar a medias, y la regla de §7 ("al volver a ejecutar se
actualiza en su lugar… si desaparece o cambia de tipo, aviso y se desmarca")
solo tiene sentido para una ejecución completa. Un caso corriente la rompe:
Reiniciar y luego ▶ Sección deja sin definir las salidas de las otras secciones;
"se desmarca" las saca del árbol, y con ellas las trazas, las fórmulas y los
resultados que dependían de ellas. Lo mismo un script que falla en la línea 3.

Propuesta:

- Las salidas se vuelcan al árbol **al terminar bien** cualquier ejecución, de
  una vez (no una por una mientras corre), con lo que haya en el espacio de
  variables para cada nombre marcado.
- Una ejecución que falla o se detiene **no toca el árbol** (coherente con la
  regla de Cancelar de `CLAUDE.md`: el resultado anterior queda).
- Una marca cuyo nombre no existe **no se desmarca**: queda con su último valor
  y un aviso ("no se actualizó"), o pendiente si no tenía valor (H5). Desmarcar
  es siempre un acto del usuario.
- "Cambia de tipo" necesita su tabla: escalar ↔ array, y array que cambia de
  largo (¿otro archivo de destino?, ¿conjunto nuevo?). Las trazas están atadas a
  (archivo, nombre): cambiar el destino las rompe. Propuesta: si el destino ya
  no vale, la salida queda con su último valor, con aviso, y el usuario elige.

Costo: ninguno frente a la alternativa; es una regla, no código de más.

#### H5 · "Pendiente" no existe en la app: hoy lo que falta se descarta — *bloquea* · §12 (se suma a 14.9)

La sesión de vista sin valores depende de un estado "pendiente" que la app no
tiene. Al restaurar, las trazas de una variable que no existe **se eliminan**,
las fórmulas y herramientas de datos que no se resuelven solo dejan un
`console.warn`, y un conjunto derivado que no se puede recalcular se salta. Sin
un diseño para ese estado, reabrir una sesión con Python pierde en silencio los
gráficos que más importaban.

Evidencia: `src/app/methods/session-methods.js:1302-1307` y 1392-1407
(`_sessionTraceExists` y los filtros de trazas y de ranuras de estado),
1264-1269 (variables generadas sin resolver);
`src/app/methods/derived-dataset-methods.js:282-299` (`console.warn` y
`continue`); orden de restauración en `_applySessionSnapshot`
(`session-methods.js:640-664`).

Propuesta: la salida pendiente es una **variable que existe** en
`data.variables`, del tipo y destino guardados, sin datos y con una marca
(`pending`), creada **antes** que las variables derivadas en el orden de
restauración. Los gráficos la dibujan vacía con "Ejecutar el panel N"; lo que
depende de ella (fórmulas, herramientas de datos, conjuntos derivados, análisis)
hereda el estado en vez de fallar. Costo: cada consumidor de una variable tiene
que tolerar "existe pero no tiene datos" — hay que listar esos consumidores en
la arquitectura y cubrirlos con un e2e de reabrir sesión. Alternativa más
barata: la sesión de vista **guarda también los valores** de las salidas hasta
un tamaño (p. ej. 1 MB en total) y solo lo que pasa de ahí queda pendiente; no
elimina el problema, lo hace raro.

#### H6 · El largo que ve Python no es el largo del archivo cuando hay recorte — *bloquea* · §6, §7 (se suma a 14.1 y 14.8)

Python recibe los valores "como se ven", con el recorte aplicado. El recorte
**quita filas** (`_getTransformIndexData`, `src/plots/methods/data-methods.js:1407-1455`),
así que un archivo de N filas le llega a Python con M < N. "Array 1-D con el
largo del eje de un archivo" no dice cuál de los dos, y los dos fallan: un
resultado de largo M no cabe en un archivo cuyas variables tienen N (y el
sumidero lazy es posicional, una fila por fila del archivo:
`src/data/chunk-executor.js`, `docs/any-size-files.md`); y si después se cambia
el recorte, la salida queda desalineada.

Opciones:

1. **El destino se decide por el largo visible M y se guarda repartido en N**,
   con NaN fuera del recorte, recordando los índices (propuesta). Si el recorte
   cambia, la salida sigue alineada y muestra NaN donde no se calculó, y entra
   en el aviso de "desactualizada" de 14.10. Costo: guardar el mapa de índices
   de cada ejecución.
2. Python recibe siempre las N filas, sin recorte. Contradice "los valores que
   se ven" y obliga al usuario a recortar a mano.
3. Con recorte activo, la salida no puede ir al archivo: va a un conjunto nuevo.
   Simple, pero el caso de uso principal (filtrar el tramo que miro) deja de
   superponerse con la señal original.

También sin decidir: las variables de largo propio (`independentIndex`,
`_getTransformIndexDataForVariable`, `data-methods.js:1466-1481`) no tienen el
largo de `t`; hay que decir si llegan, con qué eje, y que no son destino.

#### H7 · Los nombres de salida chocan: las variables de un archivo son un mapa plano — *bloquea* · §7

"El nombre en el árbol es el del código" y la carpeta "Python · panel N" sugieren
un espacio de nombres propio. No lo hay: `data.variables` es un único mapa por
nombre, y la app rechaza crear una variable con un nombre que ya existe
(`derivedNameTaken`, `src/app/methods/derived-methods.js:97-108` y 180). Casos
sin regla: marcar una variable con el nombre de una señal original (lo más
natural del mundo: `x = filtrar(x)`), de una fórmula, de un resultado de una
herramienta de datos o de la salida de **otro** panel; un nombre reservado de un
conjunto generado (`t`, `time`, `pi`, `e`: `docs/data-generator.md:77-115`).

Opciones:

1. **Rechazar la marca con el motivo** ("ya hay una señal `x` en este archivo;
   usa otro nombre") — propuesta para [1]: sin sorpresas, y enseña la
   convención `x_filt`. Entre paneles: el primero que marca gana.
2. Sufijo automático (`x (Python 1)`). El nombre del árbol deja de ser el del
   código y las fórmulas necesitan comillas invertidas.
3. Espacio de nombres real por panel. Es cambiar el modelo de datos de la app:
   fuera de la etapa 1.

#### H8 · El "conjunto de datos nuevo" no cabe en los conjuntos derivados, y su regla de eje marca lo que no debe — *bloquea* · §7

"Como los del remuestreo o la correlación cruzada" no se sostiene: un conjunto
derivado **exige** una receta con herramienta y archivo de origen
(`src/app/methods/derived-dataset-methods.js:46-50`), solo conoce tres
herramientas (83-91), se cierra con su origen (228-247), se guarda como receta y
nunca como filas (254-275), y se lista bajo su archivo de origen. Uno de Python
tiene varios orígenes o ninguno y no se puede recalcular sin ejecutar. Y la
regla "con el eje elegido entre los arrays del mismo largo" hace marcables dos
arrays cualesquiera de igual largo: los coeficientes `b` y `a` de un filtro
serían "una señal y su eje". El mockup dice lo contrario: muestra `b` y `a`
(ambos de largo 5) **sin** checkbox, "no es del largo del eje".

Opciones:

1. **Aplazar el conjunto nuevo a [2]**, junto a `out.signal(…, t=)`, que es la
   forma explícita de decir cuál es el eje (propuesta). En [1], un array que no
   tiene el largo de ningún archivo se ve sin checkbox, con el motivo — como en
   el mockup. Costo: en [1] no se puede devolver un remuestreo ni un espectro;
   se dice en la ayuda.
2. Mantenerlo en [1] como un **tipo nuevo** de conjunto (más cerca de los de
   Create data, que no tienen archivo de origen), con eje elegido a mano en
   Destino entre los arrays del mismo largo que sean estrictamente crecientes.
   Costo: dónde se lista, cuándo se cierra, cómo se guarda (H5, H9) y qué pasa
   si otro panel lo usa como archivo principal.

#### H9 · El proyecto no tiene dónde guardar valores, y se niega con archivos lazy — *bloquea para §12* · §12

"El proyecto guarda los valores de lo que pasó al árbol" es un formato nuevo:
hoy el ZIP guarda solo los bytes de los archivos de origen y **recalcula** todo
lo demás desde sus recetas. Además el proyecto se rechaza si hay algún archivo
lazy y ofrece la vista en su lugar (`src/app/methods/session-methods.js:31-61`),
así que la promesa "se ve completo sin ejecutar" no vale para ellos. Y la
versión de la sesión se compara de forma estricta (`SESSION_VERSION = 1`,
líneas 9 y 448-450): hay que decidir si un panel Python sube la versión.

Propuesta: en el ZIP, un archivo binario por salida (`python/<panel>/<nombre>.f64`
más su mapa de índices de H6) y su lista en el JSON. No subir `SESSION_VERSION`:
una versión instalada anterior (escritorio) rechazaría la sesión entera; mejor
que la ignore y avise ("esta sesión tiene un panel Python; esta versión no lo
abre") — eso obliga a comprobar que las versiones ya publicadas toleran un
`mode` de panel desconocido, o a aceptar el rechazo y decirlo. Con archivos
lazy: la limitación ya existe y está registrada; se añade el caso a
`docs/any-size-files.md`.

#### H10 · Python local abre un límite de seguridad nuevo, y la especificación lo deja en una línea — *bloquea para Python local* · §2, §13

"Una API mínima del preload" que lanza un proceso convierte cualquier fallo del
renderer (un XSS en un nombre de variable, un Plotly con HTML) en ejecución de
código en la computadora. Tres frases de la especificación lo agravan: el
intérprete se elige "a mano", "la elección se recuerda… en la sesión" (una
sesión ajena nombraría un ejecutable), y la confirmación del código ajeno vive
en el renderer, que es justo lo que no se puede dar por bueno.

Evidencia: `electron/main.cjs:574-578` (`contextIsolation: true`,
`nodeIntegration: false`, pero `sandbox: false`); hoy ningún IPC lanza procesos
(líneas 282-872: zoom, diálogos, leer archivo, convertir a Parquet);
`docs/desktop-security.md` describe el límite actual.

Propuesta (para escribir en la especificación antes de la arquitectura):

- La ruta del intérprete **nunca** viaja como texto desde el renderer: se elige
  en un diálogo nativo del proceso principal, que la guarda en sus ajustes
  (`desktop-settings.json`) y le da al renderer solo un id y un nombre visible.
- La sesión y el proyecto guardan "motor: Python local" y las versiones, **no**
  la ruta. Al abrir, si esa computadora no tiene un intérprete elegido, el panel
  lo pide.
- El consentimiento para ejecutar código en Python local es un **diálogo nativo
  del proceso principal**, que muestra el código tal como lo va a ejecutar, la
  primera vez por contenido (hash) y por intérprete.
- Buscar entornos (conda, venv) ya es ejecutar programas: se hace solo cuando el
  usuario abre el selector, y por rutas conocidas, no por lo que diga el `PATH`
  de una sesión.
- El puente corre con el directorio de trabajo y el entorno que el proceso
  principal fija; la entrada estándar es del protocolo (ver H19).

Costo: más trabajo en el proceso principal y un documento de seguridad que
ampliar; a cambio, comprometer el renderer no alcanza para ejecutar nada.

### Importantes

#### H11 · En Light Web el código ajeno tiene red y los datos del usuario — *importante* · §13

"El worker de Pyodide no toca la página ni otros archivos" es cierto para el DOM
y no alcanza: en la web el worker puede hacer `fetch` a cualquier sitio (la app
no tiene Content-Security-Policy; no hay ninguna en `index.html`) y recibe las
señales. Un `.py` o una sesión ajena puede enviar los datos del usuario a un
servidor. También puede leer el almacenamiento del mismo origen (borradores,
OPFS de DuckDB). En escritorio el bloqueo de otros orígenes ya lo impide
(`electron/main.cjs:663-668`).

Opciones: (a) el diálogo de confirmación del código ajeno lo dice con todas las
letras ("este código puede enviar tus datos por la red") — mínimo para [1];
(b) una CSP con `connect-src 'self'` en la página del worker de Pyodide, que
corta la red del código y también `%pip` (encaja con no ofrecer `%pip` en la
web, 14.2); (c) servir el worker desde un `iframe` aislado con su propia CSP.
Propuesta: (a) en [1] y decidir (b) junto con 14.2.

#### H12 · "Código ajeno" no es algo que la app pueda saber — *importante* · §13

Una sesión, un proyecto o un `.py` no dicen quién los escribió. Si la regla
depende de "de otra persona", en la práctica no se aplica nunca o se aplica
siempre. Y falta decir qué cuenta como "primer Ejecutar" (¿por archivo, por
panel, por contenido?).

Propuesta: **todo código que la app no vio escribir** en esta sesión de trabajo
(cargado de una sesión, un proyecto, un `.py`, un borrador restaurado) se
ejecuta la primera vez con confirmación; la confirmación vale para ese
contenido exacto mientras la app está abierta (en Pyodide) y por hash persistente
en el proceso principal (en Python local, H10). Un clic más al abrir el trabajo
de uno mismo; a cambio, la regla es comprobable. Lo mismo para los paquetes de
`%pip` que "la sesión recuerda": se instalan al confirmar el primer Ejecutar,
nunca al abrir la sesión.

#### H13 · La píldora y Cancelar: la regla de `CLAUDE.md` dice más de lo que §5 cumple — *importante* · §5, §16

La regla es: al cancelar, el trabajo se detiene, **el resultado queda y sus
ajustes también**. En Pyodide, Detener destruye el espacio de variables. Y la
maquinaria de la píldora está escrita para los análisis de un gráfico: se ancla
al panel de resultado de un `plot.mode` (`_analysisComputingTarget`,
`src/plots/methods/analysis-busy-methods.js:232-251`) y Cancelar restaura
ajustes por `STATE_KEY` (508-557). Falta decir qué es "el resultado" de un panel
Python, dónde se dibuja la píldora, y cómo conviven tres maneras de parar (■, el
Cancelar de la píldora, Esc).

Propuesta: "el resultado" son **las salidas en el árbol**, que quedan con su
valor anterior (H4); "los ajustes" son el código, que no se toca. Con eso la
regla se cumple aunque el espacio de variables se pierda, y la consola lo dice.
La píldora se dibuja sobre el propio panel Python (y sobre los gráficos que
muestran sus salidas no hace falta: conservan lo anterior); ■ y Cancelar son la
misma acción. Hay que cubrir además: la carga de Pyodide (progreso y cancelar
mientras carga) y una ejecución en una pestaña de la app que no se ve (¿se
permite?, ¿dónde se ve que corre?). La píldora necesita una entrada nueva en
`_analysisComputingTarget`/`_cancelAnalysisComputation` o un mecanismo propio;
decidir cuál en la arquitectura.

#### H14 · "Python es un tipo de panel más": un tipo es un modo que se cambia — *importante* · §3

En la app el tipo es el `mode` de un panel y se cambia desde la galería con el
panel lleno (`src/plots/plot-type-gallery.js:64-74`, siete tipos: Python es el
octavo, correcto). Falta decir: qué pasa al elegir Python en un panel que ya
tiene trazas (¿se pierden?, ¿se pregunta?); qué pasa al elegir otro tipo en un
panel Python con código sin guardar y un motor corriendo (confirmación de §11;
¿las salidas siguen?, 14.11); y qué hace **soltar una variable del árbol sobre
un panel Python** — todos los demás tipos la dibujan, este la escribe en el
editor (§8).

Propuesta: cambiar a Python conserva las trazas en el estado del panel (como
hacen los otros modos entre sí) y volver las recupera; salir de Python con
cambios sin guardar pide confirmación y equivale a cerrar el panel (14.11).
Sobre "la celda libre de la segunda fila": la galería es una rejilla
`repeat(auto-fill, minmax(168px, 1fr))` (`src/styles/content.css:2672-2676`), no
de cuatro columnas fijas; es la octava tarjeta, caiga donde caiga.

#### H15 · Sin archivos abiertos, el panel Python queda a medias — *importante* · §3, §11, §12

Abrir un `.py` no requiere datos, pero la app supone que sin archivos no hay
nada: no deja guardar la vista ni el proyecto (`session-methods.js:14-18` y
25-29), reinicia la disposición al cerrar el último archivo (H1), y la versión
web **se recarga sola** a una versión nueva cuando no hay archivos abiertos
(`_versionCheckBusy`, `src/app/methods/version-check-methods.js:91-99`), lo que
se llevaría el script y el espacio de variables.

Propuesta: un panel Python con código cuenta como "trabajo abierto" para las
tres cosas (guardar sesión, no reiniciar la disposición, no recargar sola). Sin
archivo principal: `t`, `fs`, `sig` no existen (`NameError` con la pista de
§15), `files` está vacío, y un escalar no se puede marcar (no hay archivo que lo
reciba) — o se aplaza junto con el conjunto nuevo (H8).

#### H16 · Borradores y avisos de cierre: en escritorio no funcionan como en el navegador — *importante* · §11

- "Borrador automático en el navegador": en escritorio el origen cambia con el
  puerto (8876, y sube si está ocupado), y lo guardado por origen se pierde; por
  eso los ajustes viven en el proceso principal (`electron/main.cjs:215-218`).
  Los borradores tienen que ir por el mismo camino.
- "Aviso antes de cerrar o recargar": la app no tiene ningún `beforeunload`, y
  en Electron ese evento no muestra nada por sí solo: hace falta
  `will-prevent-unload` en el proceso principal. Además, si el renderer muere,
  el proceso principal recarga la ventana (`main.cjs:631-659`).
- "Escritorio: en el archivo original": hoy ningún IPC **escribe** un archivo
  elegido por el renderer salvo la conversión a Parquet. Guardar necesita un IPC
  nuevo, que solo acepte rutas que el proceso principal entregó por un diálogo
  (no una ruta cualquiera que diga el renderer).
- "Aviso si el original cambió fuera de la app": decir cuándo se mira (al
  guardar y al volver el foco, propuesta), no un vigilante.
- Falta el límite del borrador (tamaño, cuántos, cuándo se borra) y qué pasa con
  dos ventanas o pestañas del navegador sobre el mismo borrador.

#### H17 · Figuras: tres cosas que no pueden funcionar como están escritas — *importante* · §9

- **"Abrir en el navegador"** y `renderers.default = "browser"`: en escritorio
  toda ventana nueva se niega y solo se abren fuera `http`, `https` y `mailto`
  (`electron/main.cjs:682`, `electron/navigation-policy.cjs:4`); una figura es
  un `blob:` o un archivo. En Pyodide el renderer `browser` de plotly intenta
  abrir un servidor local y un navegador desde un worker: no existe ninguno de
  los dos. Propuesta: en [1], un solo renderer (el de la app); "browser" se
  redirige a él con una nota en la consola; "Abrir en el navegador" pasa a
  "Guardar HTML" (que sí ahorra salir de la app) o se quita.
- **plotly en Pyodide** no está en la lista de paquetes que se cargan al
  importar: viene por `%pip` (§10), que 14.2 puede dejar fuera de las dos
  ediciones. Si `%pip` no existe, plotly tiene que ir entre los paquetes
  alojados, o las figuras de plotly son solo de Python local.
- **"Ventanas nativas"** en Python local: un backend gráfico necesita el hilo
  principal del proceso (en macOS, obligatorio), que es el que atiende el
  protocolo del puente y recibe `KeyboardInterrupt` (§5). Propuesta: a [2], con
  su diseño; pasa la prueba del alcance a duras penas.
- Una figura de plotly con un millón de puntos se dibuja con Plotly.js **en el
  hilo de la página**: rompe la regla de los 250 ms sin que la app pueda
  cortarla. Decidir un tope de puntos por figura con aviso, o registrar la
  excepción.
- Falta: cuántas figuras se guardan (memoria) y qué figuras guarda la sesión
  (propuesta: ninguna; se regeneran al ejecutar).

#### H18 · Árbol → editor: el clic ya hace otra cosa, y el arrastre lleva un solo nombre — *importante* · §8

- El clic en una variable del árbol hoy **selecciona** (con Ctrl/Shift, varias),
  y en el teléfono **pone o quita la variable en el gráfico**
  (`src/app/methods/tree-methods.js:756-788`). "Hacer clic inserta código" no
  dice cuándo: ¿con el foco en el editor?, ¿doble clic? Propuesta: solo arrastrar
  en [1]; en el teléfono, donde no hay arrastre, un botón "insertar" en la lista
  de variables del panel (o nada, si el teléfono es solo ejecutar y ver, 14.13).
- Solo se pueden arrastrar las hojas que se pueden dibujar (`canPlot`,
  líneas 601-604): un parámetro de texto o un metadato no se arrastra. Decidir
  si eso vale también para el editor.
- El `text/plain` del arrastre lleva **solo el primer nombre**, con el formato
  de las fórmulas (línea 808). El editor tiene que leer el formato propio de la
  app (`application/x-openmodelica-variables`, con `names` y `fileId`) para
  escribir varios nombres y para las hojas de otro archivo (los conjuntos
  derivados se listan en el árbol del archivo de origen, con su `fileId`).
- "El camino con atributos" es de [2] (§6) y está escrito en una frase [1].

#### H19 · El puente local: detalles de plataforma que deciden el protocolo — *importante* · §2

Cosas que la especificación no cubre y que cambian el diseño del puente:

- **La salida estándar es del usuario**: `print`, los avisos de las bibliotecas
  y los procesos hijos escriben en el mismo canal que el protocolo binario.
  Propuesta: el protocolo va por descriptores propios (o un socket de loopback
  con un secreto de un solo uso) y `stdout`/`stderr` se capturan como consola.
  `input()` tiene que fallar con un mensaje claro, en los dos motores.
- **Windows**: `python.exe` puede ser el alias de la Microsoft Store (abre la
  tienda en vez de ejecutar) y el lanzador habitual es `py`. Un entorno de conda
  lanzado **sin activar** puede no encontrar sus DLL (numpy falla al importar):
  hay que lanzarlo con el entorno activado, y probarlo en el CI de Windows.
- **macOS**: una app abierta desde el Finder no hereda el `PATH` de la terminal:
  "intérprete del `PATH`" no encuentra nada.
- **El instalador**: `electron/` va dentro del `.asar` (`package.json`, `"asar":
  true` y `asarUnpack` sin `electron/`); un Python externo no puede leer
  `tse_bridge.py` ahí. Hay que desempaquetarlo o pasarlo por `-c`.
- Versión mínima de Python y de numpy; qué pasa si el proceso muere solo
  (¿se relanza?, las variables se pierden: decirlo en la consola); un proceso
  por panel (memoria y arranque) y que **todos** mueran al cerrar la app o al
  recargar la ventana.

#### H20 · Alias: la lista está abierta, y hay choques que la regla no ve — *importante* · §6

- La lista de nombres de la app termina en "…". Hay que **cerrarla y congelarla**
  ahora, con lo que [2] y [3] van a usar (`t`, `t_dt`, `fs`, `axis`, `sig`,
  `files`, `np`, `out`, `tse`, `plt`, `pd`): un nombre que se reserve después
  cambia el alias de una señal y rompe scripts guardados.
- "Builtin" depende de la versión de Python, y los dos motores tienen versiones
  distintas: el mismo script tendría alias distintos. Propuesta: una lista fija
  en el código de la app, igual para todos.
- `import time` pisa una señal llamada `time` (el nombre habitual de la abscisa
  en OpenModelica), y `from numpy import *` pisa decenas. No se puede evitar:
  una pista en §15, y `sig["time"]` siempre funciona.
- Los nombres de OpenModelica (`a.b.c`, `der(x)`, `x[1]`) dan en [1] alias como
  `a_b_c` y `der_x_`, y en [2] pasan a ser atributos (`a.b.c`): decidir **ahora**
  si los alias de [1] sobreviven a [2], porque los scripts guardados los usan.
  Propuesta: en [1], los nombres con caracteres no válidos **no** reciben alias
  largo; se leen con `sig["…"]` (el arrastre lo escribe), y el alias queda para
  el caso simple (espacios, guiones).
- Identificadores Unicode: Python los normaliza (NFKC); `µ` y `μ` son el mismo
  nombre para Python y distintos para la app. Entra en "dos nombres, mismo alias".
- Qué muestra Variables: ¿las entradas inyectadas?, ¿módulos y funciones? En el
  mockup las señales de entrada no aparecen, pero el script asigna `fs` (un
  nombre de la app) y `fs` aparece como marcable. Propuesta: Variables muestra
  lo que el código **definió o reasignó**; un nombre de la app reasignado se
  muestra y no se puede marcar.

#### H21 · "Los `import` encuentran las demás pestañas… se recargan solos" — *importante* · §5

Sin decidir: el nombre de módulo de una pestaña (¿el del archivo?; una pestaña
"Sin título 1" o `mi filtro.py` no se puede importar); dos pestañas con el mismo
nombre de carpetas distintas; una pestaña que se llama como un paquete
(`control.py`, `signal.py`) y lo tapa; y qué es "recargar solo" —
`importlib.reload` no actualiza los nombres ya traídos con `from m import f`, que
es el caso corriente. En Python local, además, ¿se importa el texto de la
pestaña o el archivo del disco, que puede ser distinto?

Propuesta: los módulos de las pestañas se sirven siempre desde su texto actual
(un importador propio, igual en los dos motores); antes de cada Ejecutar se
**borran de `sys.modules`** los módulos de pestañas (es lo que hace Spyder, y
resuelve el `from … import`); solo se pueden importar las pestañas cuyo nombre
es un identificador, y una que tapa un paquete conocido avisa.

#### H22 · Qué es un escalar y qué es un array 1-D — *importante* · §7

La tabla de destinos no cubre lo que numpy y pandas devuelven todos los días:
`bool` y `np.bool_`, enteros grandes, complejos (una FFT), `nan`/`inf`, arrays
de enteros o booleanos, arrays 0-D, forma `(N, 1)` o `(1, N)`, arrays
enmascarados, listas y tuplas de números, y sobre todo **`pandas.Series`** (1-D,
con índice propio) y `DataFrame`. También `datetime64` (14.4) y texto (14.7).

Propuesta para [1]: escalar = número real de Python o numpy (los booleanos como
0/1); array = `ndarray` 1-D real, entero o booleano, convertido a `float64`; una
`Series` numérica se acepta por sus valores, **ignorando el índice** (con nota
en la columna Destino); todo lo demás sin checkbox, con el motivo. Complejos:
sin checkbox, con la pista "usa `np.abs`/`np.angle`".

#### H23 · La versión portable (`file://`) no puede tener este panel — *importante* · §2

La especificación habla de dos ediciones. Hay una tercera que se sigue
publicando y probando: el paquete portable que se abre con doble clic
(`README.md:337-358`, `npm run build:portable`, `e2e:portable-file`), con los
workers empaquetados como texto y sin DuckDB. Pyodide no carga desde `file://`.
Decidir: la tarjeta Python no aparece ahí, o aparece desactivada con el motivo
(propuesta: desactivada, una línea). Y que `scripts/build-portable.mjs` no
arrastre Pyodide al paquete.

#### H24 · Cómo se prueba la regla de los 250 ms y la paridad lazy — *importante* · §16

§16 enumera las reglas pero no cómo se comprueban para un panel que no es un
análisis:

- `npm run e2e:analysis-responsive` mide los análisis de los menús
  (`TIME_ANALYSES`, `PAIR_ANALYSES` en
  `scripts/bench-analysis-responsiveness.mjs:92` y 140). Python no está en un
  menú de análisis: hay que añadirle un caso propio — copiar entradas de un
  archivo de 1,2 M de filas, ejecutar, volcar una salida y redibujar — o la
  regla queda sin guardián. Los puntos de riesgo: la copia de entradas (H3), el
  volcado de salidas, el redibujado de todo lo que depende de ellas, la consola
  con una salida enorme (hay que acotarla), y las figuras (H17).
- **Paridad lazy** (regla 5 de `CLAUDE.md`): un test que cargue el mismo CSV en
  memoria y lazy, ejecute el mismo script y compare bit a bit entradas y salidas.
- **Cancelar**: `scripts/e2e-analysis-cancel.mjs` y su par en memoria suponen
  ajustes que se restauran; el e2e de Python comprueba lo de H13 (se detuvo, las
  salidas del árbol quedaron).
- El CI se declara "offline and fixture-based" (`.github/workflows/ci.yml`):
  ver 14.17.

Además, para cada bloque [1], el e2e mínimo que la especificación debería
nombrar: reabrir sesión con salidas pendientes (H5); recorte y ganancia ida y
vuelta (H6, 14.1); dividir un panel y cambiar de pestaña con un script corriendo
(H1); nombre que choca (H7); los alias (uno por regla, y el caso "ninguno lo
recibe").

### Menores

#### H25 · El servidor de escritorio no sabe servir `.mjs` — *menor* · §2

El mapa de tipos de `electron/local-file-http.cjs:19-59` no tiene `.mjs`; lo
desconocido sale como `application/octet-stream` con `nosniff`
(`electron/main.cjs:532-538`), y un módulo servido así no se ejecuta. Pyodide se
distribuye con `pyodide.mjs`, y los workers de la app son módulos
(`vite.config.js`, `worker.format: 'es'`). Hay que añadir `.mjs` (y revisar
`.whl`, `.zip`, `.py`, que se leen como bytes y no dan problema). Se anota para
el primer PR.

#### H26 · Abrir o soltar un `.py`: dónde aparece el panel — *menor* · §3

No se dice dónde se crea el panel (¿divide el que tiene el foco?, ¿reemplaza uno
vacío?, ¿pestaña nueva de la app?), qué pasa si ya hay un panel Python (¿otra
pestaña del editor en él, o un panel nuevo?), ni qué pasa en el teléfono, que
muestra un panel a la vez. Propuesta: si hay un panel Python, el archivo se abre
como pestaña de ese panel (el último usado); si no, en un panel vacío o
dividiendo el activo. Y hay que añadir `.py` a los diálogos de abrir y al
arrastre de archivos sin que se intente leer como datos.

#### H27 · Archivos que el script lee o escribe — *menor* · §9, §11

"`savefig` se ofrece como descarga" es el único caso cubierto. Un usuario de
Pyodide va a escribir `pd.read_csv("datos.csv")` (no existe: el sistema de
archivos es virtual) y `np.savetxt`/`df.to_csv` (se escribe y se pierde). No hace
falta función nueva: una pista de §15 para `FileNotFoundError` ("los datos
entran por el árbol") y decidir si lo escrito en la carpeta de trabajo se ofrece
como descarga igual que `savefig` (propuesta: sí, es la misma regla). En Python
local, decir cuál es la carpeta de trabajo (la del `.py`; la del usuario si no
tiene archivo).

#### H28 · Cuatro cosas que se llaman "pestaña" — *menor* · §4

Las pestañas de la app (existen desde `tab-methods.js`), las de archivos del
editor, las de la segunda zona (Variables/Figuras) y las internas del panel
angosto. En cinco idiomas y en la ayuda hace falta un nombre para cada una
(propuesta: "pestaña" solo para las de la app; "archivos" y "vistas" para las
del panel).

#### H29 · El mockup y la especificación no dicen lo mismo — *menor* · §4, §6, §7

- El mockup **no tiene** el selector "Archivo: X ▾" que §6 pone en la barra.
- Muestra `b` y `a` sin checkbox, contra la regla de §7 (H8).
- El script de ejemplo usa `butter` sin importarlo, `np.random.randn` sin
  semilla (14.15) y reasigna `fs` (H20).
- La galería del mockup conserva "Plot type / What this panel draws", que §3
  cambia; y está dibujada con cuatro columnas fijas (H14).
- La pantalla angosta muestra Código / Consola / Variables, sin Figuras.

Propuesta: corregir el mockup cuando se cierren H8 y H20, para que la
arquitectura no herede sus atajos.

#### H30 · "Ejecutar todas las pestañas en orden", "hasta aquí", "desde aquí" — *menor* · §5

Falta decir qué es "aquí" (¿la línea del cursor?, ¿la sección?), el orden de las
pestañas (el visual, que se puede reordenar) y si un error en una detiene las
demás (propuesta: sí). Y qué imprime la consola por cada ejecución (el mockup
escribe `runfile('filtro.py')`, que sugiere una función que el usuario podría
llamar: decidir si existe).

## 2. Respuestas propuestas a la sección 14

Recomendaciones; decide el dueño. "Se suma" marca lo que la sección 14 no había
visto.

**14.1 Transformación y salidas.** Recomendación: **(a) guardar deshaciendo la
transformación**, como `curveFitFormula` (verificado:
`src/plots/curve-fit-state.js:225-265`), porque (b) crea una clase nueva de
variable que cada gráfico y cada exportación tendría que conocer. Si la
transformación cambia después, la salida se mueve con el archivo (correcto para
ganancia y offset) y entra en el aviso de "desactualizada" de 14.10. Se suma:

- **El recorte** es el caso grave, y no es deshacer una cuenta: ver H6.
- **Ganancia 0** no se puede deshacer (el ajuste de curvas usa 1 en su lugar,
  línea 249): con ganancia 0, la salida no puede ir a ese archivo; decirlo.
- **El signo invertido no es del archivo, es de cada variable**
  (`isVariableSignInverted`, `data-methods.js:1487-1525`): la salida nace sin
  invertir, y no hay nada que deshacer.
- **Los parámetros también reciben ganancia y offset** (`data-methods.js:1510-1514`):
  un escalar marcado (una frecuencia, un índice, un `R²`) se mostraría
  multiplicado por una ganancia que no le corresponde. Deshacerla al guardar lo
  arregla para la línea constante; decidir si un escalar de Python debería estar
  exento del todo (propuesta: deshacer, igual que los arrays, por coherencia).
- **El desplazamiento de tiempo** afecta a `t`, no a los valores: nada que
  deshacer, pero una salida que es un tiempo (un instante de pico) queda en la
  escala desplazada. Nota en la ayuda.

**14.2 Sin terceros, sin internet.** Recomendación: alojar Pyodide y un conjunto
fijo de paquetes con la app en las dos ediciones, bajados **en el build** por un
script con manifiesto de hashes, como ya hace
`scripts/fetch-duckdb-extensions.mjs` (y su modo `--require` en `pages.yml`).
`%pip`: **no ofrecerlo en escritorio** (está bloqueado y abrirlo es agujerear la
regla de `desktop-security.md`); en la web, o no ofrecerlo en [1] (propuesta: la
lista alojada cubre un curso) u ofrecerlo con aviso explícito de que contacta a
PyPI. Se suma: plotly y python-control tienen que estar en la lista alojada si
`%pip` no existe (H17); los paquetes recordados por una sesión no se instalan al
abrirla (H12); verificar los límites de GitHub Pages con números reales antes de
elegir la lista (14.16); y decidir si el instalador de escritorio lleva todos
los paquetes o solo numpy/scipy/matplotlib.

**14.3 Detener sin perder variables.** Recomendación: en la web, **aceptar que
Detener reinicia el panel** en [1] (con H4 las salidas del árbol no se pierden,
que es lo que importa) y no usar el truco del service worker: COEP exige que
todo recurso de la página sea compatible, y la app no lo ha necesitado nunca.
COOP/COEP en escritorio, a [2]. Se suma: las cabeceras irían en `handleStatic`
de `electron/main.cjs` (ver parte 3); DuckDB no cambia con ellas (sus `BUNDLES`
son solo `mvp` y `eh`, `src/data/duckdb-source.js:86-89`); y con
`SharedArrayBuffer` se abriría también la lectura bajo demanda de H3, así que
conviene decidir las dos cosas juntas.

**14.4 Fechas.** Recomendación: `t_dt` como `datetime64[ms]` **sin zona**, tal
cual (verificado el modelo de milisegundos flotantes). Una salida con fechas no
se puede marcar en [1] (H22). Se suma: decir qué es `t_dt` cuando el archivo no
es de fechas (propuesta: no existe; `NameError` con pista) y cuando el eje
numérico **se muestra** como calendario (`numericTimeDisplay`,
`_normalizeFileTransform`, `file-methods.js:5392-5428`).

**14.5 Qué es `t`.** Recomendación: una regla en tres líneas, atada a lo que el
usuario ve:

- eje numérico → sus valores en su unidad, con `timeShift` aplicado;
- eje de fechas → segundos desde la primera muestra **visible** (tras el
  recorte), con `t_dt` aparte;
- índice → 0, 1, 2…, `fs = None`.

`fs` = 1 / paso en las unidades de `t`, y `None` si no es uniforme. Se suma: la
app tiene más modos de eje que los tres de `axis.kind` (calendario, tiempo
transcurrido con fecha, segundos transcurridos, índice, y un **paso generado**
`timeStepMode` con origen propio): la regla tiene que decir a cuál de los tres
va cada uno. "Uniforme" necesita una tolerancia escrita, y un criterio para los
tiempos repetidos de los eventos de OpenModelica: usar el del inspector del eje
de tiempo (`src/utils/repeated-timestamps.js`) y no inventar otro. Y el `t` de
Python no es el `t` de las fórmulas de Create data cuando el eje no está en
segundos: una línea en la ayuda.

**14.6 Nombres de archivo repetidos.** Recomendación: `files["results.csv"]`
cuando el nombre es único; si se repite, **ninguno** responde a ese nombre (la
misma regla que los alias) y se usan `files["results.csv (1)"]`,
`files["results.csv (2)"]` por orden de apertura, que es lo que escribe el
arrastre y lo que muestra la columna Destino. El id interno no sirve: cambia al
reabrir. Se suma: la sesión tiene que guardar ese sufijo para que el script siga
funcionando al reabrir; los conjuntos derivados entran con su nombre propio; y
`files` incluye al archivo principal.

**14.7 Texto y booleanos.** Recomendación: booleanos como `bool`; texto como
array de `object` (cadenas de Python); nada de categorías de pandas (obliga a
pandas). No se devuelven en [1] (H22). Se suma: una columna de texto de un
archivo lazy de millones de filas no se debe copiar por defecto (con H3, solo si
el código la nombra).

**14.8 Salidas en archivos lazy.** Recomendación: el sumidero, con su
presupuesto y sus mensajes (`_runLazySinkJob`,
`src/app/methods/lazy-data-tools-methods.js:988-1015`). El proyecto no se guarda
con archivos lazy de todos modos (H9), así que "qué guarda el proyecto" se
reduce a: la vista, con las salidas pendientes. Se suma: el array de 80 MB
existe igual **dentro de Pyodide**, y la copia hacia el sumidero tiene que ir
por trozos; el lado de la entrada es peor que el de la salida — "si entran en
memoria" necesita un número (propuesta: un ajuste avanzado como `lazyResultsMb`,
contado sobre las señales que el código nombra, H3), y WebAssembly de 32 bits
tiene un techo propio (2-4 GB por worker) que hay que medir, no suponer; y los
resultados lazy que se conservan por clave no aplican: una salida de Python no
tiene clave de ajustes.

**14.9 Dependencias con fórmulas.** Recomendación: sí, la fórmula hereda
"pendiente", y también las herramientas de datos y los conjuntos derivados que
dependan de la salida: ver H5, que es la mitad que faltaba. Si el script deja de
producir la salida: no se desmarca (H4); queda con su último valor y aviso. Se
suma: los ciclos — una fórmula lee una salida de Python y el script lee esa
fórmula. Una ejecución no puede dispararse sola, así que no hay bucle, pero el
resultado depende de cuántas veces se ejecutó; propuesta: avisar al marcar una
salida de la que depende, a través de fórmulas, una entrada del mismo script.

**14.10 Recargar y Live Update.** Recomendación: avisar y ofrecer ejecutar; no
ejecutar solo. Se suma: tras recargar, el largo del archivo puede haber
cambiado, y una salida de largo N ya **no cabe** — no es solo "desactualizada".
Propuesta: la salida pasa a pendiente (H5) cuando el largo cambia, y a
"desactualizada" (con su valor) cuando solo cambiaron los valores. Live Update
es solo de escritorio (`src/app/capabilities.js:57`), y con él esto pasa en cada
tic: la marca de desactualizada no puede ser un diálogo. Lo mismo vale cuando
cambian el recorte (H6), la transformación (14.1) o una fórmula de entrada.

**14.11 Cerrar.** Recomendación:

- Cerrar el panel Python: las salidas **siguen** en el árbol con su último valor
  (ya son señales de la app), dejan de estar asociadas, y se quitan a mano como
  una variable derivada. Antes de cerrar, la confirmación lo dice.
- Cerrar el archivo principal: el panel sigue, sin archivo principal (H15); el
  selector pasa a "ninguno".
- Una salida en un archivo que se cierra se va con él, y su marca queda
  pendiente de destino.

Se suma: cambiar el **tipo** del panel es cerrar el panel Python (H14); cerrar
una pestaña de la app con un panel Python dentro, también; y en la sesión de
vista esas salidas huérfanas no tienen valores ni script: decidir si la sesión
las guarda como valores (H5, alternativa) o avisa de que se pierden.

**14.12 Deshacer.** Recomendación: ejecutar no se deshace. Verificado que no hay
choque: el Ctrl+Z de la vista no actúa cuando el foco está en un campo editable
(`src/plots/methods/view-history-methods.js:250-257`), así que el editor
conserva su propio deshacer. Se suma: una ejecución redibuja paneles y puede
cambiar sus rangos; que eso no cuente como un paso de la vista.

**14.13 Teléfono.** Recomendación: la de la especificación (ejecutar y ver, con
aviso), y **no prometerlo** hasta medir; si la medida falla, la tarjeta aparece
desactivada con el motivo. Se suma: el teléfono no tiene pestañas de la app ni
divisiones (un panel a la vez), el toque en el árbol ya pone la variable en el
gráfico (H18), y no hay arrastre: "ejecutar y ver" debería decir de dónde sale
el script (de una sesión o un `.py` abierto) y que no se edita, o que se edita
sin ayudas.

**14.14 Atajos.** Recomendación: con el foco en el editor, el editor gana; Esc
cierra primero el autocompletado y solo detiene si no hay nada que cerrar.
Comprobado contra el código:

- Ctrl+Enter lo usa el editor de fórmulas (`formula-editor-methods.js:383`),
  solo dentro de su propio cuadro: no choca. Shift+Enter y F9: libres.
- **F5** recarga la página en cuanto el foco sale del editor: un F5 de más se
  lleva el espacio de variables. El aviso de cambios sin guardar de §11 no
  cubre "hay variables". Propuesta: no ofrecer F5; Ctrl+Shift+Enter alcanza.
- **F12** (ir al `def`, §8) abre las herramientas del navegador. Propuesta: solo
  Ctrl+clic.
- **F11** lo toma la app para su pantalla completa
  (`src/ui/app-fullscreen.js:105-109`); **F2** renombra la pestaña de la app
  (no mientras se escribe); en escritorio Ctrl+Tab, Ctrl+PageUp/PageDown,
  Ctrl+1…9, Ctrl+T y Ctrl+W son de las pestañas de la app **incluso mientras se
  escribe** (`tab-methods.js:745-789`), y Ctrl + / − / 0 son el zoom
  (`electron/main.cjs:609-621`): las pestañas del editor no pueden usar ninguno.
- **Ctrl+I** (§15) abre la información de página en Firefox y es "cursiva" en
  otros contextos: comprobar que se puede tomar en los tres navegadores.
- En macOS falta decir si Ctrl es ⌘ (la app usa ⌘Z para deshacer la vista).

**14.15 Reproducibilidad.** Recomendación: solo la nota en la ayuda. Una semilla
por panel es magia que Python no tiene fuera de la app: el mismo script daría
otro resultado en Spyder, que es justo lo que un curso quiere evitar.

**14.16 Tamaño y carga.** Nada que decidir: medir. Se suma a la lista de
medidas: memoria con **dos y tres** paneles; el tiempo de copiar 1 M y 10 M de
filas al worker; el tiempo de carga de jedi; y el peso del sitio publicado
contra el límite de GitHub Pages con la lista de paquetes de 14.2. El punto 3 de
§17 (un PR de punta a punta para medir) es el orden correcto.

**14.17 CI.** Recomendación: los tests toman Pyodide de `public/` (lo que deja
el script de 14.2, con caché del workflow por hash del manifiesto), no de la
red: así el conjunto sigue siendo "offline and fixture-based" y prueba lo mismo
que se publica. El puente local: `actions/setup-python` con numpy, en el trabajo
"Tests and build". Se suma: los e2e de Python van en un grupo de
`scripts/e2e-groups.mjs` con sus segundos medidos (los grupos se equilibran y un
test falla si se desbalancean más de un cuarto); cargar Pyodide una vez por
script de e2e, no por caso.

**14.18 Licencias y marca.** Recomendación: una entrada por paquete alojado en
`THIRD_PARTY_LICENSES.md`, generada por el mismo script que los baja (así no se
desactualiza), y el logo con su atribución en los créditos de la ayuda. Se suma:
la política de marca de la PSF **no se verificó** en esta revisión (no se
consultó python.org); que el dueño la lea antes de publicar. Si hay duda, la
tarjeta puede llevar un icono propio "py" sin perder nada.

## 3. Afirmaciones de la especificación que el código desmiente

Una sola, corregida en este mismo pull request:

- **14.3** decía que "el servidor local de Full Desktop
  (`electron/local-file-http.cjs`) sí podría enviarlas" (las cabeceras
  COOP/COEP). Las páginas de la app las sirve `handleStatic`, en
  `electron/main.cjs:495-540` (las cabeceras de respuesta se escriben en
  533-538); `electron/local-file-http.cjs` aporta el mapa de tipos y el envío de
  los archivos de datos locales, no las páginas. Se corrigió el nombre del
  archivo en la frase; la decisión pendiente no cambia.

Imprecisiones que **no** se corrigieron, porque son redacción o decisión y no un
hecho (quedan como hallazgos):

- §3, "la celda libre de la segunda fila": la galería no tiene filas fijas (H14).
- §7, "como los del remuestreo o la correlación cruzada": el parecido no llega
  al modelo de datos (H8).
- §13, `contextIsolation: true`, `nodeIntegration: false`: cierto; falta que
  `sandbox` es `false` (H10).

Verificado y correcto: siete tipos de panel hoy; #484 (comillas invertidas en el
arrastre) y #485 (ventanas de ayuda con scroll); `showOpenFilePicker` para
releer datos; el workflow sirve el módulo Parquet de DuckDB; Full Desktop
rechaza otros orígenes; el tooltip de archivos con el mismo nombre; señales de
texto y booleanas; el sumidero y su presupuesto; `e2e:view-undo`; las semillas
guardadas de `randn`; los milisegundos flotantes; `curveFitFormula`; Plotly.js
3.5.1 completo; Esc en `ui-methods.js`.

## 4. Balance

**La etapa 1 todavía no está lista para pasar a arquitectura**: primero hay que
decidir H1 a H8 (dónde vive el panel y de quién es una salida, cuándo entran las
señales y cuándo salen, el estado "pendiente", el recorte, los nombres que
chocan y si el conjunto nuevo es de [1]) junto con 14.1, 14.2 y 14.5; H9 y H10
bloquean solo sus bloques (proyecto y Python local) y pueden decidirse después
del primer PR de medición.
