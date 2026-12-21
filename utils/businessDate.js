const dayMs = 24 * 60 * 60 * 1000;
const istOffset = (5 * 60 + 30) * 60 * 1000;

const dayKey = date => new Date(new Date(date).getTime() + istOffset).toISOString().slice(0, 10);
const startOfDay = day => new Date(`${day}T00:00:00.000+05:30`);
const addDays = (date, count) => new Date(date.getTime() + count * dayMs);
const dateRange = (from, to) => ({
  ...(from ? { $gte: startOfDay(from) } : {}),
  ...(to ? { $lt: addDays(startOfDay(to), 1) } : {})
});
const monthRange = (year, month) => {
  const day = new Date(Date.UTC(year, month - 1, 1)).toISOString().slice(0, 10);
  const next = new Date(Date.UTC(year, month, 1)).toISOString().slice(0, 10);
  return { $gte: startOfDay(day), $lt: startOfDay(next) };
};

module.exports = { dayKey, startOfDay, addDays, dateRange, monthRange };
