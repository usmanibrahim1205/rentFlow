import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { axisProps, gridProps, tooltipProps } from '../../../lib/chartTheme.js';
import { formatPKR } from '../../../lib/format.js';

/**
 * Revenue bars for the overview (Phase R1), in their own lazily loaded chunk so
 * Recharts never delays the dashboard's first paint. Muted bars, with the most
 * recent bucket in the chart highlight (Deep Forest on the vendor palette, outlined in Dark Pine).
 * Decorative for assistive technology — the card renders the same figures as
 * a visually hidden table.
 *
 * `data`: [{ key, label, tooltipLabel, value }], oldest first.
 */
const compact = (v) =>
  v >= 1_000_000
    ? `${Math.round(v / 100_000) / 10}M`
    : v >= 1000
      ? `${Math.round(v / 100) / 10}k`
      : v;

export default function RevenueChart({ data }) {
  const last = data.length - 1;
  const reduceMotion =
    typeof window !== 'undefined' &&
    window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  return (
    <ResponsiveContainer>
      <BarChart
        data={data}
        margin={{ top: 8, right: 4, left: 0, bottom: 0 }}
        accessibilityLayer={false}
      >
        <CartesianGrid {...gridProps} />
        <XAxis
          dataKey="label"
          {...axisProps}
          axisLine={false}
          tickMargin={8}
          minTickGap={14}
          interval="preserveStartEnd"
        />
        <YAxis
          {...axisProps}
          axisLine={false}
          width={44}
          tickFormatter={compact}
          domain={[0, 'auto']}
          allowDecimals={false}
        />
        <Tooltip
          {...tooltipProps}
          cursor={{ fill: 'var(--color-hover)', radius: 6 }}
          formatter={(value) => [formatPKR(value), 'Net charges']}
          labelFormatter={(_, payload) => payload?.[0]?.payload?.tooltipLabel ?? ''}
        />
        <Bar
          dataKey="value"
          name="Net charges"
          radius={[4, 4, 0, 0]}
          maxBarSize={44}
          isAnimationActive={!reduceMotion}
          animationDuration={500}
          animationEasing="ease-out"
        >
          {data.map((d, i) => (
            <Cell
              key={d.key}
              fill={i === last ? 'var(--color-chart-highlight)' : 'var(--color-chart-muted)'}
              stroke={i === last ? 'var(--color-carbon)' : 'none'}
              strokeWidth={i === last ? 1 : 0}
            />
          ))}
        </Bar>
      </BarChart>
    </ResponsiveContainer>
  );
}
