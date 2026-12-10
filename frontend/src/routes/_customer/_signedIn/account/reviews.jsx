import { createFileRoute } from '@tanstack/react-router';
import MyReviewsPage from '../../../../features/reviews/MyReviewsPage.jsx';

export const Route = createFileRoute('/_customer/_signedIn/account/reviews')({
  component: MyReviewsPage,
});
