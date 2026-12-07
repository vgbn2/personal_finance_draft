import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DASHBOARD_ROOT = path.resolve(__dirname, '..');
const SRC_ROOT = path.join(DASHBOARD_ROOT, 'src');
const INDEX_CSS_PATH = path.join(SRC_ROOT, 'index.css');

// What: Converts an 8-bit sRGB channel value to linear-light intensity per WCAG 2.1.
// Does: Applies the 0.04045 piecewise sRGB transfer function to normalize [0, 255] into [0, 1].
// Why: Relative luminance cannot be computed directly from gamma-encoded sRGB hex bytes.
function srgbChannelToLinear(channel) {
  const srgb = channel / 255;
  return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
}

// What: Parses a 3-digit or 6-digit hex color string into [r, g, b] byte values.
// Does: Validates hex format and expands shorthand #RGB notation before parsing channels.
// Why: Ensures CSS token parsing fails loudly if an unexpected non-hex color token appears.
function parseHexColor(hex) {
  const normalized = hex.trim().replace(/^#/, '');
  assert.match(normalized, /^([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/, `Expected hex color, got "${hex}"`);
  const full = normalized.length === 3
    ? normalized.split('').map((ch) => ch + ch).join('')
    : normalized;
  return [
    Number.parseInt(full.slice(0, 2), 16),
    Number.parseInt(full.slice(2, 4), 16),
    Number.parseInt(full.slice(4, 6), 16),
  ];
}

// What: Computes WCAG 2.1 relative luminance and contrast ratio between two hex colors.
// Does: Evaluates L = 0.2126*R + 0.7152*G + 0.0722*B and returns (L1 + 0.05) / (L2 + 0.05).
// Why: Enforces deterministic, browser-free WCAG AA contrast thresholds across all UI surfaces.
function relativeLuminance(hex) {
  const [r, g, b] = parseHexColor(hex).map(srgbChannelToLinear);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(foregroundHex, backgroundHex) {
  const l1 = relativeLuminance(foregroundHex);
  const l2 = relativeLuminance(backgroundHex);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

// What: Extracts CSS custom property declarations from a named selector or at-rule block.
// Does: Locates the matching balanced-brace block in index.css and returns a Map of `--var` -> value.
// Why: Separates default `:root`/`@theme` tokens from `[data-palette="cb-safe"]` overrides accurately.
function extractCssBlockVars(cssSource, selectorPattern) {
  const match = selectorPattern.exec(cssSource);
  assert.ok(match, `Missing CSS block matching ${selectorPattern}`);
  const openBraceIndex = cssSource.indexOf('{', match.index);
  assert.notEqual(openBraceIndex, -1, `Missing opening brace for ${selectorPattern}`);

  let depth = 0;
  let endIndex = -1;
  for (let i = openBraceIndex; i < cssSource.length; i += 1) {
    if (cssSource[i] === '{') depth += 1;
    else if (cssSource[i] === '}') {
      depth -= 1;
      if (depth === 0) {
        endIndex = i;
        break;
      }
    }
  }
  assert.notEqual(endIndex, -1, `Unclosed CSS block for ${selectorPattern}`);

  const body = cssSource.slice(openBraceIndex + 1, endIndex);
  const vars = new Map();
  for (const decl of body.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi)) {
    vars.set(decl[1], decl[2].trim());
  }
  return vars;
}

// What: Recursively collects source files under a directory.
// Does: Walks subdirectories and returns paths matching `.ts`, `.tsx`, `.js`, or `.jsx`.
// Why: Enables deterministic static audits across all dashboard components without external glob packages.
function collectSourceFiles(dirPath) {
  const entries = fs.readdirSync(dirPath, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const fullPath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectSourceFiles(fullPath));
    } else if (/\.(tsx?|jsx?)$/.test(entry.name)) {
      files.push(fullPath);
    }
  }
  return files.sort();
}

test('WCAG AA normal text tokens achieve >= 4.5:1 against all 3 background surfaces', () => {
  const css = fs.readFileSync(INDEX_CSS_PATH, 'utf8');
  const rootVars = extractCssBlockVars(css, /:root\s*\{/);

  const surfaces = ['--bg-primary', '--bg-secondary', '--bg-tertiary'];
  const textTokens = ['--text-main', '--text-muted', '--text-faint'];

  for (const textToken of textTokens) {
    const fg = rootVars.get(textToken);
    assert.ok(fg, `Missing ${textToken} in :root`);
    for (const surface of surfaces) {
      const bg = rootVars.get(surface);
      assert.ok(bg, `Missing ${surface} in :root`);
      const ratio = contrastRatio(fg, bg);
      assert.ok(
        ratio >= 4.5,
        `${textToken} (${fg}) on ${surface} (${bg}) contrast ${ratio.toFixed(2)}:1 is below 4.5:1`,
      );
    }
  }
});

test('WCAG AA semantic and brand tokens (default + cb-safe) achieve >= 3.0:1 on primary and secondary surfaces', () => {
  const css = fs.readFileSync(INDEX_CSS_PATH, 'utf8');
  const themeVars = extractCssBlockVars(css, /@theme\s*\{/);
  const rootVars = extractCssBlockVars(css, /:root\s*\{/);
  const cbSafeVars = extractCssBlockVars(css, /\[data-palette="cb-safe"\]\s*\{/);

  const defaultTokens = new Map([...themeVars, ...rootVars]);
  const surfaces = ['--bg-primary', '--bg-secondary'];
  const accentTokens = ['--signal-bull', '--signal-bear', '--signal-warn', '--color-brand-cyan'];

  for (const token of accentTokens) {
    const fg = defaultTokens.get(token);
    assert.ok(fg, `Missing default token ${token}`);
    for (const surface of surfaces) {
      const bg = defaultTokens.get(surface);
      const ratio = contrastRatio(fg, bg);
      assert.ok(
        ratio >= 3.0,
        `Default ${token} (${fg}) on ${surface} (${bg}) contrast ${ratio.toFixed(2)}:1 is below 3.0:1`,
      );
    }
  }

  for (const cbToken of ['--signal-bull', '--signal-bear', '--color-brand-green', '--color-brand-red']) {
    const fg = cbSafeVars.get(cbToken);
    assert.ok(fg, `Missing cb-safe override ${cbToken}`);
    for (const surface of surfaces) {
      const bg = defaultTokens.get(surface);
      const ratio = contrastRatio(fg, bg);
      assert.ok(
        ratio >= 3.0,
        `cb-safe ${cbToken} (${fg}) on ${surface} (${bg}) contrast ${ratio.toFixed(2)}:1 is below 3.0:1`,
      );
    }
  }

  assert.doesNotMatch(
    css,
    /\.btn-primary\s*\{[^}]*\btext-white\b/s,
    '.btn-primary must not use low-contrast text-white on cyan',
  );
});

test('Focus visibility rule exists in index.css and components never suppress outline without focus-visible replacement', () => {
  const css = fs.readFileSync(INDEX_CSS_PATH, 'utf8');
  const focusRuleMatch = /\*:focus-visible\s*\{([^}]+)\}/.exec(css);
  assert.ok(focusRuleMatch, 'Global *:focus-visible rule must exist in index.css');
  assert.match(focusRuleMatch[1], /outline\s*:\s*2px\s+solid/, '*:focus-visible must set a visible 2px solid outline');

  const componentFiles = collectSourceFiles(path.join(SRC_ROOT, 'components'));
  assert.ok(componentFiles.length > 0, 'Expected component source files');

  const violations = [];
  for (const filePath of componentFiles) {
    const relPath = path.relative(DASHBOARD_ROOT, filePath);
    const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
    lines.forEach((line, idx) => {
      if (/\b(?:focus:)?outline-none\b|\boutline\s*:\s*none\b/.test(line)) {
        const hasFocusVisibleReplacement = /\bfocus-visible:(?:outline|ring)-/.test(line);
        if (!hasFocusVisibleReplacement) {
          violations.push(`${relPath}:${idx + 1}: ${line.trim()}`);
        }
      }
    });
  }

  assert.deepEqual(
    violations,
    [],
    `Found focus-outline suppression without focus-visible replacement:\n${violations.join('\n')}`,
  );
});

test('Accessible landmarks, persistent SafetyBanner, and data-reset-layout control exist', () => {
  const appSource = fs.readFileSync(path.join(SRC_ROOT, 'App.tsx'), 'utf8');
  const topBarSource = fs.readFileSync(path.join(SRC_ROOT, 'components/layout/TopBar.tsx'), 'utf8');
  const footerSource = fs.readFileSync(path.join(SRC_ROOT, 'components/layout/StatusFooter.tsx'), 'utf8');
  const sidebarSource = fs.readFileSync(path.join(SRC_ROOT, 'components/layout/Sidebar.tsx'), 'utf8');
  const safetyBannerSource = fs.readFileSync(path.join(SRC_ROOT, 'components/layout/SafetyBanner.tsx'), 'utf8');

  assert.match(topBarSource, /<header\b/, 'TopBar must render a <header> landmark');
  assert.match(topBarSource, /<h1\b/, 'TopBar must render a primary <h1> heading for page-has-heading-one');
  assert.match(topBarSource, /<nav\b[^>]*aria-label="[^"]+"/s, 'TopBar must render a labeled <nav> landmark');
  assert.match(topBarSource, /data-reset-layout="true"/, 'TopBar must expose data-reset-layout control');

  assert.match(appSource, /<main\b/, 'App must render a <main> landmark');
  assert.match(appSource, /<SafetyBanner\b/, 'App must mount persistent SafetyBanner');

  assert.match(sidebarSource, /<aside\b[^>]*aria-label="[^"]+"/s, 'Sidebar must render a labeled <aside> landmark');
  assert.match(sidebarSource, /<h2\b/, 'Sidebar must use <h2> headings directly under the shell <h1>');
  assert.doesNotMatch(sidebarSource, /<h3\b/, 'Sidebar must not skip heading level <h2> by jumping to <h3>');
  assert.match(sidebarSource, /data-palette-toggle="true"/, 'Sidebar must expose cb-safe palette toggle');

  assert.match(footerSource, /<footer\b[^>]*aria-label="[^"]+"/s, 'StatusFooter must render a labeled <footer> landmark');

  assert.match(safetyBannerSource, /role="status"/, 'SafetyBanner must announce status via role="status"');
  assert.match(safetyBannerSource, /aria-live="polite"/, 'SafetyBanner must set aria-live="polite"');
  assert.match(safetyBannerSource, /data-safety-banner=/, 'SafetyBanner must expose data-safety-banner state attribute');
});
