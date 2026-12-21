# Paso a paso: poner a Codex a probar el asistente

Para el dueño, en su computadora. Los comandos son de **Windows
(PowerShell)**; en macOS o Linux, `npm` en lugar de `npm.cmd` y las rutas con
`/`. En los ejemplos, el repositorio está en
`C:\Users\<vos>\timeseries-explorer`: cambiala por la tuya.

## Una sola vez

1. **Instalar Codex** (si no está): `npm.cmd install -g @openai/codex`, y
   después `codex` en cualquier terminal; la primera vez pide entrar con la
   cuenta de ChatGPT. La app de escritorio de Codex también sirve; usa la
   misma configuración (`config.toml`).
2. **GitHub CLI**, para que Codex pueda crear los issues: instalar `gh`
   (`winget install GitHub.cli`) y `gh auth login` con tu cuenta.
3. **La carpeta de pruebas de la prueba desktop**: `mkdir C:\tse-qa`. Queda
   vacía para siempre; abajo se explica por qué.

### Por qué una carpeta vacía

Codex trabaja **dentro de una carpeta**: la que elegís al abrirlo (en la
terminal, la carpeta en la que escribís `codex`). Lee los archivos de esa
carpeta para entender en qué está.

- En la **prueba desktop**, Codex hace de asistente de IA de un usuario. Un
  usuario real no tiene el código de la app: su asistente sólo tiene las
  herramientas MCP. Si Codex arranca en la carpeta del repositorio, puede
  leer `src/` y averiguar cómo se usa una herramienta mirando el código, y la
  prueba deja de medir lo que vive el usuario. Por eso se abre en
  `C:\tse-qa`, donde no hay nada que leer.
- En la **prueba web**, Codex hace de usuario: tiene que levantar la app
  (`npm.cmd run dev`) y manejar el navegador. Ahí sí se abre en la carpeta del
  repositorio. No mira el código para usar la app: se lo prohíbe `AGENTS.md`.

## Prueba desktop (Codex es el asistente, por MCP)

Hacen falta una terminal para la app y Codex (su app de escritorio o una
segunda terminal).

**Terminal 1: la app.**

```powershell
cd C:\Users\<vos>\timeseries-explorer
git pull
npm.cmd ci
npm.cmd run desktop
```

Se abre Time Series Explorer. Dejá esta terminal abierta.

**En la app** (una sola vez, se recuerda):

1. Botón ✦ de la barra de arriba → **Conectar tu app de IA** (o ☰ → IA → **Conectar tu app de IA**).
2. Marcá **Permitir que se conecten las apps de IA de esta computadora**.
3. En **Qué puede ver la aplicación de IA**: **También Python e imágenes**.
4. En **Tu app de IA**: elegí **Codex** y apretá
   **Conectar**. La app se agrega sola a la configuración de Codex
   (`C:\Users\<vos>\.codex\config.toml`) y dice ✓ Conectado. Si Codex nunca
   se abrió en esta computadora, abrilo una vez antes.

**Codex: la app de escritorio o la terminal.**

- *App de escritorio de Codex* (Windows, macOS): cerrala y volvé a abrirla
  después de apretar Conectar, para que lea el servidor nuevo. Empezá
  una conversación nueva eligiendo como carpeta (proyecto) `C:\tse-qa`, no la
  del repositorio. Para comprobar la conexión, preguntale: «¿Qué herramientas
  MCP de time-series-explorer tenés?». Si la app tiene una página de
  servidores MCP en su configuración, `time-series-explorer` tiene que figurar
  ahí.
- *Terminal (Codex CLI)*: una segunda terminal con `cd C:\tse-qa` y `codex`;
  dentro, `/mcp` tiene que listar `time-series-explorer`.

Si no aparece, revisá que la app esté abierta, que los asistentes estén
permitidos y que Codex diga ✓ Conectado en la app, y reiniciá Codex.

Después pegá el mensaje de [`prompt-codex-desktop.md`](prompt-codex-desktop.md),
con dos reemplazos:

- `<RUTA_DEL_REPO>` → `C:\Users\<vos>\timeseries-explorer`
- `<SHA>` → lo que da `git rev-parse --short HEAD` en la terminal 1.

(La app de escritorio de *ChatGPT* no sirve: en su chat común las
herramientas MCP locales no aparecen de forma confiable. La de *Codex* sí.)

**Mientras trabaja**:

- Mirá la app: vas a ver los gráficos aparecer. Cuando la app muestre un
  diálogo de confirmación (cerrar, borrar, guardar, abrir un archivo, el
  primer Python), contestalo vos: Codex no puede.
- Codex puede pedirte permiso para correr comandos (por ejemplo `gh` al
  crear los issues): aceptá los de `gh`.
- Si te pide cambiar una opción que no tiene comando, hacelo a mano y
  decíselo.

Al final te responde con una tabla de escenarios y los issues que creó.

## Prueba web (Codex es el usuario, con Gemini)

Una terminal:

```powershell
cd C:\Users\<vos>\timeseries-explorer
git pull
npm.cmd ci
$env:GEMINI_API_KEY = "<tu clave de Google AI Studio>"
codex
```

La clave queda sólo en esa terminal y Codex la lee de ahí; no se la pegues
en el chat. Con la app de escritorio de Codex, en lugar de la terminal:
guardá la clave como variable de entorno de usuario de Windows
(`setx GEMINI_API_KEY "<tu clave>"` en PowerShell), reiniciá la app de Codex
y empezá una conversación con la carpeta del repositorio como proyecto. Pegá el mensaje de [`prompt-codex-web.md`](prompt-codex-web.md).

Codex levanta la app, instala el navegador de Playwright si falta (te pide
permiso) y abre una ventana de Chromium que podés mirar. No hace falta que
toques nada: los diálogos de confirmación los contesta él, como usuario.

## Después

Los issues aparecen en GitHub con las etiquetas `ai-qa` y `codex`. Para que
una sesión de Claude Code los corrija, pedile, por ejemplo: «Atendé los
issues ai-qa abiertos» (sigue `docs/ai-qa/README.md`, sección 5).
