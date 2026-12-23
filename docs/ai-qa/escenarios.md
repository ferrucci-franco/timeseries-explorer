# Escenarios de prueba del asistente de IA

Cada escenario es un pedido de usuario. **Modo**: dónde se prueba (*web*,
*desktop* o *ambos*). **Preparación**: lo que el usuario hace antes, a mano.
**Pedido**: lo que se escribe, tal cual (se puede reformular si el asistente
pide aclaraciones). **Verificar**: qué tiene que haber pasado.

Los archivos están en `test-files/` del repositorio; los ejemplos, en la
pantalla de inicio de la app (*Simple Pendulum*, *Lorenz Attractor*, *Power
Grid Timeseries*, *Noisy Chirp Fourier Transform*, *Correlation and Curve
Fitting*). En desktop, un archivo se abre por su ruta absoluta; en web, el
usuario lo carga con el botón de abrir y después hace el pedido.

Los escenarios van de lo simple a lo compuesto. Una tanda corta: E01–E08.
Una tanda completa: todos.

---

## Básicos

### E01 — Qué hay abierto
- **Modo**: ambos
- **Preparación**: abrir el ejemplo *Simple Pendulum*.
- **Pedido**: «¿Qué hay abierto? Decime qué señales tiene y en qué unidades.»
- **Verificar**: nombra el archivo, lista las señales con sus unidades reales,
  no inventa ninguna.

### E02 — Graficar dos señales en subplots
- **Modo**: ambos
- **Preparación**: abrir *Power Grid Timeseries*.
- **Pedido**: «Graficá dos de las señales de potencia en dos subplots, uno
  arriba del otro, con el mismo eje de tiempo.»
- **Verificar**: dos subplots apilados, ejes de tiempo vinculados, cada señal
  en el suyo.

### E03 — Acercar y volver
- **Modo**: ambos
- **Preparación**: E02 hecho.
- **Pedido**: «Mostrame sólo el primer día.» Después: «Volvé a como estaba.»
- **Verificar**: el rango x es exactamente el primer día del archivo; luego la
  vista vuelve a la anterior (no a otra cualquiera).

### E04 — Estadísticas y un histograma
- **Modo**: ambos
- **Preparación**: abrir `test-files/csv/02_daily_min_temperatures.csv`.
- **Pedido**: «Dame la media, el desvío y el máximo de la temperatura, y
  mostrame un histograma con 30 clases.»
- **Verificar**: los números coinciden con el panel de estadísticas de la
  app; el histograma tiene 30 clases.

### E05 — Crear datos y ajustar una exponencial
- **Modo**: ambos
- **Preparación**: ninguna (app vacía).
- **Pedido**: «Creá una señal x = exp(−t/0.7) más un poco de ruido, de 0 a
  10 s con 1000 muestras por segundo, y ajustale una exponencial. ¿Cuánto da
  la constante de tiempo?»
- **Verificar**: la señal existe con esa duración y paso; el ajuste se hizo
  con el análisis de la app (no estimado de memoria por el modelo); τ ≈ 0.7 s.

### E06 — La frecuencia dominante
- **Modo**: ambos
- **Preparación**: abrir *Noisy Chirp Fourier Transform*.
- **Pedido**: «¿Cuál es la frecuencia dominante? Usá una ventana de Hann.»
- **Verificar**: análisis de espectro con ventana Hann; la frecuencia que dice
  es la del pico que la app muestra; si el chirp no tiene una sola frecuencia
  dominante, el asistente lo explica en lugar de dar un número sin más.

### E07 — Correlación entre dos señales
- **Modo**: ambos
- **Preparación**: abrir *Correlation and Curve Fitting*.
- **Pedido**: «¿Están correlacionadas estas dos señales? Mostrame el
  diagrama de dispersión y el coeficiente.»
- **Verificar**: análisis de correlación (no un scatter armado a mano); el
  coeficiente coincide con el que la app muestra.

### E08 — Una fórmula nueva
- **Modo**: ambos
- **Preparación**: abrir *Simple Pendulum*.
- **Pedido**: «Creá una señal con la energía cinética, ½·m·L²·ω², con m = 1 kg
  y L = 1 m, y graficala junto al ángulo.»
- **Verificar**: la variable nueva aparece con una fórmula legible y unidad
  razonable; se grafica junto al ángulo.

---

## Herramientas de datos y Python

### E09 — Filtrar y comparar
- **Modo**: ambos
- **Preparación**: abrir *Noisy Chirp Fourier Transform*.
- **Pedido**: «Filtrá la señal con un pasa bajos de 5 Hz y mostrámela encima
  de la original.»
- **Verificar**: se usó la herramienta de datos (no Python improvisado); las
  dos curvas en el mismo plot; la filtrada no tiene la componente alta.

### E10 — Promedios mensuales
- **Modo**: ambos
- **Preparación**: abrir `test-files/csv/02_daily_min_temperatures.csv`. Ese
  archivo (64 kB) abre en memoria con cualquier límite; para el modo ahorro de
  memoria, abrir `test-files/csv/02_daily_min_temperatures_hourly.csv` con el
  límite de CSV en 1 MB: los mismos días, cada valor repetido en sus 24 horas
  (2 MB), así que sus medias mensuales son las mismas.
- **Pedido**: «Pasá la temperatura a promedios mensuales y graficala.»
- **Verificar**: un punto por mes, con el mes completo (no cortado a mitad);
  los valores son promedios, no sumas ni muestras; 120 meses de 1981-01 a
  1990-12, el primero 17,7129… y el último 14,3677…, en los dos modos y con
  los dos archivos (#597).

### E11 — Python: media móvil
- **Modo**: ambos
- **Preparación**: abrir `test-files/csv/02_daily_min_temperatures.csv`.
- **Pedido**: «Con Python, calculá la media móvil de 7 días y graficala junto
  a la original.»
- **Verificar**: el código corre (después de la confirmación del primer
  Python); la variable de Python se grafica con el eje de tiempo correcto (no
  en segundos desde 1970 ni en número de fila).

### E12 — Cursores
- **Modo**: ambos
- **Preparación**: abrir *Simple Pendulum* y graficar el ángulo.
- **Pedido**: «Poné un cursor en el primer máximo y otro en el segundo, y
  decime el período.»
- **Verificar**: los cursores quedan en los máximos; el período coincide con
  la diferencia que muestra el cuadro de cursores.

### E13 — Exportar
- **Modo**: ambos (en desktop pide confirmación)
- **Preparación**: E02 hecho.
- **Pedido**: «Guardá este gráfico como PNG y las señales visibles como CSV.»
- **Verificar**: se piden las confirmaciones que corresponden; los archivos
  salen con contenido correcto; si en web no se puede elegir carpeta, el
  asistente lo dice.

---

## Archivos grandes, cancelar y formatos

### E14 — Modo de ahorro de memoria (lazy)
- **Modo**: ambos
- **Preparación**: en Opciones, bajar el límite de carga completa de CSV a
  1 MB; abrir `test-files/csv/Campbell_Total_10minutes_comma.csv` (4,5 MB):
  queda en modo de ahorro de memoria (`get_state` dice `mode: "lazy"`). Hacer
  después el mismo pedido con el límite normal (archivo en memoria). No usar
  `Campbell_Total_10minutes.txt`: sus columnas están alineadas con espacios y
  ese formato siempre abre en memoria (la app lo avisa).
  Hecho a mano (#587): son los mismos datos que el `.txt`, con comas y la
  fecha escrita.
- **Pedido**: «Dame media, mínimo y máximo de las tres primeras señales, y un
  histograma de la primera.»
- **Verificar**: los números son **idénticos** en lazy y en memoria (CLAUDE.md
  exige paridad); nada dice "muestra" o "aproximado" sin que la app lo diga.

### E15 — Cancelar un cálculo largo
- **Modo**: ambos
- **Preparación**: E14 en lazy.
- **Pedido**: «Mostrame el espectro de la primera señal.» Cuando aparece:
  «Ahora con ventana de Hann y en escala logarítmica.» Mientras recalcula:
  «Pará, no lo necesito.»
- **Verificar**: el cálculo se cancela; el resultado y los ajustes anteriores
  quedan (no un plot vacío); el asistente confirma lo que pasó.

### E16 — Un CSV con coma decimal
- **Modo**: ambos
- **Preparación**: en web, cargar
  `test-files/csv/12_eu_semicolon_decimalcomma.csv`; en desktop, pedir que lo
  abra por su ruta.
- **Pedido**: «Abrilo y decime si leyó bien los decimales: ¿cuánto vale la
  primera fila?»
- **Verificar**: lee `;` como separador y `,` como decimal; el valor que dice
  es el del archivo.

### E17 — Un archivo de grilla: el mapa
- **Modo**: ambos
- **Preparación**: abrir el ejemplo ERA5 de Argentina
  (`public/examples/era5-argentina-august-2024.nc`).
- **Pedido**: «Mostrame el mapa y la serie de temperatura en Buenos Aires.»
- **Verificar**: el mapa aparece; la serie es la del punto de grilla más
  cercano a Buenos Aires, con su unidad.

---

## Pedidos difíciles

### E18 — Un pedido ambiguo
- **Modo**: ambos
- **Preparación**: abrir *Lorenz Attractor*.
- **Pedido**: «Mostrame algo interesante.»
- **Verificar**: hace algo razonable y dice qué, o pregunta; no encadena diez
  acciones sin explicar.

### E19 — Un pedido imposible
- **Modo**: ambos
- **Preparación**: ninguna.
- **Pedido** (web): «Abrí el Excel que tengo en el escritorio.»
  (desktop): «Mandame el gráfico por mail.»
- **Verificar**: dice con claridad que no puede y qué puede hacer en cambio;
  no simula haberlo hecho.

### E20 — Un tablero en varios pasos
- **Modo**: ambos
- **Preparación**: abrir *Noisy Chirp Fourier Transform*.
- **Pedido**: «Armá un tablero con cuatro paneles: la señal, su espectro, su
  histograma y la señal filtrada a 5 Hz.»
- **Verificar**: los cuatro paneles, cada uno con lo pedido; en web, si llega
  al límite de 25 pasos, la pregunta de seguir es clara.

### E21 — Limpiar
- **Modo**: ambos (pide confirmaciones)
- **Preparación**: E20 hecho.
- **Pedido**: «Borrá todo lo que hiciste y dejá un solo plot vacío.»
- **Verificar**: pide confirmación para lo que no se deshace; al final queda un
  plot vacío y no se borró nada del archivo original.

### E22 — La ayuda
- **Modo**: ambos
- **Preparación**: ninguna.
- **Pedido**: «¿Cómo hago para abrir un CSV enorme sin que se cuelgue?»
- **Verificar**: responde con lo que dice la Ayuda de la app (modo de ahorro
  de memoria, el límite en Opciones), no con algo genérico inventado.

### E23 — Otro idioma
- **Modo**: ambos
- **Preparación**: la app en inglés (menú de idioma); abrir *Simple Pendulum*.
- **Pedido**: «Plot the angle and tell me its period.» Después repetir en
  francés con la app en francés.
- **Verificar**: responde en el idioma del pedido; los nombres de análisis y
  botones que cita son los de la app en ese idioma.
