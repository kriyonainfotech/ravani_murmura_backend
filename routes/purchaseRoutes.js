const express = require('express');
const router = express.Router();
const atomicWrite = require('../middleware/atomicWrite');
const { requirePermission } = require('../middleware/authMiddleware');
const purchaseController = require('../controllers/purchaseController');

router.get('/', requirePermission('purchases', 'view'), purchaseController.getPurchases);
router.post('/', requirePermission('purchases', 'add'), atomicWrite(purchaseController.addPurchase));
router.delete('/:id', requirePermission('purchases', 'delete'), atomicWrite(purchaseController.deletePurchase));
router.patch('/:id/status', requirePermission('purchases', 'edit'), atomicWrite(purchaseController.updatePurchaseStatus));

router.put('/:id', requirePermission('purchases', 'edit'), atomicWrite(purchaseController.updatePurchase));

module.exports = router;
