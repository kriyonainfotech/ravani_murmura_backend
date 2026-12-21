const Stock = require('../models/Stock');
const PackagingRequest = require('../models/PackagingRequest');
const MachineRun = require('../models/MachineRun');
const ReadyStock = require('../models/ReadyStock');
const PackagingDispatch = require('../models/PackagingDispatch');
const ShopStock = require('../models/ShopStock');
const Sale = require('../models/Sale');
const { removeLoss } = require('./lossLedger');

const roundKg = (n) => Math.round((Number(n) || 0) * 1000) / 1000;
const near = (a, b) => Math.abs(Number(a) - Number(b)) < 1e-8;

// Derive raw + roll allocations for both new runs (consumedAllocations) and older runs
const allocationsOfRun = (run) => {
  if (Array.isArray(run?.consumedAllocations) && run.consumedAllocations.length > 0) {
    return run.consumedAllocations;
  }
  const totalRolls = Number(run?.actualRollsConsumed) || 0;
  const totalRaw = Number(run?.actualRawConsumed) || Number(run?.plannedRawQuantity) || 0;
  if (Array.isArray(run?.batchAllocations) && run.batchAllocations.length > 0) {
    let remainingRaw = totalRaw;
    return run.batchAllocations.map((alloc, idx) => {
      const qty = Math.min(Math.max(0, remainingRaw), Number(alloc.quantity) || 0);
      remainingRaw = roundKg(remainingRaw - qty);
      return {
        stockId: alloc.stockId,
        batchId: alloc.batchId,
        quantity: qty,
        rolls: idx === 0 ? totalRolls : 0
      };
    });
  }
  return run?.stockId ? [{ stockId: run.stockId, quantity: totalRaw, rolls: totalRolls }] : [];
};

/**
 * Safely deletes a Stock batch and all downstream unsold records in reverse order:
 *   ShopStock -> PackagingDispatch -> ReadyStock -> MachineRun -> PackagingRequest -> Stock
 *
 * Refuses (returns { error }) if ANY sale bill exists or ANY store quantity has already been sold.
 * Call inside an atomicWrite MongoDB transaction so any error rolls back completely.
 */
const cascadeDeleteStockBatch = async (stock) => {
  if (!stock) return { error: null, deleted: {} };

  const stockId = stock._id;
  const stockIdStr = String(stockId);

  // 1. Linked transfers
  const requests = await PackagingRequest.find({ stockId });

  // 2. Linked machine runs (primary, reserved, or consumed allocation)
  const runs = await MachineRun.find({
    $or: [
      { stockId },
      { 'batchAllocations.stockId': stockId },
      { 'consumedAllocations.stockId': stockId }
    ]
  });
  const runIds = runs.map(r => r._id);

  // 3. Linked ready stock batches
  const readyBatches = runIds.length > 0
    ? await ReadyStock.find({ machineRunId: { $in: runIds } })
    : [];
  const readyIds = readyBatches.map(b => b._id);

  // 4. Linked dispatches and store stocks
  const dispatches = readyIds.length > 0
    ? await PackagingDispatch.find({ readyStockId: { $in: readyIds } })
    : [];
  const dispatchIds = dispatches.map(d => d._id);

  const shopStocks = (readyIds.length > 0 || dispatchIds.length > 0)
    ? await ShopStock.find({
      $or: [
        ...(dispatchIds.length > 0 ? [{ dispatchId: { $in: dispatchIds } }] : []),
        ...(readyIds.length > 0 ? [{ readyStockId: { $in: readyIds } }] : [])
      ]
    })
    : [];
  const shopIds = shopStocks.map(s => s._id);

  // 5. Safety check: block if ANY sale references these ready or store stocks
  const sourceIds = [...readyIds, ...shopIds];
  if (sourceIds.length > 0) {
    const linkedSale = await Sale.findOne({ 'items.inventorySourceId': { $in: sourceIds } })
      .select('saleId').lean();
    if (linkedSale) {
      return {
        error: `Cannot delete: sale bill ${linkedSale.saleId} exists for this batch. Delete that sale first.`
      };
    }
  }

  for (const s of shopStocks) {
    if (!near(s.availableWeightKg, s.totalWeightKg) || !near(s.availablePackets, s.totalPackets)) {
      return {
        error: 'Cannot delete: some quantity from a linked store challan has already been sold.'
      };
    }
  }

  // 6. Reverse any OTHER stock batches touched by mixed-batch runs
  for (const run of runs) {
    if (['RUNNING', 'PAUSED'].includes(run.status)) {
      const allocs = run.batchAllocations && run.batchAllocations.length > 0
        ? run.batchAllocations
        : [{ stockId: run.stockId, quantity: run.plannedRawQuantity || 0 }];
      for (const alloc of allocs) {
        if (!alloc.stockId || String(alloc.stockId) === stockIdStr) continue;
        const other = await Stock.findById(alloc.stockId);
        if (other) {
          other.packagingGodownReservedQuantity = roundKg(Math.max(0, (other.packagingGodownReservedQuantity || 0) - (alloc.quantity || 0)));
          await other.save();
        }
      }
    } else if (run.status === 'COMPLETED') {
      for (const alloc of allocationsOfRun(run)) {
        if (!alloc.stockId || String(alloc.stockId) === stockIdStr) continue;
        const other = await Stock.findById(alloc.stockId);
        if (other) {
          other.packagingGodownQuantity = roundKg(other.packagingGodownQuantity + (alloc.quantity || 0));
          other.packagingGodownConsumedQuantity = roundKg(Math.max(0, (other.packagingGodownConsumedQuantity || 0) - (alloc.quantity || 0)));
          other.packagingRollQuantity = (other.packagingRollQuantity || 0) + (alloc.rolls || 0);
          other.packagingRollConsumedQuantity = Math.max(0, (other.packagingRollConsumedQuantity || 0) - (alloc.rolls || 0));
          await other.save();
        }
      }
    }
  }

  // 7. Delete downstream records in reverse order (along with loss entries)
  for (const d of dispatches) {
    await removeLoss(d._id);
  }
  if (shopIds.length > 0) await ShopStock.deleteMany({ _id: { $in: shopIds } });
  if (dispatchIds.length > 0) await PackagingDispatch.deleteMany({ _id: { $in: dispatchIds } });
  if (readyIds.length > 0) await ReadyStock.deleteMany({ _id: { $in: readyIds } });

  for (const r of runs) {
    await removeLoss(r._id);
  }
  if (runIds.length > 0) await MachineRun.deleteMany({ _id: { $in: runIds } });

  for (const req of requests) {
    await removeLoss(req._id);
  }
  if (requests.length > 0) await PackagingRequest.deleteMany({ _id: { $in: requests.map(r => r._id) } });

  await Stock.findByIdAndDelete(stockId);

  return {
    error: null,
    deleted: {
      requests: requests.length,
      runs: runs.length,
      readyBatches: readyBatches.length,
      dispatches: dispatches.length,
      shopStocks: shopStocks.length
    }
  };
};

module.exports = { cascadeDeleteStockBatch, allocationsOfRun };
