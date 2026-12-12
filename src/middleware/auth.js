const jwt = require('jsonwebtoken');
const env = require('../config/env');
const Admin = require('../models/Admin');

async function protect(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return res.status(401).json({ message: 'Not authenticated' });
  try {
    const { id } = jwt.verify(token, env.jwtSecret);
    const admin = await Admin.findById(id);
    if (!admin) return res.status(401).json({ message: 'Account no longer exists' });
    req.admin = admin;
    next();
  } catch {
    res.status(401).json({ message: 'Session expired, please sign in again' });
  }
}

module.exports = { protect };
