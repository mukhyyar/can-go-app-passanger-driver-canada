export const ADMIN_RETURN_KEY = 'cango_impersonation_admin_url';
export const IMPERSONATION_TOKEN_KEY = 'cango_web_impersonation_tokens';

export function getAdminReturnUrl(): string {
  if (typeof window !== 'undefined') {
    const stored = sessionStorage.getItem(ADMIN_RETURN_KEY);
    if (stored && /^https?:\/\//i.test(stored)) return stored;
  }
  const envUrl = process.env.NEXT_PUBLIC_ADMIN_URL;
  if (envUrl) return envUrl;
  if (
    typeof window !== 'undefined' &&
    /^(localhost|127\.0\.0\.1)$/i.test(window.location.hostname)
  ) {
    return 'http://127.0.0.1:3001/';
  }
  return 'https://admin.can-rides.ca/';
}

export function saveAdminReturnUrl(url?: string | null) {
  if (typeof window === 'undefined' || !url) return;
  sessionStorage.setItem(ADMIN_RETURN_KEY, url);
}

export function clearAdminReturnUrl() {
  if (typeof window === 'undefined') return;
  sessionStorage.removeItem(ADMIN_RETURN_KEY);
}
