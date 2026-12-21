const express = require('express');
const router = express.Router();
const atomicWrite = require('../middleware/atomicWrite');
const { protectSuperAdmin } = require('../middleware/authMiddleware');
const saleController = require('../controllers/saleController');

router.get('/available-stock', saleController.getAvailableStockForSale);
router.get('/store-inventory', saleController.getStoreInventory);
router.put('/store-stock/:id', protectSuperAdmin, atomicWrite(saleController.updateShopStock));
router.delete('/store-stock/:id', protectSuperAdmin, atomicWrite(saleController.deleteShopStock));
router.put('/confirm-dispatch/:id', atomicWrite(saleController.confirmDispatchReceived));
router.get('/stats', saleController.getSalesStats);
router.get('/customers', saleController.getCustomers);
router.get('/', saleController.getSales);
router.get('/:id', saleController.getSaleById);
router.post('/', atomicWrite(saleController.createSale));
router.delete('/:id', protectSuperAdmin, atomicWrite(saleController.deleteSale));

module.exports = router;
