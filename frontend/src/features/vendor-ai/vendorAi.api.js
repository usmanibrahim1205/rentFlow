import { api } from '../../lib/api/client.js';

const AI_TIMEOUT = { timeoutMs: 120_000 };

/** Vendor AI and analytics (`/api/v1/vendor/...`). AI calls are explicit and slow-tolerant. */
export const vendorAiApi = {
  status: (options) => api.get('/vendor/ai/vendor-status', options),

  // Inspection assistance (per reservation unit)
  analyses: (reservationId, unitId, options) =>
    api.get(`/vendor/reservations/${reservationId}/units/${unitId}/ai-analyses`, options),
  analyse: (reservationId, unitId, body, idempotencyKey) =>
    api.post(`/vendor/reservations/${reservationId}/units/${unitId}/ai-analyses`, body, {
      ...AI_TIMEOUT,
      headers: { 'Idempotency-Key': idempotencyKey },
    }),
  review: (analysisId, body) =>
    api.post(`/vendor/ai/inspection-analyses/${analysisId}/review`, body),

  // Maintenance intelligence
  intelligence: (query, options) =>
    api.get('/vendor/maintenance/intelligence', { ...options, query }),
  unitIntelligence: (unitId, options) =>
    api.get(`/vendor/maintenance/intelligence/${unitId}`, options),
  analyseUnit: (unitId) =>
    api.post(`/vendor/maintenance/intelligence/${unitId}/analyse`, {}, AI_TIMEOUT),
  thresholds: (options) => api.get('/vendor/maintenance/intelligence/settings', options),
  saveThresholds: (body) => api.put('/vendor/maintenance/intelligence/settings', body),

  // Deterministic analytics
  overview: (query, options) => api.get('/vendor/analytics/overview', { ...options, query }),

  // AI interpretation of analytics
  insights: (options) => api.get('/vendor/analytics/insights', options),
  generateInsights: (body) => api.post('/vendor/analytics/insights', body, AI_TIMEOUT),
  ask: (body) => api.post('/vendor/analytics/questions', body, AI_TIMEOUT),
};

export const CLASSIFICATION_LABELS = {
  maintenance_required: 'Maintenance already required',
  high_priority_review: 'High-priority review',
  review_recommended: 'Review recommended',
  normal: 'Normal',
};
export const CLASSIFICATION_TONES = {
  maintenance_required: 'negative',
  high_priority_review: 'negative',
  review_recommended: 'warning',
  normal: 'neutral',
};
export const FINDING_LABELS = {
  surface_scratch: 'Surface scratch',
  dent: 'Dent',
  crack: 'Crack',
  missing_component: 'Missing component',
  lens_damage: 'Possible lens damage',
  connector_damage: 'Connector damage',
  other_difference: 'Other visible difference',
};
export const CERTAINTY_LABELS = {
  clearly_visible: 'Clearly visible',
  possible: 'Possible',
  uncertain: 'Uncertain',
};

/** Accepted / edited findings → a DRAFT for the normal inspection form (never submitted automatically). */
export function inspectionDraft(analysis) {
  const kept = analysis.findings.filter((f) => ['accepted', 'edited'].includes(f.review.decision));
  const text = (f) => {
    const category = f.review.category ?? f.original.category;
    const area = f.review.area ?? f.original.area;
    const description = f.review.description ?? f.original.description;
    return `${FINDING_LABELS[category] ?? category}${area ? ` (${area})` : ''}: ${description}`;
  };
  return {
    damageDescription: kept.map(text).join('\n').slice(0, 2000),
    notes: kept
      .map((f) => f.review.note)
      .filter(Boolean)
      .join('\n')
      .slice(0, 2000),
    checklist: analysis.checklist
      .slice(0, 30)
      .map((item) => ({ item: item.slice(0, 120), passed: false, note: '' })),
  };
}
