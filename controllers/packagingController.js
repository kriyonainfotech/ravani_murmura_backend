const PackagingRequest = require('../models/PackagingRequest');
const Stock = require('../models/Stock');
const { buildSplit, splitSummary, recordLoss, removeLoss } = require('../utils/lossLedger');

// Stage 2 of the loss ledger: sent from the shop vs received at the packaging unit
const syncTransferLoss = async (request) => {
  const common = {
    stage: 'GODOWN_TRANSFER', refModel: 'PackagingRequest', refId: request._id, refCode: request.requestId,
    productName: request.productName, stockBatchId: request.stockBatchId, party: request.toAddress || '',
    recordedBy: request.receivedBy || request.createdBy, entryDate: request.receivedAt
  };
  if (request.rawLoss) await recordLoss({ ...common, unit: 'KG', split: request.rawLoss });
  // Only track rolls when rolls were actually sent
  if (request.rollLoss && (request.rollLoss.expectedQty > 0 || request.rollLoss.actualQty > 0)) {
    await recordLoss({ ...common, unit: 'ROLL', split: request.rollLoss });
  }
};

exports.createDispatch = async (req, res) => {
  try {
    const {
      stockId,
      sentQuantity,
      packagingRollQuantity,
      driverId,
      driverName,
      driverMobileNumber,
      tempoNumberPlate,
      driverRatePerKg,
      driverRateUnit,
      driverFreightTotal,
      driverAdvance,
      targetPanelId,
      fromAddress,
      toAddress,
      createdBy
    } = req.body;

    const stock = await Stock.findById(stockId);
    if (!stock) return res.status(404).json({ message: 'Stock not found' });
    
    if (!Number.isFinite(Number(sentQuantity)) || Number(sentQuantity) <= 0 || !Number.isSafeInteger(Number(packagingRollQuantity ?? 0)) || Number(packagingRollQuantity ?? 0) < 0) {
      return res.status(400).json({ message: 'Enter positive weight and a whole roll count' });
    }
    if (stock.remainingQuantity < sentQuantity) {
      return res.status(400).json({ message: 'Insufficient stock quantity' });
    }

    const requestId = `PKG-REQ-${Date.now()}`;

    const newRequest = new PackagingRequest({
      requestId,
      stockId,
      stockBatchId: stock.batchId,
      productName: stock.productName,
      sentQuantity,
      packagingRollQuantity,
      driverId: driverId || null,
      driverName: driverName || '',
      driverMobileNumber: driverMobileNumber || '',
      tempoNumberPlate: tempoNumberPlate || '',
      driverRatePerKg: Number(driverRatePerKg) || 0,
      driverRateUnit: driverRateUnit === 'paise' ? 'paise' : 'rupee',
      driverFreightTotal: Number(driverFreightTotal) || 0,
      driverAdvance: Number(driverAdvance) || 0,
      targetPanelId,
      fromAddress,
      toAddress,
      dispatchedAt: Date.now(),
      createdBy: (req.user && req.user.role !== 'super_admin' ? req.user.name : createdBy) || req.user?.name || 'Admin'
    });

    await newRequest.save();

    stock.remainingQuantity -= sentQuantity;
    stock.inTransitQuantity += sentQuantity;
    await stock.save();

    await newRequest.populate('targetPanelId', 'name email location phone');

    res.status(201).json(newRequest);
  } catch (error) {
    if (error.code === 11000 || error.hasErrorLabel?.('TransientTransactionError')) throw error;
    res.status(500).json({ message: error.message });
  }
};

exports.getRequests = async (req, res) => {
  try {
    let filter = {};
    if (req.query.panelId) {
      filter.targetPanelId = req.query.panelId;
    }
    const requests = await PackagingRequest.find(filter)
      .sort({ createdAt: -1 })
      .populate('targetPanelId', 'name email');
    res.status(200).json(requests);
  } catch (error) {
    if (error.code === 11000 || error.hasErrorLabel?.('TransientTransactionError')) throw error;
    res.status(500).json({ message: error.message });
  }
};

exports.getRequestById = async (req, res) => {
  try {
    const request = await PackagingRequest.findById(req.params.id);
    if (!request) return res.status(404).json({ message: 'Request not found' });
    res.status(200).json(request);
  } catch (error) {
    if (error.code === 11000 || error.hasErrorLabel?.('TransientTransactionError')) throw error;
    res.status(500).json({ message: error.message });
  }
};

exports.receiveRequest = async (req, res) => {
  try {
    const { shortageReason, rawLoss, rollLoss } = req.body;
    const receivedQuantity = Number(req.body.receivedQuantity ?? 0);
    const receivedPackagingRollQuantity = Number(req.body.receivedPackagingRollQuantity ?? 0);

    const request = await PackagingRequest.findById(req.params.id);
    if (!request) return res.status(404).json({ message: 'Request not found' });
    if (req.user?.role === 'packaging' && String(request.targetPanelId) !== String(req.user.id)) {
      return res.status(403).json({ message: 'This transfer belongs to another packaging panel' });
    }
    if (!Number.isFinite(receivedQuantity) || receivedQuantity < 0 || receivedQuantity > request.sentQuantity ||
        !Number.isSafeInteger(receivedPackagingRollQuantity) || receivedPackagingRollQuantity < 0 ||
        receivedPackagingRollQuantity > (request.packagingRollQuantity || 0)) {
      return res.status(400).json({ message: 'Received weight and rolls must be between zero and the quantities sent' });
    }

    if (request.status !== 'IN_TRANSIT') {
      return res.status(400).json({ message: 'Request is already received' });
    }

    // Split each gap into wastage and difference (old clients send one shortageReason for everything)
    const raw = buildSplit({
      expected: request.sentQuantity, actual: receivedQuantity, input: rawLoss,
      mode: 'received', unitLabel: 'KG', legacyReason: shortageReason
    });
    if (raw.error) return res.status(400).json({ message: `Raw material: ${raw.error}` });
    const rolls = buildSplit({
      expected: request.packagingRollQuantity || 0, actual: receivedPackagingRollQuantity, input: rollLoss,
      mode: 'received', unitLabel: 'rolls', legacyReason: shortageReason
    });
    if (rolls.error) return res.status(400).json({ message: `Packaging rolls: ${rolls.error}` });

    const shortageQuantity = request.sentQuantity - receivedQuantity;
    const shortageRollQuantity = (request.packagingRollQuantity || 0) - receivedPackagingRollQuantity;

    request.receivedQuantity = receivedQuantity;
    request.receivedPackagingRollQuantity = receivedPackagingRollQuantity;
    request.shortageQuantity = shortageQuantity;
    request.shortageRollQuantity = shortageRollQuantity;
    request.rawLoss = raw.split;
    request.rollLoss = rolls.split;
    request.shortageReason = [splitSummary(raw.split, 'KG'), splitSummary(rolls.split, 'rolls')].filter(Boolean).join(' | ');
    request.status = (shortageQuantity > 0 || shortageRollQuantity > 0) ? 'RECEIVED_WITH_SHORTAGE' : 'RECEIVED';
    request.receivedAt = Date.now();
    request.receivedBy = req.user?.name || '';

    await request.save();
    await syncTransferLoss(request);

    const stock = await Stock.findById(request.stockId);
    if (!stock || stock.inTransitQuantity + 1e-8 < request.sentQuantity) return res.status(409).json({ message: 'Reconcile the source batch before confirming receipt' });
    if (stock) {
      // Damaged material / rolls received are not usable, so they never enter the godown
      stock.inTransitQuantity -= request.sentQuantity;
      stock.packagingGodownQuantity += receivedQuantity - raw.split.wastageQty;
      stock.packagingRollQuantity += receivedPackagingRollQuantity - rolls.split.wastageQty;
      await stock.save();
    }

    res.status(200).json(request);
  } catch (error) {
    if (error.code === 11000 || error.hasErrorLabel?.('TransientTransactionError')) throw error;
    res.status(500).json({ message: error.message });
  }
};
exports.deleteRequest = async (req, res) => {
  try {
    const MachineRun = require('../models/MachineRun');
    const ReadyStock = require('../models/ReadyStock');
    const PackagingDispatch = require('../models/PackagingDispatch');
    const Sale = require('../models/Sale');
    const roundKg = (n) => Math.round((Number(n) || 0) * 1000) / 1000;

    const request = await PackagingRequest.findById(req.params.id);
    if (!request) return res.status(404).json({ message: 'Request not found' });

    let stock = await Stock.findById(request.stockId);
    if (stock) {
      if (request.status === 'IN_TRANSIT') {
        if (stock.inTransitQuantity + 1e-8 < request.sentQuantity) {
          return res.status(409).json({ message: 'Reconcile the in-transit quantity before deleting this transfer' });
        }
        stock.inTransitQuantity = roundKg(stock.inTransitQuantity - request.sentQuantity);
        stock.remainingQuantity = roundKg(stock.remainingQuantity + request.sentQuantity);
        await stock.save();
      } else {
        // If it was already received
        const usable = (request.receivedQuantity || 0) - (request.rawLoss?.wastageQty || 0);
        const rolls = (request.receivedPackagingRollQuantity || 0) - (request.rollLoss?.wastageQty || 0);
        const activeOnProduct = await MachineRun.find({
          productName: stock.productName, status: { $in: ['RUNNING', 'PAUSED'] }
        });
        const mountedOnProduct = activeOnProduct.reduce((sum, run) => sum + (run.mountedRolls?.length || 0), 0);
        const hasFree =
          stock.packagingGodownQuantity - stock.packagingGodownReservedQuantity + 1e-8 >= usable &&
          stock.packagingRollQuantity - mountedOnProduct >= rolls;

        if (!hasFree) {
          // Safe cascade: if linked machine runs have ZERO dispatches and ZERO sales, reverse them automatically
          const linkedRuns = await MachineRun.find({
            $or: [
              { stockId: stock._id },
              { 'batchAllocations.stockId': stock._id },
              { 'consumedAllocations.stockId': stock._id }
            ]
          });
          if (!linkedRuns.length) {
            return res.status(409).json({ message: 'This transfer is already used or reserved by production' });
          }

          // Check every linked completed run for downstream dispatches or sales before modifying anything
          const runReadyMap = new Map();
          for (const run of linkedRuns) {
            if (run.status === 'COMPLETED') {
              if (!Array.isArray(run.consumedAllocations)) {
                return res.status(409).json({ message: `Older machine run ${run.runId} must be reconciled before deleting this transfer` });
              }
              const readyBatches = await ReadyStock.find({ machineRunId: run._id });
              const ids = readyBatches.map(b => b._id);
              if (ids.length > 0) {
                const existingDispatch = await PackagingDispatch.findOne({ readyStockId: { $in: ids } }).select('dispatchId').lean();
                if (existingDispatch) {
                  return res.status(409).json({
                    message: `Cannot delete: challan ${existingDispatch.dispatchId} still exists for this batch. Delete it from Sales & Billing first.`
                  });
                }
                const existingSale = await Sale.findOne({
                  items: { $elemMatch: { inventorySourceId: { $in: ids }, inventoryType: 'ReadyStock' } }
                }).select('saleId').lean();
                if (existingSale) {
                  return res.status(409).json({
                    message: `Cannot delete: direct sale ${existingSale.saleId} exists for this batch. Delete that sale first.`
                  });
                }
              }
              runReadyMap.set(String(run._id), ids);
            }
          }

          // Reverse linked runs inside this atomic transaction
          for (const run of linkedRuns) {
            if (['RUNNING', 'PAUSED'].includes(run.status)) {
              if (run.batchAllocations && run.batchAllocations.length > 0) {
                for (const alloc of run.batchAllocations) {
                  const s = await Stock.findById(alloc.stockId);
                  if (s) {
                    s.packagingGodownReservedQuantity = roundKg(Math.max(0, (s.packagingGodownReservedQuantity || 0) - alloc.quantity));
                    await s.save();
                  }
                }
              } else {
                const reservedStock = await Stock.findById(run.stockId);
                if (reservedStock) {
                  reservedStock.packagingGodownReservedQuantity = roundKg(Math.max(0, (reservedStock.packagingGodownReservedQuantity || 0) - (run.plannedRawQuantity || 0)));
                  await reservedStock.save();
                }
              }
            } else if (run.status === 'COMPLETED') {
              for (const alloc of run.consumedAllocations || []) {
                const s = await Stock.findById(alloc.stockId);
                if (!s) {
                  return res.status(409).json({ message: 'Source stock batch missing while reversing machine run' });
                }
                s.packagingGodownQuantity = roundKg(s.packagingGodownQuantity + (alloc.quantity || 0));
                s.packagingGodownConsumedQuantity = roundKg(Math.max(0, (s.packagingGodownConsumedQuantity || 0) - (alloc.quantity || 0)));
                s.packagingRollQuantity = (s.packagingRollQuantity || 0) + (alloc.rolls || 0);
                s.packagingRollConsumedQuantity = Math.max(0, (s.packagingRollConsumedQuantity || 0) - (alloc.rolls || 0));
                await s.save();
              }
              const ids = runReadyMap.get(String(run._id)) || [];
              if (ids.length > 0) await ReadyStock.deleteMany({ _id: { $in: ids } });
            }
            await MachineRun.findByIdAndDelete(run._id);
            await removeLoss(run._id);
          }

          // Re-read stock and remaining active runs on this product after reversal
          stock = await Stock.findById(request.stockId);
          const remainingActive = await MachineRun.find({
            productName: stock.productName, status: { $in: ['RUNNING', 'PAUSED'] }
          });
          const remainingMounted = remainingActive.reduce((sum, r) => sum + (r.mountedRolls?.length || 0), 0);
          if (stock.packagingGodownQuantity - stock.packagingGodownReservedQuantity + 1e-8 < usable ||
              stock.packagingRollQuantity - remainingMounted < rolls) {
            return res.status(409).json({ message: 'Insufficient godown stock or rolls left to reverse this transfer' });
          }
        }

        stock.packagingGodownQuantity = roundKg(Math.max(0, stock.packagingGodownQuantity - usable));
        stock.packagingRollQuantity = Math.max(0, stock.packagingRollQuantity - rolls);
        stock.remainingQuantity = roundKg(stock.remainingQuantity + request.sentQuantity);
        await stock.save();
      }
    }

    await PackagingRequest.findByIdAndDelete(req.params.id);
    await removeLoss(request._id);
    res.status(200).json({ message: 'Request deleted successfully' });
  } catch (error) {
    if (error.code === 11000 || error.hasErrorLabel?.('TransientTransactionError')) throw error;
    res.status(500).json({ message: error.message });
  }
};

exports.getGodownStock = async (req, res) => {
  try {
    const stock = await Stock.find({ $or: [{ packagingGodownQuantity: { $gt: 0 } }, { packagingRollQuantity: { $gt: 0 } }] });
    res.status(200).json(stock);
  } catch (error) {
    if (error.code === 11000 || error.hasErrorLabel?.('TransientTransactionError')) throw error;
    res.status(500).json({ message: error.message });
  }
};




exports.getGodownHistory = async (req, res) => {
  try {
    const stock = await Stock.find({ 
      packagingGodownQuantity: { $lte: 0, $exists: true }, packagingGodownConsumedQuantity: { $gt: 0 }
    }).sort({ updatedAt: -1 });
    res.status(200).json(stock);
  } catch (error) {
    if (error.code === 11000 || error.hasErrorLabel?.('TransientTransactionError')) throw error;
    res.status(500).json({ message: error.message });
  }
};

