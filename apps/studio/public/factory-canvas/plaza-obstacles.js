import { ASSEMBLY_CONSOLE, ASSEMBLY_FOUNDATION, DELIVERY_CRADLE, PLAZA_CHARGING_PADS } from './catalog.js';

export const PLAZA_LANDMARKS = Object.freeze([
  { id: 'northwest-planter', kind: 'widePlanter', x: 544, y: 149, rx: 62, ry: 19 },
  { id: 'northeast-planter', kind: 'widePlanter', x: 1156, y: 149, rx: 62, ry: 19 },
  { id: 'west-planter', kind: 'shortPlanter', x: 42, y: 629, rx: 35, ry: 15 },
  { id: 'east-planter', kind: 'shortPlanter', x: 1658, y: 629, rx: 35, ry: 15 },
  { id: 'southwest-planter', kind: 'widePlanter', x: 560, y: 1024, rx: 63, ry: 19 },
  { id: 'southeast-planter', kind: 'widePlanter', x: 1140, y: 1024, rx: 63, ry: 19 },
].map(planter => Object.freeze({ ...planter, shape: 'box' })));

export const PLAZA_FURNITURE = Object.freeze([
  { id: 'north-tree', kind: 'tree', x: 850, y: 109, rx: 35, ry: 18 },
  { id: 'west-tree', kind: 'tree', x: 87, y: 294, rx: 30, ry: 15 },
  { id: 'east-tree', kind: 'tree', x: 1613, y: 294, rx: 30, ry: 15 },
  { id: 'southwest-tree', kind: 'tree', x: 179, y: 923, rx: 33, ry: 18 },
  { id: 'southeast-tree', kind: 'tree', x: 1521, y: 923, rx: 33, ry: 18 },
  { id: 'west-bench-one', kind: 'bench', x: 471, y: 544, rx: 37, ry: 16, flip: true, rider: 'worker' },
  { id: 'west-bench-two', kind: 'bench', x: 564, y: 541, rx: 37, ry: 16, rider: 'supervisor' },
  { id: 'west-table', kind: 'table', x: 519, y: 574, rx: 24, ry: 12 },
  { id: 'east-bench', kind: 'bench', x: 1147, y: 524, rx: 37, ry: 16 },
  { id: 'south-planter', kind: 'garden', x: 850, y: 815, rx: 34, ry: 16 },
  { id: 'south-west-seat', kind: 'curvedSeat', x: 787, y: 810, rx: 29, ry: 17, rider: 'worker' },
  { id: 'south-east-seat', kind: 'curvedSeat', x: 913, y: 810, rx: 29, ry: 17, flip: true, rider: 'supervisor' },
].map(item => Object.freeze({ ...item, shape: item.kind === 'bench' ? 'box' : 'ellipse' })));

export const PLAZA_OBSTACLES = Object.freeze([
  ...PLAZA_LANDMARKS,
  ...PLAZA_FURNITURE,
  ...PLAZA_CHARGING_PADS.map(([x, y], index) => Object.freeze({
    id: `charging-pad-${index + 1}`, shape: 'box', x, y, rx: 24, ry: 11,
  })),
  Object.freeze({
    id: 'video-base', shape: 'ellipse',
    x: ASSEMBLY_FOUNDATION.x + ASSEMBLY_FOUNDATION.width / 2,
    y: ASSEMBLY_FOUNDATION.y + ASSEMBLY_FOUNDATION.height * .71,
    rx: ASSEMBLY_FOUNDATION.width * .48,
    ry: ASSEMBLY_FOUNDATION.height * .27,
  }),
  Object.freeze({ id: 'video-console', shape: 'box', ...ASSEMBLY_CONSOLE, rx: DELIVERY_CRADLE.width / 2, ry: 12 }),
]);
