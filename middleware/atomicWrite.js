const mongoose = require('mongoose');

// These handlers return JSON. Send it only after the database transaction finishes.
const atomicWrite = handler => async (req, res, next) => {
  const rollback = new Error('Request rejected');
  let status;
  let body;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      await mongoose.connection.transaction(async () => {
        status = 200;
        body = undefined;
        const pendingResponse = {
          status(code) { status = code; return this; },
          json(value) { body = value; return this; }
        };
        const request = Object.create(req);
        request.body = structuredClone(req.body);
        await handler(request, pendingResponse);
        if (status >= 400) throw rollback;
      });
      break;
    } catch (error) {
      if (error === rollback) break;
      if (error.code !== 11000) return next(error);
      if (attempt === 1) return res.status(409).json({ message: 'A record with the same number already exists. Refresh and try again.' });
    }
  }
  return res.status(status).json(body);
};

module.exports = atomicWrite;
