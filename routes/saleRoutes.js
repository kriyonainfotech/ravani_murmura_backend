const express = require('express');
const router = express.Router();
const atomicWrite = require('../middleware/atomicWrite');
const { requirePermission } = require('../middleware/authMiddleware');
const saleController = require('../controllers/saleController');

router.get('/available-stock', requirePermission('sales', 'view'), saleController.getAvailableStockForSale);
router.get('/store-inventory', requirePermission('sales', 'view'), saleController.getStoreInventory);
router.put('/store-stock/:id', requirePermission('sales', 'edit'), atomicWrite(saleController.updateShopStock));
router.delete('/store-stock/:id', requirePermission('sales', 'delete'), atomicWrite(saleController.deleteShopStock));
router.put('/confirm-dispatch/:id', requirePermission('sales', 'add'), atomicWrite(saleController.confirmDispatchReceived));
router.get('/stats', requirePermission('sales', 'view'), saleController.getSalesStats);
router.get('/customers', requirePermission('sales', 'view'), saleController.getCustomers);
router.get('/', requirePermission('sales', 'view'), saleController.getSales);
router.get('/:id', requirePermission('sales', 'view'), saleController.getSaleById);
router.post('/', requirePermission('sales', 'add'), atomicWrite(saleController.createSale));
router.delete('/:id', requirePermission('sales', 'delete'), atomicWrite(saleController.deleteSale));

module.exports = router;
