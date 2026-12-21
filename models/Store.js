const mongoose = require('mongoose');
const { buildDefaultPermissions } = require('../utils/storePermissions');

const modulePermissionSchema = new mongoose.Schema({
  view: { type: Boolean, default: false },
  add: { type: Boolean, default: false },
  edit: { type: Boolean, default: false },
  delete: { type: Boolean, default: false }
}, { _id: false });

const storeSchema = new mongoose.Schema({
  name: {
    type: String,
    required: true
  },
  email: {
    type: String,
    required: true,
    unique: true
  },
  password: {
    type: String,
    required: true
  },
  mobileNumber: {
    type: String,
    required: true
  },
  isActive: {
    type: Boolean,
    default: true
  },
  role: {
    type: String,
    default: 'store'
  },
  permissions: {
    dashboard: { type: modulePermissionSchema, default: () => ({ view: true }) },
    tracking: { type: modulePermissionSchema, default: () => ({}) },
    products: { type: modulePermissionSchema, default: () => ({}) },
    purchases: { type: modulePermissionSchema, default: () => ({}) },
    stocks: { type: modulePermissionSchema, default: () => ({}) },
    packagingReceive: { type: modulePermissionSchema, default: () => ({}) },
    sales: { type: modulePermissionSchema, default: () => ({ view: true, add: true, edit: false, delete: false }) },
    waste: { type: modulePermissionSchema, default: () => ({}) },
    finance: { type: modulePermissionSchema, default: () => ({}) },
    team: { type: modulePermissionSchema, default: () => ({}) },
    drivers: { type: modulePermissionSchema, default: () => ({}) },
    packagingPanels: { type: modulePermissionSchema, default: () => ({}) },
    stores: { type: modulePermissionSchema, default: () => ({}) },
    auditLog: { type: modulePermissionSchema, default: () => ({}) },
    settings: { type: modulePermissionSchema, default: () => ({}) }
  }
}, { timestamps: true });

storeSchema.pre('save', function () {
  if (!this.permissions) this.permissions = buildDefaultPermissions();
});

module.exports = mongoose.model('Store', storeSchema);
