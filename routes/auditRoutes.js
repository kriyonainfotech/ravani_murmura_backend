const express = require('express');
const router = express.Router();
const { allowRoles, requirePermission } = require('../middleware/authMiddleware');
const auditController = require('../controllers/auditController');

// Read-only: the audit log is never edited or deleted from the app
router.get('/', allowRoles('super_admin', 'store'), requirePermission('auditLog', 'view'), auditController.getLogs);
router.get('/batch/:batchId', auditController.getBatchTimeline);

module.exports = router;
