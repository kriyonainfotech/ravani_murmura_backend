const express = require('express');
const router = express.Router();
const atomicWrite = require('../middleware/atomicWrite');
const { protectSuperAdmin } = require('../middleware/authMiddleware');
const financeController = require('../controllers/financeController');

router.get('/sale-book', financeController.getSaleBook);
router.get('/purchase-book', financeController.getPurchaseBook);
router.get('/party-dues', financeController.getPartyDues);

router.get('/payments', financeController.getPayments);
router.post('/payments', atomicWrite(financeController.createPayment));
router.delete('/payments/:id', protectSuperAdmin, atomicWrite(financeController.deletePayment));

router.get('/accounts', financeController.getAccounts);
router.put('/accounts/opening', protectSuperAdmin, financeController.setOpeningBalances);
router.get('/accounts/:name/ledger', financeController.getAccountLedger);

router.get('/expense-categories', financeController.getExpenseCategories);
router.get('/expenses', financeController.getExpenses);
router.post('/expenses', atomicWrite(financeController.createExpense));
router.delete('/expenses/:id', protectSuperAdmin, atomicWrite(financeController.deleteExpense));

module.exports = router;
