const express = require('express');
const router = express.Router();
const atomicWrite = require('../middleware/atomicWrite');
const { protectSuperAdmin, allowRoles } = require('../middleware/authMiddleware');
const dispatchController = require('../controllers/dispatchController');
router.use(allowRoles('super_admin', 'packaging'));

router.post('/', atomicWrite(dispatchController.createReadyDispatch));
router.get('/', dispatchController.getDispatches);
router.get('/next-challan-id', dispatchController.getNextChallanIdEndpoint);
router.get('/ready-stock', dispatchController.getReadyStock);
router.get('/ready-stock/all', dispatchController.getAllReadyStock);
router.get('/history/:id', dispatchController.getDispatchHistoryByReadyStock);


router.put('/ready-stock/:id', protectSuperAdmin, atomicWrite(dispatchController.updateReadyStock));
router.delete('/ready-stock/:id', protectSuperAdmin, atomicWrite(dispatchController.deleteReadyStock));

router.put('/:id', protectSuperAdmin, atomicWrite(dispatchController.updateDispatch));
router.delete('/:id', protectSuperAdmin, atomicWrite(dispatchController.deleteDispatch));
module.exports = router;



