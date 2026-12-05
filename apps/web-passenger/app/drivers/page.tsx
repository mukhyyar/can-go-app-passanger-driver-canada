'use client';
import { AppStoreBadges } from '../../components/app-store-badges';
import { CmsPageView } from '../../components/cms-page-view';

export default function Page() {
  return (
    <CmsPageView
      slug="drivers"
      kicker="Partners"
      fallbackTitle="Drive with CAN-RIDE"
      fallbackBody="Set your zone, complete KYC, and bid on passenger requests. You keep control of your price."
    >
      <section className="driver-download-card">
        <h2>Download the CAN-RIDE Driver app</h2>
        <p>Available for drivers to go online, bid on trips, and track earnings.</p>
        <AppStoreBadges app="driver" />
      </section>
    </CmsPageView>
  );
}
