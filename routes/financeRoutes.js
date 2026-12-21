const express = require('express');
const router = express.Router();
const atomicWrite = require('../middleware/atomicWrite');
const { requirePermission } = require('../middleware/authMiddleware');
const financeController = require('../controllers/financeController');

router.get('/sale-book', requirePermission('finance', 'view'), financeController.getSaleBook);
router.get('/purchase-book', requirePermission('finance', 'view'), financeController.getPurchaseBook);
router.get('/party-dues', requirePermission('finance', 'view'), financeController.getPartyDues);

router.get('/payments', requirePermission('finance', 'view'), financeController.getPayments);
router.post('/payments', requirePermission('finance', 'add'), atomicWrite(financeController.createPayment));
router.delete('/payments/:id', requirePermission('finance', 'delete'), atomicWrite(financeController.deletePayment));

router.get('/accounts', requirePermission('finance', 'view'), financeController.getAccounts);
router.put('/accounts/opening', requirePermission('finance', 'edit'), financeController.setOpeningBalances);
router.get('/accounts/:name/ledger', requirePermission('finance', 'view'), financeController.getAccountLedger);

router.get('/expense-categories', requirePermission('finance', 'view'), financeController.getExpenseCategories);
router.get('/expenses', requirePermission('finance', 'view'), financeController.getExpenses);
router.post('/expenses', requirePermission('finance', 'add'), atomicWrite(financeController.createExpense));
router.delete('/expenses/:id', requirePermission('finance', 'delete'), atomicWrite(financeController.deleteExpense));

module.exports = router;
