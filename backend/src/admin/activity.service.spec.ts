import { activityDetails } from './activity.service';

describe('admin activity details', () => {
  it('lists only the values that changed, one line each', () => {
    const { changes, facts } = activityDetails({
      before: { id: 'r', baseFare: '5', perKm: '2', rules: { night: 1, day: 1 }, updatedAt: 'a' },
      after: { id: 'r', baseFare: '7', perKm: '2', rules: { night: 3, day: 1 }, updatedAt: 'b' },
      meta: {},
    });
    expect(changes).toEqual([
      { field: 'baseFare', from: '5', to: '7' },
      { field: 'rules.night', from: 1, to: 3 },
    ]);
    expect(facts).toEqual([]);
  });

  it('reads old and new values kept in meta, and hides ids and the reason', () => {
    const { changes, facts } = activityDetails({
      meta: {
        driverId: 'd', previousStatus: 'APPROVED', newStatus: 'SUSPENDED',
        previousActivated: true, newActivated: true, reason: 'late', note: 'called twice',
      },
    });
    expect(changes).toEqual([{ field: 'status', from: 'APPROVED', to: 'SUSPENDED' }]);
    expect(facts).toEqual([{ field: 'note', value: 'called twice' }]);
  });

  it('shows a refund next to the payment, not as a changed amount', () => {
    const { changes, facts } = activityDetails({
      action: 'PAYMENT_REFUND',
      before: { amount: 50, refunded: 0 },
      after: { refundId: 'z', amount: 20, type: 'PARTIAL' },
    });
    expect(changes).toEqual([]);
    expect(facts.slice(0, 2)).toEqual([
      { field: 'refundAmount', value: 20 },
      { field: 'paymentAmount', value: 50 },
    ]);
  });

  it('never shows secrets', () => {
    const res = JSON.stringify(
      activityDetails({ before: { passwordHash: 'x1' }, after: { passwordHash: 'x2' }, meta: { resetToken: 'x3' } }),
    );
    expect(res).not.toMatch(/x[123]/);
  });
});
