import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { canUseMockSession } from '../src/lib/session.ts';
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
  return evaluate(browser.client, `(async () => {
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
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

test('1440px restores four overview columns and 44px persistent icon rail', async () => {
  const state = await snapshot(1440);
  assert.equal(state.gridColumns, 4);
  assert.equal(state.sidebarVisible, true);
  assert.equal(state.sidebarWidth, 44);
  assert.equal(state.toggleVisible, false);
});

test('1024px and 740px keep all 11 views free of horizontal overflow', async () => {
  for (const width of [740, 1024]) {
    const state = await snapshot(width);
    assert.ok(state.documentWidth <= width, `${state.documentWidth}px document overflows ${width}px viewport`);
  }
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

test('Ctrl+K opens accessible command palette, Escape restores focus, and Arrow/Enter navigates', async () => {
  await loadViewport(browser.client, server.url, 1440);
  const result = await evaluate(browser.client, `(async () => {
    const waitFrame = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    window.localStorage.removeItem('sovereign_terminal_layout_v1');

    const trigger = document.querySelector('[data-command-palette-trigger="true"]');
    const triggerLabel = trigger?.textContent?.trim() ?? '';
    trigger.focus();

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }));
    await waitFrame();
    const opened = document.querySelector('[data-command-palette="open"]') !== null;
    const input = document.querySelector('[data-command-palette="open"] input[role="combobox"]');
    const initialActiveDescendant = input?.getAttribute('aria-activedescendant') ?? '';

    // Escape must close palette and restore focus to the invoking trigger button.
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await waitFrame();
    const closedOnEscape = document.querySelector('[data-command-palette="open"]') === null;
    const focusRestored = document.activeElement === trigger;

    // Re-open with Ctrl+K, filter, arrow down/up, and navigate on Enter.
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }));
    await waitFrame();
    const input2 = document.querySelector('[data-command-palette="open"] input[role="combobox"]');
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input2, 'Polymarket');
    input2.dispatchEvent(new Event('input', { bubbles: true }));
    await waitFrame();
    const polyMatches = [...document.querySelectorAll('[data-command-palette="open"] [role="option"]')]
      .map((el) => el.textContent.trim());

    setter.call(input2, 'Bot');
    input2.dispatchEvent(new Event('input', { bubbles: true }));
    await waitFrame();
    const firstDesc = input2.getAttribute('aria-activedescendant');
    input2.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    await waitFrame();
    const secondDesc = input2.getAttribute('aria-activedescendant');
    input2.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
    await waitFrame();
    input2.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await waitFrame();

    const closedAfterEnter = document.querySelector('[data-command-palette="open"]') === null;
    const activeTabText = document.querySelector('nav[aria-label="Dashboard views"] [aria-current="page"]')?.textContent.trim() ?? '';
    const botsPresetPressed = document.querySelector('[data-workspace-preset="bots"]')?.getAttribute('aria-pressed');
    const footerScope = document.querySelector('[data-footer-scope]')?.getAttribute('data-footer-scope');
    window.localStorage.removeItem('sovereign_terminal_layout_v1');
    return {
      triggerLabel,
      opened,
      initialActiveDescendant,
      closedOnEscape,
      focusRestored,
      polyMatches,
      firstDesc,
      secondDesc,
      closedAfterEnter,
      activeTabText,
      botsPresetPressed,
      footerScope,
    };
  })()`);

  assert.equal(result.triggerLabel, 'Ctrl K');
  assert.equal(result.opened, true, 'Ctrl+K must open the command palette modal');
  assert.ok(result.initialActiveDescendant.startsWith('cmd-opt-'), 'combobox must expose aria-activedescendant');
  assert.equal(result.closedOnEscape, true, 'Escape must close command palette');
  assert.equal(result.focusRestored, true, 'Escape must restore focus to the trigger button');
  assert.ok(result.polyMatches.some((text) => text.includes('Polymarket')), 'Command palette must match Polymarket commands');
  assert.notEqual(result.firstDesc, result.secondDesc, 'ArrowDown must advance aria-activedescendant');
  assert.equal(result.closedAfterEnter, true, 'Enter must execute selection and close command palette');
  assert.match(result.activeTabText, /Edge Bot/);
  assert.equal(result.botsPresetPressed, 'true', '[W2] Bots preset must be aria-pressed after navigating to Edge Bot');
  assert.equal(result.footerScope, 'polymarket', 'Derived market scope on Edge Bot must be polymarket');
});

test('dockview workspace presets, split layout, reload persistence, narrow split fallback, safety banner, and reset layout work end-to-end', async () => {
  await loadViewport(browser.client, server.url, 1440);
  const splitResult = await evaluate(browser.client, `(async () => {
    const waitFrame = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    window.localStorage.removeItem('sovereign_terminal_layout_v2');
    window.localStorage.removeItem('sovereign_terminal_layout_v1');
    window.localStorage.removeItem('sovereign_dockview_layout_v2');
    await waitFrame();

    const hasDockview = document.querySelector('[data-dockview-workspace="true"]') !== null;
    const safetyBanner = document.querySelector('[data-safety-banner]')?.getAttribute('data-safety-banner') ?? null;

    const presetChecks = [];
    for (const ws of ['quant', 'bots', 'ops', 'desk']) {
      document.querySelector('[data-workspace-preset="' + ws + '"]').click();
      await waitFrame();
      presetChecks.push({
        ws,
        activeTab: document.querySelector('nav[aria-label="Dashboard views"] [aria-current="page"]')?.textContent.trim() ?? '',
        stored: JSON.parse(window.localStorage.getItem('sovereign_terminal_layout_v2') || 'null'),
      });
    }

    // Enable dockview split canvas at 1440px
    document.querySelector('[data-split-toggle="true"]').click();
    await waitFrame();
    const primaryPane = document.querySelector('[data-terminal-pane="primary"]');
    const secondaryPane = document.querySelector('[data-terminal-pane="secondary"]');
    const hasPrimary = Boolean(primaryPane && primaryPane.getBoundingClientRect().width > 200);
    const hasSecondary = Boolean(secondaryPane && secondaryPane.getBoundingClientRect().width > 200);
    const hasSash = document.querySelector('.dv-sash') !== null;
    const splitOverviewCols = (() => {
      const grid = primaryPane?.querySelector('.grid');
      return grid ? getComputedStyle(grid).gridTemplateColumns.split(' ').length : 0;
    })();

    const splitStored = JSON.parse(window.localStorage.getItem('sovereign_terminal_layout_v2') || 'null');
    const splitWidthOverflow = Math.max(0, document.documentElement.scrollWidth - innerWidth);
    const mainOverflow = Math.max(0, (document.querySelector('main')?.scrollWidth ?? 0) - (document.querySelector('main')?.clientWidth ?? 0));

    return {
      hasDockview,
      safetyBanner,
      presetChecks,
      hasPrimary,
      hasSecondary,
      hasSash,
      splitOverviewCols,
      splitStored,
      splitWidthOverflow,
      mainOverflow,
    };
  })()`);

  assert.equal(splitResult.hasDockview, true, 'dockview workspace container must mount');
  assert.ok(splitResult.safetyBanner !== null, 'fail-closed safety banner must render');
  assert.match(splitResult.presetChecks[0].activeTab, /Signals/);
  assert.equal(splitResult.presetChecks[0].stored.workspace, 'quant');
  assert.match(splitResult.presetChecks[1].activeTab, /Edge Bot/);
  assert.equal(splitResult.presetChecks[1].stored.workspace, 'bots');
  assert.match(splitResult.presetChecks[2].activeTab, /Quote Health/);
  assert.equal(splitResult.presetChecks[2].stored.workspace, 'ops');
  assert.match(splitResult.presetChecks[3].activeTab, /Overview/);
  assert.equal(splitResult.presetChecks[3].stored.workspace, 'desk');

  assert.equal(splitResult.hasPrimary, true, 'Primary pane must render > 200px in split mode');
  assert.equal(splitResult.hasSecondary, true, 'Secondary docked pane must render > 200px in split mode');
  assert.equal(splitResult.hasSash, true, 'dockview split sash must render');
  assert.equal(splitResult.splitOverviewCols, 2, 'Container query must render 2 KPI columns inside split pane');
  assert.equal(splitResult.splitStored.splitEnabled, true, 'Split state must persist to sovereign_terminal_layout_v2');
  assert.equal(splitResult.splitWidthOverflow, 0, 'Split layout must not overflow 1440px viewport');
  assert.ok(splitResult.mainOverflow <= 1, 'Split layout must not overflow <main>');

  // Verify <1024px with splitEnabled:true collapses to single pane AND footer accurately shows SINGLE.
  await loadViewport(browser.client, server.url, 768);
  const narrowSplit = await evaluate(browser.client, `({
    hasSecondary: document.querySelector('[data-terminal-pane="secondary"]') !== null,
    footerLayout: document.querySelector('[data-footer-layout]')?.getAttribute('data-footer-layout'),
    footerText: document.querySelector('[data-footer-layout]')?.textContent?.trim(),
  })`);
  assert.equal(narrowSplit.hasSecondary, false, 'Split must collapse to single pane at 768px');
  assert.equal(narrowSplit.footerLayout, 'single', 'Footer must reflect effective SINGLE layout at 768px');
  assert.equal(narrowSplit.footerText, 'SINGLE');

  // Verify reload persistence: saving workspace='ops' restores an ops tab (Quote Health), never Overview.
  await evaluate(browser.client, `window.localStorage.setItem('sovereign_terminal_layout_v2', JSON.stringify({
    workspace: 'ops',
    splitEnabled: false,
    splitRatio: 0.58,
    secondaryTab: 'infra',
  }))`);
  await loadViewport(browser.client, server.url, 1440);
  const reloadOps = await evaluate(browser.client, `(async () => {
    const waitFrame = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    await waitFrame();
    const activeTabText = document.querySelector('nav[aria-label="Dashboard views"] [aria-current="page"]')?.textContent.trim() ?? '';
    const opsPressed = document.querySelector('[data-workspace-preset="ops"]')?.getAttribute('aria-pressed');
    // Reset layout must clear localStorage and return to Desk / Overview.
    document.querySelector('[data-reset-layout="true"]').click();
    await waitFrame();
    const afterResetStorage = window.localStorage.getItem('sovereign_terminal_layout_v2');
    const afterResetTab = document.querySelector('nav[aria-label="Dashboard views"] [aria-current="page"]')?.textContent.trim() ?? '';
    return { activeTabText, opsPressed, afterResetStorage, afterResetTab };
  })()`);
  assert.match(reloadOps.activeTabText, /Quote Health/, 'Reload with workspace=ops must activate ops primary tab');
  assert.equal(reloadOps.opsPressed, 'true', 'Reload with workspace=ops must highlight [W4] Ops');
  assert.equal(reloadOps.afterResetStorage, null, 'Reset layout must clear sovereign_terminal_layout_v2');
  assert.match(reloadOps.afterResetTab, /Overview/, 'Reset layout must return to Desk Overview');
});

test('fail-closed kill switch, truthful LIVE/UNKNOWN execution mode, and footer containment across viewports', async () => {
  // 1. No backend (Vite preview HTML 200 fallback) must fail closed to KILL: UNKNOWN and MODE: UNKNOWN across viewports.
  for (const width of [360, 740, 768, 1440]) {
    await loadViewport(browser.client, server.url, width);
    const metrics = await evaluate(browser.client, `(async () => {
      await new Promise((resolve) => setTimeout(resolve, 60));
      const footer = document.querySelector('footer.dashboard-footer');
      const rect = footer?.getBoundingClientRect();
      const killPill = footer?.querySelector('[data-kill-switch-pill]');
      const modeBadge = document.querySelector('[data-mode-badge]');
      return {
        exists: Boolean(footer),
        height: Math.round(rect?.height ?? 0),
        footerOverflow: Math.max(0, (footer?.scrollWidth ?? 0) - (footer?.clientWidth ?? 0)),
        documentWidth: document.documentElement.scrollWidth,
        killState: killPill?.getAttribute('data-kill-switch-pill'),
        killText: killPill?.textContent?.trim(),
        modeState: modeBadge?.getAttribute('data-mode-badge'),
        modeText: modeBadge?.textContent?.trim(),
      };
    })()`);
    assert.equal(metrics.exists, true, `footer.dashboard-footer must exist at ${width}px`);
    assert.ok(metrics.height >= 24 && metrics.height <= 40, `footer height ${metrics.height}px out of range at ${width}px`);
    assert.equal(metrics.footerOverflow, 0, `footer overflows horizontally at ${width}px`);
    assert.ok(metrics.documentWidth <= width, `document (${metrics.documentWidth}px) overflows ${width}px viewport`);
    assert.equal(metrics.killState, 'unknown', `offline HTML fallback must fail closed to unknown kill switch at ${width}px`);
    assert.equal(metrics.killText, 'KILL: UNKNOWN');
    assert.equal(metrics.modeState, 'UNKNOWN', `offline HTML fallback must fail closed to MODE: UNKNOWN at ${width}px`);
    assert.equal(metrics.modeText, 'MODE: UNKNOWN');
  }

  // 2. Kill-switch transitions on mocked API responses (503 -> UNKNOWN, engaged -> ENGAGED, disengaged -> DISENGAGED).
  await loadViewport(browser.client, server.url, 1440);
  const killStates = await evaluate(browser.client, `(async () => {
    const refreshBtn = document.querySelector('footer button[aria-label="Refresh telemetry footer"]');
    const probe = async (status, body, isHtml = false) => {
      window.fetch = async (input) => {
        const url = String(input);
        if (url.includes('/api/kill-switch?command=status')) {
          if (isHtml) return new Response('<!doctype html><html></html>', { status, headers: { 'Content-Type': 'text/html' } });
          return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      };
      refreshBtn.click();
      await new Promise((resolve) => setTimeout(resolve, 60));
      const pill = document.querySelector('[data-kill-switch-pill]');
      return { state: pill?.getAttribute('data-kill-switch-pill'), text: pill?.textContent?.trim() };
    };
    return {
      html200: await probe(200, null, true),
      err503: await probe(503, { ok: false, status: 'disengaged' }),
      engaged: await probe(200, { ok: true, status: 'engaged' }),
      disengaged: await probe(200, { ok: true, status: 'disengaged' }),
    };
  })()`);
  assert.deepEqual(killStates.html200, { state: 'unknown', text: 'KILL: UNKNOWN' });
  assert.deepEqual(killStates.err503, { state: 'unknown', text: 'KILL: UNKNOWN' });
  assert.deepEqual(killStates.engaged, { state: 'engaged', text: 'KILL: ENGAGED' });
  assert.deepEqual(killStates.disengaged, { state: 'disengaged', text: 'KILL: DISENGAGED' });

  // 3. When /api/client/status reports can_execute: true, TopBar shows LIVE and DOM never displays contradictory "PAPER ONLY".
  const { identifier } = await browser.client.send('Page.addScriptToEvaluateOnNewDocument', {
    source: `
      const origFetch = window.fetch.bind(window);
      window.fetch = async (input, init) => {
        const url = String(input);
        if (url.includes('/api/client/status')) {
          return new Response(JSON.stringify({ ok: true, runtime_policy: { value: { can_execute: true } } }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return origFetch(input, init);
      };
    `,
  });
  try {
    await loadViewport(browser.client, server.url, 1440);
    const liveState = await evaluate(browser.client, `(async () => {
      await new Promise((resolve) => setTimeout(resolve, 60));
      const badge = document.querySelector('[data-mode-badge]');
      return {
        modeState: badge?.getAttribute('data-mode-badge'),
        modeText: badge?.textContent?.trim(),
        hasPaperOnlyText: document.body.textContent.includes('PAPER ONLY'),
      };
    })()`);
    assert.equal(liveState.modeState, 'LIVE');
    assert.equal(liveState.modeText, 'LIVE');
    assert.equal(liveState.hasPaperOnlyText, false, 'DOM must never show contradictory PAPER ONLY when LIVE is active');
  } finally {
    await browser.client.send('Page.removeScriptToEvaluateOnNewDocument', { identifier });
  }
});

test('canUseMockSession enforces loopback and dev/webdriver security boundary', () => {
  assert.equal(canUseMockSession('app.sovereign.example', true, true), false);
  assert.equal(canUseMockSession('10.99.0.100', true, true), false);
  assert.equal(canUseMockSession('127.0.0.1', false, false), false);
  assert.equal(canUseMockSession('localhost', false, false), false);
  assert.equal(canUseMockSession('127.0.0.1', false, true), true);
  assert.equal(canUseMockSession('localhost', true, false), true);
  assert.equal(canUseMockSession('[::1]', true, false), true);
});

test('FE-01/FE-02: dockview sash-resize reload persistence, corrupt JSON fallback, and tab-close sync', async () => {
  await loadViewport(browser.client, server.url, 1440);
  const sashInfo = await evaluate(browser.client, `(async () => {
    const waitFrame = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    window.localStorage.removeItem('sovereign_terminal_layout_v2');
    window.localStorage.removeItem('sovereign_dockview_layout_v2');
    await waitFrame();
    document.querySelector('[data-split-toggle="true"]').click();
    await waitFrame();
    const sash = document.querySelector('.dv-sash');
    const rect = sash?.getBoundingClientRect();
    const hostRect = document.querySelector('[data-dockview-workspace="true"]')?.getBoundingClientRect();
    return {
      x: rect ? Math.round(rect.left + rect.width / 2) : 0,
      y: rect ? Math.round(rect.top + rect.height / 2) : 0,
      hostWidth: hostRect ? Math.round(hostRect.width) : 0,
    };
  })()`);
  assert.ok(sashInfo.x > 0 && sashInfo.hostWidth > 400, 'dockview sash must be positioned for drag');

  // Drag sash left by 180px via CDP mouse events to commit a new splitRatio.
  const targetX = Math.max(120, sashInfo.x - 180);
  await browser.client.send('Input.dispatchMouseEvent', {
    type: 'mousePressed',
    x: sashInfo.x,
    y: sashInfo.y,
    button: 'left',
    clickCount: 1,
  });
  await browser.client.send('Input.dispatchMouseEvent', {
    type: 'mouseMoved',
    x: targetX,
    y: sashInfo.y,
    button: 'left',
  });
  await browser.client.send('Input.dispatchMouseEvent', {
    type: 'mouseReleased',
    x: targetX,
    y: sashInfo.y,
    button: 'left',
    clickCount: 1,
  });

  const afterDrag = await evaluate(browser.client, `(async () => {
    const waitFrame = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    await waitFrame();
    const stored = JSON.parse(window.localStorage.getItem('sovereign_terminal_layout_v2') || 'null');
    const primaryWidth = Math.round(document.querySelector('[data-terminal-pane="primary"]')?.getBoundingClientRect().width ?? 0);
    return { storedRatio: stored?.splitRatio ?? 0, primaryWidth };
  })()`);
  assert.ok(afterDrag.storedRatio < 0.54, `expected dragged splitRatio < 0.54, got ${afterDrag.storedRatio}`);

  // Reload and verify the dragged ratio persists across reload.
  await loadViewport(browser.client, server.url, 1440);
  const afterReload = await evaluate(browser.client, `(async () => {
    const waitFrame = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    await waitFrame();
    const primaryWidth = Math.round(document.querySelector('[data-terminal-pane="primary"]')?.getBoundingClientRect().width ?? 0);
    const stored = JSON.parse(window.localStorage.getItem('sovereign_terminal_layout_v2') || 'null');
    return { primaryWidth, storedRatio: stored?.splitRatio ?? 0 };
  })()`);
  assert.ok(
    Math.abs(afterReload.primaryWidth - afterDrag.primaryWidth) <= 12,
    `reloaded primaryWidth (${afterReload.primaryWidth}) must match dragged width (${afterDrag.primaryWidth})`,
  );

  // Close secondary tab via Dockview's own tab close button and verify StatusFooter + splitEnabled sync.
  const afterCloseSecondary = await evaluate(browser.client, `(async () => {
    const waitFrame = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const tabs = [...document.querySelectorAll('.dv-tab')];
    const secondaryCloseBtn = tabs[1]?.querySelector('.dv-default-tab-action');
    secondaryCloseBtn?.click();
    await waitFrame();
    const stored = JSON.parse(window.localStorage.getItem('sovereign_terminal_layout_v2') || 'null');
    return {
      splitEnabled: stored?.splitEnabled,
      footerLayout: document.querySelector('[data-footer-layout]')?.getAttribute('data-footer-layout'),
      hasSecondary: document.querySelector('[data-terminal-pane="secondary"]') !== null,
      hasPrimary: document.querySelector('[data-terminal-pane="primary"]') !== null,
    };
  })()`);
  assert.equal(afterCloseSecondary.splitEnabled, false, 'closing secondary Dockview tab must set splitEnabled=false');
  assert.equal(afterCloseSecondary.footerLayout, 'single', 'StatusFooter must sync to SINGLE when secondary tab closes');
  assert.equal(afterCloseSecondary.hasSecondary, false);
  assert.equal(afterCloseSecondary.hasPrimary, true);

  // Close primary tab via Dockview's tab close button and verify empty-shell guard restores primary.
  const afterClosePrimary = await evaluate(browser.client, `(async () => {
    const waitFrame = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const primaryCloseBtn = document.querySelector('.dv-tab .dv-default-tab-action');
    primaryCloseBtn?.click();
    await waitFrame();
    return {
      hasPrimary: document.querySelector('[data-terminal-pane="primary"]') !== null,
    };
  })()`);
  assert.equal(afterClosePrimary.hasPrimary, true, 'closing primary tab must never leave an empty Dockview shell');

  // Corrupt sovereign_dockview_layout_v2 JSON must safely fall back to default layout without crashing.
  await evaluate(browser.client, `window.localStorage.setItem('sovereign_dockview_layout_v2', '{corrupt-json')`);
  await loadViewport(browser.client, server.url, 1440);
  const afterCorrupt = await evaluate(browser.client, `(async () => {
    const waitFrame = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    await waitFrame();
    return document.querySelector('[data-terminal-pane="primary"]') !== null;
  })()`);
  assert.equal(afterCorrupt, true, 'corrupt dockview layout JSON must fall back to default primary pane');
});

test('FE-03/FE-04: single footer telemetry poller and [04] Edge Bot infra label', async () => {
  const { identifier } = await browser.client.send('Page.addScriptToEvaluateOnNewDocument', {
    source: `
      window.__telemetryFetchCount = { health: 0, kill: 0 };
      const origFetch = window.fetch.bind(window);
      window.fetch = async (input, init) => {
        const url = typeof input === 'string' ? input : (input && input.url) || '';
        if (url.includes('/api/system/service-health')) {
          window.__telemetryFetchCount.health += 1;
          return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        if (url.includes('/api/kill-switch?command=status')) {
          window.__telemetryFetchCount.kill += 1;
          return new Response(JSON.stringify({ engaged: false }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        return origFetch(input, init);
      };
    `,
  });
  try {
    await loadViewport(browser.client, server.url, 1440);
    const result = await evaluate(browser.client, `(async () => {
      await new Promise((resolve) => setTimeout(resolve, 120));
      const infraBtn = [...document.querySelectorAll('nav[aria-label="Dashboard views"] button')]
        .find((btn) => btn.textContent.includes('Infra'));
      infraBtn?.click();
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const edgeBotBtn = [...document.querySelectorAll('main button')]
        .find((btn) => btn.textContent.includes('Edge Bot'));
      return {
        counts: window.__telemetryFetchCount,
        edgeBotLabel: edgeBotBtn?.textContent?.trim() ?? null,
        hasStaleLabel: document.querySelector('main')?.textContent?.includes('[09] Edge Bot') ?? false,
      };
    })()`);
    assert.equal(result.counts.health, 1, 'expected exactly 1 initial service-health fetch (no duplicate StatusFooter poller)');
    assert.equal(result.counts.kill, 1, 'expected exactly 1 initial kill-switch fetch (no duplicate StatusFooter poller)');
    assert.equal(result.edgeBotLabel, '[04] Edge Bot →');
    assert.equal(result.hasStaleLabel, false, 'InfraPanel must not render stale [09] Edge Bot label');
  } finally {
    await browser.client.send('Page.removeScriptToEvaluateOnNewDocument', { identifier });
  }
});
