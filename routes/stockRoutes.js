const express = require('express');
const router = express.Router();
const atomicWrite = require('../middleware/atomicWrite');
const { requirePermission, requireAnyPermission } = require('../middleware/authMiddleware');
const stockController = require('../controllers/stockController');

router.get('/', requirePermission('stocks', 'view'), stockController.getStocks);
// Costing lookup is also used inside Sales billing modal
router.get('/costing', requireAnyPermission(['stocks', 'view'], ['sales', 'view'], ['products', 'view']), stockController.getCostingReport);
router.get('/:id', requirePermission('stocks', 'view'), stockController.getStockById);
router.get('/product/:productName', requirePermission('stocks', 'view'), stockController.getStocksByProduct);
router.put('/:id', requirePermission('stocks', 'edit'), stockController.updateStock);
router.delete('/:id', requirePermission('stocks', 'delete'), atomicWrite(stockController.deleteStock));

module.exports = router;
