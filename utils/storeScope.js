const exactName = name => new RegExp(`^${String(name).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i');
const storeNameFor = (req, requested) => req.user?.role === 'store' ? req.user.name : requested;
const ownsStore = (req, name) => req.user?.role !== 'store' || exactName(req.user.name).test(name || '');
const salesScope = req => req.user?.role === 'store' ? { 'items.storeName': exactName(req.user.name) }
  : req.user?.role === 'packaging' ? { sellFrom: 'Packaging Godown' } : {};

module.exports = { exactName, storeNameFor, ownsStore, salesScope };
