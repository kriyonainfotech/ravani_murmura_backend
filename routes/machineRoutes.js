const express = require('express');
const router = express.Router();
const atomicWrite = require('../middleware/atomicWrite');
const { protectSuperAdmin, allowRoles } = require('../middleware/authMiddleware');
const machineController = require('../controllers/machineController');
router.use(allowRoles('super_admin', 'packaging'));

router.post('/start', atomicWrite(machineController.startMachine));
router.get('/active', machineController.getActiveRuns);
router.post('/:id/mount-roll', atomicWrite(machineController.mountRoll));
router.get('/history', machineController.getRunHistory);
router.get('/history/stock/:stockId', machineController.getRunHistoryByStock);
router.get('/history/product/:productName', machineController.getRunHistoryByProduct);
router.put('/:id/complete', atomicWrite(machineController.completeRun));
router.put('/:id/cancel', atomicWrite(machineController.cancelRun));
router.put('/:id/pause', atomicWrite(machineController.pauseRun));
router.put('/:id/resume', atomicWrite(machineController.resumeRun));


router.put('/:id', protectSuperAdmin, atomicWrite(machineController.updateRun));
router.delete('/:id', protectSuperAdmin, atomicWrite(machineController.deleteRun));
module.exports = router;

