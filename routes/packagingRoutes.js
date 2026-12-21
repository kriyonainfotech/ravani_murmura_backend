const express = require('express');
const router = express.Router();
const atomicWrite = require('../middleware/atomicWrite');
const packagingController = require('../controllers/packagingController');
const { allowRoles, protectSuperAdmin } = require('../middleware/authMiddleware');

router.post('/dispatch', allowRoles('super_admin', 'store'), atomicWrite(packagingController.createDispatch));
router.get('/requests', packagingController.getRequests);
router.get('/requests/:id', packagingController.getRequestById);
router.put('/requests/:id/receive', allowRoles('super_admin', 'packaging'), atomicWrite(packagingController.receiveRequest));
router.delete('/requests/:id', protectSuperAdmin, atomicWrite(packagingController.deleteRequest));

router.get('/godown', packagingController.getGodownStock);
router.get('/godown/history', packagingController.getGodownHistory);

module.exports = router;
