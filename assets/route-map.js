"use strict";
(() => {
  const SVG = 'http://www.w3.org/2000/svg';
  const PATH_SCALE = 1e5;
  const project = ([lon, lat]) => [lon * Math.PI / 180, -Math.log(Math.tan(Math.PI / 4 + lat * Math.PI / 360))];
  function element(name, attributes = {}) {
    const node = document.createElementNS(SVG, name);
    for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
    return node;
  }
  async function readJson(url, message, options) {
    const response = await fetch(url, options);
    if (!response.ok) throw new Error(message);
    return response.json();
  }
  function lines(geometry) {
    if (geometry.type === 'LineString') return [geometry.coordinates];
    if (geometry.type === 'MultiLineString' || geometry.type === 'Polygon') return geometry.coordinates;
    if (geometry.type === 'MultiPolygon') return geometry.coordinates.flat();
    return [];
  }
  function pathData(coordinates, origin = [0, 0]) {
    const commands = [];
    let previousX, previousY;
    for (const point of coordinates) {
      const [x, y] = project(point);
      const sx = ((x - origin[0]) * PATH_SCALE).toFixed(4);
      const sy = ((y - origin[1]) * PATH_SCALE).toFixed(4);
      // Avoid zero-length SVG lines after both string serialization and float32 parsing.
      const fx = Math.fround(Number(sx));
      const fy = Math.fround(Number(sy));
      if (fx === previousX && fy === previousY) continue;
      commands.push(`${commands.length ? 'L' : 'M'}${sx},${sy}`);
      previousX = fx;
      previousY = fy;
    }
    return commands.join('');
  }
  function nearestTrack(point, segments) {
    let nearest, offset = 0;
    for (const segment of segments) {
      for (let index = 0; index + 1 < segment.length; index++) {
        const a = segment[index], b = segment[index + 1];
        const dx = b[0] - a[0], dy = b[1] - a[1];
        const lengthSquared = dx * dx + dy * dy;
        if (!lengthSquared) continue;
        const fraction = Math.max(0, Math.min(1, ((point[0] - a[0]) * dx + (point[1] - a[1]) * dy) / lengthSquared));
        const closest = [a[0] + dx * fraction, a[1] + dy * fraction];
        const distance = Math.hypot(point[0] - closest[0], point[1] - closest[1]);
        if (!nearest || distance < nearest.distance) nearest = {index: offset + index, point: closest, distance};
      }
      offset += segment.length;
    }
    return nearest;
  }
  function localDirection(points, anchor, radius) {
    function sample(step) {
      let end = anchor.point;
      for (let index = anchor.index + (step > 0 ? 1 : 0); index >= 0 && index < points.length; index += step) {
        end = points[index];
        const dx = end[0] - anchor.point[0], dy = end[1] - anchor.point[1];
        const distance = Math.hypot(dx, dy);
        // Measure net displacement, so stationary GNSS drift cannot consume the window.
        if (distance >= radius) {
          return [anchor.point[0] + dx * radius / distance, anchor.point[1] + dy * radius / distance];
        }
      }
      return end;
    }
    const before = sample(-1), after = sample(1);
    return [after[0] - before[0], after[1] - before[1]];
  }
  function labelNormal(station, track, stationPoints, scale, side) {
    if (station.label.textContent === '石家庄') return [-1, 0];
    const meter = 1 / (6371000 * Math.cos(station.latitude * Math.PI / 180));
    const radius = Math.max(16 / scale, 300 * meter);
    const anchor = station.track;
    // Points across GNSS gaps help estimate direction only; the drawn paths stay separate.
    let direction = anchor && anchor.distance <= Math.max(radius, 1000 * meter)
      ? localDirection(track, anchor, radius) : [0, 0];
    if (Math.hypot(...direction) < radius / 2) {
      direction = localDirection(stationPoints, {point: station.point, index: station.index}, radius);
    }
    const length = Math.hypot(...direction);
    return length ? [-side * direction[1] / length, side * direction[0] / length] : [1, 0];
  }
  function labelOffset(normal, bounds, gap = 9) {
    // Anchor the near edge/corner, blending toward centered alignment near either axis.
    return normal.map((value, axis) => gap * value + [bounds.width, bounds.height][axis] / 2 * Math.max(-1, Math.min(1, value / .35)));
  }
  function createStation(station, index, point, followTrack, segments) {
    const group = element('g', {class: 'map-station'});
    const corners = station.platform?.corners?.map(project);
    let platform;
    if (corners?.length >= 4) {
      const relative = corners.map(corner => [corner[0] - point[0], corner[1] - point[1]]);
      const edges = relative.map((corner, i) => {
        const next = relative[(i + 1) % relative.length];
        return [next[0] - corner[0], next[1] - corner[1]];
      });
      const longest = edges.reduce((best, edge) => Math.hypot(...edge) > Math.hypot(...best) ? edge : best);
      const length = Math.hypot(...longest);
      const axis = longest.map(value => value / length), across = [-axis[1], axis[0]];
      const range = direction => {
        const values = relative.map(corner => corner[0] * direction[0] + corner[1] * direction[1]);
        return [Math.min(...values), Math.max(...values)];
      };
      platform = {corners, axis, across, along: range(axis), cross: range(across)};
    }
    const symbol = platform ? element('polygon', {class: 'map-station-platform'})
      : element('circle', {r: 3.4, class: 'map-station-point'});
    const label = element('text', {x: 0, y: 0, 'text-anchor': followTrack ? 'middle' : 'start'});
    label.textContent = station.name;
    group.append(symbol, label);
    return {point, index, latitude: station.lat, track: followTrack ? nearestTrack(point, segments) : null,
      group, symbol, label, platform, markerBounds: [3.4, 3.4]};
  }
  function renderStationSymbol(station, screen, scale) {
    const [x, y] = screen(station.point);
    station.group.setAttribute('transform', `translate(${x} ${y})`);
    if (!station.platform) return;
    const {axis, across, along, cross} = station.platform;
    const middle = range => (range[0] + range[1]) * scale / 2;
    // Clamp each dimension independently to keep narrow stations compact.
    const length = along[1] - along[0], width = cross[1] - cross[0];
    const halfLength = Math.max(16, length * scale) / 2;
    const halfWidth = Math.max(8, width * scale) / 2;
    const s = middle(along), v = middle(cross);
    const vertices = [[s - halfLength, v - halfWidth], [s + halfLength, v - halfWidth],
      [s + halfLength, v + halfWidth], [s - halfLength, v + halfWidth]]
      .map(([a, b]) => [axis[0] * a + across[0] * b, axis[1] * a + across[1] * b]);
    station.symbol.setAttribute('points', vertices.map(point => point.join(',')).join(' '));
    station.markerVertices = vertices;
    station.markerBounds = [0, 1].map(dimension => Math.max(...vertices.map(point => Math.abs(point[dimension]))));
  }
  function symbolClearance(station, normal) {
    if (!station.markerVertices) return 0;
    return Math.max(0, ...station.markerVertices.map(point => point[0] * normal[0] + point[1] * normal[1] - 3.4));
  }
  const COMPASS_NORMALS = [
    [1, 0], [-1, 0], [0, -1], [0, 1],
    [Math.SQRT1_2, -Math.SQRT1_2], [Math.SQRT1_2, Math.SQRT1_2],
    [-Math.SQRT1_2, -Math.SQRT1_2], [-Math.SQRT1_2, Math.SQRT1_2]
  ];
  function rectOverlapArea(a, b, padding = 0) {
    return Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0]) + padding)
      * Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]) + padding);
  }
  function boxDistToPoint(box, px, py) {
    const dx = Math.max(box[0] - px, 0, px - box[2]);
    const dy = Math.max(box[1] - py, 0, py - box[3]);
    return Math.hypot(dx, dy);
  }
  function segmentHitsBox(ax, ay, bx, by, box) {
    if (Math.max(ax, bx) < box[0] || Math.min(ax, bx) > box[2] || Math.max(ay, by) < box[1] || Math.min(ay, by) > box[3]) {
      return false;
    }
    const dx = bx - ax, dy = by - ay;
    let t0 = 0, t1 = 1;
    const checks = [[-dx, ax - box[0]], [dx, box[2] - ax], [-dy, ay - box[1]], [dy, box[3] - ay]];
    for (const [p, q] of checks) {
      if (p === 0) {
        if (q < 0) return false;
      } else {
        const r = q / p;
        if (p < 0) {
          if (r > t1) return false;
          if (r > t0) t0 = r;
        } else {
          if (r < t0) return false;
          if (r < t1) t1 = r;
        }
      }
    }
    return t0 <= t1;
  }
  function segmentsCross(a, b, c, d) {
    const cross = (u, v, w) => (v[0] - u[0]) * (w[1] - u[1]) - (v[1] - u[1]) * (w[0] - u[0]);
    const d1 = cross(a, b, c), d2 = cross(a, b, d);
    const d3 = cross(c, d, a), d4 = cross(c, d, b);
    return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
  }
  function placeTrackLabels(stations, track, projectedSegments, stationPoints, screen, scale, side, width, height, zoom) {
    const points = stations.map(station => screen(station.point));
    const markerBoxes = stations.map((station, index) => {
      const [x, y] = points[index];
      const [rx, ry] = station.markerBounds;
      return [x - rx, y - ry, x + rx, y + ry];
    });
    const nearestIndex = points.map((point, index) => {
      let best = -1, bestDist2 = Infinity;
      for (let other = 0; other < points.length; other++) {
        if (other === index) continue;
        const dist2 = (point[0] - points[other][0]) ** 2 + (point[1] - points[other][1]) ** 2;
        if (dist2 < bestDist2) { bestDist2 = dist2; best = other; }
      }
      return {index: best, dist: Math.sqrt(bestDist2)};
    });

    // Screen-space track edges grouped by bounding boxes for fast local collision tests.
    const screenSegments = projectedSegments.map(segment => {
      const pts = segment.map(screen);
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (const [px, py] of pts) {
        if (px < minX) minX = px;
        if (py < minY) minY = py;
        if (px > maxX) maxX = px;
        if (py > maxY) maxY = py;
      }
      return {pts, box: [minX, minY, maxX, maxY]};
    });

    const candidateSets = stations.map((station, index) => {
      const [x, y] = points[index];
      const {bounds} = station;
      const fixedLeft = station.label.textContent === '石家庄';
      const preferred = labelNormal(station, track, stationPoints, scale, side);
      const rawDirs = [];
      if (fixedLeft) {
        rawDirs.push({dir: [-1, 0], gap: 18, pref: 0});
      } else {
        const pushDir = (dir, pref) => {
          const len = Math.hypot(dir[0], dir[1]);
          if (!len) return;
          const unit = [dir[0] / len, dir[1] / len];
          if (rawDirs.some(existing => existing.dir[0] * unit[0] + existing.dir[1] * unit[1] > 0.995)) return;
          rawDirs.push({dir: unit, gap: 9 + symbolClearance(station, unit), pref});
        };
        pushDir(preferred, 0);
        pushDir([-preferred[0], -preferred[1]], 1);
        const near = nearestIndex[index];
        if (near.index >= 0 && near.dist > 1 && near.dist < 85) {
          pushDir([x - points[near.index][0], y - points[near.index][1]], 1.5);
        }
        for (const compass of COMPASS_NORMALS) {
          const align = 1 - (compass[0] * preferred[0] + compass[1] * preferred[1]);
          pushDir(compass, 2 + 0.25 * align);
        }
      }
      const searchR = Math.hypot(bounds.width, bounds.height) + 45;
      const localEdges = [];
      if (!fixedLeft) {
        const localBox = [x - searchR, y - searchR, x + searchR, y + searchR];
        for (const seg of screenSegments) {
          if (seg.box[2] < localBox[0] || seg.box[0] > localBox[2] || seg.box[3] < localBox[1] || seg.box[1] > localBox[3]) continue;
          const pts = seg.pts;
          for (let k = 0; k + 1 < pts.length; k++) {
            const a = pts[k], b = pts[k + 1];
            if (Math.max(a[0], b[0]) < localBox[0] || Math.min(a[0], b[0]) > localBox[2]
              || Math.max(a[1], b[1]) < localBox[1] || Math.min(a[1], b[1]) > localBox[3]) continue;
            localEdges.push([a[0], a[1], b[0], b[1]]);
          }
        }
      }
      return rawDirs.map(({dir, gap, pref}) => {
        const [dx, dy] = labelOffset(dir, bounds, gap);
        const cx = x + dx, cy = y + dy;
        const box = [cx - bounds.width / 2, cy - bounds.height / 2, cx + bounds.width / 2, cy + bounds.height / 2];
        // Precompute static cost (markers, ambiguity toward other stations, track hits, viewport clip).
        let staticCost = pref;
        if (!fixedLeft) {
          for (let j = 0; j < stations.length; j++) {
            if (j === index) continue;
            const mOv = rectOverlapArea(box, markerBoxes[j], 2);
            if (mOv > 0) staticCost += mOv * 25;
          }
          const dSelf = boxDistToPoint(box, x, y);
          const checkLimit = Math.max(bounds.width, bounds.height) + 120;
          for (let j = 0; j < stations.length; j++) {
            if (j === index) continue;
            const [ox, oy] = points[j];
            const distStations = Math.hypot(ox - x, oy - y);
            if (distStations > checkLimit) continue;
            const dOther = boxDistToPoint(box, ox, oy);
            if (dOther < dSelf + 8) {
              const deficit = dSelf + 8 - dOther;
              staticCost += deficit * deficit * 40;
            }
            if (distStations > 1 && distStations < 80) {
              const dot = (dir[0] * (ox - x) + dir[1] * (oy - y)) / distStations;
              if (dot > 0.25) staticCost += dot * (80 - distStations) * 8;
            }
          }
          if (localEdges.length) {
            const padBox = [box[0] - 2, box[1] - 2, box[2] + 2, box[3] + 2];
            let hits = 0;
            for (const [ax, ay, bx, by] of localEdges) {
              if (segmentHitsBox(ax, ay, bx, by, padBox)) {
                hits++;
                if (hits >= 5) break;
              }
            }
            staticCost += hits * 180;
          }
          if (zoom <= 1.01 && width > 20 && height > 20) {
            const outside = bounds.width * bounds.height - rectOverlapArea(box, [4, 4, width - 4, height - 4]);
            if (outside > 0) staticCost += outside * 15;
          }
        }
        return {dir, dx, dy, center: [cx, cy], box, staticCost};
      });
    });

    const chosen = new Array(stations.length).fill(null);
    const order = stations.map((_, index) => index).sort((a, b) => {
      const aFixed = stations[a].label.textContent === '石家庄' ? 0 : 1;
      const bFixed = stations[b].label.textContent === '石家庄' ? 0 : 1;
      return aFixed - bFixed || nearestIndex[a].dist - nearestIndex[b].dist || a - b;
    });

    function scoreCandidate(index, candidate) {
      let cost = candidate.staticCost;
      const pSelf = points[index];
      for (let j = 0; j < stations.length; j++) {
        if (j === index || !chosen[j]) continue;
        const other = chosen[j];
        const ov = rectOverlapArea(candidate.box, other.box, 3);
        if (ov > 0) cost += ov * 6;
        const pOther = points[j];
        const distStations = Math.hypot(pOther[0] - pSelf[0], pOther[1] - pSelf[1]);
        if (distStations < 120 && segmentsCross(pSelf, candidate.center, pOther, other.center)) {
          cost += 4000;
        }
        if (distStations < 70 && Math.abs(pOther[1] - pSelf[1]) > 6
          && (pOther[1] - pSelf[1]) * (other.center[1] - candidate.center[1]) < 0) {
          cost += 3000;
        }
      }
      return cost;
    }

    for (let pass = 0; pass < 2; pass++) {
      for (const index of order) {
        const candidates = candidateSets[index];
        if (candidates.length === 1) {
          chosen[index] = candidates[0];
          continue;
        }
        let best = candidates[0], bestScore = Infinity;
        for (const candidate of candidates) {
          const score = scoreCandidate(index, candidate);
          if (score < bestScore) { best = candidate; bestScore = score; }
          if (score === 0) break;
        }
        chosen[index] = best;
      }
    }

    for (let index = 0; index < stations.length; index++) {
      const station = stations[index];
      const pick = chosen[index];
      station.label.setAttribute('x', pick.dx - station.bounds.x - station.bounds.width / 2);
      station.label.setAttribute('y', pick.dy - station.bounds.y - station.bounds.height / 2);
    }
  }
  function placeOverviewLabels(stations, screen, width, height) {
    const placed = [];
    const points = stations.map(station => screen(station.point));
    const spacing = points.map((point, index) => points.reduce((nearest, other, otherIndex) => otherIndex === index ? nearest
      : Math.min(nearest, (point[0] - other[0]) ** 2 + (point[1] - other[1]) ** 2), Infinity));
    const order = stations.map((station, index) => index).sort((a, b) => spacing[a] - spacing[b] || a - b);
    const area = (a, b, padding = 0) => Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0]) + padding)
      * Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]) + padding);
    // Reserve positions for dense clusters before placing isolated stations.
    for (const index of order) {
      const station = stations[index];
      const {bounds, label} = station, [x, y] = points[index];
      const horizontal = bounds.width / 2 + (label.textContent === '石家庄' ? 18 : 9 + Math.max(0, station.markerBounds[0] - 3.4));
      const vertical = bounds.height / 2 + 9 + Math.max(0, station.markerBounds[1] - 3.4);
      const candidates = label.textContent === '石家庄' ? [[-horizontal, 0]] : [[horizontal, -vertical], [horizontal, vertical], [-horizontal, -vertical], [-horizontal, vertical],
        [0, -vertical], [0, vertical], [horizontal, 0], [-horizontal, 0]];
      let best, score = Infinity;
      for (const [dx, dy] of candidates) {
        const box = [x + dx - bounds.width / 2, y + dy - bounds.height / 2, x + dx + bounds.width / 2, y + dy + bounds.height / 2];
        const outside = bounds.width * bounds.height - area(box, [0, 0, width, height]);
        const overlaps = placed.reduce((sum, other) => sum + area(box, other, 4), 0);
        const markers = points.reduce((sum, point, i) => {
          const [rx, ry] = stations[i].markerBounds.map(value => value + 1.6);
          return sum + area(box, [point[0] - rx, point[1] - ry, point[0] + rx, point[1] + ry]);
        }, 0);
        const cost = outside * 10 + markers * 10 + overlaps;
        if (cost < score) { best = {dx, dy, box}; score = cost; }
        if (!cost) break;
      }
      label.setAttribute('x', best.dx - bounds.x - bounds.width / 2);
      label.setAttribute('y', best.dy - bounds.y - bounds.height / 2);
      placed.push(best.box);
    }
  }
  window.RailRouteMap = {
    async mount(trip, options = {}) {
      const container = document.getElementById('route-map');
      const message = document.getElementById('map-message');
      const overviewLabels = options.labelPlacement === 'auto';
      const followTrack = !overviewLabels;
      const showStations = options.showStations !== false;
      const buttons = ['map-zoom-in', 'map-zoom-out', 'map-reset'].map(id => document.getElementById(id));
      buttons.forEach(button => { button.disabled = true; });
      try {
        const [route, basemap, rivers] = await Promise.all([
          trip.routeMap || readJson(`records/${trip.id}.route.json`, '线路数据暂时取不到，请稍后刷新。', {cache: 'no-cache'}),
          window.ROUTE_BASEMAP || readJson('assets/maps/china-prefectures.geojson', '底图文件未能载入。'),
          window.ROUTE_RIVERS || readJson('assets/maps/major-rivers.geojson?v=2', '水系数据未能载入。')
        ]);
        if (route.id !== trip.id || route.coordinateSystem !== 'WGS84' || (showStations && !route.stations.length) || !route.segments.length) {
          throw new Error('线路文件与本条记录对不上。');
        }
        const stationCount = new Set(route.stations.map(station => station.name)).size;
        const railType = trip.railType === 'conventional' ? 'conventional' : trip.railType === 'metro' ? 'metro' : '';
        const railClass = railType ? `rail-${railType}` : '';
        const colorName = railType === 'metro' ? '紫罗兰色' : railType === 'conventional' ? '薄荷绿' : '琥珀色';
        const defaultLabel = `${trip.origin ? `${trip.origin}至` : ''}${trip.destination}的 GNSS 实测线路图${showStations ? `，包含 ${stationCount} 座车站` : ''}。${colorName}线为 GNSS 实测轨迹，蓝色线为黄河与长江。`;
        const svg = element('svg', {role: 'img', class: railClass, 'aria-label': options.accessibleLabel || defaultLabel});
        const title = element('title');
        title.textContent = `${trip.title} · 沿途线路`;
        svg.append(title);
        const projectedSegments = route.segments.map(segment => segment.map(project));
        const timed = [];
        for (let segIndex = 0; segIndex < route.segments.length; segIndex++) {
          const rawSegment = route.segments[segIndex];
          const projSegment = projectedSegments[segIndex];
          for (let pointIndex = 0; pointIndex < rawSegment.length; pointIndex++) {
            const t = rawSegment[pointIndex][2];
            if (Number.isFinite(t)) {
              timed.push({x: projSegment[pointIndex][0], y: projSegment[pointIndex][1], t, seg: segIndex});
            }
          }
        }
        timed.sort((a, b) => a.t - b.t);
        const track = projectedSegments.flat();
        const stationPoints = showStations ? route.stations.map(station => project([station.lon, station.lat])) : [];
        const journey = stationPoints.length ? [stationPoints.at(-1)[0] - stationPoints[0][0], stationPoints.at(-1)[1] - stationPoints[0][1]] : [1, 0];
        // Pick one travel side for the whole route, rather than flipping individual normals.
        const side = journey[1] > 0 || (journey[1] === 0 && journey[0] > 0) ? -1 : 1;
        const namedStations = new Set();
        const stations = showStations ? route.stations.flatMap((station, index) => {
          // Revisited stations share one marker; keep the full sequence for route direction.
          if (namedStations.has(station.name)) return [];
          namedStations.add(station.name);
          return [createStation(station, index, stationPoints[index], followTrack, projectedSegments)];
        }) : [];
        const coordinates = track.concat(stationPoints, stations.flatMap(station => station.platform?.corners || []));
        const extent = coordinates.reduce((box, [x, y]) => [Math.min(box[0], x), Math.min(box[1], y), Math.max(box[2], x), Math.max(box[3], y)], [Infinity, Infinity, -Infinity, -Infinity]);
        const center = [(extent[0] + extent[2]) / 2, (extent[1] + extent[3]) / 2];
        const span = [Math.max(.0003, extent[2] - extent[0]), Math.max(.0003, extent[3] - extent[1])];
        const geometry = element('g', {'aria-hidden': 'true', fill: 'none', 'stroke-linejoin': 'round', 'stroke-linecap': 'round'});
        for (const feature of basemap.features) {
          geometry.append(element('path', {
            d: lines(feature.geometry).map(line => pathData(line, center)).join(''),
            class: feature.properties?.kind === 'provincial' ? 'map-provincial' : feature.properties?.kind === 'national' ? 'map-national' : 'map-administrative',
            'vector-effect': 'non-scaling-stroke'
          }));
        }
        for (const river of rivers.features) {
          const path = element('path', {
            d: lines(river.geometry).map(line => pathData(line, center)).join(''), class: 'map-river', 'vector-effect': 'non-scaling-stroke'
          });
          const riverTitle = element('title');
          riverTitle.textContent = river.properties.name;
          path.append(riverTitle);
          geometry.append(path);
        }
        const metroSegments = Array.isArray(route.metroSegments) ? route.metroSegments : [];
        const conventionalSegments = Array.isArray(route.conventionalSegments) ? route.conventionalSegments : [];
        const hasLayeredTracks = conventionalSegments.length > 0 || metroSegments.length > 0;
        const highSpeedSegments = hasLayeredTracks
          ? (Array.isArray(route.highSpeedSegments) ? route.highSpeedSegments : [])
          : route.segments;
        const focusPath = element('path', {
          d: '', class: 'map-focus', 'vector-effect': 'non-scaling-stroke'
        });
        const extraGeometries = [];
        const isolated = [];
        if (hasLayeredTracks) {
          // Paint order (bottom to top): metro -> conventional -> high-speed.
          if (metroSegments.length) {
            geometry.append(element('path', {
              d: metroSegments.map(segment => pathData(segment, center)).join(''),
              class: 'map-track map-track-metro', 'vector-effect': 'non-scaling-stroke'
            }));
          }
          svg.append(geometry);
          for (const segment of metroSegments) {
            if (segment.length !== 1) continue;
            const item = {point: project(segment[0]), node: element('circle', {r: 1.5, class: 'map-isolated map-isolated-metro'})};
            isolated.push(item);
            svg.append(item.node);
          }
          if (conventionalSegments.length) {
            const convGeometry = element('g', {'aria-hidden': 'true', fill: 'none', 'stroke-linejoin': 'round', 'stroke-linecap': 'round', class: 'map-layer-conventional'});
            convGeometry.append(element('path', {
              d: conventionalSegments.map(segment => pathData(segment, center)).join(''),
              class: 'map-track map-track-conventional', 'vector-effect': 'non-scaling-stroke'
            }));
            svg.append(convGeometry);
            extraGeometries.push(convGeometry);
            for (const segment of conventionalSegments) {
              if (segment.length !== 1) continue;
              const item = {point: project(segment[0]), node: element('circle', {r: 1.5, class: 'map-isolated map-isolated-conventional'})};
              isolated.push(item);
              svg.append(item.node);
            }
          }
          const highSpeedGeometry = element('g', {'aria-hidden': 'true', fill: 'none', 'stroke-linejoin': 'round', 'stroke-linecap': 'round', class: 'map-layer-hsr'});
          if (highSpeedSegments.length) {
            highSpeedGeometry.append(element('path', {
              d: highSpeedSegments.map(segment => pathData(segment, center)).join(''),
              class: 'map-track', 'vector-effect': 'non-scaling-stroke'
            }));
          }
          highSpeedGeometry.append(focusPath);
          svg.append(highSpeedGeometry);
          extraGeometries.push(highSpeedGeometry);
          for (const segment of highSpeedSegments) {
            if (segment.length !== 1) continue;
            const item = {point: project(segment[0]), node: element('circle', {r: 1.5, class: 'map-isolated'})};
            isolated.push(item);
            svg.append(item.node);
          }
        } else {
          geometry.append(element('path', {
            d: route.segments.map(segment => pathData(segment, center)).join(''), class: 'map-track', 'vector-effect': 'non-scaling-stroke'
          }));
          geometry.append(focusPath);
          svg.append(geometry);
          for (const segment of route.segments) {
            if (segment.length !== 1) continue;
            const item = {point: project(segment[0]), node: element('circle', {r: 1.5, class: 'map-isolated'})};
            isolated.push(item);
            svg.append(item.node);
          }
        }
        for (const item of stations) svg.append(item.group);
        const cursorNode = element('circle', {r: 5, class: 'map-cursor', visibility: 'hidden'});
        svg.append(cursorNode);
        container.replaceChildren(svg);
        let width, height, fitScale, labelScale, zoom = 1, offset = [0, 0], frame, cursorPoint = null;
        function screen(point) {
          const scale = fitScale * zoom;
          return [width / 2 + offset[0] + (point[0] - center[0]) * scale, height / 2 + offset[1] + (point[1] - center[1]) * scale];
        }
        function updateCursor() {
          if (!cursorPoint) {
            cursorNode.setAttribute('visibility', 'hidden');
            return;
          }
          const [cx, cy] = screen([cursorPoint.x, cursorPoint.y]);
          cursorNode.setAttribute('cx', cx);
          cursorNode.setAttribute('cy', cy);
          cursorNode.setAttribute('visibility', 'visible');
        }
        function nearestTimed(t) {
          if (!timed.length) return null;
          let lo = 0, hi = timed.length;
          while (lo < hi) {
            const mid = (lo + hi) >> 1;
            if (timed[mid].t < t) lo = mid + 1;
            else hi = mid;
          }
          if (lo === 0) return timed[0];
          if (lo === timed.length) return timed[timed.length - 1];
          return t - timed[lo - 1].t <= timed[lo].t - t ? timed[lo - 1] : timed[lo];
        }
        function setCursor(t) {
          if (t == null || !Number.isFinite(t)) {
            cursorPoint = null;
            updateCursor();
            return;
          }
          const tolerance = options.cursorToleranceMs ?? 2500;
          const found = nearestTimed(t);
          cursorPoint = found && Math.abs(found.t - t) <= tolerance ? found : null;
          updateCursor();
        }
        function setFocus(start, end) {
          const hasFocus = start != null && end != null && Number.isFinite(start) && Number.isFinite(end) && end >= start;
          if (!hasFocus) {
            focusPath.setAttribute('d', '');
            svg.setAttribute('class', railClass);
            return;
          }
          const parts = [];
          for (const segment of route.segments) {
            let run = [];
            for (const point of segment) {
              const t = point[2];
              if (Number.isFinite(t) && t >= start && t <= end) {
                run.push(point);
              } else {
                if (run.length >= 2) parts.push(pathData(run, center));
                run = [];
              }
            }
            if (run.length >= 2) parts.push(pathData(run, center));
          }
          focusPath.setAttribute('d', parts.join(''));
          svg.setAttribute('class', [railClass, 'has-focus'].join(' ').trim());
        }
        function render() {
          const scale = fitScale * zoom;
          const pathScale = scale / PATH_SCALE;
          const transform = `matrix(${pathScale} 0 0 ${pathScale} ${width / 2 + offset[0]} ${height / 2 + offset[1]})`;
          geometry.setAttribute('transform', transform);
          for (const layer of extraGeometries) layer.setAttribute('transform', transform);
          for (const station of stations) {
            renderStationSymbol(station, screen, scale);
          }
          if (followTrack && scale !== labelScale && stations.length) {
            placeTrackLabels(stations, track, projectedSegments, stationPoints, screen, scale, side, width, height, zoom);
          }
          if (overviewLabels && stations.length) placeOverviewLabels(stations, screen, width, height);
          labelScale = scale;
          for (const item of isolated) {
            const [x, y] = screen(item.point);
            item.node.setAttribute('cx', x);
            item.node.setAttribute('cy', y);
          }
          updateCursor();
          container.dataset.zoom = String(zoom);
        }
        function schedule() {
          if (!frame) frame = requestAnimationFrame(() => { frame = null; render(); });
        }
        function resize() {
          width = container.clientWidth;
          if (!width) return;
          for (const station of stations) if (!station.bounds) station.bounds = station.label.getBBox();
          const cssHeight = `${Math.ceil(width * span[1] / span[0])}px`;
          if (container.style.height !== cssHeight) container.style.height = cssHeight;
          height = container.clientHeight;
          fitScale = Math.min(Math.max(80, width - 144) / span[0], Math.max(80, height - 100) / span[1]);
          svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
          render();
        }
        function zoomAt(factor, anchor = [width / 2, height / 2]) {
          const next = Math.min(256, Math.max(.25, zoom * factor));
          const ratio = next / zoom;
          offset = [anchor[0] - width / 2 - (anchor[0] - width / 2 - offset[0]) * ratio, anchor[1] - height / 2 - (anchor[1] - height / 2 - offset[1]) * ratio];
          zoom = next;
          schedule();
        }
        function reset() { zoom = 1; offset = [0, 0]; schedule(); }
        function local(event) {
          const rect = container.getBoundingClientRect();
          return [event.clientX - rect.left, event.clientY - rect.top];
        }
        container.addEventListener('wheel', event => {
          event.preventDefault();
          zoomAt(Math.exp(-Math.max(-200, Math.min(200, event.deltaY)) * .004), local(event));
        }, {passive: false});
        const pointers = new Map();
        const onHover = typeof options.onHover === 'function' ? options.onHover : null;
        let gesture, hoverCoords = null, hoverScheduled = false;
        function runHover() {
          hoverScheduled = false;
          if (!hoverCoords || pointers.size > 0 || !width || !timed.length) return;
          const [mx, my] = hoverCoords;
          const scale = fitScale * zoom;
          const baseX = width / 2 + offset[0] - center[0] * scale;
          const baseY = height / 2 + offset[1] - center[1] * scale;
          let best = null, bestDist2 = 14 * 14;
          for (let index = 0; index < timed.length; index++) {
            const item = timed[index];
            const dx = baseX + item.x * scale - mx;
            const dy = baseY + item.y * scale - my;
            const dist2 = dx * dx + dy * dy;
            if (dist2 <= bestDist2) {
              bestDist2 = dist2;
              best = item;
            }
          }
          if (best) {
            cursorPoint = best;
            updateCursor();
            onHover(best.t);
          } else {
            cursorPoint = null;
            updateCursor();
            onHover(null);
          }
        }
        function scheduleHover(event) {
          hoverCoords = local(event);
          if (!hoverScheduled) {
            hoverScheduled = true;
            requestAnimationFrame(runHover);
          }
        }
        function pointerState() {
          const positions = [...pointers.values()];
          return positions.length === 1 ? {center: positions[0], distance: 0} : {
            center: [(positions[0][0] + positions[1][0]) / 2, (positions[0][1] + positions[1][1]) / 2],
            distance: Math.hypot(positions[0][0] - positions[1][0], positions[0][1] - positions[1][1])
          };
        }
        container.addEventListener('pointerdown', event => {
          if (event.button !== 0) return;
          event.preventDefault();
          if (onHover) hoverCoords = null;
          container.focus({preventScroll: true});
          container.setPointerCapture(event.pointerId);
          pointers.set(event.pointerId, local(event));
          gesture = pointerState();
          container.classList.add('is-dragging');
        });
        container.addEventListener('pointermove', event => {
          if (!pointers.has(event.pointerId)) {
            if (onHover && pointers.size === 0) scheduleHover(event);
            return;
          }
          pointers.set(event.pointerId, local(event));
          const next = pointerState();
          if (gesture.distance > 0 && next.distance > 0) zoomAt(next.distance / gesture.distance, gesture.center);
          offset[0] += next.center[0] - gesture.center[0];
          offset[1] += next.center[1] - gesture.center[1];
          gesture = next;
          schedule();
        });
        function release(event) {
          pointers.delete(event.pointerId);
          gesture = pointers.size ? pointerState() : null;
          if (!pointers.size) container.classList.remove('is-dragging');
        }
        container.addEventListener('pointerup', release);
        container.addEventListener('pointercancel', release);
        container.addEventListener('lostpointercapture', release);
        if (onHover) {
          container.addEventListener('pointerleave', () => {
            hoverCoords = null;
            cursorPoint = null;
            updateCursor();
            onHover(null);
          });
        }
        container.addEventListener('dblclick', reset);
        container.addEventListener('keydown', event => {
          if (event.key === '+' || event.key === '=') zoomAt(1.5);
          else if (event.key === '-') zoomAt(1 / 1.5);
          else if (event.key === 'Home' || event.key === '0') reset();
          else if (event.key.startsWith('Arrow')) {
            const change = {ArrowLeft: [60, 0], ArrowRight: [-60, 0], ArrowUp: [0, 60], ArrowDown: [0, -60]}[event.key];
            if (!change) return;
            offset = [offset[0] + change[0], offset[1] + change[1]];
            schedule();
          } else return;
          event.preventDefault();
        });
        buttons[0].onclick = () => zoomAt(1.5);
        buttons[1].onclick = () => zoomAt(1 / 1.5);
        buttons[2].onclick = reset;
        buttons.forEach(button => { button.disabled = false; });
        message.hidden = true;
        new ResizeObserver(resize).observe(container);
        resize();
        return {route, basemap, rivers, setCursor, setFocus, getState: () => ({zoom, offset: [...offset], stations: stations.length, segments: route.segments.length, width, height, pathScale: PATH_SCALE})};
      } catch (error) {
        message.hidden = false;
        message.textContent = error.message;
        return null;
      }
    }
  };
})();
