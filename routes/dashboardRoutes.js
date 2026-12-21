const express = require('express');
const router = express.Router();
const { requirePermission } = require('../middleware/authMiddleware');
const dashboardController = require('../controllers/dashboardController');

router.get('/', requirePermission('dashboard', 'view'), dashboardController.getDashboard);
router.get('/packaging', dashboardController.getPackagingDashboard);

module.exports = router;
