import { resolveDimensionFontColor, resolveCanvasPalette, DEFAULT_CANVAS_THEME } from '../src/engine/canvasTheme.ts';

function check(name: string, cond: boolean, detail = '') {
  if (cond) console.log(`ok   ${name}${detail ? ' — ' + detail : ''}`);
  else console.error(`FAIL ${name}${detail ? ' — ' + detail : ''}`);
}

// ─── Auto mode ────────────────────────────────────────────────────────────
{
  // Dark preset background should produce white text.
  const darkPalette = resolveCanvasPalette({ canvasTheme: 'dark', canvasCustom: DEFAULT_CANVAS_THEME.canvasCustom });
  const darkColor = resolveDimensionFontColor('auto', darkPalette.background);
  check('auto on dark canvas → white', darkColor === '#f1f5f9', darkColor);

  // Light preset background should produce dark text.
  const lightPalette = resolveCanvasPalette({ canvasTheme: 'light', canvasCustom: DEFAULT_CANVAS_THEME.canvasCustom });
  const lightColor = resolveDimensionFontColor('auto', lightPalette.background);
  check('auto on light canvas → dark', lightColor === '#1e293b', lightColor);

  // Grasshopper (warm grey) is light enough for dark text.
  const ghPalette = resolveCanvasPalette({ canvasTheme: 'grasshopper', canvasCustom: DEFAULT_CANVAS_THEME.canvasCustom });
  const ghColor = resolveDimensionFontColor('auto', ghPalette.background);
  check('auto on grasshopper canvas → dark', ghColor === '#1e293b', ghColor);
}

// ─── Custom colour mode ───────────────────────────────────────────────────
{
  const custom = resolveDimensionFontColor('#ff0000', '#000000');
  check('custom colour returned unchanged', custom === '#ff0000', custom);

  const customLight = resolveDimensionFontColor('#00ff00', '#ffffff');
  check('custom colour on light canvas returned unchanged', customLight === '#00ff00', customLight);
}

// ─── Contrast verification ───────────────────────────────────────────────
{
  // White on dark: luminance(white)=1, luminance(dark)<0.1 → high contrast.
  const whiteOnDark = resolveDimensionFontColor('auto', '#0c1222');
  check('white on dark has high contrast', whiteOnDark === '#f1f5f9');

  // Black on light: luminance(black)=0, luminance(light)>0.8 → high contrast.
  const blackOnLight = resolveDimensionFontColor('auto', '#f8fafc');
  check('dark on light has high contrast', blackOnLight === '#1e293b');
}

console.log('\nDone.');
