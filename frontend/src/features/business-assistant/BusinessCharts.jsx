import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  Pie,
  PieChart,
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
} from '../../lib/chartTheme.js';
import { formatBlockValue } from './format.js';

/**
 * Recharts plots for Flo for Business, in their own lazily loaded chunk. Every number comes
 * from the server-built block (the model only chooses among the block's allowed types).
 * Animations are off: a chart appears with its answer, not after it.
 */
const margin = { top: 4, right: 12, left: 0, bottom: 0 };
const DONUT = ['#153d2b', '#a8be9b', '#5b7a4e', '#c9a96b', '#87937f', '#d9e2cc'];

function compact(format) {
  return (v) => {
    if (format === 'percent') return `${v}%`;
    if (Math.abs(v) >= 1_000_000) return `${Math.round(v / 100_000) / 10}M`;
    if (Math.abs(v) >= 1000) return `${Math.round(v / 100) / 10}k`;
    return v;
  };
}

export default function BusinessChart({ block }) {
  const { chart, data, series, format = 'count' } = block;
  const value = (v) => formatBlockValue(v, format);
  const tooltip = <Tooltip {...tooltipProps} formatter={(v) => value(v)} />;

  if (chart === 'donut') {
    const key = series[0].key;
    return (
      <ResponsiveContainer>
        <PieChart accessibilityLayer={false}>
          <Pie
            data={data}
            dataKey={key}
            nameKey="label"
            innerRadius="58%"
            outerRadius="88%"
            paddingAngle={1}
            isAnimationActive={false}
            stroke="var(--color-surface)"
          >
            {data.map((row, i) => (
              <Cell key={row.label} fill={DONUT[i % DONUT.length]} />
            ))}
          </Pie>
          {tooltip}
          <Legend {...legendProps} layout="vertical" align="right" verticalAlign="middle" />
        </PieChart>
      </ResponsiveContainer>
    );
  }

  if (chart === 'line') {
    return (
      <ResponsiveContainer>
        <LineChart data={data} margin={margin} accessibilityLayer={false}>
          <CartesianGrid {...gridProps} />
          <XAxis dataKey="label" {...axisProps} minTickGap={16} />
          <YAxis {...axisProps} width={48} tickFormatter={compact(format)} domain={[0, 'auto']} />
          {tooltip}
          {series.length > 1 && <Legend {...legendProps} />}
          {series.map((s, i) => (
            <Line
              key={s.key}
              type="monotone"
              dataKey={s.key}
              name={s.label}
              stroke={CHART_SERIES[i % CHART_SERIES.length]}
              strokeWidth={2}
              dot={data.length <= 31 ? { r: 2 } : false}
              isAnimationActive={false}
            />
          ))}
        </LineChart>
      </ResponsiveContainer>
    );
  }

  const horizontal = chart === 'hbar';
  return (
    <ResponsiveContainer>
      <BarChart
        data={data}
        layout={horizontal ? 'vertical' : 'horizontal'}
        margin={margin}
        accessibilityLayer={false}
      >
        <CartesianGrid {...gridProps} vertical={horizontal} horizontal={!horizontal} />
        {horizontal ? (
          <>
            <XAxis
              type="number"
              {...axisProps}
              tickFormatter={compact(format)}
              domain={[0, 'auto']}
            />
            <YAxis type="category" dataKey="label" width={128} {...axisProps} interval={0} />
          </>
        ) : (
          <>
            <XAxis dataKey="label" {...axisProps} minTickGap={8} />
            <YAxis {...axisProps} width={48} tickFormatter={compact(format)} domain={[0, 'auto']} />
          </>
        )}
        {tooltip}
        {series.length > 1 && <Legend {...legendProps} />}
        {series.map((s, i) => (
          <Bar
            key={s.key}
            dataKey={s.key}
            name={s.label}
            fill={CHART_SERIES[i % CHART_SERIES.length]}
            {...barProps}
            isAnimationActive={false}
          />
        ))}
      </BarChart>
    </ResponsiveContainer>
  );
}
