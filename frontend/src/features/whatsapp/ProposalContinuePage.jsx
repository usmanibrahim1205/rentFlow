import { ArrowLeft } from 'lucide-react';
import { useParams } from '@tanstack/react-router';
import LoadingState from '../../components/feedback/LoadingState.jsx';
import Link from '../../components/ui/Link.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import Notice from '../../components/ui/Notice.jsx';
import { proposalApi } from '../assistant/assistant.api.js';
import { RentalProposalCard } from '../assistant/RentalCards.jsx';
import { useResource } from '../../lib/useResource.js';

/**
 * `/account/requests/:proposalId` — where a rental request Flo prepared (on WhatsApp or
 * the website) is reviewed and submitted. Opening the link changes nothing: the request is
 * only sent when the signed-in owner presses the button, and the server re-checks
 * ownership, the quoted terms, availability and price before using the normal
 * reservation flow. The shop still has to approve the reservation.
 */
export default function ProposalContinuePage() {
  const { proposalId } = useParams({ strict: false });
  const resource = useResource(
    (signal) => proposalApi.get(proposalId, { signal }).then((r) => r.proposal),
    ['ai-proposal', proposalId],
  );

  return (
    <article className="space-y-6">
      <Link
        to="/account/reservations"
        className="inline-flex min-h-8 items-center gap-1.5 text-sm text-muted underline-offset-4 hover:text-ink hover:underline"
      >
        <ArrowLeft aria-hidden="true" className="size-4" />
        My rentals
      </Link>
      <header>
        <h1 className="mt-1 font-display text-[1.75rem] leading-tight font-semibold tracking-tight break-words sm:text-[2.125rem]">
          Review your rental request
        </h1>
        <p className="mt-1 text-sm text-ink-soft">
          Flo prepared this request. Nothing has been submitted yet — check the dates, items and
          total, then submit it yourself. The terms below explain how it is confirmed.
        </p>
      </header>
      {resource.status === 'loading' ? (
        <LoadingState label="Loading request" />
      ) : resource.status === 'error' ? (
        <LoadError error={resource.error} onRetry={resource.reload} what="this request" />
      ) : resource.data ? (
        <RentalProposalCard proposal={resource.data} />
      ) : (
        <Notice tone="info" title="Request not found">
          This request does not exist or belongs to another account.
        </Notice>
      )}
    </article>
  );
}
