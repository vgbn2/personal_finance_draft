import { useEffect, useRef } from 'react';
import {
  AreaSeries,
  ColorType,
  createChart,
  LineSeries,
  LineStyle,
  type IChartApi,
  type ISeriesApi,
  type LineWidth,
  type Time,
} from 'lightweight-charts';

export interface ChartPoint {
  time: Time;
  value: number;
}

export interface ChartSeriesSpec {
  id: string;
  title: string;
  kind: 'line' | 'area';
  color: string;
  lineWidth?: LineWidth;
  lineStyle?: LineStyle;
  topColor?: string;
  bottomColor?: string;
  data: ChartPoint[];
  priceLineValue?: number;
  priceLineColor?: string;
}

interface LightweightChartProps {
  series: ChartSeriesSpec[];
  height?: number;
  loading?: boolean;
  emptyMessage?: string;
  ariaLabel?: string;
}

// What: Reusable TradingView lightweight-charts canvas wrapper with ResizeObserver and lifecycle cleanup.
// Does: Mounts a dark-themed canvas chart, syncs line/area series data, resizes dynamically on container changes, and disposes on unmount.
// Why: Replaces SVG-heavy recharts to eliminate DOM overhead inside resizable dockview panes and prevent memory leaks across panel switches.
export function LightweightChart({
  series,
  height = 320,
  loading = false,
  emptyMessage = 'No chart series data available.',
  ariaLabel = 'Market chart',
}: LightweightChartProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);

  const hasData = series.some((s) => s.data.length > 0);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || !hasData) return;

    const chart = createChart(el, {
      width: el.clientWidth || 600,
      height,
      layout: {
        background: { type: ColorType.Solid, color: '#0d1117' },
        textColor: '#94a3b8',
        fontFamily: 'ui-monospace, SFMono-Regular, monospace',
        fontSize: 11,
      },
      grid: {
        vertLines: { color: 'rgba(255, 255, 255, 0.05)' },
        horzLines: { color: 'rgba(255, 255, 255, 0.05)' },
      },
      rightPriceScale: {
        borderColor: 'rgba(255, 255, 255, 0.08)',
      },
      timeScale: {
        borderColor: 'rgba(255, 255, 255, 0.08)',
        timeVisible: true,
        secondsVisible: false,
      },
      crosshair: {
        vertLine: { color: 'rgba(6, 182, 212, 0.45)', width: 1, style: LineStyle.Dashed },
        horzLine: { color: 'rgba(6, 182, 212, 0.45)', width: 1, style: LineStyle.Dashed },
      },
    });
    chartRef.current = chart;

    const mountedSeries: ISeriesApi<'Line' | 'Area'>[] = [];
    for (const spec of series) {
      if (spec.data.length === 0) continue;
      if (spec.kind === 'area') {
        const s = chart.addSeries(AreaSeries, {
          lineColor: spec.color,
          topColor: spec.topColor ?? 'rgba(6, 182, 212, 0.16)',
          bottomColor: spec.bottomColor ?? 'rgba(6, 182, 212, 0.01)',
          lineWidth: spec.lineWidth ?? 2,
          title: spec.title,
        });
        s.setData(spec.data);
        mountedSeries.push(s);
      } else {
        const s = chart.addSeries(LineSeries, {
          color: spec.color,
          lineWidth: spec.lineWidth ?? 1,
          lineStyle: spec.lineStyle ?? LineStyle.Solid,
          title: spec.title,
          priceLineVisible: false,
          lastValueVisible: true,
        });
        s.setData(spec.data);
        if (typeof spec.priceLineValue === 'number' && Number.isFinite(spec.priceLineValue)) {
          s.createPriceLine({
            price: spec.priceLineValue,
            color: spec.priceLineColor ?? spec.color,
            lineWidth: 1,
            lineStyle: LineStyle.Dashed,
            axisLabelVisible: true,
            title: 'Current',
          });
        }
        mountedSeries.push(s);
      }
    }

    if (mountedSeries.length > 0) {
      chart.timeScale().fitContent();
    }

    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry || !chartRef.current) return;
      const nextWidth = Math.max(120, Math.floor(entry.contentRect.width));
      chartRef.current.applyOptions({ width: nextWidth, height });
    });
    observer.observe(el);

    return () => {
      observer.disconnect();
      chart.remove();
      chartRef.current = null;
    };
  }, [series, height, hasData]);

  if (!hasData) {
    return (
      <div
        className="flex items-center justify-center border border-[var(--border-subtle)] bg-[var(--bg-primary)] text-xs font-mono text-[var(--text-muted)]"
        style={{ height }}
        role="img"
        aria-label={ariaLabel}
      >
        {loading ? 'Loading chart telemetry...' : emptyMessage}
      </div>
    );
  }

  return (
    <div className="relative w-full min-w-0" data-lightweight-chart="true">
      <div
        ref={containerRef}
        className="w-full min-w-0 overflow-hidden"
        style={{ height }}
        role="img"
        aria-label={ariaLabel}
      />
      <div className="mt-2 flex flex-wrap items-center gap-4 text-[10px] font-mono text-[var(--text-muted)]">
        {series.map((s) => (
          <span key={s.id} className="inline-flex items-center gap-1.5">
            <span className="inline-block h-0.5 w-3" style={{ backgroundColor: s.color }} />
            <span>{s.title}</span>
          </span>
        ))}
      </div>
    </div>
  );
}
