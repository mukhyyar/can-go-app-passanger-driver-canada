import type { GridColumn } from '../lib/grid';
import { DRIVER_ACCOUNT } from '../lib/driver-account';
import { Chip } from './ui';

/** The same "Account" column on every page that lists drivers. */
export const driverAccountColumn: GridColumn = {
  key: 'account',
  label: 'Account',
  type: 'enum',
  getValue: (r) => DRIVER_ACCOUNT[String(r.account)]?.label ?? r.account,
  render: (r) => {
    const a = DRIVER_ACCOUNT[String(r.account)];
    return a ? <Chip tone={a.tone}>{a.label}</Chip> : <>—</>;
  },
};
