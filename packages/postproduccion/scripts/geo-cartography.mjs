import {existsSync} from 'node:fs';
import {mkdir, readFile, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {parseArgs} from 'node:util';
import {pathToFileURL} from 'node:url';
import {workspaceRoot} from './paths.mjs';
import {inspectSvg} from './svg-safety.mjs';

const CONTIGUOUS_MAINLAND_BBOX = {
  USA: {minLon: -127, maxLon: -65, minLat: 24, maxLat: 50, minDegArea: 0.4},
  FRA: {minLon: -6, maxLon: 10, minLat: 41, maxLat: 52, minDegArea: 0.2},
  NLD: {minLon: 3, maxLon: 8, minLat: 50.5, maxLat: 54, minDegArea: 0.05},
  DNK: {minLon: 7.5, maxLon: 16, minLat: 54.4, maxLat: 58, minDegArea: 0.05},
};

const COUNTRY_ALIASES = {
  US: 'USA',
  EEUU: 'USA',
  'ESTADOS UNIDOS': 'USA',
  'UNITED STATES': 'USA',
  'UNITED STATES OF AMERICA': 'USA',
  CN: 'CHN',
  CHINA: 'CHN',
  TW: 'TWN',
  TAIWAN: 'TWN',
  UK: 'GBR',
  'REINO UNIDO': 'GBR',
  'UNITED KINGDOM': 'GBR',
  MX: 'MEX',
  MEXICO: 'MEX',
  MÉXICO: 'MEX',
  PE: 'PER',
  PERU: 'PER',
  PERÚ: 'PER',
  ES: 'ESP',
  ESPANA: 'ESP',
  ESPAÑA: 'ESP',
  SPAIN: 'ESP',
  DE: 'DEU',
  GERMANY: 'DEU',
  ALEMANIA: 'DEU',
  JP: 'JPN',
  JAPAN: 'JPN',
  JAPON: 'JPN',
  JAPÓN: 'JPN',
  KR: 'KOR',
  'SOUTH KOREA': 'KOR',
  'COREA DEL SUR': 'KOR',
};

function normalizeKey(value) {
  return String(value ?? '')
    .trim()
    .toUpperCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

function rdpPerpendicularDistSq(pt, a, b) {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  if (dx === 0 && dy === 0) {
    const ex = pt[0] - a[0];
    const ey = pt[1] - a[1];
    return ex * ex + ey * ey;
  }
  const t = Math.max(0, Math.min(1, ((pt[0] - a[0]) * dx + (pt[1] - a[1]) * dy) / (dx * dx + dy * dy)));
  const px = a[0] + t * dx;
  const py = a[1] + t * dy;
  const rx = pt[0] - px;
  const ry = pt[1] - py;
  return rx * rx + ry * ry;
}

export function simplifyRdp(points, epsilonPx = 1.1) {
  if (!Array.isArray(points) || points.length <= 4 || epsilonPx <= 0) return points;
  const epsSq = epsilonPx * epsilonPx;
  const closed =
    points.length > 3 &&
    Math.hypot(points[0][0] - points[points.length - 1][0], points[0][1] - points[points.length - 1][1]) < 1e-4;
  const working = closed ? points.slice(0, -1) : points.slice();
  if (working.length <= 3) return points;

  function recurse(slice) {
    if (slice.length <= 2) return slice;
    let maxDistSq = -1;
    let splitIdx = 0;
    const first = slice[0];
    const last = slice[slice.length - 1];
    for (let i = 1; i < slice.length - 1; i++) {
      const dSq = rdpPerpendicularDistSq(slice[i], first, last);
      if (dSq > maxDistSq) {
        maxDistSq = dSq;
        splitIdx = i;
      }
    }
    if (maxDistSq > epsSq) {
      const left = recurse(slice.slice(0, splitIdx + 1));
      const right = recurse(slice.slice(splitIdx));
      return [...left.slice(0, -1), ...right];
    }
    return [first, last];
  }

  let AnchorIdx = 0;
  if (closed) {
    let minX = Infinity;
    let maxX = -Infinity;
    let minIdx = 0;
    let maxIdx = 0;
    for (let i = 0; i < working.length; i++) {
      if (working[i][0] < minX) {
        minX = working[i][0];
        minIdx = i;
      }
      if (working[i][0] > maxX) {
        maxX = working[i][0];
        maxIdx = i;
      }
    }
    AnchorIdx = minIdx;
    const rotated = [...working.slice(AnchorIdx), ...working.slice(0, AnchorIdx), working[AnchorIdx]];
    const splitRel = (maxIdx - AnchorIdx + working.length) % working.length;
    if (splitRel > 1 && splitRel < rotated.length - 2) {
      const halfA = recurse(rotated.slice(0, splitRel + 1));
      const halfB = recurse(rotated.slice(splitRel));
      const merged = [...halfA.slice(0, -1), ...halfB];
      return merged.length >= 4 ? merged : [...working.slice(0, 3), working[0]];
    }
  }
  const simplified = recurse(working);
  return closed ? [...simplified, simplified[0]] : simplified;
}

function makeProjector(projection, lon0, lat0) {
  const rad = Math.PI / 180;
  const lam0 = lon0 * rad;
  const phi0 = lat0 * rad;
  const cosPhi0 = Math.cos(phi0);
  const sinPhi0 = Math.sin(phi0);

  if (projection === 'mercator') {
    const y0 = Math.log(Math.tan(Math.PI / 4 + (Math.max(-82, Math.min(82, lat0)) * rad) / 2));
    return (lon, lat) => {
      const clampedLat = Math.max(-82, Math.min(82, lat));
      const x = (lon - lon0) * rad;
      const y = -(Math.log(Math.tan(Math.PI / 4 + (clampedLat * rad) / 2)) - y0);
      return [x, y];
    };
  }

  if (projection === 'azimuthal-equal-area') {
    return (lon, lat) => {
      const lam = lon * rad;
      const phi = lat * rad;
      const sinPhi = Math.sin(phi);
      const cosPhi = Math.cos(phi);
      const cosDLam = Math.cos(lam - lam0);
      const denom = Math.max(1e-5, 1 + sinPhi0 * sinPhi + cosPhi0 * cosPhi * cosDLam);
      const k = Math.sqrt(2 / denom);
      const x = k * cosPhi * Math.sin(lam - lam0);
      const y = -k * (cosPhi0 * sinPhi - sinPhi0 * cosPhi * cosDLam);
      return [x, y];
    };
  }

  return (lon, lat) => {
    const x = (lon - lon0) * cosPhi0;
    const y = -(lat - lat0);
    return [x, y];
  };
}

function extractCountryRings(feature, {includeTerritories = false} = {}) {
  const iso3 = feature.properties?.iso3;
  const geom = feature.geometry;
  const rawRings =
    geom?.type === 'Polygon'
      ? [geom.coordinates[0]]
      : geom?.type === 'MultiPolygon'
        ? geom.coordinates.map(p => p[0])
        : [];
  const rule = !includeTerritories ? CONTIGUOUS_MAINLAND_BBOX[iso3] : null;
  const filtered = [];
  for (const ring of rawRings) {
    if (!Array.isArray(ring) || ring.length < 4) continue;
    const lons = ring.map(p => p[0]);
    const lats = ring.map(p => p[1]);
    const minLon = Math.min(...lons);
    const maxLon = Math.max(...lons);
    const minLat = Math.min(...lats);
    const maxLat = Math.max(...lats);
    const degArea = (maxLon - minLon) * (maxLat - minLat);
    if (rule) {
      if (
        minLon < rule.minLon ||
        maxLon > rule.maxLon ||
        minLat < rule.minLat ||
        maxLat > rule.maxLat ||
        degArea < rule.minDegArea
      ) {
        continue;
      }
    } else if (degArea < 0.12 && rawRings.length > 1) {
      continue;
    }
    filtered.push({ring, minLon, maxLon, minLat, maxLat, degArea});
  }
  return filtered.length ? filtered : rawRings.slice(0, 1).map(ring => {
    const lons = ring.map(p => p[0]);
    const lats = ring.map(p => p[1]);
    return {
      ring,
      minLon: Math.min(...lons),
      maxLon: Math.max(...lons),
      minLat: Math.min(...lats),
      maxLat: Math.max(...lats),
      degArea: 1,
    };
  });
}

function projectRingSet(ringEntries, {projection, boxX, boxY, boxW, boxH, padRatio = 0.07, simplifyPx = 1.1}) {
  const minLon = Math.min(...ringEntries.map(r => r.minLon));
  const maxLon = Math.max(...ringEntries.map(r => r.maxLon));
  const minLat = Math.min(...ringEntries.map(r => r.minLat));
  const maxLat = Math.max(...ringEntries.map(r => r.maxLat));
  const lon0 = (minLon + maxLon) * 0.5;
  const lat0 = (minLat + maxLat) * 0.5;
  const proj = makeProjector(projection, lon0, lat0);

  let uMinX = Infinity;
  let uMaxX = -Infinity;
  let uMinY = Infinity;
  let uMaxY = -Infinity;
  const unscaledRings = ringEntries.map(entry => {
    const pts = entry.ring.map(([lon, lat]) => {
      const [ux, uy] = proj(lon, lat);
      if (ux < uMinX) uMinX = ux;
      if (ux > uMaxX) uMaxX = ux;
      if (uy < uMinY) uMinY = uy;
      if (uy > uMaxY) uMaxY = uy;
      return [ux, uy];
    });
    return {...entry, pts};
  });

  const spanX = Math.max(1e-6, uMaxX - uMinX);
  const spanY = Math.max(1e-6, uMaxY - uMinY);
  const innerW = boxW * (1 - padRatio * 2);
  const innerH = boxH * (1 - padRatio * 2);
  const scale = Math.min(innerW / spanX, innerH / spanY);
  const uCx = (uMinX + uMaxX) * 0.5;
  const uCy = (uMinY + uMaxY) * 0.5;
  const cx = boxX + boxW * 0.5;
  const cy = boxY + boxH * 0.5;

  const toScreen = (lon, lat) => {
    const [ux, uy] = proj(lon, lat);
    return [Number((cx + (ux - uCx) * scale).toFixed(1)), Number((cy + (uy - uCy) * scale).toFixed(1))];
  };

  let pMinX = Infinity;
  let pMaxX = -Infinity;
  let pMinY = Infinity;
  let pMaxY = -Infinity;
  const pathsByIso = new Map();

  for (const entry of unscaledRings) {
    const rawScreen = entry.pts.map(([ux, uy]) => [cx + (ux - uCx) * scale, cy + (uy - uCy) * scale]);
    const simp = simplifyRdp(rawScreen, simplifyPx).map(([x, y]) => [Number(x.toFixed(1)), Number(y.toFixed(1))]);
    if (simp.length < 4) continue;
    for (const [x, y] of simp) {
      if (x < pMinX) pMinX = x;
      if (x > pMaxX) pMaxX = x;
      if (y < pMinY) pMinY = y;
      if (y > pMaxY) pMaxY = y;
    }
    const d = `M ${simp[0][0]} ${simp[0][1]} ` + simp.slice(1).map(([x, y]) => `L ${x} ${y}`).join(' ') + ' Z';
    const list = pathsByIso.get(entry.iso3) ?? [];
    list.push(d);
    pathsByIso.set(entry.iso3, list);
  }

  return {
    toScreen,
    pathsByIso,
    bbox: [
      Number(pMinX.toFixed(1)),
      Number(pMinY.toFixed(1)),
      Number(pMaxX.toFixed(1)),
      Number(pMaxY.toFixed(1)),
    ],
  };
}

export async function buildGeoCartography({
  countries,
  projection = 'equirect-cos',
  fit = '760x540',
  simplifyPx = 1.1,
  hubs = [],
  mode = 'auto',
  includeTerritories = false,
  stroke = '#E6EAF2',
  fill = 'rgba(230,234,242,0.08)',
  strokeWidth = 2.4,
  outFile,
  outTsFile = null,
  projectRoot = workspaceRoot,
} = {}) {
  if (!['equirect-cos', 'mercator', 'azimuthal-equal-area'].includes(projection)) {
    throw new Error(`Unsupported --projection "${projection}". Use equirect-cos, mercator, or azimuthal-equal-area.`);
  }
  const fitMatch = /^(\d+)x(\d+)$/i.exec(String(fit).trim());
  if (!fitMatch) throw new Error(`Invalid --fit "${fit}". Expected "<width>x<height>", e.g. 760x540.`);
  const width = Math.max(64, Number(fitMatch[1]));
  const height = Math.max(64, Number(fitMatch[2]));

  const geoFile = path.join(projectRoot, 'library/geo/countries-110m.geojson');
  const hubsFile = path.join(projectRoot, 'library/geo/world-hubs.json');
  if (!existsSync(geoFile)) throw new Error(`Missing Natural Earth dataset at ${geoFile}`);

  const geo = JSON.parse(await readFile(geoFile, 'utf8'));
  const hubsCatalog = existsSync(hubsFile) ? JSON.parse(await readFile(hubsFile, 'utf8')).hubs ?? [] : [];

  const requestedList = (Array.isArray(countries) ? countries : String(countries ?? '').split(','))
    .map(s => s.trim())
    .filter(Boolean);
  if (!requestedList.length) throw new Error('Pass at least one country code or name via --countries.');

  const resolvedFeatures = requestedList.map(token => {
    const norm = normalizeKey(token);
    const aliasIso = COUNTRY_ALIASES[norm] ?? norm;
    const found = geo.features.find(f => {
      const p = f.properties ?? {};
      return (
        normalizeKey(p.iso3) === aliasIso ||
        normalizeKey(p.iso2) === aliasIso ||
        normalizeKey(p.name) === norm ||
        normalizeKey(p.nameEs) === norm
      );
    });
    if (!found) throw new Error(`Country "${token}" not found in Natural Earth catalog.`);
    return found;
  });

  const allEntries = [];
  for (const feat of resolvedFeatures) {
    const iso3 = feat.properties.iso3;
    const rings = extractCountryRings(feat, {includeTerritories});
    for (const r of rings) allEntries.push({...r, iso3, name: feat.properties.name, nameEs: feat.properties.nameEs});
  }

  const totalLonSpan = Math.max(...allEntries.map(r => r.maxLon)) - Math.min(...allEntries.map(r => r.minLon));
  const effectiveMode =
    mode === 'auto' ? (resolvedFeatures.length > 1 && totalLonSpan >= 95 ? 'separate' : 'world') : mode;

  const countriesOutput = {};
  const projectorsByIso = new Map();

  if (effectiveMode === 'separate' && resolvedFeatures.length > 1) {
    const slotW = width / resolvedFeatures.length;
    resolvedFeatures.forEach((feat, idx) => {
      const iso3 = feat.properties.iso3;
      const entries = allEntries.filter(e => e.iso3 === iso3);
      const tile = projectRingSet(entries, {
        projection,
        boxX: idx * slotW,
        boxY: 0,
        boxW: slotW,
        boxH: height,
        padRatio: 0.08,
        simplifyPx,
      });
      const localTile = projectRingSet(entries, {
        projection,
        boxX: 0,
        boxY: 0,
        boxW: 440,
        boxH: 340,
        padRatio: 0.08,
        simplifyPx,
      });
      projectorsByIso.set(iso3, {stage: tile.toScreen, local: localTile.toScreen});
      const paths = tile.pathsByIso.get(iso3) ?? [];
      const localPaths = localTile.pathsByIso.get(iso3) ?? [];
      countriesOutput[iso3] = {
        iso3,
        name: feat.properties.name,
        nameEs: feat.properties.nameEs,
        paths,
        outlinePath: paths.join(' '),
        localWidth: 440,
        localHeight: 340,
        localPaths,
        localOutlinePath: localPaths.join(' '),
        bbox: tile.bbox,
        centroid: [
          Number(((tile.bbox[0] + tile.bbox[2]) * 0.5).toFixed(1)),
          Number(((tile.bbox[1] + tile.bbox[3]) * 0.5).toFixed(1)),
        ],
      };
    });
  } else {
    const unified = projectRingSet(allEntries, {
      projection,
      boxX: 0,
      boxY: 0,
      boxW: width,
      boxH: height,
      padRatio: 0.07,
      simplifyPx,
    });
    for (const feat of resolvedFeatures) {
      const iso3 = feat.properties.iso3;
      const entries = allEntries.filter(e => e.iso3 === iso3);
      const localTile = projectRingSet(entries, {
        projection,
        boxX: 0,
        boxY: 0,
        boxW: 440,
        boxH: 340,
        padRatio: 0.08,
        simplifyPx,
      });
      projectorsByIso.set(iso3, {stage: unified.toScreen, local: localTile.toScreen});
      const paths = unified.pathsByIso.get(iso3) ?? [];
      const localPaths = localTile.pathsByIso.get(iso3) ?? [];
      const coords = paths.flatMap(d => [...d.matchAll(/-?\d+(?:\.\d+)?/g)].map(m => Number(m[0])));
      const xs = coords.filter((_, i) => i % 2 === 0);
      const ys = coords.filter((_, i) => i % 2 === 1);
      const bbox = xs.length
        ? [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]
        : unified.bbox;
      countriesOutput[iso3] = {
        iso3,
        name: feat.properties.name,
        nameEs: feat.properties.nameEs,
        paths,
        outlinePath: paths.join(' '),
        localWidth: 440,
        localHeight: 340,
        localPaths,
        localOutlinePath: localPaths.join(' '),
        bbox,
        centroid: [Number(((bbox[0] + bbox[2]) * 0.5).toFixed(1)), Number(((bbox[1] + bbox[3]) * 0.5).toFixed(1))],
      };
    }
  }

  const requestedHubs = (Array.isArray(hubs) ? hubs : String(hubs ?? '').split(','))
    .map(s => s.trim())
    .filter(Boolean);
  const hubsOutput = {};
  for (const hubToken of requestedHubs) {
    const norm = normalizeKey(hubToken);
    const hub = hubsCatalog.find(
      h => normalizeKey(h.id) === norm || normalizeKey(h.name) === norm,
    );
    if (!hub) throw new Error(`Hub "${hubToken}" not found in library/geo/world-hubs.json.`);
    const projEntry = projectorsByIso.get(hub.country) ?? [...projectorsByIso.values()][0];
    const [sx, sy] = projEntry.stage(hub.lon, hub.lat);
    const [lx, ly] = projEntry.local(hub.lon, hub.lat);
    hubsOutput[hub.id] = {
      id: hub.id,
      name: hub.name,
      country: hub.country,
      lon: hub.lon,
      lat: hub.lat,
      x: sx,
      y: sy,
      localX: lx,
      localY: ly,
    };
  }

  const svgPathsXml = Object.values(countriesOutput)
    .flatMap(c =>
      c.paths.map(
        d =>
          `  <path data-country="${c.iso3}" d="${d}" fill="${fill}" stroke="${stroke}" stroke-width="${strokeWidth}" stroke-linejoin="round" stroke-linecap="round"/>`,
      ),
    )
    .join('\n');
  const svgXml = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">\n${svgPathsXml}\n</svg>\n`;

  let resolvedSvgPath = null;
  if (outFile) {
    resolvedSvgPath = path.resolve(outFile);
    await mkdir(path.dirname(resolvedSvgPath), {recursive: true});
    await writeFile(resolvedSvgPath, svgXml, 'utf8');
    await inspectSvg(resolvedSvgPath);
  }

  let resolvedTsPath = null;
  if (outTsFile) {
    resolvedTsPath = path.resolve(outTsFile);
    await mkdir(path.dirname(resolvedTsPath), {recursive: true});
    const tsPayload = {
      width,
      height,
      projection,
      mode: effectiveMode,
      countries: countriesOutput,
      hubs: hubsOutput,
    };
    const tsSource = `// Generated from Natural Earth CC0 via \`npm run fabrica -- assets geo\`\nexport const GEO_CARTOGRAPHY = ${JSON.stringify(tsPayload, null, 2)} as const;\nexport default GEO_CARTOGRAPHY;\n`;
    await writeFile(resolvedTsPath, tsSource, 'utf8');
  }

  return {
    ok: true,
    file: resolvedSvgPath,
    tsFile: resolvedTsPath,
    width,
    height,
    projection,
    mode: effectiveMode,
    countries: Object.keys(countriesOutput),
    hubs: hubsOutput,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const {values} = parseArgs({
    options: {
      countries: {type: 'string'},
      projection: {type: 'string', default: 'equirect-cos'},
      fit: {type: 'string', default: '760x540'},
      simplify: {type: 'string', default: '1.1'},
      hubs: {type: 'string', default: ''},
      mode: {type: 'string', default: 'auto'},
      'include-territories': {type: 'boolean', default: false},
      out: {type: 'string'},
      'out-ts': {type: 'string'},
    },
  });
  buildGeoCartography({
    countries: values.countries,
    projection: values.projection,
    fit: values.fit,
    simplifyPx: Number(values.simplify ?? 1.1),
    hubs: values.hubs,
    mode: values.mode,
    includeTerritories: Boolean(values['include-territories']),
    outFile: values.out,
    outTsFile: values['out-ts'] ?? null,
  })
    .then(res => console.log(JSON.stringify(res, null, 2)))
    .catch(err => {
      console.error(JSON.stringify({error: err.message}));
      process.exitCode = 1;
    });
}
