import { layout, escapeHtml } from './layout';

export interface AccountSuspendedVars {
  name: string;
  reason: string;
  isDriver: boolean;
  /** Set when the suspension ends by itself, e.g. "December 31, 2026". */
  until?: string;
}

export function renderAccountSuspended(
  vars: AccountSuspendedVars,
  assetBaseUrl: string,
) {
  const name = escapeHtml(vars.name);
  const reason = escapeHtml(vars.reason);
  const until = vars.until ? escapeHtml(vars.until) : '';
  const html = layout(
    `
    <h2 style="margin-top:0;">Account Suspended</h2>
    <p>Hi ${name},</p>
    <p>Your CAN-RIDE ${vars.isDriver ? 'driver ' : ''}account is suspended${until ? ` until <strong>${until}</strong>` : ''}. You have been signed out and cannot ${vars.isDriver ? 'accept' : 'book'} rides for now.</p>
    <div class="alert-box">
      <strong>Reason:</strong> ${reason}
    </div>
    <h3>How to resolve this</h3>
    <ol>
      <li>Read the reason above.</li>
      <li>Email <a href="mailto:support@can-rides.ca">support@can-rides.ca</a> with your name, your phone number and your explanation.</li>
      <li>Attach anything that helps, such as ${vars.isDriver ? 'updated documents, photos' : 'receipts, photos'} or screenshots.</li>
    </ol>
    <p>${until ? `If you do nothing, the suspension ends by itself on ${until}. ` : ''}We will tell you when your account is active again.</p>
  `,
    assetBaseUrl,
  );

  return { subject: 'CAN-RIDE: Account Suspended', html };
}
