import { ApiError } from '../../../../utils/ApiError.js';
import { ExtensionRequest } from '../../../operations/extensionRequest.model.js';
import { requestQuoteView } from '../../../operations/extensionRequest.service.js';
import { pkt } from '../../common.js';
import {
  blocked,
  fingerprint,
  needs,
  rentalByReference,
  reservationLink,
  statusLabel,
  text,
} from '../common.js';

/**
 * Extension request decisions — executed by the EXISTING `extensionRequests.approve` /
 * `reject`. Approval re-quotes inside its transaction: unchanged terms are applied, changed
 * terms become revised terms the CUSTOMER must accept (never applied silently). Vendors cannot
 * type their own extension price in RentFlow, so Flo offers no custom pricing.
 */

const hours = (h) => {
  const d = Math.floor(h / 24);
  const r = h % 24;
  return [d ? `${d} day${d === 1 ? '' : 's'}` : '', r ? `${r} hour${r === 1 ? '' : 's'}` : '']
    .filter(Boolean)
    .join(' ');
};

async function loadOpen(reference, wanted) {
  const doc = await rentalByReference(reference);
  if (!doc)
    return needs(
      'reference',
      `No rental has the reference "${text(reference, 20)}". Ask the vendor to check it.`,
    );
  const requests = await ExtensionRequest.find({ reservation: doc._id })
    .sort({ createdAt: -1 })
    .lean();
  const request = requests.find((r) => wanted.includes(r.status));
  if (!request) {
    const awaiting = requests.find((r) => r.status === 'awaiting_customer');
    return blocked(
      'NO_PENDING_EXTENSION',
      awaiting && wanted.length === 1
        ? `The extension request on ${doc.reference} was already approved with revised terms and is waiting for the customer.`
        : `${doc.reference} has no extension request waiting for a decision.`,
    );
  }
  return { doc, request };
}

const extState = async (requestId, services) => {
  const request = await ExtensionRequest.findById(requestId).lean();
  if (!request) return 'gone';
  let fresh = null;
  let conflicts = 0;
  if (['pending', 'awaiting_customer'].includes(request.status)) {
    try {
      const view = await services.extensionRequests.review(requestId);
      fresh = view.fresh?.quoteVersion ?? null;
      conflicts = view.conflicts.length + (view.inapplicable ? 1 : 0);
    } catch {
      fresh = 'error';
    }
  }
  return fingerprint({ status: request.status, updated: request.updatedAt, fresh, conflicts });
};

function extensionPreview(doc, request, view) {
  const q = requestQuoteView(request.quote);
  return {
    facts: [
      { label: 'Rental', value: doc.reference },
      { label: 'Customer', value: text(doc.customerSnapshot?.fullName, 80) },
      { label: 'Current return', value: pkt(q.fromEndAt) },
      { label: 'Requested return', value: pkt(request.requestedEndAt) },
      { label: 'Extra time', value: hours(q.additionalHours) },
      { label: 'Rental status', value: statusLabel(doc.status) },
    ],
    changes: [
      { label: 'Return time', current: pkt(q.fromEndAt), proposed: pkt(request.requestedEndAt) },
    ],
    items: {
      title: 'Extension charges (as requested)',
      rows: q.lines.map((l) => ({
        label: `${l.quantity} × ${text(l.equipment.name, 80)}`,
        amount: l.charge,
      })),
    },
    money: [
      { label: 'Extension charge requested', amount: q.totalCharge },
      ...(view?.fresh && view.fresh.totalCharge !== q.totalCharge
        ? [
            {
              label: 'Extension charge at current prices',
              amount: view.fresh.totalCharge,
              strong: true,
            },
          ]
        : []),
      ...(q.lateFees?.total ? [{ label: 'Late fees', amount: q.lateFees.total }] : []),
      {
        label: 'Refundable deposit change',
        amount: 0,
        hint: 'Extensions never change the deposit',
      },
    ],
    ...(request.note ? { notes: [{ label: 'Customer note', body: text(request.note, 300) }] } : {}),
    links: [reservationLink(doc)],
  };
}

export const approveExtension = {
  kind: 'approve_extension',
  label: 'Approve extension request',
  confirmLabel: 'Approve extension',
  async prepare({ reference }, ctx) {
    const loaded = await loadOpen(reference, ['pending']);
    if (!loaded.doc) return loaded;
    const { doc, request } = loaded;
    const view = await ctx.services.extensionRequests.review(String(request._id), ctx.now);
    if (view.inapplicable) return blocked('EXTENSION_NOT_APPLICABLE', text(view.inapplicable, 300));
    if (view.conflicts.length)
      return blocked(
        'EXTENSION_CONFLICT',
        `Another booking needs this equipment during the requested time, so the extension of ${doc.reference} cannot be approved. Reject it or offer a shorter extension manually.`,
        {
          conflicts: view.conflicts.map((c) => ({
            label: c.reference,
            detail: `starts ${pkt(c.startAt)}`,
          })),
        },
      );
    const preview = extensionPreview(doc, request, view);
    return {
      ready: {
        subject: `extension:${request._id}`,
        target: {
          type: 'extension_request',
          id: String(request._id),
          reference: doc.reference,
          label: `Extension of ${doc.reference}`,
        },
        params: { requestId: String(request._id) },
        preview: {
          ...preview,
          title: `Approve the extension of ${doc.reference}`,
          facts: [...preview.facts, { label: 'Availability', value: 'No conflicting booking' }],
          warnings: view.termsChanged
            ? [
                `Prices changed since the customer asked. Approving sends revised terms (Rs ${view.fresh.totalCharge.toLocaleString('en-US')}) to the customer; the return time changes only after they accept.`,
              ]
            : [],
          effects: view.termsChanged
            ? [
                'The customer receives the revised terms to accept or decline.',
                'Nothing is charged and the return time stays the same until they accept.',
              ]
            : [
                'The new return time applies now and the extension charge is posted to the rental.',
                'The customer receives the usual extension confirmation.',
              ],
        },
        baseline: await extState(String(request._id), ctx.services),
      },
    };
  },
  state: (proposal, ctx) => extState(proposal.params.requestId, ctx.services),
  async execute(proposal, ctx) {
    const r = await ctx.services.extensionRequests.approve(proposal.params.requestId, ctx.user);
    if (r.outcome === 'expired') throw new ApiError(409, 'REQUEST_EXPIRED', r.reason);
    return r.outcome === 'revised'
      ? {
          message: `Revised terms (Rs ${r.quote.totalDue.toLocaleString('en-US')}) were sent to the customer for ${r.reservation.reference}. The return time changes only when they accept.`,
          outcome: 'revised',
          links: [reservationLink(r.reservation)],
        }
      : {
          message: `The extension of ${r.reservation.reference} is approved. New return time: ${pkt(r.reservation.endAt)}.`,
          outcome: 'applied',
          links: [reservationLink(r.reservation)],
        };
  },
  async recover(proposal, ctx) {
    const request = await ExtensionRequest.findById(proposal.params.requestId).lean();
    if (!request) return null;
    if (request.status === 'pending') return { applied: false };
    if (
      ['approved', 'awaiting_customer'].includes(request.status) &&
      String(request.decidedBy) === String(ctx.user._id) &&
      request.decidedAt >= proposal.claimedAt
    )
      return {
        applied: true,
        result: {
          message:
            request.status === 'approved'
              ? 'The extension is approved.'
              : 'Revised terms were sent to the customer.',
          outcome: request.status === 'approved' ? 'applied' : 'revised',
        },
      };
    return null;
  },
};

export const rejectExtension = {
  kind: 'reject_extension',
  label: 'Reject extension request',
  confirmLabel: 'Reject extension',
  tone: 'danger',
  async prepare({ reference, reason }, ctx) {
    const clean = text(reason, 500);
    if (clean.length < 3)
      return needs('reason', 'Rejecting an extension needs a reason the customer will see.');
    const loaded = await loadOpen(reference, ['pending', 'awaiting_customer']);
    if (!loaded.doc) return loaded;
    const { doc, request } = loaded;
    const preview = extensionPreview(doc, request, null);
    return {
      ready: {
        subject: `extension:${request._id}`,
        target: {
          type: 'extension_request',
          id: String(request._id),
          reference: doc.reference,
          label: `Extension of ${doc.reference}`,
        },
        params: { requestId: String(request._id), reason: clean },
        preview: {
          ...preview,
          title: `Reject the extension of ${doc.reference}`,
          notes: [...(preview.notes ?? []), { label: 'Reason shown to the customer', body: clean }],
          effects: [
            'The request is rejected; the return time stays as it is.',
            'The customer is notified with this reason.',
          ],
        },
        baseline: await extState(String(request._id), ctx.services),
      },
    };
  },
  state: (proposal, ctx) => extState(proposal.params.requestId, ctx.services),
  async execute(proposal, ctx) {
    const { request } = await ctx.services.extensionRequests.reject(
      proposal.params.requestId,
      ctx.user,
      { reason: proposal.params.reason },
    );
    return {
      message: `The extension request is rejected (${text(request.reason, 120)}). The customer is notified.`,
    };
  },
  async recover(proposal, ctx) {
    const request = await ExtensionRequest.findById(proposal.params.requestId).lean();
    if (!request) return null;
    if (['pending', 'awaiting_customer'].includes(request.status)) return { applied: false };
    if (request.status === 'rejected' && String(request.decidedBy) === String(ctx.user._id))
      return { applied: true, result: { message: 'The extension request is rejected.' } };
    return null;
  },
};
