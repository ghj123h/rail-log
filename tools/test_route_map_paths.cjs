"use strict";
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// Mount the shared component, so this checks the paths used by both detail
// pages and the network map without exporting a separate test implementation.
class Node {
  constructor(tagName = 'div') {
    Object.assign(this, {tagName, attributes: {}, children: [], dataset: {},
      style: {}, textContent: '', clientWidth: 1100, clientHeight: 600});
    this.classList = {add() {}, remove() {}};
  }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  getAttribute(name) { return this.attributes[name] ?? null; }
  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this.children = children; }
  addEventListener() {}
  getBBox() { return {x: 0, y: -11, width: this.textContent.length * 13, height: 16}; }
}
const walk = node => [node, ...node.children.flatMap(walk)];
const component = fs.readFileSync(path.join(__dirname, '../assets/route-map.js'), 'utf8');
const PATH_SCALE = 1e5;
const project = ([lon, lat]) => [lon * Math.PI / 180, -Math.log(Math.tan(Math.PI / 4 + lat * Math.PI / 360))];
const f32Key = coordinate => coordinate.split(',').map(value => Math.fround(Number(value))).join(',');
const routeCenter = route => {
  const coordinates = route.segments.flat().map(project)
    .concat(route.stations.map(station => project([station.lon, station.lat])))
    .concat(route.stations.flatMap(station => (station.platform?.corners || []).map(project)));
  const extent = coordinates.reduce(
    (box, [x, y]) => [Math.min(box[0], x), Math.min(box[1], y), Math.max(box[2], x), Math.max(box[3], y)],
    [Infinity, Infinity, -Infinity, -Infinity]
  );
  return [(extent[0] + extent[2]) / 2, (extent[1] + extent[3]) / 2];
};
const serialized = (point, origin) => {
  const [x, y] = project(point);
  return [((x - origin[0]) * PATH_SCALE).toFixed(4), ((y - origin[1]) * PATH_SCALE).toFixed(4)].join(',');
};

function parseSubpaths(d, label = 'path') {
  if (!d) return [];
  const commands = [...d.matchAll(/([ML])(-?\d+\.\d+,-?\d+\.\d+)/g)];
  assert.equal(commands.map(match => match[0]).join(''), d, `${label}: parse the complete path`);
  const subpaths = [];
  for (const [, command, coordinate] of commands) {
    if (command === 'M') subpaths.push([]);
    assert.ok(subpaths.length, `${label}: each subpath starts with M`);
    const points = subpaths.at(-1);
    if (command === 'L') {
      assert.notEqual(coordinate, points.at(-1), `${label}: no zero-length string L command`);
      assert.notEqual(f32Key(coordinate), f32Key(points.at(-1)), `${label}: no zero-length float32 L command`);
    }
    points.push(coordinate);
  }
  return subpaths;
}

async function mountRoute(route, extra = {}) {
  const before = JSON.stringify(route);
  const nodes = new Map(['route-map', 'map-message', 'map-zoom-in', 'map-zoom-out', 'map-reset']
    .map(id => [id, new Node()]));
  const context = vm.createContext({
    window: {
      ROUTE_BASEMAP: extra.basemap || {features: []},
      ROUTE_RIVERS: extra.rivers || {features: []}
    },
    document: {getElementById: id => nodes.get(id), createElementNS: (_, tag) => new Node(tag)},
    ResizeObserver: class {observe() {}},
    requestAnimationFrame() {}
  });
  vm.runInContext(component, context);
  const instance = await context.window.RailRouteMap.mount({id: route.id, title: 'Path regression', routeMap: route});
  assert.ok(instance, nodes.get('map-message').textContent || 'map mounted');
  assert.equal(JSON.stringify(route), before, 'rendering leaves measured data unchanged');
  const allNodes = walk(nodes.get('route-map'));
  const geometry = allNodes.find(node => node.tagName === 'g' && node.getAttribute('fill') === 'none');
  const track = allNodes.find(node => node.getAttribute('class') === 'map-track');
  const focus = allNodes.find(node => node.getAttribute('class') === 'map-focus');
  assert.ok(geometry && track && focus, 'the shared map creates geometry, track, and focus paths');
  const subpaths = parseSubpaths(track.getAttribute('d'), `${route.id} track`);
  assert.equal(subpaths.length, route.segments.length, 'retain an M for every measured segment, including gaps');
  return {instance, geometry, track, focus, subpaths, allNodes};
}

(async () => {
  // Include a wide span so coordinates near the edge sit around ±1.7e4 where
  // float32 ULP (~1.95e-3) is wider than the 4-decimal string precision (1e-4).
  const deg = 180 / Math.PI;
  const edgeLon = 120;
  const f32CoincidentLon = edgeLon + 4e-9 * deg; // +0.0004 in PATH_SCALE units (< half float32 ULP at ~17453)
  const fixture = {
    id: 'path-regression', coordinateSystem: 'WGS84',
    stations: [{name: 'West', lon: 100, lat: 39.1}, {name: 'East', lon: edgeLon, lat: 39.1}],
    segments: [
      [[117.1, 39.1], [117.1, 39.1], [117.2, 39.1], [117.2, 39.1], [117.1, 39.1]],
      [[110, 39.1], [110 + 1e-10 * deg, 39.1], [110 + 1e-6 * deg, 39.1]],
      [[edgeLon, 39.1], [f32CoincidentLon, 39.1]],
      Array.from({length: 12}, () => [117.1573401, 39.1571162]),
      [[114, 38], [115, 39], [116, 40]]
    ]
  };
  const origin = routeCenter(fixture);
  assert.equal(serialized(fixture.segments[1][0], origin), serialized(fixture.segments[1][1], origin),
    'fixture includes distinct coordinates that become equal at SVG string precision');
  const edgeA = serialized(fixture.segments[2][0], origin);
  const edgeB = serialized(fixture.segments[2][1], origin);
  assert.notEqual(edgeA, edgeB, 'fixture includes distinct serialized coordinates near float32 ULP');
  assert.equal(f32Key(edgeA), f32Key(edgeB), 'those distinct serialized coordinates collapse to the same float32 point');

  const mounted = await mountRoute(fixture);
  assert.equal(mounted.instance.getState().pathScale, PATH_SCALE, 'exposes PATH_SCALE');
  assert.deepEqual(mounted.subpaths, [
    [serialized([117.1, 39.1], origin), serialized([117.2, 39.1], origin), serialized([117.1, 39.1], origin)],
    [serialized(fixture.segments[1][0], origin), serialized(fixture.segments[1][2], origin)],
    [edgeA],
    [serialized([117.1573401, 39.1571162], origin)],
    fixture.segments[4].map(point => serialized(point, origin))
  ], 'skip both string-coincident and float32-coincident L segments while preserving valid geometry');

  // Verify transform matrix reproduces exact Mercator screen coordinates.
  const matrix = mounted.geometry.getAttribute('transform').match(/-?\d+(?:\.\d+)?(?:e[+-]?\d+)?/gi).map(Number);
  assert.equal(matrix.length, 6, 'geometry uses a 2D affine matrix');
  assert.equal(matrix[0], matrix[3], 'uniform scale');
  assert.equal(matrix[1], 0);
  assert.equal(matrix[2], 0);
  const state = mounted.instance.getState();
  assert.ok(Math.abs(matrix[4] - state.width / 2) < 1e-9 && Math.abs(matrix[5] - state.height / 2) < 1e-9,
    'centered path geometry keeps transform translation at viewport center');

  // Verify G3976 (specifically segment 73 at Beijing West and setFocus on stationary windows).
  const recordsDir = path.join(__dirname, '../records');
  const g3976 = JSON.parse(fs.readFileSync(path.join(recordsDir, '260930090532.route.json'), 'utf8'));
  const g3976Origin = routeCenter(g3976);
  const g3976Mounted = await mountRoute(g3976);
  const seg73 = g3976Mounted.subpaths[73];
  assert.equal(seg73.length, 2, 'G3976 segment 73 keeps both distinct Beijing West points after local centering');
  assert.notEqual(f32Key(seg73[0]), f32Key(seg73[1]), 'G3976 segment 73 no longer collapses in float32');
  // Test setFocus on both a moving window and a tight stationary window.
  g3976Mounted.instance.setFocus(g3976.segments[73][0][2], g3976.segments[73][1][2]);
  const focus73 = parseSubpaths(g3976Mounted.focus.getAttribute('d'), 'G3976 focus seg73');
  assert.equal(focus73.length, 1);
  assert.equal(focus73[0].length, 2);
  g3976Mounted.instance.setFocus(1790731381000, 1790731382000);
  parseSubpaths(g3976Mounted.focus.getAttribute('d'), 'G3976 focus stationary');
  // Verify every G3976 segment matches expected float32-deduped coordinates.
  for (let index = 0; index < g3976.segments.length; index++) {
    const expected = [];
    for (const point of g3976.segments[index]) {
      const coord = serialized(point, g3976Origin);
      if (!expected.length || f32Key(coord) !== f32Key(expected.at(-1))) expected.push(coord);
    }
    assert.deepEqual(g3976Mounted.subpaths[index], expected, `G3976 segment ${index}: preserve all float32-nonzero edges`);
  }

  // Verify G3681 and every recorded route file in records/, plus real basemap & rivers.
  const basemap = JSON.parse(fs.readFileSync(path.join(__dirname, '../assets/maps/china-prefectures.geojson'), 'utf8'));
  const rivers = JSON.parse(fs.readFileSync(path.join(__dirname, '../assets/maps/major-rivers.geojson'), 'utf8'));
  const routeFiles = fs.readdirSync(recordsDir).filter(name => name.endsWith('.route.json')).sort();
  let totalSegments = 0;
  for (const file of routeFiles) {
    const route = JSON.parse(fs.readFileSync(path.join(recordsDir, file), 'utf8'));
    const extras = file === '260930090532.route.json' ? {basemap, rivers} : {};
    const result = await mountRoute(route, extras);
    totalSegments += route.segments.length;
    if (extras.basemap) {
      for (const node of result.allNodes) {
        if (node.tagName === 'path' && node.getAttribute('d')) {
          parseSubpaths(node.getAttribute('d'), `${route.id} ${node.getAttribute('class')}`);
        }
      }
    }
  }
  // Verify layered overview network map keeps metro < conventional < HSR tracks & isolated points regardless of record order.
  const {build} = require('../assets/network-map-data.js');
  const hsrFixture = {
    record: {id: 'hsr-first', origin: 'A', destination: 'B'},
    route: {
      id: 'hsr-first', coordinateSystem: 'WGS84',
      stations: [{name: 'A', lon: 116.0, lat: 39.0}, {name: 'B', lon: 116.5, lat: 39.5}],
      segments: [[[116.0, 39.0, 1], [116.5, 39.5, 2]], [[116.25, 39.25, 3]]]
    }
  };
  const convFixture = {
    record: {id: 'conv-second', origin: 'A', destination: 'B', railType: 'conventional'},
    route: {
      id: 'conv-second', coordinateSystem: 'WGS84',
      stations: [{name: 'A', lon: 116.0, lat: 39.0}, {name: 'B', lon: 116.5, lat: 39.5}],
      segments: [[[116.0, 39.0, 4], [116.5, 39.5, 5]], [[116.25, 39.25, 6]]]
    }
  };
  const metroFixture = {
    record: {id: 'metro-third', origin: 'A', destination: 'B', railType: 'metro'},
    route: {
      id: 'metro-third', coordinateSystem: 'WGS84',
      stations: [{name: 'A', lon: 116.0, lat: 39.0}, {name: 'B', lon: 116.5, lat: 39.5}],
      segments: [[[116.0, 39.0, 7], [116.5, 39.5, 8]], [[116.25, 39.25, 9]]]
    }
  };
  const layeredOverview = build(
    [hsrFixture.record, convFixture.record, metroFixture.record],
    [hsrFixture.route, convFixture.route, metroFixture.route]
  );
  const layeredNodes = new Map(['route-map', 'map-message', 'map-zoom-in', 'map-zoom-out', 'map-reset'].map(id => [id, new Node()]));
  const layeredFrames = [];
  const layeredCtx = vm.createContext({
    window: {ROUTE_BASEMAP: {features: []}, ROUTE_RIVERS: {features: []}},
    document: {getElementById: id => layeredNodes.get(id), createElementNS: (_, tag) => new Node(tag)},
    ResizeObserver: class {observe() {}},
    requestAnimationFrame: cb => (layeredFrames.push(cb), layeredFrames.length)
  });
  vm.runInContext(component, layeredCtx);
  const layeredInst = await layeredCtx.window.RailRouteMap.mount({id: 'network', title: 'Layered test', routeMap: layeredOverview}, {labelPlacement: 'auto', showStations: false});
  assert.ok(layeredInst);
  const flatLayered = walk(layeredNodes.get('route-map'));
  const idxMetroTrack = flatLayered.findIndex(n => n.getAttribute('class') === 'map-track map-track-metro');
  const idxMetroIso = flatLayered.findIndex(n => n.getAttribute('class') === 'map-isolated map-isolated-metro');
  const idxConvGroup = flatLayered.findIndex(n => n.getAttribute('class') === 'map-layer-conventional');
  const idxConvTrack = flatLayered.findIndex(n => n.getAttribute('class') === 'map-track map-track-conventional');
  const idxConvIso = flatLayered.findIndex(n => n.getAttribute('class') === 'map-isolated map-isolated-conventional');
  const idxHsrGroup = flatLayered.findIndex(n => n.getAttribute('class') === 'map-layer-hsr');
  const idxHsrTrack = flatLayered.findIndex(n => n.getAttribute('class') === 'map-track');
  const idxHsrIso = flatLayered.findIndex(n => n.getAttribute('class') === 'map-isolated');
  assert.ok(idxMetroTrack >= 0 && idxMetroIso >= 0 && idxConvGroup >= 0 && idxConvTrack >= 0 && idxConvIso >= 0 && idxHsrGroup >= 0 && idxHsrTrack >= 0 && idxHsrIso >= 0, 'all metro, conventional, and HSR layers exist');
  assert.ok(
    idxMetroTrack < idxMetroIso && idxMetroIso < idxConvGroup && idxConvGroup < idxConvTrack && idxConvTrack < idxConvIso && idxConvIso < idxHsrGroup && idxHsrGroup < idxHsrTrack && idxHsrTrack < idxHsrIso,
    'metro tracks strictly precede conventional tracks, which strictly precede HSR tracks in SVG paint order'
  );
  const baseGroup = flatLayered.find(n => n.tagName === 'g' && n.getAttribute('fill') === 'none');
  const convGroup = flatLayered[idxConvGroup];
  const hsrGroup = flatLayered[idxHsrGroup];
  assert.equal(convGroup.getAttribute('transform'), baseGroup.getAttribute('transform'), 'conventional layer shares the exact viewport transform');
  assert.equal(hsrGroup.getAttribute('transform'), baseGroup.getAttribute('transform'), 'HSR layer shares the exact viewport transform');
  layeredNodes.get('map-zoom-in').onclick();
  while (layeredFrames.length) layeredFrames.shift()();
  assert.equal(convGroup.getAttribute('transform'), baseGroup.getAttribute('transform'), 'conventional layer transform stays synced after zoom');
  assert.equal(hsrGroup.getAttribute('transform'), baseGroup.getAttribute('transform'), 'HSR layer transform stays synced after zoom');
  parseSubpaths(flatLayered[idxMetroTrack].getAttribute('d'), 'layered metro track');
  parseSubpaths(flatLayered[idxConvTrack].getAttribute('d'), 'layered conventional track');
  parseSubpaths(flatLayered[idxHsrTrack].getAttribute('d'), 'layered HSR track');

  console.log(`Route path checks passed: string/float32-coincident fixtures, G3976 (seg 73 & setFocus), basemap/rivers, layered metro/conventional/HSR paint order, and all ${routeFiles.length} routes (${totalSegments} segments).`);
})().catch(error => { console.error(error); process.exitCode = 1; });
