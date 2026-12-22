'use client';

import { useState } from 'react';
import { hasPermission } from '../lib/api';
import { useAuth } from '../lib/auth';
import { TemporaryAccessModal } from './users/temporary-access-modal';

export type ImpersonateRole = 'PASSENGER' | 'DRIVER';

export type ImpersonateModalProps = {
  userId: string;
  name?: string;
  hasPassenger?: boolean;
  hasDriver?: boolean;
  defaultRole?: ImpersonateRole;
  onClose: () => void;
};

/** "Login as" signs you in to the mobile app with a temporary, audited credential. */
export function ImpersonateModal({
  userId,
  name,
  hasPassenger = false,
  hasDriver = false,
  defaultRole = 'PASSENGER',
  onClose,
}: ImpersonateModalProps) {
  return (
    <TemporaryAccessModal
      userId={userId}
      name={name || 'user'}
      hasPassenger={hasPassenger}
      hasDriver={hasDriver}
      defaultRole={defaultRole}
      onClose={onClose}
    />
  );
}

/** The backend allows temporary access to Super Admins only. */
export function useCanLoginAs() {
  const { me } = useAuth();
  const superAdmin = me?.role === 'SUPER_ADMIN' || me?.adminRole?.slug === 'super-admin';
  return superAdmin && hasPermission(me?.permissions, 'users.impersonate');
}

export function ImpersonateButton({
  userId,
  name,
  hasPassenger,
  hasDriver,
  defaultRole,
  variant = 'button',
}: {
  userId: string;
  name?: string;
  hasPassenger?: boolean;
  hasDriver?: boolean;
  defaultRole?: ImpersonateRole;
  variant?: 'button' | 'ghost' | 'menu';
}) {
  const canLoginAs = useCanLoginAs();
  const [open, setOpen] = useState(false);

  if (!canLoginAs) return null;

  return (
    <>
      {variant === 'menu' ? (
        <button type="button" className="menu-item" onClick={() => setOpen(true)}>
          Login as user
        </button>
      ) : (
        <button type="button" className={`btn sm ${variant === 'ghost' ? 'ghost' : ''}`} onClick={() => setOpen(true)}>
          {variant === 'ghost' ? 'Login as' : `Login as ${name ? name.split(' ')[0] : 'user'}`}
        </button>
      )}
      {open && (
        <ImpersonateModal
          userId={userId}
          name={name}
          hasPassenger={hasPassenger}
          hasDriver={hasDriver}
          defaultRole={defaultRole}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}
