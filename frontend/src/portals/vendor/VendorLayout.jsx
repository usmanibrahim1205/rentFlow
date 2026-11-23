import { Outlet } from 'react-router';

/** Layout for the business staff portal. Sub-navigation is added as sections are built. */
export default function VendorLayout() {
  return (
    <div className="py-16">
      <p className="text-sm font-medium text-accent">Vendor portal</p>
      <Outlet />
    </div>
  );
}
