'use client';

import { CmsPageView } from '../../components/cms-page-view';

const PRIVACY_POLICY_MD = `*Last updated: December 2026*

At **CAN-RIDE**, we respect your privacy and are committed to protecting your personal information across Canada. This Privacy Policy describes how CAN-RIDE collects, uses, discloses, stores, and deletes your personal data in compliance with the Canadian *Personal Information Protection and Electronic Documents Act* (PIPEDA) and applicable provincial and territorial privacy legislation.

---

### 1. Information We Collect

We collect only the personal information necessary to deliver marketplace transfer services and keep accounts secure.

#### A. Passenger Information
- **Account Information:** Full name, email address, mobile phone number, profile photo, and authentication identifiers when you sign in using Email or SMS one-time codes (OTP), Google Sign-In, or Sign in with Apple.
- **On-Device Biometrics:** If you enable optional Face ID, Touch ID, or fingerprint unlock in the app, biometric verification is handled strictly by your device's operating system. CAN-RIDE never receives, accesses, or stores your biometric data.
- **Trip & Location Data:** Pickup address, drop-off destination, flight numbers, scheduled dates/times, and foreground GPS geolocation while you use the app to select pickup locations and follow trips.
- **Payment Information:** Payment methods, tokenized card references, and billing records processed securely by our PCI-DSS certified payment processors (Stripe). CAN-RIDE does not store full payment card numbers.
- **Communications & Device Data:** In-app chat messages, ratings, feedback, support inquiries, push notification device tokens, and basic app diagnostics.

#### B. Driver & Carrier Partner Information
- **Carrier Profile:** Legal name, operating business name, contact details, profile photo, and operating zones.
- **KYC & Compliance Documents:** Government-issued driver's licence, vehicle registration, commercial or TNC rideshare insurance certificates, vehicle inspection reports, and background verification records.
- **Vehicle Details:** Make, model, year, colour, vehicle class, licence plate, and interior/exterior vehicle photographs.
- **Financial Details:** Payout account and tax/earnings records managed via Stripe Connect and encrypted settlement records.
- **Real-Time Telematics:** Foreground and background GPS coordinates and heading when you set your availability online or are on an active trip, used to match nearby ride requests, track arrival, and keep passengers and ops informed.

---

### 2. How We Use Your Information

We use personal information to:
- Connect passengers with nearby licensed drivers through our competitive tender system.
- Authenticate accounts via OTP, Google Sign-In, or Sign in with Apple and prevent unauthorized access.
- Process ride reservations, authorizations, payments, payouts, and itemized receipts.
- Provide live vehicle tracking, estimated arrival times, push notifications, and in-trip communication.
- Verify driver identity, vehicle safety, licensing, and Canadian regulatory compliance.
- Detect, investigate, and prevent fraudulent transactions and safety incidents.
- Comply with Canadian legal, tax, accounting, and transport record-keeping obligations.

---

### 3. Sharing of Your Information

CAN-RIDE does **not** sell, rent, or trade your personal data. We disclose personal information only in the following limited circumstances:

- **Between Passenger and Driver:** When a ride is booked, we share the passenger's first name, pickup location, drop-off location, flight details, and in-trip chat with the accepted driver. Drivers' verified names, vehicle photos, vehicle details, hospitality scores, and live GPS locations are shared with the passenger.
- **Service Providers & Processors:** Trusted third-party providers that deliver essential infrastructure under confidentiality and data-protection obligations, including Stripe (payments and driver payouts), Google Maps & Places API (mapping, routing, and geocoding), Firebase Cloud Messaging (push notifications), Apple and Google (optional social sign-in), SMS/email OTP delivery services, and secure cloud hosting.
- **Safety & Legal Disclosures:** When required by Canadian law, subpoena, court order, or in emergency situations to protect the physical safety of passengers, drivers, or the public.

---

### 4. Storage, Retention & Security

- **Data Security:** We implement administrative, technical, and physical safeguards—including SSL/TLS encryption in transit and encryption at rest—to protect your information from loss, theft, or unauthorized access.
- **KYC Document Privacy:** Driver verification documents are stored in restricted-access cloud storage and accessible solely to trained compliance personnel for document verification and regulatory audits.
- **Data Retention:** We retain personal information while your account remains active and for as long as needed for dispute resolution, fraud prevention, and statutory Canadian tax, commercial, and transportation record-keeping obligations.

---

### 5. Your Rights, Account Deletion & Choices

Under Canadian privacy laws, you have the right to:
- Access the personal information CAN-RIDE holds about you.
- Request correction of inaccurate or incomplete personal records.
- Request deletion of your account and associated personal data.
- Withdraw consent to optional notifications or marketing communications at any time.
- Manage foreground/background location and notification permissions directly in your device settings.

- **How to Delete Your Account:** You can delete your account directly inside the CAN-RIDE app under **Profile → Delete Account**, or by emailing [support@can-rides.ca](mailto:support@can-rides.ca) from your registered email address. Upon verification, active profile data is deleted or anonymized (typically within 30 days), except where transaction, tax, safety, or dispute records must be retained as required by Canadian law.

To exercise any privacy rights, email [support@can-rides.ca](mailto:support@can-rides.ca) or submit a request through the CAN-RIDE app.

---

### 6. Children's Privacy

CAN-RIDE is intended solely for individuals aged 18 or older (or the age of majority in their Canadian province or territory). We do not knowingly collect personal information from minors. If you believe a minor has provided personal information to us, contact [support@can-rides.ca](mailto:support@can-rides.ca) so we can promptly investigate and delete the account and data.

---

### 7. Updates to this Policy

We may modify this Privacy Policy from time to time to reflect regulatory updates or service enhancements. We will post the updated version on CAN-RIDE with a revised "Last updated" date and notify you of material changes via app notification or email.

---

### 8. Privacy Office Contact

If you have questions, concerns, or requests regarding this Privacy Policy or our privacy practices across Canada:

- **Privacy & Support Contact:** [support@can-rides.ca](mailto:support@can-rides.ca)
- **Region:** CAN-RIDE Privacy Office, Canada`;

export default function Page() {
  return (
    <CmsPageView
      slug="privacy"
      kicker="Legal"
      fallbackTitle="Privacy Policy"
      fallbackBody={PRIVACY_POLICY_MD}
    />
  );
}
