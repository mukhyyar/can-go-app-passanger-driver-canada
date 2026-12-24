import { layout, escapeHtml } from './layout';

export interface DriverDeactivatedVars {
  driverName: string;
  reason: string;
}

export function renderDriverDeactivated(
  vars: DriverDeactivatedVars,
  assetBaseUrl: string,
) {
  const html = layout(
    `
    <h2 style="margin-top:0;">Driver Account Deactivated</h2>
    <p>Hi ${escapeHtml(vars.driverName)},</p>
    <p>Your CAN-RIDE driver account has been permanently deactivated. You can no longer sign in or accept rides.</p>
    <div class="alert-box">
      <strong>Reason:</strong> ${escapeHtml(vars.reason)}
    </div>
    <p>If you believe this is a mistake, contact support@can-rides.ca.</p>
  `,
    assetBaseUrl,
  );

  return { subject: 'CAN-RIDE: Driver Account Deactivated', html };
}
