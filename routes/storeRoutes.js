const express = require('express');
const router = express.Router();
const { allowRoles, protectSuperAdmin, requirePermission } = require('../middleware/authMiddleware');
const storeController = require('../controllers/storeController');

// In a real app we'd add an auth middleware here to ensure only Super Admin can access these routes
// router.use(authMiddleware); // Assuming super admin auth middleware

router.get('/my-access', storeController.getMyAccess);
router.get('/permission-modules', protectSuperAdmin, storeController.getPermissionModules);
router.post('/', allowRoles('super_admin', 'store'), requirePermission('stores', 'add'), storeController.createStore);
router.get('/', allowRoles('super_admin', 'store'), requirePermission('stores', 'view'), storeController.getStores);
// Changing access permissions always stays Super Admin only so stores cannot escalate themselves
router.put('/:id/permissions', protectSuperAdmin, storeController.updateStorePermissions);
router.put('/:id', allowRoles('super_admin', 'store'), requirePermission('stores', 'edit'), storeController.updateStore);
router.put('/:id/password', allowRoles('super_admin', 'store'), requirePermission('stores', 'edit'), storeController.changePassword);
router.delete('/:id', allowRoles('super_admin', 'store'), requirePermission('stores', 'delete'), storeController.deleteStore);

module.exports = router;
