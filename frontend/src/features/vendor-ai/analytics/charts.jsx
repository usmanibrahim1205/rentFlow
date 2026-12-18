import { useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  axisProps,
  barProps,
  CHART_SERIES,
  gridProps,
  legendProps,
  tooltipProps,
} from '../../../lib/chartTheme.js';
import { formatPKR } from '../../../lib/format.js';
import { dateLabel } from './format.js';

/**
 * The Recharts plots of the Analytics area, in their own lazily loaded chunk
 * (Phase 9F): Recharts and its d3/redux dependencies are ~390 kB of the old
 * Analytics chunk, and the default Overview and the Maintenance section draw no
 * chart. Each plot still sits inside a ChartFigure with its data table.
 */
const [S1, S2, , S4] = CHART_SERIES;
const chartMargin = { top: 4, right: 8, left: 0, bottom: 0 };
const compact = (v) => (v >= 1000 ? `${Math.round(v / 100) / 10}k` : v);
const compactLegend = {
  ...legendProps,
  wrapperStyle: { ...legendProps.wrapperStyle, fontSize: 11 },
};

export function FinancialTrendChart({ data }) {
  const [narrow, setNarrow] = useState(false);
  return (
    <ResponsiveContainer onResize={(width) => setNarrow(width < 360)}>
      <BarChart data={data} margin={chartMargin} accessibilityLayer={false}>
        <CartesianGrid {...gridProps} />
        <XAxis
          dataKey="date"
          {...axisProps}
          tickFormatter={(d) => dateLabel(d)}
          minTickGap={narrow ? 20 : 12}
        />
        <YAxis
          {...axisProps}
          width={narrow ? 36 : 44}
          tickFormatter={compact}
          domain={[0, 'auto']}
        />
        <Tooltip
          {...tooltipProps}
          formatter={(value) => formatPKR(value)}
          labelFormatter={(d) => dateLabel(d, true)}
        />
        <Legend {...(narrow ? compactLegend : legendProps)} />
        <Bar
          dataKey="chargesAssessed"
          name="Charges assessed (PKR)"
          fill={S1}
          {...barProps}
          isAnimationActive={false}
        />
        <Bar
          dataKey="cashCollected"
          name="Cash collected (PKR)"
          fill={S2}
          {...barProps}
          isAnimationActive={false}
        />
      </BarChart>
    </ResponsiveContainer>
  );
}

export function ReservationsTrendChart({ data }) {
  return (
    <ResponsiveContainer>
      <LineChart data={data} margin={chartMargin} accessibilityLayer={false}>
        <CartesianGrid {...gridProps} />
        <XAxis dataKey="date" {...axisProps} tickFormatter={(d) => dateLabel(d)} minTickGap={12} />
        <YAxis {...axisProps} width={32} allowDecimals={false} domain={[0, 'auto']} />
        <Tooltip
          {...tooltipProps}
          cursor={{ stroke: 'var(--color-line-strong)' }}
          labelFormatter={(d) => dateLabel(d, true)}
        />
        <Line
          type="monotone"
          dataKey="created"
          name="Reservations created"
          stroke={S1}
          strokeWidth={2}
          dot={{ r: 2 }}
          isAnimationActive={false}
        />
      </LineChart>
    </ResponsiveContainer>
  );
}

export function UtilizationChart({ data }) {
  const [narrow, setNarrow] = useState(false);
  return (
    <ResponsiveContainer onResize={(width) => setNarrow(width < 360)}>
      <BarChart data={data} layout="vertical" margin={chartMargin} accessibilityLayer={false}>
        <CartesianGrid {...gridProps} vertical horizontal={false} />
        <XAxis
          type="number"
          domain={[0, 100]}
          ticks={narrow ? [0, 25, 50, 75, 100] : undefined}
          unit="%"
          {...axisProps}
        />
        <YAxis
          type="category"
          dataKey="name"
          width={narrow ? 80 : 96}
          tickFormatter={
            narrow ? (name) => (name.length > 11 ? `${name.slice(0, 10)}…` : name) : undefined
          }
          {...axisProps}
        />
        <Tooltip {...tooltipProps} formatter={(x) => (x === null ? '—' : `${x}%`)} />
        <Legend {...(narrow ? compactLegend : legendProps)} />
        <Bar
          dataKey="utilization"
          name="Utilization"
          fill={S1}
          {...barProps}
          isAnimationActive={false}
        />
        <Bar
          dataKey="scheduled"
          name="Scheduled future occupancy"
          fill={S4}
          {...barProps}
          isAnimationActive={false}
        />
      </BarChart>
    </ResponsiveContainer>
  );
}
