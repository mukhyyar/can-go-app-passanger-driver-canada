import { suspendedMessage } from './suspension-message';

describe('suspendedMessage', () => {
  it('gives the reason, the end date and what to do', () => {
    expect(
      suspendedMessage({
        suspensionNote: 'Fraud: fake card',
        suspendedUntil: new Date('2026-12-31T18:00:00Z'),
      }),
    ).toBe(
      'Your account is suspended until December 31, 2026. Reason: Fraud: fake card. To resolve this, email support@can-rides.ca.',
    );
  });

  it('leaves the reason out when it is hidden or the apps would misread it', () => {
    const plain =
      'Your account is suspended. To resolve this, email support@can-rides.ca.';
    for (const suspensionNote of [null, 'Rated 1 star', 'Network abuse']) {
      expect(suspendedMessage({ suspensionNote })).toBe(plain);
    }
    expect(plain).not.toMatch(/rate|network|connection|timeout|too many/i);
  });

  it('says nothing more to a deleted account', () => {
    expect(
      suspendedMessage({ archivedAt: new Date(), suspensionNote: 'x' }),
    ).toBe('Account suspended');
  });
});
