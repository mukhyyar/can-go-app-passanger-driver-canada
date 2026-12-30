export type NavLink = {
  href: string;
  label: string;
  permission?: string;
};

/** One menu entry. Related pages sit behind it as tabs. */
export type NavItem = {
  label: string;
  tabs: NavLink[];
};

export type NavGroup = {
  id: string;
  label: string;
  items: NavItem[];
};

const page = (label: string, href: string, permission: string): NavItem => ({
  label,
  tabs: [{ label, href, permission }],
});

export const NAV: NavGroup[] = [
  {
    id: 'overview',
    label: 'Overview',
    items: [
      page('Dashboard', '/', 'dashboard.view'),
      page('Analytics', '/analytics', 'analytics.view'),
    ],
  },
  {
    id: 'people',
    label: 'People',
    items: [
      {
        label: 'Users',
        tabs: [
          { href: '/users', label: 'All Users', permission: 'users.view' },
          { href: '/passengers', label: 'Passengers', permission: 'users.view' },
          { href: '/suspended', label: 'Suspended', permission: 'users.view' },
        ],
      },
      {
        label: 'Drivers',
        tabs: [
          { href: '/drivers', label: 'Drivers', permission: 'drivers.view' },
          { href: '/vehicles', label: 'Vehicles', permission: 'vehicles.view' },
          { href: '/drivers/cancellations', label: 'Cancellations', permission: 'drivers.view' },
          { href: '/zones', label: 'Zones', permission: 'drivers.view' },
        ],
      },
      page('KYC', '/kyc', 'kyc.view'),
    ],
  },
  {
    id: 'marketplace',
    label: 'Marketplace',
    items: [
      {
        label: 'Rides',
        tabs: [
          { href: '/rides?bucket=requests', label: 'Requests', permission: 'rides.view' },
          { href: '/rides?bucket=active', label: 'Active', permission: 'rides.view' },
          { href: '/rides?bucket=completed', label: 'Completed', permission: 'rides.view' },
          { href: '/rides?bucket=cancelled', label: 'Cancelled', permission: 'rides.view' },
          { href: '/offers', label: 'Bids / Offers', permission: 'offers.view' },
        ],
      },
      page('Live Map', '/map', 'map.view'),
    ],
  },
  {
    id: 'finance',
    label: 'Finance',
    items: [
      {
        label: 'Finance Overview',
        tabs: [
          { href: '/finance', label: 'Overview', permission: 'finance.view' },
          { href: '/finance/commission', label: 'Commission', permission: 'finance.view' },
          { href: '/finance/reconciliation', label: 'Reconciliation', permission: 'finance.view' },
        ],
      },
      {
        label: 'Payments',
        tabs: [
          { href: '/payments', label: 'Payments', permission: 'payments.view' },
          { href: '/refunds', label: 'Refunds', permission: 'payments.view' },
        ],
      },
      {
        label: 'Driver Money',
        tabs: [
          { href: '/earnings', label: 'Earnings', permission: 'finance.view' },
          { href: '/wallet', label: 'Wallet', permission: 'finance.view' },
          { href: '/payouts', label: 'Payout Reviews', permission: 'finance.payout_review' },
        ],
      },
    ],
  },
  {
    id: 'pricing',
    label: 'Pricing',
    items: [
      page('Fare Rules', '/pricing', 'pricing.view'),
      page('Promotions', '/promos', 'promos.view'),
    ],
  },
  {
    id: 'trust',
    label: 'Trust & Support',
    items: [
      {
        label: 'Cases',
        tabs: [
          { href: '/cases', label: 'Cases', permission: 'cases.view' },
          { href: '/disputes', label: 'Disputes', permission: 'cases.view' },
        ],
      },
      {
        label: 'Risk',
        tabs: [
          { href: '/risk', label: 'Risk Center', permission: 'risk.view' },
          { href: '/watchlist', label: 'Watchlist', permission: 'risk.view' },
        ],
      },
      page('Ratings', '/ratings', 'ratings.view'),
      page('Live Chat', '/messages', 'chat.view'),
      page('Ride Chats', '/chat', 'chat.view'),
    ],
  },
  {
    id: 'growth',
    label: 'Growth',
    items: [
      // Referrals (/referrals) and VIP (/vip) stay hidden until the apps support
      // them. next.config.js redirects both addresses in the meantime.
      page('Retention', '/retention', 'dashboard.view'),
    ],
  },
  {
    id: 'content',
    label: 'Content & Comms',
    items: [
      page('Content', '/cms', 'cms.view'),
      {
        label: 'Notifications',
        tabs: [
          { href: '/notifications', label: 'Send', permission: 'notifications.view' },
          { href: '/campaigns', label: 'Campaigns', permission: 'notifications.send' },
          { href: '/templates', label: 'Templates', permission: 'notifications.view' },
        ],
      },
      {
        label: 'Reports',
        tabs: [
          { href: '/reports?kind=rides', label: 'Rides', permission: 'reports.export' },
          { href: '/reports?kind=finance', label: 'Financial', permission: 'reports.export' },
          { href: '/reports?kind=drivers', label: 'Drivers', permission: 'reports.export' },
          { href: '/reports?kind=users', label: 'Users', permission: 'reports.export' },
        ],
      },
    ],
  },
  {
    id: 'admin',
    label: 'Administration',
    items: [
      {
        label: 'Team & Roles',
        tabs: [
          { href: '/admins', label: 'Team', permission: 'roles.manage' },
          { href: '/roles', label: 'Roles & Permissions', permission: 'roles.manage' },
        ],
      },
      {
        label: 'Admin Activity',
        tabs: [
          { href: '/audit', label: 'Activity', permission: 'audit.view' },
          { href: '/security', label: 'Login / Security', permission: 'audit.view' },
        ],
      },
    ],
  },
  {
    id: 'platform',
    label: 'Platform',
    items: [
      {
        label: 'System Health',
        tabs: [
          { href: '/health', label: 'Health', permission: 'settings.view' },
          { href: '/webhooks', label: 'Webhooks', permission: 'settings.view' },
          { href: '/errors', label: 'API Errors', permission: 'settings.view' },
        ],
      },
      {
        label: 'Settings',
        tabs: [
          { href: '/settings', label: 'Settings', permission: 'settings.view' },
          { href: '/flags', label: 'Feature Flags', permission: 'settings.view' },
        ],
      },
    ],
  },
];

/** Groups, items and tabs this admin may open. An item with no allowed tab is dropped. */
export function visibleNav(can: (permission: string) => boolean): NavGroup[] {
  return NAV.map((g) => ({
    ...g,
    items: g.items
      .map((i) => ({ ...i, tabs: i.tabs.filter((t) => !t.permission || can(t.permission)) }))
      .filter((i) => i.tabs.length),
  })).filter((g) => g.items.length);
}

const pathOf = (href: string) => href.split('?')[0];

/** The menu item that owns this path, detail pages included (longest path wins). */
export function activeItem(groups: NavGroup[], pathname: string): NavItem | undefined {
  let best: NavItem | undefined;
  let length = 0;
  for (const item of groups.flatMap((g) => g.items)) {
    for (const tab of item.tabs) {
      const p = pathOf(tab.href);
      const owns = p === '/' ? pathname === '/' : pathname === p || pathname.startsWith(`${p}/`);
      if (owns && p.length > length) {
        best = item;
        length = p.length;
      }
    }
  }
  return best;
}

/** Among tabs on this path, one whose query matches beats the bare one. */
export function activeTab(
  item: NavItem,
  pathname: string,
  searchParams: URLSearchParams,
): NavLink | undefined {
  const onPath = item.tabs.filter((t) => pathOf(t.href) === pathname);
  const byQuery = onPath.find((t) => {
    const query = [...new URLSearchParams(t.href.split('?')[1] ?? '')];
    return query.length > 0 && query.every(([k, v]) => searchParams.get(k) === v);
  });
  return byQuery ?? onPath.find((t) => !t.href.includes('?'));
}

/** False when the page belongs to a menu entry this admin may not open. */
export function canOpen(pathname: string, can: (permission: string) => boolean): boolean {
  const item = activeItem(NAV, pathname);
  if (!item) return true;
  const onPath = item.tabs.filter((t) => pathOf(t.href) === pathname);
  const tabs = onPath.length ? onPath : item.tabs;
  return tabs.some((t) => !t.permission || can(t.permission));
}
