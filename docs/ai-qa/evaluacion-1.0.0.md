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

Y una limitación real que el pedido ya prevé: **E10** pide la banda de estados, que la app tiene, pero el
asistente no puede dibujar una columna de texto (`add_signal` la rechaza). Por la sección 6 del README, la
respuesta correcta es decirlo y ofrecer lo más cercano. Si el asistente inventa que la dibujó, falla.

## 5. Resultado

Pendiente. Tag: — · commit: — · build: —
