'use client';

import { useEffect, useState } from 'react';
import { api, hasPermission } from './api';
import { useAuth } from './auth';

export type AssigneeUser = {
  id: string;
  email: string;
  role?: string;
  adminName?: string | null;
  adminRole?: { name: string } | null;
};

export type CaseNote = {
  id: string;
  authorId: string;
  authorName?: string | null;
  body: string;
  createdAt: string;
};

export const personName = (p: AssigneeUser) => p.adminName || p.email;

export const personRole = (p: AssigneeUser) => p.adminRole?.name || p.role || 'Admin';

/** What this admin may do with cases, and who they may assign them to. */
export function useCaseAccess() {
  const { me } = useAuth();
  const canAssign = hasPermission(me?.permissions, 'cases.assign');
  const seesAll = hasPermission(me?.permissions, 'cases.view_all');
  const [assignees, setAssignees] = useState<AssigneeUser[]>([]);

  useEffect(() => {
    if (!canAssign) return;
    let cancelled = false;
    api<AssigneeUser[]>('/admin/cases/assignees')
      .then((data) => {
        if (!cancelled && Array.isArray(data)) setAssignees(data);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [canAssign]);

  /** Keeps the current assignee listed even if they can no longer be picked. */
  const optionsFor = (current?: AssigneeUser | null) =>
    current && !assignees.some((a) => a.id === current.id)
      ? [current, ...assignees]
      : assignees;

  return { canAssign, seesAll, optionsFor };
}
