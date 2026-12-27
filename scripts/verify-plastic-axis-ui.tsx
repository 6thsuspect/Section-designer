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

  const svg = document.querySelector<SVGSVGElement>('svg.w-full.h-full')!;

  // Add an asymmetric Channel (default geometry from useStore.addComponent)
  const channelButton = [...document.querySelectorAll<HTMLButtonElement>('button')]
    .find(button => button.textContent?.includes('Channel'))!;
  assert.ok(channelButton, 'Channel button should be available');
  await act(async () => channelButton.click());
  await act(async () => new Promise(resolve => setTimeout(resolve, 15)));

  // Reference values computed directly from the same default channel geometry.
  const channelGeom: SectionComponent = {
    id: 'ref', name: 'ref', type: 'channel',
    geometry: { flangeWidth: 75, flangeThickness: 11, webHeight: 278, webThickness: 8 },
    position: { x: 0, y: 0 }, rotation: 0, operation: 'add',
    materialId: 'm', visible: true, locked: false,
  };
  const ref = computeSectionProperties([channelGeom]).props;

  const plasticY = svg.querySelector<SVGLineElement>('[data-testid="axis-plastic-y"]')!;
  const plasticX = svg.querySelector<SVGLineElement>('[data-testid="axis-plastic-x"]')!;
  const centroidalY = svg.querySelector<SVGLineElement>('[data-testid="axis-centroidal-y"]')!;
  const centroidalX = svg.querySelector<SVGLineElement>('[data-testid="axis-centroidal-x"]')!;
  assert.ok(plasticY && plasticX && centroidalY && centroidalX, 'all four analysis axes should render');

  // Vertical plastic axis must be a vertical line (x1 == x2).
  assert.ok(Math.abs(Number(plasticY.getAttribute('x1')) - Number(plasticY.getAttribute('x2'))) < 1e-6,
    'plastic-y must be a vertical line');
  assert.ok(Math.abs(Number(centroidalY.getAttribute('x1')) - Number(centroidalY.getAttribute('x2'))) < 1e-6,
    'centroidal-y must be a vertical line');

  // The vertical plastic neutral axis must sit at centroidX + yP, i.e. offset
  // from the centroidal Y axis by exactly yP (translation-invariant).
  const plasticYX = Number(plasticY.getAttribute('x1'));
  const centroidalYX = Number(centroidalY.getAttribute('x1'));
  const offsetY = plasticYX - centroidalYX;
  assert.ok(Math.abs(offsetY - ref.yP) < 1e-3,
    `vertical plastic axis offset should equal yP: got ${offsetY}, expected ${ref.yP}`);

  // Horizontal plastic axis must be a horizontal line (y1 == y2), offset from
  // centroidal X by zP. Note SVG y is flipped vs world, so compare magnitudes.
  assert.ok(Math.abs(Number(plasticX.getAttribute('y1')) - Number(plasticX.getAttribute('y2'))) < 1e-6,
    'plastic-x must be a horizontal line');
  const plasticXY = Number(plasticX.getAttribute('y1'));
  const centroidalXY = Number(centroidalX.getAttribute('y1'));
  const offsetX = plasticXY - centroidalXY; // SVG y (flipped) — sign flips vs world zP
  assert.ok(Math.abs(offsetX + ref.zP) < 1e-3,
    `horizontal plastic axis offset should equal -zP in SVG (flipped): got ${offsetX}, expected ${-ref.zP}`);

  console.log(`ok   channel vertical plastic axis offset = ${offsetY.toFixed(4)} (yP=${ref.yP.toFixed(4)})`);
  console.log(`ok   channel horizontal plastic axis offset = ${offsetX.toFixed(4)} (SVG, -zP=${(-ref.zP).toFixed(4)})`);
  console.log(`     centroidal Y at x=${centroidalYX.toFixed(4)}, plastic Y at x=${plasticYX.toFixed(4)}`);
  console.log('\nDone.');
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
