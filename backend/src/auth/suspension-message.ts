export const SUPPORT_EMAIL = 'support@can-rides.ca';

/** Dates people are told about their account, e.g. "December 31, 2026". */
export const accountDay = (d: Date) =>
  d.toLocaleDateString('en-CA', {
    dateStyle: 'long',
    timeZone: 'America/Toronto',
  });

/**
 * The apps show a sign-in message containing "suspended" as it is, unless one
 * of these appears in it: then they show a connection or retry error instead.
 */
const APP_REWRITES =
  /socket|network|connection|failed host|timeout|too many|throttl|429|rate/i;

/** Shown at sign-in, once the person has proven who they are. */
export function suspendedMessage(user: {
  archivedAt?: Date | null;
  suspendedUntil?: Date | null;
  suspensionNote?: string | null;
}): string {
  if (user.archivedAt) return 'Account suspended';
  const until = user.suspendedUntil
    ? ` until ${accountDay(user.suspendedUntil)}`
    : '';
  const note = user.suspensionNote?.replace(/\s+/g, ' ').trim();
  const why =
    note && !APP_REWRITES.test(note)
      ? ` Reason: ${note.length > 200 ? `${note.slice(0, 197)}...` : note}${/[.!?]$/.test(note) && note.length <= 200 ? '' : '.'}`
      : '';
  return `Your account is suspended${until}.${why} To resolve this, email ${SUPPORT_EMAIL}.`;
}
