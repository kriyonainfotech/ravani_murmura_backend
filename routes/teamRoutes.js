const express = require('express');
const router = express.Router();
const atomicWrite = require('../middleware/atomicWrite');
const { protectSuperAdmin } = require('../middleware/authMiddleware');
const teamController = require('../controllers/teamController');
router.use(protectSuperAdmin);

// 1. Team Members
router.get('/members', teamController.getMembers);
router.post('/members', teamController.createMember);
router.put('/members/:id', teamController.updateMember);
router.delete('/members/:id', teamController.deleteMember);

// 2. Attendance
router.get('/attendance', teamController.getAttendanceByDate);
router.post('/attendance/bulk', teamController.saveAttendanceBulk);
router.post('/attendance/mark', teamController.markSingleAttendance);
router.get('/attendance/monthly-summary', teamController.getMonthlyAttendanceSummary);
router.get('/attendance/member/:memberId', teamController.getMemberMonthlyAttendance);

// 3. Advance (Upad)
router.get('/advances', teamController.getAdvances);
router.get('/advances/balances', teamController.getMemberAdvanceBalances);
router.post('/advances', atomicWrite(teamController.createAdvance));
router.delete('/advances/:id', atomicWrite(teamController.deleteAdvance));

// 4. Salary & Payroll
router.get('/payroll', teamController.getPayroll);
router.post('/payroll/calculate', teamController.calculateMonthlyPayroll);
router.put('/payroll/:id/adjustment', teamController.updatePayrollAdjustment);
router.post('/payroll/:id/pay', atomicWrite(teamController.recordPayrollPayment));

// 5. Monthly Advance & Salary Report Statement
router.get('/monthly-statement', teamController.getMonthlyStatement);

module.exports = router;
