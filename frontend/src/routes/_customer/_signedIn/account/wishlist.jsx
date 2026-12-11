import { createFileRoute } from '@tanstack/react-router';
import WishlistPage from '../../../../features/browsing/WishlistPage.jsx';

export const Route = createFileRoute('/_customer/_signedIn/account/wishlist')({
  component: WishlistPage,
});
