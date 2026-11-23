import PlaceholderNotice from '../../components/layout/PlaceholderNotice.jsx';

export default function VendorOverviewPage() {
  return (
    <section>
      <h1 className="mt-2 text-3xl font-semibold tracking-tight">Business overview</h1>
      <PlaceholderNotice>
        The vendor portal is under construction. Inventory, reservations, checkout and returns,
        inspections and maintenance will be added in later phases.
      </PlaceholderNotice>
    </section>
  );
}
