# Fábrica de Videos

Fábrica de Videos es un estudio local de producción audiovisual operado desde el chat. El proyecto explora herramientas para crear y editar piezas audiovisuales, integrando narrativa, imagen, voz y montaje.

Esta edición contiene código, contratos, pruebas y recursos de diseño. **Para producir un vídeo hacen falta servicios y recursos propios.** La copia se revisó de forma estática. Quedan pendientes la instalación y las pruebas de ejecución. Consulta el [alcance de la instantánea](docs/instantanea-publica.md) antes de preparar una instalación o redistribuirla.

## Recorrido por el código

| Parte | Dónde empezar | Función |
| --- | --- | --- |
| Entrada | [CLI](scripts/fabrica.mjs) y [Studio](apps/studio/README.md) | Gestionar proyectos y consultar las etapas. |
| Coordinación | [Adaptador local](scripts/workflows/run_local.py) y [coordinador](scripts/workflows/produce_episode.py) | Preparar el trabajo, conservar el estado y reanudar un proyecto. |
| Dirección | [Producción](packages/production/) y [guía narrativa](docs/narrativa-ciro.md) | Coordinar guion, locución, planificación y montaje. |
| Composición | [Postproducción](packages/postproduccion/README.md) y [contrato de montaje](docs/contrato-montaje.md) | Componer con Python o Remotion y preparar audio y subtítulos. |
| Estilos | [Registro de estilos](library/editorial/visual-styles/registry.json) y [técnicas](library/techniques/) | Combinar paletas, tipografías y recursos de movimiento. |
| Validación | [Esquema técnico](contracts/studio-technical-1.schema.json) y [criterios de revisión](docs/aceptacion-audiovisual.md) | Distinguir estructura, sincronización y observaciones audiovisuales. |

Para seguir una función entre módulos, el estilo [Lupa](library/editorial/visual-styles/lupa/guide.md) remite a [Tinta Lupa](library/techniques/tinta-lupa/2/README.md). La versión anterior de la técnica se conserva para compatibilidad. Los planos de [Miniaturas 3D](library/techniques/miniaturas-3d/1/README.md) tienen integración en [Python](packages/production/shot3d.py) y [Remotion](packages/postproduccion/src/Shot3D.tsx).

## Preparación local

Las instrucciones describen las dependencias declaradas. Los comandos de instalación requieren acceso a los registros de paquetes y pueden descargar ejecutables. Revisa antes los [scripts raíz](package.json) y los manifiestos de cada componente.

1. Usa Node.js 24 o posterior y npm. La raíz proporciona los comandos. Instala los dos componentes por separado desde la raíz.

   ```sh
   npm ci --prefix apps/studio
   npm ci --prefix packages/postproduccion --include=dev
   ```

   [Studio](apps/studio/package.json) declara FFmpeg y FFprobe. [Postproducción](packages/postproduccion/package.json) usa Canvas, Matter.js y Three.js. El empaquetador, el renderizador de Remotion, React y TypeScript están entre las dependencias de desarrollo.

2. Para la composición Python, la configuración prevista usa Python 3.12 en un entorno local. El archivo de [dependencias adicionales](packages/postproduccion/requirements-extra.lock) incluye el [conjunto base](packages/postproduccion/requirements.lock).

   ```sh
   python3.12 -m venv .runtime/python
   .runtime/python/bin/python -m pip install -r packages/postproduccion/requirements-extra.lock
   ```

3. La alineación fonética utiliza un entorno separado con Python 3.11. Revisa el [instalador de alineación](models/alignment/setup.sh) y su [bloqueo](models/alignment/requirements.lock.txt). Para segmentación, consulta el [instalador](packages/postproduccion/scripts/setup-segmentation.py), su [entorno Python](packages/postproduccion/locks/segmentation.requirements.txt) y el [manifiesto](models/segmentation/manifest.json). Los pesos se obtienen por separado. No combines estos entornos.

4. Configura tus propios servicios y recursos según la [guía de configuración](docs/instantanea-publica.md#configuración-propia). Algunas funciones usan Chrome, las herramientas de desarrollo de macOS, Swift y Vision. Los planos nativos necesitan un compilador C++ compatible. La dirección automatizada usa la CLI de Codex y los [perfiles incluidos](.agents/plugins/fabrica-agents/). Revisa los [hooks de agentes](.agents/hooks.json), los [hooks de Codex](.codex/hooks.json) y su [control de herramientas](scripts/hooks/pre-tool-guard.mjs) antes de habilitarlos.

## Uso previsto

Desde la raíz, `npm start` inicia Studio. Para iniciar o reanudar un episodio desde la CLI, sustituye los argumentos entre comillas por un encargo o por el identificador de tu propio proyecto.

```sh
npm run fabrica -- workflow run --topic "Tema del episodio" --no-presenter
npm run fabrica -- workflow resume --project "ID_DEL_PROYECTO"
```

El primer ejemplo prescinde del presentador. La narración y otros servicios siguen necesitando configuración. Una producción puede consumir créditos de los proveedores que hayas conectado. Los proyectos, las sesiones y las exportaciones se guardan fuera de la selección pública. La publicación en redes es una operación independiente.

## Comprobaciones pendientes

El comando previsto para la suite del proyecto es `npm run test:all`. Las [pruebas generales](tests/), las [de Studio](apps/studio/test/) y las [de composición](packages/postproduccion/tests/) se incluyen como código de referencia. Algunas dependen de recursos locales o supuestos de la instalación original. La comprobación estática de esta edición no certifica un render, el funcionamiento de las integraciones ni una mejora del aprendizaje humano.

## Licencias

Se conservan los avisos incorporados a las [fuentes](library/fonts/), los paquetes de estilo y las [dependencias con licencia incluida](library/licenses/). Falta definir una licencia general para el código y confirmar los permisos de redistribución de los recursos. Esta instantánea no concede por sí misma permisos adicionales.
