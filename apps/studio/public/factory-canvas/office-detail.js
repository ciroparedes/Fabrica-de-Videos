import { ISO_HALF_W } from './iso-math.js';

function smoothRange(value, start, end) {
  const t = Math.max(0, Math.min(1, (value - start) / (end - start)));
  return t * t * (3 - 2 * t);
}

export function getOfficeDetail(office, zoom) {
  const width = (office.gw + office.gh) * ISO_HALF_W * zoom;
  return {
    width,
    desk: smoothRange(width, 97, 165),
    equipment: smoothRange(width, 170, 235),
    activity: smoothRange(width, 196, 315),
    fine: smoothRange(width, 318, 460),
  };
}
