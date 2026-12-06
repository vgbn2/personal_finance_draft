import * as fs from 'node:fs/promises';

interface YamlObject { [key: string]: string | number | boolean | string[] | YamlObject; }

/** Parse the source configuration format only; intentionally not a general YAML parser. */
export function parseYamlList(raw: string): string[] {
  const match = raw.match(/\[(.*)\]/);
  if (!match) return [];
  return (match[1] ?? '').split(',').map((item) => item.trim().replace(/^"|"$/g, '')).filter(Boolean);
}

export function parseYamlRecursive(
  lines: string[],
  startLine = 0,
  targetIndent = 0,
): [YamlObject, number] {
  const result: YamlObject = {};
  let i = startLine;
  while (i < lines.length) {
    const line = lines[i];
    if (line === undefined) break;
    const indent = line.match(/^\s*/)?.[0].length || 0;
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) { i++; continue; }
    if (indent < targetIndent) return [result, i];

    if (indent === targetIndent) {
      const [key, ...valParts] = trimmed.split(':');
      const val = valParts.join(':').trim();
      const cleanKey = (key ?? '').trim();
      if (val === '') {
        let la = i + 1;
        while (la < lines.length && (!lines[la]?.trim() || lines[la]?.trim().startsWith('#'))) la++;
        const laLine = lines[la] ?? '';
        const laIndent = laLine.match(/^\s*/)?.[0].length || 0;
        const laTrimmed = laLine.trim();
        if (la < lines.length && laIndent > indent && (laTrimmed.startsWith('- ') || laTrimmed === '-')) {
          const listIndent = laIndent;
          const items: string[] = [];
          let c = i + 1;
          while (c < lines.length) {
            const current = lines[c] ?? '';
            const ct = current.trim();
            if (!ct || ct.startsWith('#')) { c++; continue; }
            const ci = current.match(/^\s*/)?.[0].length || 0;
            if (ci < listIndent) break;
            if (ci === listIndent) {
              const m = ct.match(/^\-\s*(.*)$/);
              if (m) items.push((m[1] ?? '').replace(/^["']|["']$/g, '').trim());
            }
            c++;
          }
          result[cleanKey] = items;
          i = c;
        } else if (la < lines.length && laIndent > indent) {
          const [subObj, nextI] = parseYamlRecursive(lines, i + 1, indent + 2);
          result[cleanKey] = subObj;
          i = nextI;
        } else {
          result[cleanKey] = '';
          i++;
        }
      } else {
        const cleanVal = val.replace(/^["']|["']$/g, '');
        let finalVal: string | number | boolean;
        if (cleanVal === 'true') finalVal = true;
        else if (cleanVal === 'false') finalVal = false;
        else if (cleanVal !== '' && !Number.isNaN(Number(cleanVal))) finalVal = Number(cleanVal);
        else finalVal = cleanVal;
        result[cleanKey] = val.startsWith('[') ? parseYamlList(val) : finalVal;
        i++;
      }
    } else {
      i++;
    }
  }
  return [result, i];
}

const families = [
  'equities', 'indices', 'commodities', 'fx', 'quote_feeds', 'crypto',
  'pmi', 'macro', 'macro_alt', 'breadth', 'sentiment', 'onchain',
  'prediction_market', 'weather', 'flight', 'crypto_tx', 'satellite_nrt',
  'cargo', 'holdings', 'reserves',
];

export async function loadMarketConfig(configPath: string): Promise<YamlObject> {
  const content = await fs.readFile(configPath, 'utf8');
  const lines = content.split(/\r?\n/);
  const [fullConfig] = parseYamlRecursive(lines);
  const rawSources = fullConfig.sources;
  const sources: YamlObject = rawSources && typeof rawSources === 'object' && !Array.isArray(rawSources)
    ? rawSources : {};
  for (const family of families) {
    if (!sources[family]) sources[family] = { enabled: false, providers: [], symbols: [], timeframes: [] };
  }
  return {
    ...sources,
    fred_mappings: fullConfig.fred_mappings || {},
    world_bank_mappings: fullConfig.world_bank_mappings || {},
    prediction_market_keywords: fullConfig.prediction_market_keywords || {},
    breadth_ratios: fullConfig.breadth_ratios || {},
    quality: fullConfig.quality || {},
  };
}
