const express = require('express');
const router = express.Router();
const { requirePermission, requireAnyPermission } = require('../middleware/authMiddleware');
const packagingPanelController = require('../controllers/packagingPanelController');

router.post('/', requirePermission('packagingPanels', 'add'), packagingPanelController.createPanel);
// Also readable when dispatching stock to a packaging unit
router.get('/', requireAnyPermission(['packagingPanels', 'view'], ['stocks', 'add'], ['stocks', 'view']), packagingPanelController.getPanels);
router.put('/:id', requirePermission('packagingPanels', 'edit'), packagingPanelController.updatePanel);
router.put('/:id/password', requirePermission('packagingPanels', 'edit'), packagingPanelController.changePassword);
router.delete('/:id', requirePermission('packagingPanels', 'delete'), packagingPanelController.deletePanel);

module.exports = router;
