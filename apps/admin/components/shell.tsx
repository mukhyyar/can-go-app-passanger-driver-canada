'use client';

import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { hasPermission } from '../lib/api';
import { useAuth } from '../lib/auth';
import { activeItem, activeTab, canOpen, visibleNav } from '../lib/nav';
import { CommandPalette } from './palette';
import { DriverNotices } from './notices';
import { BrandLogo } from './brand-logo';

export function Shell({ children }: { children: React.ReactNode }) {
  const { me, logout, ready, token } = useAuth();
  const path = usePathname();
  const searchParams = useSearchParams();
  const router = useRouter();
  const [palette, setPalette] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [navOpen, setNavOpen] = useState(false);
  const [navQuery, setNavQuery] = useState('');

  useEffect(() => {
    if (!ready) return;
    if (!token) router.replace('/login');
  }, [ready, token, router]);

  // A temporary password or missing 2FA has to be sorted out before anything else.
  const needsSetup = Boolean(me?.mustChangePassword || me?.twoFactorRequired);
  useEffect(() => {
    if (ready && token && needsSetup && path !== '/account') router.replace('/account');
  }, [ready, token, needsSetup, path, router]);

  // Roles without the dashboard start on their cases, or the first page they have.
  const perms = me?.permissions;
  useEffect(() => {
    if (!ready || !token || !me || needsSetup || path !== '/') return;
    const can = (p: string) => hasPermission(perms, p);
    if (can('dashboard.view')) return;
    const home = can('cases.view') ? '/cases' : visibleNav(can)[0]?.items[0]?.tabs[0]?.href;
    if (home) router.replace(home);
  }, [ready, token, me, perms, needsSetup, path, router]);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPalette(true);
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  if (!ready || !token) {
    return <p className="muted" style={{ padding: 24 }}>Loading ops…</p>;
  }

  const can = (p: string) => hasPermission(perms, p);
  const allowed = needsSetup ? [] : visibleNav(can);
  const current = activeItem(allowed, path);
  // Tabs show on the listed pages only, not on detail pages under them.
  const currentTab = current && activeTab(current, path, searchParams);
  const showTabs =
    current && current.tabs.length > 1 && current.tabs.some((t) => t.href.split('?')[0] === path);

  // Searching also finds tabs by name. A match on the group or item keeps the item.
  const needle = collapsed ? '' : navQuery.trim().toLowerCase();
  const has = (text: string) => text.toLowerCase().includes(needle);
  const groups = allowed
    .map((g) => ({
      id: g.id,
      label: g.label,
      links: g.items.flatMap((i) => {
        const whole = { href: i.tabs[0].href, label: i.label, active: i.label === current?.label };
        if (!needle || has(`${g.label} ${i.label}`)) return [whole];
        return i.tabs
          .filter((t) => has(t.label))
          .map((t) => ({ href: t.href, label: `${i.label} › ${t.label}`, active: false }));
      }),
    }))
    .filter((g) => g.links.length);

  function closeNav() {
    setNavOpen(false);
    setNavQuery('');
  }

  return (
    <div className={`app-shell ${collapsed ? 'sidebar-collapsed' : ''}`}>
      {navOpen && <button className="nav-scrim" aria-label="Close menu" onClick={() => setNavOpen(false)} />}
      <aside className={`sidebar ${collapsed ? 'collapsed' : ''} ${navOpen ? 'open' : ''}`}>
        <div className="brand">
          <BrandLogo size={36} />
          {!collapsed && (
            <div>
              <h1>CAN-RIDE</h1>
              <span>Admin Ops</span>
            </div>
          )}
        </div>
        {!collapsed && (
          <div className="sidebar-search">
            <input
              type="search"
              className="field"
              placeholder="Search menu…"
              aria-label="Search menu"
              value={navQuery}
              onChange={(e) => setNavQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') setNavQuery('');
                // Enter opens the first match.
                if (e.key === 'Enter' && needle && groups.length) {
                  router.push(groups[0].links[0].href);
                  closeNav();
                }
              }}
            />
          </div>
        )}
        <nav className="sidebar-nav" aria-label="Main navigation">
          {groups.map((g) => (
            <div className="nav-group" key={g.id}>
              {!collapsed && <h3>{g.label}</h3>}
              {g.links.map((l) => (
                <Link
                  key={l.href + l.label}
                  href={l.href}
                  className={`nav-item ${l.active ? 'active' : ''}`}
                  onClick={closeNav}
                  title={collapsed ? l.label : undefined}
                >
                  {collapsed ? l.label.slice(0, 1) : l.label}
                </Link>
              ))}
            </div>
          ))}
          {!groups.length && (
            <p className="muted" style={{ padding: '8px 18px', fontSize: 13 }}>No matching pages</p>
          )}
        </nav>
      </aside>
      <div className="main">
        <header className="topbar">
          <button
            className="btn ghost sm"
            onClick={() => {
              if (window.matchMedia('(max-width: 980px)').matches) setNavOpen((o) => !o);
              else setCollapsed((c) => !c);
            }}
          >
            ☰
          </button>
          <button className="search-btn" onClick={() => setPalette(true)} aria-label="Search">
            <span className="search-btn-icon" aria-hidden>🔍</span>
            <span className="search-btn-full">Search users, rides, plates, promos… ⌘K</span>
            <span className="search-btn-short">Search… ⌘K</span>
          </button>
          {!needsSetup && <DriverNotices />}
          <Link href="/account" className="user-chip" title="My account">
            <b>{me?.adminRole?.name || me?.role}</b>
            <span>{me?.email}</span>
          </Link>
          <button className="btn ghost sm sign-out-btn" onClick={logout} aria-label="Sign out">
            <span className="sign-out-text">Sign out</span>
            <span className="sign-out-icon" aria-hidden>⎋</span>
          </button>
        </header>
        <div className="content">
          {showTabs && (
            <nav className="page-tabs" aria-label={`${current.label} pages`}>
              {current.tabs.map((t) => (
                <Link
                  key={t.href}
                  href={t.href}
                  className={`btn ghost sm ${t.href === currentTab?.href ? 'active' : ''}`}
                >
                  {t.label}
                </Link>
              ))}
            </nav>
          )}
          {(needsSetup && path !== '/account') || !me ? (
            <p className="muted">Loading…</p>
          ) : canOpen(path, can) ? (
            children
          ) : (
            <div>
              <h1 className="page-title">No access</h1>
              <p className="muted">Your role does not include this page. Ask a Super Admin if you need it.</p>
            </div>
          )}
        </div>
      </div>
      <CommandPalette open={palette} onClose={() => setPalette(false)} />
    </div>
  );
}
