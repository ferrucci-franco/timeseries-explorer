# Python en la app — el motor, la medición y el estudio del eje

Estado: **12 de diciembre de 2026.** Es el primer código de Python en la app:
el intérprete empaquetado y un motor que ejecuta código en un worker. **No hay
interfaz todavía**: ni página, ni editor, ni consola, ni lista de variables, y
nada de esto se ve en la app.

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
| El lado de la página | `src/python/python-engine.js` |
| El Python único de la app | `app._pythonEngine()` (`src/app/methods/python-methods.js`) |

```js
const out = await app._pythonEngine().run('import numpy as np\nnp.arange(5).sum()', {
    onOutput: ({ stream, text }) => { /* 'stdout' | 'stderr' | 'package' */ },
});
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
- **matplotlib** dibuja en memoria (`Agg`); una figura sale como imagen.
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
  es para el registro, en inglés; la interfaz mostrará el suyo, traducido, a
  partir del código.

## 2. De dónde sale Python

Python es [Pyodide](https://pyodide.org): CPython compilado a WebAssembly, con
numpy, pandas, scipy y matplotlib compilados para él. Todo va **dentro de la
app**, en `pyodide/`, y se sirve desde el mismo origen: funciona sin red y no se
le pide nada a un tercero.

- El intérprete se copia del paquete npm `pyodide` (dependencia de desarrollo,
  fijada a una versión exacta).
- Los paquetes no vienen en npm: `scripts/fetch-pyodide.mjs` los baja de la
  carpeta que Pyodide publica para esa versión y **verifica cada uno contra el
  SHA-256 del archivo de bloqueo del propio paquete**. Uno que no coincide se
  rechaza.
- Se incluyen los cuatro y todo lo que necesitan (14 paquetes hoy). El archivo de
  bloqueo que se distribuye lista solo esos: así `import sklearn` da un
  `ModuleNotFoundError` de verdad y no un intento de descarga que falla.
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
| Escritorio | Sí, dentro del instalador (unos 43 MB más). La app cancela todo pedido que no sea a sí misma, así que un CDN no era una opción |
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

## 5. El recorte que se propone

Todo **[propuesto]**: el dueño dijo "dale" al primer PR (este), no a cada punto.

1. Una **página propia**, como el mapa, con editor, consola y lista de
   variables. El estado vive en la app.
2. **Entrada** como se acordó (sección 5 de las notas).
3. **Salida** por el registro de conjuntos que ya existe, agrupando por dentro
   las variables que comparten eje. El cuadro "Eje X para…" queda como se
   acordó.
4. **Fuera de la primera versión:**
   - la clase estricta "otro eje": un eje propio se dibuja como hoy el de
     retardo, con su nombre, pero sin rechazo al mezclarlo con tiempo. Es el
     recorte que deja el núcleo sin tocar;
   - guardar valores de Python: se guarda el código y se vuelve a ejecutar;
   - el teléfono, las pestañas y los `import` entre ellas, la versión portable.

**[abierto]**, del dueño:

- si Python entra en la 1.0.0 o en la 1.1.0 (el 12 de diciembre: "aún no
  cambiemos de versión");
- si se acepta dejar "otro eje" estricto para después;
- lo que queda de la sección 13 de las notas: la sesión, el teléfono, la
  confirmación antes de ejecutar código ajeno, la píldora y Cancelar, los
  archivos lazy.

## 6. Pruebas

- `npm run test:fetch-pyodide` — el paso de build contra un servidor local: qué
  se incluye, el hash, el manifiesto, qué pasa cuando falla, y que cada build
  que distribuye la app esté cableado.
- `npm run test:python-engine` — el motor con el intérprete real, en Node:
  valores, espacio de variables, salida, trazas, cola, Detener, y cada manera
  de no tener Python.
- `npm run e2e:python-engine` — en un navegador, con todo otro servidor
  inalcanzable: nada se pide al abrir; numpy solo trae numpy; pandas, scipy y
  matplotlib dan resultados correctos; Detener corta un bucle que no termina y
  la página sigue respondiendo; un build sin la carpeta lo dice.

Lo que **no** está probado: la app de escritorio empaquetada corriendo Python
(se comprobó la app compilada servida con los tipos MIME del escritorio, no
Electron) y Safari.
