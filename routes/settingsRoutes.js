
const express = require('express');
const router = express.Router();
const { allowRoles, requirePermission, requireAnyPermission } = require('../middleware/authMiddleware');
const settingsController = require('../controllers/settingsController');

// Shared product lookups also needed by Sales / Purchase / Stock dropdowns
router.get('/products', requireAnyPermission(['products', 'view'], ['sales', 'view'], ['purchases', 'view'], ['stocks', 'view'], ['settings', 'view']), settingsController.getProducts);
router.post('/products', allowRoles('super_admin', 'store'), requirePermission('products', 'add'), settingsController.addProduct);
router.put('/products/:id', allowRoles('super_admin', 'store'), requirePermission('products', 'edit'), settingsController.updateProduct);
router.delete('/products/:id', allowRoles('super_admin', 'store'), requirePermission('products', 'delete'), settingsController.deleteProduct);

router.post('/recalculate-costs', allowRoles('super_admin', 'store'), requirePermission('settings', 'edit'), settingsController.recalculateCosts);

router.get('/distinct-products', requireAnyPermission(['products', 'view'], ['sales', 'view'], ['purchases', 'view'], ['stocks', 'view'], ['settings', 'view']), settingsController.getDistinctProducts);
module.exports = router;
