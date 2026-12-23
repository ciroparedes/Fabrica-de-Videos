// Use the same local footprint for the scenery, work stations and pathfinding.
export const OFFICE_ARCHITECTURE = Object.freeze({
  story_script:    { wall: '#513a52', shade: '#302636', panel: '#85515c', trim: '#d4a775', floor: '#39434d', heights: [44, 58, 58, 44], side: [[1.98, 53], [1.16, 43], [null, 26]], mark: 'books' },
  visual_story:    { wall: '#285c69', shade: '#203e51', panel: '#3d8590', trim: '#9ed9d4', floor: '#2c414e', heights: [55, 37, 54, 37, 55], side: [[.62, 47], [.70, 13], [.52, 43], [.74, 13], [null, 10]], mark: 'frames' },
  voice_audio:     { wall: '#634333', shade: '#3c2d2b', panel: '#9b6541', trim: '#e4bb7e', floor: '#413b3d', heights: [51, 61, 57, 36], side: [[.65, 48], [.57, 57], [.62, 61], [.64, 55], [null, 23]], mark: 'sound' },
  flow_gen:        { wall: '#453e75', shade: '#2b2b56', panel: '#7262a3', trim: '#ccbaf4', floor: '#33354e', heights: [32, 48, 62, 48, 32], side: [[.46, 34], [.52, 43], [.58, 51], [.53, 39], [.45, 27], [null, 8]], mark: 'layers' },
  assets_remotion: { wall: '#304f71', shade: '#243449', panel: '#4c7190', trim: '#aecddd', floor: '#34475a', heights: [38, 47, 56, 62], side: [[1.25, 35], [.78, 49], [.70, 60], [null, 26]], mark: 'archive' },
  direction:       { wall: '#633b62', shade: '#403147', panel: '#956281', trim: '#efbbd4', floor: '#3c394e', heights: [34, 41, 48, 54, 57], side: [[.59, 34], [.58, 44], [.65, 45], [.54, 32], [null, 9]], mark: 'grade' },
  render_qa:       { wall: '#593d4a', shade: '#352d3e', panel: '#95605c', trim: '#f1a791', floor: '#383a46', heights: [61, 41, 57, 46, 61], side: [[.62, 58], [.37, 27], [.62, 56], [.38, 27], [.63, 52], [null, 18]], mark: 'rack' },
});

export const OFFICE_SIGN_SIZE = Object.freeze({ width: 130, height: 26 });
export const OFFICE_SIGN_FONT = '850 18.5px system-ui, sans-serif';

export function officeSignScale() {
  // Escala física 1:1 acoplada al edificio para evitar deformación o desfase al acercar y alejar la cámara.
  return 1;
}

const PAVILION_MONITOR = Object.freeze({ x: .87, y: .31, top: 57, width: 67, height: 31 });
const FLOW_MONITOR = Object.freeze({ x: .42, y: .31, top: 54, width: 27, height: 20 });

export function getPavilionMonitor(officeId) {
  if (officeId === 'voice_audio') return null;
  return officeId === 'flow_gen' ? FLOW_MONITOR : PAVILION_MONITOR;
}

export const VOICE_BOOTH_FOOTPRINT = Object.freeze({ x: .40, y: .20, w: 3.54, d: .92 });

export const PAVILION_DISPATCH = Object.freeze({ x: 3.23, y: 3.42, w: .64, d: .54, height: 16.5 });

export const OFFICE_SIDE_CABINET = Object.freeze({ x: .15, y: 2.56, w: .46, d: .76 });

export function themedRestStations(office) {
  const at = (x, y, role) => ({ u: x / office.gw, v: y / office.gh, role });
  return {
    workers: [at(4.18, 2.05, 'console'), at(4.18, 2.77, 'carrier')],
    supervisor: at(4.18, 1.31, 'inspector'),
  };
}

export function themedWorkStations(office) {
  const at = (x, y, role) => ({ u: x / office.gw, v: y / office.gh, role });
  return {
    workers: [at(1.18, 1.15, 'console'), at(2.31, 1.16, 'carrier')],
    supervisor: at(4.18, 1.31, 'inspector'),
  };
}

export function themedFurnitureFootprints(officeId) {
  const furniture = [
    { x: .06, y: .05, w: 3.43, d: .70 },
    { x: .06, y: .46, w: .68, d: 1.94 },
    OFFICE_SIDE_CABINET,
    PAVILION_DISPATCH,
  ];
  if (officeId === 'voice_audio') {
    const { x, y, w, d } = VOICE_BOOTH_FOOTPRINT;
    const wing = .13;
    furniture.push({ x, y, w: wing, d }, { x: x + w - wing, y, w: wing, d });
  }
  return furniture;
}

// Local equipment contact heights and intake/result types for the visual simulation.
export const PAVILION_PROCESS = Object.freeze({
  story_script:    { input: 'script_sheet', contactZ: 19.8, outputZ: 20.2 },
  visual_story:    { input: 'script_sheet', contactZ: 20.3, outputZ: 20.5 },
  voice_audio:     { input: 'script_sheet', contactZ: 19.4, outputZ: 19.6 },
  flow_gen:        { input: 'storyboard_card', contactZ: 13.4, outputZ: 15.5 },
  assets_remotion: { input: 'storyboard_card', contactZ: 20.6, outputZ: 21.1 },
  direction:       { input: 'flow_clip', contactZ: 18.2, outputZ: 18.9 },
  render_qa:       { input: 'direction_cue', contactZ: 19.1, outputZ: 20.5 },
});

export const PAVILION_CYCLE = 9.1;
export const PAVILION_DEPOSIT = 7.42;
