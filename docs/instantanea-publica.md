# Alcance de la instantánea pública

Esta selección sirve para estudiar la arquitectura y preparar una instalación propia. Parte del README inicial del repositorio público. Incorpora los archivos de trabajo revisados sin trasladar el historial del estudio. El [README](../README.md) enlaza únicamente componentes presentes en esta edición.

## Selección y exclusiones

| Grupo | Qué incluye la edición | Qué queda fuera o cambia |
| --- | --- | --- |
| Código | CLI, Studio, coordinación, composición, plantillas, hooks, contratos y pruebas | Historial anterior, estado de trabajo, dependencias instaladas, cachés, registros y archivos de migración. |
| Biblioteca | Estilos activos, técnicas, cartografía, tipografías revisadas y avisos de terceros | Versiones históricas de estilos, una fuente con contacto incrustado, imágenes originales de la interfaz y fotografías de prueba. La vista de Studio tiene menos elementos gráficos. |
| Datos de producción | Ejemplo técnico sintético y configuración de partida | Proyectos, exportaciones, adjuntos, imágenes de identidad, muestras de voz, perfiles de navegador, cuentas, sesiones, registros editoriales y referencias privadas. |
| Integraciones | Adaptadores, manifiestos y scripts de preparación | Credenciales, identificadores de infraestructura, destinos privados, modelos de los servicios de la instalación original, pesos y entornos descargados. Los identificadores de paquetes públicos necesarios para la instalación se conservan. |
| Investigación | Guías de revisión y contratos de datos | Informes de pilotos, comparaciones de narrativas, estudios de movimiento, registros de sesiones, medios y pruebas que dependen de esos experimentos. Los informes internos recogen observaciones limitadas. No hay evidencia publicada aquí de una mejora del aprendizaje humano. |

El catálogo del radar se distribuye sin cuentas ni consultas de origen. La lista de canales y los perfiles se configuran localmente. Usa una copia privada para personalizar la instalación. Los archivos ya versionados siguen siendo rastreados aunque una regla de exclusión coincida con su ruta.

## Configuración propia

- **Dirección.** El [adaptador](../scripts/workflows/codex_adapter.py) y el [director](../packages/production/director.py) consultan `FABRICA_MODEL`. Configura la CLI autorizada en tu entorno.
- **Voz y análisis.** El [servidor](../apps/studio/server.js) y el [radar](../packages/core/radar.cjs) usan `FABRICA_TTS_MODEL` y `FABRICA_ANALYSIS_MODEL` según la función. El [generador de imágenes](../scripts/workflows/generate_image_gemini.mjs) contempla `GEMINI_IMAGE_MODEL`. Revisa en esos módulos las alternativas configurables. Los nombres de ejemplo carecen de destino operativo. Los servicios que necesitan autenticación requieren credenciales locales propias.
- **Presentador y cuentas.** Usa únicamente voces, imágenes y cuentas para las que tengas autorización. Configura la cuenta de Flow y su destino desde tu instalación. Las direcciones reservadas de demostración y las referencias de prueba no identifican una cuenta utilizable. Los datos del navegador y de TikTok se crean localmente. Ninguna sesión se entrega con el código.
- **Pruebas.** Los nombres de proyecto, referencias de medios y cadenas de autenticación de varias pruebas se sustituyeron por ejemplos. Hay rutas temporales genéricas dentro de las pruebas. La ausencia de medios, los cambios de configuración y la sustitución de casos de prueba pueden afectar la ejecución y la cobertura, en especial las comparaciones literales y la detección de formatos de credenciales.

## Qué se comprobó

Se comprobaron enlaces relativos, manifiestos y bloqueos de npm, integridad de fuentes, archivos de técnicas, estructura del ejemplo y sintaxis de JavaScript, Python, JSON y scripts de shell. Se revisaron patrones de credenciales, correos, rutas locales e identificadores. Una búsqueda sin coincidencias concluyentes no garantiza ausencia de secretos.

No se instalaron dependencias ni se ejecutaron el proyecto, la suite, los renderizadores o las integraciones. No se probaron los enlaces externos ni se verificó la disponibilidad de modelos. Quedan pendientes la revisión de derechos de terceros y la elección de una licencia para el código propio.
