import { createFileRoute } from '@tanstack/react-router';
import AccountLayout from '../../../features/account/AccountLayout.jsx';

export const Route = createFileRoute('/_customer/_signedIn/account')({
  component: AccountLayout,
});
