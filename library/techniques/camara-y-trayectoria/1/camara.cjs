'use strict';

// Órbita rígida. +Y apunta arriba y +Z hacia el observador con ángulos cero.
// El eje de profundidad y los ejes de pantalla forman una base ortonormal.
function projector({target = [0, 0, 0], distance, yaw = 0, pitch = 0, focal = 1200,
                    center = [540, 960], orthographic = false, near = 0.01}) {
  if (!(distance > 0 && focal > 0 && near > 0)) throw new RangeError('Distancias de cámara inválidas');
  const [tx, ty, tz] = target, [cx, cy] = center;
  const cyaw = Math.cos(yaw), syaw = Math.sin(yaw);
  const cp = Math.cos(pitch), sp = Math.sin(pitch);
  return ([x, y, z]) => {
    const dx = x - tx, dy = y - ty, dz = z - tz;
    const right = dx * cyaw - dz * syaw;
    const front = dx * syaw + dz * cyaw;
    const up = dy * cp - front * sp;
    const depth = distance - (dy * sp + front * cp);
    if (depth < near) return null;
    const scale = focal / (orthographic ? distance : depth);
    return {x: cx + right * scale, y: cy - up * scale, depth, scale};
  };
}

// Tiempo absoluto de pantalla → tiempo de la misma acción en todos los planos.
// Al cambiar de cámara solo se reinicia localFrame. replayFrom marca un salto deliberado.
function shotAt(frame, shots) {
  let sourceFrame = 0;
  for (let i = 0; i < shots.length; i++) {
    const shot = shots[i], next = shots[i + 1];
    if (frame < shot.at) return null;
    const rate = shot.rate ?? 1;
    if (!(rate >= 0) || (next && next.at <= shot.at)) throw new RangeError('Reloj de plano inválido');
    const replay = shot.replayFrom != null;
    if (replay) sourceFrame = shot.replayFrom;
    if (!next || frame < next.at) {
      const localFrame = frame - shot.at;
      return {shot, localFrame, sourceFrame: sourceFrame + localFrame * rate, cut: localFrame === 0, replay};
    }
    sourceFrame += (next.at - shot.at) * rate;
  }
  return null;
}

module.exports = {projector, shotAt};
