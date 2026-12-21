const express = require('express');
const router = express.Router();
const atomicWrite = require('../middleware/atomicWrite');
const { allowRoles, requirePermission } = require('../middleware/authMiddleware');
const teamController = require('../controllers/teamController');

router.use(allowRoles('super_admin', 'store'));

// 1. Team Members
router.get('/members', requirePermission('team', 'view'), teamController.getMembers);
router.post('/members', requirePermission('team', 'add'), teamController.createMember);
router.put('/members/:id', requirePermission('team', 'edit'), teamController.updateMember);
router.delete('/members/:id', requirePermission('team', 'delete'), teamController.deleteMember);

// 2. Attendance
router.get('/attendance', requirePermission('team', 'view'), teamController.getAttendanceByDate);
router.post('/attendance/bulk', requirePermission('team', 'edit'), teamController.saveAttendanceBulk);
router.post('/attendance/mark', requirePermission('team', 'edit'), teamController.markSingleAttendance);
router.get('/attendance/monthly-summary', requirePermission('team', 'view'), teamController.getMonthlyAttendanceSummary);
router.get('/attendance/member/:memberId', requirePermission('team', 'view'), teamController.getMemberMonthlyAttendance);

// 3. Advance (Upad)
router.get('/advances', requirePermission('team', 'view'), teamController.getAdvances);
router.get('/advances/balances', requirePermission('team', 'view'), teamController.getMemberAdvanceBalances);
router.post('/advances', requirePermission('team', 'add'), atomicWrite(teamController.createAdvance));
router.delete('/advances/:id', requirePermission('team', 'delete'), atomicWrite(teamController.deleteAdvance));

// 4. Salary & Payroll
router.get('/payroll', requirePermission('team', 'view'), teamController.getPayroll);
router.post('/payroll/calculate', requirePermission('team', 'edit'), teamController.calculateMonthlyPayroll);
router.put('/payroll/:id/adjustment', requirePermission('team', 'edit'), teamController.updatePayrollAdjustment);
router.post('/payroll/:id/pay', requirePermission('team', 'edit'), atomicWrite(teamController.recordPayrollPayment));

// 5. Monthly Advance & Salary Report Statement
router.get('/monthly-statement', requirePermission('team', 'view'), teamController.getMonthlyStatement);

module.exports = router;
