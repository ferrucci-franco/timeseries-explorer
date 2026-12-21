# Prompt de arranque: Codex, prueba desktop (MCP)

Antes de pegar el mensaje (docs/ai-qa/README.md, sección 2):

1. En una terminal, en la carpeta del repositorio: `npm run desktop`
   (Windows: `npm.cmd run desktop`).
2. En la app: ☰ → **Asistentes de IA** → marcar **Permitir asistentes de IA
   en esta computadora**, nivel **También Python e imágenes**, y en
   **Conectar una aplicación de IA** elegir **Codex CLI** y copiar el
   fragmento a `~/.codex/config.toml`.
3. Crear una carpeta vacía **fuera del repositorio** (por ejemplo `~/tse-qa`)
   y abrir Codex ahí. Comprobar con `/mcp` que lista `timeseries-explorer`.
4. Quedarse cerca de la app para contestar los diálogos de confirmación.

Reemplazar `<RUTA_DEL_REPO>` por la ruta absoluta del repositorio y `<SHA>`
por `git rev-parse --short HEAD` de esa carpeta.

---

```text
Vas a probar las herramientas MCP de Time Series Explorer siendo vos el asistente de IA de un usuario. La app está abierta en esta computadora y conectada a vos por MCP (servidor "timeseries-explorer").

Reglas de la prueba:
- Cumplí cada pedido SÓLO con las herramientas MCP de timeseries-explorer. No leas el código fuente de la app ni uses la terminal para calcular resultados: un asistente real no los tiene. La excepción es leer los documentos de prueba que te indico abajo, y la terminal para gh al reportar.
- Cuando una herramienta pida confirmación en la app, esperá: el usuario la contesta.
- Anotá mientras trabajás: cada llamada, sus argumentos, lo que devolvió, y cada vez que dudaste qué herramienta usar o cómo, o que un error no te dijo qué hacer.

Documentos (sólo para leer, en <RUTA_DEL_REPO>): docs/ai-qa/README.md (secciones 1 a 4), docs/ai-qa/escenarios.md y .github/ISSUE_TEMPLATE/ai-qa.md. Los archivos de prueba se abren por su ruta absoluta, que empieza por <RUTA_DEL_REPO>/test-files/. Commit de la app: <SHA>.

Tanda: escenarios E01–E08, modo desktop. Para cada uno, la "Preparación" también la hacés vos con las herramientas (abrir el ejemplo o el archivo), salvo cambiar opciones que no tengan comando: en ese caso pedímelas. Después cumplí el "Pedido" como si te lo hubiera escrito yo, respondeme como al usuario, y juzgá el resultado con "Verificar" (podés usar capture_plot para ver el gráfico).

Al terminar la tanda, reportá cada problema como un issue de GitHub en ferrucci-franco/timeseries-explorer, según la sección 4 del README: plantilla ai-qa, etiquetas ai-qa,codex,desktop, un issue por problema, buscando antes uno abierto con ai-qa que ya lo cubra (si existe, comentá ahí). Clasificá con cuidado el tipo: "herramienta" si la descripción, los argumentos o el error de un comando te llevaron mal o no te alcanzaron; "modelo" si la herramienta era clara y te equivocaste vos; "app" si la app hizo algo mal. Cada issue o comentario termina con "— Reportado por Codex (prueba desktop, commit <SHA>)".

Al final, respondeme con una tabla: escenario, resultado (bien / con problemas / no se pudo probar), cuántas llamadas a herramientas necesitaste, y los issues creados o comentados con su enlace.
```
