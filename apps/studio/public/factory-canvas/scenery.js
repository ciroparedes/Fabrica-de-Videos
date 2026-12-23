import { DELIVERY_CRADLE } from './catalog.js';

// Puntos de apoyo en las piezas recortadas, medidos desde su esquina superior izquierda.
const ANCHORS = {
  'voice-booth': [165 / 820, 264 / 428],
  'flow-gantry': [.51, .87],
  'flow-mark': [.50, .50],
  'storyboard-desk': [.51, .84],
  'montage-workbench': [.506, .34],
  'delivery-cradle': [.50, DELIVERY_CRADLE.groundAnchor],
  'plaza-tree': [.49, .93],
  'plaza-bench': [.51, .84],
  'plaza-planter': [.52, .86],
  'plaza-lounge': [.52, .90],
  'plaza-garden': [.50, .91],
  'plaza-table': [.50, .86],
};

const images = new Map();

function sceneryImage(name) {
  if (typeof Image !== 'function') return null;
  let image = images.get(name);
  if (!image) {
    image = new Image();
    image.decoding = 'async';
    // Recurso gráfico opcional omitido en la edición pública.
    images.set(name, image);
  }
  return image.complete && image.naturalWidth > 0 ? image : null;
}

export function drawScenery(ctx, name, x, y, width, {
  flipped = false, heightScale = 1, shear = 0, opacity = 1,
} = {}) {
  const image = sceneryImage(name);
  if (!image) return null;

  const [anchorX, anchorY] = ANCHORS[name];
  const height = width * image.naturalHeight / image.naturalWidth * heightScale;
  const left = -width * anchorX;
  const top = -height * anchorY;
  ctx.save();
  ctx.transform(flipped ? -1 : 1, flipped ? -shear : shear, 0, 1, x, y);
  ctx.globalAlpha *= opacity;
  ctx.drawImage(image, left, top, width, height);
  ctx.restore();
  return { x: x + (flipped ? -left - width : left), y: y + top, width, height };
}
