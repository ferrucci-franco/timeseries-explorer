# Python en la app — versión acotada: lo conversado

Estado: **notas de una conversación con el dueño del proyecto**, 5 de diciembre
de 2026, después de la revisión
([python-scripting-review-findings.md](python-scripting-review-findings.md)).
No es una especificación y no hay código. Registra qué se acordó, qué se
descartó y por qué, y qué falta decidir, para que el trabajo no se pierda.

Donde estas notas y [python-scripting-spec.md](python-scripting-spec.md) dicen
cosas distintas, **valen estas notas**: la especificación es la visión larga
anterior y todavía no se actualizó.

Cada punto lleva una marca:

- **[acordado]** — el dueño lo dijo o lo aprobó de forma explícita.
- **[propuesto]** — se propuso y no hubo objeción, pero tampoco un sí explícito.
- **[abierto]** — sin decidir.

## 1. Por qué se acotó

La revisión encontró diez puntos que bloquean la etapa 1 tal como estaba
escrita, casi todos en el cruce con el modelo de datos de la app (el estado
"pendiente", los nombres que chocan, el recorte, los paneles que se
reconstruyen). El dueño estuvo de acuerdo en hacer **algo más acotado y
fuerte**. Su preocupación de fondo, dicha con sus palabras: no saber si algo
"fragiliza la app".

La idea inicial, en palabras del dueño: un espacio para copiar y ejecutar
código Python sobre las series temporales, "una especie de calculadora
aumentada".

## 2. Las dos escenas de uso

Las contó el dueño; son la referencia para decidir cualquier duda.

1. **Análisis de datos con pandas.** Abrir un CSV, verlo en la app, abrir un
   Python y analizarlo: medias por día, máximos y mínimos, medias e integrales,
   agregado de columnas (tanto columnas nuevas calculadas como agrupar y
   resumir).
2. **Procesamiento de señales.** Comandos de Python para filtros, correlaciones,
   etc. Ver en la consola los polos de una función de transferencia y después
   aplicar el filtro. Un medio sencillo de hacer gráficos para ver cosas
   sencillas.

En las dos, los resultados tienen que poder verse **en la app** como series
("obviamente").

## 3. Qué es

- **[acordado]** Una **consola común**: un solo Python y un solo espacio de
  variables para toda la app, como una consola de Spyder o de MATLAB. No uno por
  panel ni uno por archivo.
- **[acordado]** Tiene **consola** (con línea para probar expresiones) y **lista
  de variables**. Sin ellas no es una calculadora: no se ven resultados
  intermedios.
- **[propuesto]** Motor: Pyodide, en el navegador. Se muestra en un panel al
  lado de los gráficos, pero el estado (código, consola, variables) vive en la
  app y no en el panel, así que sobrevive a dividir, cerrar o cambiar de pestaña
  (hallazgo H1).

## 4. Editor

- **[acordado]** Entran: archivos `.py` (abrir y guardar), pestañas, ejecutar
  todo, ejecutar una línea, ejecutar hasta la línea, y autocompletado.
- **[hecho]** Pestañas (16 de diciembre de 2026): varios guiones abiertos, uno
  nuevo con **+**, Abrir en una pestaña nueva (o en la del archivo de ese
  nombre), cerrar con aviso si hay cambios sin guardar, un punto que lo dice,
  texto, cursor y deshacer propios de cada pestaña, y se recuerdan en el
  navegador. Una pestaña todavía no importa a otra (H21 sigue abierto). Ver
  [python-scripting-engine.md](python-scripting-engine.md), sección 6.
- **[propuesto]** Autocompletado: empezar por el que le pregunta al Python en
  marcha qué tiene un objeto (`df.` → métodos, `sig["` → columnas), que es
  liviano. jedi se decide con la medición.
- Motivo para aceptarlo todo: nada de esto fragiliza la app, porque vive dentro
  del panel de Python y no toca los datos. Cuesta trabajo, no riesgo. Lo que
  arrastra: cómo una pestaña importa a otra (H21) y los avisos de cambios sin
  guardar (H16).

## 5. Entrada: de la app a Python

- **[acordado]** Un **botón** que abre una lista de las columnas del archivo,
  para marcar todas, ninguna o algunas. El usuario decide qué se copia; la app
  no copia todo ni adivina leyendo el código (resuelve H3).
- **[acordado]** Al cargar se **elige la forma**:
  - **como numpy**: `sig["nombre"]` es directamente un array de numpy;
  - **como pandas**: `df["nombre"]`, con el tiempo como índice.

  `scipy.signal` no es una tercera forma: trabaja sobre arrays de numpy.
- **[acordado]** **Siempre el nombre original, entre comillas. Nunca se renombra
  nada.** No hay alias, ni nombres generados, ni tabla de correspondencias. Todo
  por `sig["..."]`, **una sola manera**: las columnas cuyo nombre ya es válido
  en Python tampoco llegan como variables sueltas. (Elimina H20.)
- **[propuesto]** En la forma numpy llegan además `t` (el tiempo en segundos) y
  `fs` (`None` si el paso no es uniforme, con aviso en la consola), porque casi
  toda función de `scipy.signal` pide `fs`.
- **[propuesto]** Arrastrar una señal del árbol al editor escribe
  `sig["nombre exacto"]` o `df["nombre exacto"]`, según la forma cargada.
- **[propuesto]** `sig` es de solo lectura: `sig["x"] = …` da un error con una
  pista. Los resultados van en variables propias.
- **[acordado]** Se carga **lo que se ve** en ese momento, con el recorte, la
  ganancia y el desplazamiento de tiempo aplicados. Es una **foto**.
- **[acordado]** **Un archivo a la vez.** Hay un solo `sig`, `t`, `fs` (o un solo
  `df`). Cargar desde otro archivo **reemplaza** lo cargado; no hay `sig2` ni
  cargas con nombre.
- **[acordado]** Como la consola es común, las variables que el usuario creó
  sobreviven al cargar otro archivo. Así **se pueden mezclar archivos a mano**
  (`xa, ta = sig["x"], t`, cargar el otro, `np.interp(t, ta, xa)`), bajo
  responsabilidad del usuario y sin maquinaria de la app para varios archivos.
- **[propuesto]** La consola dice de qué archivo es lo cargado, y avisa al cargar
  otro que las variables anteriores vienen de otro archivo. Reiniciar limpia
  todo.
- **[hecho]** El cuadro recuerda la última forma elegida (numpy o pandas), y
  las señales elegidas de cada archivo mientras dura la sesión.

Construido el 12 de diciembre de 2026 como está acá, propuestas incluidas:
[python-scripting-engine.md](python-scripting-engine.md), sección 7. Dos
precisiones que salieron al construir: en un archivo con fechas, `t` cuenta los
segundos desde la primera fila cargada (las fechas están en la forma pandas), y
una carga lleva como mucho 50 millones de números, dicho en el cuadro.

## 6. Salida: de Python a la app

- **[acordado]** Las variables de Python viven en un **espacio "Python"** propio,
  no como parte de un archivo. **Nunca dentro del CSV**: así no hay choques de
  nombres (H7), ni transformaciones aplicadas dos veces (14.1), ni el problema
  del recorte (H6).
- **[acordado]** **El eje es del gráfico, no de la variable.** Una variable de
  Python es solo sus valores. La app **no recuerda ejes**. El eje se decide al
  arrastrar la variable a un gráfico y pertenece a esa traza en ese gráfico. La
  misma variable puede estar en dos gráficos con ejes distintos.
- **[acordado]** El usuario **hace su tiempo**. La app no le asigna tiempo a un
  array por tener "el largo correcto".

### 6.1 Al arrastrar un array de numpy

- **[acordado]** Se abre un cuadro que pregunta cuál es su eje X. Muestra las
  variables del mismo largo, más "índice (0, 1, 2…)". Un clic y Aceptar. Se
  pregunta cada vez.

  ```
  Eje X para "y_sim"

    ○ t          (tiempo cargado del archivo)
    ● tsim
    ○ w
    ○ índice (0, 1, 2…)

    ☐ es tiempo en segundos

              [Cancelar]  [Aceptar]
  ```

- **[acordado]** La clase del eje se decide **por identidad**, sin preguntar ni
  suponer:
  - el `t` que cargó la app → tiempo, de la misma clase que el archivo;
  - fechas → calendario;
  - cualquier otro array numérico → **"otro eje"**, rotulado con el nombre de la
    variable (`f`, `tsim`);
  - "índice" → índice de fila.
- **[propuesto]** La casilla "es tiempo en segundos" está en ese mismo cuadro,
  desmarcada por defecto, y solo tiene efecto cuando se elige un array propio
  (una simulación con su `tsim`). Con `t`, fechas o "índice" aparece
  desactivada.
- Un array de forma `(N,)` o `(N, 1)` vale como señal; la segunda se aplana.

### 6.2 Al arrastrar una columna de un DataFrame o una Serie

- **[acordado]** El eje es su **índice**. Si el índice se reconoce como tiempo,
  no se pregunta nada:
  - índice de fechas → calendario (también lo que derive de él: la mitad de las
    filas, un filtro, medias diarias);
  - índice numérico que viene del tiempo cargado → tiempo, de la clase del
    archivo. **[propuesto]** Se reconoce porque la app le pone un nombre al
    índice al cargar, y pandas lo conserva al cortar, filtrar o suavizar.
- **[acordado]** Si el índice numérico **no se reconoce como tiempo**, aparece el
  mismo cuadro de 6.1, con el índice ya elegido y la casilla disponible.
- **[propuesto]** Un índice de texto (un `groupby` por categoría) no se puede
  dibujar como señal: se rechaza con una explicación; se ve como tabla en la
  consola.
- **[propuesto]** Un DataFrame se despliega en la lista de variables y se marca
  **por columna**, para no duplicar en la app las columnas originales sin tocar.
  La app no intenta detectar sola qué columnas cambiaron.

### 6.3 Mezclar trazas en un gráfico

- **[acordado]** Si el gráfico ya tiene una traza y la clase del eje no coincide,
  **se rechaza la traza**, como ya hace hoy la app (ver sección 10).
- **[acordado]** Se añade la clase **"otro eje"**, que no se mezcla con ninguna
  clase de tiempo. Dos trazas de "otro eje" se superponen si es el mismo eje (dos
  Bodes sobre la misma frecuencia).
- **[propuesto]** Para cambiar el eje de una traza: quitarla y volver a
  arrastrarla. El eje se ve en la leyenda o en el menú de la traza ("X: f").
- **[abierto]** Qué análisis se ofrecen sobre "otro eje". Propuesta: no los que
  necesitan tiempo (FFT, agrupar por día u hora); sí histograma, ajuste de curvas
  e integral. Alternativa para la FFT: permitirla con el rótulo genérico
  "1/unidad".

### 6.4 Casos que sirvieron para decidir

- **Bode** (`f` y `H`): `H` es complejo y no puede ser una señal; el usuario
  calcula `mag` y `fase`. Se arrastran con `f` como eje. La app ya tiene eje X
  logarítmico y trazas apiladas en el menú de vista, así que lo dibuja sin
  trabajo nuevo.
- **Medias por día**: con pandas, el índice de fechas es el eje. Es el mismo caso
  que la herramienta de remuestreo de hoy, que se dibuja encima de la señal
  original.
- **Medio DataFrame pasado a numpy** (`mitad["x"].values`): el array pierde su
  tiempo y nadie puede saber cuál era. La app no adivina: el usuario elige el eje
  al arrastrar (o lo deja como pandas y el tiempo viaja en el índice).

## 7. Cuando algo cambia

- **[acordado]** **Los resultados son fotos.** Si después se cambia el
  desplazamiento, el recorte o la ganancia, o se recarga el archivo, **nada se
  recalcula solo**.
- **[acordado]** La app marca esos resultados como "desactualizado" y ofrece
  volver a cargar y ejecutar.
- Costo aceptado: tras cambiar el desplazamiento, un resultado se ve corrido
  respecto del original hasta volver a ejecutar. Y las fórmulas de la app no
  pueden mezclar una señal del CSV con una de Python: la mezcla se hace en
  Python.

## 8. Gráficos rápidos

- **[acordado]** Como **imagen** al inicio: matplotlib estático, que incluye
  `df.plot()`.

## 9. Fuera, por ahora

- Python instalado en la computadora (concentra el riesgo de seguridad y de
  plataformas: H10, H19). Su especificación corta, en borrador desde el 19 de
  diciembre de 2026: [python-local-spec.md](python-local-spec.md).
- Resultados dentro del archivo del CSV.
- Maquinaria de la app para varios archivos (`files[...]`, selector de archivo
  principal).
- `%pip`, plotly, ventanas nativas de matplotlib.

## 10. Lo que se comprobó en el código durante la conversación

- **La app ya rechaza superponer ejes de tiempo incompatibles**, con un diálogo
  ("Incompatible time axes", textos `incompatTime*` en
  `src/i18n/translations.js`; `src/plots/plot-manager.js:4491`). Distingue fecha
  de calendario, segundos / duración (se mezclan entre sí) e índice de fila. Si
  cambiar la vista de tiempo de un archivo lo deja incompatible con las trazas
  con las que está superpuesto, **deshace el cambio**.
- **La FFT rotula según el eje** (`_fftFrequencyAxisTitle`,
  `src/plots/methods/fft-methods.js:2167-2196`): índice → "ciclos/muestra";
  fechas, duración, unidad `s` **o numérico sin unidad declarada** → "Hz" (un
  numérico sin unidad se toma como segundos, decisión de #43); numérico con otra
  unidad declarada → "1/unidad de x".
- **Un gráfico con trazas de más de un archivo dibuja cada traza con su propio
  tiempo** (`perTraceTime`, `src/plots/plot-manager.js:3791`).
- **Las fórmulas trabajan sobre los valores guardados**, con todas las filas, y
  rechazan largos distintos (`_evaluateDerivedFormula`,
  `src/app/methods/derived-methods.js:270-292`).
- **El principio de los conjuntos derivados**, escrito en la cabecera de
  `src/app/methods/derived-dataset-methods.js`: un archivo tiene exactamente un
  eje, y de eso dependen gráficos, cursores y exportaciones; un resultado que no
  puede compartirlo (un remuestreo, una correlación cruzada con eje de retardo)
  produce un archivo propio.
- El menú de vista tiene eje X logarítmico, eje Y logarítmico y apilar.

**Sin comprobar:** qué hace hoy la app con el conjunto de la correlación cruzada
(eje de retardo) si se arrastra a un gráfico de tiempo o se le pide una FFT. De
eso depende si "otro eje" es una clase nueva o la formalización de algo que ya
está a medias.

## 11. El riesgo principal para la arquitectura

El modelo "eje por traza" es lo que más toca el corazón de la app. Por dentro,
**cada archivo tiene un solo eje**, y de ese supuesto dependen cursores,
exportaciones y análisis. Un espacio "Python" con variables de largos distintos
y eje elegido por traza no encaja directamente. Se puede resolver por dentro sin
que el usuario lo vea (por ejemplo, agrupando en conjuntos internos las
variables que comparten eje), pero hay que estudiarlo en la arquitectura **antes
de prometerlo**. Es el punto donde la preocupación del dueño por la fragilidad
tiene más fundamento.

## 12. Ideas descartadas en el camino, y por qué

Para no volver a proponerlas sin un motivo nuevo.

| Idea | Por qué se descartó |
|---|---|
| Python como "segunda clase de fórmula" (ventana tipo editor de fórmulas, sin estado) | Sin memoria no hay consola ni lista de variables; no es una calculadora. |
| Un Python por panel | "Panel N", dueño de las salidas, memoria por panel (H1, H2). |
| Un espacio de variables por archivo | Impide comparar dos archivos; el dueño eligió la consola común. |
| DataFrame como única forma de entrada | Obliga a escribir `x = df["x"].values` para procesamiento de señales. |
| Nombres de Python generados a partir del nombre de la columna (`flow rate` → `flow_rate`) | Rechazado de plano: "eso nunca". Siempre el nombre original entre comillas. |
| Variables sueltas para los nombres que ya son válidos | Dos maneras de leer lo mismo; riesgo de pisar `t` o `fs`. |
| Cargas con nombre para varios archivos (`sig2`, `df2`) | No se mezclan archivos en la app; se mezcla a mano en la consola común. |
| Resultados del mismo largo dentro del archivo del CSV | Con recorte el largo no coincide (H6); choques de nombres (H7). |
| Asignar el tiempo automáticamente a un array con "el largo de la carga" | Es adivinar; el usuario hace su tiempo. |
| Un conjunto de datos por cada eje, con una columna "Eje" en la lista de variables | El eje es del gráfico, no de la variable; la app no recuerda ejes. |
| Preguntar siempre "¿tiempo en segundos u otro eje?", con nombre y unidad | Una pregunta obligada antes de ver nada; se decide por identidad. |
| Cambiar la clase del eje en un ajuste del conjunto | No hay conjunto con eje; el eje es de la traza. |

## 13. Sin conversar todavía

- Qué guarda una sesión y qué se ve al reabrirla al día siguiente (H5, H9). Con
  "la app no recuerda ejes", el eje de cada traza se guardaría con la traza.
- El teléfono (14.13).
- Qué pasa al pulsar Detener, que en el navegador borra las variables de Python
  (14.3).
- La confirmación antes de ejecutar código que vino de otra persona (H11, H12).
- Qué paquetes van incluidos además de numpy, scipy, pandas y matplotlib
  (python-control para polos y Bode, por ejemplo) (14.2).
- La píldora de cálculo y Cancelar (H13).
- Archivos lazy: cuánto se puede cargar y con qué aviso (14.8).

## 14. Siguiente paso

1. Cerrar los puntos de la sección 13 y los **[abierto]**.
2. Estudiar el punto de la sección 11 contra el código. **Hecho el 12 de
   diciembre de 2026**: [python-scripting-engine.md](python-scripting-engine.md),
   sección 4. Respondió también lo que la sección 10 dejó sin comprobar: el
   conjunto de la correlación cruzada se superpone a un gráfico de tiempo sin
   rechazo, así que "otro eje" sería una clase nueva, no la formalización de
   algo que ya está.
3. Escribir la especificación corta de esta versión. El 12 de diciembre de
   2026 el dueño cerró los dos puntos que el estudio dejó abiertos ("otro eje"
   estricto: después; los valores de Python no se guardan) y pidió construir.
   El recorte y lo hecho están en
   [python-scripting-engine.md](python-scripting-engine.md), secciones 5 y 6:
   el panel con editor, consola y variables existe, la entrada (sección 5 de
   estas notas) también, y la salida a los gráficos (secciones 6 y 7) está
   hecha como se describe en la sección 8 de ese documento.
4. Antes de construir: el PR de medición (peso de la descarga, tiempo hasta el
   primer Ejecutar y memoria, con pandas, scipy y matplotlib cargados), y decidir
   con esos números. **Hecho el 12 de diciembre de 2026**, en el mismo documento
   (sección 3), junto con el motor: Pyodide empaquetado y un worker que ejecuta
   código, todavía sin interfaz.
