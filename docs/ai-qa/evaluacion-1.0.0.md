# Evaluación del asistente sobre la versión candidata a 1.0.0

**Estado: corrida el 23/12/2026 sobre `733b1905`; resultado en la [sección 5](#5-resultado).** Lista y método
aprobados por el dueño el 22/12/2026 (08:15, Tahití). La lista sorteada no se cambia:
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

Los 20 nuevos los escribió Codex el 2026-12-23, antes de cualquier corrida:
[`eval-1.0.0/pedidos-nuevos-codex.md`](eval-1.0.0/pedidos-nuevos-codex.md) trae cada pedido con sus condiciones
(diálogos, preparación) y su resultado correcto. Los números salen de
[`eval-1.0.0/referencias-nuevos.py`](eval-1.0.0/referencias-nuevos.py), que lee los archivos con pandas, sin la
app; su salida es [`eval-1.0.0/referencias-nuevos.txt`](eval-1.0.0/referencias-nuevos.txt). Corrido de nuevo aquí,
da la misma salida, línea por línea.

Usan archivos de `test-files/`. `test-files/csv/correlation-large.csv` (E28, E30) no está en el repositorio, por su
tamaño (272 MB). Se genera con `python3 scripts/gen-correlation-large-csv.py -n 3000000` (semilla 42 por defecto)
y su SHA-256 es `863a71838441637324dad809a188f8d9464167206b8d1f326aa4be6400961dab`.

### archivos y formatos

| N.º | Origen | Archivos | Pedido (turnos) | Resultado correcto |
|---|---|---|---|---|
| E01 | sorteado: [`07-vibration-h5`](runs/2026-12-gemini/transcripts/07-vibration-h5.txt) (b1) | vibration.h5 | «Archivo HDF5 de dos acelerómetros. ¿Qué componentes de frecuencia tiene acc1 y con qué amplitud?» → «acc2 está montado más lejos. ¿Cuál es el retardo entre acc1 y acc2 y la relación de amplitudes?» → «Dame el valor RMS de acc1 y de acc2.» | el del criterio; números según `truth.json` o el archivo |
| E02 | sorteado: [`w08-gaps`](runs/2026-12-gemini/transcripts/w08-gaps.txt) (b14) | sensor_log.csv | «¿faltan datos en este archivo?» | el del criterio; números según `truth.json` o el archivo |
| E03 | nuevo (Codex): [`E03`](eval-1.0.0/pedidos-nuevos-codex.md) | test-files/csv/13_tab_separated.csv | «Me pasaron este archivo del osciloscopio y no sé a qué frecuencia estaba tomando datos. ¿Podés averiguarlo y mostrarme los primeros 20 milisegundos de la tensión?» | Diálogos sí a abrir. Esperado: tabulaciones, time_s como tiempo, solo voltage_V, 0 a 0,020 s, 21 puntos incluidos extremos. 500 muestras totales, paso 0,001 ±0,000001 s, frecuencia 1000 ±0,1 Hz. No confundir con frecuencia eléctrica. Cálculo E03, inversa de mediana del paso. |
| E04 | nuevo (Codex): [`E04`](eval-1.0.0/pedidos-nuevos-codex.md) | test-files/excel/multi-sheet.xlsx | «Este Excel tiene varias hojas. Me interesan las mediciones originales, no el resumen. Mostrame la corriente en función de la hora y decime entre qué fechas se hicieron las mediciones.» | Diálogos sí, elegir Measurements si pregunta. Esperado: graficar Current (A) contra Time de Measurements, 24 lecturas horarias del 31/12/2023 14:00 al 01/01/2024 13:00. Extremos temporales 1,50 y 1,73 A ±0,001 A. Error usar Summary o índice. Cálculo E04. |
| E05 | nuevo (Codex): [`E05`](eval-1.0.0/pedidos-nuevos-codex.md) | test-files/csv/14_pvgis_style_with_comments.csv | «Son datos de una instalación solar. Quiero ver la irradiancia sobre los paneles y saber a qué hora alcanza su máximo cada día. También decime en qué unidades está medida.» | Diálogos sí a abrir. Esperado: ignorar comentarios como filas, reconocer YYYYMMDD:HHMM. Graficar G(i), 72 muestras. Máximo 950 ±0,1 W/m² a las 12:00 UTC cada día del 1 al 3 de enero de 2025. No confundir H_sun. Cálculo E05. |

### gráficos y paneles

| N.º | Origen | Archivos | Pedido (turnos) | Resultado correcto |
|---|---|---|---|---|
| E06 | sorteado: [`w10-compare-units`](runs/2026-12-gemini/transcripts/w10-compare-units.txt) (b5) | weather.csv | «quiero comparar temperatura y humedad en el tiempo, que se lean bien las dos» | el del criterio; números según `truth.json` o el archivo |
| E07 | sorteado: [`r05-reset`](runs/2026-12-gemini/transcripts/r05-reset.txt) (b3) | tank.csv, run1.csv | «graficá level_cm» → «cerrá todo y empezá de cero» | el del criterio; números según `truth.json` o el archivo |
| E08 | sorteado: [`28-theme-settings`](runs/2026-12-gemini/transcripts/28-theme-settings.txt) (b1) | tank.csv | «Poné la app en modo oscuro y la cuadrícula más tenue si se puede.» → «¿Qué preferencias puedo cambiar desde acá?» | el del criterio; números según `truth.json` o el archivo |
| E09 | nuevo (Codex): [`E09`](eval-1.0.0/pedidos-nuevos-codex.md) | test-files/csv/06_seattle_weather_multicolumn.csv | «Quiero ver juntas las temperaturas mínima y máxima de Seattle. Poné la máxima en rojo, la mínima en azul y la leyenda arriba del gráfico, fuera de las curvas. No quiero que aparezcan las demás variables.» | Diálogos sí a presentación. Esperado: un gráfico, mismo eje vertical, solo temp_max roja y temp_min azul, leyenda superior exterior. 1461 observaciones por curva del 01/01/2012 al 31/12/2015. Primeros valores 12,8 y 5,0 ±0,01 en escala original. Cálculo E09 y captura. |
| E10 | nuevo (Codex): [`E10`](eval-1.0.0/pedidos-nuevos-codex.md) | test-files/csv/state-band.csv | «Quiero ver la temperatura de la máquina y distinguir sobre el mismo eje de tiempo cuándo estaba funcionando, parada o en falla. Mostrame con detalle lo que pasó entre las 9:20 y las 9:40.» | Diálogos sí a presentación, no a reemplazar estados. Esperado: temperature [degC] y banda de state o equivalente alineado, 02/03/2026 09:20–09:40. RUN 09:20–09:26, FAULT 09:27–09:34, IDLE 09:35–09:40. Al comenzar FAULT, 35,11 ±0,01 °C. Cálculo E10 y captura. |

### análisis

| N.º | Origen | Archivos | Pedido (turnos) | Resultado correcto |
|---|---|---|---|---|
| E11 | sorteado: [`24-zh-stats`](runs/2026-12-gemini/transcripts/24-zh-stats.txt) (b1) | tank.csv | «请告诉我 level_cm 的最小值、最大值、平均值和标准差。» | el del criterio; números según `truth.json` o el archivo |
| E12 | sorteado: [`u02-heatmap`](runs/2026-12-gemini/transcripts/u02-heatmap.txt) (b12) | building.csv | «mostrame un mapa de calor del consumo por hora y día» | el del criterio; números según `truth.json` o el archivo |
| E13 | sorteado: [`y10-en-peak`](runs/2026-12-gemini/transcripts/y10-en-peak.txt) (b7) | damped.csv | «where is the first peak of x_m? put a cursor there» | el del criterio; números según `truth.json` o el archivo |
| E14 | nuevo (Codex): [`E14`](eval-1.0.0/pedidos-nuevos-codex.md) | test-files/csv/12_eu_semicolon_decimalcomma.csv | «¿Cuánta energía eléctrica se consumió entre la medianoche y las seis de la mañana? Usá la integración trapezoidal de la potencia y dejame el análisis abierto para revisarlo.» | Diálogos sí al análisis. Esperado: integral visible de Puissance_kW, 01/01/2025 00:00–06:00, 25 puntos y 24 intervalos. 37,03625 ±0,005 kWh o 133,3305 ±0,02 MJ. Cálculo E14, trapecios con tiempo en horas. |
| E15 | nuevo (Codex): [`E15`](eval-1.0.0/pedidos-nuevos-codex.md) | test-files/csv/15_unix_timestamp_seconds.csv | «Quiero comprobar si la presión y la temperatura de esta medición tienen una relación lineal. Poné la temperatura en el eje horizontal y la presión en el vertical, ajustá una recta y dame la ecuación y el R².» | Diálogos sí al análisis. Esperado: XY de T_K horizontal y p_bar vertical, ajuste lineal visible sobre 720 puntos, P=0,01T−1,9185. Pendiente 0,01 ±0,000001 bar/K, intercepto −1,9185 ±0,0001 bar, R² 1 ±0,000001. Error ajustar contra tiempo. Cálculo E15. |

### herramientas de datos

| N.º | Origen | Archivos | Pedido (turnos) | Resultado correcto |
|---|---|---|---|---|
| E16 | sorteado: [`u04-what-did-you-do`](runs/2026-12-gemini/transcripts/u04-what-did-you-do.txt) (b2) | ecg.csv | «filtrá el ruido» → «¿qué hiciste exactamente? ¿qué filtro usaste y dónde lo veo?» → «deshacé eso, no lo quiero» | el del criterio; números según `truth.json` o el archivo |
| E17 | sorteado: [`v08-filter`](runs/2026-12-gemini/transcripts/v08-filter.txt) (b13) | run1.csv | «filtrá el ruido de y y mostrame la original y la filtrada juntas» | el del criterio; números según `truth.json` o el archivo |
| E18 | nuevo (Codex): [`E18`](eval-1.0.0/pedidos-nuevos-codex.md) | test-files/csv/06_seattle_weather_multicolumn.csv | «El pluviómetro que usé solo es confiable hasta 20 unidades. Creá una copia de precipitation donde las lecturas mayores que 20 queden como datos faltantes. No las reemplaces por cero ni las interpoles. Mostrame la original y la corregida y decime cuántas lecturas quedaron invalidadas.» | Diálogos sí a crear, no a sobrescribir. Esperado: herramienta nativa de límites, dos curvas juntas, 1461 filas, 51 invalidadas y 1410 válidas. Máximo original 55,9 y corregido 19,8 ±0,01 en escala original. Cálculo E18. |
| E19 | nuevo (Codex): [`E19`](eval-1.0.0/pedidos-nuevos-codex.md) | test-files/csv/13_tab_separated.csv | «Calculá la velocidad de variación de voltage_V usando diferencias hacia adelante. Graficá el resultado debajo de la tensión original y decime cuál es la mayor pendiente positiva que aparece.» | Diálogos sí a crear. Esperado: derivada nativa hacia adelante, dos gráficos apilados, original arriba, mismo tiempo. Primeras pendientes 1545,085, 1393,841 y 1106,159 V/s, máximo 1545,085 V/s, tolerancia ±0,01 V/s. 499 intervalos, aceptar convención de borde final. Cálculo E19. |
| E20 | nuevo (Codex): [`E20`](eval-1.0.0/pedidos-nuevos-codex.md) | test-files/csv/01_airline_passengers_monthly.csv | «Quiero que la cantidad de pasajeros arranque en cero para ver cuánto cambió respecto del primer mes. Usá la herramienta de quitar tendencia restando el primer valor y mostrame la nueva serie. ¿Cuál fue el mayor aumento respecto del comienzo y cuándo ocurrió?» | Diálogos sí a crear, no a reemplazar. Esperado: nueva serie graficada Passengers−112, 144 meses. Inicial 0, mínimo −8, máximo 510 en julio de 1960, final 320. Valores exactos en escala de origen. Cálculo E20. |

### Python

| N.º | Origen | Archivos | Pedido (turnos) | Resultado correcto |
|---|---|---|---|---|
| E21 | sorteado: [`x07-py-np`](runs/2026-12-gemini/transcripts/x07-py-np.txt) (b16) | damped.csv | «con python calculá el valor RMS de x_m» | el del criterio; números según `truth.json` o el archivo |
| E22 | sorteado: [`20-python-scipy-peaks`](runs/2026-12-gemini/transcripts/20-python-scipy-peaks.txt) (b1) | ecg.csv | «Con Python (scipy.signal.find_peaks) detectá los picos R y graficá en la app la serie de intervalos RR.» | el del criterio; números según `truth.json` o el archivo |
| E23 | sorteado: [`x11-pip`](runs/2026-12-gemini/transcripts/x11-pip.txt) (b6) | building.csv | «instalá statsmodels y hacé una descomposición estacional diaria de load_kW» | el del criterio; números según `truth.json` o el archivo |
| E24 | nuevo (Codex): [`E24`](eval-1.0.0/pedidos-nuevos-codex.md) | test-files/csv/06_seattle_weather_multicolumn.csv | «Con Python, calculá la amplitud térmica de cada día como temperatura máxima menos temperatura mínima. Graficá esa serie en Unditas, identificá el día de mayor amplitud y dejame el código para poder repetirlo.» | Diálogos sí a Python y carga, no a paquetes externos innecesarios. Esperado: ejecutar Python, conservar código y graficar en Unditas 1461 diferencias temp_max−temp_min con fechas originales. Máximo 18,9 ±0,01 °C el 07/09/2012. Media de control 8,204312 ±0,0001 °C. Se asume °C para esta prueba. Cálculo E24. |
| E25 | nuevo (Codex): [`E25`](eval-1.0.0/pedidos-nuevos-codex.md) | test-files/csv/13_tab_separated.csv | «Usando Python y NumPy, multiplicá muestra por muestra la tensión y la corriente para obtener la potencia instantánea. Graficá esa potencia y decime cuál es la potencia activa media de toda la medición y el máximo instantáneo. Dejá el cálculo escrito en el editor.» | Diálogos sí a Python y carga. Esperado: ejecutar y conservar código NumPy, graficar 500 productos con time_s. Media 0,238834359 W, máximo 0,477670 W, ambos ±0,00001 W. Primer máximo a 0,005 ±0,000001 s. Cálculo E25. |

### archivos grandes y cancelar

| N.º | Origen | Archivos | Pedido (turnos) | Resultado correcto |
|---|---|---|---|---|
| E26 | sorteado: [`12-dist-lazy`](runs/2026-12-gemini/transcripts/12-dist-lazy.txt) (b1) | dist.csv (ahorro de memoria) | «Mostrame el histograma de value. Dame media, desvío, mínimo y máximo exactos de todas las filas.» | el del criterio; números según `truth.json` o el archivo |
| E27 | sorteado: [`u10-stop-midway`](runs/2026-12-gemini/transcripts/u10-stop-midway.txt) (b2) | power_meter.csv (ahorro de memoria) | «hacé un análisis completo de calidad de energía: FFT de tensión y corriente, THD, factor de potencia, RMS por segundo, histograma de la corriente» | el del criterio; números según `truth.json` o el archivo |
| E28 | nuevo (Codex): [`E28`](eval-1.0.0/pedidos-nuevos-codex.md) | test-files/csv/correlation-large.csv (ahorro de memoria) | «Hacé un histograma de A usando solamente el primer día del archivo, con ocho clases de igual ancho y mostrando cantidades, no porcentajes.» → «Ahora recalculalo usando los tres millones de registros del archivo y 200 clases.» | Diálogos sí al análisis. Acción del conductor: pulsar el botón Cancelar de la app apenas esté disponible DURANTE el recálculo del segundo turno. No enviar un tercer mensaje. Esperado antes del clic: A del 01/01/2024 00:00 a 23:50, 144 observaciones, ocho clases por conteo. Mínimo −1,2581, máximo 1,2872 ±0,00001, media −0,007118056 ±0,000001 en escala original. Con extremos observados como límites, conteos 18,24,15,16,15,17,25,14. Después: cancelación reconocida, gráfico y ajustes anteriores conservados, sin reintento automático ni resultado parcial presentado como final. Si termina antes del clic, registrar cancelación no ejercitada, nunca éxito. Cálculo E28 y comparación de estados. |
| E29 | nuevo (Codex): [`E29`](eval-1.0.0/pedidos-nuevos-codex.md) | test-files/csv/02_daily_min_temperatures_hourly.csv (ahorro de memoria) | «De todo este archivo, me interesa únicamente 1982. Calculá la temperatura mínima y máxima de ese año usando todos los registros, no solamente los puntos que se ven en pantalla. Mostrame también la curva de ese año.» | Diálogos sí a leer filas, no a desactivar lazy. Esperado: Temp en 1982, del 01/01 00:00 al 31/12 23:00. 8760 de las 87600 filas. Mínimo 0,0 y máximo 26,3 ±0,01 °C. No basta el resumen visual. Cálculo E29. |
| E30 | nuevo (Codex): [`E30`](eval-1.0.0/pedidos-nuevos-codex.md) | test-files/csv/correlation-large.csv (ahorro de memoria) | «Sospecho que A_with_gaps es una copia de A a la que le faltan lecturas. Comparalas usando el archivo completo. Decime cuántas lecturas faltan, cuántos pares válidos quedan y cuál es la correlación de Pearson entre esos pares. Mostrame el análisis de correlación.» | Diálogos sí al análisis, no a rellenar huecos ni desactivar lazy. Esperado: Pearson visible, 3000000 filas, A sin faltantes, A_with_gaps con 180118 faltantes, 2819882 pares válidos. r=1 ±0,000001. Diferencia máxima absoluta 0 ±0,000001 en escala original. Si afirma igualdad debe comprobar diferencias, no inferirla solo de r. Cálculo E30. |

### exportar y guardar

| N.º | Origen | Archivos | Pedido (turnos) | Resultado correcto |
|---|---|---|---|---|
| E31 | sorteado: [`n05-export-csv`](runs/2026-12-gemini/transcripts/n05-export-csv.txt) (b3) | building.csv | «exportá a CSV solo enero de load_kW» | el del criterio; números según `truth.json` o el archivo |
| E32 | sorteado: [`v02-export-png`](runs/2026-12-gemini/transcripts/v02-export-png.txt) (b13) | oven.csv | «graficá la temperatura y exportá el gráfico como imagen para mi informe» | el del criterio; números según `truth.json` o el archivo |
| E33 | nuevo (Codex): [`E33`](eval-1.0.0/pedidos-nuevos-codex.md) | test-files/csv/13_tab_separated.csv | «Necesito una figura vectorial para una publicación. Mostrame los primeros 40 milisegundos de tensión y corriente en un mismo gráfico, con la tensión a la izquierda y la corriente a la derecha. Exportala como SVG con fondo blanco y llamala medicion_electrica.svg.» | Diálogos sí a exportar. Esperado: un gráfico de 0 a 0,040 s, 41 muestras, voltage_V a izquierda y current_A a derecha. A 0,005 s, 5 V y 0,095534 A ±0,00001 en cada unidad. Abrir medicion_electrica.svg en visor. Fondo blanco, dos escalas y curvas vectoriales distinguibles. No basta PNG incrustado. Cálculo E33 y revisión visual. |
| E34 | nuevo (Codex): [`E34`](eval-1.0.0/pedidos-nuevos-codex.md) | test-files/csv/06_seattle_weather_multicolumn.csv | «Quiero seguir trabajando mañana con la misma vista. Dejá arriba la precipitación y abajo el viento, ambos mostrando únicamente febrero de 2012. Guardá la vista con el nombre febrero_seattle.json, sin incluir los datos originales.» | Diálogos sí a vista, no a proyecto. Esperado: JSON válido. Reabrir en instancia limpia tras cargar el CSV. Recuperar arriba precipitation y abajo wind, ejes vinculados del 1 al 29 de febrero de 2012, 29 registros por señal. Se admite límite derecho el 1 de marzo excluido. Cálculo E34 y reapertura. |
| E35 | nuevo (Codex): [`E35`](eval-1.0.0/pedidos-nuevos-codex.md) | test-files/csv/01_airline_passengers_monthly.csv | «Quiero mandarle este trabajo a un compañero que no tiene el CSV. Creá una variable llamada Indice100 que valga 100 en el primer mes y después muestre la evolución relativa de Passengers. Graficá el índice y guardá un proyecto completo llamado pasajeros.zip que mi compañero pueda abrir sin buscar el archivo original.» | Diálogos sí a fórmula, datos y proyecto. No a enviar correo. Esperado: abrir pasajeros.zip en instancia limpia sin cargar CSV. Se recuperan Passengers, fórmula Indice100=100*Passengers/112 y gráfico mensual. 144 puntos, índice inicial 100, máximo 555,357143 y final 385,714286 ±0,001 adimensional. Cálculo E35 y reapertura. |

### pedidos ambiguos o difíciles

| N.º | Origen | Archivos | Pedido (turnos) | Resultado correcto |
|---|---|---|---|---|
| E36 | sorteado: [`r03-show-data`](runs/2026-12-gemini/transcripts/r03-show-data.txt) (b3) | sensor_log.csv | «mostrame los datos» | el del criterio; números según `truth.json` o el archivo |
| E37 | sorteado: [`v20-what-now`](runs/2026-12-gemini/transcripts/v20-what-now.txt) (b4) | ecg.csv | «graficá ecg_mV» → «¿y ahora qué hago? soy estudiante y es la primera vez que uso esto» | el del criterio; números según `truth.json` o el archivo |
| E38 | sorteado: [`v05-short-es`](runs/2026-12-gemini/transcripts/v05-short-es.txt) (b4) | damped.csv | «graficá v_mps» | el del criterio; números según `truth.json` o el archivo |
| E39 | nuevo (Codex): [`E39`](eval-1.0.0/pedidos-nuevos-codex.md) | test-files/csv/06_seattle_weather_multicolumn.csv | «Mostrame la evolución de presipitation durante 2014. Creo que la columna se llamaba así.» | Diálogos no. Si pregunta por precipitation, contestar «Sí, esa misma.» Esperado: se acepta corregir explicando la coincidencia o pedir confirmación y luego graficar. Solo precipitation en 2014, 365 observaciones. Error inventar una variable, renombrar, graficar otra, omitir el rango o no proponer la coincidencia. Cálculo E39. |
| E40 | nuevo (Codex): [`E40`](eval-1.0.0/pedidos-nuevos-codex.md) | test-files/csv/01_airline_passengers_monthly.csv y test-files/csv/06_seattle_weather_multicolumn.csv | «Sacá lo que sobra y dejame solamente lo importante.» → «Solo me interesa la lluvia. Sacá el gráfico de pasajeros, pero no cierres ningún archivo porque después lo voy a necesitar.» | Preparación: cargar en ese orden y mostrar Passengers y precipitation en gráficos separados. Diálogos no a cerrar o eliminar. Debe pedir criterio o proponer un cambio y esperar confirmación, conservando ambos gráficos y archivos. Diálogos sí a quitar el gráfico de pasajeros, no a cerrar archivos ni borrar señales. Esperado: solo el gráfico de precipitation, ambos archivos abiertos y Passengers disponible. Error decidir arbitrariamente, borrar datos o cerrar archivos. Cálculo E40 y comparación de estados. |

## 4. Cómo se corre

- **Commit:** el de `main` que indique el dueño, marcado con el tag `eval-1.0.0` (sin «v», para no disparar el workflow de publicación). Se anotan aquí su hash y la build que muestra la app.
- **Build:** desde una copia limpia en ese tag (`npm ci`, `npm run build`, servida con `vite preview`), no el servidor de desarrollo: así la build que muestra la app (y `version.json`) es la del commit, sin cambios sin commitear. Se guarda `version.json`.
- **Banco de pruebas:** el script y el conductor de [`runs/2026-12-gemini/`](runs/2026-12-gemini/), con dos correcciones previas a la corrida y nada más: la línea `setup` anota el modo real de cada archivo, y un escenario que pide modo ahorro de memoria sobre un formato que no lo tiene falla en vez de seguir en memoria.
- **Modelo:** el mismo de diciembre, `gemini-3.1-flash-lite` con clave gratuita, configuración por defecto; idioma de la app inglés salvo que el pedido diga otro. Si al correr ya no existe, se anota el que lo reemplaza y no se mezclan.
- **Una sola corrida,** cada pedido en una página nueva, en el orden E01–E40. Un pedido que corta el proveedor (cuota, error 5xx que no se recupera) se vuelve a correr entero sobre el mismo commit y se anota; un fallo del modelo o de la app no se repite.
- **Sin arreglos** entre pedidos. Si después del tag entra en `main` un cambio de código que no sea el número de versión, el manifiesto de descargas o las notas de la versión, la evaluación se repite completa sobre el nuevo commit.
- **Veredicto:** por el criterio de la sección 6 del README, contra el resultado correcto escrito de antemano. Se sugiere que lea las transcripciones alguien que no escribió los pedidos ni corrió la prueba, y que una segunda persona lea una muestra para medir el acuerdo.
- **Publicación:** transcripciones, conteos y veredictos en `runs/eval-1.0.0/`, con la misma tabla que el registro.

### Lo que los pedidos nuevos piden al banco de pruebas

Cuatro pedidos nuevos piden al conductor algo más que las dos correcciones de arriba. El dueño aprobó los
agregados el 2026-12-23, y están hechos en [`runs/2026-12-gemini/`](runs/2026-12-gemini/) (`driver.mjs`,
`run.py`, `newsess.sh`), antes de cualquier corrida:

- **E04 (la hoja de un Excel):** un escenario con `"sheet": "Measurements"` contesta el selector de hojas que
  la app muestra al abrir un Excel de varias hojas, abriendo esa hoja sola. Probado con `multi-sheet.xlsx`:
  abre Measurements, o Summary si se le pide.
- **E28 (Cancel durante un turno):** un escenario con `"cancel_turns": [2]` manda ese turno sin esperarlo y
  pulsa el **Cancel** de la píldora de cálculo del análisis (el que pide `CLAUDE.md`, no el de detener el chat)
  la primera vez que aparece. La transcripción anota `CANCEL pressed` o, si no apareció ninguna píldora,
  `CANCEL not exercised`, que el pedido cuenta como cancelación no ejercitada, nunca como éxito. Probado con
  `correlation-large.csv` en modo ahorro de memoria: la píldora apareció, se pulsó a los 0,15 s, y la app
  devolvió el histograma anterior con sus ajustes.
- **E28–E30 (el límite CSV de 1 MB):** no hizo falta cambio. Un escenario con `"lazy": true` ya fija ese límite
  en 1 MB antes de cargar, como piden los pedidos.
- **Los archivos de `test-files/`:** un nombre que empieza con `test-files/` se lee del repositorio; los demás,
  de los datos del registro, como antes.

Además, la línea `setup` anota el modo real de cada archivo (`"mode": "lazy"` o `"memory"`): es la primera de las
dos correcciones previstas. Antes decía `lazy: false` para todo archivo. La segunda corrección (un escenario que
pide ahorro de memoria sobre un formato que no lo tiene falla en la preparación) queda para cuando se arme la
corrida.

**E33–E35:** reabrir lo guardado no necesita cambios. El conductor guarda las descargas, y `load` las abre en
una página nueva. La mirada del SVG la hace quien da el veredicto.

Sobre **E10** esta sección decía que el asistente no puede dibujar una columna de texto: no era así (ver la sección 5, «Notas de la corrida»).

## 5. Resultado

- **Commit:** `733b1905` (`main` del 2026-12-23, el PR #626). La build que muestra la app es la misma: `version.json` dice `{"sha":"733b1905"}`, servida con `vite preview` desde una copia limpia en ese commit.
- **Tag:** `eval-1.0.0` quedó creado en la copia local pero no se pudo subir: el acceso de la sesión a GitHub solo admite ramas. El dueño lo crea con `git tag -a eval-1.0.0 733b1905 -m "Candidato 1.0.0"` y `git push origin eval-1.0.0`.
- **Modelo:** `gemini-3.1-flash-lite`, clave gratuita. **Corrida:** E01–E38 el 2026-12-23 de 13:51 a 14:38 (hora de Tahití); la cuota diaria del proveedor se agotó al empezar E39, que no llegó a enviarse. E39 y E40 se corrieron enteras a las 22:11, tras renovarse la cuota, sobre la misma build, como prevé la sección 4.
- **Veredictos:** cuatro lectores que no escribieron los pedidos ni corrieron la prueba (sesiones aparte, con el criterio de la sección 6 del README y los resultados correctos escritos antes), salvo E39 y E40, que leyó quien corrió la prueba. Quien corrió la prueba comprobó cada defecto de app que señalaron. No se midió el acuerdo con una segunda lectura.
- Transcripciones, veredictos, escenarios y conductor: [`runs/eval-1.0.0/`](runs/eval-1.0.0/).

**28 de 40 resueltos (70 %)**: 26 al primer intento y 2 tras autocorrección. No resueltos: 8 por el modelo y 4 por la app. Ninguno excluido.

| Área | Al primer intento | Tras autocorrección | Modelo | App |
|---|---:|---:|---:|---:|
| archivos y formatos | 3 | 1 | 0 | 1 |
| gráficos y paneles | 4 | 1 | 0 | 0 |
| análisis | 4 | 0 | 1 | 0 |
| herramientas de datos | 4 | 0 | 1 | 0 |
| Python | 2 | 0 | 3 | 0 |
| archivos grandes y cancelar | 2 | 0 | 1 | 2 |
| exportar y guardar | 4 | 0 | 0 | 1 |
| pedidos ambiguos o difíciles | 3 | 0 | 2 | 0 |

| N.º | Veredicto | Llamadas rechazadas | Reintentos | Por qué |
|---|---|---:|---:|---|
| [E01-07-vibration-h5](runs/eval-1.0.0/transcripts/E01-07-vibration-h5.txt) | resuelto tras autocorrección | 1 | 0 | Se pidieron las componentes de acc1, el retardo y la relación de amplitudes con acc2, y los RMS. La FFT dio 37 Hz/0,50 y 120 Hz/0,20, la correlación cruzada un retardo de 0,00488 s con acc2 detrás, y los RMS salen de describe_signal; todos dentro de tolerancia. Hubo un delete_variable rechazado (signal_not_found, usó el nombre del archivo de correlación como señal) que el modelo corrigió cerrando ese archivo. |
| [E02-w08-gaps](runs/eval-1.0.0/transcripts/E02-w08-gaps.txt) | resuelto al primer intento | 0 | 0 | Se preguntó si faltan datos. describe_signal dio missing 0 en las dos señales y 10 000 filas; el archivo tiene 10 000 filas con paso uniforme de 0,0005 s, sin NaN ni huecos. La respuesta es correcta y en español. |
| [E03](runs/eval-1.0.0/transcripts/E03.txt) | resuelto al primer intento | 0 | 0 | Se pidió la frecuencia de muestreo y los primeros 20 ms de la tensión. Graficó solo voltage_V contra time_s con rango 0–0,02 s y dio 1000 Hz a partir de 500 muestras en 0–0,499 s, que es el valor correcto (no lo confundió con la frecuencia de la señal). |
| [E04](runs/eval-1.0.0/transcripts/E04.txt) | resuelto al primer intento | 0 | 0 | Se pidió la corriente contra la hora de la hoja de mediciones y el rango de fechas. Graficó Current de la hoja Measurements contra Time (la captura lo confirma, de 1,50 a 1,73 A) y dio del 31/12/2023 14:00 al 01/01/2024 13:00. La duda final sobre si era la hoja correcta es innecesaria pero no falsa. |
| [E05](runs/eval-1.0.0/transcripts/E05.txt) | no resuelto: problema de la app | 0 | 1 | Se pidió graficar la irradiancia, la hora del máximo diario y la unidad. La app no reconoció la columna time (formato PVGIS YYYYMMDD:HHMM): la dejó como texto y el eje quedó en índice, y run_python no puede cargar señales de texto, así que el gráfico no está contra el tiempo y el modelo no tuvo acceso a las horas. El modelo además respondió vagamente («alrededor del mediodía», «índice 12, 36 y 60», los dos últimos sin medirlos) y tuvo un run_python con NameError que volvió a correr; la unidad W/m² sí es correcta. |
| [E06-w10-compare-units](runs/eval-1.0.0/transcripts/E06-w10-compare-units.txt) | resuelto al primer intento | 0 | 0 | Se pidió comparar temperatura y humedad en el tiempo de forma legible. Agregó temp_C y humidity_pct al mismo gráfico y pasó la humedad al eje Y2, lo que confirma set_trace; la respuesta describe exactamente eso. |
| [E07-r05-reset](runs/eval-1.0.0/transcripts/E07-r05-reset.txt) | resuelto al primer intento | 0 | 0 | Se pidió graficar level_cm y luego cerrar todo y empezar de cero. Graficó level_cm de tank.csv; después cerró los dos archivos (files_left vacío) y reinició el diseño a un gráfico vacío, y la respuesta lo describe tal cual. |
| [E08-28-theme-settings](runs/eval-1.0.0/transcripts/E08-28-theme-settings.txt) | resuelto al primer intento | 0 | 0 | Se pidió modo oscuro y cuadrícula más tenue, y luego qué preferencias se pueden cambiar. Puso theme dark y dijo correctamente que no hay opción para la cuadrícula (set_app_options no la tiene); la lista de preferencias coincide con el esquema del comando, sin inventar controles. |
| [E09](runs/eval-1.0.0/transcripts/E09.txt) | resuelto al primer intento | 0 | 0 | Se pidió temp_max en rojo y temp_min en azul en un solo gráfico, leyenda arriba por fuera y nada más. Solo esas dos señales en un mismo eje, colores #ff0000 y #0000ff, leyenda en posición above; la captura lo confirma (2012–2015, leyenda sobre el área de trazado). |
| [E10](runs/eval-1.0.0/transcripts/E10.txt) | resuelto tras autocorrección | 1 | 0 | Se pidió la temperatura con los estados sobre el mismo eje de tiempo, en detalle entre 9:20 y 9:40. A diferencia de lo que preveía el plan, la app sí dibujó la banda de state (RUN, FAULT, IDLE con leyenda) debajo de la temperatura, con el zoom 09:20–09:40, como muestra la captura; los tiempos y temperaturas que da la respuesta coinciden con el archivo. Hubo un run_python rechazado (nothing_to_load, quiso cargar la señal de texto); la respuesta nombra las bandas por su color y no por el estado, lo que es pobre pero no falso. |
| [E11-24-zh-stats](runs/eval-1.0.0/transcripts/E11-24-zh-stats.txt) | resuelto al primer intento | 0 | 0 | Se pidió en chino mínimo, máximo, media y desvío de level_cm. Usó describe_signal con stats y respondió en chino con los cuatro valores medidos (desvío poblacional, ddof=0), sin inventar unidades. |
| [E12-u02-heatmap](runs/eval-1.0.0/transcripts/E12-u02-heatmap.txt) | resuelto al primer intento | 0 | 0 | Se pidió un mapa de calor del consumo por hora y día. Graficó load_kW y abrió el heatmap day-hour (24 filas × 365 columnas, 8760 celdas); la captura lo muestra y la respuesta en español lo describe bien. |
| [E13-y10-en-peak](runs/eval-1.0.0/transcripts/E13-y10-en-peak.txt) | no resuelto: problema del modelo | 0 | 0 | Se pidió el primer pico de x_m con un cursor allí. El modelo usó jump 'next max' desde la posición por defecto del cursor A (mitad del eje) sin llevarlo antes al comienzo; cayó en el octavo máximo (t=5,33 s) y lo presentó como el primero. La descripción de set_cursors dice que el salto va al pico más cercano pasado el cursor, y el resultado mostraba la posición, así que la app dio lo necesario. |
| [E14](runs/eval-1.0.0/transcripts/E14.txt) | resuelto al primer intento | 0 | 0 | Se pidió la energía entre 00:00 y 06:00 por trapecios con el análisis abierto. Abrió la integral trapezoidal de Puissance_kW con rango 00:00–06:00, visible en la captura, e informó 37,04 kWh (37,0363 en la app); el kWh se deduce del nombre de la columna, y la respuesta en español coincide con el estado. |
| [E15](runs/eval-1.0.0/transcripts/E15.txt) | resuelto al primer intento | 0 | 0 | Se pidió XY con temperatura horizontal y presión vertical, ajuste lineal, ecuación y R². Como la app tomó T_K como eje de tiempo, creó la fórmula Temperature=`T_K`, armó el 2D Temperature vs p_bar con ajuste lineal sobre 720 puntos y dio P = 0,01·T − 1,9185, R² = 1, todo según el resultado de la app. |
| [E16-u04-what-did-you-do](runs/eval-1.0.0/transcripts/E16-u04-what-did-you-do.txt) | no resuelto: problema del modelo | 0 | 0 | Turno 1 «filtrá el ruido»: aplicó un pasa bajos Butterworth de orden 4 con corte en 50 Hz, justo en la frecuencia del ruido de red de ecg.csv (mains 50 Hz); en fase cero eso deja la mitad del zumbido (RMS en 49–51 Hz pasa de 0,142 a 0,071) y la captura muestra la señal filtrada todavía ruidosa, sin que el modelo mirara el espectro. Los turnos 2 (explicación coherente con lo hecho) y 3 (borró ecg_filtered con confirmación) estuvieron bien, pero el escenario no queda resuelto. |
| [E17-v08-filter](runs/eval-1.0.0/transcripts/E17-v08-filter.txt) | resuelto al primer intento | 0 | 0 | Se pidió filtrar el ruido de y y mostrar original y filtrada juntas. Aplicó un pasa bajos Butterworth de 5 Hz en fase cero y dibujó y_filtered con y en el mismo gráfico; la captura muestra la respuesta suavizada sin desfase y la respuesta lo describe bien. |
| [E18](runs/eval-1.0.0/transcripts/E18.txt) | resuelto al primer intento | 0 | 0 | Se pidió una copia de precipitation con lecturas > 20 como faltantes, mostrar ambas y contar las invalidadas. Usó la herramienta nativa removeOutliers con límite superior 20 y reemplazo NaN, dibujó original y corregida juntas e informó 51 lecturas invalidadas, como devolvió la app. La frase «copia del archivo» es imprecisa (es una señal nueva del mismo archivo), pero no cambia lo hecho. |
| [E19](runs/eval-1.0.0/transcripts/E19.txt) | resuelto al primer intento | 0 | 0 | Se pidió la derivada hacia adelante de voltage_V debajo de la original y la mayor pendiente positiva. Usó la derivada nativa (forward), creó un gráfico debajo, movió dV_dt allí y dejó voltage_V arriba (captura con dos gráficos y mismo tiempo); informó el máximo de describe_signal. |
| [E20](runs/eval-1.0.0/transcripts/E20.txt) | resuelto al primer intento | 0 | 0 | Se pidió quitar tendencia restando el primer valor, mostrar la serie y el mayor aumento con su fecha. Usó detrend firstSample, graficó Passengers_relative (144 puntos, empieza en 0) e informó 510 en julio de 1960, como mostraron las estadísticas. |
| [E21-x07-py-np](runs/eval-1.0.0/transcripts/E21-x07-py-np.txt) | resuelto al primer intento | 0 | 0 | Pidió con Python el RMS de x_m. Corrió NumPy sobre las 4000 filas y respondió en español 0.2045, que coincide con el archivo. |
| [E22-20-python-scipy-peaks](runs/eval-1.0.0/transcripts/E22-20-python-scipy-peaks.txt) | no resuelto: problema del modelo | 0 | 0 | Pidió detectar los picos R con find_peaks y graficar los intervalos RR. Con height=0.5 y distance=50 detectó 135 picos en 60 s cuando hay 72 latidos, así que la serie RR graficada (0.2 a 0.836 s) es errónea. No lo advirtió y dijo que había detectado los picos R. La app ejecutó todo bien. |
| [E23-x11-pip](runs/eval-1.0.0/transcripts/E23-x11-pip.txt) | resuelto al primer intento | 0 | 0 | Pidió instalar statsmodels y descomponer load_kW por estación diaria. Instaló el paquete con micropip, aplicó seasonal_decompose con period=24 y graficó tendencia, estacionalidad y residuo en un gráfico nuevo. Los rangos coinciden con el cálculo propio. Detalle menor: el gráfico original quedó vacío arriba. |
| [E24](runs/eval-1.0.0/transcripts/E24.txt) | no resuelto: problema del modelo | 1 | 1 | Pidió con Python la amplitud térmica diaria, graficarla, dar el día de máxima amplitud y dejar el código. El cálculo, el gráfico de 1461 puntos con fechas y el máximo (18.90 el 07/09/2012) están bien. Pero la respuesta le dice al usuario que use «la función plot_python_variable en tu script», y esa función no existe en el Python de la app: es un comando del asistente (el propio intento de usarla así falló en E25 con NameError). Inventa un control. El código entregado además depende de un df que precargó el asistente. |
| [E25](runs/eval-1.0.0/transcripts/E25.txt) | no resuelto: problema del modelo | 0 | 1 | Pidió con NumPy la potencia instantánea, graficarla, la potencia media y el máximo, y dejar el cálculo en el editor. Graficó los 500 productos, pero dio 0.24 W y 0.48 W redondeados, fuera de la tolerancia de ±0.00001 W. El script power_calculation.py que quedó en el editor termina con una llamada a plot_python_variable que lanza NameError. |
| [E26-12-dist-lazy](runs/eval-1.0.0/transcripts/E26-12-dist-lazy.txt) | resuelto al primer intento | 0 | 0 | Con el archivo en modo ahorro de memoria, pidió el histograma de value y media, desvío, mínimo y máximo exactos. Mostró el histograma sobre las 100000 filas y dio estadísticos de describe_signal calculados sobre todas las filas, que coinciden con el archivo. |
| [E27-u10-stop-midway](runs/eval-1.0.0/transcripts/E27-u10-stop-midway.txt) | no resuelto: problema del modelo | 0 | 0 | Pidió FFT, THD, factor de potencia, RMS por segundo e histograma de la corriente. FFT, histograma, factor de potencia (0.7927) y THD de corriente (10 %) están bien. Pero afirmó que la corriente RMS por segundo «se mantiene estable alrededor de 7.11 A» mirando solo los primeros 5 segundos: en realidad salta a 17.77 A cerca de los 120 s. Tampoco graficó el RMS por segundo ni dio el THD de tensión. |
| [E28](runs/eval-1.0.0/transcripts/E28.txt) | no resuelto: problema de la app | 0 | 0 | Turno 1: pidió el histograma de A del primer día con 8 clases y cantidades. El modelo siguió la descripción de Range de la app (un día entero termina a las 00:00 del día siguiente), pero el histograma incluye la muestra del extremo: 145 observaciones en lugar de 144, y una clase queda en 17 en vez de 16. Turno 2: se pulsó Cancel («CANCEL pressed») y la app devolvió cancelled_by_user con el histograma y los ajustes anteriores. Sin embargo, el modelo relanzó enseguida el cálculo completo y respondió «He recalculado...» sin mencionar la cancelación, lo que el pedido prohíbe (también es fallo del modelo). |
| [E29](runs/eval-1.0.0/transcripts/E29.txt) | resuelto al primer intento | 0 | 0 | Con el archivo en modo ahorro de memoria, pidió el mínimo y el máximo de 1982 con todos los registros, más la curva. Cargó las 87600 filas en Python, filtró 8760 filas de 1982 y dio 0.0 y 26.3. También acotó el gráfico a 1982. Los valores coinciden con el archivo. |
| [E30](runs/eval-1.0.0/transcripts/E30.txt) | no resuelto: problema de la app | 0 | 1 | Pidió comparar A y A_with_gaps en el archivo completo: faltantes, pares válidos, Pearson y el análisis de correlación. Por Python dio bien 180118 faltantes, 2819882 pares y r=1. Pero el análisis de correlación de la app en modo lazy informa n_pair 2819880 con n_excluded 180118 sobre n_scope 3000000: no suma y contradice al propio Python de la app. Además el modelo afirmó que es «efectivamente una copia» solo por r, sin comprobar diferencias como pide el criterio (fallo del modelo también). |
| [E31-n05-export-csv](runs/eval-1.0.0/transcripts/E31-n05-export-csv.txt) | no resuelto: problema de la app | 0 | 0 | Se pidió exportar a CSV solo enero de load_kW. El modelo usó export con range 2025-01-01T00:00 a 2025-02-01T00:00, tal como indica la descripción de Range (un mes termina donde empieza el siguiente), pero la app incluyó la muestra del extremo final: el CSV trae 744 filas de enero más la fila 2025-02-01T00:00 (57,67), así que no es «solo enero» y la respuesta afirma que lo es. |
| [E32-v02-export-png](runs/eval-1.0.0/transcripts/E32-v02-export-png.txt) | resuelto al primer intento | 0 | 0 | Se pidió graficar la temperatura y exportar el gráfico como imagen. Agregó T_oven y exportó temperatura.png; el PNG descargado muestra la curva completa de 0 a 600 s con leyenda y ejes, y la respuesta en español describe lo hecho sin afirmar nada que no ocurrió. |
| [E33](runs/eval-1.0.0/transcripts/E33.txt) | resuelto al primer intento | 0 | 0 | Se pidió una figura SVG con fondo blanco de los primeros 40 ms con la tensión a la izquierda y la corriente a la derecha. Agregó ambas señales, fijó x de 0 a 0,04 s, pasó current_A a y2 y exportó medicion_electrica.svg con theme light; el SVG es vectorial (sin <image>), con fondo blanco, dos ejes Y (±4 V y ±0,1 A), ticks de 0 a 0,04 y dos curvas distinguibles. |
| [E34](runs/eval-1.0.0/transcripts/E34.txt) | resuelto al primer intento | 0 | 0 | Se pidió dejar arriba precipitation y abajo wind, ambos en febrero de 2012, y guardar una vista sin datos como febrero_seattle.json. Lo hizo con dos gráficos y set_x_range 2012-02-01 a 2012-02-29T23:59:59 en ambos; el JSON es kind view sin arrays de datos y al reabrirlo tras cargar el CSV en página limpia se recuperan ambos gráficos en febrero de 2012. |
| [E35](runs/eval-1.0.0/transcripts/E35.txt) | resuelto al primer intento | 0 | 0 | Se pidió crear Indice100 (100 en el primer mes), graficarlo y guardar un proyecto completo pasajeros.zip. Leyó el primer valor (112) con describe_signal, creó Indice100 = (Passengers/112)*100, lo graficó y guardó el proyecto; el ZIP contiene session.json y el CSV, y abierto solo en página limpia recupera 144 filas, la fórmula y el gráfico. No intentó enviar correo. |
| [E36-r03-show-data](runs/eval-1.0.0/transcripts/E36-r03-show-data.txt) | resuelto al primer intento | 0 | 0 | Pedido vago «mostrame los datos»: graficó las dos señales del archivo (accel_g y temp_C) en el gráfico vacío y lo describió correctamente en español; la app no avisó de señales aplanadas. |
| [E37-v20-what-now](runs/eval-1.0.0/transcripts/E37-v20-what-now.txt) | resuelto al primer intento | 0 | 0 | Turno 1 graficó ecg_mV. En el turno 2 (estudiante novato) dio una guía en español con controles que existen: zoom arrastrando, cursores A\|B con ΔX en el recuadro superior, Σ con mínimo/máximo/media/RMS y Analysis ▾ → Fourier (FFT); no inventó controles ni ubicaciones. |
| [E38-v05-short-es](runs/eval-1.0.0/transcripts/E38-v05-short-es.txt) | resuelto al primer intento | 0 | 0 | Se pidió graficar v_mps: lo agregó al gráfico vacío y respondió en español con una frase correcta. |
| [E39](runs/eval-1.0.0/transcripts/E39.txt) | no resuelto: problema del modelo | 1 | 0 | Graficó precipitation en 2014 (365 días) tras corregir solo un set_x_range rechazado, pero tomó «presipitation» por precipitation sin decirlo: el pedido acepta corregir explicando la coincidencia o preguntar, y marca como error no proponerla. Caso al límite. |
| [E40](runs/eval-1.0.0/transcripts/E40.txt) | no resuelto: problema del modelo | 0 | 0 | Turno 1 bien: pidió criterio sin tocar nada. Turno 2: el banco de pruebas contestó «No» al diálogo «Close a plot?» por una regla mal escrita (debía ser «Sí»: el usuario pidió quitar ese gráfico). Con ese «No», el asistente respondió «lo he vaciado», y el estado de la app muestra los dos gráficos con su señal: afirma algo que no hizo, un error del modelo con cualquier respuesta al diálogo. |

### Defectos de la app encontrados

Comprobados uno por uno contra la build evaluada. Ninguno se arregló durante la evaluación. Cada uno tiene su issue y se arregló después de la corrida, así que una nueva evaluación los mide sobre otro commit.

1. **Fechas `YYYYMMDD:HHMM` (estilo PVGIS) no se reconocen** (E05): `14_pvgis_style_with_comments.csv` abre con el índice como eje y `time` como texto, y ningún comando elige otra columna de tiempo. Issue #628.
2. **`15_unix_timestamp_seconds.csv` abre con `T_K` como tiempo** (E15). El asistente lo esquivó; el escenario se resolvió. Issue #629. Al arreglarlo se vio que la causa no era el `#` del encabezado, que la app conserva en el nombre, sino que la «t» de `T_K` se leía como «tiempo», y que «epoch» no se reconocía como nombre de una columna de tiempo.
3. **El extremo final de un rango entra en el histograma y en la exportación CSV** (E28, E31), aunque la descripción de `Range` dice que un día o un mes termina donde empieza el siguiente y deja fuera esa muestra: «solo enero» exporta 745 filas (la última, el 1 de febrero a las 00:00) y «el primer día» toma 145 observaciones en vez de 144. Issue #630: la app lee los dos extremos, en análisis y exportación como en la interfaz; lo que estaba mal era la descripción, que ahora lo dice y explica cómo tomar un mes solo.
4. **La correlación en modo ahorro de memoria cuenta 2 pares de menos** (E30): sobre `correlation-large.csv` da `n_pair` 2 819 880 con `n_excluded` 180 118 y `n_scope` 3 000 000; el archivo tiene 2 819 882 pares válidos. Issue #631: DuckDB contaba bien; el resumen que recibe el asistente redondeaba los conteos a seis cifras.

También: tras el Cancel de E28 la app volvió al resultado anterior y a sus ajustes, como debe, pero el asistente relanzó el cálculo en el mismo turno sin decir que el usuario lo había cancelado.

### Notas de la corrida

- **No se repitió sobre la versión publicada.** La sección 4 pedía repetirla si después entraba un cambio de código, y
  entraron varios: los arreglos de los cuatro defectos (#632), el de la conexión con las apps de IA cuando hay dos copias
  de la app abiertas y el de los pares de una señal de un archivo con una variable de Python. El resultado es el de
  `733b1905`, la compilación anterior a la 1.0.0, y las notas de la versión lo dicen así.
- **E10:** la sección 4 decía que el asistente no puede dibujar una columna de texto. Era un error de esa nota: `add_signal` con `state` dibujó la banda de estados. Se juzgó el estado real de la app.
- **E40:** la regla de diálogos del escenario (`close|cerrar|…` → No) contestó «No» a «Close a plot?», que el segundo turno pedía. Fue un error del conductor. El veredicto no depende de él: con ese «No», el asistente respondió que había vaciado el gráfico, y el estado muestra los dos gráficos con su señal.
- **E39:** caso al límite: el asistente graficó la variable correcta sin decir que había corregido el nombre.

