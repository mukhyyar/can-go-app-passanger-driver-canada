import Link from 'next/link';

export default function SettingsPage() {
  return (
    <div>
      <h1 className="page-title">Settings</h1>
      <div className="panel" style={{ padding: 16 }}>
        <p className="muted">
          Your password and 2FA are under <Link href="/account">My account</Link>.
        </p>
      </div>
    </div>
  );
}
