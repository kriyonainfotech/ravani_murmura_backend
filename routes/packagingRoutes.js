const express = require('express');
const router = express.Router();
const atomicWrite = require('../middleware/atomicWrite');
const packagingController = require('../controllers/packagingController');
const { allowRoles, requirePermission } = require('../middleware/authMiddleware');

router.post('/dispatch', allowRoles('super_admin', 'store'), requirePermission('stocks', 'add'), atomicWrite(packagingController.createDispatch));
router.get('/requests', requirePermission('packagingReceive', 'view'), packagingController.getRequests);
router.get('/requests/:id', requirePermission('packagingReceive', 'view'), packagingController.getRequestById);
router.put('/requests/:id/receive', allowRoles('super_admin', 'packaging', 'store'), requirePermission('packagingReceive', 'edit'), atomicWrite(packagingController.receiveRequest));
router.delete('/requests/:id', allowRoles('super_admin', 'store'), requirePermission('packagingReceive', 'delete'), atomicWrite(packagingController.deleteRequest));

router.get('/godown', packagingController.getGodownStock);
router.get('/godown/history', packagingController.getGodownHistory);

module.exports = router;
