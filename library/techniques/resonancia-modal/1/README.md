# Resonancia modal

Importa `resonancia.cjs` desde Node. No usa dependencias externas. La tasa predeterminada es 48 kHz. Las duraciones y retardos se expresan en segundos.

```js
const {strike, envelope, stereoWav} = require('./resonancia.cjs');
const sample = strike({seconds: 0.6, modes: [[360, 0.8, 0.065], [930, 0.4, 0.12]], noise: 0.25});
const peak = envelope(sample, 0, 1/30);
const wavBytes = stereoWav(sample, {pan: -0.15});
```

Cada modo contiene frecuencia en Hz, amplitud, tiempo de decaimiento a 1/e y fase opcional en radianes. Ajusta `pitch` para transponer todo el espectro, `attack` para redondear el inicio, `noiseTime` y `seed` para el transitorio. El ataque comienza en la primera muestra. `envelope` mide la magnitud máxima de una ventana de la onda mono. `stereoWav` recibe esa onda y devuelve un Buffer PCM de 16 bits con paneo de potencia constante entre −1 y 1. Permite una lista `echoes` de reflexiones con retardo, ganancia lineal y paneo absoluto. Normaliza el archivo al valor `peak` (0.88 por defecto). Aplica el volumen final en la mezcla.
