import { z } from 'zod';
import { link, VENDOR_ROUTES } from '../blocks.js';
import { briefingFacts, briefingRecommendations, briefingView } from '../intelligence/briefing.js';
import { INSIGHT_PERIODS, inventoryFacts, inventoryView } from '../intelligence/inventory.js';
import { BusinessInsight } from '../intelligence/models.js';
import { karachiToday } from '../periods.js';

/**
 * Batch AI-4 — read-only Flo for Business access to the daily briefing and the inventory
 * insights. They return the CACHED dashboard result when one exists (no second model call),
 * otherwise the deterministic facts computed now. Nothing is generated, cached or changed.
 */

const TONE = { high: 'negative', medium: 'warning', low: 'neutral' };

export const intelligenceTools = [
  {
    name: 'dailyBriefing',
    domain: 'operations',
    description:
      'Today\'s business briefing (Asia/Karachi day): pickups and returns today, rentals to prepare, pending rental and extension requests, overdue rentals, outstanding balances, upcoming stock shortages (7 days), bookings holding units in maintenance, and prioritised recommendations. Use for "brief me", "what should I focus on today" or details behind the dashboard briefing.',
    parameters: { type: 'object', properties: {} },
    schema: z.strictObject({}),
    async run(_args, ctx) {
      const cached = await BusinessInsight.findOne({
        kind: 'briefing',
        key: karachiToday(ctx.now),
      }).lean();
      let view = cached?.facts ? briefingView(cached, ctx.now) : null;
      if (!view) {
        const facts = await briefingFacts(ctx.now);
        view = briefingView({ facts, generatedAt: ctx.now, source: 'fallback' }, ctx.now);
      }
      const f = view.facts;
      ctx.remember({ topic: 'daily briefing' });
      ctx.blocks.add({
        type: 'summary',
        title: `Daily briefing · ${f.day}`,
        sections: view.recommendations.slice(0, 8).map((r) => ({
          key: r.key,
          label: r.title,
          count: r.count,
          tone: TONE[r.priority] ?? 'neutral',
          items: [{ label: r.reason ?? r.detail, detail: '' }],
          ...(r.link && { link: link('Open', r.link) }),
        })),
      });
      return {
        ok: true,
        data: {
          day: f.day,
          generatedAt: view.generatedAt,
          counts: f.counts,
          money: f.money,
          pickups: f.pickups.map(({ reference, time, equipment }) => ({
            reference,
            time,
            equipment,
          })),
          returns: f.returns.map(({ reference, time, equipment }) => ({
            reference,
            time,
            equipment,
          })),
          preparation: f.preparation.map(({ reference, time, progress }) => ({
            reference,
            time,
            progress,
          })),
          shortages: f.shortages,
          maintenanceConflicts: f.maintenanceConflicts.map(({ reference, pickup, units }) => ({
            reference,
            pickup,
            units,
          })),
          recommendations: briefingRecommendations(f).map(({ key, priority, title, detail }) => ({
            key,
            priority,
            title,
            detail,
          })),
          note: 'Outstanding balances exclude refundable deposits.',
        },
      };
    },
  },
  {
    name: 'inventoryInsights',
    domain: 'inventory',
    description:
      'Inventory intelligence for a period: equipment ranked by rental revenue and utilization, frequently rented, underutilized and idle items (only where enough history exists), items with insufficient history, current unit status, upcoming shortages (14 days), maintenance conflicts and evidence-based recommendations (expansion, review, promotion). No forecasts.',
    parameters: {
      type: 'object',
      properties: { period: { type: 'string', enum: [...INSIGHT_PERIODS] } },
    },
    schema: z.strictObject({ period: z.enum(INSIGHT_PERIODS).default('last_30_days') }),
    async run(args, ctx) {
      const day = karachiToday(ctx.now);
      const cached = await BusinessInsight.findOne({
        kind: 'inventory',
        key: `${args.period}:${day}`,
      }).lean();
      const view = inventoryView(
        cached?.facts
          ? cached
          : {
              facts: await inventoryFacts(args.period, ctx.now),
              generatedAt: ctx.now,
              source: 'fallback',
            },
      );
      ctx.remember({ topic: 'inventory insights', filters: { period: args.period } });
      ctx.blocks.add({
        type: 'table',
        title: `Equipment performance · ${view.period.label}`,
        period: view.period,
        columns: [
          { key: 'rank', label: '#', format: 'count', align: 'end' },
          { key: 'name', label: 'Equipment' },
          { key: 'revenue', label: 'Rental revenue', format: 'pkr', align: 'end' },
          { key: 'utilization', label: 'Utilization', format: 'percent', align: 'end' },
          { key: 'checkouts', label: 'Checkouts', format: 'count', align: 'end' },
          { key: 'status', label: 'Now' },
        ],
        rows: view.rows.slice(0, 15).map((r) => ({
          cells: {
            rank: r.rank,
            name: r.name,
            revenue: r.history.revenue,
            utilization: r.history.utilizationPercent,
            checkouts: r.history.checkouts,
            status: `${r.current.inService} in service${r.current.inMaintenance ? `, ${r.current.inMaintenance} in maintenance` : ''}`,
          },
          link: link(`Open ${r.name}`, r.link),
        })),
        note: view.definitions.insufficientHistory,
        links: [link('Inventory', VENDOR_ROUTES.inventory())],
      });
      return {
        ok: true,
        data: {
          period: view.period,
          fleet: view.fleet,
          items: view.rows.slice(0, 20).map((r) => ({
            name: r.name,
            rank: r.rank,
            history: r.history,
            current: r.current,
            upcoming: r.upcoming,
            labels: r.labels,
          })),
          recommendations: view.recommendations.map(({ kind, name, title, evidence }) => ({
            kind,
            name,
            title,
            evidence,
          })),
          maintenanceConflicts: view.maintenanceConflicts,
          definitions: view.definitions,
          limitation: view.limitation,
        },
      };
    },
  },
];
