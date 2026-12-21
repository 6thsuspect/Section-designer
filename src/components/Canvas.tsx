'use client';
import { cadRegion, synchronizeCadRegion } from '@/engine/cadRegion';
import { cadPathPoints } from '@/engine/cadPath';
import React, { useRef, useState, useCallback, useEffect, useMemo } from 'react';
import { visibleViewportBounds } from '@/engine/viewport';
import { clipInfiniteLine, extendAxisThroughPoints, zeroFieldAxisThroughPoints, type AxisBounds, type AxisSegment } from '@/engine/axisGeometry';
import { draftInRect, dimensionGeometry, drawingEntityPoints, clipCadConstruction } from '@/engine/cad';
import CadDimension from './CadDimension';
import type { CadApi } from './CadCommands';
import type { StoreState } from '@/store/useStore';
import type { Point, SectionComponent } from '@/engine/types';
import { computeComponentProps } from '@/engine/geometry';
import { pickComponent, selectByRect } from '@/engine/selection';

/** Pick-box half size in screen pixels for click selection near edges/nodes. */
const PICKBOX_PX = 5;
/** Movement (px) before a press on empty space becomes a selection window. */
const DRAG_THRESHOLD_PX = 3;
import { combinedVoids, componentRenderRings } from '@/engine/combine';
import { findObjectSnap, linkedIds, SNAP_LABELS, type SnapResult } from '@/engine/osnap';

/** Snap aperture in screen pixels (AutoCAD APERTURE default ≈ 10). */
const SNAP_APERTURE_PX = 12;
/** Object-snap tracking: X/Y alignment aperture (px). */
const GUIDE_ALIGN_PX = 8;
/** Max length of perpendicular face guides (px). */
const GUIDE_PERP_PX = 220;
/** How close the cursor must be to the selected object to show hover guides (px). */
const GUIDE_HOVER_APERTURE_PX = 14;
/** Hover aperture around centroid/analysis markers that reveals edge dimensions (px). */
const CG_HOVER_PX = 12;

import { computeCgDimensions, isNearCg, type CgDimensions } from '@/engine/cgDimensions';
import { computeGuides, findAlignment, guideFeatures, hoverSource, referenceFeatures, translateFeatures, type Guide, type GuideFeatures, type RefFeatures } from '@/engine/guides';
import { resolveCanvasPalette, DEFAULT_CANVAS_THEME, type CanvasPalette } from '@/engine/canvasTheme';

const DEFAULT_PALETTE = resolveCanvasPalette(DEFAULT_CANVAS_THEME);

interface Props {
  store: StoreState;
  cad?: CadApi;
  showGrid: boolean;
  /** Show/hide all canvas axes and analysis-axis overlays. */
  showAxes: boolean;
  /** Object Snap enabled (OSNAP / F3). */
  osnap: boolean;
  /** Show OSNAP dimensions / labels (independent of snapping). Default true. */
  osnapLabels?: boolean;
  viewBox: { x: number; y: number; w: number; h: number };
  setViewBox: React.Dispatch<React.SetStateAction<{ x: number; y: number; w: number; h: number }>>;
  dimensionFontScale: number;
  /** Canvas colour theme (presentation only). */
  palette?: CanvasPalette;
}

const GRID_SIZES = [10, 25, 50, 100, 250, 500, 1000];
// A small screen-space margin keeps endpoints just clear of the section edge.
const AXIS_EDGE_MARGIN_PX = 8;
// Preserve usable global coordinate axes when there is no section to bound them.
const EMPTY_ORIGIN_AXIS_EXTENT_PX = 1000;

type OverlayAxisLine = { id: string; segment: AxisSegment };
type AxisLabel = { id: 'x' | 'y' | 'u' | 'v'; position: Point };
type AnalysisPointMarker = {
  id: string;
  label: string;
  kind: 'plastic' | 'elastic';
  point: Point;
};
type HoverReferencePoint = AnalysisPointMarker | {
  id: 'centroid';
  label: 'Centroid';
  kind: 'centroid';
  point: Point;
};
type ReferencePointHover = {
  point: Point;
  primary: HoverReferencePoint;
  coincidentPoints: HoverReferencePoint[];
};

type AnalysisAxisOverlay = {
  originX: AxisSegment | null;
  originY: AxisSegment | null;
  centroidal: OverlayAxisLine[];
  plastic: OverlayAxisLine[];
  principal: OverlayAxisLine[];
  elastic: OverlayAxisLine[];
  points: AnalysisPointMarker[];
  principalAreElastic: boolean;
  labels: AxisLabel[];
  centroidDetail: string;
  plasticDetail: string;
  principalDetail: string;
  elasticDetail: string;
};

function getGridSize(viewW: number): number {
  const target = viewW / 10;
  return GRID_SIZES.find(s => s >= target) ?? 1000;
}

function formatAxisCoordinate(value: number): string {
  if (!Number.isFinite(value)) return '—';
  return Math.abs(value) < 0.005 ? '0.00' : value.toFixed(2);
}

/** Find the point on a finite segment nearest to an arbitrary reference point. */
function closestPointOnSegment(point: Point, segment: AxisSegment): Point {
  const dx = segment.end.x - segment.start.x;
  const dy = segment.end.y - segment.start.y;
  const lengthSquared = dx * dx + dy * dy;
  if (lengthSquared === 0) return { ...segment.start };
  const t = Math.max(0, Math.min(1, ((point.x - segment.start.x) * dx + (point.y - segment.start.y) * dy) / lengthSquared));
  return { x: segment.start.x + t * dx, y: segment.start.y + t * dy };
}

/** Place an axis label near the positive end of the visible finite segment. */
function positiveAxisLabelPoint(
  segment: AxisSegment,
  origin: Point,
  direction: Point,
  bounds: AxisBounds,
  unitsPerPixel: number,
): Point | null {
  const length = Math.hypot(direction.x, direction.y);
  if (!length) return null;
  const unit = { x: direction.x / length, y: direction.y / length };
  const visibleSegment = clipInfiniteLine(origin, unit, bounds);
  if (!visibleSegment) return null;
  const project = (point: Point) => (point.x - origin.x) * unit.x + (point.y - origin.y) * unit.y;
  const segmentRange = [project(segment.start), project(segment.end)].sort((a, b) => a - b);
  const visibleRange = [project(visibleSegment.start), project(visibleSegment.end)].sort((a, b) => a - b);
  const low = Math.max(segmentRange[0], visibleRange[0]);
  const high = Math.min(segmentRange[1], visibleRange[1]);
  if (high < low) return null;

  const inset = Math.min(unitsPerPixel * 18, (high - low) * 0.08);
  const along = high - inset;
  return { x: origin.x + unit.x * along, y: origin.y + unit.y * along };
}

type SelectionRect = { x0: number; y0: number; x1: number; y1: number; mode: 'window' | 'crossing'; additive: boolean } | null;

export default function Canvas({ store, showGrid, showAxes, osnap, osnapLabels = true, viewBox, setViewBox, dimensionFontScale, palette: paletteProp, cad }: Props) {
  const palette = paletteProp ?? DEFAULT_PALETTE;
  const svgRef = useRef<SVGSVGElement>(null);
  const draftDrag = useRef<{ id: string; start: Point; delta: Point } | null>(null);
  const [draftDelta, setDraftDelta] = useState<Point & { id?: string }>({ x: 0, y: 0 });
  const [isPanning, setIsPanning] = useState(false);
  const panStartRef = useRef<{ x: number; y: number; vbx: number; vby: number }>({ x: 0, y: 0, vbx: 0, vby: 0 });
  const [dragId, setDragId] = useState<string | null>(null);
  const dragStartRef = useRef<{ x: number; y: number; ox: number; oy: number; others: { id: string; x: number; y: number }[] }>({ x: 0, y: 0, ox: 0, oy: 0, others: [] });
  const [mouseWorld, setMouseWorld] = useState<Point>({ x: 0, y: 0 });
  // Active snap plus world-units-per-pixel at detection time (for glyph sizing).
  const [snap, setSnap] = useState<(SnapResult & { px: number }) | null>(null);
  // Dynamic object-snap guide lines (drag / hover), with world-units-per-pixel.
  const [dragGuides, setDragGuides] = useState<{ guides: Guide[]; px: number } | null>(null);
  const [hoverGuides, setHoverGuides] = useState<{ guides: Guide[]; px: number; key: string } | null>(null);
  // Geometry captured at drag start: moving features (at start position) + static references.
  const guideDragRef = useRef<{ base: GuideFeatures; refs: RefFeatures[] } | null>(null);

  // Canvas element size (for zoom-aware sizes during render) + pointer presence.
  const [svgSize, setSvgSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 });
  const [pointerInside, setPointerInside] = useState(false);
  useEffect(() => {
    const svg = svgRef.current;
    if (!svg || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(entries => {
      const r = entries[0]?.contentRect;
      if (r) setSvgSize({ w: r.width, h: r.height });
    });
    ro.observe(svg);
    return () => ro.disconnect();
  }, []);

  // Rectangular (AutoCAD-style) selection state
  const [selRect, setSelRect] = useState<SelectionRect>(null);
  const selStartRef = useRef<{ sx: number; sy: number; wx: number; wy: number; additive: boolean } | null>(null);
  const selRectRef = useRef<SelectionRect>(null);

  // ─── Screen ↔ world transform ────────────────────────────────────────────
  // The SVG uses preserveAspectRatio="xMidYMid meet" (default): the viewBox is
  // scaled UNIFORMLY and letterboxed inside the element. The previous mapping
  // assumed independent x/y scales filling the whole rect, which introduced a
  // cursor offset whenever the canvas was not square. Compute the actual
  // uniform scale + centering offsets and use them everywhere.
  const getViewTransform = useCallback(() => {
    const svg = svgRef.current;
    if (!svg) return { scale: 1, offX: 0, offY: 0, left: 0, top: 0 };
    const rect = svg.getBoundingClientRect();
    const scale = rect.width > 0 && rect.height > 0
      ? Math.min(rect.width / viewBox.w, rect.height / viewBox.h)
      : 1;
    const offX = (rect.width - viewBox.w * scale) / 2;
    const offY = (rect.height - viewBox.h * scale) / 2;
    return { scale, offX, offY, left: rect.left, top: rect.top };
  }, [viewBox]);

  // Convert screen (client) coordinates to engineering world coordinates (Y-up)
  const svgToWorld = useCallback((clientX: number, clientY: number): Point => {
    const { scale, offX, offY, left, top } = getViewTransform();
    const sx = viewBox.x + (clientX - left - offX) / scale;
    const sy = viewBox.y + (clientY - top - offY) / scale;
    return {
      x: sx,
      // Negate Y because we use scale(1,-1) transform - engineering Y is up
      y: -sy,
    };
  }, [getViewTransform, viewBox]);

  // AutoCAD-style cursor-anchored wheel zoom. Work entirely in SVG viewBox
  // coordinates here (whose Y points down); mixing engineering Y-up values
  // into viewBox.y was the source of the previous vertical cursor drift.
  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      setViewBox(current => {
        const rect = svg.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return current;

        const scale = Math.min(rect.width / current.w, rect.height / current.h);
        const offX = (rect.width - current.w * scale) / 2;
        const offY = (rect.height - current.h * scale) / 2;
        const cursorX = current.x + (e.clientX - rect.left - offX) / scale;
        const cursorY = current.y + (e.clientY - rect.top - offY) / scale;

        // Exponential scaling handles both wheel notches and high-resolution
        // trackpads smoothly. Negative delta (wheel up) zooms in.
        const wheelDelta = e.deltaMode === WheelEvent.DOM_DELTA_LINE
          ? e.deltaY * 16
          : e.deltaMode === WheelEvent.DOM_DELTA_PAGE ? e.deltaY * rect.height : e.deltaY;
        const requestedFactor = Math.max(0.5, Math.min(2, Math.exp(wheelDelta * 0.0015)));
        const nextWidth = Math.max(1e-4, Math.min(1e12, current.w * requestedFactor));
        const factor = nextWidth / current.w;
        const nextHeight = current.h * factor;

        return {
          x: cursorX - (cursorX - current.x) * factor,
          y: cursorY - (cursorY - current.y) * factor,
          w: nextWidth,
          h: nextHeight,
        };
      });
    };
    svg.addEventListener('wheel', onWheel, { passive: false });
    return () => svg.removeEventListener('wheel', onWheel);
  }, [setViewBox]);

  // Reference geometry for hover guides around the current selection.
  const selectionKey = store.selectedIds.join('|');
  const hoverGeometry = useMemo(() => {
    if (!osnap || store.selectedIds.length === 0) return null;
    const comps = store.project.components;
    const selected = comps.filter(c => c.visible && store.selectedIds.includes(c.id));
    if (selected.length === 0) return null;
    const exclude = new Set(selected.flatMap(c => [...linkedIds(c.id, comps)]));
    const merged: GuideFeatures = { points: [], segments: [] };
    for (const c of selected) {
      const f = guideFeatures(c);
      merged.points.push(...f.points);
      merged.segments.push(...f.segments);
    }
    return { selected: merged, refs: referenceFeatures(comps, exclude) };
  }, [osnap, store.selectedIds, store.project.components]);

  // ─── Pointer interactions ────────────────────────────────────────────────
  const handlePointerDown = useCallback((e: React.PointerEvent) => {
    if (e.button === 1 || (e.button === 0 && e.shiftKey)) {
      // Pan (middle button or Shift+left)
      setIsPanning(true);
      panStartRef.current = { x: e.clientX, y: e.clientY, vbx: viewBox.x, vby: viewBox.y };
      svgRef.current?.setPointerCapture(e.pointerId);
      e.preventDefault();
    } else if (e.button === 0) {
      // Any press that reaches the canvas (empty space, grid, axes — objects
      // stop propagation) starts a potential pick / window / crossing selection.
      const world = svgToWorld(e.clientX, e.clientY);
      selStartRef.current = { sx: e.clientX, sy: e.clientY, wx: world.x, wy: world.y, additive: e.ctrlKey || e.metaKey };
      svgRef.current?.setPointerCapture(e.pointerId);
      e.preventDefault();
    }
  }, [viewBox, svgToWorld]);

  const handlePointerMove = useCallback((e: React.PointerEvent) => {
    const world = svgToWorld(e.clientX, e.clientY);
    if (draftDrag.current && !cad?.pointInput) {
      const delta = { x: world.x - draftDrag.current.start.x, y: world.y - draftDrag.current.start.y };
      draftDrag.current.delta = delta; setDraftDelta({ ...delta, id: draftDrag.current.id }); return;
    }
    setMouseWorld(world);
    setPointerInside(true);

    if (isPanning) {
      const { scale } = getViewTransform();
      const dx = (e.clientX - panStartRef.current.x) / scale;
      const dy = (e.clientY - panStartRef.current.y) / scale;
      setViewBox({
        ...viewBox,
        x: panStartRef.current.vbx - dx,
        y: panStartRef.current.vby - dy,
      });
      return;
    }

    if (dragId) {
      const comp = store.project.components.find(c => c.id === dragId);
      if (comp && !comp.locked) {
        const dx = world.x - dragStartRef.current.x;
        const dy = world.y - dragStartRef.current.y;
        const raw = { x: dragStartRef.current.ox + dx, y: dragStartRef.current.oy + dy };
        // Alt while dragging temporarily overrides OSNAP (free move).
        const px = 1 / getViewTransform().scale;
        const snapped = osnap && !e.altKey
          ? findObjectSnap(comp, raw, store.project.components, {
              tolerance: SNAP_APERTURE_PX * px,
              excludeIds: new Set([comp.id, ...dragStartRef.current.others.map(o => o.id)]
                .flatMap(id => [...linkedIds(id, store.project.components)])),
              nodes: [{ x: 0, y: 0 }],
            })
          : null;
        setSnap(snapped ? { ...snapped, px } : null);
        let target = snapped?.position ?? raw;
        // Object-snap tracking: without a point snap, pull the object onto the
        // X / Y of nearby reference points, then show the guide lines.
        const gd = guideDragRef.current;
        if (osnap && !e.altKey && gd) {
          const origin = { x: dragStartRef.current.ox, y: dragStartRef.current.oy };
          if (!snapped) {
            const moving = translateFeatures(gd.base, { x: raw.x - origin.x, y: raw.y - origin.y });
            const align = findAlignment(moving.points, gd.refs, GUIDE_ALIGN_PX * px);
            target = { x: raw.x + (align.dx ?? 0), y: raw.y + (align.dy ?? 0) };
          }
          const placed = translateFeatures(gd.base, { x: target.x - origin.x, y: target.y - origin.y });
          setDragGuides({
            guides: computeGuides(placed, gd.refs, {
              alignTolerance: Math.max(1e-9, 0.25 * px),
              perpRadius: GUIDE_PERP_PX * px,
              maxPerpendicular: 3,
            }),
            px,
          });
        } else {
          setDragGuides(null);
        }
        // Move every other selected object by the same (snapped) displacement.
        const ddx = target.x - dragStartRef.current.ox;
        const ddy = target.y - dragStartRef.current.oy;
        store.moveComponents([
          { id: dragId, position: target },
          ...dragStartRef.current.others.map(o => ({ id: o.id, position: { x: o.x + ddx, y: o.y + ddy } })),
        ], { history: false });
      }
      return;
    }

    // Hover guides: from the selected object's point under the cursor.
    if (hoverGeometry && !selStartRef.current) {
      const px = 1 / getViewTransform().scale;
      const source = hoverSource(hoverGeometry.selected, world, GUIDE_HOVER_APERTURE_PX * px);
      if (source) {
        const onFace = hoverGeometry.selected.segments.filter(s => {
          const vx = s.b.x - s.a.x, vy = s.b.y - s.a.y;
          const len = Math.hypot(vx, vy);
          if (len < 1e-12) return false;
          const cross = Math.abs((source.x - s.a.x) * vy - (source.y - s.a.y) * vx) / len;
          const t = ((source.x - s.a.x) * vx + (source.y - s.a.y) * vy) / (len * len);
          return cross < 1e-6 * Math.max(1, len) && t >= -1e-9 && t <= 1 + 1e-9;
        });
        setHoverGuides({
          guides: computeGuides({ points: [source], segments: onFace }, hoverGeometry.refs, {
            alignTolerance: GUIDE_ALIGN_PX * px,
            perpRadius: GUIDE_PERP_PX * px,
            maxPerpendicular: 3,
          }),
          px,
          key: selectionKey,
        });
      } else if (hoverGuides) {
        setHoverGuides(null);
      }
    } else if (hoverGuides) {
      setHoverGuides(null);
    }

    // Rectangle selection while dragging on empty space
    const start = selStartRef.current;
    if (start) {
      const movedPx = Math.hypot(e.clientX - start.sx, e.clientY - start.sy);
      if (movedPx > DRAG_THRESHOLD_PX || selRectRef.current) {
        // Left → right = Window (fully inside); right → left = Crossing.
        const mode: 'window' | 'crossing' = e.clientX >= start.sx ? 'window' : 'crossing';
        const rect: SelectionRect = {
          x0: start.wx, y0: start.wy, x1: world.x, y1: world.y, mode, additive: start.additive || e.ctrlKey || e.metaKey,
        };
        selRectRef.current = rect;
        setSelRect(rect);
      }
    }
  }, [isPanning, dragId, viewBox, svgToWorld, getViewTransform, setViewBox, store, osnap, hoverGeometry, hoverGuides, selectionKey, cad?.pointInput]);

  const finishPointer = useCallback((e: React.PointerEvent) => {
    if (draftDrag.current) {
      const { id, delta } = draftDrag.current;
      draftDrag.current = null; setDraftDelta({ x: 0, y: 0 });
      if (svgRef.current?.hasPointerCapture(e.pointerId)) svgRef.current.releasePointerCapture(e.pointerId);
      if (e.type !== 'pointercancel' && (delta.x || delta.y)) store.setProject({ ...store.project, drawingEntities: store.project.drawingEntities?.map(entity => entity.id !== id ? entity : synchronizeCadRegion({ ...entity, points: entity.points.map(p => ({ x: p.x + delta.x, y: p.y + delta.y })) })) });
      return;
    }
    if (svgRef.current?.hasPointerCapture(e.pointerId)) {
      svgRef.current.releasePointerCapture(e.pointerId);
    }
    setIsPanning(false);

    if (dragId) {
      setDragId(null);
      setSnap(null);
      setDragGuides(null);
      guideDragRef.current = null;
    } else if (selStartRef.current) {
      const start = selStartRef.current;
      const rect = selRectRef.current;
      if (rect) {
        const ids = [...selectByRect(store.project.components, rect, rect.mode), ...(store.project.drawingEntities ?? []).filter(entity => draftInRect(entity, rect, rect.mode === 'crossing')).map(entity => entity.id)];
        store.selectComponents(rect.additive ? [...new Set([...store.selectedIds, ...ids])] : ids);
      } else {
        // Click: pick-box selection near edges/nodes, otherwise deselect.
        const world = svgToWorld(e.clientX, e.clientY);
        const picked = pickComponent(store.project.components, world, PICKBOX_PX / getViewTransform().scale);
        if (picked) {
          if (start.additive) {
            store.selectComponents(store.selectedIds.includes(picked.id)
              ? store.selectedIds.filter(id => id !== picked.id)
              : [...store.selectedIds, picked.id]);
          } else {
            store.selectComponent(picked.id);
          }
        } else if (!start.additive) {
          store.selectComponent(null);
        }
      }
      selStartRef.current = null;
      selRectRef.current = null;
      setSelRect(null);
    }
  }, [dragId, store, svgToWorld, getViewTransform]);

  // Escape cancels an in-progress rectangle selection
  useEffect(() => {
    if (!selRect) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        selStartRef.current = null;
        selRectRef.current = null;
        setSelRect(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selRect]);

  const startDrag = useCallback((id: string, e: React.PointerEvent) => {
    e.stopPropagation();
    const comp = store.project.components.find(c => c.id === id);
    if (!comp) return;
    if (e.ctrlKey || e.metaKey) {
      // Ctrl/⌘-click toggles the shape in the multi-selection (e.g. to Combine).
      store.selectComponents(store.selectedIds.includes(id)
        ? store.selectedIds.filter(x => x !== id)
        : [...store.selectedIds, id]);
      return;
    }
    if (comp.associationKind === 'combined-cutout' && comp.managedByParent) {
      // Cut-outs of a combined section are selectable (for Delete Cutout) but not draggable.
      store.selectComponent(id);
      return;
    }
    if (comp.locked) {
      // Locked (frozen) objects can be selected to inspect, but not moved.
      store.selectComponent(id);
      return;
    }
    const alreadySelected = store.selectedIds.includes(id);
    if (!alreadySelected) store.selectComponent(id);
    // One undo entry per drag (moves during the drag skip history)
    store.pushUndoSnapshot();
    const world = svgToWorld(e.clientX, e.clientY);
    // Dragging one object of a multi-selection moves the whole selection.
    const others = alreadySelected
      ? store.project.components
          .filter(c => c.id !== id && store.selectedIds.includes(c.id) && !c.locked && !c.managedByParent)
          .map(c => ({ id: c.id, x: c.position.x, y: c.position.y }))
      : [];
    dragStartRef.current = { x: world.x, y: world.y, ox: comp.position.x, oy: comp.position.y, others };
    // Capture guide geometry once per drag (references do not move).
    const movingIds = [id, ...others.map(o => o.id)];
    const base: GuideFeatures = { points: [], segments: [] };
    for (const mid of movingIds) {
      const mc = store.project.components.find(c => c.id === mid);
      if (!mc) continue;
      const f = guideFeatures(mc);
      base.points.push(...f.points);
      base.segments.push(...f.segments);
    }
    const exclude = new Set(movingIds.flatMap(mid => [...linkedIds(mid, store.project.components)]));
    guideDragRef.current = { base, refs: referenceFeatures(store.project.components, exclude) };
    setHoverGuides(null);
    setDragId(id);
    // Capture the pointer so the drag keeps tracking outside the canvas
    svgRef.current?.setPointerCapture(e.pointerId);
  }, [store, svgToWorld]);

  const gridSize = cad?.spacing ?? getGridSize(viewBox.w);
  const visibleBounds = visibleViewportBounds(viewBox, svgSize.w, svgSize.h);
  // World units per screen pixel for the current zoom.
  const pxNow = svgSize.w > 0 && svgSize.h > 0
    ? 1 / Math.min(svgSize.w / viewBox.w, svgSize.h / viewBox.h)
    : 1;
  const axisOverlay = useMemo<AnalysisAxisOverlay | null>(() => {
    const props = store.properties;
    if (!showAxes || !props || props.area <= 0) return null;

    // The SVG viewBox is Y-down, while the drawing uses engineering Y-up.
    const viewport = visibleViewportBounds(viewBox, svgSize.w, svgSize.h);
    const bounds: AxisBounds = {
      xMin: viewport.x,
      xMax: viewport.x + viewport.w,
      yMin: -viewport.y - viewport.h,
      yMax: -viewport.y,
    };
    const center = { x: props.centroidX, y: props.centroidY };
    const sectionPoints = store.project.components
      .filter(component => component.visible)
      .flatMap(component => computeComponentProps(component).outline);
    if (sectionPoints.length === 0) return null;

    // Keep analysis axes close to the section: add only a small screen-space
    // margin beyond each extreme projected point.
    const extension = AXIS_EDGE_MARGIN_PX * pxNow;
    const originX = extendAxisThroughPoints({ x: 0, y: 0 }, { x: 1, y: 0 }, sectionPoints, extension);
    const originY = extendAxisThroughPoints({ x: 0, y: 0 }, { x: 0, y: 1 }, sectionPoints, extension);
    const makeAxis = (id: string, point: Point, direction: Point): OverlayAxisLine | null => {
      const segment = extendAxisThroughPoints(point, direction, sectionPoints, extension);
      return segment ? { id, segment } : null;
    };
    const centroidalX = makeAxis('centroidal-x', center, { x: 1, y: 0 });
    const centroidalY = makeAxis('centroidal-y', center, { x: 0, y: 1 });
    const centroidal = [centroidalX, centroidalY].filter((axis): axis is OverlayAxisLine => axis !== null);
    const plasticX = makeAxis('plastic-x', { x: center.x, y: center.y + props.zP }, { x: 1, y: 0 });
    const plasticY = makeAxis('plastic-y', { x: center.x + props.yP, y: center.y }, { x: 0, y: 1 });
    const plastic = [plasticX, plasticY].filter((axis): axis is OverlayAxisLine => axis !== null);

    const alpha = props.principalAngle * Math.PI / 180;
    const directionU = { x: Math.cos(alpha), y: Math.sin(alpha) };
    const directionV = { x: -Math.sin(alpha), y: Math.cos(alpha) };
    const principalU = makeAxis('principal-u', center, directionU);
    const principalV = makeAxis('principal-v', center, directionV);
    const principal = [principalU, principalV].filter((axis): axis is OverlayAxisLine => axis !== null);

    const loads = store.project.loads;
    const hasBendingLoad = !!loads && (Math.abs(loads.Mx) > 1e-12 || Math.abs(loads.My) > 1e-12);
    const hasAxialLoad = !!loads && Math.abs(loads.P) > 1e-12;
    const principalAreElastic = !hasBendingLoad && !hasAxialLoad;
    const elastic: OverlayAxisLine[] = [];
    let elasticDetail: string;

    if (hasBendingLoad && store.stressResult) {
      const stressResult = store.stressResult;
      const segment = zeroFieldAxisThroughPoints(
        (x, y) => stressResult.stressAt(x, y),
        center,
        sectionPoints,
        extension,
      );
      if (segment) {
        elastic.push({ id: 'elastic-loaded', segment });
        const angle = Math.atan2(segment.end.y - segment.start.y, segment.end.x - segment.start.x) * 180 / Math.PI;
        const normalizedAngle = ((angle % 180) + 180) % 180;
        elasticDetail = `Load case · ${formatAxisCoordinate(normalizedAngle)}°`;
      } else {
        elasticDetail = 'No elastic neutral axis for this load case';
      }
    } else if (hasBendingLoad) {
      elasticDetail = 'Elastic neutral axis is being recalculated';
    } else if (hasAxialLoad) {
      // Uniform axial stress has no zero-stress line unless bending is present.
      elasticDetail = 'No neutral axis under axial-only load';
    } else {
      // With no applied load, U/V principal directions are the elastic
      // neutral-axis references for pure bending about either principal axis.
      elasticDetail = `Pure-bending reference · U/V directions · α ${formatAxisCoordinate(props.principalAngle)}°`;
    }

    // Mark the equal-area axes where they cross the perpendicular centroidal
    // axis. The elastic marker is the closest point on its neutral axis to the
    // centroid (or the shared U/V reference point when there is no load case).
    const points: AnalysisPointMarker[] = [];
    if (plasticX) {
      points.push({
        id: 'plastic-x',
        label: 'Plastic neutral axis X',
        kind: 'plastic',
        point: { x: center.x, y: center.y + props.zP },
      });
    }
    if (plasticY) {
      points.push({
        id: 'plastic-y',
        label: 'Plastic neutral axis Y',
        kind: 'plastic',
        point: { x: center.x + props.yP, y: center.y },
      });
    }
    if (principalAreElastic) {
      points.push({
        id: 'elastic-reference',
        label: 'Elastic neutral axis reference',
        kind: 'elastic',
        point: center,
      });
    } else if (elastic[0]) {
      points.push({
        id: 'elastic',
        label: 'Elastic neutral axis',
        kind: 'elastic',
        point: closestPointOnSegment(center, elastic[0].segment),
      });
    }

    const makeLabel = (
      id: AxisLabel['id'],
      axis: OverlayAxisLine | null,
      direction: Point,
      offsetDirection: Point,
    ): AxisLabel | null => {
      if (!axis) return null;
      const point = positiveAxisLabelPoint(axis.segment, center, direction, bounds, pxNow);
      if (!point) return null;
      const offset = pxNow * 12;
      return {
        id,
        position: {
          x: point.x + offsetDirection.x * offset,
          y: point.y + offsetDirection.y * offset,
        },
      };
    };
    const labels = [
      makeLabel('x', centroidalX, { x: 1, y: 0 }, { x: 0, y: 1 }),
      makeLabel('y', centroidalY, { x: 0, y: 1 }, { x: -1, y: 0 }),
      makeLabel('u', principalU, directionU, { x: -directionV.x, y: -directionV.y }),
      makeLabel('v', principalV, directionV, directionU),
    ].filter((label): label is AxisLabel => label !== null);

    return {
      originX,
      originY,
      centroidal,
      plastic,
      principal,
      elastic,
      points,
      principalAreElastic,
      labels,
      centroidDetail: `x̄ ${formatAxisCoordinate(center.x)} · ȳ ${formatAxisCoordinate(center.y)}`,
      plasticDetail: `x ${formatAxisCoordinate(center.x + props.yP)} · y ${formatAxisCoordinate(center.y + props.zP)}`,
      principalDetail: `α ${formatAxisCoordinate(props.principalAngle)}°`,
      elasticDetail,
    };
  }, [showAxes, store.properties, store.project.components, store.project.loads, store.stressResult, viewBox, svgSize, pxNow]);
  const cgPoint = useMemo<Point | null>(() => store.properties && store.properties.area > 0
    ? { x: store.properties.centroidX, y: store.properties.centroidY }
    : null, [store.properties]);
  const referencePointHover = useMemo<ReferencePointHover | null>(() => {
    if (!showAxes || !pointerInside || dragId || isPanning || selRect) return null;
    const candidates: HoverReferencePoint[] = [
      ...(cgPoint ? [{ id: 'centroid' as const, label: 'Centroid' as const, kind: 'centroid' as const, point: cgPoint }] : []),
      ...(axisOverlay?.points ?? []),
    ];
    const aperture = Math.max(CG_HOVER_PX * pxNow, viewBox.w * 0.015 * 1.2);
    let nearest: { candidate: HoverReferencePoint; distance: number } | null = null;
    for (const candidate of candidates) {
      const distance = Math.hypot(mouseWorld.x - candidate.point.x, mouseWorld.y - candidate.point.y);
      if (distance < (nearest?.distance ?? Infinity)) nearest = { candidate, distance };
    }
    if (!nearest || !isNearCg(mouseWorld, nearest.candidate.point, aperture)) return null;

    // Multiple physically distinct references can coincide (e.g. a symmetric
    // rectangle has centroidal, plastic and elastic reference points in one spot).
    const nearestPoint = nearest.candidate.point;
    const coincidenceTolerance = Math.max(pxNow * 0.25, 1e-9);
    const coincidentPoints = candidates.filter(candidate =>
      Math.hypot(candidate.point.x - nearestPoint.x, candidate.point.y - nearestPoint.y) <= coincidenceTolerance,
    );
    return { point: nearestPoint, primary: nearest.candidate, coincidentPoints };
  }, [showAxes, pointerInside, dragId, isPanning, selRect, cgPoint, axisOverlay, mouseWorld, pxNow, viewBox.w]);
  const hoveredReferencePoint = referencePointHover?.point ?? null;
  const referenceDimensions = useMemo<CgDimensions | null>(
    () => hoveredReferencePoint ? computeCgDimensions(store.project.components, hoveredReferencePoint) : null,
    [hoveredReferencePoint, store.project.components],
  );
  const hoveredMarkerIds = useMemo(
    () => new Set(referencePointHover?.coincidentPoints.filter(point => point.kind !== 'centroid').map(point => point.id) ?? []),
    [referencePointHover],
  );

  // Guides shown now: drag guides while dragging, otherwise hover guides for
  // the current selection (gone when deselected, OSNAP off or cursor away).
  const activeGuides = dragId
    ? dragGuides
    : osnap && !selRect && !isPanning && hoverGuides && hoverGuides.key === selectionKey && store.selectedIds.length > 0
      ? hoverGuides
      : null;

  // Live selection preview: objects that the current window/crossing would select.
  const previewIds = useMemo(
    () => new Set(selRect ? selectByRect(store.project.components, selRect, selRect.mode) : []),
    [selRect, store.project.components],
  );

  const selBox = selRect ? {
    x: Math.min(selRect.x0, selRect.x1),
    y: -Math.max(selRect.y0, selRect.y1), // world → svg (Y flip)
    w: Math.abs(selRect.x1 - selRect.x0),
    h: Math.abs(selRect.y1 - selRect.y0),
  } : null;

  const cadFilledRegions = useMemo(() => new Map((store.project.drawingEntities ?? []).map(e => [e.id, cadRegion(e)])), [store.project.drawingEntities]);
  const cadActive = !!cad;
  const cadSnapGeometry = useMemo(() => {
    if (!cadActive) return { rings: [] as Point[][], centers: [] as Point[] };
    const props = store.project.components.filter(c => c.visible).map(c => computeComponentProps(c));
    const rings = props.map(p => p.outline.length ? [...p.outline, p.outline[0]] : []);
    return { rings: [...rings, ...(store.project.drawingEntities ?? []).flatMap(e => e.kind === 'dimension' ? dimensionGeometry(e).segments : [drawingEntityPoints(e)])], centers: props.map(p => ({ x: p.cx, y: p.cy })) };
  }, [cadActive, store.project.components, store.project.drawingEntities]);
  const cadMousePoint = (clientX: number, clientY: number): Point => {
    const world = svgToWorld(clientX, clientY);
    // Window corners follow the real cursor, not drawing snaps or axis constraints.
    if (cad?.selectionInput) return world;
    const tolerance = SNAP_APERTURE_PX / getViewTransform().scale;
    if (cad?.pathStart && Math.hypot(world.x - cad.pathStart.x, world.y - cad.pathStart.y) <= tolerance) return cad.pathStart;
    if (!osnap) return world;
    let best = world, distance = tolerance;
    const consider = (p: Point) => { const d = Math.hypot(p.x - world.x, p.y - world.y); if (d < distance) { distance = d; best = p; } };
    cadSnapGeometry.rings.forEach(points => points.forEach((p, i) => {
      consider(p);
      if (i > 0) { const a = points[i - 1]; consider({ x: (a.x + p.x) / 2, y: (a.y + p.y) / 2 }); }
    }));
    cadSnapGeometry.centers.forEach(consider);
    // Prefer discrete feature snaps; nearest-edge is a fallback, not an override.
    if (distance === tolerance) cadSnapGeometry.rings.forEach(points => points.forEach((p, i) => {
      if (!i) return;
      const a = points[i - 1], dx = p.x - a.x, dy = p.y - a.y, length2 = dx * dx + dy * dy;
      if (length2) { const t = Math.max(0, Math.min(1, ((world.x - a.x) * dx + (world.y - a.y) * dy) / length2)); consider({ x: a.x + t * dx, y: a.y + t * dy }); }
    }));
    return best;
  };

  return (
    <div className="relative w-full h-full" style={{ background: palette.background, transition: 'background-color 120ms linear' }}>
      <svg
        ref={svgRef}
        className="w-full h-full"
        viewBox={`${viewBox.x} ${viewBox.y} ${viewBox.w} ${viewBox.h}`}
        onPointerDownCapture={e => {
          if (!cad?.pointInput || e.button !== 0 || e.shiftKey) return;
          e.stopPropagation(); e.preventDefault(); cad.pick(cadMousePoint(e.clientX, e.clientY));
        }}
        onPointerMoveCapture={e => { if (cad?.pointInput) cad.setHover(cad.constrain(cadMousePoint(e.clientX, e.clientY))); }}
        onContextMenu={e => { if (cad) { e.preventDefault(); if (cad.inputRef.current?.form) cad.inputRef.current.form.requestSubmit(); else cad.submit(''); } }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={finishPointer}
        onPointerCancel={finishPointer}
        onPointerLeave={() => { setPointerInside(false); if (!dragId) setHoverGuides(null); }}
        onPointerEnter={() => setPointerInside(true)}
        style={{ cursor: isPanning ? 'grabbing' : dragId ? 'move' : 'crosshair', touchAction: 'none' }}
      >
        <defs>
          <pattern id="grid" width={gridSize} height={gridSize} patternUnits="userSpaceOnUse">
            <path d={`M ${gridSize} 0 L 0 0 0 ${gridSize}`} fill="none" stroke={palette.gridColor} strokeOpacity={palette.gridMinorOpacity} strokeWidth={viewBox.w * 0.001} />
          </pattern>
          <pattern id="grid-major" width={gridSize * 5} height={gridSize * 5} patternUnits="userSpaceOnUse">
            <path d={`M ${gridSize * 5} 0 L 0 0 0 ${gridSize * 5}`} fill="none" stroke={palette.gridColor} strokeOpacity={palette.gridOpacity} strokeWidth={viewBox.w * 0.002} />
          </pattern>
        </defs>

        {/* Grid */}
        {showGrid && (
          <>
            <rect data-testid="canvas-grid-minor" x={visibleBounds.x} y={visibleBounds.y} width={visibleBounds.w} height={visibleBounds.h} fill="url(#grid)" pointerEvents="none" />
            <rect data-testid="canvas-grid-major" x={visibleBounds.x} y={visibleBounds.y} width={visibleBounds.w} height={visibleBounds.h} fill="url(#grid-major)" pointerEvents="none" />
          </>
        )}

        {/* Global coordinate axes */}
        {showAxes && (
          <g data-testid="canvas-origin-axes" pointerEvents="none">
            <line
              data-testid="canvas-origin-axis-x"
              x1={axisOverlay?.originX?.start.x ?? -EMPTY_ORIGIN_AXIS_EXTENT_PX * pxNow} y1={0}
              x2={axisOverlay?.originX?.end.x ?? EMPTY_ORIGIN_AXIS_EXTENT_PX * pxNow} y2={0}
              stroke={palette.axisX} strokeWidth={viewBox.w * 0.001}
            />
            <line
              data-testid="canvas-origin-axis-y"
              x1={0} y1={axisOverlay?.originY ? -axisOverlay.originY.start.y : EMPTY_ORIGIN_AXIS_EXTENT_PX * pxNow}
              x2={0} y2={axisOverlay?.originY ? -axisOverlay.originY.end.y : -EMPTY_ORIGIN_AXIS_EXTENT_PX * pxNow}
              stroke={palette.axisY} strokeWidth={viewBox.w * 0.001}
            />
          </g>
        )}

        {/* Y-axis flipped: in engineering, Y is up. We use SVG transform to flip. */}
        <g transform="scale(1, -1)">
          {/* Draft paths share project history but never contribute structural area. */}
          {(store.project.drawingEntities ?? []).map(entity => {
            const delta = draftDelta.id === entity.id ? draftDelta : { x: 0, y: 0 };
            const anchors = entity.points.map(p => ({ x: p.x + delta.x, y: p.y + delta.y }));
            const points = ['xline', 'ray'].includes(entity.kind) ? clipCadConstruction({ ...entity, points: anchors }, { x0: visibleBounds.x, y0: -visibleBounds.y - visibleBounds.h, x1: visibleBounds.x + visibleBounds.w, y1: -visibleBounds.y }) ?? [] : cadPathPoints({ ...entity, points: anchors });
            if (!points.length) return null;
            const color = store.selectedIds.includes(entity.id) ? '#38bdf8' : palette.axisX;
            return <g key={entity.id} onPointerDown={e => {
              if (e.button !== 0 || e.shiftKey) return;
              e.stopPropagation();
              if (e.ctrlKey || e.metaKey) {
                store.selectComponents(store.selectedIds.includes(entity.id) ? store.selectedIds.filter(id => id !== entity.id) : [...store.selectedIds, entity.id]); return;
              }
              store.selectComponents([entity.id]);
              draftDrag.current = { id: entity.id, start: svgToWorld(e.clientX, e.clientY), delta: { x: 0, y: 0 } };
              svgRef.current?.setPointerCapture(e.pointerId);
            }} style={{ cursor: 'move' }}>
              {entity.kind === 'text' ? <g transform={`translate(${points[0].x},${points[0].y}) rotate(${entity.textRotation ?? 0})`}>
                <text transform="scale(1,-1)" fontSize={entity.textHeight ?? 10} fontFamily="monospace" fill={color}>{(entity.text ?? '').split('\n').map((line, i) => <tspan key={i} x={0} dy={i ? (entity.textHeight ?? 10) * 1.2 : 0}>{line || ' '}</tspan>)}</text>
              </g> : entity.kind === 'dimension' ? <CadDimension entity={{ ...entity, points }} px={pxNow} color={color} /> : entity.kind === 'point' ? <circle cx={points[0].x} cy={points[0].y} r={viewBox.w * 0.004} fill={color} /> : <>
                {cadFilledRegions.get(entity.id) && <polygon data-testid="cad-filled-region" data-entity-id={entity.id} data-area={cadFilledRegions.get(entity.id)!.area} points={anchors.map(p => `${p.x},${p.y}`).join(' ')} fill={store.selectedIds.includes(entity.id) ? palette.previewFill : palette.addFill} stroke="none" />}
                <polyline points={points.map(p => `${p.x},${p.y}`).join(' ')} fill="none" stroke="transparent" strokeWidth={viewBox.w * 0.012} />
                <polyline points={points.map(p => `${p.x},${p.y}`).join(' ')} fill="none" stroke={color} strokeWidth={viewBox.w * 0.0015} pointerEvents="none" />
              </>}
            </g>;
          })}
          {cad?.pathConfirmed && <polyline data-testid="cad-confirmed-path" pointerEvents="none" points={cad.pathConfirmed.map(p => `${p.x},${p.y}`).join(' ')} fill="none" stroke="#38bdf8" strokeWidth={pxNow * 1.5} />}
          {cad?.pathStart && cad.hover && Math.hypot(cad.pathStart.x - cad.hover.x, cad.pathStart.y - cad.hover.y) < 1e-8 && <g pointerEvents="none" data-testid="cad-start-snap">
            <rect x={cad.pathStart.x - pxNow * 5} y={cad.pathStart.y - pxNow * 5} width={pxNow * 10} height={pxNow * 10} fill="none" stroke="#22c55e" strokeWidth={pxNow * 2} />
            <text transform="scale(1,-1)" x={cad.pathStart.x + pxNow * 12} y={-cad.pathStart.y + pxNow * 18} fontSize={pxNow * 11} fill="#22c55e">Endpoint (Start) · Close</text>
          </g>}
          {cad && cad.stretchOutline.length > 0 && <polygon data-testid="cad-stretch-area" pointerEvents="none" points={cad.stretchOutline.map(p => `${p.x},${p.y}`).join(' ')} fill="rgba(34,197,94,0.08)" stroke="#22c55e" strokeWidth={pxNow} strokeDasharray={`${pxNow * 6} ${pxNow * 4}`} />}
          {cad?.stretchVertices.map((p, i) => <circle key={`stretch-v-${i}`} pointerEvents="none" cx={p.x} cy={p.y} r={pxNow * 3} fill="#22c55e" />)}
          {cad?.stretchPreview && <g data-testid="cad-stretch-preview" pointerEvents="none" fill="none" stroke="#38bdf8" strokeWidth={pxNow * 2}>
            {cad.stretchPreview.components.filter(c => c !== store.project.components.find(original => original.id === c.id)).map(c => <polygon key={c.id} points={computeComponentProps(c).outline.map(p => `${p.x},${p.y}`).join(' ')} />)}
            {cad.stretchPreview.drawingEntities?.filter(e => e !== store.project.drawingEntities?.find(original => original.id === e.id)).map(e => <g key={e.id}>{cadRegion(e) && <polygon data-testid="cad-region-preview" points={e.points.map(p => `${p.x},${p.y}`).join(' ')} fill={palette.previewFill} stroke="none" />}<polyline points={drawingEntityPoints(e).map(p => `${p.x},${p.y}`).join(' ')} /></g>)}
          </g>}
          {cad && !cad.dimensionPreview && cad.preview.length > 0 && <polyline pointerEvents="none" points={cad.preview.map(p => `${p.x},${p.y}`).join(' ')} fill="none" stroke="#38bdf8" strokeWidth={viewBox.w * 0.0015} strokeDasharray={`${viewBox.w * 0.006} ${viewBox.w * 0.004}`} />}
          {cad?.pointInput && cad.hover && <g pointerEvents="none">
            <circle cx={cad.hover.x} cy={cad.hover.y} r={pxNow * 3} fill="none" stroke="#38bdf8" strokeWidth={pxNow} />
            <text transform="scale(1,-1)" x={cad.hover.x + pxNow * 10} y={-cad.hover.y - pxNow * 10} fontSize={pxNow * 11} fontFamily="monospace" fill="#38bdf8" stroke={palette.background} strokeWidth={pxNow * 3} paintOrder="stroke">
              {cad.hover.x.toFixed(3)}, {cad.hover.y.toFixed(3)}{cad.base ? ` · Δ ${Math.hypot(cad.hover.x - cad.base.x, cad.hover.y - cad.base.y).toFixed(3)}` : ''}
            </text>
          </g>}
          {cad?.dimensionPreview && <g pointerEvents="none"><CadDimension entity={cad.dimensionPreview} px={pxNow} color="#38bdf8" /></g>}
          {/* Components */}
          {store.project.components.filter(c => c.visible).map(comp => (
            <ComponentRenderer
              key={comp.id}
              comp={comp}
              selected={store.selectedIds.includes(comp.id)}
              preview={previewIds.has(comp.id)}
              strokeWidth={viewBox.w * 0.002}
              fontScale={dimensionFontScale}
              onPointerDown={(e) => startDrag(comp.id, e)}
              palette={palette}
            />
          ))}

          {/* Interior voids of combined sections: click to select (Delete Cutout) */}
          {store.project.components.filter(c => c.visible && c.geometry.rings && c.geometry.rings.length > 1).map(comp =>
            combinedVoids(comp).map((ring, index) => {
              const selected = store.selectedVoid?.combinedId === comp.id && store.selectedVoid.index === index;
              return (
                <path
                  key={`${comp.id}:void:${index}`}
                  d={ring.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x} ${p.y}`).join(' ') + ' Z'}
                  fill={selected ? 'rgba(239,68,68,0.25)' : 'rgba(0,0,0,0)'}
                  stroke={selected ? '#ef4444' : 'none'}
                  strokeWidth={viewBox.w * 0.002}
                  strokeDasharray={selected ? `${viewBox.w * 0.008} ${viewBox.w * 0.004}` : undefined}
                  style={{ cursor: 'pointer' }}
                  onPointerDown={e => { e.stopPropagation(); store.selectVoid(comp.id, index); }}
                >
                  <title>{`Void ${index + 1} of ${comp.name} — click to select, Delete to remove`}</title>
                </path>
              );
            }),
          )}

          {/* Section-analysis axes: centroidal, equal-area plastic, and elastic NA. */}
          {axisOverlay && (
            <g data-testid="canvas-analysis-axes" pointerEvents="none">
              {axisOverlay.centroidal.map(axis => (
                <line
                  key={axis.id}
                  data-testid={`axis-${axis.id}`}
                  data-axis-kind="centroidal"
                  x1={axis.segment.start.x} y1={axis.segment.start.y}
                  x2={axis.segment.end.x} y2={axis.segment.end.y}
                  stroke={palette.centroid}
                  strokeWidth={pxNow * 1.5}
                  strokeDasharray={`${pxNow * 5} ${pxNow * 3}`}
                  opacity={0.9}
                />
              ))}
              {axisOverlay.plastic.map(axis => (
                <line
                  key={axis.id}
                  data-testid={`axis-${axis.id}`}
                  data-axis-kind="plastic"
                  x1={axis.segment.start.x} y1={axis.segment.start.y}
                  x2={axis.segment.end.x} y2={axis.segment.end.y}
                  stroke={palette.plasticAxis}
                  strokeWidth={pxNow * 2}
                  strokeDasharray={`${pxNow * 8} ${pxNow * 3} ${pxNow * 2} ${pxNow * 3}`}
                  opacity={0.95}
                />
              ))}
              {axisOverlay.principal.map(axis => {
                const isU = axis.id.endsWith('-u');
                return (
                  <line
                    key={axis.id}
                    data-testid={`axis-${axis.id}`}
                    data-axis-kind={axisOverlay.principalAreElastic ? 'elastic-reference' : 'principal'}
                    x1={axis.segment.start.x} y1={axis.segment.start.y}
                    x2={axis.segment.end.x} y2={axis.segment.end.y}
                    stroke={axisOverlay.principalAreElastic
                      ? palette.elasticAxis
                      : isU ? palette.principal1 : palette.principal2}
                    strokeWidth={pxNow * 2}
                    strokeDasharray={axisOverlay.principalAreElastic
                      ? `${pxNow * 2} ${pxNow * 2}`
                      : `${pxNow * 6} ${pxNow * 3}`}
                    opacity={0.95}
                  />
                );
              })}
              {axisOverlay.elastic.map(axis => (
                <line
                  key={axis.id}
                  data-testid={`axis-${axis.id}`}
                  data-axis-kind="elastic"
                  x1={axis.segment.start.x} y1={axis.segment.start.y}
                  x2={axis.segment.end.x} y2={axis.segment.end.y}
                  stroke={palette.elasticAxis}
                  strokeWidth={pxNow * 2.2}
                  strokeDasharray={axis.id === 'elastic-loaded' ? undefined : `${pxNow * 2} ${pxNow * 2}`}
                  opacity={0.95}
                />
              ))}
            </g>
          )}

          {/* Centroid marker */}
          {showAxes && store.properties && store.properties.area > 0 && (
            <CentroidMarker
              cx={store.properties.centroidX}
              cy={store.properties.centroidY}
              size={viewBox.w * 0.015}
              principalAngle={store.properties.principalAngle}
              showPrincipal={false}
              axisLen={viewBox.w * 0.12}
              strokeWidth={viewBox.w * 0.002}
              palette={palette}
            />
          )}
          {/* Neutral-axis point markers are drawn above the centroid crosshair. */}
          {axisOverlay?.points.map(marker => (
            <NeutralAxisPointMarker
              key={marker.id}
              marker={marker}
              size={pxNow}
              color={marker.kind === 'plastic' ? palette.plasticAxis : palette.elasticAxis}
              halo={palette.background}
              hovered={hoveredMarkerIds.has(marker.id)}
            />
          ))}
          {/* Hover any analysis reference point for the same edge dimensions as the centroid. */}
          {referenceDimensions && referencePointHover && (
            <g
              data-testid="reference-point-hover"
              data-point-id={referencePointHover.primary.id}
              data-point-kind={referencePointHover.primary.kind}
              data-point-labels={referencePointHover.coincidentPoints.map(point => point.label).join(' · ')}
              aria-label={`Reference point dimensions: ${referencePointHover.coincidentPoints.map(point => point.label).join(', ')}`}
              pointerEvents="none"
            >
              <ReferencePointDimensionLayer
                dims={referenceDimensions}
                px={pxNow}
                lineColor={referencePointHover.primary.kind === 'plastic'
                  ? palette.plasticAxis
                  : referencePointHover.primary.kind === 'elastic' ? palette.elasticAxis : palette.centroid}
                halo={palette.background}
                units={store.project.units}
                testId={referencePointHover.primary.kind === 'centroid' ? 'cg-dimensions' : 'axis-point-dimensions'}
                labelLines={referencePointHover.coincidentPoints
                  .filter(point => point.kind !== 'centroid')
                  .map(point => point.label)}
              />
            </g>
          )}
          {/* Dynamic object-snap guide lines */}
          {activeGuides && activeGuides.guides.length > 0 && (
            <GuideLayer guides={activeGuides.guides} px={activeGuides.px} color={palette.guide} halo={palette.background} units={store.project.units} showLabels={osnapLabels} />
          )}
          {/* Object snap indicator (AutoCAD-style glyph at the snap point) */}
          {snap && dragId && (
            <SnapMarker snap={snap} size={SNAP_APERTURE_PX * 0.8 * snap.px} color={palette.snap} />
          )}
        </g>

        {/* Upright labels at the positive ends of the finite centroidal and principal axes. */}
        {axisOverlay?.labels.map(label => {
          const color = label.id === 'x' || label.id === 'y'
            ? palette.centroid
            : label.id === 'u' ? palette.principal1 : palette.principal2;
          return (
            <text
              key={label.id}
              data-testid={`axis-label-${label.id}`}
              aria-label={`${label.id.toUpperCase()} axis`}
              x={label.position.x}
              y={-label.position.y}
              fill={color}
              stroke={palette.background}
              strokeWidth={pxNow * 3}
              paintOrder="stroke"
              strokeLinejoin="round"
              fontSize={pxNow * 14}
              fontFamily="Inter, sans-serif"
              fontWeight={700}
              textAnchor="middle"
              dominantBaseline="middle"
              pointerEvents="none"
            >
              {label.id.toUpperCase()}
            </text>
          );
        })}

        {/* Snap label + snapped-point coordinates (outside the Y flip so text is upright).
            Hidden by the OSNAP Dimensions/Labels toggle; snapping itself is unaffected. */}
        {snap && dragId && osnapLabels && (() => {
          const px = snap.px;
          const fmt = (v: number) => (Math.abs(v) < 5e-10 ? '0' : v.toFixed(2));
          const text = `${SNAP_LABELS[snap.kind]}  (${fmt(snap.target.x)}, ${fmt(snap.target.y)})`;
          return (
            <g pointerEvents="none" data-testid="osnap-label">
              <rect
                x={snap.target.x + 14 * px}
                y={-snap.target.y + 10 * px}
                width={(text.length * 7 + 10) * px}
                height={18 * px}
                rx={3 * px}
                fill="rgba(15,23,42,0.92)"
                stroke="#facc15"
                strokeWidth={px}
              />
              <text
                x={snap.target.x + 19 * px}
                y={-snap.target.y + 23 * px}
                fill="#facc15"
                fontSize={12 * px}
                fontFamily="JetBrains Mono, monospace"
              >
                {text}
              </text>
            </g>
          );
        })()}

        {/* Rectangle selection overlay (drawn in svg screen space, outside the flip) */}
        {selBox && selRect && (
          <g pointerEvents="none">
            <rect
              x={selBox.x}
              y={selBox.y}
              width={selBox.w}
              height={selBox.h}
              fill={selRect.mode === 'window' ? 'rgba(59,130,246,0.10)' : 'rgba(34,197,94,0.10)'}
              stroke={selRect.mode === 'window' ? '#3b82f6' : '#22c55e'}
              strokeWidth={viewBox.w * 0.0015}
              strokeDasharray={selRect.mode === 'crossing' ? `${viewBox.w * 0.008} ${viewBox.w * 0.005}` : undefined}
            />
            <text
              x={selBox.x + selBox.w / 2}
              y={selBox.y - viewBox.w * 0.008}
              fill={selRect.mode === 'window' ? '#3b82f6' : '#22c55e'}
              fontSize={viewBox.w * 0.016}
              textAnchor="middle"
              fontFamily="JetBrains Mono, monospace"
            >
              {selRect.mode === 'window' ? 'WINDOW' : 'CROSSING'}{selRect.additive ? ' (+)' : ''} · {selBox.w.toFixed(1)} × {selBox.h.toFixed(1)} · {previewIds.size} object{previewIds.size === 1 ? '' : 's'}
            </text>
          </g>
        )}
      </svg>

      {axisOverlay && <AxisLegend overlay={axisOverlay} palette={palette} units={store.project.units} />}

      {/* Coordinate display */}
      <div className="absolute bottom-2 left-2 px-2 py-1 rounded text-[10px] font-mono" style={{ background: palette.overlayBg, color: palette.overlayText }}>
        X: {mouseWorld.x.toFixed(1)} &nbsp; Y: {mouseWorld.y.toFixed(1)} &nbsp; {store.project.units}
        {cad?.base && cad.hover && <span> &nbsp; Δ={Math.hypot(cad.hover.x - cad.base.x, cad.hover.y - cad.base.y).toFixed(3)}</span>}
        &nbsp;·&nbsp;<span style={{ color: osnap ? palette.snap : undefined, opacity: osnap ? 1 : 0.5 }}>OSNAP {osnap ? 'ON' : 'OFF'}</span>
        &nbsp;·&nbsp;<span style={{ color: osnapLabels ? palette.snap : undefined, opacity: osnapLabels ? 1 : 0.5 }}>DIMS {osnapLabels ? 'ON' : 'OFF'}</span>
      </div>

      {/* Grid size indicator */}
      {showGrid && (
        <div className="absolute bottom-2 right-2 px-2 py-1 rounded text-[10px] font-mono" style={{ background: palette.overlayBg, color: palette.overlayText, opacity: 0.85 }}>
          Grid: {gridSize} {store.project.units}
        </div>
      )}
    </div>
  );
}

function AxisLegend({ overlay, palette, units }: {
  overlay: AnalysisAxisOverlay;
  palette: CanvasPalette;
  units: string;
}) {
  const hasLoadCase = overlay.elastic.some(axis => axis.id === 'elastic-loaded');
  return (
    <div
      data-testid="axis-legend"
      aria-label="Canvas axis legend"
      className="absolute top-12 right-12 z-[5] rounded-md border px-2.5 py-2 text-[10px] shadow-lg"
      style={{ background: palette.overlayBg, color: palette.overlayText, borderColor: 'var(--border)', maxWidth: 300, pointerEvents: 'none' }}
    >
      <div className="mb-1 font-semibold uppercase tracking-wide" style={{ color: palette.overlayText }}>Section axes · {units}</div>
      <AxisLegendRow title="Centroidal axes X/Y" detail={`${overlay.centroidDetail} ${units}`} color={palette.centroid} pattern="dashed" />
      {!overlay.principalAreElastic && (
        <AxisLegendRow title="Principal axes U/V" detail={overlay.principalDetail} color={palette.principal1} pattern="dashed" />
      )}
      <AxisLegendRow title="Plastic neutral axis" detail={`${overlay.plasticDetail} ${units} · equal-area`} color={palette.plasticAxis} pattern="dashdot" />
      <AxisLegendRow
        title="Elastic neutral axis"
        detail={overlay.elasticDetail}
        color={palette.elasticAxis}
        pattern={hasLoadCase ? 'solid' : 'dotted'}
      />
    </div>
  );
}

function AxisLegendRow({ title, detail, color, pattern }: {
  title: string;
  detail: string;
  color: string;
  pattern: 'dashed' | 'dashdot' | 'dotted' | 'solid';
}) {
  const swatchStyle: React.CSSProperties = pattern === 'dashdot'
    ? { backgroundImage: `repeating-linear-gradient(to right, ${color} 0 8px, transparent 8px 11px, ${color} 11px 13px, transparent 13px 16px)` }
    : pattern === 'solid'
      ? { background: color }
      : { borderTop: `2px ${pattern} ${color}` };
  return (
    <div className="flex items-start gap-2 py-0.5">
      <span className="mt-[5px] h-[2px] w-5 shrink-0" style={swatchStyle} />
      <div className="min-w-0">
        <div className="font-semibold" style={{ color }}>{title}</div>
        <div>{detail}</div>
      </div>
    </div>
  );
}

function ComponentRenderer({ comp, selected, preview = false, strokeWidth, fontScale, onPointerDown, palette }: {
  comp: SectionComponent;
  selected: boolean;
  /** Highlighted as part of the in-progress selection window. */
  preview?: boolean;
  strokeWidth: number;
  fontScale: number;
  onPointerDown: (e: React.PointerEvent) => void;
  palette: CanvasPalette;
}) {
  const props = computeComponentProps(comp);
  const outline = props.outline;
  const isSubtract = comp.operation === 'subtract';
  const isLocked = comp.locked;

  const fillColor = isSubtract ? palette.subtractFill : palette.addFill;
  const strokeColor = preview && !selected
    ? palette.preview
    : selected
    ? palette.selected
    : isLocked ? palette.lockedStroke : isSubtract ? palette.subtractStroke : palette.addStroke;

  // For circles and ellipses, render as polygon from outline
  if (outline.length < 2) return null;

  // Combined sections render their exact rings (outer + voids) so the
  // zero-width keyhole bridge of the coordinate boundary is not drawn.
  const rings = componentRenderRings(comp) ?? [outline];
  const d = rings
    .map(ring => ring.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x} ${p.y}`).join(' ') + ' Z')
    .join(' ');

  // Compute bounding box for dimension annotations
  const xs = outline.map(p => p.x);
  const ys = outline.map(p => p.y);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const dimOffset = strokeWidth * 10 * fontScale;
  const fontSize = strokeWidth * 6 * fontScale;

  return (
    <g onPointerDown={onPointerDown} style={{ cursor: 'move' }}>
      <path
        d={d}
        fillRule="evenodd"
        fill={preview && !selected ? palette.previewFill : fillColor}
        stroke={strokeColor}
        strokeWidth={preview && !selected ? strokeWidth * 1.8 : strokeWidth}
        strokeLinejoin="round"
      />
      {selected && (
        <>
          <path
            d={d}
            fill="none"
            stroke={palette.selected}
            strokeWidth={strokeWidth * 0.5}
            strokeDasharray={`${strokeWidth * 4} ${strokeWidth * 2}`}
          />
          {/* Dimension annotations */}
          {/* Width dimension (bottom) */}
          <line x1={minX} y1={minY - dimOffset} x2={maxX} y2={minY - dimOffset}
            stroke={palette.selected} strokeWidth={strokeWidth * 0.3} />
          <line x1={minX} y1={minY - dimOffset * 0.6} x2={minX} y2={minY - dimOffset * 1.4}
            stroke={palette.selected} strokeWidth={strokeWidth * 0.3} />
          <line x1={maxX} y1={minY - dimOffset * 0.6} x2={maxX} y2={minY - dimOffset * 1.4}
            stroke={palette.selected} strokeWidth={strokeWidth * 0.3} />
          <text
            x={(minX + maxX) / 2}
            y={-(minY - dimOffset * 1.6)}
            fill={palette.selected}
            fontSize={fontSize}
            textAnchor="middle"
            fontFamily="JetBrains Mono, monospace"
            fontWeight={500}
            transform={`scale(1,-1)`}
          >
            {(maxX - minX).toFixed(0)}
          </text>
          {/* Height dimension (right) */}
          <line x1={maxX + dimOffset} y1={minY} x2={maxX + dimOffset} y2={maxY}
            stroke={palette.selected} strokeWidth={strokeWidth * 0.3} />
          <line x1={maxX + dimOffset * 0.6} y1={minY} x2={maxX + dimOffset * 1.4} y2={minY}
            stroke={palette.selected} strokeWidth={strokeWidth * 0.3} />
          <line x1={maxX + dimOffset * 0.6} y1={maxY} x2={maxX + dimOffset * 1.4} y2={maxY}
            stroke={palette.selected} strokeWidth={strokeWidth * 0.3} />
          <text
            x={maxX + dimOffset * 1.6}
            y={-((minY + maxY) / 2)}
            fill={palette.selected}
            fontSize={fontSize}
            textAnchor="middle"
            fontFamily="JetBrains Mono, monospace"
            fontWeight={500}
            transform={`scale(1,-1)`}
          >
            {(maxY - minY).toFixed(0)}
          </text>
        </>
      )}
    </g>
  );
}

function NeutralAxisPointMarker({ marker, size, color, halo, hovered }: {
  marker: AnalysisPointMarker;
  size: number;
  color: string;
  halo: string;
  hovered: boolean;
}) {
  const radius = (hovered ? 6 : 4.5) * size;
  const strokeWidth = (hovered ? 2 : 1.5) * size;
  const point = marker.point;
  return (
    <g
      data-testid={`axis-point-${marker.id}`}
      data-axis-point-kind={marker.kind}
      data-point-x={point.x}
      data-point-y={point.y}
      data-hovered={hovered ? 'true' : 'false'}
      aria-label={`${marker.label} (${formatAxisCoordinate(point.x)}, ${formatAxisCoordinate(point.y)})`}
      pointerEvents="none"
    >
      <title>{`${marker.label} · (${formatAxisCoordinate(point.x)}, ${formatAxisCoordinate(point.y)})`}</title>
      {marker.kind === 'plastic' ? (
        <polygon
          points={`${point.x},${point.y - radius} ${point.x + radius},${point.y} ${point.x},${point.y + radius} ${point.x - radius},${point.y}`}
          fill={halo}
          stroke={color}
          strokeWidth={strokeWidth}
        />
      ) : (
        <circle cx={point.x} cy={point.y} r={radius} fill={halo} stroke={color} strokeWidth={strokeWidth} />
      )}
      <circle cx={point.x} cy={point.y} r={1.35 * size} fill={color} stroke={halo} strokeWidth={0.75 * size} />
    </g>
  );
}

function CentroidMarker({ cx, cy, size, principalAngle, showPrincipal, axisLen, strokeWidth, palette }: {
  cx: number;
  cy: number;
  size: number;
  principalAngle: number;
  showPrincipal: boolean;
  axisLen: number;
  strokeWidth: number;
  palette: CanvasPalette;
}) {
  const rad = (principalAngle * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);

  return (
    <g>
      {/* Centroid crosshair */}
      <circle cx={cx} cy={cy} r={size} fill="none" stroke={palette.centroid} strokeWidth={strokeWidth} />
      <line x1={cx - size * 1.5} y1={cy} x2={cx + size * 1.5} y2={cy} stroke={palette.centroid} strokeWidth={strokeWidth * 0.7} />
      <line x1={cx} y1={cy - size * 1.5} x2={cx} y2={cy + size * 1.5} stroke={palette.centroid} strokeWidth={strokeWidth * 0.7} />

      {/* Principal axes */}
      {showPrincipal && (
        <>
          <line
            x1={cx - axisLen * cos}
            y1={cy - axisLen * sin}
            x2={cx + axisLen * cos}
            y2={cy + axisLen * sin}
            stroke={palette.principal1}
            strokeWidth={strokeWidth * 0.5}
            strokeDasharray={`${strokeWidth * 3} ${strokeWidth * 1.5}`}
          />
          <line
            x1={cx + axisLen * sin}
            y1={cy - axisLen * cos}
            x2={cx - axisLen * sin}
            y2={cy + axisLen * cos}
            stroke={palette.principal2}
            strokeWidth={strokeWidth * 0.5}
            strokeDasharray={`${strokeWidth * 3} ${strokeWidth * 1.5}`}
          />
        </>
      )}

      {/* C.G. label */}
      <text
        x={cx + size * 2}
        y={-cy + size * 2}
        fill={palette.centroid}
        fontSize={size * 1.5}
        transform={`scale(1,-1) translate(0, ${-2 * cy})`}
        fontFamily="Inter, sans-serif"
        fontWeight={600}
      >
        C.G. ({Math.abs(cx) < 1e-9 ? '0' : cx.toFixed(2)}, {Math.abs(cy) < 1e-9 ? '0' : cy.toFixed(2)})
      </text>
    </g>
  );
}

/** AutoCAD OSNAP marker glyphs: □ endpoint, △ midpoint, ○ centre, ◇ quadrant, ⊗ node, ⧖ nearest. */
function SnapMarker({ snap, size, color = '#facc15' }: { snap: SnapResult; size: number; color?: string }) {
  const { x, y } = snap.target;
  const h = size * 0.75;
  const sw = size * 0.16;
  const common = { fill: 'none', stroke: color, strokeWidth: sw } as const;
  let glyph: React.ReactNode;
  switch (snap.kind) {
    case 'endpoint':
      glyph = <rect x={x - h} y={y - h} width={2 * h} height={2 * h} {...common} />;
      break;
    case 'midpoint':
      glyph = <polygon points={`${x - h},${y - h * 0.8} ${x + h},${y - h * 0.8} ${x},${y + h}`} {...common} />;
      break;
    case 'center':
      glyph = <circle cx={x} cy={y} r={h} {...common} />;
      break;
    case 'quadrant':
      glyph = <polygon points={`${x},${y + h} ${x + h},${y} ${x},${y - h} ${x - h},${y}`} {...common} />;
      break;
    case 'node':
      glyph = (
        <>
          <circle cx={x} cy={y} r={h} {...common} />
          <path d={`M ${x - h * 0.7} ${y - h * 0.7} L ${x + h * 0.7} ${y + h * 0.7} M ${x - h * 0.7} ${y + h * 0.7} L ${x + h * 0.7} ${y - h * 0.7}`} {...common} />
        </>
      );
      break;
    default:
      // Nearest: hourglass
      glyph = <path d={`M ${x - h} ${y + h} L ${x + h} ${y + h} L ${x - h} ${y - h} L ${x + h} ${y - h} Z`} {...common} />;
  }
  return (
    <g pointerEvents="none">
      {snap.distance > 1e-9 && (
        <line
          x1={snap.source.x} y1={snap.source.y} x2={x} y2={y}
          stroke={color} strokeWidth={sw * 0.5} strokeDasharray={`${size * 0.3} ${size * 0.2}`} opacity={0.6}
        />
      )}
      {glyph}
    </g>
  );
}

/**
 * Dashed object-snap guides (drawn inside the Y-flipped group).
 * Alignment guides extend slightly past both points (tracking-line look);
 * perpendicular guides get a right-angle tick and the gap distance.
 */
function GuideLayer({ guides, px, color, halo, units, showLabels = true }: {
  guides: Guide[];
  px: number;
  color: string;
  halo: string;
  units: string;
  /** OSNAP Dimensions/Labels toggle: lines/markers stay, text is hidden. */
  showLabels?: boolean;
}) {
  const sw = 1.1 * px;
  const dash = `${6 * px} ${4 * px}`;
  const tick = 7 * px;
  const font = 11 * px;
  const fmt = (d: number) => (Math.abs(d) >= 1000 ? d.toFixed(0) : Math.abs(d) >= 10 ? d.toFixed(1) : d.toFixed(2));
  return (
    <g pointerEvents="none" data-testid="snap-guides">
      {guides.map((g, i) => {
        const vx = g.to.x - g.from.x;
        const vy = g.to.y - g.from.y;
        const len = Math.hypot(vx, vy) || 1;
        const ux = vx / len, uy = vy / len;
        const ext = 14 * px;
        const isAlign = g.kind !== 'perp';
        const a = isAlign ? { x: g.from.x - ux * ext, y: g.from.y - uy * ext } : g.from;
        const b = isAlign ? { x: g.to.x + ux * ext, y: g.to.y + uy * ext } : g.to;
        // Label at the midpoint, offset to the side of the line.
        const mid = { x: (g.from.x + g.to.x) / 2 - uy * 8 * px, y: (g.from.y + g.to.y) / 2 + ux * 8 * px };
        // Right-angle tick at the foot (on the face the guide meets).
        const foot = g.ref === 'edge' ? g.to : g.from;
        const back = g.ref === 'edge' ? -1 : 1;
        const nx = -uy, ny = ux;
        const tickPath = `M ${foot.x + back * ux * tick} ${foot.y + back * uy * tick} `
          + `L ${foot.x + back * ux * tick + nx * tick} ${foot.y + back * uy * tick + ny * tick} `
          + `L ${foot.x + nx * tick} ${foot.y + ny * tick}`;
        const label = isAlign ? `${g.kind === 'align-x' ? '⇕' : '⇔'} ${fmt(g.distance)}` : `⊥ ${fmt(g.distance)} ${units}`;
        return (
          <g key={i} data-guide-kind={g.kind}>
            <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke={color} strokeWidth={sw} strokeDasharray={dash} />
            {g.kind === 'perp' && <path d={tickPath} fill="none" stroke={color} strokeWidth={sw * 0.9} />}
            {/* Reference marker (×) and source marker (○) */}
            <path
              d={`M ${g.to.x - 4 * px} ${g.to.y - 4 * px} L ${g.to.x + 4 * px} ${g.to.y + 4 * px} M ${g.to.x - 4 * px} ${g.to.y + 4 * px} L ${g.to.x + 4 * px} ${g.to.y - 4 * px}`}
              stroke={color} strokeWidth={sw * 1.3}
            />
            <circle cx={g.from.x} cy={g.from.y} r={3 * px} fill="none" stroke={color} strokeWidth={sw * 1.2} />
            {showLabels && <text
              data-osnap-dim
              x={mid.x}
              y={-mid.y}
              transform="scale(1,-1)"
              fontSize={font}
              fill={color}
              stroke={halo}
              strokeWidth={3 * px}
              paintOrder="stroke"
              textAnchor="middle"
              dominantBaseline="middle"
              fontFamily="JetBrains Mono, monospace"
              fontWeight={600}
            >
              {label}
            </text>}
          </g>
        );
      })}
    </g>
  );
}

/**
 * Horizontal + vertical dimensions from a hovered reference point to the
 * extreme section edges (drawn inside the Y-flipped group). All sizes are in
 * screen pixels × `px`, so they stay constant under zoom/pan.
 */
function ReferencePointDimensionLayer({ dims, px, lineColor, halo, units, testId = 'cg-dimensions', labelLines = [] }: {
  dims: CgDimensions;
  px: number;
  lineColor: string;
  halo: string;
  units: string;
  testId?: string;
  labelLines?: string[];
}) {
  const { cg, left, right, top, bottom } = dims;
  const sw = 1 * px;
  const arrowL = 8 * px;
  const arrowW = 3 * px;
  const font = 11 * px;
  const fmt = (d: number) => (Math.abs(d) >= 1000 ? d.toFixed(1) : d.toFixed(2));
  const arrow = (tip: Point, dx: number, dy: number, key: string) => {
    // Arrowhead pointing along (dx, dy) with its tip at `tip`.
    const bx = tip.x - dx * arrowL, by = tip.y - dy * arrowL;
    return (
      <path key={key} d={`M ${tip.x} ${tip.y} L ${bx - dy * arrowW} ${by + dx * arrowW} L ${bx + dy * arrowW} ${by - dx * arrowW} Z`} fill={lineColor} />
    );
  };
  const text = (x: number, y: number, label: string, anchor: 'middle' | 'start' | 'end', key: string, baseline: 'auto' | 'middle' | 'hanging' = 'auto') => (
    <text
      key={key}
      data-cg-dim
      x={x}
      y={-y}
      transform="scale(1,-1)"
      fontSize={font}
      fill={lineColor}
      stroke={halo}
      strokeWidth={3 * px}
      paintOrder="stroke"
      textAnchor={anchor}
      dominantBaseline={baseline}
      fontFamily="JetBrains Mono, monospace"
      fontWeight={600}
    >
      {label}
    </text>
  );
  const ext = (from: Point, to: Point, key: string) =>
    Math.hypot(to.x - from.x, to.y - from.y) > 0.5 * px
      ? <line key={key} x1={from.x} y1={from.y} x2={to.x} y2={to.y} stroke={lineColor} strokeWidth={sw * 0.8} strokeDasharray={`${3 * px} ${3 * px}`} />
      : null;
  const minLen = 2 * arrowL;
  return (
    <g pointerEvents="none" data-testid={testId}>
      {/* Extension lines from the section edges to dimension lines through the reference point */}
      {ext(left.point, { x: left.coord, y: cg.y }, 'el')}
      {ext(right.point, { x: right.coord, y: cg.y }, 'er')}
      {ext(top.point, { x: cg.x, y: top.coord }, 'et')}
      {ext(bottom.point, { x: cg.x, y: bottom.coord }, 'eb')}
      {/* Horizontal dimension line */}
      <line x1={left.coord} y1={cg.y} x2={right.coord} y2={cg.y} stroke={lineColor} strokeWidth={sw} />
      {/* Vertical dimension line */}
      <line x1={cg.x} y1={bottom.coord} x2={cg.x} y2={top.coord} stroke={lineColor} strokeWidth={sw} />
      {left.distance > minLen && [arrow({ x: left.coord, y: cg.y }, -1, 0, 'al1'), arrow(cg, 1, 0, 'al2')]}
      {right.distance > minLen && [arrow({ x: right.coord, y: cg.y }, 1, 0, 'ar1'), arrow(cg, -1, 0, 'ar2')]}
      {top.distance > minLen && [arrow({ x: cg.x, y: top.coord }, 0, 1, 'at1'), arrow(cg, 0, -1, 'at2')]}
      {bottom.distance > minLen && [arrow({ x: cg.x, y: bottom.coord }, 0, -1, 'ab1'), arrow(cg, 0, 1, 'ab2')]}
      {/* Values: above the horizontal line, beside the vertical line */}
      {text((left.coord + cg.x) / 2, cg.y + 4 * px, `${fmt(left.distance)}`, 'middle', 'tl')}
      {text((right.coord + cg.x) / 2, cg.y + 4 * px, `${fmt(right.distance)}`, 'middle', 'tr')}
      {text(cg.x + 5 * px, (top.coord + cg.y) / 2, `${fmt(top.distance)}`, 'start', 'tt', 'middle')}
      {text(cg.x + 5 * px, (bottom.coord + cg.y) / 2, `${fmt(bottom.distance)}`, 'start', 'tb', 'middle')}
      {/* Units hint beside the hovered reference point */}
      {text(cg.x - 5 * px, cg.y - 6 * px, units, 'end', 'tu', 'hanging')}
      {labelLines.map((label, index) => (
        <text
          key={`reference-label-${index}`}
          data-point-hover-label={label}
          x={cg.x + 7 * px}
          y={-(cg.y + (13 + index * 12) * px)}
          transform="scale(1,-1)"
          fontSize={font}
          fill={lineColor}
          stroke={halo}
          strokeWidth={3 * px}
          paintOrder="stroke"
          textAnchor="start"
          dominantBaseline="hanging"
          fontFamily="JetBrains Mono, monospace"
          fontWeight={600}
        >
          {label}
        </text>
      ))}
    </g>
  );
}
