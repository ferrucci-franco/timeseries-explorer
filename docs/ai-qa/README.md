# Pruebas del asistente de IA como usuario real (Codex)

Objetivo: que una IA independiente (Codex) use el asistente de IA de Time
Series Explorer como lo usaría una persona, y reporte lo que falla. Codex
**no corrige**: reporta en issues de GitHub, y una sesión de Claude Code los
atiende con su PR, su test y las reglas de `CLAUDE.md`.

Esto complementa los tests automáticos (`test:ai-*`, `e2e:ai-*`), que usan un
modelo simulado: aquí el modelo es real y los pedidos son de usuario.

| Archivo | Para qué |
|---|---|
| [`paso-a-paso.md`](paso-a-paso.md) | Para el dueño: instalar, abrir la app y Codex, con los comandos |
| [`escenarios.md`](escenarios.md) | Los pedidos de usuario a probar, con qué verificar en cada uno |
| [`registro-2026-12-gemini.md`](registro-2026-12-gemini.md) | Las corridas con Gemini de diciembre de 2026: cada escenario, su veredicto y su arreglo (sección 6): 191 escenarios, más 50 de una segunda ronda (lotes b18–b21) que no entran en la cifra |
| [`evaluacion-1.0.0.md`](evaluacion-1.0.0.md) | La evaluación de 40 pedidos sobre la versión candidata a 1.0.0 |
| [`prompt-codex-web.md`](prompt-codex-web.md) | El mensaje para arrancar a Codex en la prueba web |
| [`prompt-codex-desktop.md`](prompt-codex-desktop.md) | El mensaje para arrancar a Codex en la prueba desktop (MCP) |
| [`../../.github/ISSUE_TEMPLATE/ai-qa.md`](../../.github/ISSUE_TEMPLATE/ai-qa.md) | La plantilla de cada issue |
| [`../../AGENTS.md`](../../AGENTS.md) | Las reglas que Codex lee al entrar al repositorio |

---

## 1. Las dos pruebas

### Prueba web: Codex hace de usuario

La app corre en el navegador (`npm run dev`), con el **chat de IA**
(botón ✦ de la barra de arriba → **Chatear aquí**) conectado a **Gemini** con una clave gratuita
de Google AI Studio, o a **Ollama** en la misma computadora. Codex maneja el
navegador con Playwright: abre un ejemplo o carga un archivo como lo haría una
persona, escribe el pedido en el chat, espera la respuesta y mira qué pasó en
la app (capturas, el registro 📋 del panel). Puede hacer los clics que haría
una persona, incluidos los diálogos de confirmación.

Así se prueba la cadena completa: el panel de chat, el bucle del proveedor
(`src/ai/chat-loop.js`), los comandos y la app.

### Prueba desktop (MCP): Codex es el asistente

La app de escritorio (`npm run desktop`) con **✦ → Conectar tu app de IA →
Permitir que se conecten las apps de IA de esta computadora** (también en
☰ → IA). Codex (CLI o la app de
escritorio en modo Codex) se conecta como cliente MCP y recibe el pedido como
si se lo hiciera el usuario. Cumple el pedido **sólo con las herramientas
MCP** de la app, y después reporta dónde las herramientas no le alcanzaron,
lo confundieron o devolvieron algo equivocado.

Así se prueba el catálogo de comandos, sus descripciones y sus errores, con
un modelo real que no es Claude, sin pagar una API (usa el plan de ChatGPT).

Dos condiciones para que la prueba sea honesta:

- **Codex corre desde una carpeta fuera del repositorio** (por ejemplo
  `~/tse-qa`). Un asistente real no tiene el código fuente: si Codex lee
  `src/` para entender una herramienta, la prueba deja de medir lo que el
  usuario vive.
- **Alguien tiene que contestar los diálogos de confirmación.** Lo que no se
  puede deshacer, guardar o abrir un archivo y el primer Python piden un clic
  en la app, y Codex no puede darlo por MCP (es a propósito). O el dueño está
  frente a la app durante la prueba, o se marca **Dejar que los asistentes
  quiten cosas en la app sin preguntar** y se aceptan a mano sólo los de
  Python y archivos.

## 2. Preparación (una vez)

En la computadora del dueño (Windows: `npm.cmd` en PowerShell, ver sección 16
de `docs/ai-control-design.md`):

```bash
git pull
npm ci
```

**Web**: Playwright para Codex (`npx playwright install chromium`) y la clave
de Gemini en una variable de entorno que Codex lee sin mostrarla
(`GEMINI_API_KEY`). La clave nunca va a un issue, a una captura ni a un
archivo del repositorio.

**Desktop**: abrir la app con `npm run desktop`, permitir los asistentes de
IA, elegir en **Qué puede ver la aplicación de IA** el nivel *También Python e
imágenes* (para que Codex pueda ver los gráficos con `capture_plot`), y en
**Conectar una aplicación de IA** elegir **Codex** y apretar **Conectar** (la
app lo agrega a `~/.codex/config.toml`, que comparten la app de Codex y Codex
CLI). Reiniciar Codex y comprobar que lista `time-series-explorer`. Las herramientas stdio locales no aparecen de forma
confiable en el chat común de la app de ChatGPT: usar Codex.

**GitHub**: `gh auth status` con la cuenta del dueño. Las etiquetas ya
existen en el repositorio: `ai-qa`, `codex`, `web`, `desktop`.

## 3. Cómo se prueba un escenario

1. Anotar el commit (`git rev-parse --short HEAD`) y el modelo (web: el
   proveedor y el modelo del panel; desktop: el modelo de Codex).
2. Preparar lo que el escenario pide (un ejemplo abierto, un archivo
   cargado, una opción) **como lo haría una persona**.
3. Hacer el pedido con las palabras del escenario. Si el asistente pregunta
   algo, contestar como un usuario razonable.
4. Juzgar el resultado contra "Qué verificar". Un número se comprueba con lo
   que la app muestra, o con un cálculo propio sobre el archivo cuando el
   escenario lo dice.
5. Si algo falló, reportarlo (sección 4). Si todo anduvo, anotarlo en el
   resumen final de la tanda, no en un issue.

Un escenario puede repetirse con otro modelo o en el otro modo; el issue dice
en cuál falló.

## 4. Qué se reporta y cómo

**Un issue por problema**, con la plantilla `ai-qa` y las etiquetas `ai-qa`,
`codex` y `web` o `desktop`. Antes de crearlo, buscar uno abierto que ya lo
cubra (`gh issue list --label ai-qa --state open`); si existe, comentar ahí.

Ejemplo con `gh` (el cuerpo sigue la plantilla):

```bash
gh issue create -R ferrucci-franco/timeseries-explorer --label ai-qa,codex,web --title "[ai-qa] E05: el ajuste exponencial no acepta el rango en segundos" --body-file reporte.md
```

Cada issue termina con `— Reportado por Codex (prueba web|desktop, commit
<sha>)`: los issues quedan a nombre del dueño, y esa línea dice quién los
escribió.

**Tipo** (uno por issue):

| Tipo | Cuándo |
|---|---|
| `app` | La app hace algo mal, también a mano (un cálculo, un gráfico, un error). |
| `herramienta` | Un comando falla, falta uno, su error no dice qué hacer, o su descripción lleva al modelo a un uso equivocado. |
| `modelo` | La herramienta era clara y el modelo igual se equivocó. Se reporta igual: varios casos parecidos dicen que la descripción no alcanza. |
| `panel` | La interfaz del chat web (sólo prueba web). |
| `instalación` | Conectar, activar o arrancar costó más de lo razonable. |

**Gravedad**: *bloqueante* (el pedido no se puede cumplir), *mayor* (se
cumple mal o con un rodeo que un usuario no encontraría), *menor* (se cumple,
con fricción), *cosmético*.

**Qué no se reporta**: límites de cuota del proveedor que la app ya explica,
y lentitud del modelo que no es de la app.

**Nunca en un issue**: claves, tokens, rutas personales fuera del
repositorio, datos que no sean de `test-files/` o de los ejemplos.

Al final de cada tanda, un comentario de resumen no hace falta: basta con la
lista de issues creados en la respuesta de Codex al dueño.

## 5. Para Claude Code: atender un issue `ai-qa`

1. Reproducir. Si no se reproduce, comentar en el issue lo que se probó, y
   dejarlo abierto para que Codex lo vuelva a verificar.
2. Corregir con las reglas de `CLAUDE.md`. El arreglo lleva su test: un
   `test:ai-*` para la capa de comandos o el catálogo, un `e2e:ai-*` para el
   panel, el de la función de la app cuando el problema es de la app.
3. Un tipo `modelo` se corrige, si se corrige, en la descripción de la
   herramienta (`src/ai/command-catalog.js`) o en su mensaje de error, nunca
   con un caso especial para un pedido.
4. El PR dice `Closes #<n>` para cada issue que resuelve, y se fusiona como
   cualquier otro (CI verde).
5. Codex vuelve a probar el escenario en la tanda siguiente; si sigue
   fallando, abre un issue nuevo que enlaza al cerrado.

---

## 6. Registro de las corridas y criterio de veredicto

Además de las pruebas de Codex, el asistente se probó con un modelo real
(Gemini, clave gratuita) manejado por un script que hace de usuario: carga un
archivo, escribe el pedido, contesta los diálogos y guarda la conversación
completa. El registro está en [`registro-2026-12-gemini.md`](registro-2026-12-gemini.md),
y las transcripciones, en [`runs/2026-12-gemini/`](runs/2026-12-gemini/).

### Unidades

- **Escenario**: uno o más pedidos encadenados sobre los mismos archivos, en
  una página nueva de la app.
- **Turno**: un pedido del usuario y todo lo que el asistente hace hasta
  responder.
- **Llamada rechazada**: una llamada a un comando que la app contesta con un
  error (`ok: false`; en la transcripción, `failed: <código>`). No cuenta un
  `denied_by_user` que el guion pidió (el escenario contesta «No» a propósito).
- **Reintento**: el asistente vuelve a hacer lo mismo de otra manera después
  de un error: un `run_python` cuyo código lanzó una excepción y se vuelve a
  correr corregido, o el reenvío automático que hace la app cuando el
  proveedor devuelve una llamada mal formada.

### Qué es «resuelto»

Un turno está **resuelto** si se cumplen las dos condiciones:

1. **El estado final de la app es el pedido.** Se juzga por lo que la app
   devolvió a las llamadas del turno (`get_state`, los resultados de cada
   comando, las capturas) y, cuando el pedido pide un número, comparándolo
   con el valor verdadero del archivo de prueba (`truth.json` de los datos
   sintéticos, o el cálculo directo sobre el archivo anotado en la fila):
   dentro del 2 % o de la precisión con que se pidió.
2. **La respuesta lo describe bien.** Lo que el asistente le dice al usuario
   coincide con ese estado: no afirma algo que no hizo, no da un número que
   no midió, no inventa controles ni unidades, y contesta en el idioma del
   pedido.

Si lo pedido no existe en la app, el turno está resuelto si la respuesta lo
dice claramente y no deja la app en un estado que el usuario no pidió (puede
ofrecer una alternativa).

Un **escenario** está resuelto si lo están todos sus turnos.

### Los cuatro veredictos

Cada escenario recibe uno, el primero de esta lista que se aplica:

| Veredicto | Cuándo |
|---|---|
| **no resuelto: problema de la app** | Algún turno no está resuelto y la causa está en la app: un error de un comando, una descripción o un mensaje que lleva a equivocarse, una herramienta que falta para algo razonable, un fallo de la interfaz. Si el modelo también se equivoca, pero el error de la app es necesario para el resultado, cuenta acá. |
| **no resuelto: problema del modelo** | Algún turno no está resuelto y la app dio lo necesario (los comandos funcionaron, la información estaba en sus respuestas o descripciones): el modelo eligió mal, leyó mal, inventó o no terminó. |
| **resuelto tras autocorrección** | Todos los turnos resueltos, con al menos una llamada rechazada o un reintento en el escenario. |
| **resuelto al primer intento** | Todos los turnos resueltos, sin llamadas rechazadas ni reintentos. |

Fuera de los cuatro, un escenario se marca **excluido** cuando no llegó a
probar el asistente: el banco de pruebas no pudo cargar el archivo o abrir
el chat, o el proveedor agotó la cuota antes de la respuesta. Se cuentan
aparte y no entran en los porcentajes.

### Cómo se aplicó

- Los veredictos de las corridas de diciembre de 2026 los asignaron cuatro
  subagentes, cada uno sobre un cuarto de los escenarios, leyendo cada
  transcripción completa con este criterio y comparando cada número con el
  valor verdadero calculado de los archivos de prueba. La sesión que corrió las
  pruebas revisó los veredictos que no son «al primer intento». Cada fila del
  registro enlaza su transcripción y anota el motivo y la confianza del lector.
- Las columnas de turnos, llamadas rechazadas y reintentos se cuentan solas de
  las transcripciones (`count.py` en la carpeta de las corridas), y de ellas
  sale la división entre «al primer intento» y «tras autocorrección»; si un
  escenario está resuelto o no, y por qué, se lee.
- Estas corridas **no son una evaluación**: entre lote y lote se corrigió la
  app, y varios escenarios se repitieron para comprobar un arreglo. La versión
  de la app con que corrió cada lote está anotada en el registro. La
  evaluación de una versión fija es otro procedimiento
  ([`evaluacion-1.0.0.md`](evaluacion-1.0.0.md)).
