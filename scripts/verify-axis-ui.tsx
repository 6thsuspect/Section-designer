import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import React, { act } from 'react';
import { computeSectionProperties } from '../src/engine/geometry';
import type { SectionComponent } from '../src/engine/types';

async function main() {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: 'http://localhost',
  });
  Object.defineProperties(globalThis, {
    window: { value: dom.window, configurable: true },
    document: { value: dom.window.document, configurable: true },
    navigator: { value: dom.window.navigator, configurable: true },
    HTMLElement: { value: dom.window.HTMLElement },
    Element: { value: dom.window.Element },
    SVGElement: { value: dom.window.SVGElement },
    localStorage: { value: dom.window.localStorage },
    IS_REACT_ACT_ENVIRONMENT: { value: true, writable: true },
    ResizeObserver: {
      value: class {
        observe() {}
        disconnect() {}
      },
    },
    requestAnimationFrame: {
      value: (callback: FrameRequestCallback) => setTimeout(() => callback(0), 0),
    },
    cancelAnimationFrame: { value: (id: number) => clearTimeout(id) },
  });

  const { createRoot } = await import('react-dom/client');
  const Home = (await import('../src/app/page')).default;
  const root = createRoot(document.getElementById('root')!);
  await act(async () => root.render(<Home />));
  await act(async () => new Promise(resolve => setTimeout(resolve, 15)));

  const axesToggle = document.querySelector<HTMLButtonElement>('[aria-label="Toggle plastic and elastic neutral axes"]')!;
  const svg = document.querySelector<SVGSVGElement>('svg.w-full.h-full')!;
  assert.ok(axesToggle, 'toolbar should expose the neutral-axis toggle');
  assert.equal(axesToggle.getAttribute('aria-pressed'), 'true');
  assert.ok(svg.querySelector('[data-testid="canvas-origin-axes"]'));
  const emptyXAxis = svg.querySelector<SVGLineElement>('[data-testid="canvas-origin-axis-x"]')!;
  assert.equal(Number(emptyXAxis.getAttribute('x1')), -1000, 'empty-canvas X axis has a finite default extent');
  assert.equal(Number(emptyXAxis.getAttribute('x2')), 1000, 'empty-canvas X axis has a finite default extent');

  await act(async () => axesToggle.click());
  assert.equal(axesToggle.getAttribute('aria-pressed'), 'false');
  assert.ok(svg.querySelector('[data-testid="canvas-origin-axes"]'), 'neutral-axis toggle leaves global coordinate axes visible');
  await act(async () => axesToggle.click());

  const rectangleButton = [...document.querySelectorAll<HTMLButtonElement>('button')]
    .find(button => button.textContent?.includes('Rectangle'));
  assert.ok(rectangleButton, 'section component controls should be available');
  await act(async () => rectangleButton.click());
  await act(async () => new Promise(resolve => setTimeout(resolve, 15)));

  assert.ok(svg.querySelector('[data-testid="canvas-analysis-axes"]'));
  assert.equal(svg.querySelectorAll('[data-axis-kind="centroidal"]').length, 2);
  assert.equal(svg.querySelectorAll('[data-axis-kind="plastic"]').length, 2);
  assert.equal(svg.querySelectorAll('[data-axis-kind="elastic-reference"]').length, 2);
  assert.ok(svg.querySelector('[data-testid="centroid-marker"]'), 'the original centroid marker remains visible');
  assert.equal(svg.querySelectorAll('[data-testid^="axis-point-"]').length, 0,
    'plastic and elastic neutral axes are hovered as lines, not given separate point markers');
  const plasticXAxis = svg.querySelector<SVGLineElement>('[data-testid="axis-plastic-x"]')!;
  for (const label of ['x', 'y', 'u', 'v']) {
    assert.ok(svg.querySelector(`[data-testid="axis-label-${label}"]`), `${label.toUpperCase()} label should be visible`);
  }
  const xAxis = svg.querySelector<SVGLineElement>('[data-testid="axis-centroidal-x"]')!;
  assert.equal(Number(xAxis.getAttribute('x1')), -108, 'X axis stops just beyond the section boundary');
  assert.equal(Number(xAxis.getAttribute('x2')), 108, 'X axis stops just beyond the section boundary');
  const originXAxis = svg.querySelector<SVGLineElement>('[data-testid="canvas-origin-axis-x"]')!;
  assert.equal(Number(originXAxis.getAttribute('x1')), -108, 'origin X axis stays close to the section edge');
  assert.equal(Number(originXAxis.getAttribute('x2')), 108, 'origin X axis stays close to the section edge');
  const legend = document.querySelector<HTMLElement>('[data-testid="axis-legend"]')!;
  assert.ok(legend.textContent?.includes('Centroidal axes'));
  assert.ok(legend.textContent?.includes('Plastic neutral axis'));
  assert.ok(legend.textContent?.includes('Elastic neutral axis'));

  const dispatchHover = async (x: number, y: number) => {
    // The mocked SVG has a zero-sized client rect, so world coordinates map
    // directly to screen coordinates in this DOM regression.
    await act(async () => {
      svg.dispatchEvent(new dom.window.MouseEvent('pointermove', {
        bubbles: true,
        clientX: x,
        clientY: -y,
      }));
    });
  };
  const centroidCircle = svg.querySelector<SVGCircleElement>('[data-testid="centroid-marker"] circle')!;
  await dispatchHover(Number(centroidCircle.getAttribute('cx')), Number(centroidCircle.getAttribute('cy')));
  assert.ok(svg.querySelector('[data-testid="cg-dimensions"]'), 'the centroid point keeps its original hover dimensions');
  assert.equal(svg.querySelector('[data-testid="axis-line-hover"]'), null, 'centroid hover takes priority at the axes intersection');

  const linePoint = (line: SVGLineElement, t: number) => ({
    x: Number(line.getAttribute('x1')) + (Number(line.getAttribute('x2')) - Number(line.getAttribute('x1'))) * t,
    y: Number(line.getAttribute('y1')) + (Number(line.getAttribute('y2')) - Number(line.getAttribute('y1'))) * t,
  });
  const plasticHoverPoint = linePoint(plasticXAxis, 0.75);
  await dispatchHover(plasticHoverPoint.x, plasticHoverPoint.y);
  const plasticHover = svg.querySelector<SVGGElement>('[data-testid="axis-line-hover"]');
  assert.match(plasticHover?.getAttribute('data-axis-ids') ?? '', /plastic-x/, 'hover resolves directly to a plastic axis line');
  assert.match(plasticHover?.getAttribute('data-axis-ids') ?? '', /principal-u/, 'coincident elastic reference is included in line hover');
  assert.match(plasticHover?.getAttribute('data-axis-labels') ?? '', /Plastic neutral axis X/);
  assert.match(plasticHover?.getAttribute('data-axis-labels') ?? '', /Elastic neutral axis reference U/);
  assert.ok(svg.querySelector('[data-testid="axis-line-dimensions"]'), 'hovering an analysis axis shows edge dimensions');
  assert.ok(svg.querySelector('[data-testid="cg-dimensions"]') === null, 'axis-line hover does not replace centroid hover away from its point');

  await dispatchHover(1000, -1000);
  assert.equal(svg.querySelector('[data-testid="axis-line-hover"]'), null, 'axis hover details clear when the cursor leaves the axis aperture');
  assert.equal(svg.querySelector('[data-testid="cg-dimensions"]'), null);

  const triangleButton = [...document.querySelectorAll<HTMLButtonElement>('button')]
    .find(button => button.textContent?.includes('Triangle'));
  assert.ok(triangleButton, 'an asymmetric section can be added for independent axis-hover coverage');
  await act(async () => triangleButton.click());
  await act(async () => new Promise(resolve => setTimeout(resolve, 15)));
  const offsetPlasticX = svg.querySelector<SVGLineElement>('[data-testid="axis-plastic-x"]')!;
  const elasticReferenceLines = [...svg.querySelectorAll<SVGLineElement>('[data-axis-kind="elastic-reference"]')];
  const horizontalElasticLine = elasticReferenceLines.find(line =>
    Math.abs(Number(line.getAttribute('y1')) - Number(line.getAttribute('y2'))) < 1e-6,
  );
  assert.ok(horizontalElasticLine, 'an elastic reference axis should remain available');
  assert.ok(Math.abs(Number(offsetPlasticX.getAttribute('y1')) - Number(horizontalElasticLine.getAttribute('y1'))) > 0.25,
    'plastic and elastic axes are distinct for the asymmetric section');

  const distinctPlasticPoint = linePoint(offsetPlasticX, 0.75);
  await dispatchHover(distinctPlasticPoint.x, distinctPlasticPoint.y);
  const distinctPlasticHover = svg.querySelector<SVGGElement>('[data-testid="axis-line-hover"]');
  assert.equal(distinctPlasticHover?.getAttribute('data-axis-id'), 'plastic-x', 'plastic line hover selects the offset plastic neutral axis');
  assert.match(distinctPlasticHover?.getAttribute('data-axis-labels') ?? '', /Plastic neutral axis X/);
  assert.ok(distinctPlasticHover?.querySelector('[data-axis-hover-label="Plastic neutral axis X"]'));

  const distinctElasticPoint = linePoint(horizontalElasticLine, 0.75);
  await dispatchHover(distinctElasticPoint.x, distinctElasticPoint.y);
  const distinctElasticHover = svg.querySelector<SVGGElement>('[data-testid="axis-line-hover"]');
  assert.equal(distinctElasticHover?.getAttribute('data-axis-id'), 'principal-u', 'elastic line hover selects the elastic reference axis');
  assert.match(distinctElasticHover?.getAttribute('data-axis-labels') ?? '', /Elastic neutral axis reference U/);
  assert.ok(distinctElasticHover?.querySelector('[data-axis-hover-label="Elastic neutral axis reference U"]'));

  await act(async () => axesToggle.click());
  assert.ok(svg.querySelector('[data-testid="canvas-origin-axes"]'), 'global coordinate axes remain visible');
  assert.ok(svg.querySelector('[data-testid="canvas-analysis-axes"]'), 'centroidal axes remain in the analysis overlay');
  assert.equal(svg.querySelectorAll('[data-axis-kind="centroidal"]').length, 2, 'both centroidal axes remain visible');
  assert.equal(svg.querySelectorAll('[data-axis-kind="plastic"]').length, 0, 'plastic axes are hidden by the toggle');
  assert.equal(svg.querySelectorAll('[data-axis-kind="elastic-reference"]').length, 0, 'elastic reference axes are hidden by the toggle');
  assert.equal(svg.querySelector('[data-testid="axis-label-x"]') !== null, true, 'centroidal X label remains visible');
  assert.equal(svg.querySelector('[data-testid="axis-label-y"]') !== null, true, 'centroidal Y label remains visible');
  assert.equal(svg.querySelector('[data-testid="axis-label-u"]'), null, 'hidden elastic references do not leave U/V labels behind');
  assert.ok(svg.querySelector('[data-testid="centroid-marker"]'), 'the centroid marker remains visible');
  assert.equal(svg.querySelector('[data-testid="axis-line-hover"]'), null, 'hidden neutral axes cannot be hovered');
  assert.ok(document.querySelector('[data-testid="axis-legend"]'), 'axis legend remains visible');

  const centroidAfterToggle = svg.querySelector<SVGCircleElement>('[data-testid="centroid-marker"] circle')!;
  await dispatchHover(Number(centroidAfterToggle.getAttribute('cx')), Number(centroidAfterToggle.getAttribute('cy')));
  assert.ok(svg.querySelector('[data-testid="cg-dimensions"]'), 'centroid hover continues while neutral axes are hidden');
  assert.equal(svg.querySelector('[data-testid="axis-line-hover"]'), null);

  await act(async () => axesToggle.click());
  assert.equal(svg.querySelectorAll('[data-axis-kind="centroidal"]').length, 2, 'centroidal axes stay visible when neutral axes are restored');
  assert.equal(svg.querySelectorAll('[data-axis-kind="plastic"]').length, 2, 'plastic axes return when toggled on');
  assert.equal(svg.querySelectorAll('[data-axis-kind="elastic-reference"]').length, 2, 'elastic references return when toggled on');

  const lSectionButton = [...document.querySelectorAll<HTMLButtonElement>('button')]
    .find(button => button.textContent?.includes('L-Section'));
  assert.ok(lSectionButton, 'an asymmetric section is available to verify the principal-axis labels');
  await act(async () => lSectionButton.click());
  await act(async () => new Promise(resolve => setTimeout(resolve, 15)));

  const fixtureComponent = (
    id: string,
    type: SectionComponent['type'],
    geometry: SectionComponent['geometry'],
  ): SectionComponent => ({
    id,
    name: id,
    type,
    geometry,
    position: { x: 0, y: 0 },
    rotation: 0,
    operation: 'add',
    materialId: 'steel-default',
    visible: true,
    locked: false,
  });
  const calculated = computeSectionProperties([
    fixtureComponent('rectangle', 'rectangle', { width: 200, height: 300 }),
    fixtureComponent('triangle', 'triangle', {
      vertices: [{ x: -100, y: -75 }, { x: 100, y: -75 }, { x: 0, y: 75 }],
    }),
    fixtureComponent('l-section', 'l-section', { legWidth: 100, legHeight: 100, thickness: 10 }),
  ]).props;
  assert.ok(Math.abs(calculated.principalAngle) > 0.05, 'fixture should have a non-aligned principal frame');
  const angleRow = [...document.querySelectorAll<HTMLElement>('.prop-row')]
    .find(row => row.querySelector('.prop-label')?.textContent?.trim() === 'θ principal');
  assert.ok(angleRow, 'the calculated principal angle should be displayed');
  const displayedAngle = Number(angleRow.querySelector('.prop-value')?.textContent?.replace('°', '').trim());
  assert.ok(Number.isFinite(displayedAngle));
  assert.ok(Math.abs(displayedAngle - calculated.principalAngle) <= 0.0051,
    `displayed principal angle ${displayedAngle}° should match calculation ${calculated.principalAngle}°`);

  const radians = calculated.principalAngle * Math.PI / 180;
  const directions = {
    X: { x: 1, y: 0 },
    Y: { x: 0, y: 1 },
    U: { x: Math.cos(radians), y: Math.sin(radians) },
    V: { x: -Math.sin(radians), y: Math.cos(radians) },
  };
  const axisTestIds = {
    X: 'axis-centroidal-x',
    Y: 'axis-centroidal-y',
    U: 'axis-principal-u',
    V: 'axis-principal-v',
  } as const;
  const axisLabelCentroidCircle = svg.querySelector<SVGCircleElement>('[data-testid="centroid-marker"] circle')!;
  const centroid = {
    x: Number(axisLabelCentroidCircle.getAttribute('cx')),
    y: Number(axisLabelCentroidCircle.getAttribute('cy')),
  };
  const projection = (point: { x: number; y: number }, direction: { x: number; y: number }) =>
    (point.x - centroid.x) * direction.x + (point.y - centroid.y) * direction.y;
  for (const axisName of ['X', 'Y', 'U', 'V'] as const) {
    const axis = svg.querySelector<SVGLineElement>(`[data-testid="${axisTestIds[axisName]}"]`);
    const label = svg.querySelector<SVGTextElement>(`[data-testid="axis-label-${axisName.toLowerCase()}"]`);
    assert.ok(axis, `${axisName} axis geometry should be rendered`);
    assert.ok(label, `${axisName} axis label should be rendered`);
    assert.equal(label.textContent?.trim(), axisName, `${axisName} label should match its axis`);
    assert.equal(label.getAttribute('aria-label'), `${axisName} axis`);

    const x1 = Number(axis.getAttribute('x1'));
    const y1 = Number(axis.getAttribute('y1'));
    const x2 = Number(axis.getAttribute('x2'));
    const y2 = Number(axis.getAttribute('y2'));
    const length = Math.hypot(x2 - x1, y2 - y1);
    const actualDirection = { x: (x2 - x1) / length, y: (y2 - y1) / length };
    const expectedDirection = directions[axisName];
    assert.ok(Math.abs(actualDirection.x - expectedDirection.x) < 1e-7,
      `${axisName} axis X direction should match its calculation`);
    assert.ok(Math.abs(actualDirection.y - expectedDirection.y) < 1e-7,
      `${axisName} axis Y direction should match its calculation`);

    const labelPoint = {
      x: Number(label.getAttribute('x')),
      y: -Number(label.getAttribute('y')),
    };
    const labelProjection = projection(labelPoint, expectedDirection);
    const endProjection = Math.max(
      projection({ x: x1, y: y1 }, expectedDirection),
      projection({ x: x2, y: y2 }, expectedDirection),
    );
    assert.ok(labelProjection > endProjection * 0.5,
      `${axisName} label should sit near the positive end of its matching axis`);
  }

  const sin = Math.sin(radians);
  const cos = Math.cos(radians);
  const calculatedIu = calculated.Ix * cos ** 2 + calculated.Iy * sin ** 2 - 2 * calculated.Ixy * sin * cos;
  const calculatedIv = calculated.Ix * sin ** 2 + calculated.Iy * cos ** 2 + 2 * calculated.Ixy * sin * cos;
  assert.ok(Math.abs(calculatedIu - calculated.Imax) < calculated.Imax * 1e-9,
    'U axis direction should produce the calculated maximum principal inertia');
  assert.ok(Math.abs(calculatedIv - calculated.Imin) < calculated.Imin * 1e-9,
    'V axis direction should produce the calculated minimum principal inertia');

  await act(async () => root.unmount());
  dom.window.close();
  console.log('Canvas axis UI checks passed: overlays, hover, neutral-axis toggle, and X/Y/U/V labels aligned with calculated axes.');
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
