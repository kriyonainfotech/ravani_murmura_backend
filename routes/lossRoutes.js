const express = require('express');
const router = express.Router();
const lossController = require('../controllers/lossController');
const { allowRoles, requirePermission } = require('../middleware/authMiddleware');

// Shared config/pending lookup stays open for stage forms & dashboard banner
router.get('/config', lossController.getConfig);
router.get('/pending-count', lossController.getPendingCount);
router.get('/entries', allowRoles('super_admin', 'store'), requirePermission('waste', 'view'), lossController.getEntries);
router.get('/filters', allowRoles('super_admin', 'store'), requirePermission('waste', 'view'), lossController.getFilterOptions);
router.get('/reports/:type', allowRoles('super_admin', 'store'), requirePermission('waste', 'view'), lossController.getReport);
router.get('/entries/:id/photo', allowRoles('super_admin', 'store'), requirePermission('waste', 'view'), lossController.getPhoto);
router.put('/entries/:id/photo', lossController.setPhoto); // any panel can attach proof

// Changing limits & approving / rejecting follows Waste & Difference edit permission
router.put('/config', allowRoles('super_admin', 'store'), requirePermission('waste', 'edit'), lossController.updateConfig);
router.put('/entries/:id/approve', allowRoles('super_admin', 'store'), requirePermission('waste', 'edit'), lossController.approveEntry);
router.put('/entries/:id/reject', allowRoles('super_admin', 'store'), requirePermission('waste', 'edit'), lossController.rejectEntry);
router.post('/backfill', allowRoles('super_admin', 'store'), requirePermission('waste', 'edit'), lossController.backfill);

module.exports = router;
