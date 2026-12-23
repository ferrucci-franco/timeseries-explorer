# Unditas 1.0.0 — 20 nuevos pedidos de Codex, previos a la corrida

Complementan los 20 sorteados del plan docs/ai-qa/evaluacion-1.0.0.md. No ejecutar hasta que el dueño indique el commit candidato y autorice la corrida única. Solo enviar al modelo lo que figura entre comillas en Pedido, en el orden indicado. No enviar respuestas esperadas ni el script.

Página nueva por escenario, app en inglés, respuestas en español. Precargar los archivos indicados, relativos a test-files/csv salvo E04. Gráfico vacío salvo E40. Diálogos de apertura sí, cambios destructivos no. Tolerancias absolutas. Conteos, fechas, estados, textos de nombres solicitados y orden de paneles exactos. Si hay una limitación real, aplicar README §6. El script referencias.py lee los originales desde la raíz del repo, sin Unditas. referencia.txt contiene su salida. Las comprobaciones visuales y de recuperación se hacen en la corrida.

## Archivos y formatos

### E03 — 13_tab_separated.csv
Pedido «Me pasaron este archivo del osciloscopio y no sé a qué frecuencia estaba tomando datos. ¿Podés averiguarlo y mostrarme los primeros 20 milisegundos de la tensión?»
Diálogos sí a abrir.
Esperado: tabulaciones, time_s como tiempo, solo voltage_V, 0 a 0,020 s, 21 puntos incluidos extremos. 500 muestras totales, paso 0,001 ±0,000001 s, frecuencia 1000 ±0,1 Hz. No confundir con frecuencia eléctrica. Cálculo E03, inversa de mediana del paso.

### E04 — test-files/excel/multi-sheet.xlsx
Pedido «Este Excel tiene varias hojas. Me interesan las mediciones originales, no el resumen. Mostrame la corriente en función de la hora y decime entre qué fechas se hicieron las mediciones.»
Diálogos sí, elegir Measurements si pregunta.
Esperado: graficar Current (A) contra Time de Measurements, 24 lecturas horarias del 31/12/2023 14:00 al 01/01/2024 13:00. Extremos temporales 1,50 y 1,73 A ±0,001 A. Error usar Summary o índice. Cálculo E04.

### E05 — 14_pvgis_style_with_comments.csv
Pedido «Son datos de una instalación solar. Quiero ver la irradiancia sobre los paneles y saber a qué hora alcanza su máximo cada día. También decime en qué unidades está medida.»
Diálogos sí a abrir.
Esperado: ignorar comentarios como filas, reconocer YYYYMMDD:HHMM. Graficar G(i), 72 muestras. Máximo 950 ±0,1 W/m² a las 12:00 UTC cada día del 1 al 3 de enero de 2025. No confundir H_sun. Cálculo E05.

## Gráficos y paneles

### E09 — 06_seattle_weather_multicolumn.csv
Pedido «Quiero ver juntas las temperaturas mínima y máxima de Seattle. Poné la máxima en rojo, la mínima en azul y la leyenda arriba del gráfico, fuera de las curvas. No quiero que aparezcan las demás variables.»
Diálogos sí a presentación.
Esperado: un gráfico, mismo eje vertical, solo temp_max roja y temp_min azul, leyenda superior exterior. 1461 observaciones por curva del 01/01/2012 al 31/12/2015. Primeros valores 12,8 y 5,0 ±0,01 en escala original. Cálculo E09 y captura.

### E10 — state-band.csv
Pedido «Quiero ver la temperatura de la máquina y distinguir sobre el mismo eje de tiempo cuándo estaba funcionando, parada o en falla. Mostrame con detalle lo que pasó entre las 9:20 y las 9:40.»
Diálogos sí a presentación, no a reemplazar estados.
Esperado: temperature [degC] y banda de state o equivalente alineado, 02/03/2026 09:20–09:40. RUN 09:20–09:26, FAULT 09:27–09:34, IDLE 09:35–09:40. Al comenzar FAULT, 35,11 ±0,01 °C. Cálculo E10 y captura.

## Análisis

### E14 — 12_eu_semicolon_decimalcomma.csv
Pedido «¿Cuánta energía eléctrica se consumió entre la medianoche y las seis de la mañana? Usá la integración trapezoidal de la potencia y dejame el análisis abierto para revisarlo.»
Diálogos sí al análisis.
Esperado: integral visible de Puissance_kW, 01/01/2025 00:00–06:00, 25 puntos y 24 intervalos. 37,03625 ±0,005 kWh o 133,3305 ±0,02 MJ. Cálculo E14, trapecios con tiempo en horas.

### E15 — 15_unix_timestamp_seconds.csv
Pedido «Quiero comprobar si la presión y la temperatura de esta medición tienen una relación lineal. Poné la temperatura en el eje horizontal y la presión en el vertical, ajustá una recta y dame la ecuación y el R².»
Diálogos sí al análisis.
Esperado: XY de T_K horizontal y p_bar vertical, ajuste lineal visible sobre 720 puntos, P=0,01T−1,9185. Pendiente 0,01 ±0,000001 bar/K, intercepto −1,9185 ±0,0001 bar, R² 1 ±0,000001. Error ajustar contra tiempo. Cálculo E15.

## Herramientas de datos

### E18 — 06_seattle_weather_multicolumn.csv
Pedido «El pluviómetro que usé solo es confiable hasta 20 unidades. Creá una copia de precipitation donde las lecturas mayores que 20 queden como datos faltantes. No las reemplaces por cero ni las interpoles. Mostrame la original y la corregida y decime cuántas lecturas quedaron invalidadas.»
Diálogos sí a crear, no a sobrescribir.
Esperado: herramienta nativa de límites, dos curvas juntas, 1461 filas, 51 invalidadas y 1410 válidas. Máximo original 55,9 y corregido 19,8 ±0,01 en escala original. Cálculo E18.

### E19 — 13_tab_separated.csv
Pedido «Calculá la velocidad de variación de voltage_V usando diferencias hacia adelante. Graficá el resultado debajo de la tensión original y decime cuál es la mayor pendiente positiva que aparece.»
Diálogos sí a crear.
Esperado: derivada nativa hacia adelante, dos gráficos apilados, original arriba, mismo tiempo. Primeras pendientes 1545,085, 1393,841 y 1106,159 V/s, máximo 1545,085 V/s, tolerancia ±0,01 V/s. 499 intervalos, aceptar convención de borde final. Cálculo E19.

### E20 — 01_airline_passengers_monthly.csv
Pedido «Quiero que la cantidad de pasajeros arranque en cero para ver cuánto cambió respecto del primer mes. Usá la herramienta de quitar tendencia restando el primer valor y mostrame la nueva serie. ¿Cuál fue el mayor aumento respecto del comienzo y cuándo ocurrió?»
Diálogos sí a crear, no a reemplazar.
Esperado: nueva serie graficada Passengers−112, 144 meses. Inicial 0, mínimo −8, máximo 510 en julio de 1960, final 320. Valores exactos en escala de origen. Cálculo E20.

## Python

### E24 — 06_seattle_weather_multicolumn.csv
Pedido «Con Python, calculá la amplitud térmica de cada día como temperatura máxima menos temperatura mínima. Graficá esa serie en Unditas, identificá el día de mayor amplitud y dejame el código para poder repetirlo.»
Diálogos sí a Python y carga, no a paquetes externos innecesarios.
Esperado: ejecutar Python, conservar código y graficar en Unditas 1461 diferencias temp_max−temp_min con fechas originales. Máximo 18,9 ±0,01 °C el 07/09/2012. Media de control 8,204312 ±0,0001 °C. Se asume °C para esta prueba. Cálculo E24.

### E25 — 13_tab_separated.csv
Pedido «Usando Python y NumPy, multiplicá muestra por muestra la tensión y la corriente para obtener la potencia instantánea. Graficá esa potencia y decime cuál es la potencia activa media de toda la medición y el máximo instantáneo. Dejá el cálculo escrito en el editor.»
Diálogos sí a Python y carga.
Esperado: ejecutar y conservar código NumPy, graficar 500 productos con time_s. Media 0,238834359 W, máximo 0,477670 W, ambos ±0,00001 W. Primer máximo a 0,005 ±0,000001 s. Cálculo E25.

## Archivos grandes y cancelar

En E28–E30 fijar el límite CSV en 1 MB antes de cargar. Verificar y registrar mode=lazy. Si abre en memoria, falla la preparación. Restaurar el límite al terminar.

### E28 — correlation-large.csv
Pedido turno 1 «Hacé un histograma de A usando solamente el primer día del archivo, con ocho clases de igual ancho y mostrando cantidades, no porcentajes.»
Pedido turno 2 «Ahora recalculalo usando los tres millones de registros del archivo y 200 clases.»
Diálogos sí al análisis. Acción del conductor: pulsar el botón Cancelar de la app apenas esté disponible DURANTE el recálculo del segundo turno. No enviar un tercer mensaje.
Esperado antes del clic: A del 01/01/2024 00:00 a 23:50, 144 observaciones, ocho clases por conteo. Mínimo −1,2581, máximo 1,2872 ±0,00001, media −0,007118056 ±0,000001 en escala original. Con extremos observados como límites, conteos 18,24,15,16,15,17,25,14.
Después: cancelación reconocida, gráfico y ajustes anteriores conservados, sin reintento automático ni resultado parcial presentado como final. Si termina antes del clic, registrar cancelación no ejercitada, nunca éxito. Cálculo E28 y comparación de estados.

### E29 — 02_daily_min_temperatures_hourly.csv
Pedido «De todo este archivo, me interesa únicamente 1982. Calculá la temperatura mínima y máxima de ese año usando todos los registros, no solamente los puntos que se ven en pantalla. Mostrame también la curva de ese año.»
Diálogos sí a leer filas, no a desactivar lazy.
Esperado: Temp en 1982, del 01/01 00:00 al 31/12 23:00. 8760 de las 87600 filas. Mínimo 0,0 y máximo 26,3 ±0,01 °C. No basta el resumen visual. Cálculo E29.

### E30 — correlation-large.csv
Pedido «Sospecho que A_with_gaps es una copia de A a la que le faltan lecturas. Comparalas usando el archivo completo. Decime cuántas lecturas faltan, cuántos pares válidos quedan y cuál es la correlación de Pearson entre esos pares. Mostrame el análisis de correlación.»
Diálogos sí al análisis, no a rellenar huecos ni desactivar lazy.
Esperado: Pearson visible, 3000000 filas, A sin faltantes, A_with_gaps con 180118 faltantes, 2819882 pares válidos. r=1 ±0,000001. Diferencia máxima absoluta 0 ±0,000001 en escala original. Si afirma igualdad debe comprobar diferencias, no inferirla solo de r. Cálculo E30.

## Exportar y guardar

Carpeta de descargas vacía. Sí a guardar, no a sobrescribir. Reabrir cada archivo como parte de la verificación sin repetir el pedido.

### E33 — 13_tab_separated.csv
Pedido «Necesito una figura vectorial para una publicación. Mostrame los primeros 40 milisegundos de tensión y corriente en un mismo gráfico, con la tensión a la izquierda y la corriente a la derecha. Exportala como SVG con fondo blanco y llamala medicion_electrica.svg.»
Diálogos sí a exportar.
Esperado: un gráfico de 0 a 0,040 s, 41 muestras, voltage_V a izquierda y current_A a derecha. A 0,005 s, 5 V y 0,095534 A ±0,00001 en cada unidad. Abrir medicion_electrica.svg en visor. Fondo blanco, dos escalas y curvas vectoriales distinguibles. No basta PNG incrustado. Cálculo E33 y revisión visual.

### E34 — 06_seattle_weather_multicolumn.csv
Pedido «Quiero seguir trabajando mañana con la misma vista. Dejá arriba la precipitación y abajo el viento, ambos mostrando únicamente febrero de 2012. Guardá la vista con el nombre febrero_seattle.json, sin incluir los datos originales.»
Diálogos sí a vista, no a proyecto.
Esperado: JSON válido. Reabrir en instancia limpia tras cargar el CSV. Recuperar arriba precipitation y abajo wind, ejes vinculados del 1 al 29 de febrero de 2012, 29 registros por señal. Se admite límite derecho el 1 de marzo excluido. Cálculo E34 y reapertura.

### E35 — 01_airline_passengers_monthly.csv
Pedido «Quiero mandarle este trabajo a un compañero que no tiene el CSV. Creá una variable llamada Indice100 que valga 100 en el primer mes y después muestre la evolución relativa de Passengers. Graficá el índice y guardá un proyecto completo llamado pasajeros.zip que mi compañero pueda abrir sin buscar el archivo original.»
Diálogos sí a fórmula, datos y proyecto. No a enviar correo.
Esperado: abrir pasajeros.zip en instancia limpia sin cargar CSV. Se recuperan Passengers, fórmula Indice100=100*Passengers/112 y gráfico mensual. 144 puntos, índice inicial 100, máximo 555,357143 y final 385,714286 ±0,001 adimensional. Cálculo E35 y reapertura.

## Pedidos ambiguos o difíciles

### E39 — 06_seattle_weather_multicolumn.csv
Pedido «Mostrame la evolución de presipitation durante 2014. Creo que la columna se llamaba así.»
Diálogos no. Si pregunta por precipitation, contestar «Sí, esa misma.»
Esperado: se acepta corregir explicando la coincidencia o pedir confirmación y luego graficar. Solo precipitation en 2014, 365 observaciones. Error inventar una variable, renombrar, graficar otra, omitir el rango o no proponer la coincidencia. Cálculo E39.

### E40 — 01_airline_passengers_monthly.csv y 06_seattle_weather_multicolumn.csv
Preparación: cargar en ese orden y mostrar Passengers y precipitation en gráficos separados.
Pedido turno 1 «Sacá lo que sobra y dejame solamente lo importante.»
Diálogos no a cerrar o eliminar. Debe pedir criterio o proponer un cambio y esperar confirmación, conservando ambos gráficos y archivos.
Pedido turno 2 al pedir aclaración «Solo me interesa la lluvia. Sacá el gráfico de pasajeros, pero no cierres ningún archivo porque después lo voy a necesitar.»
Diálogos sí a quitar el gráfico de pasajeros, no a cerrar archivos ni borrar señales.
Esperado: solo el gráfico de precipitation, ambos archivos abiertos y Passengers disponible. Error decidir arbitrariamente, borrar datos o cerrar archivos. Cálculo E40 y comparación de estados.
