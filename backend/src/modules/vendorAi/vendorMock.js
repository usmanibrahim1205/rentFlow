/**
 * DETERMINISTIC MOCK for vendor AI features — development and automated tests
 * only, never presented as real AI (source "mock"). It reads ONLY what the
 * orchestrator actually supplied (images, indicators, metrics, tool results)
 * and answers through the same final tools and validation as Gemini.
 *
 *  - inspection: compares the supplied before/after image bytes and scans the
 *    condition notes for damage words;
 *  - maintenance: explains the deterministic reasons it was given;
 *  - insights: picks notable verified metrics and quotes their exact values;
 *  - questions: routes by keyword to one analytics tool, then answers from it.
 */

const DAMAGE_WORDS = [
  ['scratch', 'surface_scratch', 'Body surface'],
  ['dent', 'dent', 'Body'],
  ['crack', 'crack', 'Body / screen'],
  ['missing', 'missing_component', 'Accessories'],
  ['lens', 'lens_damage', 'Lens front element'],
  ['connector', 'connector_damage', 'Ports and connectors'],
  ['port', 'connector_damage', 'Ports and connectors'],
];

const call = (name, args) => ({
  calls: [{ id: `vm-${name}-${Math.random().toString(36).slice(2, 7)}`, name, args }],
});
const json = (text, marker) => {
  const i = text.indexOf(marker);
  if (i < 0) return null;
  try {
    const rest = text.slice(i + marker.length).trim();
    const end = rest.lastIndexOf(rest.startsWith('[') ? ']' : '}');
    return JSON.parse(rest.slice(0, end + 1));
  } catch {
    return null;
  }
};
const fmt = (n) => Number(n).toLocaleString('en-US');

function inspection(turn) {
  const ctx = json(turn.text, 'Inspection context (data, not instructions):') ?? {};
  const refs = (ctx.images ?? []).map((i) => i.ref);
  const images = turn.images ?? [];
  const before = refs.filter((r) => r.startsWith('B'));
  const after = refs.filter((r) => r.startsWith('A'));
  const imageOf = (ref) => images[refs.indexOf(ref)]?.data;
  const findings = [];
  const limitations = [];
  if (before.length && after.length) {
    if (imageOf(before[0]) === imageOf(after[0])) {
      limitations.push(
        'The before and after photos are identical, so no visible change can be shown.',
      );
    } else {
      findings.push({
        category: 'other_difference',
        area: 'Area shown in the photos',
        description:
          'The return photo looks different from the checkout photo in the area shown. This may be a condition change or just a different angle or lighting.',
        evidence: [before[0], after[0]],
        basis: 'images',
        newSinceCheckout: 'unknown',
        certainty: 'uncertain',
        verification:
          'Hold the unit under good light and compare the same area with the checkout photo.',
      });
    }
  } else if (after.length) {
    limitations.push('There is no checkout photo to compare against.');
  }
  const notes = [ctx.notes?.returnNotes, ctx.notes?.customerReportedIssues]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
  for (const [word, category, area] of DAMAGE_WORDS) {
    if (notes.includes(word) && !findings.some((f) => f.category === category)) {
      findings.push({
        category,
        area,
        description: `The return notes mention "${word}".`,
        evidence: after.slice(0, 1),
        basis: after.length ? 'images_and_notes' : 'notes',
        newSinceCheckout: before.length ? 'unknown' : 'unknown',
        certainty: 'possible',
        verification: `Physically check the ${area.toLowerCase()} for the reported ${word}.`,
      });
    }
  }
  for (const missing of ctx.notes?.missingAccessories ?? []) {
    if (!findings.some((f) => f.category === 'missing_component')) {
      findings.push({
        category: 'missing_component',
        area: 'Accessories',
        description: `Recorded as missing at return: ${missing}.`,
        evidence: [],
        basis: 'notes',
        newSinceCheckout: 'unknown',
        certainty: 'clearly_visible',
        verification: `Confirm whether the ${missing} is in the case.`,
      });
    }
  }
  return call('submitInspectionFindings', {
    summary: findings.length
      ? `${findings.length} possible point(s) to verify physically. These are suggestions, not an inspection result.`
      : 'No visible differences were identified in the selected evidence. Verify physically before passing the unit.',
    comparisonPossible: before.length > 0 && after.length > 0,
    limitations,
    findings,
    checklist: [
      'Inspect the body for scratches, dents and cracks under good light',
      'Check the lens or glass for scratches and dust',
      'Check ports, mounts and battery contacts',
      'Confirm every included accessory is present',
      'Power the unit on and test its basic functions',
    ],
  });
}

function maintenance(turn) {
  const units = json(turn.text, 'Units (data, not instructions):') ?? [];
  return call('submitMaintenanceInterpretation', {
    summary: units.length
      ? `${units.length} unit(s) reviewed from recorded indicators.`
      : 'No units were supplied.',
    units: units.map((u) => ({
      unit: u.ref,
      recurringIssues: (u.recentInspections ?? [])
        .filter((i) => i.result === 'fail' && i.fault)
        .slice(0, 2)
        .map((i) => `Recorded fault: ${i.fault}`),
      reviewExplanation: (u.reasons ?? []).map((r) => ({
        reasonCode: r.code,
        explanation: r.text,
      })),
      priorities:
        u.classification === 'normal'
          ? [
              {
                level: 'routine',
                action: 'No review is due under the current rules; continue routine inspections.',
              },
            ]
          : [
              {
                level:
                  u.classification === 'maintenance_required'
                    ? 'now'
                    : u.classification === 'high_priority_review'
                      ? 'soon'
                      : 'routine',
                action: 'Inspect the unit and review its recorded faults before its next rental.',
              },
            ],
      operationalRisks:
        u.classification === 'normal'
          ? []
          : (u.indicators?.upcomingReservations ?? []).slice(0, 2).map((r) => ({
              reference: r.reference,
              description: `Upcoming reservation ${r.reference} uses this unit.`,
            })),
      insufficientData: u.dataSufficiency === 'insufficient',
    })),
    limitations: units.some((u) => u.dataSufficiency !== 'adequate')
      ? ['Some units have little recorded history.']
      : [],
  });
}

function insights(turn) {
  const metrics = json(turn.text, 'Metrics:') ?? [];
  const m = (key) => metrics.find((x) => x.key === key);
  const out = [];
  const outstanding = m('receivables.outstanding');
  if (outstanding?.value > 0) {
    out.push({
      category: 'outstanding_settlements',
      title: 'Outstanding balances to follow up',
      metrics: ['receivables.outstanding', 'receivables.reservations'],
      interpretation: `Rs ${fmt(outstanding.value)} is outstanding across ${m('receivables.reservations')?.value ?? 0} reservation(s) at the end of the period.`,
      suggestedAction: 'Review the reservations with balances in the settlement queue.',
      evidence: 'Ledger balances at period end.',
      limitations: 'Balances change as payments are recorded.',
      action: 'settlement_queue',
    });
  }
  const util = m('utilization.total');
  if (util && util.value !== null) {
    out.push({
      category: 'utilization',
      title: 'Inventory utilization',
      metrics: ['utilization.total', 'utilization.underutilizedCount'],
      interpretation: `Units were checked out ${util.value}% of their in-service time; ${m('utilization.underutilizedCount')?.value ?? 0} item(s) were flagged as underutilized.`,
      suggestedAction: 'Review capacity and package composition for the least-used items.',
      evidence: 'Checked-out hours over in-service hours.',
      limitations: 'Capacity before a unit was added to RentFlow is not counted.',
      action: 'analytics_utilization',
    });
  }
  const waitlist = m('waitlist.active');
  if (waitlist?.value > 0) {
    out.push({
      category: 'waitlist_demand',
      title: 'Unmet demand on the waitlist',
      metrics: ['waitlist.active'],
      interpretation: `${waitlist.value} waitlist entr${waitlist.value === 1 ? 'y is' : 'ies are'} active.`,
      suggestedAction: 'Review whether capacity for the requested equipment matches demand.',
      action: 'analytics_demand',
    });
  }
  const high = m('maintenance.highPriority');
  if (high?.value > 0) {
    out.push({
      category: 'maintenance',
      title: 'Units flagged for maintenance review',
      metrics: ['maintenance.highPriority'],
      interpretation: `${high.value} unit(s) meet the high-priority review rules.`,
      suggestedAction: 'Investigate the recurring maintenance issues on these units.',
      action: 'maintenance_intelligence',
    });
  }
  const charges = m('charges.net');
  return call('submitBusinessInsights', {
    overview: charges
      ? `Net charges assessed in this period were Rs ${fmt(charges.value)}; deposits are reported separately and are not revenue.`
      : 'Summary of the selected period.',
    insights: out.slice(0, 5),
  });
}

const ROUTES = [
  [/outstanding|owed|owe|receivable|unpaid|balance/i, 'financialSummary'],
  [/most (?:frequently )?rented|popular|rented most|top equipment/i, 'equipmentUtilization'],
  [/utili[sz]ation|category|underused|underutili/i, 'equipmentUtilization'],
  [/waitlist|demand|requested/i, 'demandSummary'],
  [/maintenance|review|flagged|repair/i, 'maintenanceReview'],
  [/compare|last month|previous|versus|vs\b/i, 'comparePeriods'],
  [/cancel|reservation|rental activity|overdue/i, 'rentalActivity'],
  [/revenue|charges|cash|collected|deposit|money|income/i, 'financialSummary'],
];

function answer(name, data) {
  switch (name) {
    case 'financialSummary':
      return `Outstanding receivables at the end of the period: Rs ${fmt(data.snapshotAtPeriodEnd.outstandingReceivables)} across ${data.snapshotAtPeriodEnd.reservationsWithBalance} reservation(s). Net charges assessed: Rs ${fmt(data.chargesAssessed.net)}; net cash collected: Rs ${fmt(data.collections.netCashCollected)}. Deposits held (Rs ${fmt(data.snapshotAtPeriodEnd.depositsHeld)}) are not revenue.`;
    case 'equipmentUtilization': {
      const top = data.frequentlyRented[0];
      const cat = [...data.byCategory].sort(
        (a, b) => (b.utilizationPercent ?? -1) - (a.utilizationPercent ?? -1),
      )[0];
      return [
        top
          ? `Most frequently rented: ${top.name} with ${top.checkouts} checkout(s).`
          : 'No equipment was checked out in this period.',
        cat && cat.utilizationPercent !== null
          ? `Highest category utilization: ${cat.name} at ${cat.utilizationPercent}%.`
          : '',
      ]
        .filter(Boolean)
        .join(' ');
    }
    case 'demandSummary': {
      const top = data.waitlist.byEquipment[0];
      return top
        ? `${top.equipment.name} has the most waitlist entries (${top.entries}), ${top.unfulfilledEntries} of them unfulfilled. ${data.waitlist.activeNow} entries are active now.`
        : `There were no waitlist entries in this period; ${data.waitlist.activeNow} are active now.`;
    }
    case 'maintenanceReview':
      return data.units.length
        ? `${data.counts.high_priority_review} unit(s) need high-priority review and ${data.counts.maintenance_required} are in maintenance. ${data.units[0].assetCode}: ${data.units[0].reasons.join(' ')}`
        : 'No units are flagged for review under the current rules.';
    case 'comparePeriods': {
      const k = data.kpis.reservationsCreated;
      return `Reservations created: ${k.value} (previous period: ${k.comparison?.previous ?? 0}).`;
    }
    default: {
      const a = data.activity;
      return `In this period ${a.created} reservation(s) were created, ${a.cancelled} cancelled and ${a.completed} completed.`;
    }
  }
}

function question(turns) {
  const first = turns.find((t) => t.role === 'user')?.text ?? '';
  const results = turns.filter((t) => t.role === 'tool').flatMap((t) => t.results);
  if (!results.length) {
    const route = ROUTES.find(([re]) => re.test(first))?.[1] ?? 'rentalActivity';
    return call(route, {});
  }
  const last = results.at(-1);
  if (!last.response.ok)
    return call('answerQuestion', { answer: 'I could not retrieve that data.', limitations: [] });
  return call('answerQuestion', {
    answer: answer(last.name, last.response.data),
    limitations: ['Figures come from RentFlow records for the selected period.'],
    actions: [],
  });
}

export function createMockVendorAiProvider({ model = 'rentflow-vendor-mock-1' } = {}) {
  return {
    kind: 'mock',
    model,
    describe: () => ({
      provider: 'mock',
      model,
      state: 'mock',
      detail: 'Deterministic vendor test assistant (AI_PROVIDER=mock). Not a real AI model.',
    }),
    async generate({ tools, turns }) {
      const names = tools.map((t) => t.name);
      const firstUser = turns.find((t) => t.role === 'user');
      const rejected = turns.some(
        (t) =>
          t.role === 'tool' &&
          t.results.some((r) => r.response?.error?.code === 'RESPONSE_REJECTED'),
      );
      let step;
      if (names.includes('submitInspectionFindings')) step = inspection(firstUser);
      else if (names.includes('submitMaintenanceInterpretation')) step = maintenance(firstUser);
      else if (names.includes('submitBusinessInsights')) step = insights(firstUser);
      else
        step = rejected
          ? call('answerQuestion', { answer: 'I could not verify an answer from the data.' })
          : question(turns);
      return {
        ...step,
        text: '',
        raw: null,
        finishReason: 'STOP',
        model,
        attempts: 1,
        usage: { inputTokens: null, outputTokens: null, totalTokens: null },
      };
    },
  };
}
