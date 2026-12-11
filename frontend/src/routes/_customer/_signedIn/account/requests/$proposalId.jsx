import { createFileRoute } from '@tanstack/react-router';
import ProposalContinuePage from '../../../../../features/whatsapp/ProposalContinuePage.jsx';

export const Route = createFileRoute('/_customer/_signedIn/account/requests/$proposalId')({
  component: ProposalContinuePage,
});
