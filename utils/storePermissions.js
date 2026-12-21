// Canonical registry of sidebar modules controllable per store.
// Super Admin always has full access; store accounts are strictly checked against these flags.

const STORE_MODULES = [
  {
    key: 'dashboard',
    group: 'Overview',
    label: 'Dashboard',
    path: '/dashboard',
    description: 'Store summary, sales trends & stock KPIs',
    actions: ['view'],
    default: { view: true }
  },
  {
    key: 'tracking',
    group: 'Overview',
    label: 'Live Tracking',
    path: '/master-tracking',
    description: 'Batch-wise purchase to dispatch tracking',
    actions: ['view', 'edit', 'delete'],
    default: { view: false, edit: false, delete: false }
  },
  {
    key: 'products',
    group: 'Operations',
    label: 'Products',
    path: '/products',
    description: 'Product master, pack sizes & default rates',
    actions: ['view', 'add', 'edit', 'delete'],
    default: { view: false, add: false, edit: false, delete: false }
  },
  {
    key: 'purchases',
    group: 'Operations',
    label: 'Purchase',
    path: '/purchases',
    description: 'Raw material purchases & supplier orders',
    actions: ['view', 'add', 'edit', 'delete'],
    default: { view: false, add: false, edit: false, delete: false }
  },
  {
    key: 'stocks',
    group: 'Operations',
    label: 'Stocks',
    path: '/stocks',
    description: 'Godown stock batches & send to packaging',
    actions: ['view', 'add', 'edit', 'delete'],
    default: { view: false, add: false, edit: false, delete: false }
  },
  {
    key: 'packagingReceive',
    group: 'Operations',
    label: 'Packaging Receive',
    path: '/packaging/requests',
    description: 'Raw material sent to packaging panels & receive confirmation',
    actions: ['view', 'edit', 'delete'],
    default: { view: false, edit: false, delete: false }
  },
  {
    key: 'sales',
    group: 'Operations',
    label: 'Sales & Billing',
    path: '/sales',
    description: 'Receive packed challans, store stock & billing',
    actions: ['view', 'add', 'edit', 'delete'],
    default: { view: true, add: true, edit: false, delete: false }
  },
  {
    key: 'waste',
    group: 'Operations',
    label: 'Waste & Difference',
    path: '/waste-difference',
    description: 'Loss entries, approvals & wastage limits',
    actions: ['view', 'edit'],
    default: { view: false, edit: false }
  },
  {
    key: 'finance',
    group: 'Finance',
    label: 'Payment & Finance',
    path: '/finance',
    description: 'Collections, expenses, books & account balances',
    actions: ['view', 'add', 'edit', 'delete'],
    default: { view: false, add: false, edit: false, delete: false }
  },
  {
    key: 'team',
    group: 'Management',
    label: 'Team & Payroll',
    path: '/team',
    description: 'Staff members, attendance, advances & salary payroll',
    actions: ['view', 'add', 'edit', 'delete'],
    default: { view: false, add: false, edit: false, delete: false }
  },
  {
    key: 'drivers',
    group: 'Management',
    label: 'Drivers & Transport',
    path: '/drivers',
    description: 'Drivers, trip activity, ledger & advances',
    actions: ['view', 'add', 'edit', 'delete'],
    default: { view: false, add: false, edit: false, delete: false }
  },
  {
    key: 'packagingPanels',
    group: 'Management',
    label: 'Packaging Panels',
    path: '/packaging-panels',
    description: 'Manage packaging unit logins',
    actions: ['view', 'add', 'edit', 'delete'],
    default: { view: false, add: false, edit: false, delete: false }
  },
  {
    key: 'stores',
    group: 'Management',
    label: 'Stores Panels',
    path: '/stores',
    description: 'Manage store login accounts',
    actions: ['view', 'add', 'edit', 'delete'],
    default: { view: false, add: false, edit: false, delete: false }
  },
  {
    key: 'auditLog',
    group: 'Management',
    label: 'Audit Log',
    path: '/audit-log',
    description: 'Read-only history of changes across the system',
    actions: ['view'],
    default: { view: false }
  },
  {
    key: 'settings',
    group: 'Management',
    label: 'Settings',
    path: '/settings',
    description: 'System settings & cost recalculation',
    actions: ['view', 'edit'],
    default: { view: false, edit: false }
  }
];

const MODULE_MAP = Object.fromEntries(STORE_MODULES.map(m => [m.key, m]));

const buildDefaultPermissions = () => {
  const out = {};
  for (const mod of STORE_MODULES) {
    out[mod.key] = {};
    for (const action of mod.actions) {
      out[mod.key][action] = Boolean(mod.default[action]);
    }
  }
  return out;
};

// Normalize incoming/stored permissions:
// - Missing/unconfigured stores fall back to strict defaults
// - Enabling add/edit/delete forces view=true
// - Disabling view clears add/edit/delete
const normalizePermissions = (raw) => {
  const hasAnyObject = raw && typeof raw === 'object' && Object.keys(raw).length > 0;
  const source = hasAnyObject ? raw : buildDefaultPermissions();
  const out = {};

  for (const mod of STORE_MODULES) {
    const incoming = source[mod.key] && typeof source[mod.key] === 'object'
      ? source[mod.key]
      : (hasAnyObject ? {} : mod.default);
    const entry = {};
    const anyWrite = mod.actions.some(a => a !== 'view' && Boolean(incoming[a]));
    entry.view = Boolean(incoming.view) || anyWrite;
    for (const action of mod.actions) {
      if (action === 'view') continue;
      entry[action] = entry.view ? Boolean(incoming[action]) : false;
    }
    out[mod.key] = entry;
  }

  return out;
};

const canStoreAccess = (permissions, moduleKey, action = 'view') => {
  const norm = normalizePermissions(permissions);
  return Boolean(norm[moduleKey]?.[action]);
};

module.exports = {
  STORE_MODULES,
  MODULE_MAP,
  buildDefaultPermissions,
  normalizePermissions,
  canStoreAccess
};
