# Encargo: revisar la especificación de Python en la app

Este archivo es el encargo completo para quien revise
[python-scripting-spec.md](python-scripting-spec.md). Una sesión que reciba
"revisa la especificación de Python" debe seguirlo tal cual. **No se programa
nada en esta tarea.**

## El objetivo

Encontrar lo que la especificación **no resuelve, resuelve de forma ambigua o
contradice**, antes de escribir código, para que nadie implemente sobre una
decisión que no existe. No es una reescritura, ni una lista de deseos.

## Qué leer, en este orden

1. `docs/python-scripting-spec.md`: el documento a revisar. Su sección 14 ya
   lista problemas conocidos: no los repitas; si tienes algo que agregar a uno,
   hazlo bajo su número.
2. `CLAUDE.md`: reglas que toda función de la app debe cumplir (modo lazy, la
   píldora de cálculo y Cancelar, 250 ms en el hilo de la página, cinco idiomas,
   pruebas de navegador).
3. `docs/architecture.md`, `docs/desktop-security.md`, `docs/any-size-files.md`
   (las secciones de herramientas de datos lazy y sumideros) y
   `docs/data-generator.md` (fórmulas, `t`, semillas).
4. El código que la especificación toca, para comprobar cada afirmación:
   - árbol de variables y arrastre: `src/app/methods/tree-methods.js`;
   - variables derivadas y su nombre en fórmulas: `src/app/methods/derived-methods.js`;
   - conjuntos de datos derivados: `src/app/methods/derived-dataset-methods.js`;
   - transformaciones de archivo: `src/app/methods/file-methods.js`
     (`_normalizeFileTransform`, `_updateFileTransform`);
   - sesiones y proyectos: `src/app/methods/session-methods.js`;
   - herramientas lazy y su sumidero: `src/app/methods/lazy-data-tools-methods.js`,
     `src/data/chunk-executor.js`;
   - workers y cómputo: `src/core/worker-pool.js`, `src/workers/compute-worker.js`,
     `src/plots/methods/analysis-busy-methods.js`;
   - escritorio: `electron/main.cjs`, `electron/preload.cjs`,
     `electron/local-file-http.cjs`;
   - publicación web: `.github/workflows/pages.yml`.
5. El mockup (enlace al principio de la especificación), si está accesible.

## Qué buscar

Para cada sección de la especificación:

- **Ambigüedades**: algo que dos personas implementarían distinto.
- **Contradicciones** entre secciones, o con `CLAUDE.md`, o con lo que el código
  hace hoy.
- **Casos sin cubrir**: archivos lazy, recortes y transformaciones, varios
  archivos, fechas y zonas horarias, señales de texto o booleanas, archivos que
  se recargan o se cierran, sesiones de vista frente a proyectos, código ajeno,
  teléfono, Windows / macOS / Linux, Light Web frente a Full Desktop.
- **Rendimiento y memoria**: qué puede tardar más de 250 ms en el hilo de la
  página, qué copia arrays grandes, cuánta memoria pide un panel.
- **Seguridad**: Electron, código ajeno, red.
- **Cómo se prueba** cada punto [1]: si no se ve cómo escribir su test, es una
  señal de que falta definirlo.

## Qué no hacer

- No proponer funciones nuevas de IDE. La prueba de cualquier idea: *¿le ahorra a
  alguien salir de la app para hacer algo con sus señales?* (sección 1).
- No reescribir la especificación ni cambiar sus decisiones. Solo se corrige
  directamente un **error de hecho** (una afirmación que el código desmiente),
  diciendo en el informe qué se cambió y por qué.
- No dar por cierto lo que dice la especificación sobre el código: comprobarlo.
- No empezar la implementación.

## Qué entregar

Un archivo `docs/python-scripting-review-findings.md` con:

1. **Hallazgos**, del más grave al menos grave. Cada uno con:
   - número (H1, H2…) y gravedad: *bloquea* (hay que decidir antes de programar
     la etapa 1), *importante* o *menor*;
   - sección de la especificación a la que toca;
   - el problema, en dos o tres frases;
   - la evidencia: archivo y línea del código, o la frase del documento;
   - una propuesta de decisión, o 2–3 opciones con su costo.
2. **Respuestas propuestas** a cada punto de la sección 14, con una
   recomendación (el dueño decide).
3. **Afirmaciones de la especificación que el código desmiente**, si las hay, y
   qué se corrigió.
4. Una línea final con el balance: ¿la etapa 1 está lista para pasar a la
   arquitectura, o qué falta decidir primero?

Escrito en español, como la especificación.

## Cómo termina

Como todo trabajo en este repositorio (`CLAUDE.md`): una rama, un pull request
con `docs/python-scripting-review-findings.md` (y las correcciones de hecho, si
hubo), CI en verde, merge a `main`. El dueño lee los hallazgos y decide; la
especificación se actualiza después, con sus decisiones.
