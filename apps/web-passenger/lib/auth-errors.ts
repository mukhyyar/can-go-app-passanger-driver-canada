import { ApiError } from './api';

/** A sign-in error in words a passenger can act on. */
export function friendlyAuthError(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.status === 429) return 'Too many attempts. Please wait a minute and try again.';
    if (e.status >= 500) {
      return 'Something went wrong on our side. Please try again, or use another way to sign in.';
    }
    if (e.message === 'Invalid credentials') {
      return 'The email or password is incorrect. If you signed up with your phone, Google or Apple, use that option instead.';
    }
    if (e.message.startsWith('Phone already registered')) {
      return 'This phone number already has a CAN-RIDE account. Go back and choose “Continue with phone”.';
    }
    return e.message;
  }
  if (e instanceof TypeError) return 'Could not connect. Check your internet and try again.';
  return e instanceof Error ? e.message : 'Sign-in failed. Please try again.';
}
