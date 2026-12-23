/**
 * Catálogo declarativo y extensible de la Fábrica Autónoma de Videos.
 *
 * Dos secuencias de cuatro oficinas alrededor de una plaza peatonal abierta,
 * con receptores inalámbricos en ambos cantos de la Torre de Control.
 */

export const OFFICE_STATES = Object.freeze({
  IDLE: 'idle',
  ACTIVE: 'active',
  FINALIZING: 'finalizing',
  COMPLETED: 'completed',
  ERROR: 'error',
});

export function isOfficeWorking(state) {
  return state === OFFICE_STATES.ACTIVE || state === OFFICE_STATES.FINALIZING;
}

export const TIMELINE_TRACKS = Object.freeze([
  {
    id: 'video',
    label: 'Video / Escenas',
    shortLabel: 'Video',
    accent: '#a78bfa',
  },
  {
    id: 'audio',
    label: 'Audio (Voz 1.0x + SFX)',
    shortLabel: 'Audio',
    accent: '#fbbf24',
  },
  {
    id: 'text',
    label: 'Investigación, Guion y Subtítulos',
    shortLabel: 'Guion',
    accent: '#38bdf8',
  },
  {
    id: 'graphics',
    label: 'Recursos visuales',
    shortLabel: 'Rec.',
    accent: '#60a5fa',
  },
  {
    id: 'transitions',
    label: 'Dirección y Cortes',
    shortLabel: 'Cortes',
    accent: '#f472b6',
  },
]);

// Cada oficina entrega por el canto de Video que mira a su lado de la plaza.
export const DOCK_PORTS = Object.freeze([
  { channel: 0, officeId: 'story_script', code: 'TXT', trackId: 'text', accent: '#38bdf8', edge: 'left', position: 0.17 },
  { channel: 1, officeId: 'voice_audio', code: 'AUD', trackId: 'audio', accent: '#fbbf24', edge: 'left', position: 0.39 },
  { channel: 2, officeId: 'visual_story', code: 'BRD', trackId: 'video', accent: '#22d3ee', edge: 'left', position: 0.61 },
  { channel: 3, officeId: 'flow_gen', code: 'FLW', trackId: 'video', accent: '#a78bfa', edge: 'left', position: 0.83 },
  { channel: 4, officeId: 'montage_edit', code: 'MNT', trackId: 'video', accent: '#34d399', edge: 'right', position: 0.17 },
  { channel: 5, officeId: 'assets_remotion', code: 'GFX', trackId: 'graphics', accent: '#60a5fa', edge: 'right', position: 0.39 },
  { channel: 6, officeId: 'direction', code: 'DIR', trackId: 'transitions', accent: '#f472b6', edge: 'right', position: 0.61 },
  { channel: 7, officeId: 'render_qa', code: 'OUT', trackId: 'video', accent: '#ff5e3a', edge: 'right', position: 0.83 },
]);

export const MATERIAL_SPECS = Object.freeze({
  script_sheet: {
    id: 'script_sheet',
    label: 'Dossiers de investigación y guion',
    color: '#38bdf8',
    glow: 'rgba(56, 189, 248, 0.52)',
    targetTrack: 'text',
    baseSpeed: 0.27,
  },
  storyboard_card: {
    id: 'storyboard_card',
    label: 'Tarjetas de storyboard 9:16',
    color: '#22d3ee',
    glow: 'rgba(34, 211, 238, 0.52)',
    targetTrack: 'video',
    baseSpeed: 0.28,
  },
  audio_wave: {
    id: 'audio_wave',
    label: 'Ondas 3D de voz y audio',
    color: '#fbbf24',
    glow: 'rgba(251, 191, 36, 0.56)',
    targetTrack: 'audio',
    baseSpeed: 0.3,
  },
  flow_clip: {
    id: 'flow_clip',
    label: 'Tiras de clips Flow',
    color: '#a78bfa',
    glow: 'rgba(167, 139, 250, 0.58)',
    targetTrack: 'video',
    baseSpeed: 0.29,
  },
  montage_segment: {
    id: 'montage_segment',
    label: 'Segmentos de montaje sincronizado',
    color: '#34d399',
    glow: 'rgba(52, 211, 153, 0.56)',
    targetTrack: 'video',
    baseSpeed: 0.31,
  },
  remotion_asset: {
    id: 'remotion_asset',
    label: 'Capas y elementos visuales',
    color: '#60a5fa',
    glow: 'rgba(96, 165, 250, 0.58)',
    targetTrack: 'graphics',
    baseSpeed: 0.3,
  },
  direction_cue: {
    id: 'direction_cue',
    label: 'Marcadores de dirección y polaridad',
    color: '#f472b6',
    glow: 'rgba(244, 114, 182, 0.56)',
    targetTrack: 'transitions',
    baseSpeed: 0.32,
  },
  render_frame: {
    id: 'render_frame',
    label: 'Fotogramas renderizados 1080×1920',
    color: '#ff5e3a',
    glow: 'rgba(255, 94, 58, 0.62)',
    targetTrack: 'video',
    baseSpeed: 0.34,
  },
});

// Centros de los cuatro pares, sobre la plaza continua.
function officeSite(x, y) {
  return { cx: (y / 11 + x / 26) / 2, cy: (y / 11 - x / 26) / 2, gw: 4.90, gh: 4.36 };
}

export const OFFICES_CATALOG = Object.freeze([
  {
    id: 'story_script',
    order: 1,
    channel: 0,
    sector: 'Etapa 0 · Investigación',
    name: 'Investigación y Guion',
    shortName: 'Investigación',
    subtitle: 'Radar EN/ZH, anti-repetición, fuentes y guion 1–10 min',
    bentoStage: 'investigacion',
    accent: '#38bdf8',
    floorTint: '#111c2b',
    ...officeSite(418, 249),
    wallZ: 56,
    dependsOn: [],
    materialType: 'script_sheet',
    targetTrack: 'text',
    baseWorkers: 3,
    maxWorkers: 5,
    supervisorName: 'Sup. Investigación',
    robotActivityLabel: 'Investigando radar EN/ZH, fuentes y redactando guion',
  },
  {
    id: 'voice_audio',
    order: 2,
    channel: 1,
    sector: 'Nivel 1 · Sonido',
    name: 'Voz y Audio',
    shortName: 'Voz y Audio',
    subtitle: 'Cabina de locución 1.0x, formas de onda y SFX',
    bentoStage: 'textos',
    accent: '#fbbf24',
    floorTint: '#201a11',
    ...officeSite(171, 484),
    wallZ: 56,
    dependsOn: ['story_script'],
    materialType: 'audio_wave',
    targetTrack: 'audio',
    baseWorkers: 3,
    maxWorkers: 5,
    supervisorName: 'Sup. Audio',
    robotActivityLabel: 'Sintetizando voz 1.0x y espectrogramas',
  },
  {
    id: 'visual_story',
    order: 3,
    channel: 2,
    sector: 'Nivel 2 · Planificación',
    name: 'Narrativa',
    shortName: 'Narrativa',
    subtitle: 'Dirección de imagen, voz y sonido',
    bentoStage: 'historia',
    accent: '#22d3ee',
    floorTint: '#101f26',
    ...officeSite(171, 719),
    wallZ: 56,
    dependsOn: ['story_script', 'voice_audio'],
    materialType: 'storyboard_card',
    targetTrack: 'video',
    baseWorkers: 3,
    maxWorkers: 5,
    supervisorName: 'Sup. Storyboard',
    robotActivityLabel: 'Ensayando la acción y el sonido de cada secuencia',
  },
  {
    id: 'flow_gen',
    order: 4,
    channel: 3,
    sector: 'Nivel 3 · Generación',
    name: 'Generación con Flow',
    shortName: 'Lab Flow',
    subtitle: 'Tomas de video 9:16 y validación fonética wav2vec2',
    bentoStage: 'flow',
    accent: '#a78bfa',
    floorTint: '#191429',
    ...officeSite(355, 954),
    wallZ: 58,
    dependsOn: ['visual_story'],
    materialType: 'flow_clip',
    targetTrack: 'video',
    baseWorkers: 4,
    maxWorkers: 6,
    supervisorName: 'Sup. Flow',
    robotActivityLabel: 'Generando tomas de Ciro y validando sincronía',
  },
  {
    id: 'montage_edit',
    order: 5,
    channel: 4,
    sector: 'Nivel 4 · Edición',
    name: 'Montaje y Edición',
    shortName: 'Montaje',
    subtitle: 'Sincronización de clips, voz maestra y cortes base',
    bentoStage: 'produccion',
    accent: '#34d399',
    floorTint: '#10201b',
    ...officeSite(1282, 249),
    wallZ: 56,
    dependsOn: ['flow_gen'],
    materialType: 'montage_segment',
    targetTrack: 'video',
    baseWorkers: 3,
    maxWorkers: 5,
    supervisorName: 'Sup. Montaje',
    robotActivityLabel: 'Ensamblando escenas en línea de tiempo maestra',
  },
  {
    id: 'assets_remotion',
    order: 6,
    channel: 5,
    sector: 'Nivel 5 · Recursos',
    name: 'Recursos y animación',
    shortName: 'Recursos',
    subtitle: 'Recortes, capas, ilustraciones y escenas animadas',
    bentoStage: 'documentos',
    accent: '#60a5fa',
    floorTint: '#121b2d',
    ...officeSite(1529, 484),
    wallZ: 56,
    dependsOn: ['montage_edit'],
    materialType: 'remotion_asset',
    targetTrack: 'graphics',
    baseWorkers: 4,
    maxWorkers: 6,
    supervisorName: 'Sup. Recursos',
    robotActivityLabel: 'Preparando recortes y capas de animación',
  },
  {
    id: 'direction',
    order: 7,
    channel: 6,
    sector: 'Nivel 5 · Dirección',
    name: 'Oficina de Dirección',
    shortName: 'Dirección',
    subtitle: 'Estilo visual, ritmo narrativo, polaridad y editorial.json',
    bentoStage: 'documentos',
    accent: '#f472b6',
    floorTint: '#241422',
    ...officeSite(1529, 719),
    wallZ: 58,
    dependsOn: ['montage_edit'],
    materialType: 'direction_cue',
    targetTrack: 'transitions',
    baseWorkers: 3,
    maxWorkers: 5,
    supervisorName: 'Robot Director',
    robotActivityLabel: 'Dirigiendo ritmo, polaridad y cortes editoriales',
  },
  {
    id: 'render_qa',
    order: 8,
    channel: 7,
    sector: 'Nivel 6 · Calidad',
    name: 'Renderizado y QA',
    shortName: 'Render y QA',
    subtitle: 'Compilación 1080×1920, auditoría visual y portada final',
    bentoStage: 'postproduccion',
    accent: '#ff5e3a',
    floorTint: '#261412',
    ...officeSite(1345, 954),
    wallZ: 60,
    dependsOn: ['direction', 'assets_remotion'],
    materialType: 'render_frame',
    targetTrack: 'video',
    baseWorkers: 4,
    maxWorkers: 6,
    supervisorName: 'Sup. QA & Render',
    robotActivityLabel: 'Renderizando MP4 final y auditando fotogramas',
  },
]);

export const ASSEMBLY_DOCK = Object.freeze({ x: 738, y: 216, width: 224 });

const foundationWidth = 432;
export const ASSEMBLY_FOUNDATION = Object.freeze({
  x: ASSEMBLY_DOCK.x + (ASSEMBLY_DOCK.width - foundationWidth) / 2,
  y: ASSEMBLY_DOCK.y + ASSEMBLY_DOCK.width * 16 / 9 + 27,
  width: foundationWidth,
  height: foundationWidth * 304 / 1260,
});

export const ASSEMBLY_CONSOLE = Object.freeze({
  x: ASSEMBLY_FOUNDATION.x + ASSEMBLY_FOUNDATION.width * .74,
  y: ASSEMBLY_FOUNDATION.y + ASSEMBLY_FOUNDATION.height + 15,
});

export const DELIVERY_CELEBRATION_DURATION = 3.2;

const cradleWidth = 134;
export const DELIVERY_CRADLE = Object.freeze({
  width: cradleWidth,
  height: cradleWidth * 150 / 820,
  groundAnchor: .90,
  grooveAnchor: .34,
});

const fileWidth = 104;
const fileHeight = fileWidth * 280 / 600;
export const DELIVERY_VIDEO_FILE = Object.freeze({
  offsetX: -fileWidth / 2,
  offsetY: (DELIVERY_CRADLE.grooveAnchor - DELIVERY_CRADLE.groundAnchor) * DELIVERY_CRADLE.height - fileHeight + 1,
  width: fileWidth,
  height: fileHeight,
});

// Extensión de la panorámica y de la malla de tránsito. El pavimento continúa fuera de ella.
export const CAMPUS_OUTLINE = Object.freeze([
  [10, 135], [290, 62], [1410, 62], [1690, 135], [1790, 445], [1775, 802],
  [1570, 1057], [1160, 1105], [540, 1105], [130, 1057], [-75, 802], [-90, 445],
]);

export const PLAZA_CHARGING_PADS = Object.freeze([[1111, 568], [1173, 584]]);

export const PLAZA_REST_POINTS = Object.freeze([
  [349, 347], [78, 572], [74, 811], [282, 1038],
  [1172, 346], [1419, 574], [1555, 812], [1222, 1038],
]);

// Los identificadores de relevo son parte de los eventos existentes.
export const SUPERVISOR_CORRIDORS = Object.freeze([
  { id: 'c_story_to_visual', from: 'story_script', to: 'visual_story' },
  { id: 'c_story_to_voice', from: 'story_script', to: 'voice_audio' },
  { id: 'c_voice_to_visual', from: 'voice_audio', to: 'visual_story' },
  { id: 'c_voice_to_flow', from: 'voice_audio', to: 'flow_gen' },
  { id: 'c_visual_to_flow', from: 'visual_story', to: 'flow_gen' },
  { id: 'c_flow_to_montage', from: 'flow_gen', to: 'montage_edit' },
  { id: 'c_montage_to_assets', from: 'montage_edit', to: 'assets_remotion' },
  { id: 'c_montage_to_direction', from: 'montage_edit', to: 'direction' },
  { id: 'c_direction_to_render', from: 'direction', to: 'render_qa' },
  { id: 'c_assets_to_render', from: 'assets_remotion', to: 'render_qa' },
]);

export function getOfficeById(officeId, catalog = OFFICES_CATALOG) {
  return catalog.find((o) => o.id === officeId) || null;
}

export function getDockPortForOffice(officeId) {
  return DOCK_PORTS.find((p) => p.officeId === officeId) || DOCK_PORTS[0];
}

export function findCorridor(fromId, toId, corridors = SUPERVISOR_CORRIDORS) {
  return corridors.find((c) => c.from === fromId && c.to === toId) || null;
}

export function getTrackIndex(trackId) {
  const idx = TIMELINE_TRACKS.findIndex((t) => t.id === trackId);
  return idx >= 0 ? idx : 0;
}
