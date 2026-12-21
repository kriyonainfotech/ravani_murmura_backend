const PackagingRequest = require('../models/PackagingRequest');
const MachineRun = require('../models/MachineRun');

const hasStockUsage = async stock => !!stock && (
  (stock.inTransitQuantity || 0) > 0 || (stock.packagingGodownQuantity || 0) > 0 ||
  (stock.packagingGodownConsumedQuantity || 0) > 0 || (stock.packagingRollQuantity || 0) > 0 ||
  !!await PackagingRequest.exists({ stockId: stock._id }) ||
  !!await MachineRun.exists({
    $or: [{ stockId: stock._id }, { 'batchAllocations.stockId': stock._id }, { 'consumedAllocations.stockId': stock._id }]
  })
);

module.exports = { hasStockUsage };
