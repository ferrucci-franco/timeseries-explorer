# Python en la app — el motor, el panel, la medición y el estudio del eje

Estado: **13 de diciembre de 2026.** Hay Python en la app: el intérprete
empaquetado, un motor que ejecuta código en un worker, y un **panel** (el
botón con el logo de Python, en la barra superior) con editor, consola y lista de variables (sección 6), que **carga
señales** de un archivo abierto como `sig`, `t` y `fs` o como `df` (sección
7), **lleva las variables de Python a los gráficos**, arrastrándolas (sección
8), e **instala paquetes** con `pip install` en la consola (sección 9). Lo que lee el usuario es el tema **Python** de la Ayuda (`helpSec18…`, en
los cinco idiomas), con una figura en el manual (`python-panel`: un guion que
suaviza una señal cargada, y el resultado dibujado sobre la original).

Sigue a [python-scripting-scope-notes.md](python-scripting-scope-notes.md)
(lo acordado con el dueño el 5 de diciembre) y cumple dos pasos de su sección
14: el estudio del punto de la sección 11 contra el código, y la medición. Las
marcas son las de esas notas: **[acordado]**, **[propuesto]**, **[abierto]**.

## 1. Qué hay

| Pieza | Archivo |
|---|---|
| Qué se empaqueta y dónde lo busca la app | `src/python/pyodide-assets.js` |
| El paso de build que lo trae | `scripts/fetch-pyodide.mjs` |
| Lo que corre dentro del worker | `src/python/python-runtime.js`, `src/workers/python-worker.js` |
| El Python que acompaña al del usuario (ejecutar, listar variables, figuras, completar) | `src/python/python-helpers.js` |
| El lado de la página | `src/python/python-engine.js` |
| El Python único de la app | `app._pythonEngine()` (`src/app/methods/python-methods.js`) |
| El panel | `src/app/methods/python-panel-methods.js`, `src/styles/python.css` |
| Lo que el panel decide a partir del texto | `src/python/console-helpers.js` |
| Qué se colorea del código | `src/python/python-highlight.js` |
| Cargar señales en Python | `src/app/methods/python-load-methods.js`, `src/ui/python-load-dialog.js` |
| Las columnas de un archivo "como se ven", en memoria o lazy | `src/plots/methods/seen-columns-methods.js` |
| Llevar variables de Python a los gráficos | `src/app/methods/python-plot-methods.js`, `src/ui/python-axis-dialog.js`, `src/python/python-drag.js` |

```js
const out = await app._pythonEngine().run('import numpy as np\nnp.arange(5).sum()', {
    onOutput: ({ stream, text }) => { /* 'stdout' | 'stderr' | 'package' */ },
});                                    // o { stream: 'figure', png }
// { ok: true, value: '10' }
// { ok: false, error: { type: 'ZeroDivisionError', message: '<traceback>' } }
```

Lo que hace, y por qué:

- **Una consola común.** Un intérprete y un espacio de variables para toda la
  app: lo que deja una ejecución está en la siguiente (sección 3 de las notas).
- **Nada se descarga hasta el primer uso.** Abrir la app no pide ni un byte de
  Python. Crear el motor tampoco.
- **Los paquetes se cargan al importarlos.** Un código que solo usa numpy no
  espera a scipy ni a matplotlib. **[propuesto]**
- **El valor de la última expresión vuelve como su `repr()`**, tomado en Python:
  `1000.0` se ve `1000.0`, no `1000`. `None` no muestra nada.
- **Una excepción es una respuesta**, no una falla: vuelve con su traza, sin los
  marcos internos de Pyodide y con la línea del código del usuario, también la
  de una función definida en una ejecución anterior. `exit()` y `sys.exit()`
  terminan la ejecución, no el intérprete.
- **Las ejecuciones se encolan**: el intérprete hace una cosa a la vez.
- **matplotlib** dibuja en memoria (`Agg`). Las figuras que una ejecución deja
  abiertas salen como imágenes PNG al terminar, y se cierran; `plt.show()` no
  hace falta, y no avisa de nada.
- **La lista de variables** se publica después de cada ejecución
  (`engine.variables`, `engine.onVariables`): nombre, tipo, tamaño y una vista
  previa corta; de un arreglo, su forma y su `dtype`; de una Serie o un
  DataFrame, su índice y sus columnas. Son los datos: no los módulos
  importados, ni las funciones y clases, ni los nombres que empiezan con `_`.
- **Completar** (`engine.complete('np.ar')`) pregunta al objeto vivo por sus
  nombres. No usa `rlcompleter`: lee cada atributo para saber si se puede
  llamar, y con uno que falla (`x.mT` de numpy sobre un vector) se queda sin
  respuesta. No arranca Python ni espera a un Python ocupado.
- **Un trozo del editor** se ejecuta con líneas vacías por delante y el texto
  entero como fuente de la traza (`shown`): la traza cuenta las líneas del
  editor, y la de una función definida más arriba encuentra su línea.
- **Detener mata el worker**, y con él todas las variables. Es la única manera
  de cortar un cálculo en marcha: una interrupción que Python pueda oír necesita
  `SharedArrayBuffer`, que necesita cabeceras de aislamiento que GitHub Pages no
  envía. La ejecución siguiente arranca un intérprete nuevo. Responde al punto
  14.3 de la sección 13: en el navegador, Detener borra las variables, y la
  interfaz tendrá que decirlo.
- **Cuando no hay Python, se dice por qué**, con un código: `PYTHON_NO_WORKERS`
  (la página no puede crear workers), `PYTHON_NOT_IN_BUILD` (este build no trae
  la carpeta), `PYTHON_START_FAILED`, `PYTHON_WORKER_LOST` (el worker murió;
  casi siempre, memoria), `PYTHON_STOPPED`. El texto que acompaña a cada código
  es para el registro, en inglés; el panel muestra el suyo, traducido, a
  partir del código.

## 2. De dónde sale Python

Python es [Pyodide](https://pyodide.org): CPython compilado a WebAssembly, con
numpy, pandas, scipy y matplotlib compilados para él. Todo va **dentro de la
app**, en `pyodide/`, y se sirve desde el mismo origen: funciona sin red y no se
le pide nada a un tercero — salvo cuando el usuario escribe `pip install`
(sección 9), que es lo único que sale a internet. Y en la web, Python corre
**sin internet** salvo que el usuario lo permita (sección 9 bis).

- El intérprete se copia del paquete npm `pyodide` (dependencia de desarrollo,
  fijada a una versión exacta).
- Los paquetes no vienen en npm: `scripts/fetch-pyodide.mjs` los baja de la
  carpeta que Pyodide publica para esa versión y **verifica cada uno contra el
  SHA-256 del archivo de bloqueo del propio paquete**. Uno que no coincide se
  rechaza.
- Se incluyen los cuatro y todo lo que necesitan (14 paquetes hoy), más
  **micropip**, que es quien ejecuta `pip install` (`PYODIDE_TOOLS`: va en el
  build y no se lista como biblioteca). El archivo de bloqueo que se distribuye
  lista solo esos: así `import sklearn` da un `ModuleNotFoundError` de verdad y
  no un intento de descarga.
- **El catálogo** (`pyodide/catalogue.json`, unos 100 kB): todo lo que Pyodide
  publica para esa versión y la app no trae (unos 340 paquetes), cada entrada
  tal cual está en el archivo de bloqueo publicado — con su SHA-256 —, y la
  dirección de la carpeta publicada. Lo leen `pip install` y el aviso de un
  módulo que falta (para decir `pip install scikit-learn` ante
  `import sklearn`). Nadie lo lee al arrancar.
- El **manifiesto** (`pyodide/manifest.json`) se escribe al final y solo si está
  todo. La app lo lee para saber si este build tiene Python.
- `npm run build` lo trae solo. `OMV_REQUIRE_PYODIDE=1` (CI, Pages y la versión
  de escritorio) hace fallar el build si no se pudo; sin eso, un build local sin
  red avisa y sigue, sin Python.
- Los archivos no se guardan en git (`/public/pyodide/` está ignorado).

**Para actualizar Pyodide:** cambiar la versión de `pyodide` en `package.json`,
`npm install`, `npm run fetch:pyodide`. Si la actualización agrega un paquete al
conjunto, `npm run test:fetch-pyodide` falla hasta que figure en
`THIRD_PARTY_LICENSES.md`.

| Dónde | Python |
|---|---|
| Web (GitHub Pages) | Sí, servido por el propio sitio |
| Escritorio | Sí, dentro del instalador (unos 43 MB más). La app cancela todo pedido que no sea a sí misma, así que un CDN no era una opción — y por lo mismo **`pip install` no funciona ahí**: la consola lo dice (sección 9) |
| Portable (`file://`) | **No.** Esa página no puede crear este worker; el motor responde `PYTHON_NO_WORKERS` (hallazgo H23) |

## 3. La medición

Pyodide 314.0.8 (Python 3.14.2), Chromium sin interfaz, dentro de un worker,
servidor local, sin caché, una máquina de 4 núcleos. Cada fila es un arranque en
frío hasta la primera respuesta de un código que usa esos paquetes.

| Cargado | Descarga | Intérprete | Paquetes | Primer `import` y cálculo | Total | Memoria del intérprete |
|---|---|---|---|---|---|---|
| numpy | 16,5 MB | 2,2 s | 0,3 s | 0,4 s | 2,9 s | 54 MB |
| numpy + pandas | 21,4 MB | 1,8 s | 0,7 s | 3,0 s | 5,6 s | 136 MB |
| numpy + scipy | 30,5 MB | 1,9 s | 1,8 s | 3,6 s | 7,3 s | 163 MB |
| los cuatro | 45 MB | 1,6 s | 2,7 s | 7,1 s | 11,5 s | 235 MB |

- La **segunda ejecución** del mismo código tarda entre 0,05 y 0,15 s: el costo
  es el arranque, una vez por sesión (y otra vez después de Detener).
- La **descarga** es el intérprete (13,5 MB; 6,3 MB comprimido por el servidor)
  más los paquetes, que ya vienen comprimidos: numpy 3,0 MB, pandas con lo suyo
  4,9 MB, scipy 14,0 MB, matplotlib con lo suyo 9,6 MB. Con red real se suma el
  tiempo de bajarla; el navegador la guarda en caché.
- Los cálculos de la prueba: la media de un millón de valores (numpy); medias
  diarias de un millón de filas con índice de fechas (pandas); un `filtfilt` de
  orden 4 sobre un millón de muestras (scipy); una figura a PNG (matplotlib).
- `python-control` **no está** en la distribución de Pyodide. Polos y Bode salen
  con `scipy.signal`. Responde en parte al punto 14.2 de la sección 13.

Lo que dicen los números: cargar los cuatro siempre cuesta 11 s antes de la
primera respuesta; cargarlos al importarlos deja en 3 s el caso más común de
una calculadora. Por eso el motor lo hace así.

## 4. El eje por traza, contra el código

La sección 11 de las notas pedía estudiar esto antes de prometerlo. Lo que
sigue se leyó en el código; lo marcado *(sin ejecutar)* es una lectura que no se
probó corriendo la app.

**A favor.**

- Registrar un conjunto desde arrays en memoria y reescribirlo en el lugar, con
  los gráficos siguiéndolo, ya existe: `plotManager.addFile` y
  `plotManager.updateFileData` (los usan el remuestreo, la correlación cruzada,
  las extracciones del mapa).
- Un gráfico con trazas de varios archivos dibuja cada una con su propio tiempo
  (`perTraceTime`). Agrupar por dentro las variables de Python que comparten eje
  en conjuntos internos, uno por eje, encaja ahí.
- La vista del mapa (`src/app/methods/gridded-methods.js`) es el precedente de
  una página que no es un panel, se crea una vez, se muestra y se oculta, y
  guarda su estado fuera del DOM. Resuelve el hallazgo H1 (los paneles se
  destruyen y se reconstruyen).
- No hay ninguna política de contenido (CSP) que bloquee WebAssembly.

**En contra.**

- **La clase "otro eje" no existe.** `_timeAxisModel` y `_renderSignature`
  (`src/plots/methods/data-methods.js`) tratan todo eje numérico como segundos
  transcurridos, tenga la unidad que tenga: es una decisión de producto escrita
  en el código ("float time = seconds"). Era la comprobación que la sección 10
  dejó pendiente: el conjunto de la correlación cruzada (eje de retardo) **se
  superpone a un gráfico de tiempo sin rechazo**; `metadata.independentAxis`
  solo lo saca del enlace de ejes X entre paneles. La FFT lo rotula "Hz" si la
  unidad es `s` o no hay unidad, y "1/unidad" si hay otra. Una clase que no se
  mezcle con el tiempo obliga a cambiar ese clasificador, que es el núcleo.
- **Un conjunto derivado necesita un archivo de origen.** `_derivedDatasetRecipe`
  exige `tool` y `sourceFileId`; de eso dependen su lugar en el árbol, el
  recálculo, el cierre en cascada y la sesión. Un espacio "Python" que no es de
  ningún archivo no puede ser un conjunto derivado tal cual: se registra como un
  archivo en memoria sin origen *(sin ejecutar)*.
- **Los valores no se guardan.** Una vista (`.json`) guarda metadatos; al
  reabrirla, un conjunto que solo tiene valores no está, y si no hay otro
  archivo abierto la vista entera no se aplica. Un proyecto lo guarda como CSV y
  lo vuelve a leer, con lo que pierde lo que no cabe en un CSV. Confirma H5 y H9.

## 5. El recorte

El dueño respondió el 12 de diciembre de 2026 a los dos puntos que estaban
abiertos y dijo "adelante, hacé todo":

1. Un **panel acoplado** bajo los gráficos, con editor, consola y lista de
   variables (sección 6). Se había propuesto una página propia, como el mapa;
   se cambió porque el fin es llevar resultados a los gráficos, y una página
   aparte los tapa. El estado vive en la app. **[hecho]**
2. **Entrada** como se acordó (sección 5 de las notas). **[hecho]** (sección
   7).
3. **Salida** por el registro de conjuntos que ya existe, agrupando por dentro
   las variables que comparten eje. El cuadro "Eje X para…" queda como se
   acordó. **[hecho]** (sección 8).
4. **Fuera de esta versión:**
   - la clase estricta "otro eje": un eje propio se dibuja como hoy el de
     retardo, con su nombre, pero sin rechazo al mezclarlo con tiempo. Es el
     recorte que deja el núcleo sin tocar. **[acordado]** ("dejalo para
     después");
   - guardar valores de Python: se guarda el código y se vuelve a ejecutar.
     **[acordado]** ("no guardar los valores");
   - el teléfono, los `import` de una pestaña a otra, la versión portable. Las
     pestañas del editor sí están (sección 6, **Pestañas**).

**[abierto]**, del dueño:

- si Python entra en la 1.0.0 o en la 1.1.0 (el 12 de diciembre: "aún no
  cambiemos de versión");
- lo que queda de la sección 13 de las notas: la confirmación antes de
  ejecutar código ajeno (hoy el guion de una vista vuelve al editor y **no se
  ejecuta**: lo ejecuta el usuario) y el teléfono.

## 6. El panel

El botón con el logo de Python, en la barra superior, lo abre y lo cierra (queda
marcado mientras está abierto), y también ☰ → **Python**. El logo (las dos
serpientes) es marca de la Python Software Foundation: su política de marcas
(<https://www.python.org/psf/trademarks/>) permite, sin pedir permiso, usar el
logo **sin alterar** para decir que un programa contiene el lenguaje Python, y
pide que lleve una «™» y la mención de a quién pertenece. Por eso lo dibuja un
solo módulo, `src/ui/python-logo.js` (las formas y los colores de
`PC/icons/logo.svg` de CPython, tal cual, con la ™ al lado), la mención está en
«Qué incluye este Python» y en `THIRD_PARTY_LICENSES.md`, y
`scripts/test-python-logo.mjs` falla si el logo cambia, si alguien lo dibuja sin
la ™ o si una regla de estilo lo retoca. Es una franja bajo los gráficos, en el
área de contenido: los gráficos se achican y se siguen viendo. Abrirlo arranca
Python; cerrarlo no lo detiene, y las variables están cuando se vuelve a abrir.
No se ofrece donde no hay worker en que correrlo (la página portable abierta
desde un archivo) ni en la disposición de teléfono, que no tiene lugar.

- **Barra:** Ejecutar (Ctrl+Enter), Ejecutar sección (Ctrl+Mayús+Enter),
  Ejecutar selección (Mayús+Enter), Detener,
  Reiniciar, abrir un `.py` (en una pestaña nueva) y guardar el de la pestaña visible, limpiar la consola, el estado de Python
  (con los segundos que lleva una ejecución), ocultar el editor, minimizar,
  usar toda la ventana, cerrar. El borde superior cambia la altura (arrastre,
  flechas, doble clic). Cuando la barra se angosta, los rótulos se van de a
  uno (`@container python-toolbar`, en `python.css`) y el estado se acorta (un
  estado largo, como el de una carga que cuenta filas, también). **Ningún botón
  se va**: cuando ni los íconos entran, la barra se desplaza de lado, igual que
  la barra de un gráfico — una barrita fina con los colores del tema, y la rueda
  del ratón sobre la barra la mueve (`src/ui/toolbar-scroll.js`, que comparten
  las dos). Minimizado, el panel es esa barra, barrita incluida, y los gráficos
  terminan donde empieza. `e2e:python-panel` mide la barra en los cinco idiomas
  a varios anchos: están todos los botones, y donde no entran se llega al último
  desplazándola. Los íconos que ningún carácter dice
  (limpiar la consola, minimizar, la «i» del estado) los dibuja el panel
  (`ICONS`, en `python-panel-methods.js`), del color del texto.
- **La luz del estado.** A la izquierda del texto: gris con Python apagado,
  verde cuando espera, y un anillo que **gira** mientras trabaja — arranca,
  ejecuta, o entran señales (`data-state` y `data-loading` del panel). Con
  «reducir movimiento» pedido al sistema, late en vez de girar.
- **Minimizar** (el botón «–»): del panel queda la barra, una línea bajo los
  gráficos, que toman el resto. Python sigue como estaba: Ejecutar, Detener y
  el estado están en la barra. Si la consola recibe algo mientras tanto, el
  botón que trae el panel de vuelta lleva un punto (rojo si es un error) y su
  texto lo dice. Al volver, el panel tiene la altura que tenía y la consola
  muestra su última línea. No se recuerda: pedido de nuevo con el botón de la barra, el panel
  se abre entero.
- **Reiniciar** arranca un Python nuevo **y limpia la consola**: lo que dijo
  el anterior no queda mezclado con lo del nuevo.
- **El estado es un botón.** Un clic abre una nota con lo que trae este
  Python: la versión, los cuatro paquetes con que se empaqueta la app
  (`PYODIDE_PACKAGES`) y sus versiones, los que vienen con ellos, la biblioteca
  estándar. Sale del manifiesto del build (`engine.manifest()`), así que no
  hace falta que Python esté encendido. Si Python está encendido, suma los
  paquetes que pip agregó en la sesión («Agregados en esta sesión con pip»),
  los mismos que `pip list` (`_pythonInfoAddedByPip`): se los pregunta a
  micropip solo si algo lo importó — si no, nada se instaló y no se carga
  para preguntar (`pip({ action: 'list', loaded: true })`). Escape o un clic
  afuera la cierran.
- **El tamaño del texto:** A−, el tamaño (100 %) y A+, a la derecha de las
  pestañas, y Ctrl+− / Ctrl++ / Ctrl+0 con el foco en el panel, cambian solo
  el texto de código del panel — editor, números de línea, consola, lista de
  variables, completado, ayuda y firma — de 10 a 24 px (13 px es 100 %); la
  barra y el resto de la app quedan igual, cosa que el zoom del navegador no
  permite. Son dos variables CSS (`--python-font-size`, `--python-line`) en el
  panel y en lo que flota de él; la capa de colores, las secciones y el ancho
  de un carácter se miden de nuevo (`_pythonSetTextSize`). Se recuerda en el
  navegador (`omv.python.textSize`); el 100 % no se guarda.
  Un `import` de un paquete que este Python no trae lo dice después de la
  traza, y señala la nota.
- **Ocultar el editor** (◧): la consola toma su lugar; el guion sigue ahí y
  Ejecutar lo ejecuta. Se recuerda en el navegador (`omv.python.editor`).
- **La consola debajo de la lista de variables** (el botón al lado del ◧): el
  editor queda a la izquierda con toda la altura del panel, y a su derecha la
  lista arriba y la consola abajo. Pulsado otra vez, los tres vuelven lado a
  lado. Es una disposición de lo que acompaña al editor: con el editor oculto
  la consola y la lista quedan lado a lado y el botón no se muestra; en una
  ventana angosta (sin lista) tampoco. Las dos divisiones se arrastran — la del
  editor mueve el ancho de la columna, la de la lista y la consola es
  horizontal — y sus proporciones se recuerdan aparte de las de las tres
  columnas (`omv.python.layout`, `omv.python.stack`). El DOM no cambia: el
  cuerpo pasa de `flex` a una rejilla (`.python-stacked`,
  `_pythonApplyStacked`).
- **Editor:** un `<textarea>` con números de línea. Tab y Mayús+Tab mueven la
  sangría (cuatro espacios), Enter conserva la de la línea y agrega un nivel
  después de `:`, Retroceso en la sangría borra un nivel, Ctrl+/ comenta,
  Ctrl+Espacio completa, Ctrl+S guarda. Un punto escrito después de un nombre
  (`np.`, `df["speed"].`) abre la lista sola, en el editor y en la consola, y
  la lista sigue lo que se escribe; no en un comentario, una cadena o un
  número (`dotOpensCompletion` en `src/python/console-helpers.js`). La lista
  se pide al Python vivo, así que `np.` no ofrece nada hasta que se ejecutó
  el `import`. Sobre esa lista, Tab hace lo que haría sin ella (escribe la
  única respuesta o lo que todas comparten, o deja la lista como propia) y el
  Tab siguiente toma el nombre elegido: las mismas teclas dan el mismo texto
  conteste Python rápido o no. Lo que se muestra sigue cada tecla en el
  acto, antes de que Python conteste: los nombres que el texto ya descarta
  salen de la lista (`narrowCompletion`), y una respuesta que llega
  después de ↑/↓ conserva el nombre elegido. Enter sobre un nombre ya completo (`np.pi`,
  con `np.piecewise` debajo) cierra la lista y es un Enter. Cada cambio que hace el panel pasa por
  el "insertar texto" del navegador, así que Ctrl+Z lo deshace.
- **Pestañas:** el editor tiene varios guiones abiertos, uno por pestaña, en
  una fila sobre los números de línea (con el aspecto de las pestañas de la
  barra superior, un tamaño menor). La pestaña visible es la que usan
  Ejecutar, Ejecutar selección, Guardar y los atajos del editor. Cada una es un
  `<textarea>` propio, así que conserva su texto, su cursor y su historial de
  Ctrl+Z mientras se mira otra.
  - **+** abre un guion vacío con un nombre libre (`script.py`, `script 2.py`, …).
  - **Abrir** (📂) abre el `.py` en una pestaña nueva. Si ya hay una pestaña
    con ese nombre (el navegador no dice de qué carpeta viene un archivo: el
    mismo nombre es el mismo archivo), la muestra, y si su texto es otro toma
    el del archivo — preguntando antes si tiene cambios sin guardar —, como
    una edición que Ctrl+Z deshace. La única pestaña de un editor en el que no
    se escribió nada (vacía, sin nada que guardar) toma el archivo en vez de
    quedar vacía al lado.
  - Un **punto** junto al nombre dice que la pestaña tiene cambios sin guardar:
    su texto no es el que tenía al abrirse ni al guardarse por última vez.
    Guardar (Ctrl+S) lo quita, y deshacer hasta el texto guardado también.
  - **×** (o el botón del medio del ratón, o Supr con la pestaña enfocada)
    cierra la pestaña; con cambios sin guardar pregunta antes. Cerrar la
    última deja un `script.py` vacío: el editor nunca se queda sin pestaña.
    Las flechas pasan de una pestaña a otra; Enter o Espacio la muestran.
  - Las pestañas, su texto, cuál se ve y qué no se guardó se recuerdan en el
    navegador (`omv.python.tabs`) y vuelven al abrir la página (un guion de
    más de 400 000 caracteres no se guarda: su pestaña vuelve vacía). El guion
    único del editor anterior (`omv.python.draft`) pasa a ser la primera
    pestaña, una vez.
  - Para la etapa 2 de los asistentes (`docs/ai-control-design.md`) hay una
    pequeña API interna, que todavía ningún comando usa:
    `_pythonOpenTab({ name, text, saved, activate })` abre un guion en una
    pestaña propia (un nombre tomado recibe un número; `activate: false` no
    cambia la pestaña que el usuario está viendo) y devuelve su id;
    `_pythonRunTab(id)` lo ejecuta como el botón Ejecutar, se vea o no;
    `_pythonTabs()` y `_pythonTabIsDirty(id)` dicen qué hay abierto y qué no
    se guardó; `_pythonCloseTab(id, { force })` la cierra. Así un asistente
    deja su guion al lado del del usuario, nunca encima.
  - Fuera, por ahora: renombrar una pestaña (el nombre es el del archivo o el
    libre que se le dio), reordenarlas, y que un `import` encuentre otra
    pestaña.
- **Ayuda** (`src/app/methods/python-help-methods.js`): qué es un nombre, cómo
  se llama y su documentación, pedidos al Python vivo como el autocompletado
  (`help_on` en `src/python/python-helpers.js`: busca el objeto por su nombre
  con `_resolved`, nunca ejecuta lo escrito). Varias entradas, para que nadie
  tenga que saber un atajo: el botón **? Ayuda** de la barra (el nombre bajo el
  cursor del editor o de la consola, el último que se usó), un clic derecho
  sobre un nombre (un menú propio con "Ayuda sobre np.linspace" y cortar,
  copiar, pegar, seleccionar todo; fuera de un nombre, el menú del
  navegador), Ctrl+I como en Spyder, y `np.linspace?` en la consola como en
  IPython, que escribe la ayuda en la consola. El recuadro va bajo la línea si
  cabe; si no, sobre los gráficos con su borde inferior en el del panel, para
  no tapar la barra ni el código. Sin pedirlo, al escribir `(` después de un
  nombre aparece la firma sobre la línea, con el argumento que se escribe en
  negrita (`callAt` y `activeParameter` en `console-helpers.js`); la firma de
  una función de C que Python no puede leer (`np.sin`) sale de la primera
  línea de su documentación. Mientras Python corre no se le pregunta: el
  recuadro lo dice.
- **Colores:** el editor, la línea de entrada de la consola y el código que la
  consola ejecutó se colorean (comentarios, cadenas, números, palabras clave,
  `True`/`False`/`None`, los nombres con que Python viene, el nombre que da un
  `def` o un `class`, decoradores). Lo que se colorea lo decide
  `src/python/python-highlight.js`, del texto solo: un escáner de una pasada,
  sin retroceso, que no falla con una línea a medio escribir; lo que hay entre
  las llaves de una f-string va con el color de su cadena. Los `<textarea>`
  siguen siendo `<textarea>`: los colores son una capa de `<span>` **encima**
  de cada uno (`.python-colours`, que deja pasar el puntero), y el texto propio
  del `<textarea>` se vuelve transparente mientras la capa se dibuja
  (`python-coloured`) — el cursor, la selección, deshacer y el lector de
  pantalla son los del navegador. Ningún color cambia el ancho de una letra
  (ni negrita ni cursiva), así que cada letra cae sobre la suya. El texto se
  escanea entero en cada cambio (una cadena puede abrirse muchas líneas
  arriba: 400 000 caracteres, unos 20 ms) y en la página solo están las líneas
  a la vista y un margen. Si dibujar falla, el texto vuelve a verse sin
  colores. Con colores forzados por el sistema, la capa no se muestra.
- **Ejecutar selección o línea:** las líneas que toca la selección, enteras;
  sin selección, la línea del cursor — y si abre un bloque o deja un paréntesis
  abierto, las líneas que le pertenecen — y el cursor pasa a la siguiente.
- **El valor de lo ejecutado:** Ejecutar, Ejecutar sección y Ejecutar
  selección (y la consola) muestran el valor de **cada expresión sola en su
  línea**, en el momento en que se ejecuta, entre lo que se imprime:
  `25+25+25.25*9` en la línea 1 de un guion muestra `277.25` sin `print`,
  como MATLAB. La última sentencia es la respuesta de la ejecución (Pyodide la
  devuelve, `CodeRunner`); las anteriores pasan por una transformación del
  árbol (`_show_values`, en `python-helpers.js`) que las envuelve en una
  llamada a un builtin que escribe su `repr()` (un mensaje `value` del
  worker), con la misma línea, así que una traza no cambia. No se muestran:
  una línea que termina en `;` (como en Jupyter), una cadena suelta (un
  docstring), `...`, `None`, lo que está dentro de un bloque y lo que
  matplotlib devuelve al dibujar (`plt.plot`, `plt.xlabel`, `df.plot`: la
  figura lo dice mejor; la última línea sí lo muestra, como la consola de
  Python).
- **Líneas, como en VS Code:** Alt+↑/↓ mueve la línea del cursor (o las que
  toca la selección) y Mayús+Alt+↑/↓ la copia abajo o arriba
  (`moveLinesEdit`, `copyLinesEdit`, en `console-helpers.js`); un Ctrl+Z lo
  deshace.
- **Secciones `# %%`:** una línea `# %%` (con o sin espacios, `# %% Título`
  le da un nombre) empieza una sección; lo que está arriba de la primera
  marca es otra. El editor dibuja una raya sobre cada marca y una banda detrás
  de la sección del cursor, en la capa de colores, bajo el texto; sin marcas no
  dibuja nada. **Ejecutar sección** (botón y Ctrl+Mayús+Enter) ejecuta la del
  cursor — sin marcas, el guion entero —; la consola dice cuál
  («script.py, “Filtro” (líneas 4–9)») y una traza cuenta las líneas del
  editor (`scriptSections` y `sectionAt`, en `console-helpers.js`, con
  `pieceOfScript`).
- **Consola:** lo que se imprime, el valor de la última expresión, las trazas,
  las figuras de matplotlib y los avisos de la app. En la línea de entrada, Enter ejecuta cuando lo escrito está completo
  (un bloque espera su línea vacía, como en la consola de Python), ↑ y ↓
  recorren lo ejecutado — con algo escrito en la línea, solo las entradas que
  empiezan así (`InputHistory`, en `console-helpers.js`); una línea que se
  edita empieza el recorrido de nuevo —, Escape vacía la línea, Tab completa:
  una respuesta se escribe, varias se listan.
- **Completar:** el nombre con puntos bajo el cursor (`np.linalg.no`), también
  a través de un índice escrito entero — una cadena o un entero:
  `df["velocidad"].me`, `x[0].re` —, y **la clave** de un índice que se está
  escribiendo: `df["` lista las columnas, `sig["` las señales cargadas,
  `d["` las claves de texto de un dict (`completionTarget`, en
  `console-helpers.js`, encuentra qué se pregunta; `complete`, en
  `python-helpers.js`, responde). La respuesta es el índice entero, cerrado;
  la comilla y el corchete que ya estaban no se duplican. Python busca el
  objeto por su nombre, sin ejecutar lo escrito: no completa después de una
  llamada, y solo sigue un índice en lo que `[]` es una búsqueda y nada más
  (dict — sin `__missing__` —, list, tuple, `sig`, arreglos de numpy, tablas y
  series de pandas); una clase del usuario con `__getitem__` no se llama.
- **Figuras:** un clic en una figura (o Enter, con el foco en ella) pregunta
  cómo guardarla: **PNG**, la imagen que la consola ya tiene; **SVG** o
  **PDF**, la figura dibujada de nuevo por Python (`figure_file`, en
  `python-helpers.js`; mensaje `figure-file` del worker). Para eso Python
  conserva las últimas doce figuras que entregó — una figura retiene los datos
  que dibuja —, las suelta cuando se limpia la consola, y no conserva ninguna
  después de Detener: entonces la consola dice que solo queda el PNG
  (Reiniciar limpia la consola, y con ella las figuras). Cada figura lleva una clave con una marca propia de ese Python, así
  que la clave de una figura vieja nunca es la de otra figura. Si Python está
  ocupado, el dibujo espera a que termine y la consola lo dice.
- **Variables:** nombre, tipo, tamaño y vista previa, después de cada
  ejecución. Un clic escribe el nombre en la consola. La fila de lo que se
  puede dibujar lleva un asa (⠿, dibujada por la hoja de estilos: no es parte
  del nombre) y, mientras haya alguna, la lista dice para qué es: «Arrastra
  una variable a un gráfico». La lista **nunca es más ancha que su columna**:
  es una grilla (`subgrid`), no el diseño de tabla del navegador, así que el
  tipo y el valor se acortan — y en una columna angosta el valor se va —
  antes de que una barra horizontal ocupe el lugar de la última fila; cada
  uno se dice entero bajo el puntero. **Limpiar** borra lo que
  la lista muestra y que creó el código del usuario, sin reiniciar Python
  (`clear`, en `python-helpers.js`; mensaje `clear` → `cleared` del worker):
  quedan los `import`, las funciones y lo que cargó la app — `sig`, `t`, `fs`
  y `df`, reconocidos por identidad, así que un `fs = 3` del usuario sí se
  borra.
- **Detener** mata el worker y borra las variables; la consola lo dice, y la
  ejecución siguiente arranca un Python nuevo.

Lo que cuida:

- **La página no se traba.** Lo que una ejecución imprime llega a la página una
  vez por cuadro, y cada ejecución tiene un tope de 300 000 caracteres: pasado
  ese tope el resto se descarta y la consola lo dice. Un `while True: print()`
  deja el botón Detener al alcance.
- **Las teclas son de Python.** Lo que se teclea en el panel no llega a los
  atajos de la app.
- **Un despliegue nuevo no recarga la página** mientras Python está encendido
  o el panel abierto (`_pythonIsBusy`, en `_versionCheckBusy`).
- **Cuando no hay Python**, la consola dice por qué, en el idioma de la app.

## 7. Cargar señales

El botón **Señales…** del panel abre un cuadro con las columnas del archivo
activo (o de otro, si hay varios abiertos): todas, ninguna o algunas, con
filtro. Lo que no se puede cargar aparece apagado y dice por qué (texto, una
variable con longitud propia, una que no se puede leer del archivo). Debajo,
la forma, y una línea con lo que va a ocupar en Python.

| Forma | Lo que deja en la consola |
|---|---|
| **numpy** | `sig["nombre"]` por cada señal, `t` en segundos y `fs` en Hz |
| **pandas** | `df["nombre"]`, con el tiempo como índice (con el nombre que tiene en la app) |

Las dos formas dejan también `np` (y la de pandas, `pd`) si el usuario no tiene
ya algo con ese nombre: el código escrito para los datos los usa sin importarlos
(el asistente lo hacía y fallaba con `NameError`).

Lo que se decidió, y por qué:

- **Los nombres son los de la app, tal cual**, entre comillas: nunca se
  renombran para hacer un identificador. Si el encabezado dice
  `velocidad del motor [rpm]`, la app la llama `velocidad del motor` y así se
  pide: `sig["velocidad del motor"]`.
- **Se carga lo que se ve**: el recorte, el desplazamiento de tiempo, la
  ganancia, el offset y el signo de cada variable. Es una **foto**: no sigue
  los cambios posteriores del archivo.
- **`sig` es de solo lectura**, y sus arreglos también (y `t`). Asignar dice
  cómo seguir: `x = sig["nombre"].copy()`. Un nombre que no está propone el más
  parecido. `df` es del usuario: se puede modificar.
- **`t` son segundos**: los que muestra la app, o los que pasaron desde la
  primera fila cargada cuando la app muestra un calendario (las fechas están
  en la forma pandas, como `DatetimeIndex`). Los segundos de Unix en `float64`
  tienen una resolución de 0,2 µs, que arruina un `np.diff(t)` a frecuencias
  altas; por eso no se usan. Si el archivo no tiene tiempo, `t` son los números
  de fila y `fs` es `None`.
- **`fs`** sale del paso de tiempo cuando es uniforme (tolerancia: una
  millonésima del paso, más el ruido de coma flotante); si no lo es, `fs` es
  `None` y la consola dice entre qué valores varía el paso.
- **Un archivo a la vez por forma**: cargar otro reemplaza `sig`, `t` y `fs`, o
  `df`. Las variables del usuario quedan. La consola dice de qué archivo es lo
  que cargó, y avisa cuando la otra forma todavía tiene otro archivo.
- **El cuadro recuerda** la forma (en el navegador) y las señales elegidas de
  cada archivo (mientras dure la sesión). Responde al punto abierto de la
  sección 5 de las notas.
- **Arrastrar una señal** de la lista de variables al editor o a la consola
  escribe `sig["nombre exacto"]`, o `df["nombre exacto"]` después de una carga
  en la forma pandas.
- **No toca el espacio de variables hasta el final**: si la carga falla o se
  cancela, Python queda como estaba.

Cómo viaja:

- `PlotManager._seenColumns(fileId, nombres, { signal })` entrega las columnas
  por trozos, ya transformadas. En memoria usa el camino de los gráficos
  (`_getTransformedTimeData`, `_getTransformedVariableData`); en **modo de
  ahorro** lee el archivo (`streamColumns`) y pasa cada trozo por la
  transformación que usan los análisis lazy
  (`_transformFetchedPhaseTrajectory`). Nunca lee el resumen.
- `engine.load(spec, trozos)` manda cada trozo al worker (transferido, sin
  copia en la página) y espera su respuesta antes de leer el siguiente: la
  página nunca tiene más de un trozo esperando. En Python los trozos se juntan
  columna por columna (`Load`, en `python-helpers.js`).
- **Progreso y cancelar**: el estado del panel cuenta las filas (o el
  porcentaje, cuando se conoce el total), y **Detener** cancela la carga sin
  detener Python. Pulsado otra vez, detiene Python.
- **El límite**: Python guarda en memoria lo que recibe, así que una carga
  lleva como mucho 50 millones de números (filas × (señales + el tiempo)): 400
  MB. El cuadro lo dice y apaga Cargar cuando las filas se conocen; cuando no
  (un archivo lazy con recorte) avisa, y la carga se detiene al pasarlo, con un
  mensaje y sin tocar las variables. Está anotado como límite declarado en
  [any-size-files.md](any-size-files.md).

De paso se corrigió algo del modo de ahorro: el tiempo "transcurrido" de un
archivo lazy con fechas contaba desde la primera fila de la **muestra** del
resumen, no desde la primera del archivo, así que empezaba en un valor
negativo y distinto del que da el mismo archivo en memoria. Ahora cuenta desde
el primer instante del archivo (`duckdb-source.js`).

## 8. De Python a los gráficos

En la lista de variables, lo que puede ser una señal se **arrastra a un
gráfico**: un arreglo de numpy de una dimensión (o de forma `(N, 1)`), una
Serie de pandas, una columna de un DataFrame o una señal de `sig`. Un
DataFrame y `sig` se **despliegan** con su flecha, una fila por columna. Un
clic sigue escribiendo el nombre en la consola (`df["columna"]` para una
columna).

**El eje es del gráfico, no de la variable** (sección 6 de las notas). Al
soltar:

| Lo que se arrastra | Su eje X |
|---|---|
| Un arreglo de numpy | El cuadro **"Eje X para «y»"**, cada vez: los arreglos del mismo largo, **el tiempo de cada archivo abierto que tiene esas filas** y "índice (0, 1, 2…)". Viene elegido el `t` que cargó la app, si tiene ese largo; si no, el tiempo de un archivo con exactamente esas filas; si no, el índice. La app no le asigna tiempo a un arreglo por tener el largo correcto: lo propone, y se elige |
| Una señal de `sig` | El tiempo que la app cargó con ella. Sin preguntar |
| Una columna de un DataFrame, una Serie | Su índice. Fechas, o el índice que puso la app al cargar (se reconoce por su nombre, que pandas conserva al cortar, filtrar o suavizar): sin preguntar. Otro índice numérico: el mismo cuadro, con el índice elegido. Un índice de texto se rechaza, con una explicación |

La clase del eje sale de **lo que el eje es**, sin preguntar:

- el `t` que cargó la app (por identidad, se llame como se llame) → el tiempo
  del archivo, de su misma clase; en un archivo con fechas el gráfico muestra
  las fechas, aunque `t` cuente segundos;
- el tiempo de un archivo abierto → el tiempo de ese archivo, de su misma
  clase (segundos, calendario o índice de fila);
- fechas → calendario;
- "índice" → índice de fila;
- cualquier otro arreglo → **un eje propio**, rotulado con el nombre de la
  variable (`f`, `tsim`), que se dibuja como el eje de retardo de la
  correlación cruzada (`metadata.independentAxis`): su panel no ata su X a los
  paneles de tiempo. La casilla **"es tiempo en segundos"** del cuadro lo
  vuelve tiempo. Solo está disponible para un arreglo propio.

Lo que no es una señal lo dice al soltarlo, en la consola: un complejo (y
sugiere módulo y fase), una matriz, texto, fechas como señal, un eje que
retrocede o con huecos, una variable vacía.

**Dónde vive.** Cada eje tiene un conjunto que la app crea, **"Python · f"**:
una entrada de archivo como la de un conjunto generado, en memoria, con su
distintivo "Python". Las variables que comparten eje comparten conjunto; el
mismo arrastre otra vez no agrega nada. Se puede usar como cualquier archivo:
análisis, herramientas de datos, transformación, guardar como CSV, cerrar.

```js
entry.python = { key, axis, seconds, variables: [{ name, source }], stale, staleWhy, signature, label }
// axis:   { kind: 'loaded' } | { kind: 'variable', name } | { kind: 'rows' } | { kind: 'index', of }
//         | { kind: 'file', fileId, fileName }
// source: { name, column? }     cómo se le vuelve a pedir a Python
```

**El tiempo de un archivo como eje** (`{ kind: 'file' }`). Para dibujar `y`
sobre el tiempo de `motor.csv` no hace falta cargar ese tiempo en Python: la
app lo lee ella misma del archivo y a Python le pide solo las variables
(`fetch` con `{ kind: 'rows', rows: N }`, que rechaza la que no tenga N
valores).

- **Qué se ofrece.** Los archivos abiertos (no los conjuntos de Python) cuyas
  filas, *como se ven ahora*, son las de la variable. De un archivo lazy con
  recorte las filas no se saben sin leerlo: se ofrece mientras pueda alcanzar,
  no viene elegido, y el cuadro dice que se cuentan al dibujar. El archivo
  cuyo tiempo ya está en la lista como el `t` cargado no aparece dos veces.
- **Qué se lee.** `_pythonFileTime` recorre `_seenColumns` sin columnas: el
  tiempo como se ve — recorte, desplazamiento, escala — y **todas las filas**,
  en memoria o lazy; el mismo código en los dos modos, así que el eje es el
  mismo bit a bit. Mientras lee, el estado dice "Leyendo el tiempo… N %", la
  luz gira y **Detener** corta la lectura sin detener Python. Un tiempo con
  huecos o que retrocede no sirve de eje, y se dice.
- **El conjunto** se llama "Python · t (motor.csv)" (clave `file:<id>`), uno
  por archivo.
- **Desactualizado, por el eje.** El conjunto guarda la firma del tiempo del
  archivo (`_pythonTimeSignature`: sus datos, sus filas, su clase, y de la
  transformación lo que mueve el tiempo — no la ganancia ni el offset). Si
  cambia, el conjunto se marca desactualizado (`staleWhy: 'axis'`) y, como
  Python no tiene nada que volver a cargar, el aviso ofrece **Actualizar
  gráficos**. Si con el cambio el archivo tiene otras filas que la variable,
  el conjunto queda como estaba y la consola da los dos números. Si el archivo
  se cerró, también, y se dice.

**Son fotos** (sección 7 de las notas):

- Una línea de la consola no cambia los gráficos. Toman los valores de nuevo
  al **ejecutar el guion** (Ejecutar), con **Actualizar gráficos** (en la
  cabecera de la lista de variables), con **Recargar** sobre el conjunto, o al
  arrastrar otra vez. Si nada cambió, nada se redibuja.
- Al actualizar, lo que ya no se puede pedir (una variable borrada, otro
  largo) sale del conjunto y se dice; si no queda nada que pedir — el eje ya
  no está, Python se reinició — **el conjunto queda como estaba** y se dice.
- **Desactualizado.** Si el archivo del que se cargaron las señales cambia
  después (un recorte, un desplazamiento, la ganancia, un signo, una recarga),
  nada se recalcula solo: los conjuntos de Python se marcan
  "desactualizado" y el panel ofrece **Volver a cargar y ejecutar**, que carga
  de nuevo las mismas señales como se ven ahora, ejecuta el guion y actualiza
  los gráficos.
- **Vistas y proyectos** guardan el **guion** del editor — el de la pestaña
  visible —, nunca los valores: los conjuntos de Python y sus trazas no
  entran. Al abrir la vista el guion vuelve al editor, en una pestaña propia
  (las abiertas quedan como estaban; si ya hay una con ese nombre y ese
  texto, se muestra esa), y **no se ejecuta**.

Cómo viaja: `engine.fetch({ axis, items, maxValues })` pide el eje y las
variables a Python (`fetch`, en `python-helpers.js`), que los entrega como
`float64` — las fechas, en milisegundos desde 1970, como guarda la app un
calendario — y vuelven transferidos, sin copia en la página. Python hace una
cosa a la vez: mientras ejecuta o carga, soltar una variable dice que está
ocupado.

Límites, dichos:

- Un arrastre lleva como mucho 100 millones de números
  (filas × (variables del conjunto + el eje)), 800 MB: el doble que una carga,
  porque acá Python no arma columnas nuevas (`PYTHON_PLOT_MAX_VALUES`). Más allá no se dibuja, y la
  consola lo dice. Vale igual cuando el eje es el tiempo de un archivo: la
  lectura se detiene al pasar el límite.
- **Mezclar clases.** Un índice de fila sobre un panel de tiempo se rechaza
  como la app rechaza hoy esa mezcla, con su explicación (el conjunto queda
  para otro panel). Un eje propio **no** se rechaza sobre un panel de tiempo:
  la clase estricta "otro eje" quedó para después (sección 5).
- El teléfono no tiene panel de Python.

## 9. `pip install`

**[acordado]** con el dueño (diciembre de 2026): sí, con aviso. En la consola,
`pip install nombre` instala un paquete; `pip list` muestra lo que hay.

**Qué se puede instalar**

- Un paquete **escrito solo en Python** (python-control, lmfit…): micropip lo
  busca en el índice de paquetes de Python (`pypi.org`) y baja su wheel
  (`files.pythonhosted.org`).
- Un paquete **que Pyodide compila** (scikit-learn, sympy, statsmodels… los del
  catálogo): se baja de la carpeta que Pyodide publica
  (`cdn.jsdelivr.net/pyodide/v<versión>/full/`), y el cargador de Pyodide lo
  verifica contra el SHA-256 del catálogo. Lo que necesita y la app ya trae
  (numpy, scipy) sale de la app.
- Un paquete con partes compiladas que nadie compiló para el navegador **no se
  puede**, y la consola lo dice con esas palabras.

**Cómo está hecho**

- `pipCommand()` (`console-helpers.js`) reconoce la línea — también `%pip`,
  `!pip` y `pip3` — antes de que llegue a Python. Solo acepta nombres, con
  extras y versión (`pandas>=2`); ni opciones (`-U`), ni archivos, ni
  direcciones. `pip = 3` o `pip + 1` siguen siendo Python. Solo en la consola:
  en un guion, `pip install` es un error de sintaxis, como en Python.
- El mensaje `pip` del worker → `pip()` de `python-runtime.js`: en una
  instalación, **antes de importar micropip** agrega al archivo de bloqueo que
  Pyodide tiene en memoria las entradas del catálogo, cada una con la dirección
  completa de su archivo (`catalogueEntries`); micropip lee ese bloqueo una
  sola vez, al importarse. Después carga micropip (de la app) y llama a `pip`
  de `python-helpers.js`, que instala con `micropip.install(..., verbose=True)`
  — lo que micropip imprime es la salida de la ejecución, como la de pip — y
  responde qué instaló o por qué no (`no-wheel`, `not-found`, `network`,
  `failed`).
- **`micropip` en el código** (un guion, el asistente): `execute()` de
  `python-runtime.js` agrega las mismas entradas del catálogo antes de correr
  un código que nombra `micropip`, así `await micropip.install("statsmodels")`
  encuentra los paquetes que Pyodide compila como `pip install`. Sin eso,
  micropip los buscaba solo en el índice («Can't find a pure Python 3 wheel»).
- **Un `import` nunca descarga nada.** El mapa de módulos a paquetes de Pyodide
  no se toca: lo del catálogo solo se baja cuando se instala.
- «No existe» y «no hay red» le llegan a micropip como el mismo error: el
  runtime le pregunta al índice por un paquete que existe siempre para
  distinguirlos. Un paquete del catálogo que no se pudo bajar no levanta una
  excepción en Pyodide: se comprueba que lo pedido haya quedado instalado.
- La instalación es una ejecución más: espera su turno, se ve en el estado, y
  **Detener** la corta (y con ella Python).

**Lo que cuida**

- **Nada sale sin un sí.** El primer `pip install` muestra un aviso que nombra
  los tres servidores y dice qué se les manda — el nombre de los paquetes; ni
  datos ni código — y que un paquete es código de otros que corre como el del
  usuario. Cancelar no descarga nada y el aviso vuelve la vez siguiente; el sí
  se recuerda en el navegador (`omv.python.pip.ok`).
- El aviso es del comando de la app. El código Python (`pyodide.http`, o
  `micropip` a mano) llega a los mismos índices de paquetes, y a ningún otro
  sitio salvo que el usuario lo permita (sección 9 bis).
- **Dura hasta que Python se reinicia** (Reiniciar, Detener, recargar la
  página). No se guarda en una vista ni en un proyecto: un guion que necesita un
  paquete lo dice con un `ModuleNotFoundError`, y la consola sugiere el
  `pip install`.
- `pip list` separa lo que trae la app de lo que trajo pip; lo que la app
  trae nunca figura como «instalado con pip», aunque lo haya cargado pip (un
  paquete que necesita matplotlib). La nota del estado (lo que incluye este
  Python) muestra también lo que trajo pip, hasta que Python se reinicia.

**Limitaciones conocidas**

- **Escritorio:** la app no deja salir ningún pedido
  (`docs/desktop-security.md`), así que `pip install` responde que ahí no se
  puede, sin intentarlo. `pip list` funciona. Cambiar eso es abrir la política
  de red de la versión de escritorio: decisión del dueño, no tomada.
- La descarga desde la carpeta real de Pyodide (jsdelivr) no se pudo probar en
  el entorno donde se escribió esto, que no llega a ese servidor: se probó con
  esa misma carpeta servida en su lugar, y con el índice de Python real.
- No hay `pip uninstall` ni opciones de pip; no se instala desde un archivo
  ni desde una dirección.

## 9 bis. Python sin internet (la web)

La app promete que los datos del usuario no salen por la web, y Python es el
único lugar donde corre código que la app no escribió sobre esos datos: el
que pega el usuario, o el que manda un asistente de IA con `run_python`
(`docs/ai-control-design.md`, 10.4). Un worker puede pedir cualquier dirección,
así que en la web Python corre **encerrado** salvo que el usuario lo permita
(`src/python/python-network-lock.js`):

- **La regla es una Content-Security-Policy.** GitHub Pages no manda los
  encabezados que la app elige, y una política en la página ataría a toda la
  app (sus proveedores de IA, sus mapas…). Así que la política va en un
  `iframe` oculto propio (`srcdoc`, mismo origen) y el worker arranca ahí desde
  una dirección `blob:`: un worker así toma la política del documento que lo
  arranca. El arranque importa después el script real del worker ('self').
- **Qué deja:** la propia app (`'self'`), `blob:` y `data:`, y las carpetas de
  los índices de paquetes de `pip install` (`PYTHON_PACKAGE_SOURCES`:
  `pypi.org/simple/`, `pypi.org/pypi/`, `files.pythonhosted.org/packages/` y
  `cdn.jsdelivr.net/pyodide/`), por carpeta y nunca un servidor entero. Son
  índices públicos que no le muestran a nadie lo que se les pidió. Todo lo
  demás — `fetch`, `XMLHttpRequest`, WebSocket, EventSource, `import()` de un
  script, una fuente, una imagen — lo frena el navegador antes de salir.
- **El mensaje:** `fetch`, `XMLHttpRequest`, WebSocket y EventSource van
  envueltos para que una dirección rechazada falle diciendo por qué y dónde se
  permite (`pythonInternetRefused`), en vez del «Failed to fetch» del
  navegador. La política, no los envoltorios, es el cierre.
- **Se comprueba:** al arrancar, el worker pide una dirección que la política
  rechaza y mira si el navegador lo avisa (`securitypolicyviolation`). Lo dice
  en `engine.network` (`{ locked, enforced }`); si el navegador no la aplica,
  la nota de Python lo dice («no aplica el cierre completo»).
- **La casilla:** en la nota del estado de Python (un clic en el estado),
  «Permitir que Python se conecte a internet», apagada por defecto, guardada en
  el navegador (`omv.python.internet`). Cambiarla con Python andando pregunta
  y lo reinicia (se pierden las variables). Ningún comando de un asistente de
  IA la cambia; `get_state` dice `python.internet`.
- **Escritorio:** no hace falta ni se ofrece: el proceso principal ya rechaza
  todo pedido que no sea a la app (`docs/desktop-security.md`).
- El worker habla con la página por un `MessageChannel` creado en la página,
  así que lo que manda llega hecho de los `Array` y arreglos tipados de la
  página, como desde cualquier worker.

## 10. Pruebas

La Ayuda: `npm run test:manual` (el tema tiene su figura y su pie en cada
idioma) y `npm run test:help-layout` (todos los temas, en su orden). La
figura se vuelve a tomar con `npm run manual:figures -- --only python-panel`
(necesita `public/pyodide/`).


- `npm run test:fetch-pyodide` — el paso de build contra un servidor local: qué
  se incluye (micropip también, aparte de las bibliotecas), el hash, el
  manifiesto, el catálogo y las entradas que se le dan a Pyodide, el paquete de
  un módulo que falta, qué pasa cuando falla, y que cada build que distribuye
  la app esté cableado.
- `npm run test:python-engine` — el motor con el intérprete real, en Node:
  valores, espacio de variables, salida, trazas (también la de un trozo de un
  texto más largo), la lista de variables, completar (también claves, y a través de un índice, sin ejecutar código del usuario), cola, Detener, limpiar
  las variables (lo que cargó la app queda) y cada manera de no tener Python.
- `npm run test:python-highlight` — los colores, del texto solo: cada clase,
  las cadenas (prefijos, escapes, tres comillas, una a medio escribir), las
  piezas de una parte del texto y del código que ejecutó la consola, y que un
  texto largo — o uno hecho para ser lento — cuesta lo que cuesta su largo.
- `npm run test:python-console` — lo que el panel decide a partir del texto:
  si la entrada está completa, el nombre bajo el cursor (y la clave de un
  índice, y un nombre después de un índice), Tab, Enter, Retroceso
  y Ctrl+/ sobre la sangría, qué líneas ejecuta "la línea", el historial
  (también por cómo empieza la línea), el tope de salida y qué pide una línea
  que empieza con `pip` (y cuáles siguen siendo Python).
- `npm run e2e:python-engine` — en un navegador, con todo otro servidor
  inalcanzable: nada se pide al abrir; numpy solo trae numpy; pandas, scipy y
  matplotlib dan resultados correctos; Detener corta un bucle que no termina y
  la página sigue respondiendo; un build sin la carpeta lo dice.

- `npm run e2e:python-panel` — el panel en un navegador: abrirlo achica los
  gráficos y arranca Python; el editor sangra como Python; Ctrl+Enter ejecuta
  y se ven la salida, la figura y las variables; Mayús+Enter ejecuta la línea y
  la traza cuenta las líneas del editor; la consola (bloques, historial — entero
  y por prefijo —, Escape, completar con un arreglo de numpy); el botón de la
  barra superior; la nota de lo que trae este Python y el aviso de un paquete
  que no trae; Limpiar; ocultar y mostrar el editor; la consola debajo de la
  lista de variables (dónde queda cada parte, las dos divisiones arrastradas,
  con el editor oculto, y de vuelta a las tres columnas); un bucle que imprime sin fin no traba la
  página, se corta y se detiene; cerrar conserva Python y el guion; tamaños;
  los cinco idiomas; el teléfono no lo tiene; un build sin Python lo dice.
  También: la luz del estado gira mientras Python trabaja y solo entonces; el
  asa y el aviso de las variables que se arrastran; la lista de variables no
  se desplaza de costado a ningún ancho y su última fila se ve entera;
  Reiniciar limpia la consola; minimizar (la barra sola, los gráficos toman
  el lugar, Ejecutar desde la barra, el punto de «hay algo nuevo» y el de
  error, volver, pasar a toda la ventana, reabrir); y la barra contiene sus
  botones en cada idioma a cinco anchos.

- `npm run e2e:python-pip` — `pip install` en un navegador que no llega a
  ningún servidor, con los tres sustituidos: nada se pide antes del sí
  (Cancelar, Escape), el aviso nombra los tres servidores y el sí se recuerda;
  un paquete del índice y uno «compilado por Pyodide» (con su hash, y numpy
  tomado de la app) se instalan y se importan; `pip list` y la nota del
  estado (lo agregado, y nada después de reiniciar); partes compiladas,
  nombre que no existe y servidor que no contesta dicen cada uno lo suyo;
  Detener corta una descarga; tras reiniciar no queda nada instalado; la app
  de escritorio dice que ahí no se puede y no pide nada; el aviso en español;
  y que en total solo se les pidió algo a esos tres servidores.

- `npm run e2e:python-network` — Python sin internet: el código que manda un
  asistente con `run_python` no llega a ningún sitio por ninguna de las vías
  de un worker (fetch, XHR, WebSocket, EventSource, `import()`, fuentes), el
  navegador las rechaza por la política y numpy sigue cargando de la app; la
  casilla de la nota (apagada; No no cambia nada; Sí reinicia Python, que
  entonces llega); se recuerda al recargar; apagarla con Python detenido no
  pregunta; la app de escritorio no la tiene. `npm run test:python-network-lock`
  comprueba la política y las direcciones que deja pasar.

- `npm run e2e:python-editor` — lo que el panel hace con el código, en un
  navegador: los colores (cada letra de la capa sobre la suya, también después
  de desplazar hacia abajo y hacia el costado; solo las líneas a la vista en
  la página; el tema; que escribir en un guion de 3 000 líneas no traba),
  completar claves (`df["`, `sig["`, un dict, un nombre después de un índice,
  sin duplicar el cierre), las figuras (PNG, SVG y PDF desde un clic o desde
  el teclado; las últimas doce; ninguna de un Python detenido; Reiniciar las
  quita de la consola) y las pestañas (una nueva con nombre libre; ejecutar
  cada una con Ejecutar, Ctrl+Enter y Mayús+Enter; texto, cursor y Ctrl+Z
  propios; Guardar quita el punto, y deshacer hasta lo guardado también;
  `_pythonRunTab` y `_pythonOpenTab` sin cambiar la pestaña visible; cerrar
  sin y con cambios sin guardar, Cancelar y confirmar; la última deja un
  `script.py` vacío; abrir un archivo en la pestaña vacía, en una nueva, uno
  ya abierto, reemplazarlo con y sin cambios sin guardar; recargar la página;
  el borrador del editor anterior), el valor de cada expresión sola en su
  línea al ejecutar (también la línea 1, no lo de matplotlib ni lo que cierra
  un `;`), mover y copiar líneas con Alt+↑/↓ y Mayús+Alt+↑/↓ y
  las secciones `# %%` (las rayas y la banda en su lugar, la banda que sigue
  al cursor, Ejecutar sección por botón y por teclado, la sección sin marca de
  arriba, la línea de una traza, un guion sin marcas) y el tamaño del texto
  (A− y A+, Ctrl+− / Ctrl++ / Ctrl+0 en el panel, los límites, la barra que
  no cambia, los colores sobre sus letras, lo que se recuerda).

- `npm run e2e:python-plot` — de Python a los gráficos, en un navegador: qué
  se arrastra y qué se despliega; el cuadro del eje y lo que trae elegido; un
  conjunto por eje, con su clase (el tiempo del archivo, un eje propio,
  segundos, índice, calendario); lo que no es una señal y por qué; que son
  fotos (la consola no cambia nada; Actualizar, Ejecutar y Recargar sí);
  desactualizado y "Volver a cargar y ejecutar"; pandas y fechas; que una
  vista guarda el guion y no los valores; sin ningún archivo abierto (con el
  panel abierto la pantalla de inicio deja a la vista los gráficos, donde se
  sueltan las variables, `_syncStartScreen`; cerrado y sin archivos, vuelve); y el
  tiempo de un archivo abierto como eje: qué ofrece el cuadro y qué trae
  elegido, que nada del archivo entra en Python, el aviso con "Actualizar
  gráficos" tras un desplazamiento (y ninguno tras una ganancia), la lectura
  con su porcentaje y Detener, un recorte que deja otras filas, el archivo
  cerrado, un calendario, y el mismo CSV de 150 000 filas en memoria y en
  modo de ahorro — entero, y recortado y desplazado — con el mismo eje bit a
  bit.

- `npm run test:lazy-python-load` — `_seenColumns` sobre el mismo CSV cargado
  lazy en un DuckDB-WASM real y en memoria: el tiempo y cada columna, bit a
  bit, con todas las transformaciones, tres tamaños de trozo, un calendario
  (también mostrado como transcurrido), un eje generado, sin columnas, y
  cancelar. Y `_pythonFileTime`, el tiempo solo como eje X de una variable de
  Python: lazy y en memoria bit a bit (entero, recortado y desplazado,
  recortado a nada, un calendario), el avance, el límite de filas, un tiempo
  que no sirve de eje y cancelar.
- `npm run e2e:python-load` — en un navegador: el cuadro (qué ofrece, qué
  recuerda, el límite), las dos formas, `sig` de solo lectura, lo que se ve
  con recorte y ganancia, un calendario, un paso no uniforme, y el mismo CSV
  de 420 000 filas en memoria y en modo de ahorro: Python recibe los mismos
  bytes. Cancelar a mitad de una carga deja Python y sus variables.

Lo que **no** está probado: la app de escritorio empaquetada corriendo Python
(se comprobó la app compilada servida con los tipos MIME del escritorio, no
Electron) y Safari.
