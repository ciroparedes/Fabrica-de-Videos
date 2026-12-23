# Dos engranajes cónicos

Cabecera C++17 sin dependencias externas. Modela dos coronas idénticas de 14 a 22 dientes sobre ejes perpendiculares. Los ángulos se expresan en radianes. Para una animación mecánica ideal con giro de entrada creciente.

Usa un mismo vértice como origen. Orienta las bases locales como (−Z, Y, X) y (−X, −Y, Z). Gira cada corona por `giro(fase, salida)`. Para el diente i barre `beta` entre `raiz` y `punta`, y multiplica `rayo(beta, i*periodo ± flanco(beta))` por las dos distancias al vértice que delimitan el ancho dentado. Incluye la muestra de `toque` en el flanco positivo para representar el contacto exacto. `punto` ya incluye el giro.

En la esfera unidad, la distancia entre los puntos de contacto de ambos flancos, expresados en la misma base, debe ser inferior a 1e-10.
