// ─── Geometry Engine ───────────────────────────────────────────────────────
// Pure functions for computing section properties from geometric primitives.
// No UI dependency. Deterministic. Full floating-point precision internally.

import type { Point, SectionComponent, ComponentGeometry, CalcTrace, CalcStep } from './types';

const DEG = Math.PI / 180;

// ─── Primitive property calculators ───────────────────────────────────────

interface PrimitiveProps {
  area: number;
  Ix_local: number;  // about own centroid
  Iy_local: number;
  Ixy_local: number;
  cx: number;  // centroid x in global
  cy: number;  // centroid y in global
  outline: Point[]; // bounding polygon for rendering
}

function rotatePoint(p: Point, angle: number, origin: Point): Point {
  const rad = angle * DEG;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const dx = p.x - origin.x;
  const dy = p.y - origin.y;
  return {
    x: origin.x + dx * cos - dy * sin,
    y: origin.y + dx * sin + dy * cos,
  };
}

function rotateInertia(Ix: number, Iy: number, Ixy: number, angle: number) {
  // Transform centroidal inertias for a shape rotated CCW by `angle` degrees.
  // Ix' = ∫(y')²dA with y' = x·sinθ + y·cosθ  ⇒  Ix·c² + Iy·s² + 2·Ixy·c·s
  // (All call sites pass the shape's CCW rotation; the previous axis-rotation
  // form produced a mirrored Ixy and hence a mirrored principal angle.)
  const rad = angle * DEG;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const c2 = c * c;
  const s2 = s * s;
  const cs = c * s;
  return {
    Ix: Ix * c2 + Iy * s2 + 2 * Ixy * cs,
    Iy: Ix * s2 + Iy * c2 - 2 * Ixy * cs,
    Ixy: (Iy - Ix) * cs + Ixy * (c2 - s2),
  };
}

export function rectangleOutline(w: number, h: number, pos: Point, rot: number): Point[] {
  const hw = w / 2, hh = h / 2;
  const pts: Point[] = [
    { x: pos.x - hw, y: pos.y - hh },
    { x: pos.x + hw, y: pos.y - hh },
    { x: pos.x + hw, y: pos.y + hh },
    { x: pos.x - hw, y: pos.y + hh },
  ];
  if (rot !== 0) return pts.map(p => rotatePoint(p, rot, pos));
  return pts;
}

export function circleOutline(r: number, pos: Point, segments = 48): Point[] {
  const pts: Point[] = [];
  for (let i = 0; i < segments; i++) {
    const a = (2 * Math.PI * i) / segments;
    pts.push({ x: pos.x + r * Math.cos(a), y: pos.y + r * Math.sin(a) });
  }
  return pts;
}

function rectangleProps(g: ComponentGeometry, pos: Point, rot: number): PrimitiveProps {
  const w = g.width ?? 0;
  const h = g.height ?? 0;
  const area = w * h;
  const Ix_local = (w * h * h * h) / 12;
  const Iy_local = (h * w * w * w) / 12;
  const inertia = rot !== 0 ? rotateInertia(Ix_local, Iy_local, 0, rot) : { Ix: Ix_local, Iy: Iy_local, Ixy: 0 };
  return {
    area,
    Ix_local: inertia.Ix,
    Iy_local: inertia.Iy,
    Ixy_local: inertia.Ixy,
    cx: pos.x,
    cy: pos.y,
    outline: rectangleOutline(w, h, pos, rot),
  };
}

function circleProps(g: ComponentGeometry, pos: Point): PrimitiveProps {
  const r = g.radius ?? 0;
  const area = Math.PI * r * r;
  const I = (Math.PI * r * r * r * r) / 4;
  return { area, Ix_local: I, Iy_local: I, Ixy_local: 0, cx: pos.x, cy: pos.y, outline: circleOutline(r, pos) };
}

function hollowCircleProps(g: ComponentGeometry, pos: Point): PrimitiveProps {
  const ro = g.outerRadius ?? 0;
  const ri = g.innerRadius ?? 0;
  const area = Math.PI * (ro * ro - ri * ri);
  const Ix = (Math.PI / 4) * (ro ** 4 - ri ** 4);
  return { area, Ix_local: Ix, Iy_local: Ix, Ixy_local: 0, cx: pos.x, cy: pos.y, outline: circleOutline(ro, pos) };
}

function triangleProps(g: ComponentGeometry, pos: Point, rot: number): PrimitiveProps {
  const verts = g.vertices ?? [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 50, y: 100 }];
  let transformed = verts.map(v => ({ x: v.x + pos.x, y: v.y + pos.y }));
  if (rot !== 0) transformed = transformed.map(point => rotatePoint(point, rot, pos));
  const [p1, p2, p3] = transformed;
  const area = Math.abs((p1.x * (p2.y - p3.y) + p2.x * (p3.y - p1.y) + p3.x * (p1.y - p2.y)) / 2);
  const cx = (p1.x + p2.x + p3.x) / 3;
  const cy = (p1.y + p2.y + p3.y) / 3;
  // Ix and Iy about centroid using coordinate formula
  const Ix = (area / 18) * (p1.y * p1.y + p2.y * p2.y + p3.y * p3.y + p1.y * p2.y + p2.y * p3.y + p1.y * p3.y)
    - area * cy * cy;
  // Simplified: use coordinate geometry
  const pts = [p1, p2, p3];
  const Ix_c = polygonIx(pts) - area * cy * cy;
  const Iy_c = polygonIy(pts) - area * cx * cx;
  const Ixy_c = polygonIxy(pts) - area * cx * cy;
  return { area, Ix_local: Math.abs(Ix_c), Iy_local: Math.abs(Iy_c), Ixy_local: Ixy_c, cx, cy, outline: [p1, p2, p3] };
}

function polygonArea(pts: Point[]): number {
  let a = 0;
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    a += pts[i].x * pts[j].y - pts[j].x * pts[i].y;
  }
  return a / 2;
}

function polygonCentroid(pts: Point[], area: number): Point {
  let cx = 0, cy = 0;
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const cross = pts[i].x * pts[j].y - pts[j].x * pts[i].y;
    cx += (pts[i].x + pts[j].x) * cross;
    cy += (pts[i].y + pts[j].y) * cross;
  }
  return { x: cx / (6 * area), y: cy / (6 * area) };
}

function polygonIx(pts: Point[]): number {
  let sum = 0;
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const cross = pts[i].x * pts[j].y - pts[j].x * pts[i].y;
    sum += cross * (pts[i].y * pts[i].y + pts[i].y * pts[j].y + pts[j].y * pts[j].y);
  }
  return sum / 12;
}

function polygonIy(pts: Point[]): number {
  let sum = 0;
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const cross = pts[i].x * pts[j].y - pts[j].x * pts[i].y;
    sum += cross * (pts[i].x * pts[i].x + pts[i].x * pts[j].x + pts[j].x * pts[j].x);
  }
  return sum / 12;
}

function polygonIxy(pts: Point[]): number {
  let sum = 0;
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const cross = pts[i].x * pts[j].y - pts[j].x * pts[i].y;
    sum += cross * (pts[i].x * pts[j].y + 2 * pts[i].x * pts[i].y + 2 * pts[j].x * pts[j].y + pts[j].x * pts[i].y);
  }
  return sum / 24;
}

function polygonProps(g: ComponentGeometry, pos: Point, rot: number): PrimitiveProps {
  // Combined sections store exact material rings (outers CCW, voids CW).
  // Disconnected pieces produce multiple outer rings; each contributes its own
  // area, centroid and moments, combined via the parallel-axis theorem. The
  // keyholed single polygon in `points` is used for rendering only — its
  // integrals are skewed by the zero-width bridges and give wrong results
  // for disconnected shapes.
  if (g.rings && g.rings.length > 0) {
    return ringsProps(g.rings, pos, rot);
  }

  let pts = (g.points ?? []).map(p => ({ x: p.x + pos.x, y: p.y + pos.y }));
  if (rot !== 0) pts = pts.map(p => rotatePoint(p, rot, pos));

  // Guard: need at least 3 non-degenerate points for a polygon
  if (pts.length < 3) {
    const cx = pts.length > 0 ? pts.reduce((s, p) => s + p.x, 0) / pts.length : pos.x;
    const cy = pts.length > 0 ? pts.reduce((s, p) => s + p.y, 0) / pts.length : pos.y;
    return { area: 0, Ix_local: 0, Iy_local: 0, Ixy_local: 0, cx, cy, outline: pts };
  }

  const signedArea = polygonArea(pts);

  // Guard: degenerate polygon (collinear points, zero area)
  if (Math.abs(signedArea) < 1e-10) {
    const cx = pts.reduce((s, p) => s + p.x, 0) / pts.length;
    const cy = pts.reduce((s, p) => s + p.y, 0) / pts.length;
    return { area: 0, Ix_local: 0, Iy_local: 0, Ixy_local: 0, cx, cy, outline: pts };
  }

  const area = Math.abs(signedArea);
  const centroid = polygonCentroid(pts, signedArea);
  const Ix_c = Math.abs(polygonIx(pts)) - area * centroid.y * centroid.y;
  const Iy_c = Math.abs(polygonIy(pts)) - area * centroid.x * centroid.x;
  const Ixy_raw = polygonIxy(pts);
  const Ixy_c = Ixy_raw - area * centroid.x * centroid.y;
  return { area, Ix_local: Math.abs(Ix_c), Iy_local: Math.abs(Iy_c), Ixy_local: Ixy_c, cx: centroid.x, cy: centroid.y, outline: pts };
}

/**
 * Composite properties of a ring set (outers CCW, voids CW). Each outer ring
 * is treated as a polygon; its voids are subtracted. Outer rings that are not
 * physically connected are summed independently so disconnected pieces
 * contribute their full area, centroid and moments of inertia.
 *
 * Moments are accumulated as raw signed integrals about the origin (polygonIx
 * etc. already carry the correct sign from the ring winding), then shifted to
 * the composite centroid via the parallel-axis theorem.
 */
function ringsProps(rings: Point[][], pos: Point, rot: number): PrimitiveProps {
  const transform = (p: Point) => {
    let q = { x: p.x + pos.x, y: p.y + pos.y };
    if (rot !== 0) q = rotatePoint(q, rot, pos);
    return q;
  };
  const transformed = rings.map(r => r.map(transform));
  // Separate outers (positive signed area) from voids (negative).
  const outers = transformed.filter(r => polygonArea(r) > 0);
  const voids = transformed.filter(r => polygonArea(r) < 0);

  let totalArea = 0;
  let sumAx = 0, sumAy = 0;
  let Ix0 = 0, Iy0 = 0, Ixy0 = 0;
  const outline: Point[] = [];

  const addRing = (pts: Point[]) => {
    const sa = polygonArea(pts);
    const area = Math.abs(sa);
    if (area < 1e-10) return;
    const centroid = polygonCentroid(pts, sa);
    // Use signed area (positive for CCW outers, negative for CW voids).
    totalArea += sa;
    sumAx += sa * centroid.x;
    sumAy += sa * centroid.y;
    // Raw moments about the origin carry the correct sign from winding.
    Ix0 += polygonIx(pts);
    Iy0 += polygonIy(pts);
    Ixy0 += polygonIxy(pts);
  };

  for (const outer of outers) {
    addRing(outer);
    // Subtract voids that fall inside this outer.
    for (const hole of voids) {
      if (pointInRingLocal(hole[0], outer)) addRing(hole);
    }
  }

  if (Math.abs(totalArea) < 1e-10) {
    return { area: 0, Ix_local: 0, Iy_local: 0, Ixy_local: 0, cx: pos.x, cy: pos.y, outline };
  }

  const cx = sumAx / totalArea;
  const cy = sumAy / totalArea;
  // Shift moments from origin to centroid via parallel axis theorem.
  const Ix_c = Ix0 - totalArea * cy * cy;
  const Iy_c = Iy0 - totalArea * cx * cx;
  const Ixy_c = Ixy0 - totalArea * cx * cy;
  // Collect outer ring points for outline / extreme-fibre computations.
  for (const outer of outers) outline.push(...outer);
  return {
    area: Math.abs(totalArea),
    Ix_local: Math.abs(Ix_c),
    Iy_local: Math.abs(Iy_c),
    Ixy_local: Ixy_c,
    cx, cy, outline,
  };
}

function pointInRingLocal(point: Point, ring: Point[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i];
    const b = ring[j];
    if ((a.y > point.y) !== (b.y > point.y)
      && point.x < ((b.x - a.x) * (point.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

// ─── Structural section builders ──────────────────────────────────────────
// These decompose into rectangles and compute composite properties
// but generate proper outlines for rendering

function iSectionOutline(pos: Point, fw: number, ft: number, wh: number, wt: number, bfw: number, bft: number, rot: number): Point[] {
  const totalH = bft + wh + ft;
  const bot = pos.y - totalH / 2;
  // CCW outline of I-shape
  let pts: Point[] = [
    { x: pos.x - bfw / 2, y: bot },
    { x: pos.x + bfw / 2, y: bot },
    { x: pos.x + bfw / 2, y: bot + bft },
    { x: pos.x + wt / 2, y: bot + bft },
    { x: pos.x + wt / 2, y: bot + bft + wh },
    { x: pos.x + fw / 2, y: bot + bft + wh },
    { x: pos.x + fw / 2, y: bot + totalH },
    { x: pos.x - fw / 2, y: bot + totalH },
    { x: pos.x - fw / 2, y: bot + bft + wh },
    { x: pos.x - wt / 2, y: bot + bft + wh },
    { x: pos.x - wt / 2, y: bot + bft },
    { x: pos.x - bfw / 2, y: bot + bft },
  ];
  if (rot !== 0) pts = pts.map(p => rotatePoint(p, rot, pos));
  return pts;
}

function iSectionProps(g: ComponentGeometry, pos: Point, rot: number): PrimitiveProps {
  const fw = g.flangeWidth ?? 200;
  const ft = g.flangeThickness ?? 15;
  const wh = g.webHeight ?? 300;
  const wt = g.webThickness ?? 10;
  const bfw = g.bottomFlangeWidth ?? fw;
  const bft = g.bottomFlangeThickness ?? ft;
  const totalH = bft + wh + ft;

  const parts = [
    { w: bfw, h: bft, cx: pos.x, cy: pos.y - totalH / 2 + bft / 2 },
    { w: wt, h: wh, cx: pos.x, cy: pos.y - totalH / 2 + bft + wh / 2 },
    { w: fw, h: ft, cx: pos.x, cy: pos.y - totalH / 2 + bft + wh + ft / 2 },
  ];

  const result = compositeRectangles(parts, pos, rot);
  result.outline = iSectionOutline(pos, fw, ft, wh, wt, bfw, bft, rot);
  return result;
}

function tSectionOutline(pos: Point, fw: number, ft: number, wh: number, wt: number, rot: number): Point[] {
  const totalH = wh + ft;
  const bot = pos.y - totalH / 2;
  let pts: Point[] = [
    { x: pos.x - wt / 2, y: bot },
    { x: pos.x + wt / 2, y: bot },
    { x: pos.x + wt / 2, y: bot + wh },
    { x: pos.x + fw / 2, y: bot + wh },
    { x: pos.x + fw / 2, y: bot + totalH },
    { x: pos.x - fw / 2, y: bot + totalH },
    { x: pos.x - fw / 2, y: bot + wh },
    { x: pos.x - wt / 2, y: bot + wh },
  ];
  if (rot !== 0) pts = pts.map(p => rotatePoint(p, rot, pos));
  return pts;
}

function tSectionProps(g: ComponentGeometry, pos: Point, rot: number): PrimitiveProps {
  const fw = g.flangeWidth ?? 200;
  const ft = g.flangeThickness ?? 15;
  const wh = g.webHeight ?? 300;
  const wt = g.webThickness ?? 10;
  const totalH = wh + ft;

  const parts = [
    { w: wt, h: wh, cx: pos.x, cy: pos.y - totalH / 2 + wh / 2 },
    { w: fw, h: ft, cx: pos.x, cy: pos.y - totalH / 2 + wh + ft / 2 },
  ];

  const result = compositeRectangles(parts, pos, rot);
  result.outline = tSectionOutline(pos, fw, ft, wh, wt, rot);
  return result;
}

function lSectionOutline(pos: Point, lw: number, lh: number, t: number, rot: number): Point[] {
  // L-section: vertical leg + horizontal leg
  const left = pos.x - lw / 2;
  const bot = pos.y - lh / 2;
  let pts: Point[] = [
    { x: left, y: bot },
    { x: left + lw, y: bot },
    { x: left + lw, y: bot + t },
    { x: left + t, y: bot + t },
    { x: left + t, y: bot + lh },
    { x: left, y: bot + lh },
  ];
  if (rot !== 0) pts = pts.map(p => rotatePoint(p, rot, pos));
  return pts;
}

function lSectionProps(g: ComponentGeometry, pos: Point, rot: number): PrimitiveProps {
  const lw = g.legWidth ?? 100;
  const lh = g.legHeight ?? 100;
  const t = g.thickness ?? 10;

  // Horizontal leg: width=lw, height=t, bottom-left corner
  // Vertical leg: width=t, height=lh, left side
  const left = pos.x - lw / 2;
  const bot = pos.y - lh / 2;
  const parts = [
    { w: lw, h: t, cx: left + lw / 2, cy: bot + t / 2 },
    { w: t, h: lh - t, cx: left + t / 2, cy: bot + t + (lh - t) / 2 },
  ];

  const result = compositeRectangles(parts, pos, rot);
  result.outline = lSectionOutline(pos, lw, lh, t, rot);
  return result;
}

function channelOutline(pos: Point, fw: number, ft: number, wh: number, wt: number, rot: number): Point[] {
  const totalH = ft + wh + ft;
  const bot = pos.y - totalH / 2;
  const left = pos.x - fw / 2;
  let pts: Point[] = [
    { x: left, y: bot },
    { x: left + fw, y: bot },
    { x: left + fw, y: bot + ft },
    { x: left + wt, y: bot + ft },
    { x: left + wt, y: bot + ft + wh },
    { x: left + fw, y: bot + ft + wh },
    { x: left + fw, y: bot + totalH },
    { x: left, y: bot + totalH },
  ];
  if (rot !== 0) pts = pts.map(p => rotatePoint(p, rot, pos));
  return pts;
}

function channelProps(g: ComponentGeometry, pos: Point, rot: number): PrimitiveProps {
  const fw = g.flangeWidth ?? 75;
  const ft = g.flangeThickness ?? 10;
  const wh = g.webHeight ?? 300;
  const wt = g.webThickness ?? 8;
  const totalH = ft + wh + ft;
  const left = pos.x - fw / 2;

  const parts = [
    { w: fw, h: ft, cx: left + fw / 2, cy: pos.y - totalH / 2 + ft / 2 },
    { w: wt, h: wh, cx: left + wt / 2, cy: pos.y },
    { w: fw, h: ft, cx: left + fw / 2, cy: pos.y + totalH / 2 - ft / 2 },
  ];

  const result = compositeRectangles(parts, pos, rot);
  result.outline = channelOutline(pos, fw, ft, wh, wt, rot);
  return result;
}

function boxProps(g: ComponentGeometry, pos: Point, rot: number): PrimitiveProps {
  const w = g.width ?? 200;
  const h = g.height ?? 300;
  const t = g.wallThickness ?? 10;
  const area = w * h - (w - 2 * t) * (h - 2 * t);
  const Ix_outer = (w * h * h * h) / 12;
  const Ix_inner = ((w - 2 * t) * (h - 2 * t) ** 3) / 12;
  const Iy_outer = (h * w * w * w) / 12;
  const Iy_inner = ((h - 2 * t) * (w - 2 * t) ** 3) / 12;
  const inertia = rot !== 0
    ? rotateInertia(Ix_outer - Ix_inner, Iy_outer - Iy_inner, 0, rot)
    : { Ix: Ix_outer - Ix_inner, Iy: Iy_outer - Iy_inner, Ixy: 0 };
  return {
    area,
    Ix_local: inertia.Ix,
    Iy_local: inertia.Iy,
    Ixy_local: inertia.Ixy,
    cx: pos.x,
    cy: pos.y,
    outline: rectangleOutline(w, h, pos, rot),
  };
}

function hollowRectProps(g: ComponentGeometry, pos: Point, rot: number): PrimitiveProps {
  const ow = g.width ?? 200;
  const oh = g.height ?? 300;
  const iw = g.innerWidth ?? 180;
  const ih = g.innerHeight ?? 280;
  const area = ow * oh - iw * ih;
  const Ix = (ow * oh ** 3 - iw * ih ** 3) / 12;
  const Iy = (oh * ow ** 3 - ih * iw ** 3) / 12;
  const inertia = rot !== 0 ? rotateInertia(Ix, Iy, 0, rot) : { Ix, Iy, Ixy: 0 };
  return { area, Ix_local: inertia.Ix, Iy_local: inertia.Iy, Ixy_local: inertia.Ixy, cx: pos.x, cy: pos.y, outline: rectangleOutline(ow, oh, pos, rot) };
}

function ellipseProps(g: ComponentGeometry, pos: Point, rot: number): PrimitiveProps {
  const a = (g.majorAxis ?? 200) / 2;
  const b = (g.minorAxis ?? 100) / 2;
  const area = Math.PI * a * b;
  const Ix = (Math.PI * a * b * b * b) / 4;
  const Iy = (Math.PI * b * a * a * a) / 4;
  const inertia = rot !== 0 ? rotateInertia(Ix, Iy, 0, rot) : { Ix, Iy, Ixy: 0 };
  const outline: Point[] = [];
  for (let i = 0; i < 48; i++) {
    const ang = (2 * Math.PI * i) / 48;
    const pt = { x: pos.x + a * Math.cos(ang), y: pos.y + b * Math.sin(ang) };
    outline.push(rot !== 0 ? rotatePoint(pt, rot, pos) : pt);
  }
  return { area, Ix_local: inertia.Ix, Iy_local: inertia.Iy, Ixy_local: inertia.Ixy, cx: pos.x, cy: pos.y, outline };
}

function compositeRectangles(parts: { w: number; h: number; cx: number; cy: number }[], pos: Point, rot: number): PrimitiveProps {
  let totalA = 0, sumAx = 0, sumAy = 0;
  const primitives = parts.map(p => {
    const a = p.w * p.h;
    totalA += a;
    sumAx += a * p.cx;
    sumAy += a * p.cy;
    return { ...p, area: a, Ix: (p.w * p.h ** 3) / 12, Iy: (p.h * p.w ** 3) / 12 };
  });
  const cx = sumAx / totalA;
  const cy = sumAy / totalA;
  let Ix = 0, Iy = 0, Ixy = 0;
  for (const p of primitives) {
    const dy = p.cy - cy;
    const dx = p.cx - cx;
    Ix += p.Ix + p.area * dy * dy;
    Iy += p.Iy + p.area * dx * dx;
    // Ixy for rectangles about own centroid = 0
    Ixy += p.area * dx * dy;
  }
  const inertia = rot !== 0 ? rotateInertia(Ix, Iy, Ixy, rot) : { Ix, Iy, Ixy };
  // Generate outline (simplified bounding)
  let allPts: Point[] = [];
  for (const p of parts) {
    allPts = allPts.concat(rectangleOutline(p.w, p.h, { x: p.cx, y: p.cy }, 0));
  }
  if (rot !== 0) allPts = allPts.map(p => rotatePoint(p, rot, pos));
  const finalCx = rot !== 0 ? rotatePoint({ x: cx, y: cy }, rot, pos).x : cx;
  const finalCy = rot !== 0 ? rotatePoint({ x: cx, y: cy }, rot, pos).y : cy;
  return { area: totalA, Ix_local: inertia.Ix, Iy_local: inertia.Iy, Ixy_local: inertia.Ixy, cx: finalCx, cy: finalCy, outline: allPts };
}

// ─── Torsional constant (St. Venant) ──────────────────────────────────────
// Best-effort closed forms per primitive. Exact for circle / hollow circle /
// ellipse. Rectangles (and rectangle decompositions of flanged sections) use
// the classic series formula. Arbitrary polygons use the solid-section
// approximation J ≈ A⁴ / (40·(Ix + Iy)), which is exact for circles to ~1%.

function rectangleTorsion(w: number, h: number): number {
  const a = Math.max(w, h);   // long side
  const b = Math.min(w, h);   // short side
  if (a <= 0 || b <= 0) return 0;
  const t = b / a;
  // J = a·b³·[1/3 − 0.21·(b/a)·(1 − b⁴/(12·a⁴))]
  return a * b * b * b * (1 / 3 - 0.21 * t * (1 - (t * t * t * t) / 12));
}

// Rectangular tube (Bredt's formula on mid-line dimensions)
function rectangularTubeTorsion(ow: number, oh: number, iw: number, ih: number): number {
  if (ow <= 0 || oh <= 0 || iw <= 0 || ih <= 0 || iw >= ow || ih >= oh) return 0;
  const t = ((ow - iw) / 2 + (oh - ih) / 2) / 2; // mean thickness
  const a = (ow + iw) / 2;                       // mid-line width
  const b = (oh + ih) / 2;                       // mid-line height
  return (2 * t * a * a * b * b) / (a + b);
}

// Solid-section approximation for arbitrary polygons (see note above)
function polygonTorsionApprox(area: number, Ix_c: number, Iy_c: number): number {
  const Ip = Ix_c + Iy_c;
  if (area <= 0 || Ip <= 0) return 0;
  return (area * area * area * area) / (40 * Ip);
}

/** Torsional constant of a single component (used by the composite assembly). */
export function computeComponentTorsion(comp: SectionComponent): number {
  const g = comp.geometry;
  switch (comp.type) {
    case 'circle':
      return (Math.PI * (g.radius ?? 0) ** 4) / 2;
    case 'hollow-circle':
      return (Math.PI * ((g.outerRadius ?? 0) ** 4 - (g.innerRadius ?? 0) ** 4)) / 2;
    case 'ellipse': {
      const a = (g.majorAxis ?? 0) / 2;
      const b = (g.minorAxis ?? 0) / 2;
      if (a <= 0 || b <= 0) return 0;
      return (Math.PI * a * a * a * b * b * b) / (a * a + b * b); // exact for ellipse
    }
    case 'rectangle':
      return rectangleTorsion(g.width ?? 0, g.height ?? 0);
    case 'box':
      return rectangularTubeTorsion(
        g.width ?? 0, g.height ?? 0,
        Math.max((g.width ?? 0) - 2 * (g.wallThickness ?? 0), 0),
        Math.max((g.height ?? 0) - 2 * (g.wallThickness ?? 0), 0),
      );
    case 'hollow-rectangle':
      return rectangularTubeTorsion(g.width ?? 0, g.height ?? 0, g.innerWidth ?? 0, g.innerHeight ?? 0);
    case 'i-section': {
      const fw = g.flangeWidth ?? 200, ft = g.flangeThickness ?? 15;
      const wh = g.webHeight ?? 300, wt = g.webThickness ?? 10;
      const bfw = g.bottomFlangeWidth ?? fw, bft = g.bottomFlangeThickness ?? ft;
      return rectangleTorsion(bfw, bft) + rectangleTorsion(wt, wh) + rectangleTorsion(fw, ft);
    }
    case 't-section': {
      const fw = g.flangeWidth ?? 200, ft = g.flangeThickness ?? 15;
      const wh = g.webHeight ?? 300, wt = g.webThickness ?? 10;
      return rectangleTorsion(fw, ft) + rectangleTorsion(wt, wh);
    }
    case 'l-section': {
      const lw = g.legWidth ?? 100, lh = g.legHeight ?? 100, t = g.thickness ?? 10;
      return rectangleTorsion(lw, t) + rectangleTorsion(t, lh - t);
    }
    case 'channel': {
      const fw = g.flangeWidth ?? 75, ft = g.flangeThickness ?? 10;
      const wh = g.webHeight ?? 300, wt = g.webThickness ?? 8;
      return rectangleTorsion(fw, ft) + rectangleTorsion(wt, wh) + rectangleTorsion(fw, ft);
    }
    case 'triangle':
    case 'polygon':
    case 'custom-shape': {
      const p = computeComponentProps(comp);
      return polygonTorsionApprox(p.area, p.Ix_local, p.Iy_local);
    }
    default: {
      const p = computeComponentProps(comp);
      return polygonTorsionApprox(p.area, p.Ix_local, p.Iy_local);
    }
  }
}

// ─── Plastic section modulus and equal-area axis integration ──────────────
// Plastic properties are integrated from polygonal material boundaries. Every
// straight-edge interval is handled by exact polygon clipping (no fixed strip
// count), so thin webs and small cut-outs cannot disappear between samples.

interface SignedOutline { pts: Point[]; sign: number; }
interface PolygonMoments { area: number; firstMomentS: number; }
interface SectionPlasticScan { axisPosition: number; modulus: number; }

// Curves use a fine chord approximation; per-component area is rescaled to its analytic area.
const PLASTIC_CURVE_SEGMENTS = 256;

function ellipsePlasticOutline(comp: SectionComponent): Point[] {
  const a = (comp.geometry.majorAxis ?? 200) / 2;
  const b = (comp.geometry.minorAxis ?? 100) / 2;
  return Array.from({ length: PLASTIC_CURVE_SEGMENTS }, (_, i) => {
    const angle = (2 * Math.PI * i) / PLASTIC_CURVE_SEGMENTS;
    const point = {
      x: comp.position.x + a * Math.cos(angle),
      y: comp.position.y + b * Math.sin(angle),
    };
    return comp.rotation !== 0 ? rotatePoint(point, comp.rotation, comp.position) : point;
  });
}

function stablePolygonSignedArea(points: Point[]): number {
  if (points.length < 3) return 0;
  const origin = points[0];
  return polygonArea(points.map(point => ({ x: point.x - origin.x, y: point.y - origin.y })));
}

function componentPlasticOutlines(comp: SectionComponent, primitive: PrimitiveProps): SignedOutline[] {
  const { geometry, position, rotation } = comp;
  const worldRing = (ring: Point[]) => ring.map(point => {
    const translated = { x: point.x + position.x, y: point.y + position.y };
    return rotation !== 0 ? rotatePoint(translated, rotation, position) : translated;
  });
  type MaterialRing = { pts: Point[]; materialSign: number };
  let rings: MaterialRing[];

  // Combined/custom regions retain independent outer and void rings. Their
  // winding is canonical: outers are CCW and holes are CW.
  if (geometry.rings?.length) {
    rings = geometry.rings
      .filter(ring => ring.length >= 3)
      .map(ring => ({
        pts: worldRing(ring),
        // Inspect winding in the component-local frame to avoid loss of
        // precision when a small section is translated far from the origin.
        materialSign: stablePolygonSignedArea(ring) < 0 ? -1 : 1,
      }));
  } else {
    switch (comp.type) {
      case 'circle':
        rings = [{ pts: circleOutline(geometry.radius ?? 0, position, PLASTIC_CURVE_SEGMENTS), materialSign: 1 }];
        break;
      case 'hollow-circle': {
        const outer = geometry.outerRadius ?? 0;
        const inner = geometry.innerRadius ?? 0;
        rings = [{ pts: circleOutline(outer, position, PLASTIC_CURVE_SEGMENTS), materialSign: 1 }];
        if (inner > 0) rings.push({ pts: circleOutline(inner, position, PLASTIC_CURVE_SEGMENTS), materialSign: -1 });
        break;
      }
      case 'box': {
        const width = geometry.width ?? 200;
        const height = geometry.height ?? 300;
        const thickness = geometry.wallThickness ?? 10;
        const innerWidth = width - 2 * thickness;
        const innerHeight = height - 2 * thickness;
        rings = [{ pts: rectangleOutline(width, height, position, rotation), materialSign: 1 }];
        if (innerWidth > 0 && innerHeight > 0) {
          rings.push({ pts: rectangleOutline(innerWidth, innerHeight, position, rotation), materialSign: -1 });
        }
        break;
      }
      case 'hollow-rectangle': {
        const width = geometry.width ?? 200;
        const height = geometry.height ?? 300;
        const innerWidth = geometry.innerWidth ?? 180;
        const innerHeight = geometry.innerHeight ?? 280;
        rings = [{ pts: rectangleOutline(width, height, position, rotation), materialSign: 1 }];
        if (innerWidth > 0 && innerHeight > 0) {
          rings.push({ pts: rectangleOutline(innerWidth, innerHeight, position, rotation), materialSign: -1 });
        }
        break;
      }
      case 'ellipse':
        rings = [{ pts: ellipsePlasticOutline(comp), materialSign: 1 }];
        break;
      default:
        rings = primitive.outline.length >= 3
          ? [{ pts: primitive.outline, materialSign: 1 }]
          : [];
    }
  }

  const geometricArea = rings.reduce(
    (sum, ring) => sum + ring.materialSign * Math.abs(stablePolygonSignedArea(ring.pts)),
    0,
  );
  if (!Number.isFinite(geometricArea) || geometricArea <= 0 || primitive.area <= 0) return [];

  // Curved primitives are represented by fine polygons; scale each component's
  // contours to its exact analytic area before combining it with other shapes.
  const scale = primitive.area / geometricArea;
  const componentSign = comp.operation === 'subtract' ? -1 : 1;
  return rings.map(ring => ({
    pts: ring.pts,
    sign: componentSign * ring.materialSign * scale,
  }));
}

/** Signed area and first moment along s for an arbitrary-winding polygon. */
function polygonMoments(points: Point[]): PolygonMoments {
  if (points.length < 3) return { area: 0, firstMomentS: 0 };
  let twiceArea = 0;
  let sixTimesFirstMoment = 0;
  for (let i = 0; i < points.length; i += 1) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    const cross = a.x * b.y - b.x * a.y;
    twiceArea += cross;
    sixTimesFirstMoment += (a.x + b.x) * cross;
  }
  if (twiceArea === 0) return { area: 0, firstMomentS: 0 };
  const orientation = twiceArea < 0 ? -1 : 1;
  return {
    area: Math.abs(twiceArea) / 2,
    firstMomentS: orientation * sixTimesFirstMoment / 6,
  };
}

/** Clip a projected ring to the lower half-plane s <= limit. */
function clipRingAtS(points: Point[], limit: number): Point[] {
  if (points.length < 3) return [];
  const clipped: Point[] = [];
  let previous = points[points.length - 1];
  let previousInside = previous.x <= limit;
  for (const current of points) {
    const currentInside = current.x <= limit;
    if (currentInside !== previousInside) {
      const fraction = (limit - previous.x) / (current.x - previous.x);
      clipped.push({ x: limit, y: previous.y + fraction * (current.y - previous.y) });
    }
    if (currentInside) clipped.push(current);
    previous = current;
    previousInside = currentInside;
  }
  return clipped;
}

/**
 * Find the equal-area cut and ∫|s−sP|dA about it. All coordinates are shifted
 * to the section centroid before projection, so positions stay translation
 * invariant and numerically well-conditioned.
 */
function sectionPlasticScan(
  outlines: SignedOutline[],
  phi: number,
  centroid: Point,
  targetArea: number,
): SectionPlasticScan | null {
  if (!Number.isFinite(targetArea) || targetArea <= 0 || outlines.length === 0) return null;
  const cos = Math.cos(phi), sin = Math.sin(phi);
  let minS = Infinity, maxS = -Infinity;
  const projected = outlines.map(({ pts, sign }) => ({
    sign,
    pts: pts.map(point => {
      const dx = point.x - centroid.x;
      const dy = point.y - centroid.y;
      const projectedPoint = { x: dx * cos + dy * sin, y: -dx * sin + dy * cos };
      minS = Math.min(minS, projectedPoint.x);
      maxS = Math.max(maxS, projectedPoint.x);
      return projectedPoint;
    }),
  }));
  if (!Number.isFinite(minS) || !Number.isFinite(maxS) || maxS <= minS) return null;

  let geometricArea = 0;
  let geometricFirstMoment = 0;
  for (const polygon of projected) {
    const moments = polygonMoments(polygon.pts);
    geometricArea += polygon.sign * moments.area;
    geometricFirstMoment += polygon.sign * moments.firstMomentS;
  }
  if (!Number.isFinite(geometricArea) || geometricArea <= 0) return null;

  const momentsBelow = (limit: number): PolygonMoments => {
    let area = 0;
    let firstMomentS = 0;
    for (const polygon of projected) {
      const moments = polygonMoments(clipRingAtS(polygon.pts, limit));
      area += polygon.sign * moments.area;
      firstMomentS += polygon.sign * moments.firstMomentS;
    }
    return { area, firstMomentS };
  };

  const halfArea = geometricArea / 2;
  // The equal-area (plastic) axis can be non-unique. When the section has a
  // void — an open region with no material — the area on each side of the
  // axis stays exactly A/2 across the whole void, so every axis position
  // inside the void satisfies the equal-area condition. A naive bisection
  // converges to an arbitrary void edge because of floating-point noise:
  // area-left == A/2 compares as slightly *below* A/2, so `low` walks right
  // through the entire void until material resumes. Detect the flat band and
  // place the axis at the centroid (s = 0 in centroid-shifted coordinates),
  // clamped to the band — deterministic and physically meaningful. For
  // sections without a void the band collapses to the unique axis, so the
  // result is unchanged.
  const areaTol = Math.max(Math.abs(halfArea) * 1e-10, 1e-9);
  const areaDev = (limit: number): number => momentsBelow(limit).area - halfArea;

  // 1. Bisect to any point inside the flat band (area-left within tolerance).
  let low = minS;
  let high = maxS;
  let x0 = (minS + maxS) / 2;
  for (let i = 0; i < 80; i += 1) {
    const middle = (low + high) / 2;
    if (middle === low || middle === high) { x0 = middle; break; }
    const dev = areaDev(middle);
    if (dev < -areaTol) low = middle;        // area-left < half
    else if (dev > areaTol) high = middle;   // area-left > half
    else { x0 = middle; break; }             // inside the flat band
  }

  // 2. Expand to the full flat band [flatLo, flatHi].
  let flatLo = x0;
  let flatHi = x0;
  if (Math.abs(areaDev(x0)) <= areaTol) {
    // left edge: smallest limit where area-left enters the half band
    let lo = minS, hi = x0;
    for (let i = 0; i < 80; i += 1) {
      const mid = (lo + hi) / 2;
      if (mid === lo || mid === hi) break;
      if (areaDev(mid) < -areaTol) lo = mid; else hi = mid;
    }
    flatLo = hi;
    // right edge: largest limit where area-left stays in the half band
    let lo2 = x0, hi2 = maxS;
    for (let i = 0; i < 80; i += 1) {
      const mid = (lo2 + hi2) / 2;
      if (mid === lo2 || mid === hi2) break;
      if (areaDev(mid) <= areaTol) lo2 = mid; else hi2 = mid;
    }
    flatHi = lo2;
  }

  // 3. Place the axis at the centroid (s = 0), clamped to the flat band.
  const axisPosition = Math.max(flatLo, Math.min(flatHi, 0));
  const below = momentsBelow(axisPosition);
  const aboveArea = geometricArea - below.area;
  const aboveFirstMoment = geometricFirstMoment - below.firstMomentS;
  const modulus = axisPosition * below.area - below.firstMomentS
    + aboveFirstMoment - axisPosition * aboveArea;
  const areaScale = targetArea / geometricArea;
  return {
    axisPosition,
    modulus: Math.max(0, modulus * areaScale),
  };
}

// ─── Geometry hit-testing helpers (rectangular selection) ─────────────────

export function pointInRect(p: Point, rx0: number, ry0: number, rx1: number, ry1: number): boolean {
  const x0 = Math.min(rx0, rx1), x1 = Math.max(rx0, rx1);
  const y0 = Math.min(ry0, ry1), y1 = Math.max(ry0, ry1);
  return p.x >= x0 && p.x <= x1 && p.y >= y0 && p.y <= y1;
}

/** Orientation-independent segment/segment intersection test. */
export function segmentsIntersect(p1: Point, p2: Point, p3: Point, p4: Point): boolean {
  const d = (a: Point, b: Point, c: Point) =>
    (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
  const d1 = d(p3, p4, p1);
  const d2 = d(p3, p4, p2);
  const d3 = d(p1, p2, p3);
  const d4 = d(p1, p2, p4);
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) {
    return true;
  }
  // Collinear / touching cases
  const on = (a: Point, b: Point, c: Point) =>
    Math.min(a.x, b.x) - 1e-9 <= c.x && c.x <= Math.max(a.x, b.x) + 1e-9 &&
    Math.min(a.y, b.y) - 1e-9 <= c.y && c.y <= Math.max(a.y, b.y) + 1e-9;
  if (d1 === 0 && on(p3, p4, p1)) return true;
  if (d2 === 0 && on(p3, p4, p2)) return true;
  if (d3 === 0 && on(p1, p2, p3)) return true;
  if (d4 === 0 && on(p1, p2, p4)) return true;
  return false;
}

/** All polygon vertices inside the rectangle (rect is convex ⇒ polygon inside). */
export function polygonInsideRect(pts: Point[], rx0: number, ry0: number, rx1: number, ry1: number): boolean {
  if (pts.length === 0) return false;
  return pts.every(p => pointInRect(p, rx0, ry0, rx1, ry1));
}

/** Polygon touches or crosses the rectangle (AutoCAD "crossing" test). */
export function polygonIntersectsRect(pts: Point[], rx0: number, ry0: number, rx1: number, ry1: number): boolean {
  if (pts.length === 0) return false;
  const corners = [
    { x: Math.min(rx0, rx1), y: Math.min(ry0, ry1) },
    { x: Math.max(rx0, rx1), y: Math.min(ry0, ry1) },
    { x: Math.max(rx0, rx1), y: Math.max(ry0, ry1) },
    { x: Math.min(rx0, rx1), y: Math.max(ry0, ry1) },
  ];
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    if (pointInRect(pts[i], rx0, ry0, rx1, ry1)) return true;
    const a = pts[i], b = pts[(i + 1) % n];
    for (let c = 0; c < 4; c++) {
      if (segmentsIntersect(a, b, corners[c], corners[(c + 1) % 4])) return true;
    }
  }
  return false;
}

// ─── Component property dispatcher ───────────────────────────────────────

export function computeComponentProps(comp: SectionComponent): PrimitiveProps {
  const { type, geometry, position, rotation } = comp;
  switch (type) {
    case 'rectangle': return rectangleProps(geometry, position, rotation);
    case 'circle': return circleProps(geometry, position);
    case 'hollow-circle': return hollowCircleProps(geometry, position);
    case 'triangle': return triangleProps(geometry, position, rotation);
    case 'polygon':
    case 'custom-shape': return polygonProps(geometry, position, rotation);
    case 'i-section': return iSectionProps(geometry, position, rotation);
    case 't-section': return tSectionProps(geometry, position, rotation);
    case 'l-section': return lSectionProps(geometry, position, rotation);
    case 'channel': return channelProps(geometry, position, rotation);
    case 'box': return boxProps(geometry, position, rotation);
    case 'hollow-rectangle': return hollowRectProps(geometry, position, rotation);
    case 'ellipse': return ellipseProps(geometry, position, rotation);
    default: return { area: 0, Ix_local: 0, Iy_local: 0, Ixy_local: 0, cx: 0, cy: 0, outline: [] };
  }
}

// ─── Composite section properties ─────────────────────────────────────────

/**
 * Translate a complete section so its current composite centre of gravity is
 * the engineering origin. This is a change of reference frame only: component
 * dimensions, rotations, and relative spacing remain unchanged.
 */
export function centerComponentsAtCG(components: SectionComponent[]): SectionComponent[] {
  if (components.length === 0) return components;
  const { props } = computeSectionProperties(components);
  const dx = props.centroidX;
  const dy = props.centroidY;
  if (!Number.isFinite(dx) || !Number.isFinite(dy) || props.area === 0) return components;

  const sectionSize = Math.max(
    Math.abs(props.xMin), Math.abs(props.xMax),
    Math.abs(props.yMin), Math.abs(props.yMax),
    1,
  );
  if (Math.abs(dx) <= sectionSize * 1e-12 && Math.abs(dy) <= sectionSize * 1e-12) return components;

  return components.map(component => ({
    ...component,
    position: {
      x: component.position.x - dx,
      y: component.position.y - dy,
    },
  }));
}

export function computeSectionProperties(components: SectionComponent[]): {
  props: import('./types').SectionProperties;
  componentProps: Map<string, PrimitiveProps>;
  trace: CalcTrace;
} {
  const visibleComps = components.filter(c => c.visible);
  const compProps = new Map<string, PrimitiveProps>();
  const traceSteps: CalcStep[] = [];
  const childTraces: CalcTrace[] = [];

  // Compute each component
  let totalArea = 0;
  let sumAx = 0, sumAy = 0;

  for (const comp of visibleComps) {
    const p = computeComponentProps(comp);
    compProps.set(comp.id, p);
    const sign = comp.operation === 'subtract' ? -1 : 1;
    totalArea += sign * p.area;
    sumAx += sign * p.area * p.cx;
    sumAy += sign * p.area * p.cy;

    childTraces.push({
      title: `${comp.name} (${comp.type})`,
      steps: [
        { label: 'Area', formula: 'A', substitution: `${fmt(p.area)}`, result: fmt(p.area), unit: 'mm²' },
        { label: 'Centroid X', formula: 'cx', substitution: `${fmt(p.cx)}`, result: fmt(p.cx), unit: 'mm' },
        { label: 'Centroid Y', formula: 'cy', substitution: `${fmt(p.cy)}`, result: fmt(p.cy), unit: 'mm' },
        { label: 'Ix (local)', formula: 'Ix', substitution: `${fmtSci(p.Ix_local)}`, result: fmtSci(p.Ix_local), unit: 'mm⁴' },
        { label: 'Iy (local)', formula: 'Iy', substitution: `${fmtSci(p.Iy_local)}`, result: fmtSci(p.Iy_local), unit: 'mm⁴' },
        { label: 'Operation', formula: '', substitution: comp.operation, result: comp.operation, unit: '' },
      ],
    });
  }

  if (totalArea === 0) {
    const emptyProps: import('./types').SectionProperties = {
      area: 0, centroidX: 0, centroidY: 0, Ix: 0, Iy: 0, Ixy: 0,
      rx: 0, ry: 0, Zx_top: 0, Zx_bottom: 0, Zy_left: 0, Zy_right: 0,
      Imax: 0, Imin: 0, principalAngle: 0, yMax: 0, yMin: 0, xMax: 0, xMin: 0,
      It: 0, Iu: 0, Iv: 0, iu: 0, iv: 0,
      uMax: 0, uMin: 0, vMax: 0, vMin: 0,
      WuP: 0, WuM: 0, WvP: 0, WvM: 0, Wplu: 0, Wplv: 0,
      auP: 0, auM: 0, avP: 0, avM: 0,
      yP: 0, zP: 0, uP: 0, vP: 0,
    };
    return { props: emptyProps, componentProps: compProps, trace: { title: 'Section Properties', steps: [], children: [] } };
  }

  let cx = sumAx / totalArea;
  let cy = sumAy / totalArea;
  // Eliminate floating-point residue after the section has been translated to
  // its CG-relative frame, so the reference origin is reported exactly (0,0).
  let coordinateScale = 1;
  for (const component of compProps.values()) {
    coordinateScale = Math.max(coordinateScale, Math.abs(component.cx), Math.abs(component.cy));
    for (const point of component.outline) {
      coordinateScale = Math.max(coordinateScale, Math.abs(point.x), Math.abs(point.y));
    }
  }
  const originTolerance = coordinateScale * 1e-12;
  if (Math.abs(cx) <= originTolerance) cx = 0;
  if (Math.abs(cy) <= originTolerance) cy = 0;

  traceSteps.push(
    { label: 'Total Area', formula: 'A = ΣAi', substitution: '', result: fmt(totalArea), unit: 'mm²' },
    { label: 'Centroid X̄', formula: 'x̄ = ΣAi·xi / ΣAi', substitution: `${fmt(sumAx)} / ${fmt(totalArea)}`, result: fmt(cx), unit: 'mm' },
    { label: 'Centroid Ȳ', formula: 'ȳ = ΣAi·yi / ΣAi', substitution: `${fmt(sumAy)} / ${fmt(totalArea)}`, result: fmt(cy), unit: 'mm' },
  );

  // Parallel axis theorem
  let Ix = 0, Iy = 0, Ixy = 0;
  let xMin = 0, xMax = 0, yMin = 0, yMax = 0;
  let hasOutlinePts = false;

  for (const comp of visibleComps) {
    const p = compProps.get(comp.id)!;
    const sign = comp.operation === 'subtract' ? -1 : 1;
    const dx = p.cx - cx;
    const dy = p.cy - cy;
    Ix += sign * (p.Ix_local + p.area * dy * dy);
    Iy += sign * (p.Iy_local + p.area * dx * dx);
    Ixy += sign * (p.Ixy_local + p.area * dx * dy);

    for (const pt of p.outline) {
      const px = pt.x - cx;
      const py = pt.y - cy;
      if (!hasOutlinePts) {
        xMin = px; xMax = px; yMin = py; yMax = py;
        hasOutlinePts = true;
      } else {
        if (px < xMin) xMin = px;
        if (px > xMax) xMax = px;
        if (py < yMin) yMin = py;
        if (py > yMax) yMax = py;
      }
    }
  }

  const rx = Math.sqrt(Math.abs(Ix / totalArea));
  const ry = Math.sqrt(Math.abs(Iy / totalArea));

  const Zx_top = yMax !== 0 ? Math.abs(Ix / yMax) : 0;
  const Zx_bottom = yMin !== 0 ? Math.abs(Ix / yMin) : 0;
  const Zy_left = xMin !== 0 ? Math.abs(Iy / xMin) : 0;
  const Zy_right = xMax !== 0 ? Math.abs(Iy / xMax) : 0;

  // Principal axes
  const avg = (Ix + Iy) / 2;
  const diff = (Ix - Iy) / 2;
  const R = Math.sqrt(diff * diff + Ixy * Ixy);
  const Imax = avg + R;
  const Imin = avg - R;
  // When Ixy is zero, the principal axes are still determined by which
  // centroidal inertia is larger: U is horizontal if Ix ≥ Iy, otherwise it
  // is vertical. The nonzero-Ixy formula selects the Imax direction directly.
  const principalAngle = Ixy === 0
    ? (diff < 0 ? 90 : 0)
    : (Math.atan2(-Ixy, diff) / 2) / DEG;

  traceSteps.push(
    { label: 'Ix', formula: 'Ix = Σ(Ici + Ai·di²)', substitution: '', result: fmtSci(Ix), unit: 'mm⁴' },
    { label: 'Iy', formula: 'Iy = Σ(Ici + Ai·di²)', substitution: '', result: fmtSci(Iy), unit: 'mm⁴' },
    { label: 'Ixy', formula: 'Ixy = Σ(Ixyi + Ai·dxi·dyi)', substitution: '', result: fmtSci(Ixy), unit: 'mm⁴' },
    { label: 'rx', formula: 'rx = √(Ix/A)', substitution: `√(${fmtSci(Ix)}/${fmt(totalArea)})`, result: fmt(rx), unit: 'mm' },
    { label: 'ry', formula: 'ry = √(Iy/A)', substitution: `√(${fmtSci(Iy)}/${fmt(totalArea)})`, result: fmt(ry), unit: 'mm' },
    { label: 'Zx (top)', formula: 'Zx = Ix/ymax', substitution: `${fmtSci(Ix)}/${fmt(Math.abs(yMax))}`, result: fmtSci(Zx_top), unit: 'mm³' },
    { label: 'Zx (bottom)', formula: 'Zx = Ix/ymin', substitution: `${fmtSci(Ix)}/${fmt(Math.abs(yMin))}`, result: fmtSci(Zx_bottom), unit: 'mm³' },
    { label: 'Imax', formula: '(Ix+Iy)/2 + √((Ix−Iy)/2)²+Ixy²)', substitution: '', result: fmtSci(Imax), unit: 'mm⁴' },
    { label: 'Imin', formula: '(Ix+Iy)/2 − √((Ix−Iy)/2)²+Ixy²)', substitution: '', result: fmtSci(Imin), unit: 'mm⁴' },
    { label: 'θp', formula: 'θ = ½·atan2(-2Ixy, Ix−Iy)', substitution: '', result: fmt(principalAngle), unit: '°' },
  );

  // ─── Principal (U-V) frame ──────────────────────────────────────────────
  // U-axis carries Imax at angle α (CCW from the horizontal user axis).
  // u = (x−x̄)·cosα + (y−ȳ)·sinα,  v = −(x−x̄)·sinα + (y−ȳ)·cosα
  const alphaRad = principalAngle * DEG;
  const cA = Math.cos(alphaRad), sA = Math.sin(alphaRad);
  let uMax = 0, uMin = 0, vMax = 0, vMin = 0;
  let hasUV = false;
  for (const comp of visibleComps) {
    const p = compProps.get(comp.id)!;
    for (const pt of p.outline) {
      const du = (pt.x - cx) * cA + (pt.y - cy) * sA;
      const dv = -(pt.x - cx) * sA + (pt.y - cy) * cA;
      if (!hasUV) {
        uMax = du; uMin = du; vMax = dv; vMin = dv;
        hasUV = true;
      } else {
        if (du > uMax) uMax = du;
        if (du < uMin) uMin = du;
        if (dv > vMax) vMax = dv;
        if (dv < vMin) vMin = dv;
      }
    }
  }
  const iu = Math.sqrt(Math.abs(Imax / totalArea));
  const iv = Math.sqrt(Math.abs(Imin / totalArea));
  const WuP = vMax !== 0 ? Math.abs(Imax / vMax) : 0;
  const WuM = vMin !== 0 ? Math.abs(Imax / vMin) : 0;
  const WvP = uMax !== 0 ? Math.abs(Imin / uMax) : 0;
  const WvM = uMin !== 0 ? Math.abs(Imin / uMin) : 0;
  const auP = uMax, auM = Math.abs(uMin), avP = vMax, avM = Math.abs(vMin);

  // ─── Torsional constant (St. Venant) ────────────────────────────────────
  let It = 0;
  for (const comp of visibleComps) {
    const sign = comp.operation === 'subtract' ? -1 : 1;
    It += sign * computeComponentTorsion(comp);
  }
  if (It < 0) It = 0;

  // ─── Plastic moduli & equal-area axes (polygon integration) ─────────────
  const outlines: SignedOutline[] = visibleComps.flatMap(comp =>
    componentPlasticOutlines(comp, compProps.get(comp.id)!),
  );
  const centroid = { x: cx, y: cy };

  // Y axis (horizontal user axis): s measured along global x (φ = 0)
  const scanY = sectionPlasticScan(outlines, 0, centroid, totalArea);
  const yP = scanY?.axisPosition ?? 0;
  // Z axis (vertical user axis): s measured along global y (φ = 90°)
  const scanZ = sectionPlasticScan(outlines, Math.PI / 2, centroid, totalArea);
  const zP = scanZ?.axisPosition ?? 0;
  // U/V axes: s measured along principal directions. Wpl is the absolute
  // first moment of area about the corresponding equal-area plastic axis.
  const scanU = sectionPlasticScan(outlines, alphaRad, centroid, totalArea);
  const uP = scanU?.axisPosition ?? 0;
  const Wplv = scanU?.modulus ?? 0; // plastic modulus about V (∫|u−uP|dA)
  const scanV = sectionPlasticScan(outlines, alphaRad + Math.PI / 2, centroid, totalArea);
  const vP = scanV?.axisPosition ?? 0;
  const Wplu = scanV?.modulus ?? 0; // plastic modulus about U (∫|v−vP|dA)

  traceSteps.push(
    { label: 'It (St. Venant)', formula: 'It = Σ(±Ji)', substitution: '', result: fmtSci(It), unit: 'mm⁴' },
    { label: 'Iu', formula: '(Ix+Iy)/2 + R', substitution: '', result: fmtSci(Imax), unit: 'mm⁴' },
    { label: 'Iv', formula: '(Ix+Iy)/2 − R', substitution: '', result: fmtSci(Imin), unit: 'mm⁴' },
    { label: 'iu', formula: 'iu = √(Iu/A)', substitution: '', result: fmt(iu), unit: 'mm' },
    { label: 'iv', formula: 'iv = √(Iv/A)', substitution: '', result: fmt(iv), unit: 'mm' },
    { label: 'Wu (+/−)', formula: 'Wu = Iu / v_extreme', substitution: '', result: `${fmtSci(WuP)} / ${fmtSci(WuM)}`, unit: 'mm³' },
    { label: 'Wv (+/−)', formula: 'Wv = Iv / u_extreme', substitution: '', result: `${fmtSci(WvP)} / ${fmtSci(WvM)}`, unit: 'mm³' },
    { label: 'Wpl,u', formula: '∫|v−vP| dA', substitution: '', result: fmtSci(Wplu), unit: 'mm³' },
    { label: 'Wpl,v', formula: '∫|u−uP| dA', substitution: '', result: fmtSci(Wplv), unit: 'mm³' },
    { label: 'yP', formula: 'area left of axis = A/2', substitution: '', result: fmt(yP), unit: 'mm' },
    { label: 'zP', formula: 'area below axis = A/2', substitution: '', result: fmt(zP), unit: 'mm' },
    { label: 'uP', formula: 'area left of axis = A/2', substitution: '', result: fmt(uP), unit: 'mm' },
    { label: 'vP', formula: 'area below axis = A/2', substitution: '', result: fmt(vP), unit: 'mm' },
  );

  return {
    props: {
      area: totalArea,
      centroidX: cx,
      centroidY: cy,
      Ix, Iy, Ixy,
      rx, ry,
      Zx_top, Zx_bottom,
      Zy_left, Zy_right,
      Imax, Imin,
      principalAngle,
      yMax, yMin, xMax, xMin,
      It,
      Iu: Imax, Iv: Imin,
      iu, iv,
      uMax, uMin, vMax, vMin,
      WuP, WuM, WvP, WvM,
      Wplu, Wplv,
      auP, auM, avP, avM,
      yP, zP, uP, vP,
    },
    componentProps: compProps,
    trace: { title: 'Section Properties', steps: traceSteps, children: childTraces },
  };
}

// ─── Stress calculation ───────────────────────────────────────────────────

export function computeStress(
  props: import('./types').SectionProperties,
  loads: import('./types').StressInput,
): {
  maxCompression: number;
  maxTension: number;
  stressAt: (x: number, y: number) => number;
  neutralAxisAngle: number;
  trace: CalcTrace;
} {
  const { P, Mx, My } = loads;
  const { area, Ix, Iy, Ixy, xMin, xMax, yMin, yMax } = props;

  const stressAt = (x: number, y: number) => {
    if (area === 0) return 0;
    // For symmetric sections (Ixy ≈ 0), simplified formula
    if (Math.abs(Ixy) < 1e-6) {
      return (area > 0 ? P / area : 0) + (Ix !== 0 ? (Mx * y) / Ix : 0) + (Iy !== 0 ? (My * x) / Iy : 0);
    }
    // General formula for asymmetric sections
    const denom = Ix * Iy - Ixy * Ixy;
    if (Math.abs(denom) < 1e-10) return 0;
    return (area > 0 ? P / area : 0)
      + ((Mx * Iy - My * Ixy) * y + (My * Ix - Mx * Ixy) * x) / denom;
  };

  // Compute corner stresses
  const corners = [
    { x: xMin, y: yMin },
    { x: xMax, y: yMin },
    { x: xMin, y: yMax },
    { x: xMax, y: yMax },
  ];
  let maxC = 0, maxT = 0;
  for (const c of corners) {
    const s = stressAt(c.x, c.y);
    if (s < maxC) maxC = s;
    if (s > maxT) maxT = s;
  }

  const neutralAxisAngle = My !== 0 ? Math.atan(-Mx * Iy / (My * Ix)) / DEG : 90;

  const trace: CalcTrace = {
    title: 'Stress Analysis',
    steps: [
      { label: 'Axial Stress', formula: 'σa = P/A', substitution: `${fmt(P)} / ${fmt(area)}`, result: fmt(area > 0 ? P / area : 0), unit: 'MPa' },
      { label: 'Max Compression', formula: '', substitution: '', result: fmt(maxC), unit: 'MPa' },
      { label: 'Max Tension', formula: '', substitution: '', result: fmt(maxT), unit: 'MPa' },
    ],
  };

  return { maxCompression: maxC, maxTension: maxT, stressAt, neutralAxisAngle, trace };
}

// ─── Formatting helpers ──────────────────────────────────────────────────

function fmt(n: number): string {
  if (Math.abs(n) < 0.005) return '0.00';
  return n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function fmtSci(n: number): string {
  if (Math.abs(n) < 0.01) return '0.00';
  if (Math.abs(n) >= 1e6) return n.toExponential(3);
  return fmt(n);
}

export { fmt, fmtSci };
