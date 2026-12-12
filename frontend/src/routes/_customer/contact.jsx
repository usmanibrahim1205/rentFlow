import { createFileRoute } from '@tanstack/react-router';
import ContactPage from '../../features/contact/ContactPage.jsx';

export const Route = createFileRoute('/_customer/contact')({
  component: ContactPage,
});
