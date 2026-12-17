# Python en la app — especificación

Estado: **borrador para revisión**, sin código todavía. Recoge lo que se decidió
con el dueño del proyecto en diciembre de 2026, los problemas que una lectura del
código encontró después, y las decisiones que **faltan tomar** antes de
programar (sección 14). Quien vaya a revisar este documento: lea primero
[python-scripting-review-brief.md](python-scripting-review-brief.md).

**Después de la revisión** ([python-scripting-review-findings.md](python-scripting-review-findings.md))
se conversó una versión más acotada:
[python-scripting-scope-notes.md](python-scripting-scope-notes.md). Donde esas
notas y este documento dicen cosas distintas, valen las notas; este documento
todavía no se actualizó.

Mockup (cuatro pantallas: disposición normal, más espacio, panel angosto,
galería de tipos de panel):
<https://claude.ai/artifact/Ra1Hxd7gsJojGiL5wNAsa3> (privado mientras el dueño no
lo comparta).

Etapas: **[1]** versión mínima · **[2]** después · **[3]** solo si alguien lo pide.

## 1. Para qué

Que un estudiante o un investigador escriba unas líneas de Python sobre sus
señales —filtrar, derivar, ajustar, combinar archivos— y reciba el resultado
**como señales de la app**, con todo lo que la app ya hace con ellas (gráficos,
cursores, FFT, ajustes, dashboard, exportar, teléfono). Es un **puente**, no un
IDE.

**La prueba de cualquier pedido nuevo**: ¿le ahorra a alguien salir de la app
para hacer algo con sus señales? Si es solo comodidad de IDE, no entra.

**Fuera de alcance**: depurador, puntos de interrupción, paso a paso, notebooks
con celdas, perfilador, editor de variables, explorador de archivos, análisis de
código, convertir figuras de matplotlib o plotly en paneles de la app.

## 2. Motores

- **[1]** El motor es una pieza intercambiable con una interfaz única: ejecutar
  código, completar, interrumpir, listar y leer variables, recibir figuras. El
  panel no sabe qué motor tiene detrás.
- **[1] Pyodide** (CPython en WebAssembly) en un **Web Worker por panel**. Es el
  único motor de Light Web; en Full Desktop es la opción por defecto.
- **[1] Python local**, solo en Full Desktop: el Python que el usuario elija
  (intérprete del `PATH`, entorno de conda, venv elegido a mano). Electron lo
  lanza con un script puente propio (`tse_bridge.py`) que habla con el panel por
  la entrada/salida estándar; las señales viajan en binario. Si el entorno tiene
  IPython, el puente ejecuta con él (magias, autocompletado con jedi); si no,
  con Python simple. Se descartó el protocolo de Jupyter: obliga a empaquetar
  ZeroMQ (nativo) en el instalador.
  - numpy es obligatorio; jedi e IPython son opcionales. La app comprueba el
    entorno al elegirlo y dice qué falta.
  - La elección se recuerda por panel y en la sesión.
- **[3]** Light Web conectado a un servidor Jupyter local del usuario.

## 3. Cómo se abre

- **[1]** "Python" es un tipo de panel más: octava tarjeta de la galería de
  tipos de panel (la celda libre de la segunda fila), con el **logo oficial de
  Python** (el SVG de `PC/icons/logo.svg` de CPython, sin modificar, con
  atribución en los créditos, ver 14.18) y un fondo distinto del verde de los
  gráficos. El título de la galería pasa de "Plot type / What this panel draws"
  a algo como "Panel type / What this panel shows or does" (5 idiomas).
- **[1]** Abrir o soltar un `.py` crea un panel Python con ese archivo en una
  pestaña. **Nunca se ejecuta solo** al abrirse.

## 4. El panel

- **[1] Barra**: ▶ Ejecutar ▾ · ▶ Sección · ▶ Selección · ■ Detener ·
  ↻ Reiniciar · Abrir .py · Guardar · ?. En la versión de escritorio, además, el
  selector de motor.
- **[1] Pestañas de archivos** del editor; el "+ ▾" ofrece Nuevo, Abrir .py y
  Reabrir cerrados (los últimos cerrados en la sesión). Los scripts viven **solo**
  en las pestañas: la barra lateral es para los datos.
  *Hecho el 16 de diciembre de 2026 en una forma más simple:* **+** abre un
  guion nuevo y Abrir .py sigue en la barra; no hay "Reabrir cerrados". Ver
  [python-scripting-engine.md](python-scripting-engine.md), sección 6,
  **Pestañas**.
- **[1] Editor** CodeMirror 6: resaltado, números de línea, secciones `# %%`
  (línea divisoria, título, la actual resaltada).
  *Hecho el 17 de diciembre de 2026 sin CodeMirror* (el editor es un
  `<textarea>` con una capa de colores): una raya sobre cada `# %%`, una banda
  en la sección del cursor y el botón **Ejecutar sección** (Ctrl+Mayús+Enter);
  el título queda en el texto de la marca. Ver
  [python-scripting-engine.md](python-scripting-engine.md), sección 6.
- **[1] Consola**: salida de `print`, errores con su línea, tiempo de cada
  ejecución, una línea de entrada para probar expresiones (no se guarda).
- **[1] Variables**: nombre, tipo, tamaño, valor, checkbox "→ árbol" y destino
  (sección 7).
- **[1] Figuras**: sección 9.
- **[1] Disposición**: la consola siempre visible bajo el editor; Variables y
  Figuras como pestañas de una segunda zona, a la derecha del editor si el panel
  es ancho (≥ ~1100 px) o abajo si no; en un panel angosto o en el teléfono,
  pestañas internas Código / Consola / Variables / Figuras. Divisores
  arrastrables, zonas plegables, maximizar (⛶). Al ejecutar, si hay figuras
  nuevas, se activa Figuras.

## 5. Espacios de variables y ejecución

- **[1]** Un panel es **un espacio de variables** compartido por todas sus
  pestañas y su consola (como una consola de Spyder). Los paneles están aislados
  entre sí y comparten **solo a través del árbol**.
- **[1]** Ejecutar corre el texto del editor (guardado o no) sobre lo que ya
  existe. Los `import` encuentran las demás pestañas del panel, también con su
  texto actual, y los módulos editados se recargan solos.
- **[1]** Menú de Ejecutar: hasta aquí, desde aquí, todas las pestañas en orden.
- **[1]** Atajos: Ctrl+Shift+Enter el archivo (F5 solo con el foco en el
  editor) · Ctrl+Enter la sección · Shift+Enter la sección y avanzar · F9 la
  selección o la línea · Esc detener (con el foco en el panel).
- **[1]** Mientras corre: la píldora de cálculo de la app con su Cancelar (regla
  de `CLAUDE.md`), los botones de ejecutar desactivados.
- **[1] Detener**:
  - Pyodide: termina el worker, y con él las variables del panel (aviso en la
    consola). Ver 14.3 para interrumpir sin perderlas.
  - Python local: el puente lanza `KeyboardInterrupt` en el código (un hilo
    escucha la orden), sin perder variables; si en unos segundos no responde,
    "Forzar" mata y reinicia el proceso.
- **[1] Reiniciar** limpia el espacio del panel.

## 6. Entrada: las señales en Python

- **[1] Archivo principal** del panel, elegido en su barra ("Archivo: X ▾"; por
  defecto el activo): sus señales llegan como variables por su nombre, su eje
  como `t`.
- **[1] Otros archivos**: `files["nombre"]["señal"]` y su eje `files["nombre"].t`.
  Ver 14.6 (nombres de archivo repetidos).
- **[1]** `sig["nombre exacto"]` lee cualquier variable del archivo principal.
- **[1] Alias** para los nombres que Python no acepta: caracteres no válidos →
  `_`; dígito inicial → `_` delante; palabra reservada, builtin o nombre de la
  app (`t`, `fs`, `axis`, `sig`, `files`, `np`…) → `_` al final. Si dos nombres
  dan el mismo alias, **ninguno** lo recibe (aviso).
- **[1] Eje**: `t` es el eje que se ve en pantalla, con la transformación del
  archivo aplicada; `axis.kind` (`index`, `numeric`, `datetime`), `axis.unit`,
  `fs` (`None` si no hay paso definido o no es uniforme), `t_dt` en las fechas.
  Con índice puro, nota en la consola sobre `fs`. Ver 14.4 y 14.5.
- **[1] Valores**: los que se ven (transformación del archivo aplicada:
  ganancia, offset, signo, recorte, desplazamiento de tiempo). Ver 14.1.
- **[1] Archivos lazy**: todas las filas del rango si entran en memoria, nunca el
  resumen; si no entran, aviso claro y límite registrado en
  `docs/any-size-files.md` (regla de `CLAUDE.md`). Ver 14.8.
- **[2]** Structs de MATLAB como atributos (`data.sensor1.temp`) y matrices como
  arrays N×M (el árbol cuenta desde 1, numpy desde 0).
- **[3]** API por trozos para archivos que no entran en memoria.

## 7. Salida: de Python a la app

- **[1]** Checkbox "→ árbol" en Variables, con columna **Destino**:
  - escalar → parámetro (línea constante, valor en el dashboard), del archivo
    principal salvo que se elija otro;
  - array 1-D con el largo del eje de un archivo → ese archivo, carpeta
    "Python · panel N"; si coincide con varios, desplegable (por defecto el
    principal);
  - array 1-D sin archivo de ese largo → **conjunto de datos nuevo**
    "Python · panel N" en Files (como los del remuestreo o la correlación
    cruzada), con el eje elegido entre los arrays del mismo largo; sin ninguno, no
    se puede marcar (el tooltip dice por qué). Un conjunto por eje distinto;
  - lo demás (matrices, strings, dicts…) se ve sin checkbox, con el motivo.
- **[1]** El nombre en el árbol es el del código.
- **[1]** Lo marcado queda asociado al script: al volver a ejecutar, la salida se
  **actualiza en su lugar** y los paneles que la muestran se redibujan; si
  desaparece o cambia de tipo, aviso y se desmarca. Arrastrar una salida a un
  panel una sola vez alcanza.
- **[2]** Ver un array completo al hacer clic; matrices como señales `X[i]`.
- **[2]** `out["nombre"] = …` y `out.signal(…, units=, description=, t=)`, que
  aparecen ya marcados.
- **[3]** Módulo `tse` (`tse.plot`, `tse.phase`, `tse.dashboard`): el checkbox y
  el arrastre ya lo cubren.
- **[3]** Vista de matriz como mapa de calor (espectrogramas, correlaciones),
  útil para toda la app.

## 8. Árbol ↔ editor y autocompletado

- **[1]** Arrastrar o hacer clic en una variable del árbol inserta código que lee
  **exactamente** esa variable: su nombre, su alias, el camino con atributos o
  `sig["…"]` / `files["…"]["…"]`. Las carpetas del árbol no influyen; varias
  variables, separadas por coma. (El arrastre a los cuadros de fórmula ya pone
  comillas invertidas donde hacen falta, #484.)
- **[1] Autocompletado con jedi** (atributos, argumentos, docstring al pasar el
  mouse, variables vivas del panel: `sine_filt.` → métodos de un array). Mientras
  carga Pyodide o mientras corre código, una lista básica (señales, palabras de
  Python, funciones comunes de numpy y scipy). Las señales con alias muestran
  `flow_rate ← "flow rate"`.
- **[1]** Ctrl+clic o F12: ir al `def` en otra pestaña.

## 9. Figuras

- **[1]** Zona Figuras con la barra de Spyder: guardar PNG/SVG, guardar todas,
  copiar, borrar, borrar todas, anterior, siguiente, zoom, ☰ (ajustar al
  espacio, silenciar, ventanas nativas en escritorio). Miniaturas, la más nueva
  arriba.
- **[1] matplotlib**: imágenes estáticas. Pyodide: backend de imagen automático;
  `savefig` se ofrece como descarga. Python local: dentro del panel por defecto
  (`plt.show()` no bloquea); opción "Ventanas nativas".
- **[1] plotly**: un renderer propio por defecto; `fig.show()` se dibuja en
  Figuras con el **Plotly.js de la app** (3.5.1 completo; plotly 6.x de Python
  genera para Plotly.js 3), interactivo, con el tema y el idioma de la app. Se
  respeta `renderers.default = "browser"`. Botón "Abrir en el navegador".
- Una figura **no** es un panel de la app: para analizar, la variable → árbol.

## 10. Paquetes

- **[1]** Pyodide: numpy siempre; scipy, pandas, matplotlib, sympy,
  PyWavelets, scikit-learn, statsmodels, xarray al importarlas (Pyodide detecta
  los `import`). **Verificar la lista contra la versión de Pyodide elegida.**
- **[1]** `%pip install` para paquetes de Python puro (python-control, lmfit,
  plotly, pint, uncertainties…); la sesión recuerda cuáles. Ver 14.2.
- **[1]** Python local: lo que tenga el entorno.
- python-control 0.10.2: 578 KB propios; depende de numpy, scipy y matplotlib;
  sin `slycot` funciona lo de un curso (tf, ss, feedback, bode, nyquist,
  márgenes, step_response).
- Lista de paquetes disponibles, con una línea de para qué sirve cada uno, en la
  ayuda.

## 11. Archivos de código y guardado

- **[1]** Guardar:
  - escritorio: en el archivo original;
  - Chrome/Edge: en el original abierto con "Abrir .py" (permiso del navegador,
    el mismo mecanismo `showOpenFilePicker` que la app usa para releer datos);
    Guardar como para los nuevos;
  - Firefox, Safari, teléfonos: descargar una copia.
- **[1]** Borrador automático en el navegador; aviso antes de cerrar o recargar
  con cambios sin guardar; el tooltip de Guardar dice dónde se guardará; aviso si
  el original cambió fuera de la app.
- **[1]** Confirmación al cerrar una pestaña o el panel con cambios sin guardar.
- **[2]** "Guardar antes de ejecutar" (activado en escritorio, desactivado en la
  web, ausente donde guardar es descargar); "Abrir carpeta" en Chrome/Edge;
  carpeta real en escritorio.

## 12. Sesiones y proyectos

- **[1] Sesión de vista** (JSON): código de las pestañas, marcas y destinos,
  motor, paneles que usan las salidas, paquetes instalados con `%pip`. **Sin
  valores.** Al reabrir, las salidas aparecen **pendientes** (en gris, "ejecuta el
  script") y los paneles que las usan muestran "Ejecutar <archivo>".
- **[1] Proyecto** (ZIP con los datos): además, los **valores de lo que pasó al
  árbol**; se ve completo sin ejecutar; ejecutar lo recalcula.
- **[1]** Las variables no marcadas nunca se guardan (como Spyder).
- **[1]** La sesión anota el motor y las versiones (Python, numpy…).

## 13. Seguridad y privacidad

- **[1]** Código ajeno (sesión, proyecto o `.py` de otra persona): se muestra y
  se pide confirmación antes del primer Ejecutar; con Python local, la
  confirmación dice que corre en la computadora con los permisos del usuario.
- **[1]** El worker de Pyodide no toca la página ni otros archivos.
- **[1]** Python local en Electron: el renderer no tiene Node
  (`contextIsolation: true`, `nodeIntegration: false`); lanzar procesos pasa por
  una API mínima del preload hacia el proceso principal. Revisar contra
  [desktop-security.md](desktop-security.md) antes de implementarlo.

## 14. Problemas encontrados y decisiones pendientes

Lo que sigue salió de leer el código de la app contra este documento. Cada punto
necesita una **decisión** antes de programar la parte que toca.

### 14.1 Transformación del archivo y salidas que vuelven a él

Python recibe los valores **como se ven**, con la transformación del archivo
(ganancia, offset, signo invertido, recorte, desplazamiento de tiempo). Si una
salida se guarda **en ese archivo**, la transformación se le aplicaría **otra
vez** al mostrarla. El ajuste de curvas ya resuelve lo mismo al guardar su
señal: deshace la ganancia y el offset (`curveFitFormula` en
`src/plots/curve-fit-state.js`).
**Decidir**: (a) guardar la salida deshaciendo la transformación, como el ajuste
de curvas; o (b) marcarla para que la transformación no se le aplique. ¿Y si el
usuario cambia la transformación después de ejecutar?

### 14.2 Light Web sin terceros, y Full Desktop sin internet

- La versión web se publica en GitHub Pages y **evita pedidos a terceros** (el
  workflow sirve hasta el módulo Parquet de DuckDB para no depender de un CDN).
  Cargar Pyodide desde jsDelivr sería un pedido a un tercero.
- Full Desktop **rechaza cualquier pedido a otro origen** (ver
  desktop-security.md): ni un CDN ni PyPI funcionan.

**Decidir**: alojar Pyodide y los paquetes elegidos junto a la app en ambas
ediciones (GitHub Pages tiene límites de tamaño por sitio y por archivo: verificarlos con
los paquetes elegidos); qué
paquetes van (sección 10); y si `%pip install` existe en Light Web (contacta a
PyPI: avisarlo o no ofrecerlo) y en Pyodide de escritorio (bloqueado hoy).

### 14.3 Detener sin perder las variables en Pyodide

Requiere `SharedArrayBuffer`, es decir, las cabeceras COOP/COEP. GitHub Pages
**no permite cabeceras propias**; el servidor local de Full Desktop
(`handleStatic` en `electron/main.cjs`) sí podría enviarlas.
**Decidir**: COOP/COEP en escritorio ([1] o [2]); en la web, aceptar que Detener
reinicia el panel, o evaluar el truco de un service worker que añade las
cabeceras (y su efecto en el resto de la app).

### 14.4 Fechas y zonas horarias

La app guarda las fechas como **milisegundos "flotantes"** (la hora de pared
leída como UTC; ver `scripts/e2e-analysis-timezone.mjs`).
**Decidir**: `t_dt` como `datetime64` **sin zona** (coherente con la app; es la
propuesta) y documentarlo; qué hace una salida con fechas con zona.

### 14.5 Qué es `t` exactamente

- Eje numérico: ¿los valores tal cual, en su unidad (`axis.unit`: s, ms, min…), o
  siempre segundos?
- Fechas: segundos desde la primera muestra (propuesta), con `t_dt` aparte.
- Un conjunto de Create data ya tiene en sus fórmulas un `t` "segundos desde el
  inicio" y una variable `time` (el eje como lo guarda el archivo).

**Decidir** una regla única, y que `fs` sea coherente con ella.

### 14.6 `files["…"]`: nombres de archivo repetidos

Dos archivos pueden tener el mismo nombre visible (`results.csv` de dos
carpetas; la app ya lo trata en el tooltip de la lista de archivos), y un
conjunto derivado tiene nombre propio.
**Decidir**: cómo se distinguen (`files["results.csv"]` y
`files["results.csv (2)"]`, un índice, el id interno…), y qué escribe el
arrastre.

### 14.7 Tipos de señal no numéricos

La app tiene señales `string` (columnas de texto, estados) y `boolean`.
**Decidir** cómo llegan (array de objetos, `bool`, categorías de pandas) y si se
pueden devolver.

### 14.8 Salidas en archivos lazy

Una salida de largo N en un archivo lazy de 10 M filas es un array de 80 MB en
memoria. Las herramientas de datos ya escriben sus resultados lazy en un
**sumidero** con presupuesto (`sinkBudget`, ver lazy-data-tools-methods.js y
any-size-files.md).
**Decidir**: usar ese mismo sumidero para las salidas de Python (propuesta), con
su presupuesto y sus mensajes, y qué guarda el proyecto en ese caso.

### 14.9 Dependencias con variables derivadas

Una fórmula puede usar una salida de Python, y Python puede leer una fórmula.
Con la sesión sin valores, al reabrir la fórmula queda **sin datos** hasta
ejecutar el script.
**Decidir**: la fórmula muestra "pendiente" como la salida de la que depende, y
qué pasa si el script deja de producir esa salida.

### 14.10 Recargar o actualizar en vivo un archivo

Live Update y Recargar cambian los datos de entrada. Las salidas que dependen de
ellos quedan desactualizadas.
**Decidir**: avisar y ofrecer ejecutar (propuesta), ejecutar solo (no: puede
ser caro o tener efectos), o marcar los paneles afectados.

### 14.11 Cerrar el panel, cerrar el archivo

- Cerrar un panel Python: ¿sus salidas siguen en el árbol (con su último valor)
  o se van? Los paneles que las muestran quedarían vacíos.
- Cerrar el archivo principal: ¿qué pasa con el panel?
- Una salida en un archivo que se cierra se va con él.

**Decidir** cada caso.

### 14.12 Deshacer

La app tiene deshacer para la vista (`e2e:view-undo`). Ejecutar un script cambia
variables del árbol.
**Decidir**: ejecutar no se deshace (como Spyder; propuesta) y decirlo.

### 14.13 Teléfono y tablet

Pyodide con scipy pide cientos de MB de memoria; Safari en iOS limita la memoria
de WebAssembly, y jedi agrega más.
**Decidir**: el panel Python en el teléfono solo para ejecutar y ver (propuesta),
con un aviso de memoria; medirlo en un iPhone real antes de prometerlo.

### 14.14 Atajos de teclado

Esc ya cierra las ventanas de ayuda de la app (un manejador global en
ui-methods.js), y el campo de fórmulas usa Enter.
**Decidir** la prioridad con el foco en el editor (Esc dentro del editor:
¿detener, o salir del autocompletado?), y comprobar que Ctrl+Enter, Shift+Enter
y F9 no chocan con atajos existentes.

### 14.15 Reproducibilidad

Sin valores en la sesión, lo aleatorio (`np.random`) da otro resultado al
reabrir. Las fórmulas de la app sí guardan su semilla (`randn`, ver
data-generator.md).
**Decidir**: solo una nota en la ayuda ("fija una semilla"), o una semilla por
panel guardada en la sesión.

### 14.16 Tamaño y tiempo de carga

Medir antes de comprometer la etapa 1: descarga y tiempo hasta el primer
Ejecutar con numpy, con scipy y con matplotlib; memoria por panel (un worker por
panel); tamaño del instalador de escritorio con los paquetes incluidos.

### 14.17 Pruebas en CI

Los tests de Node y las pruebas de navegador necesitan Pyodide y sus paquetes sin
red de terceros (ver 14.2), y Python con numpy para el puente local.
**Decidir** de dónde los toma el CI (caché del workflow, paquetes servidos por
la propia app) y cuánto tiempo suman a los tres grupos de pruebas de navegador.

### 14.18 Licencias y marca

Pyodide (MPL 2.0) y cada paquete incluido tienen licencia propia; el logo de
Python es marca de la PSF.
**Decidir** cómo se suman a los créditos que ya existen
([THIRD_PARTY_LICENSES.md](../THIRD_PARTY_LICENSES.md) y la sección "About,
publication and licenses" de la ayuda), y verificar la política de marca en
python.org antes de publicar.

## 15. Ayuda

- **[1]** Ctrl+I: documentación completa de una función en una ventana con
  scroll (las de #485), con enlace a la documentación oficial; `help()` en la
  consola. Las docstrings de numpy y scipy están solo en inglés.
- **[1]** Botón "?" del panel en en/fr/es/it/zh: entrada, salida, ejecución,
  archivos, paquetes y una hoja MATLAB → Python.
- **[1]** Pistas en la lengua de la app para los errores típicos: nombre de señal
  (`NameError` → alias o `sig[…]`), `fs` en `None`, largos distintos (y la
  advertencia de largos iguales con tiempos distintos), paquete no disponible.
- **[2]** Menú Ejemplos (Butterworth, Savitzky-Golay, picos, FFT, `curve_fit`,
  remuestreo, eje común con `np.interp`) y un capítulo en la guía animada.

## 16. Calidad

Las reglas de `CLAUDE.md` valen para este trabajo: textos en los cinco idiomas,
tests (Node con Pyodide; el puente local con un Python del CI), pruebas de
navegador registradas en `scripts/e2e-groups.mjs` (entre ellas, arrastrar cada
tipo de nombre y ejecutar lo insertado), píldora de cálculo y Cancelar, ninguna
tarea de más de 250 ms en el hilo de la página, documentos al día.

## 17. Orden de trabajo propuesto

1. Cerrar las decisiones de la sección 14.
2. Arquitectura (`docs/python-architecture.md`): la interfaz del motor, el
   protocolo del puente, los módulos nuevos y cómo se enganchan con el árbol,
   los conjuntos derivados, las sesiones y la píldora de cálculo.
3. Un primer PR de punta a punta, para medir (14.16) antes de construir el
   resto: panel Python con editor simple, Pyodide en un worker servido por la
   app, Ejecutar, consola, una variable → árbol.
4. Un PR por bloque: Variables y destinos; pestañas y guardado; jedi; Python
   local; Figuras; paquetes.
