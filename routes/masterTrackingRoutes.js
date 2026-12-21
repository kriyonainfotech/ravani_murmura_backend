const express = require('express');
const router = express.Router();
const atomicWrite = require('../middleware/atomicWrite');
const { requirePermission } = require('../middleware/authMiddleware');
const trackingController = require('../controllers/trackingController');

// Per-store access enforced on Live Tracking
router.get('/master', requirePermission('tracking', 'view'), trackingController.getMasterTracking);

router.put('/master/:batchId', requirePermission('tracking', 'edit'), atomicWrite(trackingController.updateBatch));
router.delete('/master/:batchId', requirePermission('tracking', 'delete'), atomicWrite(trackingController.deleteBatch));

module.exports = router;

