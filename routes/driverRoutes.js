const express = require('express');
const router = express.Router();
const atomicWrite = require('../middleware/atomicWrite');
const { requirePermission, requireAnyPermission } = require('../middleware/authMiddleware');
const driverController = require('../controllers/driverController');

// Driver list lookup is also used in Purchase and Stock dispatch forms
router.get('/', requireAnyPermission(['drivers', 'view'], ['stocks', 'add'], ['purchases', 'add']), driverController.getDrivers);
router.post('/', requirePermission('drivers', 'add'), driverController.createDriver);
router.get('/activity/all', requirePermission('drivers', 'view'), driverController.getAllDriverActivity);
router.delete('/activity/trip/:tripId', requirePermission('drivers', 'delete'), driverController.deleteTrip);
router.get('/:id', requirePermission('drivers', 'view'), driverController.getDriverLedger);
router.put('/:id', requirePermission('drivers', 'edit'), driverController.updateDriver);
router.delete('/:id', requirePermission('drivers', 'delete'), driverController.deleteDriver);

// Driver advance payment sub-routes
router.post('/:id/advance', requirePermission('drivers', 'add'), atomicWrite(driverController.addAdvance));
router.delete('/:id/advance/:advanceId', requirePermission('drivers', 'delete'), atomicWrite(driverController.deleteAdvance));

module.exports = router;
