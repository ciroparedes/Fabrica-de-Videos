# Postproducción

La composición tiene puntos de entrada en [JavaScript](scripts/compose.mjs) y [Python](scripts/compose_python.py). La ruta de Remotion necesita las dependencias de desarrollo del [manifiesto](package.json) y su [archivo de bloqueo](package-lock.json). La ruta Python usa los [requisitos base](requirements.lock) y, según la técnica, los [adicionales](requirements-extra.lock).

Consulta la [preparación local](../../README.md#preparación-local), el [contrato de montaje](../../docs/contrato-montaje.md) y las [limitaciones de la instantánea](../../docs/instantanea-publica.md). Las dependencias, los navegadores, los modelos descargados y los vídeos de trabajo se instalan o generan por separado.
