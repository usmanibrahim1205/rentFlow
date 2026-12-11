import { createFileRoute } from '@tanstack/react-router';
import VendorReviewsPage from '../../../features/reviews/VendorReviewsPage.jsx';

export const Route = createFileRoute('/vendor/_staff/reviews')({
  component: VendorReviewsPage,
});
