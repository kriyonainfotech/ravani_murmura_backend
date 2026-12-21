const MachineRun = require('../models/MachineRun');
const Stock = require('../models/Stock');
const ReadyStock = require('../models/ReadyStock');
const Machine = require('../models/Machine');
const PackagingDispatch = require('../models/PackagingDispatch');
const Sale = require('../models/Sale');
const { Types } = require('mongoose');
const { findSetting, costForAllocations, recalcReadyStock } = require('../utils/costing');
const { buildSplit, resplit, splitSummary, recordLoss, removeLoss } = require('../utils/lossLedger');

// Stage 3 of the loss ledger: raw material used vs ready weight packed
const syncProductionLoss = async (run) => {
  if (!run.productionLoss) return;
  await recordLoss({
    stage: 'MACHINE_PRODUCTION', unit: 'KG', refModel: 'MachineRun', refId: run._id, refCode: run.runId,
    productName: run.productName, stockBatchId: run.stockBatchId, party: `Machine ${run.machineNumber}`,
    split: run.productionLoss, recordedBy: run.operatorName, entryDate: run.endTime
  });
};

// A run is "active" while it is running or paused
const ACTIVE_STATUSES = ['RUNNING', 'PAUSED'];
const roundKg = value => Number(value.toFixed(3));
const stockProduct = name => new RegExp(`^${String(name || '').trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i');
const validKg = value => Number.isFinite(value) && value >= 0 && Math.abs(roundKg(value) - value) < 1e-8;

// Apply actual movements using this run's reservations first and then unreserved stock.
const consumeForRun = async (run, stocks, rawKg, rolls, releaseReservations) => {
  const planned = new Map((run.batchAllocations || []).map(a => [String(a.stockId), Number(a.quantity) || 0]));
  if (!planned.size && run.stockId) planned.set(String(run.stockId), Number(run.plannedRawQuantity) || 0);
  const ordered = [...stocks].sort((a, b) => Number(planned.has(String(b._id))) - Number(planned.has(String(a._id))));
  let rawLeft = rawKg;
  let rollsLeft = rolls;
  const actual = [];
  for (const stock of ordered) {
    const ownReserved = releaseReservations ? planned.get(String(stock._id)) || 0 : 0;
    const reserved = Math.max(0, (stock.packagingGodownReservedQuantity || 0) - ownReserved);
    const free = Math.max(0, stock.packagingGodownQuantity - reserved);
    const quantity = roundKg(Math.min(free, rawLeft));
    const usedRolls = Math.min(stock.packagingRollQuantity || 0, rollsLeft);
    if (ownReserved > 0 || quantity > 0 || usedRolls > 0) {
      stock.packagingGodownReservedQuantity = reserved;
      stock.packagingGodownQuantity = roundKg(stock.packagingGodownQuantity - quantity);
      stock.packagingGodownConsumedQuantity = roundKg((stock.packagingGodownConsumedQuantity || 0) + quantity);
      stock.packagingRollQuantity -= usedRolls;
      stock.packagingRollConsumedQuantity = (stock.packagingRollConsumedQuantity || 0) + usedRolls;
      await stock.save();
    }
    if (quantity > 0 || usedRolls > 0) actual.push({ stockId: stock._id, batchId: stock.batchId, quantity, rolls: usedRolls, purchaseRate: stock.purchaseRate || 0 });
    rawLeft = roundKg(rawLeft - quantity);
    rollsLeft -= usedRolls;
  }
  return rawLeft > 0 || rollsLeft > 0 ? null : actual;
};

const { allocationsOfRun } = require('../utils/cascadeDelete');

const restoreConsumed = async (run) => {
  const recorded = allocationsOfRun(run);
  if (!recorded.length) return false;
  for (const allocation of recorded) {
    const stock = await Stock.findById(allocation.stockId);
    if (!stock) return false;
    stock.packagingGodownQuantity = roundKg(stock.packagingGodownQuantity + (allocation.quantity || 0));
    stock.packagingGodownConsumedQuantity = roundKg(Math.max(0, stock.packagingGodownConsumedQuantity - (allocation.quantity || 0)));
    stock.packagingRollQuantity += (allocation.rolls || 0);
    stock.packagingRollConsumedQuantity = Math.max(0, stock.packagingRollConsumedQuantity - (allocation.rolls || 0));
    await stock.save();
  }
  return true;
};

// Close an open pause (used on resume / complete / cancel)
const closeOpenPause = (run) => {
  const last = run.pauses && run.pauses[run.pauses.length - 1];
  if (last && !last.resumedAt) last.resumedAt = new Date();
};

exports.startMachine = async (req, res) => {
  try {
    const { machineNumber, stockId, productName, plannedRawQuantity, operatorName, notes } = req.body;
    if (!validKg(Number(plannedRawQuantity)) || Number(plannedRawQuantity) <= 0 || !String(operatorName || '').trim()) {
      return res.status(400).json({ message: 'Enter an operator and positive raw weight in whole grams' });
    }

    const machine = await Machine.findOneAndUpdate({ code: String(machineNumber), isActive: true }, { $inc: { __v: 1 } });
    if (!machine) return res.status(400).json({ message: 'Select an active machine from Settings' });
    const busy = await MachineRun.findOne({ machineNumber: String(machineNumber), status: { $in: ACTIVE_STATUSES } });
    if (busy) return res.status(400).json({ message: `${machine ? machine.name : 'Machine ' + machineNumber} already has a run in progress (${busy.runId})` });

    // Find available stock batches (Product-wise)
    let targetStocks = [];
    if (productName) {
      targetStocks = await Stock.find({
        productName: new RegExp(`^${productName.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
        packagingGodownQuantity: { $gt: 0 }
      }).sort({ createdAt: 1 }); // FIFO order
    } else if (stockId) {
      const single = await Stock.findById(stockId);
      if (single) {
        targetStocks = await Stock.find({
          productName: new RegExp(`^${single.productName.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
          packagingGodownQuantity: { $gt: 0 }
        }).sort({ createdAt: 1 });
      }
    }

    if (targetStocks.length === 0) return res.status(404).json({ message: 'No available stock found for selected product' });
    const product = targetStocks[0].productName;
    const rollStocks = await Stock.find({ productName: stockProduct(product), packagingRollQuantity: { $gt: 0 } });
    const productRuns = await MachineRun.find({ productName: stockProduct(product), status: { $in: ACTIVE_STATUSES } });
    const freeRolls = rollStocks.reduce((sum, stock) => sum + stock.packagingRollQuantity, 0)
      - productRuns.reduce((sum, run) => sum + (run.mountedRolls?.length || 0), 0);
    if (freeRolls < 1) return res.status(400).json({ message: 'Load at least one available packing roll before starting' });

    // Validate quantities across available batches
    const totalAvailableRaw = targetStocks.reduce((sum, s) => sum + Math.max(0, s.packagingGodownQuantity - (s.packagingGodownReservedQuantity || 0)), 0);

    if (roundKg(totalAvailableRaw) < plannedRawQuantity) return res.status(400).json({ message: `Insufficient raw material in Godown. Available: ${roundKg(totalAvailableRaw)} KG` });

    // Allocate & reserve planned quantity across batches via FIFO
    let remainingToReserve = plannedRawQuantity;
    const batchAllocations = [];
    for (const s of targetStocks) {
      const free = Math.max(0, s.packagingGodownQuantity - (s.packagingGodownReservedQuantity || 0));
      if (free <= 0) continue;
      const take = roundKg(Math.min(free, remainingToReserve));
      s.packagingGodownReservedQuantity = roundKg((s.packagingGodownReservedQuantity || 0) + take);
      await s.save();
      batchAllocations.push({
        stockId: s._id,
        batchId: s.batchId,
        quantity: take,
        purchaseRate: s.purchaseRate || 0
      });
      remainingToReserve = roundKg(remainingToReserve - take);
      if (remainingToReserve <= 0) break;
    }

    const primaryStock = targetStocks.find(s => String(s._id) === String(batchAllocations[0].stockId));
    const runId = `RUN-${new Types.ObjectId()}`;
    const allBatchIds = batchAllocations.map(b => b.batchId).join(', ');

    const newRun = new MachineRun({
      runId,
      machineNumber,
      stockId: primaryStock._id,
      stockBatchId: allBatchIds || primaryStock.batchId,
      productName: primaryStock.productName,
      plannedRawQuantity,
      rollType: '',
      mountedRolls: [{ mountedAt: new Date() }],
      operatorName,
      costingUnit: primaryStock.costingUnit || 'theli',
      notes,
      batchAllocations,
      status: 'RUNNING'
    });

    await newRun.save();
    res.status(201).json(newRun);
  } catch (error) {
    if (error.code === 11000 || error.hasErrorLabel?.('TransientTransactionError')) throw error;
    res.status(500).json({ message: error.message });
  }
};

exports.getActiveRuns = async (req, res) => {
  try {
    const runs = await MachineRun.find({ status: { $in: ACTIVE_STATUSES } }).populate('stockId', 'costingUnit').sort({ startTime: -1 });
    res.status(200).json(runs);
  } catch (error) {
    if (error.code === 11000 || error.hasErrorLabel?.('TransientTransactionError')) throw error;
    res.status(500).json({ message: error.message });
  }
};

exports.getRunHistory = async (req, res) => {
  try {
    const runs = await MachineRun.find({ status: { $nin: ACTIVE_STATUSES } }).populate('stockId', 'costingUnit').sort({ endTime: -1 });
    res.status(200).json(runs);
  } catch (error) {
    if (error.code === 11000 || error.hasErrorLabel?.('TransientTransactionError')) throw error;
    res.status(500).json({ message: error.message });
  }
};

exports.getRunHistoryByStock = async (req, res) => {
  try {
    const stockId = req.params.stockId;
    const runs = await MachineRun.find({
      $or: [
        { stockId: stockId },
        { 'batchAllocations.stockId': stockId }
      ],
      status: 'COMPLETED'
    }).sort({ endTime: -1 });
    res.status(200).json(runs);
  } catch (error) {
    if (error.code === 11000 || error.hasErrorLabel?.('TransientTransactionError')) throw error;
    res.status(500).json({ message: error.message });
  }
};

exports.getRunHistoryByProduct = async (req, res) => {
  try {
    const productName = req.params.productName;
    const runs = await MachineRun.find({
      productName: new RegExp(`^${productName.trim().replace(/[.*+?^${}()|[\\]\\\\]/g, '\\$&')}$`, 'i'),
      status: 'COMPLETED'
    }).sort({ endTime: -1 });
    res.status(200).json(runs);
  } catch (error) {
    if (error.code === 11000 || error.hasErrorLabel?.('TransientTransactionError')) throw error;
    res.status(500).json({ message: error.message });
  }
};

exports.completeRun = async (req, res) => {
  try {
    const { 
      actualRawConsumed: rawInput, actualRollsConsumed: rollInput, readyProductType, packetSizeGrams,
      readyWeightKg: readyInput, wastageWeightKg, wastageReason, operatorName, notes
    } = req.body;
    
    const actualRawConsumed = Number(rawInput);
    const readyWeightKg = Number(readyInput);
    const actualRollsConsumed = Number(rollInput);
    if (!validKg(actualRawConsumed) || actualRawConsumed <= 0 || !validKg(readyWeightKg) ||
        readyWeightKg > actualRawConsumed || !Number.isSafeInteger(actualRollsConsumed) ||
        actualRollsConsumed < 0 || !String(readyProductType || '').trim()) {
      return res.status(400).json({ message: 'Enter valid raw and ready weights in whole grams and a whole roll count' });
    }

    const run = await MachineRun.findById(req.params.id);
    if (!run) return res.status(404).json({ message: 'Run not found' });
    if (!ACTIVE_STATUSES.includes(run.status)) return res.status(400).json({ message: 'Run is not active' });
    // Raw used vs ready weight → wastage + difference (old clients send the whole gap as wastage)
    const loss = buildSplit({
      expected: actualRawConsumed, actual: readyWeightKg,
      input: req.body.loss || { wastageQty: wastageWeightKg, wastageReason },
      unitLabel: 'KG'
    });
    if (loss.error) return res.status(400).json({ message: loss.error });

    // Check rolls across all batches of this product
    const targetStocks = await Stock.find({ productName: stockProduct(run.productName) }).sort({ createdAt: 1 });
    const allocatedIds = (run.batchAllocations || []).map(a => String(a.stockId));
    if (allocatedIds.some(id => !targetStocks.some(stock => String(stock._id) === id))) {
      return res.status(409).json({ message: 'A reserved raw batch is missing or has changed product' });
    }
    const totalRolls = targetStocks.reduce((a, s) => a + (Number(s.packagingRollQuantity) || 0), 0);
    const activeProductRuns = await MachineRun.find({
      productName: new RegExp(`^${(run.productName || '').trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
      status: { $in: ACTIVE_STATUSES },
      _id: { $ne: run._id }
    });
    const onOthers = activeProductRuns.reduce((a, r) => a + (r.mountedRolls ? r.mountedRolls.length : 0), 0);
    const rollsAvailable = Math.max(0, totalRolls - onOthers);
    if (actualRollsConsumed > rollsAvailable) {
      return res.status(400).json({ message: `Only ${rollsAvailable} rolls are available for ${run.productName}. You cannot use more.` });
    }

    closeOpenPause(run);

    const stock = await Stock.findById(run.stockId);
    const unit = req.body.costingUnit || stock?.costingUnit || run.costingUnit || 'theli';
    if (!['theli', 'kg', 'gram'].includes(unit)) return res.status(400).json({ message: 'Invalid production unit' });
    const setting = await findSetting(readyProductType, packetSizeGrams);
    const pSize = Number(packetSizeGrams) || Number(setting?.packetSizeGrams) || 200;
    if (!Number.isFinite(pSize) || pSize < 1) return res.status(400).json({ message: 'Enter a valid packet size' });
    const ppk = 1000 / pSize;
    const expectedPackets = Math.floor((readyWeightKg * 1000 + 1e-8) / pSize);
    const totalReadyPackets = unit === 'theli' ? Number(req.body.totalReadyPackets ?? expectedPackets) : 0;
    if (!Number.isSafeInteger(totalReadyPackets) || totalReadyPackets < 0 ||
        (unit === 'theli' && (totalReadyPackets !== expectedPackets || Math.abs(totalReadyPackets * pSize - readyWeightKg * 1000) > 1e-7))) {
      return res.status(400).json({ message: 'Ready weight must equal the whole packet count multiplied by packet size. Use bulk mode for loose stock.' });
    }

    const consumed = await consumeForRun(run, targetStocks, actualRawConsumed, actualRollsConsumed, true);
    if (!consumed) return res.status(409).json({ message: 'Insufficient unreserved raw material or rolls for this run' });
    run.consumedAllocations = consumed;

    run.actualRawConsumed = actualRawConsumed;
    run.actualRollsConsumed = actualRollsConsumed;
    run.readyProductType = readyProductType;
    run.packetSizeGrams = pSize;
    run.readyWeightKg = readyWeightKg;
    run.totalReadyPackets = totalReadyPackets;
    run.productionLoss = loss.split;
    run.wastageWeightKg = loss.split.wastageQty;
    run.differenceWeightKg = loss.split.differenceQty;
    run.wastageReason = splitSummary(loss.split, 'KG');
    run.operatorName = operatorName || run.operatorName;
    run.notes = notes;
    run.costingUnit = unit;
    run.status = 'COMPLETED';
    run.endTime = Date.now();
    await run.save();
    await syncProductionLoss(run);

    const { costing, costPerPacket, costPerKg, costPerGram } = await costForAllocations(consumed, {
      packetSizeGrams: pSize, rawConsumedKg: actualRawConsumed, readyWeightKg, totalPackets: totalReadyPackets, setting
    });

    let finalCostPerKg = costPerKg;
    let finalCostPerPacket = costPerPacket;
    let finalCostPerGram = costPerGram;

    // If user explicitly picked or customized the cost in Finish Machine modal:
    if (req.body.selectedCostPerKg !== undefined && req.body.selectedCostPerKg !== null && req.body.selectedCostPerKg !== '') {
      finalCostPerKg = Number(req.body.selectedCostPerKg);
      if (!Number.isFinite(finalCostPerKg) || finalCostPerKg <= 0) return res.status(400).json({ message: 'Enter a positive ready-stock cost per KG' });
      finalCostPerGram = finalCostPerKg / 1000;
      finalCostPerPacket = finalCostPerKg / ppk;
      if (costing) {
        costing.costPerKg = finalCostPerKg;
        costing.costPerPacket = finalCostPerPacket;
        costing.costPerGram = finalCostPerGram;
      }
    }

    // Each completed run creates its own Ready Stock production batch
    const readyStock = new ReadyStock({
      productType: readyProductType.trim(),
      packetSizeGrams: Number(pSize),
      totalPackets: totalReadyPackets,
      totalWeightKg: readyWeightKg,
      productionBatchId: `PB-${run._id}`,
      machineRunId: run._id,
      stockBatchId: run.stockBatchId,
      costPerPacket: finalCostPerPacket,
      costPerKg: finalCostPerKg,
      costPerGram: finalCostPerGram,
      selectedCostPerKg: req.body.selectedCostPerKg === '' ? undefined : req.body.selectedCostPerKg,
      costing,
      costingUnit: unit,
      availablePackets: totalReadyPackets,
      availableWeightKg: readyWeightKg,
      operatorName: run.operatorName,
      productionDate: Date.now()
    });
    await readyStock.save();

    res.status(200).json({ run, readyStock });
  } catch (error) {
    if (error.code === 11000 || error.hasErrorLabel?.('TransientTransactionError')) throw error;
    res.status(500).json({ message: error.message });
  }
};

exports.cancelRun = async (req, res) => {
  try {
    const run = await MachineRun.findById(req.params.id);
    if (!run) return res.status(404).json({ message: 'Run not found' });
    if (!ACTIVE_STATUSES.includes(run.status)) return res.status(400).json({ message: 'Only active runs can be cancelled' });
    closeOpenPause(run);

    if (run.batchAllocations && run.batchAllocations.length > 0) {
      for (const alloc of run.batchAllocations) {
        const s = await Stock.findById(alloc.stockId);
        if (s) {
          s.packagingGodownReservedQuantity = Math.max(0, (s.packagingGodownReservedQuantity || 0) - alloc.quantity);
          await s.save();
        }
      }
    } else {
      const stock = await Stock.findById(run.stockId);
      if (stock) {
        stock.packagingGodownReservedQuantity = Math.max(0, (stock.packagingGodownReservedQuantity || 0) - run.plannedRawQuantity);
        await stock.save();
      }
    }

    run.status = 'CANCELLED';
    run.endTime = Date.now();
    await run.save();

    res.status(200).json(run);
  } catch (error) {
    if (error.code === 11000 || error.hasErrorLabel?.('TransientTransactionError')) throw error;
    res.status(500).json({ message: error.message });
  }
};

exports.mountRoll = async (req, res) => {
  try {
    const { id } = req.params;
    const run = await MachineRun.findById(id);
    if (!run) return res.status(404).json({ message: 'Machine run not found' });
    
    if (run.status !== 'RUNNING') return res.status(400).json({ message: 'Resume the machine before loading a new roll' });

    const targetStocks = await Stock.find({
      productName: stockProduct(run.productName),
      packagingRollQuantity: { $gt: 0 }
    }).sort({ _id: 1 });
    if (targetStocks.length) await Stock.updateOne({ _id: targetStocks[0]._id }, { $inc: { __v: 1 } });
    const totalRolls = targetStocks.reduce((a, s) => a + (Number(s.packagingRollQuantity) || 0), 0);
    const activeRuns = await MachineRun.find({
      productName: new RegExp(`^${(run.productName || '').trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
      status: { $in: ACTIVE_STATUSES }
    });
    let totalMounted = 0;
    activeRuns.forEach(r => {
      totalMounted += (r.mountedRolls ? r.mountedRolls.length : 0);
    });

    if (totalMounted >= totalRolls) {
      return res.status(400).json({ message: `Cannot add roll. Only ${totalRolls} rolls are available in Godown for ${run.productName}.` });
    }
    
    // Push the new roll
    run.mountedRolls.push({ mountedAt: new Date() });
    
    await run.save();
    res.json({ message: 'Roll mounted successfully', run });
  } catch (error) {
    if (error.code === 11000 || error.hasErrorLabel?.('TransientTransactionError')) throw error;
    res.status(500).json({ message: 'Server error', error: error.message });
  }
};

exports.updateRun = async (req, res) => {
  try {
    const { id } = req.params;
    const { actualRawConsumed, actualReadyWeight, actualPackets, actualRollsConsumed } = req.body;
    const MachineRun = require('../models/MachineRun');
    const run = await MachineRun.findById(id);
    if (!run) return res.status(404).json({ message: 'Run not found' });

    const readyKg = actualReadyWeight !== undefined ? Number(actualReadyWeight) : run.readyWeightKg;
    const rawKg = actualRawConsumed !== undefined ? Number(actualRawConsumed) : run.actualRawConsumed;
    const pkts = actualPackets !== undefined ? Number(actualPackets) : run.totalReadyPackets;
    const rolls = actualRollsConsumed !== undefined ? Number(actualRollsConsumed) : run.actualRollsConsumed;

    if (run.status !== 'COMPLETED') return res.status(409).json({ message: 'Only completed runs can be edited' });
    if (!validKg(rawKg) || rawKg <= 0 || !validKg(readyKg) || readyKg > rawKg || !Number.isSafeInteger(rolls) || rolls < 0) {
      return res.status(400).json({ message: 'Enter valid raw and ready weights and a whole roll count' });
    }
    const bulk = run.costingUnit !== 'theli';
    if (!bulk && (!Number.isSafeInteger(pkts) || pkts < 0 || Math.abs(pkts * run.packetSizeGrams - readyKg * 1000) > 1e-7)) {
      return res.status(400).json({ message: 'Ready weight must match the whole packet count' });
    }
    const rs = await ReadyStock.findOne({ machineRunId: run._id });
    if (!rs) return res.status(409).json({ message: 'Ready stock for this run is missing' });
    const weightDiff = readyKg - run.readyWeightKg;
    const packetDiff = bulk ? 0 : pkts - run.totalReadyPackets;
    if (rs.availableWeightKg + weightDiff < -1e-8 || rs.availablePackets + packetDiff < 0) {
      return res.status(409).json({ message: 'The revised quantity is below stock already used, lost or sent' });
    }
    if (rawKg !== run.actualRawConsumed || rolls !== run.actualRollsConsumed) {
      if (!await restoreConsumed(run)) return res.status(409).json({ message: 'Reconcile this older run before changing raw or roll consumption' });
      const targetStocks = await Stock.find({ productName: stockProduct(run.productName) }).sort({ createdAt: 1 });
      const otherRuns = await MachineRun.find({ productName: stockProduct(run.productName), status: { $in: ACTIVE_STATUSES } });
      const freeRolls = targetStocks.reduce((sum, stock) => sum + stock.packagingRollQuantity, 0) -
        otherRuns.reduce((sum, other) => sum + (other.mountedRolls?.length || 0), 0);
      if (rolls > freeRolls) return res.status(409).json({ message: 'Insufficient unreserved packing rolls' });
      const consumed = await consumeForRun(run, targetStocks, rawKg, rolls, false);
      if (!consumed) return res.status(409).json({ message: 'Insufficient unreserved raw material or rolls' });
      run.consumedAllocations = consumed;
    }
    rs.totalWeightKg = readyKg;
    rs.availableWeightKg = Math.max(0, roundKg(rs.availableWeightKg + weightDiff));
    rs.totalPackets += packetDiff;
    rs.availablePackets += packetDiff;
    await rs.save();

    run.actualRawConsumed = rawKg;
    run.actualReadyWeight = readyKg;
    run.readyWeightKg = readyKg;
    run.actualPackets = pkts;
    run.totalReadyPackets = bulk ? run.totalReadyPackets : pkts;
    if (actualRollsConsumed !== undefined) {
      run.actualRollsConsumed = rolls;
    }

    if (run.status === 'COMPLETED') {
      // Raw used changed: keep the recorded wastage, the difference takes up the change
      run.productionLoss = resplit(run.productionLoss || { wastageQty: run.wastageWeightKg, wastageReason: run.wastageReason },
        Number(run.actualRawConsumed) || 0, Number(run.readyWeightKg) || 0);
      run.wastageWeightKg = run.productionLoss.wastageQty;
      run.differenceWeightKg = run.productionLoss.differenceQty;
      run.wastageReason = splitSummary(run.productionLoss, 'KG');
    }
    await run.save();
    await recalcReadyStock(rs);
    await syncProductionLoss(run);
    res.json(run);
  } catch (error) {
    if (error.code === 11000 || error.hasErrorLabel?.('TransientTransactionError')) throw error;
    res.status(500).json({ message: error.message });
  }
};

exports.deleteRun = async (req, res) => {
  try {
    const { id } = req.params;
    const MachineRun = require('../models/MachineRun');
    const run = await MachineRun.findById(id);
    if (!run) return res.status(404).json({ message: 'Run not found' });

    // An unfinished run still holds reserved raw material — release it
    if (ACTIVE_STATUSES.includes(run.status)) {
        if (run.batchAllocations && run.batchAllocations.length > 0) {
          for (const alloc of run.batchAllocations) {
            const s = await Stock.findById(alloc.stockId);
            if (s) {
              s.packagingGodownReservedQuantity = Math.max(0, (s.packagingGodownReservedQuantity || 0) - alloc.quantity);
              await s.save();
            }
          }
        } else {
          const reservedStock = await Stock.findById(run.stockId);
          if (reservedStock) {
              reservedStock.packagingGodownReservedQuantity = Math.max(0, (reservedStock.packagingGodownReservedQuantity || 0) - (run.plannedRawQuantity || 0));
              await reservedStock.save();
          }
        }
    }

    if (run.status === 'COMPLETED') {
      const readyBatches = await ReadyStock.find({ machineRunId: run._id });
      const ids = readyBatches.map(batch => batch._id);
      if (await PackagingDispatch.exists({ readyStockId: { $in: ids } }) ||
          await Sale.exists({ items: { $elemMatch: { inventorySourceId: { $in: ids }, inventoryType: 'ReadyStock' } } })) {
        return res.status(409).json({ message: 'Reverse linked dispatches and sales before deleting the run' });
      }
      if (!await restoreConsumed(run)) return res.status(409).json({ message: 'Reconcile this older run before deleting it' });
      await ReadyStock.deleteMany({ _id: { $in: ids } });
    }

    await MachineRun.findByIdAndDelete(id);
    await removeLoss(run._id);
    res.json({ message: 'Run deleted' });
  } catch (error) {
    if (error.code === 11000 || error.hasErrorLabel?.('TransientTransactionError')) throw error;
    res.status(500).json({ message: error.message });
  }
};



exports.pauseRun = async (req, res) => {
  try {
    const run = await MachineRun.findById(req.params.id);
    if (!run) return res.status(404).json({ message: 'Run not found' });
    if (run.status !== 'RUNNING') return res.status(400).json({ message: 'Only a running machine can be paused' });

    run.pauses.push({ pausedAt: new Date(), reason: (req.body && req.body.reason) || '' });
    run.status = 'PAUSED';
    await run.save();
    res.json(run);
  } catch (error) {
    if (error.code === 11000 || error.hasErrorLabel?.('TransientTransactionError')) throw error;
    res.status(500).json({ message: error.message });
  }
};

exports.resumeRun = async (req, res) => {
  try {
    const run = await MachineRun.findById(req.params.id);
    if (!run) return res.status(404).json({ message: 'Run not found' });
    if (run.status !== 'PAUSED') return res.status(400).json({ message: 'This run is not paused' });

    closeOpenPause(run);
    run.status = 'RUNNING';
    await run.save();
    res.json(run);
  } catch (error) {
    if (error.code === 11000 || error.hasErrorLabel?.('TransientTransactionError')) throw error;
    res.status(500).json({ message: error.message });
  }
};
