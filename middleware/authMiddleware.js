const jwt = require('jsonwebtoken');
const { requestContext } = require('../utils/requestContext');
const { normalizePermissions, MODULE_MAP } = require('../utils/storePermissions');

const readToken = (req) => {
  const h = req.headers.authorization;
  if (!h || !h.startsWith('Bearer')) return null;
  return h.split(' ')[1] || null;
};

// Display name & permissions of the logged-in person
const userDetailsFor = async (decoded) => {
  try {
    const id = decoded.id || decoded.userId || decoded.storeId;
    if (decoded.role === 'store') {
      const s = await require('../models/Store').findById(id).select('name isActive permissions').lean();
      if (!s) return { name: 'Store', isActive: false, permissions: normalizePermissions(null) };
      return {
        name: s.name || 'Store',
        isActive: s.isActive !== false,
        permissions: normalizePermissions(s.permissions)
      };
    }
    if (decoded.role === 'packaging') {
      const p = await require('../models/PackagingPanel').findById(id).select('name isActive').lean();
      return { name: p?.name || 'Packaging', isActive: p ? p.isActive !== false : false };
    }
    return { name: 'Admin', isActive: true };
  } catch {
    return { name: decoded.role || 'Unknown', isActive: true, permissions: decoded.role === 'store' ? normalizePermissions(null) : undefined };
  }
};

// Any logged-in panel (super admin, store, packaging)
const protect = async (req, res, next) => {
  const token = readToken(req);
  if (!token) return res.status(401).json({ success: false, message: 'Not authorized, no token' });

  let decoded;
  try {
    decoded = jwt.verify(token, process.env.JWT_SECRET);
  } catch (error) {
    return res.status(401).json({ success: false, message: 'Not authorized, token failed' });
  }

  const details = await userDetailsFor(decoded);
  if ((decoded.role === 'store' || decoded.role === 'packaging') && details.isActive === false) {
    return res.status(403).json({ success: false, message: 'Your account is deactivated. Please contact admin.' });
  }

  req.user = {
    ...decoded,
    id: decoded.id || decoded.userId || decoded.storeId,
    name: details.name,
    ...(decoded.role === 'store' ? { permissions: details.permissions } : {})
  };
  // Every DB change made while serving this request is logged with this user
  requestContext.run({ user: req.user, path: req.originalUrl, method: req.method }, () => next());
};

const protectSuperAdmin = (req, res, next) => {
  const finish = () => {
    if (req.user?.role !== 'super_admin') {
      return res.status(403).json({ success: false, message: 'Only Super Admin can do this' });
    }
    next();
  };
  // Already verified by protect()
  if (req.user) return finish();
  protect(req, res, finish);
};

const allowRoles = (...roles) => (req, res, next) => {
  if (!roles.includes(req.user?.role)) return res.status(403).json({ message: 'This action is unavailable for your role' });
  next();
};

// Granular permission guard:
// - super_admin: always allowed
// - store: must have permissions[moduleKey][action] === true
// - packaging: left untouched unless restricted separately by allowRoles
const requirePermission = (moduleKey, action = 'view') => (req, res, next) => {
  if (req.user?.role === 'super_admin') return next();
  if (req.user?.role === 'store') {
    const perms = req.user.permissions || normalizePermissions(null);
    if (perms[moduleKey]?.[action]) return next();
    const label = MODULE_MAP[moduleKey]?.label || moduleKey;
    return res.status(403).json({
      success: false,
      message: `Access denied: you do not have "${action}" permission for ${label}`
    });
  }
  return next();
};

// Allow store access if ANY of the listed (moduleKey, action) pairs is granted (for shared lookups like product rates)
const requireAnyPermission = (...pairs) => (req, res, next) => {
  if (req.user?.role === 'super_admin') return next();
  if (req.user?.role === 'store') {
    const perms = req.user.permissions || normalizePermissions(null);
    const allowed = pairs.some(([mod, act = 'view']) => Boolean(perms[mod]?.[act]));
    if (allowed) return next();
    return res.status(403).json({
      success: false,
      message: 'Access denied: you do not have permission for this resource'
    });
  }
  return next();
};

module.exports = { protect, protectSuperAdmin, allowRoles, requirePermission, requireAnyPermission };
