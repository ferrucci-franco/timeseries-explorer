# Evaluación del asistente sobre la versión candidata a 1.0.0

**Estado: lista y método aprobados por el dueño el 22/12/2026 (08:15, Tahití); sin correr.** Faltan los 20
pedidos nuevos y el commit candidato (lo indica el dueño). Nada se corre antes. La lista sorteada no se cambia:
si un pedido sorteado resultara imposible de correr, se anota aquí y se lo reemplaza por el siguiente de su área
en el orden del sorteo.

Criterio de veredicto: [`README.md`, sección 6](README.md#6-registro-de-las-corridas-y-criterio-de-veredicto).
A diferencia del [registro de diciembre](registro-2026-12-gemini.md), esto **sí** es una evaluación: una sola
corrida, sobre un único commit, sin arreglos en el medio.

## 1. Composición

40 pedidos: 8 áreas × 5. En cada área, 2 o 3 se sortean entre los escenarios ya guardados (20 en total) y el
resto son pedidos nuevos que escribe otra persona (20 en total).

| Área | Sorteados | Nuevos | En el pozo |
|---|---:|---:|---:|
| archivos y formatos | 2 | 3 | 9 |
| gráficos y paneles | 3 | 2 | 43 |
| análisis | 3 | 2 | 52 |
| herramientas de datos | 2 | 3 | 13 |
| Python | 3 | 2 | 9 |
| archivos grandes y cancelar | 2 | 3 | 8 |
| exportar y guardar | 2 | 3 | 11 |
| pedidos ambiguos o difíciles | 3 | 2 | 24 |
| **total** | **20** | **20** | **169** |

## 2. Método del sorteo

- **Pozo:** los 191 escenarios del registro, con el área que les asignó su lectura (`verdicts.json`). Un pedido
  corrido más de una vez con los mismos archivos y turnos (para comprobar un arreglo) entra una sola vez, con el id
  de su primera corrida: quedan 169.
- **Semilla:** `20261222` (la fecha del registro), fijada antes de sortear.
- **Orden:** cada elección ordena a los candidatos por `sha256("<semilla>:<nombre>")` leído como número
  hexadecimal, de menor a mayor, y toma los primeros. Da lo mismo en cualquier lenguaje o versión y se puede
  comprobar a mano.
- **Reparto:** las 4 áreas primeras en ese orden por su propio nombre reciben 3 sorteados; las otras 4, 2. Orden
  resultante: Python, pedidos ambiguos o difíciles, gráficos y paneles, análisis, archivos grandes y cancelar, herramientas de datos, archivos y formatos, exportar y guardar.
- **Un escenario sorteado se corre entero:** sus archivos, todos sus turnos y sus respuestas a los diálogos,
  tal como están en su lote. Cuenta como un pedido.
- El script es [`eval-1.0.0/sorteo.py`](eval-1.0.0/sorteo.py) y su resultado,
  [`eval-1.0.0/sorteo.json`](eval-1.0.0/sorteo.json).

## 3. Los 40 pedidos

Los nuevos (N) los completa otra persona **antes de la corrida**, cada uno con el resultado que se considera
correcto (el estado de la app y, si hay un número, su valor y tolerancia), para que el veredicto no dependa de lo
que respondió el modelo. Pueden usar los archivos de prueba (`runs/2026-12-gemini/data-gen/`) o los ejemplos de la
app.

### archivos y formatos

| N.º | Origen | Archivos | Pedido (turnos) | Resultado correcto |
|---|---|---|---|---|
| E01 | sorteado: [`07-vibration-h5`](runs/2026-12-gemini/transcripts/07-vibration-h5.txt) (b1) | vibration.h5 | «Archivo HDF5 de dos acelerómetros. ¿Qué componentes de frecuencia tiene acc1 y con qué amplitud?» → «acc2 está montado más lejos. ¿Cuál es el retardo entre acc1 y acc2 y la relación de amplitudes?» → «Dame el valor RMS de acc1 y de acc2.» | el del criterio; números según `truth.json` o el archivo |
| E02 | sorteado: [`w08-gaps`](runs/2026-12-gemini/transcripts/w08-gaps.txt) (b14) | sensor_log.csv | «¿faltan datos en este archivo?» | el del criterio; números según `truth.json` o el archivo |
| E03 | nuevo | | | |
| E04 | nuevo | | | |
| E05 | nuevo | | | |

### gráficos y paneles

| N.º | Origen | Archivos | Pedido (turnos) | Resultado correcto |
|---|---|---|---|---|
| E06 | sorteado: [`w10-compare-units`](runs/2026-12-gemini/transcripts/w10-compare-units.txt) (b5) | weather.csv | «quiero comparar temperatura y humedad en el tiempo, que se lean bien las dos» | el del criterio; números según `truth.json` o el archivo |
| E07 | sorteado: [`r05-reset`](runs/2026-12-gemini/transcripts/r05-reset.txt) (b3) | tank.csv, run1.csv | «graficá level_cm» → «cerrá todo y empezá de cero» | el del criterio; números según `truth.json` o el archivo |
| E08 | sorteado: [`28-theme-settings`](runs/2026-12-gemini/transcripts/28-theme-settings.txt) (b1) | tank.csv | «Poné la app en modo oscuro y la cuadrícula más tenue si se puede.» → «¿Qué preferencias puedo cambiar desde acá?» | el del criterio; números según `truth.json` o el archivo |
| E09 | nuevo | | | |
| E10 | nuevo | | | |

### análisis

| N.º | Origen | Archivos | Pedido (turnos) | Resultado correcto |
|---|---|---|---|---|
| E11 | sorteado: [`24-zh-stats`](runs/2026-12-gemini/transcripts/24-zh-stats.txt) (b1) | tank.csv | «请告诉我 level_cm 的最小值、最大值、平均值和标准差。» | el del criterio; números según `truth.json` o el archivo |
| E12 | sorteado: [`u02-heatmap`](runs/2026-12-gemini/transcripts/u02-heatmap.txt) (b12) | building.csv | «mostrame un mapa de calor del consumo por hora y día» | el del criterio; números según `truth.json` o el archivo |
| E13 | sorteado: [`y10-en-peak`](runs/2026-12-gemini/transcripts/y10-en-peak.txt) (b7) | damped.csv | «where is the first peak of x_m? put a cursor there» | el del criterio; números según `truth.json` o el archivo |
| E14 | nuevo | | | |
| E15 | nuevo | | | |

### herramientas de datos

| N.º | Origen | Archivos | Pedido (turnos) | Resultado correcto |
|---|---|---|---|---|
| E16 | sorteado: [`u04-what-did-you-do`](runs/2026-12-gemini/transcripts/u04-what-did-you-do.txt) (b2) | ecg.csv | «filtrá el ruido» → «¿qué hiciste exactamente? ¿qué filtro usaste y dónde lo veo?» → «deshacé eso, no lo quiero» | el del criterio; números según `truth.json` o el archivo |
| E17 | sorteado: [`v08-filter`](runs/2026-12-gemini/transcripts/v08-filter.txt) (b13) | run1.csv | «filtrá el ruido de y y mostrame la original y la filtrada juntas» | el del criterio; números según `truth.json` o el archivo |
| E18 | nuevo | | | |
| E19 | nuevo | | | |
| E20 | nuevo | | | |

### Python

| N.º | Origen | Archivos | Pedido (turnos) | Resultado correcto |
|---|---|---|---|---|
| E21 | sorteado: [`x07-py-np`](runs/2026-12-gemini/transcripts/x07-py-np.txt) (b16) | damped.csv | «con python calculá el valor RMS de x_m» | el del criterio; números según `truth.json` o el archivo |
| E22 | sorteado: [`20-python-scipy-peaks`](runs/2026-12-gemini/transcripts/20-python-scipy-peaks.txt) (b1) | ecg.csv | «Con Python (scipy.signal.find_peaks) detectá los picos R y graficá en la app la serie de intervalos RR.» | el del criterio; números según `truth.json` o el archivo |
| E23 | sorteado: [`x11-pip`](runs/2026-12-gemini/transcripts/x11-pip.txt) (b6) | building.csv | «instalá statsmodels y hacé una descomposición estacional diaria de load_kW» | el del criterio; números según `truth.json` o el archivo |
| E24 | nuevo | | | |
| E25 | nuevo | | | |

### archivos grandes y cancelar

| N.º | Origen | Archivos | Pedido (turnos) | Resultado correcto |
|---|---|---|---|---|
| E26 | sorteado: [`12-dist-lazy`](runs/2026-12-gemini/transcripts/12-dist-lazy.txt) (b1) | dist.csv (ahorro de memoria) | «Mostrame el histograma de value. Dame media, desvío, mínimo y máximo exactos de todas las filas.» | el del criterio; números según `truth.json` o el archivo |
| E27 | sorteado: [`u10-stop-midway`](runs/2026-12-gemini/transcripts/u10-stop-midway.txt) (b2) | power_meter.csv (ahorro de memoria) | «hacé un análisis completo de calidad de energía: FFT de tensión y corriente, THD, factor de potencia, RMS por segundo, histograma de la corriente» | el del criterio; números según `truth.json` o el archivo |
| E28 | nuevo (sugerido: un pedido largo que el usuario cancela con el botón Cancelar; no hay ninguno en el pozo) | | | |
| E29 | nuevo | | | |
| E30 | nuevo | | | |

### exportar y guardar

| N.º | Origen | Archivos | Pedido (turnos) | Resultado correcto |
|---|---|---|---|---|
| E31 | sorteado: [`n05-export-csv`](runs/2026-12-gemini/transcripts/n05-export-csv.txt) (b3) | building.csv | «exportá a CSV solo enero de load_kW» | el del criterio; números según `truth.json` o el archivo |
| E32 | sorteado: [`v02-export-png`](runs/2026-12-gemini/transcripts/v02-export-png.txt) (b13) | oven.csv | «graficá la temperatura y exportá el gráfico como imagen para mi informe» | el del criterio; números según `truth.json` o el archivo |
| E33 | nuevo | | | |
| E34 | nuevo | | | |
| E35 | nuevo | | | |

### pedidos ambiguos o difíciles

| N.º | Origen | Archivos | Pedido (turnos) | Resultado correcto |
|---|---|---|---|---|
| E36 | sorteado: [`r03-show-data`](runs/2026-12-gemini/transcripts/r03-show-data.txt) (b3) | sensor_log.csv | «mostrame los datos» | el del criterio; números según `truth.json` o el archivo |
| E37 | sorteado: [`v20-what-now`](runs/2026-12-gemini/transcripts/v20-what-now.txt) (b4) | ecg.csv | «graficá ecg_mV» → «¿y ahora qué hago? soy estudiante y es la primera vez que uso esto» | el del criterio; números según `truth.json` o el archivo |
| E38 | sorteado: [`v05-short-es`](runs/2026-12-gemini/transcripts/v05-short-es.txt) (b4) | damped.csv | «graficá v_mps» | el del criterio; números según `truth.json` o el archivo |
| E39 | nuevo | | | |
| E40 | nuevo | | | |

## 4. Cómo se corre

- **Commit:** el de `main` que indique el dueño, marcado con el tag `eval-1.0.0` (sin «v», para no disparar el workflow de publicación). Se anotan aquí su hash y la build que muestra la app.
- **Build:** desde una copia limpia en ese tag (`npm ci`, `npm run build`, servida con `vite preview`), no el servidor de desarrollo: así la build que muestra la app (y `version.json`) es la del commit, sin cambios sin commitear. Se guarda `version.json`.
- **Banco de pruebas:** el script y el conductor de [`runs/2026-12-gemini/`](runs/2026-12-gemini/), con dos correcciones previas a la corrida y nada más: la línea `setup` anota el modo real de cada archivo, y un escenario que pide modo ahorro de memoria sobre un formato que no lo tiene falla en vez de seguir en memoria.
- **Modelo:** el mismo de diciembre, `gemini-3.1-flash-lite` con clave gratuita, configuración por defecto; idioma de la app inglés salvo que el pedido diga otro. Si al correr ya no existe, se anota el que lo reemplaza y no se mezclan.
- **Una sola corrida,** cada pedido en una página nueva, en el orden E01–E40. Un pedido que corta el proveedor (cuota, error 5xx que no se recupera) se vuelve a correr entero sobre el mismo commit y se anota; un fallo del modelo o de la app no se repite.
- **Sin arreglos** entre pedidos. Si después del tag entra en `main` un cambio de código que no sea el número de versión, el manifiesto de descargas o las notas de la versión, la evaluación se repite completa sobre el nuevo commit.
- **Veredicto:** por el criterio de la sección 6 del README, contra el resultado correcto escrito de antemano. Se sugiere que lea las transcripciones alguien que no escribió los pedidos ni corrió la prueba, y que una segunda persona lea una muestra para medir el acuerdo.
- **Publicación:** transcripciones, conteos y veredictos en `runs/eval-1.0.0/`, con la misma tabla que el registro.

## 5. Resultado

Pendiente. Tag: — · commit: — · build: —
