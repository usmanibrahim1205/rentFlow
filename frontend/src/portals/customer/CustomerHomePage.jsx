import PlaceholderNotice from '../../components/layout/PlaceholderNotice.jsx';

export default function CustomerHomePage() {
  return (
    <section className="py-16">
      <p className="text-sm font-medium text-accent">Customer portal</p>
      <h1 className="mt-2 max-w-2xl text-3xl font-semibold tracking-tight text-balance">
        Camera, photography and event equipment rentals
      </h1>
      <PlaceholderNotice>
        The customer portal is under construction. Equipment browsing, reservations and rental
        history will be added in later phases.
      </PlaceholderNotice>
    </section>
  );
}
