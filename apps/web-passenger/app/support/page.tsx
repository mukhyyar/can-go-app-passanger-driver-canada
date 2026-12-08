'use client';
import { CmsPageView } from '../../components/cms-page-view';

export default function Page() {
  return (
    <CmsPageView
      slug="support"
      kicker="Help center"
      fallbackTitle="Support"
      fallbackBody={`CAN-RIDE support helps with bookings, driver offers, payments, and account access.

## Contact

- **Passenger, driver & partner support:** [support@can-rides.ca](mailto:support@can-rides.ca)

Open **My trips** for a booking already in progress, then email support with your ride code if you need a refund or complaint.`}
    />
  );
}
