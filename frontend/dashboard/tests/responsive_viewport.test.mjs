import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import {
  evaluate,
  loadViewport,
  startChrome,
  startDashboardServer,
} from './helpers/chrome_cdp.mjs';

let browser;
let server;

before(async () => {
  server = await startDashboardServer();
  browser = await startChrome();
});

after(async () => {
  await browser?.stop();
  await server?.stop();
});

async function snapshot(width) {
  await loadViewport(browser.client, server.url, width);
  return evaluate(browser.client, `(() => {
    const sidebar = document.querySelector('aside');
    const main = document.querySelector('main');
    const grid = main?.querySelector('.grid');
    const toggle = document.querySelector('[aria-controls="dashboard-sidebar"]');
    const nav = document.querySelector('nav');
    const visible = (node) => {
      if (!node || !node.getClientRects().length || getComputedStyle(node).visibility === 'hidden') return false;
      const rect = node.getBoundingClientRect();
      return rect.right > 0 && rect.left < innerWidth && rect.bottom > 0 && rect.top < innerHeight;
    };
    return {
      viewport: innerWidth,
      documentWidth: document.documentElement.scrollWidth,
      mainWidth: Math.round(main?.getBoundingClientRect().width ?? 0),
      sidebarVisible: visible(sidebar),
      sidebarWidth: Math.round(sidebar?.getBoundingClientRect().width ?? 0),
      toggleVisible: visible(toggle),
      toggleExpanded: toggle?.getAttribute('aria-expanded') ?? null,
      gridColumns: grid ? getComputedStyle(grid).gridTemplateColumns.split(' ').length : 0,
      navLabel: nav?.getAttribute('aria-label') ?? null,
      navButtons: [...(nav?.querySelectorAll('button') ?? [])].map((button) => ({
        name: button.textContent.trim(),
        current: button.getAttribute('aria-current'),
      })),
    };
  })()`);
}

for (const width of [360, 768, 1440]) {
  test(`${width}px keeps navigation reachable without page overflow`, async () => {
    const state = await snapshot(width);
    assert.equal(state.viewport, width);
    assert.ok(state.documentWidth <= width, `${state.documentWidth}px document overflows ${width}px viewport`);
    assert.equal(state.navLabel, 'Dashboard views');
    assert.equal(state.navButtons.length, 11, 'ten panels plus settings must share one reachable navigation');
    assert.equal(state.navButtons.filter((button) => button.current === 'page').length, 1);
    const visited = await evaluate(browser.client, `(async () => {
      const buttons = [...document.querySelectorAll('nav[aria-label="Dashboard views"] button')];
      const active = [];
      for (const button of buttons) {
        button.click();
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const main = document.querySelector('main');
        active.push({
          name: document.querySelector('nav[aria-label="Dashboard views"] [aria-current="page"]')?.textContent.trim(),
          overflow: Math.max(0, (main?.scrollWidth ?? 0) - (main?.clientWidth ?? 0)),
        });
      }
      return active;
    })()`);
    assert.deepEqual(visited.map((entry) => entry.name), state.navButtons.map((button) => button.name));
    assert.deepEqual(visited.filter((entry) => entry.overflow > 1), [], 'active panels must not overflow the main viewport');
  });
}

function marketPayload({
  rows = [{
    instrument_id: 'crypto:VERY_LONG_CRYPTO_SYMBOL_FOR_RESPONSIVE_PROOF',
    symbol: 'VERY_LONG_CRYPTO_SYMBOL_FOR_RESPONSIVE_PROOF',
    display_name: 'A deliberately long configured instrument name for viewport containment',
    family: 'crypto',
    market: 'global',
    base_timeframe: '1m',
    value: 64000.25,
    value_kind: 'price',
    currency_or_unit: 'USD',
    provider: 'a-provider-name-that-is-long-enough-to-require-truncation',
    observed_at: new Date(Date.now() - 3_600_000).toISOString(),
    age_ms: 3_600_000,
    freshness_threshold_ms: 60_000,
    expected_next_at: null,
    freshness_state: 'stale',
    provider_state: 'unknown',
    update_state: 'idle',
    last_update_attempt_at: null,
    last_update_error: null,
    record_count: 100,
    source_mode: 'canonical',
  }],
  malformed = false,
  empty = false,
} = {}) {
  const effectiveRows = empty ? [] : malformed ? [{ symbol: 'BROKEN', freshness_state: 'live' }] : rows;
  const total = effectiveRows.length;
  return {
    ok: true,
    type: 'market_monitor',
    schema_version: 1,
    degraded: !empty && rows.some((row) => row.freshness_state === 'stale'),
    degradation_reasons: empty ? [] : ['stale_market_rows'],
    refresh_error_code: null,
    policy_version: 'global-market-monitor-v1',
    universe_policy_version: 'configured-market-universe-v1',
    generated_at: new Date().toISOString(),
    snapshot_duration_ms: 2,
    storage_mode: 'canonical',
    counts: {
      configured_price_bearing_total: total,
      price_bearing_total: total,
      excluded_price_bearing_total: 0,
      not_price_bearing_total: 0,
      exclusion_entries: 0,
      freshness: {
        fresh: 0,
        delayed: 0,
        stale: empty ? 0 : total,
        missing: 0,
        invalid: 0,
      },
      provider: { reachable: 0, degraded: 0, unreachable: 0, unknown: total },
      update: { idle: total, queued: 0, running: 0, succeeded: 0, failed: 0 },
    },
    filters: {},
    pagination: {
      offset: 0,
      limit: 100,
      returned: effectiveRows.length,
      filtered_total: effectiveRows.length,
      has_more: false,
    },
    rows: effectiveRows,
    exclusions: [],
  };
}

async function openMarketMonitor(width, {
  status = 200,
  payload = marketPayload(),
  pending = false,
} = {}) {
  await loadViewport(browser.client, server.url, width);
  await evaluate(browser.client, `(() => {
    const monitorPayload = ${JSON.stringify(payload)};
    const responseStatus = ${status};
    const pending = ${pending};
    window.fetch = async (input) => {
      const url = String(input);
      if (url.includes('/api/market/monitor')) {
        if (pending) return new Promise(() => {});
        return new Response(JSON.stringify(monitorPayload), {
          status: responseStatus,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('/api/system/status')) {
        return new Response(JSON.stringify({
          ok: true,
          components: {
            quotes: {
              ok: true,
              enabled: true,
              providers: [{
                provider: 'binance',
                status: 'ok',
                configured: true,
                records: 10,
                stale_records: 0,
              }],
            },
          },
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response('{}', { status: 404 });
    };
    const button = [...document.querySelectorAll('nav[aria-label="Dashboard views"] button')]
      .find((candidate) => candidate.textContent.includes('Quote Health'));
    button.click();
  })()`);
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const state = await evaluate(browser.client, `document.querySelector('[data-market-monitor-state]')?.getAttribute('data-market-monitor-state') ?? null`);
    if (pending && state) return state;
    if (!pending && state && state !== 'loading') return state;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error('Timed out waiting for the global market monitor panel');
}

for (const width of [360, 768, 1440]) {
  test(`${width}px global monitor uses internal table scrolling without page overflow`, async () => {
    const state = await openMarketMonitor(width);
    assert.equal(state, 'degraded');
    const layout = await evaluate(browser.client, `(() => {
      const main = document.querySelector('main');
      const table = document.querySelector('[data-market-monitor-state] table');
      const scrollContainer = table?.parentElement;
      return {
        viewport: innerWidth,
        documentWidth: document.documentElement.scrollWidth,
        mainOverflow: Math.max(0, (main?.scrollWidth ?? 0) - (main?.clientWidth ?? 0)),
        tableWidth: Math.round(table?.getBoundingClientRect().width ?? 0),
        scrollClientWidth: Math.round(scrollContainer?.clientWidth ?? 0),
        scrollWidth: Math.round(scrollContainer?.scrollWidth ?? 0),
        hasLastKnown: document.body.textContent.includes('last known'),
      };
    })()`);
    assert.ok(layout.documentWidth <= width);
    assert.ok(layout.mainOverflow <= 1);
    assert.ok(layout.scrollWidth >= layout.scrollClientWidth);
    if (width === 360) assert.ok(layout.tableWidth > layout.scrollClientWidth);
    assert.equal(layout.hasLastKnown, true);
  });
}

test('global monitor renders loading, unauthorized, API-error, empty, and malformed states explicitly', async () => {
  assert.equal(await openMarketMonitor(768, { pending: true }), 'loading');
  assert.equal(await openMarketMonitor(768, { status: 401 }), 'unauthorized');
  assert.match(
    await evaluate(browser.client, `document.querySelector('[data-market-monitor-state]')?.textContent ?? ''`),
    /Authentication is required/,
  );
  assert.equal(await openMarketMonitor(768, { status: 503 }), 'error');
  assert.match(
    await evaluate(browser.client, `document.querySelector('[data-market-monitor-state]')?.textContent ?? ''`),
    /API returned an error/,
  );
  assert.equal(await openMarketMonitor(768, { payload: marketPayload({ empty: true }) }), 'degraded');
  assert.match(
    await evaluate(browser.client, `document.querySelector('[data-market-monitor-state]')?.textContent ?? ''`),
    /No configured price-bearing instruments/,
  );
  assert.equal(await openMarketMonitor(768, { payload: marketPayload({ malformed: true }) }), 'degraded');
  assert.match(
    await evaluate(browser.client, `document.querySelector('[data-market-monitor-diagnostic]')?.textContent ?? ''`),
    /malformed row/,
  );
});

test('375px collapses and can reopen the research controls', async () => {
  let state = await snapshot(375);
  assert.equal(state.sidebarVisible, false);
  assert.equal(state.toggleVisible, true);
  assert.equal(state.toggleExpanded, 'false');
  await evaluate(browser.client, `document.querySelector('[aria-controls="dashboard-sidebar"]').click()`);
  await new Promise((resolve) => setTimeout(resolve, 250));
  state = await evaluate(browser.client, `(() => {
    const sidebar = document.querySelector('aside');
    const toggle = document.querySelector('[aria-controls="dashboard-sidebar"]');
    return {
      sidebarVisible: Boolean(sidebar && sidebar.getBoundingClientRect().right > 0),
      sidebarWidth: Math.round(sidebar?.getBoundingClientRect().width ?? 0),
      toggleExpanded: toggle?.getAttribute('aria-expanded') ?? null,
    };
  })()`);
  assert.equal(state.sidebarVisible, true);
  assert.equal(state.toggleExpanded, 'true');
  assert.ok(state.sidebarWidth <= 375);
});

test('768px uses a two-column overview and collapsed controls', async () => {
  const state = await snapshot(768);
  assert.equal(state.gridColumns, 2);
  assert.equal(state.sidebarVisible, false);
  assert.equal(state.toggleVisible, true);
});

test('1440px restores four overview columns and persistent controls', async () => {
  const state = await snapshot(1440);
  assert.equal(state.gridColumns, 4);
  assert.equal(state.sidebarVisible, true);
  assert.equal(state.sidebarWidth, 260);
  assert.equal(state.toggleVisible, false);
});

test('740px rapid switching across Edge Bot, Settings, and Infra never collapses main DOM', async () => {
  await loadViewport(browser.client, server.url, 740);
  const results = await evaluate(browser.client, `(async () => {
    const navButtons = [...document.querySelectorAll('nav[aria-label="Dashboard views"] button')];
    const findTab = (label) => navButtons.find((b) => b.textContent.includes(label));
    const sequence = ['Edge Bot', 'Settings', 'Infra', 'Edge Bot', 'Infra', 'Settings', 'Infra'];

    // Pass 1: pending API fetches must still render full panel shells (>2 DOM nodes), never a 1-div fallback.
    window.fetch = async () => new Promise(() => {});
    const pendingChecks = [];
    for (const label of sequence) {
      findTab(label).click();
      await new Promise((resolve) => requestAnimationFrame(resolve));
      const main = document.querySelector('main');
      pendingChecks.push({
        label,
        domNodes: main?.querySelectorAll('*').length ?? 0,
      });
    }

    // Pass 2: resolved API fetches verify interactive controls and Infra button target sizes.
    window.fetch = async (input) => {
      const url = String(input);
      if (url.includes('/api/infra')) {
        return new Response(JSON.stringify({ ok: true, images: [], containers: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('/api/config')) {
        return new Response(JSON.stringify({ ok: true, config: {} }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('/api/bot/status')) {
        return new Response(JSON.stringify({
          ok: true,
          balance: 1000,
          positions: [],
          cycleHistory: [],
          lastCycleAt: null,
          config: {
            enabled: false,
            liveTrading: false,
            minEdgeThreshold: 0.05,
            positionSizeUsdc: 25,
            maxPositions: 5,
            stopLossPct: 0.1,
            edgeCaptureRatio: 0.5,
            intervalMinutes: 15,
          },
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
    };

    const resolvedChecks = [];
    for (const label of ['Edge Bot', 'Settings', 'Infra']) {
      findTab(label).click();
      await new Promise((resolve) => setTimeout(resolve, 40));
      const main = document.querySelector('main');
      const buttons = [...(main?.querySelectorAll('button') ?? [])];
      resolvedChecks.push({
        label,
        domNodes: main?.querySelectorAll('*').length ?? 0,
        controlCount: main?.querySelectorAll('button, input, select, textarea').length ?? 0,
        minButtonHeight: buttons.length > 0
          ? Math.min(...buttons.map((b) => Math.round(b.getBoundingClientRect().height)))
          : 0,
        buttonTexts: buttons.map((b) => b.textContent.trim()),
      });
    }
    return { pendingChecks, resolvedChecks };
  })()`);

  for (const entry of results.pendingChecks) {
    assert.ok(entry.domNodes > 2, `${entry.label} collapsed to ${entry.domNodes} DOM nodes at 740px while pending`);
  }
  for (const entry of results.resolvedChecks) {
    assert.ok(entry.domNodes > 2, `${entry.label} collapsed to ${entry.domNodes} DOM nodes at 740px`);
    assert.ok(entry.controlCount >= 1, `${entry.label} rendered 0 interactive controls at 740px`);
    if (entry.label === 'Infra') {
      assert.ok(entry.minButtonHeight >= 24, `Infra button height ${entry.minButtonHeight}px is below 24px`);
      assert.equal(entry.buttonTexts.includes('positions'), false, 'Infra must not duplicate Edge Bot positions sub-tab');
    }
  }
});

test('Quote Health pagination bounds rendered table rows to <=25 and keeps buttons >=24px', async () => {
  const families = ['crypto', 'equities', 'forex'];
  const freshnessStates = ['fresh', 'delayed', 'stale'];
  const rows = Array.from({ length: 60 }, (_, index) => {
    const id = String(index + 1).padStart(2, '0');
    const family = families[index % families.length];
    const freshness = freshnessStates[index % freshnessStates.length];
    return {
      instrument_id: `${family}:SYM_${id}`,
      symbol: `SYM_${id}`,
      display_name: `Instrument ${id}`,
      family,
      market: 'global',
      base_timeframe: '1m',
      value: 100 + index,
      value_kind: 'price',
      currency_or_unit: 'USD',
      provider: 'binance',
      observed_at: new Date(Date.now() - 10_000).toISOString(),
      age_ms: 10_000,
      freshness_threshold_ms: 60_000,
      expected_next_at: null,
      freshness_state: freshness,
      provider_state: 'reachable',
      update_state: 'idle',
      last_update_attempt_at: null,
      last_update_error: null,
      record_count: 100,
      source_mode: 'canonical',
    };
  });

  await openMarketMonitor(1440, { payload: marketPayload({ rows }) });

  const state = await evaluate(browser.client, `(async () => {
    const waitFrame = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const readPage = () => {
      const table = document.querySelector('[data-market-monitor-state] table');
      const rowCount = table?.querySelectorAll('tbody tr').length ?? 0;
      const pagination = document.querySelector('[data-instrument-pagination]')?.textContent?.trim() ?? '';
      const indicator = document.querySelector('[data-instrument-page-indicator]')?.textContent?.trim() ?? '';
      const mainButtons = [...document.querySelectorAll('main button')].map((button) => ({
        text: button.textContent.trim(),
        height: Math.round(button.getBoundingClientRect().height),
      }));
      return { rowCount, pagination, indicator, mainButtons };
    };

    const page1 = readPage();
    document.querySelector('button[aria-label="Next page"]').click();
    await waitFrame();
    const page2 = readPage();
    document.querySelector('button[aria-label="Next page"]').click();
    await waitFrame();
    const page3 = readPage();

    // Sort must reset back to page 1.
    document.querySelector('[data-market-monitor-state] thead button').click();
    await waitFrame();
    const afterSort = readPage();

    // Advance to page 2 then change family filter; must reset back to page 1.
    document.querySelector('button[aria-label="Next page"]').click();
    await waitFrame();
    const familySelect = document.querySelector('select[aria-label="Filter by family"]');
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
    setter.call(familySelect, 'crypto');
    familySelect.dispatchEvent(new Event('change', { bubbles: true }));
    await waitFrame();
    const afterFamilyFilter = readPage();

    return { page1, page2, page3, afterSort, afterFamilyFilter };
  })()`);

  assert.equal(state.page1.rowCount, 25);
  assert.match(state.page1.pagination, /1-25 of 60/);
  assert.equal(state.page1.indicator, 'Page 1 / 3');
  assert.equal(state.page2.rowCount, 25);
  assert.match(state.page2.pagination, /26-50 of 60/);
  assert.equal(state.page2.indicator, 'Page 2 / 3');
  assert.equal(state.page3.rowCount, 10);
  assert.match(state.page3.pagination, /51-60 of 60/);
  assert.equal(state.page3.indicator, 'Page 3 / 3');
  assert.equal(state.afterSort.indicator, 'Page 1 / 3');
  assert.equal(state.afterSort.rowCount, 25);
  assert.equal(state.afterFamilyFilter.indicator, 'Page 1 / 1');
  assert.equal(state.afterFamilyFilter.rowCount, 20);

  const undersized = state.page1.mainButtons.filter((button) => button.height < 24);
  assert.deepEqual(undersized, [], `Quote Health buttons must be >=24px tall: ${JSON.stringify(undersized)}`);
});

test('Ctrl+K opens command palette, filters Polymarket/Bot commands, and navigates on Enter', async () => {
  await loadViewport(browser.client, server.url, 1440);
  const result = await evaluate(browser.client, `(async () => {
    const waitFrame = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    window.localStorage.removeItem('sovereign_terminal_layout_v1');

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }));
    await waitFrame();
    const opened = document.querySelector('[data-command-palette="open"]') !== null;

    const input = document.querySelector('[data-command-palette="open"] input[aria-label="Search terminal commands"]');
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, 'Polymarket');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await waitFrame();
    const polyMatches = [...document.querySelectorAll('[data-command-palette="open"] [role="option"]')]
      .map((el) => el.textContent.trim());

    setter.call(input, 'Edge Bot');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await waitFrame();
    const botMatches = [...document.querySelectorAll('[data-command-palette="open"] [role="option"]')]
      .map((el) => el.textContent.trim());

    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await waitFrame();

    const closedAfterEnter = document.querySelector('[data-command-palette="open"]') === null;
    const activeTabText = document.querySelector('nav[aria-label="Dashboard views"] [aria-current="page"]')?.textContent.trim() ?? '';
    return { opened, polyMatches, botMatches, closedAfterEnter, activeTabText };
  })()`);

  assert.equal(result.opened, true, 'Ctrl+K must open the command palette modal');
  assert.ok(result.polyMatches.some((text) => text.includes('Polymarket')), 'Command palette must match Polymarket commands');
  assert.ok(result.botMatches.some((text) => text.includes('Edge Bot')), 'Command palette must match Edge Bot commands');
  assert.equal(result.closedAfterEnter, true, 'Enter must execute selection and close command palette');
  assert.match(result.activeTabText, /Edge Bot/);
});

test('workspace presets, split toggle, and reset layout persist/clear localStorage and render both panes at 1440px without overflow', async () => {
  await loadViewport(browser.client, server.url, 1440);
  const result = await evaluate(browser.client, `(async () => {
    const waitFrame = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    window.localStorage.removeItem('sovereign_terminal_layout_v1');

    // Switch through Quant -> Bots -> Ops -> Desk presets
    const presetChecks = [];
    for (const ws of ['quant', 'bots', 'ops', 'desk']) {
      document.querySelector('[data-workspace-preset="' + ws + '"]').click();
      await waitFrame();
      presetChecks.push({
        ws,
        activeTab: document.querySelector('nav[aria-label="Dashboard views"] [aria-current="page"]')?.textContent.trim() ?? '',
        stored: JSON.parse(window.localStorage.getItem('sovereign_terminal_layout_v1') || 'null'),
      });
    }

    // Enable split canvas at 1440px
    document.querySelector('[data-split-toggle="true"]').click();
    await waitFrame();
    const splitStored = JSON.parse(window.localStorage.getItem('sovereign_terminal_layout_v1') || 'null');
    const primaryPane = document.querySelector('[data-terminal-pane="primary"]');
    const secondaryPane = document.querySelector('[data-terminal-pane="secondary"]');
    const separator = document.querySelector('[role="separator"]');
    const hasPrimary = Boolean(primaryPane && primaryPane.getBoundingClientRect().width > 200);
    const hasSecondary = Boolean(secondaryPane && secondaryPane.getBoundingClientRect().width > 200);
    const hasSeparator = Boolean(separator);
    const splitWidthOverflow = Math.max(0, document.documentElement.scrollWidth - innerWidth);
    const mainOverflow = Math.max(0, (document.querySelector('main')?.scrollWidth ?? 0) - (document.querySelector('main')?.clientWidth ?? 0));

    // Reset layout must clear localStorage and return to single pane
    document.querySelector('[data-reset-layout="true"]').click();
    await waitFrame();
    const afterResetStorage = window.localStorage.getItem('sovereign_terminal_layout_v1');
    const afterResetSplit = document.querySelector('[data-terminal-pane="secondary"]') !== null;

    return {
      presetChecks,
      splitStored,
      hasPrimary,
      hasSecondary,
      hasSeparator,
      splitWidthOverflow,
      mainOverflow,
      afterResetStorage,
      afterResetSplit,
    };
  })()`);

  assert.match(result.presetChecks[0].activeTab, /Signals/);
  assert.equal(result.presetChecks[0].stored.workspace, 'quant');
  assert.match(result.presetChecks[1].activeTab, /Edge Bot/);
  assert.equal(result.presetChecks[1].stored.workspace, 'bots');
  assert.match(result.presetChecks[2].activeTab, /Quote Health/);
  assert.equal(result.presetChecks[2].stored.workspace, 'ops');
  assert.match(result.presetChecks[3].activeTab, /Overview/);
  assert.equal(result.presetChecks[3].stored.workspace, 'desk');

  assert.equal(result.splitStored.splitEnabled, true);
  assert.equal(result.hasPrimary, true, 'Primary pane must render with width > 200px in split mode');
  assert.equal(result.hasSecondary, true, 'Secondary docked pane must render with width > 200px in split mode');
  assert.equal(result.hasSeparator, true, 'Resizable separator must render in split mode');
  assert.equal(result.splitWidthOverflow, 0, 'Split layout must not overflow 1440px viewport');
  assert.ok(result.mainOverflow <= 1, 'Split layout must not overflow <main>');
  assert.equal(result.afterResetStorage, null, 'Reset layout must clear sovereign_terminal_layout_v1');
  assert.equal(result.afterResetSplit, false, 'Reset layout must return to single pane');
});

test('footer.dashboard-footer renders cleanly with zero horizontal overflow at 360px, 740px, 768px, and 1440px', async () => {
  for (const width of [360, 740, 768, 1440]) {
    await loadViewport(browser.client, server.url, width);
    const metrics = await evaluate(browser.client, `(() => {
      const footer = document.querySelector('footer.dashboard-footer');
      const rect = footer?.getBoundingClientRect();
      return {
        exists: Boolean(footer),
        height: Math.round(rect?.height ?? 0),
        footerOverflow: Math.max(0, (footer?.scrollWidth ?? 0) - (footer?.clientWidth ?? 0)),
        documentWidth: document.documentElement.scrollWidth,
        hasKillPill: Boolean(footer?.querySelector('[data-kill-switch-pill]')),
      };
    })()`);
    assert.equal(metrics.exists, true, `footer.dashboard-footer must exist at ${width}px`);
    assert.ok(metrics.height >= 24 && metrics.height <= 40, `footer height ${metrics.height}px out of range at ${width}px`);
    assert.equal(metrics.footerOverflow, 0, `footer overflows horizontally at ${width}px`);
    assert.ok(metrics.documentWidth <= width, `document (${metrics.documentWidth}px) overflows ${width}px viewport`);
    assert.equal(metrics.hasKillPill, true, `footer must expose kill-switch pill at ${width}px`);
  }
});
