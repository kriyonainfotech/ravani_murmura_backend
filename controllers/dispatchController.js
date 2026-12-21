const PackagingDispatch = require('../models/PackagingDispatch');
const ReadyStock = require('../models/ReadyStock');
const ShopStock = require('../models/ShopStock');
const Sale = require('../models/Sale');
const { buildSplit, splitSummary, recordLoss, removeLoss } = require('../utils/lossLedger');
const near = (a, b) => Math.abs(Number(a) - Number(b)) < 1e-8;
const ownsPendingStock = (dispatch, stock) => !!stock &&
  String(stock.readyStockId) === String(dispatch.readyStockId) &&
  near(stock.totalWeightKg, dispatch.weightToDispatchKg) &&
  near(stock.availableWeightKg, stock.totalWeightKg) &&
  near(stock.totalPackets, dispatch.packetsToDispatch) &&
  near(stock.availablePackets, stock.totalPackets);
exports.ownsPendingStock = ownsPendingStock;

// Stage 4 of the loss ledger: packets taken from ready stock vs good packets loaded
const syncDispatchLoss = async (dispatch) => {
  if (!dispatch.dispatchLoss) return;
  await recordLoss({
    stage: 'DISPATCH', unit: dispatch.bulkStock ? 'KG' : 'THELI', refModel: 'PackagingDispatch', refId: dispatch._id, refCode: dispatch.dispatchId,
    productName: dispatch.productType, stockBatchId: dispatch.stockBatchId, packetSizeGrams: dispatch.packetSizeGrams,
    party: dispatch.destinationStore, split: dispatch.dispatchLoss, recordedBy: dispatch.preparedBy, entryDate: dispatch.dispatchedAt
  });
};

// Helper to get next sequential Challan ID (e.g. CH-1, CH-2, ...)
const getNextChallanId = async () => {
  const dispatches = await PackagingDispatch.find().select('dispatchId');
  let maxNum = 0;
  for (const d of dispatches) {
    if (d.dispatchId) {
      const match = d.dispatchId.match(/^CH-(\d+)$/i);
      if (match) {
        const num = parseInt(match[1], 10);
        if (!isNaN(num) && num > maxNum) {
          maxNum = num;
        }
      }
    }
  }
  return `CH-${maxNum + 1}`;
};

exports.getNextChallanIdEndpoint = async (req, res) => {
  try {
    const nextId = await getNextChallanId();
    res.status(200).json({ nextChallanId: nextId });
  } catch (error) {
    if (error.code === 11000 || error.hasErrorLabel?.('TransientTransactionError')) throw error;
    res.status(500).json({ message: 'Error generating next challan ID', error: error.message });
  }
};

exports.createReadyDispatch = async (req, res) => {
  try {
    const { 
      dispatchId: customDispatchId,
      readyStockId, packetsToDispatch: requestedPackets, weightToDispatchKg: requestedKg,
      quantityUnit = 'theli', destinationStore, destinationAddress, fromAddress,
      driverId, driverName, driverMobileNumber, tempoNumberPlate,
      driverRatePerKg, driverRateUnit, driverFreightTotal,
      notes, preparedBy,
      wastageKg, wastageReason
    } = req.body;

    const readyStock = await ReadyStock.findById(readyStockId);
    if (!readyStock) return res.status(404).json({ message: 'Ready Stock not found' });

    const bulkStock = ['kg', 'gram'].includes(readyStock.costingUnit);
    if (!['theli', 'kg', 'gram'].includes(quantityUnit) || (bulkStock && quantityUnit === 'theli')) {
      return res.status(400).json({ message: 'Select a valid quantity unit for this stock' });
    }
    const kgPerPacket = Number(readyStock.packetSizeGrams) / 1000;
    const weightToDispatchKg = quantityUnit === 'theli' ? Number(requestedPackets) * kgPerPacket : Number(requestedKg);
    const roundKg = value => Number(value.toFixed(3));
    const availableKg = Number(readyStock.availableWeightKg) || 0;
    const availablePackets = Number(readyStock.availablePackets) || 0;
    const packetEquivalent = weightToDispatchKg / kgPerPacket;
    if (!Number.isFinite(weightToDispatchKg) || weightToDispatchKg <= 0 ||
        (quantityUnit !== 'theli' && Math.abs(weightToDispatchKg - roundKg(weightToDispatchKg)) > 1e-9)) {
      return res.status(400).json({ message: 'Enter a positive quantity in whole grams or packets' });
    }
    if (!bulkStock && (!Number.isFinite(packetEquivalent) || Math.abs(packetEquivalent - Math.round(packetEquivalent)) > 1e-9)) {
      return res.status(400).json({ message: `Enter a weight that matches whole ${readyStock.packetSizeGrams}g packets` });
    }

    const input = req.body.dispatchLoss || {};
    const lostW = Number(input.wastageQty) || 0;
    const lostD = Number(input.differenceQty) || 0;
    const validLoss = value => Number.isFinite(value) && value >= 0 &&
      (bulkStock ? Math.abs(value - roundKg(value)) < 1e-9 : Number.isInteger(value));
    if (!validLoss(lostW) || !validLoss(lostD)) {
      return res.status(400).json({ message: bulkStock ? 'Enter damaged / missing weight in whole grams' : 'Damaged / missing packets must be whole numbers' });
    }
    const lost = lostW + lostD;
    const lostKg = bulkStock ? lost : lost * kgPerPacket;
    const packetsPerBulkKg = availableKg > 0 ? availablePackets / availableKg : 0;
    const packetsToDispatch = bulkStock ? weightToDispatchKg * packetsPerBulkKg : Math.round(packetEquivalent);
    const lostPackets = bulkStock ? lostKg * packetsPerBulkKg : lost;
    if (availableKg + 1e-9 < weightToDispatchKg + lostKg || availablePackets + 1e-9 < packetsToDispatch + lostPackets) {
      return res.status(400).json({ message: 'Insufficient ready stock for the quantity sent and any loading loss' });
    }
    const loss = buildSplit({
      expected: (bulkStock ? weightToDispatchKg : packetsToDispatch) + lost, input, mode: 'direct', unitLabel: bulkStock ? 'KG' : 'packets'
    });
    if (loss.error) return res.status(400).json({ message: loss.error });

    let dispatchId = customDispatchId ? String(customDispatchId).trim() : '';
    if (!dispatchId) {
      dispatchId = await getNextChallanId();
    } else {
      const existing = await PackagingDispatch.findOne({ dispatchId });
      if (existing) {
        return res.status(400).json({ message: `Challan number "${dispatchId}" already exists.` });
      }
    }
    
    const rate = Number(driverRatePerKg) || 0;
    const unit = driverRateUnit === 'paise' ? 'paise' : 'rupee';
    let calculatedFreight = Number(driverFreightTotal) || 0;
    if (rate > 0 && !calculatedFreight) {
      calculatedFreight = unit === 'paise'
        ? Math.round((weightToDispatchKg * rate / 100) * 100) / 100
        : Math.round((weightToDispatchKg * rate) * 100) / 100;
    }

    const newDispatch = new PackagingDispatch({
      dispatchId,
      readyStockId,
      productionBatchId: readyStock.productionBatchId,
      stockBatchId: readyStock.stockBatchId,
      productType: readyStock.productType,
      packetSizeGrams: readyStock.packetSizeGrams,
      packetsToDispatch,
      weightToDispatchKg,
      quantityUnit,
      bulkStock,
      lostPacketEquivalent: lostPackets,
      destinationStore,
      destinationAddress,
      fromAddress,
      driverId: driverId || null,
      driverName: driverName || '',
      driverMobileNumber: driverMobileNumber || '',
      tempoNumberPlate: tempoNumberPlate || '',
      driverRatePerKg: rate,
      driverRateUnit: unit,
      driverFreightTotal: calculatedFreight,
      notes,
      wastageKg: req.body.dispatchLoss ? loss.split.wastageQty * (bulkStock ? 1 : kgPerPacket) : (wastageKg ? Number(wastageKg) : 0),
      wastageReason: req.body.dispatchLoss ? splitSummary(loss.split, bulkStock ? 'KG' : 'pkts') : (wastageReason || ''),
      dispatchLoss: loss.split,
      preparedBy: (req.user?.role === 'packaging' ? req.user.name : preparedBy) || req.user?.name || 'Packaging User'
    });

    await newDispatch.save();

    readyStock.availablePackets = Math.max(0, availablePackets - packetsToDispatch - lostPackets);
    readyStock.availableWeightKg = Math.max(0, availableKg - weightToDispatchKg - lostKg);
    readyStock.dispatchedPackets += Number(packetsToDispatch);
    readyStock.dispatchedWeightKg += weightToDispatchKg;
    readyStock.lostPackets = (readyStock.lostPackets || 0) + lostPackets;
    readyStock.lostWeightKg = (readyStock.lostWeightKg || 0) + lostKg;
    await readyStock.save();
    await syncDispatchLoss(newDispatch);

    // A challan owns its own pending store-stock row and its original batch cost.
    const derivedCostKg = readyStock.costPerKg || (readyStock.packetSizeGrams > 0 ? (readyStock.costPerPacket * (1000 / readyStock.packetSizeGrams)) : 0);
    const derivedCostGm = readyStock.costPerGram || (derivedCostKg / 1000);
    await ShopStock.create({
      storeName: destinationStore || 'Main Shop',
      dispatchId: newDispatch._id,
      readyStockId: readyStock._id,
      productionBatchId: readyStock.productionBatchId,
      stockBatchId: readyStock.stockBatchId || '',
      productType: readyStock.productType,
      packetSizeGrams: readyStock.packetSizeGrams,
      totalPackets: packetsToDispatch,
      totalWeightKg: weightToDispatchKg,
      availablePackets: packetsToDispatch,
      availableWeightKg: weightToDispatchKg,
      costPerPacket: readyStock.costPerPacket || 0,
      costPerKg: derivedCostKg,
      costPerGram: derivedCostGm,
      costingUnit: readyStock.costingUnit || 'theli',
      receivedDate: new Date()
    });

    res.status(201).json(newDispatch);
  } catch (error) {
    if (error.code === 11000 || error.hasErrorLabel?.('TransientTransactionError')) throw error;
    res.status(500).json({ message: error.message });
  }
};

exports.getDispatches = async (req, res) => {
  try {
    const dispatches = await PackagingDispatch.find().sort({ dispatchedAt: -1 });
    res.status(200).json(dispatches);
  } catch (error) {
    if (error.code === 11000 || error.hasErrorLabel?.('TransientTransactionError')) throw error;
    res.status(500).json({ message: error.message });
  }
};

exports.getReadyStock = async (req, res) => {
  try {
    const stock = await ReadyStock.find({
      $or: [
        { availablePackets: { $gt: 0 } },
        { availableWeightKg: { $gt: 0 } }
      ]
    }).sort({ productionDate: -1 });
    res.status(200).json(stock);
  } catch (error) {
    if (error.code === 11000 || error.hasErrorLabel?.('TransientTransactionError')) throw error;
    res.status(500).json({ message: error.message });
  }
};

exports.getAllReadyStock = async (req, res) => {
  try {
    const stock = await ReadyStock.find().sort({ productionDate: -1 });
    res.status(200).json(stock);
  } catch (error) {
    if (error.code === 11000 || error.hasErrorLabel?.('TransientTransactionError')) throw error;
    res.status(500).json({ message: error.message });
  }
};

exports.getDispatchHistoryByReadyStock = async (req, res) => {
  try {
    const dispatches = await PackagingDispatch.find({ readyStockId: req.params.id }).sort({ dispatchedAt: -1 });
    res.status(200).json(dispatches);
  } catch (error) {
    if (error.code === 11000 || error.hasErrorLabel?.('TransientTransactionError')) throw error;
    res.status(500).json({ message: error.message });
  }
};

exports.updateReadyStock = async (req, res) => {
  try {
    const { availablePackets, availableWeightGrams, costPerKg, costPerPacket } = req.body;
    const stock = await ReadyStock.findById(req.params.id);
    if (!stock) return res.status(404).json({ message: 'Not found' });
    const bulk = ['kg', 'gram'].includes(stock.costingUnit);
    if (availablePackets !== undefined && !bulk && (!Number.isSafeInteger(Number(availablePackets)) || Number(availablePackets) < 0)) {
      return res.status(400).json({ message: 'Enter a nonnegative whole packet count' });
    }
    if (availableWeightGrams !== undefined && (!Number.isSafeInteger(Number(availableWeightGrams)) || Number(availableWeightGrams) < 0)) {
      return res.status(400).json({ message: 'Enter a nonnegative weight in whole grams' });
    }
    
    if (availablePackets !== undefined && !bulk) stock.availablePackets = Number(availablePackets);
    if (availableWeightGrams !== undefined) {
      stock.availableWeightGrams = Number(availableWeightGrams);
      stock.availableWeightKg = Number((Number(availableWeightGrams) / 1000).toFixed(4));
    }
    if (!bulk && (availablePackets !== undefined || availableWeightGrams !== undefined) &&
        !near(stock.availablePackets * stock.packetSizeGrams / 1000, stock.availableWeightKg)) {
      return res.status(400).json({ message: 'The weight must match the available whole packets' });
    }
    if (costPerKg !== undefined && costPerKg !== '') {
      if (!(Number(costPerKg) > 0) || !Number.isFinite(Number(costPerKg))) return res.status(400).json({ message: 'Enter a positive cost per KG' });
      stock.selectedCostPerKg = Number(costPerKg);
      stock.costPerKg = Number(costPerKg);
      stock.costPerGram = Number(costPerKg) / 1000;
      stock.costPerPacket = Number(costPerKg) * (stock.packetSizeGrams / 1000);
      if (stock.costing) {
        stock.costing.costPerKg = Number(costPerKg);
        stock.costing.costPerPacket = stock.costPerPacket;
      }
    }
    if (costPerPacket !== undefined && costPerPacket !== '') {
      stock.costPerPacket = Number(costPerPacket);
      if (stock.packetSizeGrams > 0) {
        stock.costPerKg = Number(costPerPacket) * (1000 / stock.packetSizeGrams);
        stock.costPerGram = stock.costPerKg / 1000;
      }
      if (stock.costing) {
        stock.costing.costPerPacket = Number(costPerPacket);
        stock.costing.costPerKg = stock.costPerKg;
      }
    }
    await stock.save();
    res.json(stock);
  } catch (error) {
    if (error.code === 11000 || error.hasErrorLabel?.('TransientTransactionError')) throw error;
    res.status(500).json({ message: error.message });
  }
};

exports.deleteReadyStock = async (req, res) => {
  try {
    const stock = await ReadyStock.findById(req.params.id);
    if (!stock) return res.status(404).json({ message: 'Ready stock not found' });
    if (stock.machineRunId || await PackagingDispatch.exists({ readyStockId: stock._id }) ||
        await require('../models/Sale').exists({ 'items.inventorySourceId': stock._id })) {
      return res.status(409).json({ message: 'Reverse the source production and downstream activity before deleting this batch' });
    }
    await ReadyStock.findByIdAndDelete(req.params.id);
    res.json({ message: 'Deleted' });
  } catch (error) {
    if (error.code === 11000 || error.hasErrorLabel?.('TransientTransactionError')) throw error;
    res.status(500).json({ message: error.message });
  }
};

exports.updateDispatch = async (req, res) => {
  try {
    const {
      packetsDispatched, weightDispatched, dispatchId,
      driverId, driverName, driverMobileNumber, tempoNumberPlate,
      driverRatePerKg, driverRateUnit, driverFreightTotal
    } = req.body;
    const PackagingDispatch = require('../models/PackagingDispatch');
    const Sale = require('../models/Sale');
    const LossEntry = require('../models/LossEntry');

    const dispatch = await PackagingDispatch.findById(req.params.id);
    if (!dispatch) return res.status(404).json({ message: 'Not found' });
    
    const requestedKg = weightDispatched === undefined ? dispatch.weightToDispatchKg : Number(weightDispatched);
    const requestedPackets = packetsDispatched === undefined ? dispatch.packetsToDispatch : Number(packetsDispatched);
    if (!near(requestedKg, dispatch.weightToDispatchKg) || !near(requestedPackets, dispatch.packetsToDispatch)) {
      const shop = await ShopStock.findOne({ dispatchId: dispatch._id });
      if (dispatch.isReceivedAtShop || dispatch.status === 'RECEIVED' || !ownsPendingStock(dispatch, shop)) {
        return res.status(409).json({ message: 'Quantity can only be edited on an unused, unreceived challan with its own stock batch' });
      }
      const stock = await ReadyStock.findById(dispatch.readyStockId);
      if (!stock) return res.status(409).json({ message: 'Source batch is missing' });
      const packetKg = dispatch.packetSizeGrams / 1000;
      const weight = dispatch.quantityUnit === 'theli' ? requestedPackets * packetKg : requestedKg;
      const weightAvailable = stock.availableWeightKg + dispatch.weightToDispatchKg;
      const packetsAvailable = stock.availablePackets + dispatch.packetsToDispatch;
      const packets = dispatch.bulkStock
        ? weight * (weightAvailable > 0 ? packetsAvailable / weightAvailable : 0)
        : Math.round(weight / packetKg);
      if (!Number.isFinite(weight) || weight <= 0 || (!dispatch.bulkStock && !near(packets * packetKg, weight))) {
        return res.status(400).json({ message: 'Enter a positive quantity that fits the stock unit and packet size' });
      }
      if (weight > weightAvailable + 1e-8 || packets > packetsAvailable + 1e-8) {
        return res.status(400).json({ message: 'Insufficient ready stock for the revised quantity' });
      }
      stock.availableWeightKg = Math.max(0, weightAvailable - weight);
      stock.availablePackets = Math.max(0, packetsAvailable - packets);
      stock.dispatchedWeightKg += weight - dispatch.weightToDispatchKg;
      stock.dispatchedPackets += packets - dispatch.packetsToDispatch;
      dispatch.weightToDispatchKg = shop.totalWeightKg = shop.availableWeightKg = weight;
      dispatch.packetsToDispatch = shop.totalPackets = shop.availablePackets = packets;
      if (dispatch.dispatchLoss) {
        const good = dispatch.bulkStock ? weight : packets;
        dispatch.dispatchLoss.actualQty = good;
        dispatch.dispatchLoss.expectedQty = good + dispatch.dispatchLoss.wastageQty + dispatch.dispatchLoss.differenceQty;
      }
      await stock.save();
      await shop.save();
    }
    if (driverId !== undefined) dispatch.driverId = driverId;
    if (driverName !== undefined) dispatch.driverName = driverName;
    if (driverMobileNumber !== undefined) dispatch.driverMobileNumber = driverMobileNumber;
    if (tempoNumberPlate !== undefined) dispatch.tempoNumberPlate = tempoNumberPlate;
    if (driverRatePerKg !== undefined) dispatch.driverRatePerKg = Number(driverRatePerKg) || 0;
    if (driverRateUnit !== undefined) dispatch.driverRateUnit = driverRateUnit;
    if (driverFreightTotal !== undefined) dispatch.driverFreightTotal = Number(driverFreightTotal) || 0;
    else if (driverRatePerKg !== undefined || driverRateUnit !== undefined || weightDispatched !== undefined || packetsDispatched !== undefined) {
      dispatch.driverFreightTotal = Number((dispatch.weightToDispatchKg * dispatch.driverRatePerKg / (dispatch.driverRateUnit === 'paise' ? 100 : 1)).toFixed(2));
    }
    if (dispatchId && dispatchId.trim() !== dispatch.dispatchId) {
      const oldId = dispatch.dispatchId;
      const newId = dispatchId.trim();
      const existing = await PackagingDispatch.findOne({ dispatchId: newId, _id: { $ne: dispatch._id } });
      if (existing) {
        return res.status(400).json({ message: `Challan number "${newId}" already exists.` });
      }
      dispatch.dispatchId = newId;
      await Sale.updateMany(
        { 'items.challanId': oldId },
        { $set: { 'items.$[elem].challanId': newId } },
        { arrayFilters: [{ 'elem.challanId': oldId }] }
      );
      await LossEntry.updateMany(
        { refCode: oldId, refModel: 'PackagingDispatch' },
        { $set: { refCode: newId } }
      );
    }
    await dispatch.save();
    await syncDispatchLoss(dispatch);
    res.json(dispatch);
  } catch (error) {
    if (error.code === 11000 || error.hasErrorLabel?.('TransientTransactionError')) throw error;
    res.status(500).json({ message: error.message });
  }
};

exports.deleteDispatch = async (req, res) => {
  try {
    const dispatch = await PackagingDispatch.findById(req.params.id);
    if (!dispatch) return res.status(404).json({ message: 'Dispatch not found' });
    const shop = await ShopStock.findOne({ dispatchId: dispatch._id });
    if (!shop || String(shop.readyStockId) !== String(dispatch.readyStockId)) {
      return res.status(409).json({ message: 'Cannot delete: this challan does not have its own linked store stock batch.' });
    }
    if (await Sale.exists({ 'items.inventorySourceId': shop._id })) {
      return res.status(409).json({ message: 'Cannot delete: this store stock has linked sales. Delete those sales first.' });
    }
    if (!near(shop.availableWeightKg, shop.totalWeightKg) || !near(shop.availablePackets, shop.totalPackets)) {
      return res.status(409).json({ message: 'Cannot delete: some quantity from this challan has already been sold.' });
    }
    // Note: an unused (0 sold) received challan can also be safely deleted —
    // the full dispatched quantity + any dispatch loss returns to ReadyStock,
    // and both DISPATCH & STORE_RECEIVE loss entries are cleared below.

    // Restore ReadyStock
    if (dispatch.readyStockId) {
      const readyStock = await ReadyStock.findById(dispatch.readyStockId);
      if (readyStock) {
        readyStock.availablePackets += dispatch.packetsToDispatch;
        readyStock.availableWeightKg += dispatch.weightToDispatchKg;
        readyStock.dispatchedPackets = Math.max(0, readyStock.dispatchedPackets - dispatch.packetsToDispatch);
        readyStock.dispatchedWeightKg = Math.max(0, readyStock.dispatchedWeightKg - dispatch.weightToDispatchKg);
        // Packets written off with this dispatch go back too
        const lost = (Number(dispatch.dispatchLoss?.wastageQty) || 0) + (Number(dispatch.dispatchLoss?.differenceQty) || 0);
        if (lost > 0) {
          const lostKg = dispatch.bulkStock ? lost : (lost * dispatch.packetSizeGrams) / 1000;
          const lostPackets = dispatch.lostPacketEquivalent ?? lost;
          readyStock.availablePackets += lostPackets;
          readyStock.availableWeightKg += lostKg;
          readyStock.lostPackets = Math.max(0, (readyStock.lostPackets || 0) - lostPackets);
          readyStock.lostWeightKg = Math.max(0, (readyStock.lostWeightKg || 0) - lostKg);
        }
        await readyStock.save();
      } else return res.status(409).json({ message: 'Source batch is missing' });
    }

    // Remove synced ShopStock
    await ShopStock.deleteMany({ dispatchId: dispatch._id });

    await PackagingDispatch.findByIdAndDelete(req.params.id);
    await removeLoss(dispatch._id); // both dispatch and store-receive entries
    res.json({ message: 'Dispatch deleted and stock restored' });
  } catch (error) {
    if (error.code === 11000 || error.hasErrorLabel?.('TransientTransactionError')) throw error;
    res.status(500).json({ message: error.message });
  }
};
