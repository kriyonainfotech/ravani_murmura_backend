const express = require('express');
const router = express.Router();
const { protectSuperAdmin } = require('../middleware/authMiddleware');
const machineSetupController = require('../controllers/machineSetupController');

router.get('/', machineSetupController.getMachines);
router.post('/', protectSuperAdmin, machineSetupController.createMachine);
router.put('/:id', protectSuperAdmin, machineSetupController.updateMachine);
router.delete('/:id', protectSuperAdmin, machineSetupController.deleteMachine);

module.exports = router;
