import { computeSectionProperties } from '../src/engine/geometry.ts';
import type { SectionComponent, Point } from '../src/engine/types.ts';

let uid = 0;
function mkComp(geometry: SectionComponent['geometry'], type: SectionComponent['type'] = 'rectangle', operation: SectionComponent['operation'] = 'add'): SectionComponent {
  return {
    id: `t${++uid}`, name: 'test', type, geometry, position: { x: 0, y: 0 },
    rotation: 0, operation, materialId: 'm', visible: true, locked: false,
  };
}
function check(name: string, actual: number, expected: number, relTol = 1e-6, absTol = 1e-9) {
  const diff = Math.abs(actual - expected);
  const tol = Math.max(absTol, Math.abs(expected) * relTol);
  if (!(diff <= tol)) console.error(`FAIL ${name}: actual=${actual} expected=${expected} (diff=${diff})`);
  else console.log(`ok   ${name}: actual=${actual.toPrecision(8)} expected=${expected.toPrecision(8)}`);
}
function polyArea(pts: Point[]): number {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const j = (i + 1) % pts.length;
    a += pts[i].x * pts[j].y - pts[j].x * pts[i].y;
  }
  return a / 2;
}
function ringYRangeAt(pts: Point[], xc: number): [number, number] | null {
  const crosses: number[] = [];
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    if ((a.x - xc) * (b.x - xc) <= 0 && a.x !== b.x) {
      const t = (xc - a.x) / (b.x - a.x);
      crosses.push(a.y + t * (b.y - a.y));
    }
  }
  if (crosses.length < 2) return null;
  crosses.sort((p, q) => p - q);
  return [crosses[0], crosses[crosses.length - 1]];
}
function numericVerticalAxis(rings: { pts: Point[]; sign: number }[]): number {
  const allX: number[] = [];
  for (const r of rings) for (const p of r.pts) allX.push(p.x);
  const xMin = Math.min(...allX), xMax = Math.max(...allX);
  const A = rings.reduce((s, r) => s + r.sign * Math.abs(polyArea(r.pts)), 0);
  const half = A / 2;
  function areaLeft(x: number): number {
    const steps = 12000;
    const dx = (x - xMin) / steps;
    let s = 0;
    for (let i = 0; i < steps; i++) {
      const xc = xMin + (i + 0.5) * dx;
      if (xc >= x) break;
      let net = 0;
      for (const r of rings) {
        const ys = ringYRangeAt(r.pts, xc);
        if (ys) net += r.sign * (ys[1] - ys[0]);
      }
      if (net > 0) s += net * dx;
    }
    return s;
  }
  let lo = xMin, hi = xMax;
  for (let i = 0; i < 80; i++) {
    const mid = (lo + hi) / 2;
    if (areaLeft(mid) < half) lo = mid; else hi = mid;
  }
  return (lo + hi) / 2;
}

// Default geometries from useStore.addComponent
const defaults: Record<string, { type: SectionComponent['type']; geometry: SectionComponent['geometry'] }> = {
  rectangle: { type: 'rectangle', geometry: { width: 200, height: 300 } },
  circle: { type: 'circle', geometry: { radius: 100 } },
  triangle: { type: 'triangle', geometry: { vertices: [{ x: -100, y: -75 }, { x: 100, y: -75 }, { x: 0, y: 75 }] } },
  polygon: { type: 'polygon', geometry: { points: [{ x: -100, y: -100 }, { x: 100, y: -100 }, { x: 150, y: 50 }, { x: 0, y: 150 }, { x: -150, y: 50 }] } },
  iSection: { type: 'i-section', geometry: { flangeWidth: 200, flangeThickness: 15, webHeight: 270, webThickness: 10, bottomFlangeWidth: 200, bottomFlangeThickness: 15 } },
  tSection: { type: 't-section', geometry: { flangeWidth: 200, flangeThickness: 15, webHeight: 285, webThickness: 10 } },
  lSection: { type: 'l-section', geometry: { legWidth: 100, legHeight: 100, thickness: 10 } },
  channel: { type: 'channel', geometry: { flangeWidth: 75, flangeThickness: 11, webHeight: 278, webThickness: 8 } },
  box: { type: 'box', geometry: { width: 200, height: 300, wallThickness: 10 } },
  ellipse: { type: 'ellipse', geometry: { majorAxis: 200, minorAxis: 120 } },
};

// For each default, build the expected outer ring(s) the way the engine does,
// then verify yP (vertical plastic neutral axis) against numeric integration.
function channelOuter(fw: number, ft: number, wh: number, wt: number): Point[] {
  const totalH = ft + wh + ft, bot = -totalH / 2, left = -fw / 2;
  return [
    { x: left, y: bot }, { x: left + fw, y: bot }, { x: left + fw, y: bot + ft },
    { x: left + wt, y: bot + ft }, { x: left + wt, y: bot + ft + wh }, { x: left + fw, y: bot + ft + wh },
    { x: left + fw, y: bot + totalH }, { x: left, y: bot + totalH },
  ];
}

for (const [name, def] of Object.entries(defaults)) {
  const r = computeSectionProperties([mkComp(def.geometry, def.type)]).props;
  // Build expected rings
  let rings: { pts: Point[]; sign: number }[] = [];
  if (def.type === 'polygon') {
    rings = [{ pts: (def.geometry as { points: Point[] }).points, sign: 1 }];
  } else if (def.type === 'triangle') {
    rings = [{ pts: (def.geometry as { vertices: Point[] }).vertices, sign: 1 }];
  } else if (def.type === 'channel') {
    const g = def.geometry as { flangeWidth: number; flangeThickness: number; webHeight: number; webThickness: number };
    rings = [{ pts: channelOuter(g.flangeWidth, g.flangeThickness, g.webHeight, g.webThickness), sign: 1 }];
  } else if (def.type === 'l-section') {
    const g = def.geometry as { legWidth: number; legHeight: number; thickness: number };
    const lw = g.legWidth, lh = g.legHeight, t = g.thickness;
    const left = -lw / 2, bot = -lh / 2;
    rings = [{ pts: [
      { x: left, y: bot }, { x: left + lw, y: bot }, { x: left + lw, y: bot + t },
      { x: left + t, y: bot + t }, { x: left + t, y: bot + lh }, { x: left, y: bot + lh },
    ], sign: 1 }];
  } else if (def.type === 'box') {
    const g = def.geometry as { width: number; height: number; wallThickness: number };
    const w = g.width, h = g.height, t = g.wallThickness;
    const outer = [{x:-w/2,y:-h/2},{x:w/2,y:-h/2},{x:w/2,y:h/2},{x:-w/2,y:h/2}];
    const inner = [{x:-(w-2*t)/2,y:-(h-2*t)/2},{x:(w-2*t)/2,y:-(h-2*t)/2},{x:(w-2*t)/2,y:(h-2*t)/2},{x:-(w-2*t)/2,y:(h-2*t)/2}];
    rings = [{ pts: outer, sign: 1 }, { pts: inner, sign: -1 }];
  } else {
    // symmetric about x → yP should be ~0
    check(`${name} yP (sym→0)`, r.yP, 0, 1e-6, 1e-6);
    console.log(`     ${name}: centroid=(${r.centroidX.toFixed(4)}, ${r.centroidY.toFixed(4)}) yP=${r.yP.toFixed(6)} area=${r.area}`);
    continue;
  }
  const expected = numericVerticalAxis(rings);
  check(`${name} yP (abs)`, r.centroidX + r.yP, expected, 1e-3);
  console.log(`     ${name}: centroid=(${r.centroidX.toFixed(4)}, ${r.centroidY.toFixed(4)}) yP=${r.yP.toFixed(4)} area=${r.area}  numeric=${expected.toFixed(4)}`);
}

console.log('\nDone.');
