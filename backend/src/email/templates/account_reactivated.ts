import { layout, escapeHtml } from './layout';

export interface AccountReactivatedVars {
  name: string;
  isDriver: boolean;
  /** The driver can sign in, but must be approved again before driving. */
  needsReview: boolean;
}

export function renderAccountReactivated(
  vars: AccountReactivatedVars,
  assetBaseUrl: string,
) {
  const next = vars.needsReview
    ? 'Before you can accept rides, our team needs to approve your driver account again. Sign in to the CAN-RIDE driver app to check whether any documents are needed.'
    : vars.isDriver
      ? 'Sign in to the CAN-RIDE driver app and go online to receive rides again.'
      : 'Sign in to the CAN-RIDE app to book rides again.';
  const html = layout(
    `
    <h2 style="margin-top:0;">Account Reactivated</h2>
    <p>Hi ${escapeHtml(vars.name)},</p>
    <div class="success-box">Your CAN-RIDE ${vars.isDriver ? 'driver ' : ''}account is no longer suspended.</div>
    <p>${next}</p>
  `,
    assetBaseUrl,
  );

  return { subject: 'CAN-RIDE: Account Reactivated', html };
}
