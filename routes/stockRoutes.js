const express = require('express');
const router = express.Router();
const atomicWrite = require('../middleware/atomicWrite');
const { protectSuperAdmin } = require('../middleware/authMiddleware');
const stockController = require('../controllers/stockController');

router.get('/', stockController.getStocks);
router.get('/costing', stockController.getCostingReport);
router.get('/:id', stockController.getStockById);
router.get('/product/:productName', stockController.getStocksByProduct);
router.put('/:id', protectSuperAdmin, stockController.updateStock);
router.delete('/:id', protectSuperAdmin, atomicWrite(stockController.deleteStock));

module.exports = router;
