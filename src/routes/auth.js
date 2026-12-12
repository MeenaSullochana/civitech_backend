const router = require('express').Router();
const jwt = require('jsonwebtoken');
const { rateLimit } = require('express-rate-limit');
const env = require('../config/env');
const Admin = require('../models/Admin');
const { protect } = require('../middleware/auth');

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { message: 'Too many login attempts. Try again in a few minutes.' },
});

const publicAdmin = (a) => ({ id: a._id, name: a.name, email: a.email });

router.post('/login', loginLimiter, async (req, res) => {
  const { email, password } = req.body || {};
  if (!email || !password) return res.status(400).json({ message: 'Email and password are required' });

  const admin = await Admin.findOne({ email: String(email).toLowerCase().trim() }).select('+password');
  if (!admin || !(await admin.matchPassword(password))) {
    return res.status(401).json({ message: 'Invalid email or password' });
  }
  const token = jwt.sign({ id: admin._id }, env.jwtSecret, { expiresIn: '7d' });
  res.json({ token, admin: publicAdmin(admin) });
});

router.get('/me', protect, (req, res) => res.json({ admin: publicAdmin(req.admin) }));

router.put('/profile', protect, async (req, res) => {
  const { name } = req.body || {};
  if (!name?.trim()) return res.status(400).json({ message: 'Name is required' });
  req.admin.name = name.trim();
  await req.admin.save();
  res.json({ admin: publicAdmin(req.admin) });
});

router.put('/password', protect, async (req, res) => {
  const { currentPassword, newPassword } = req.body || {};
  if (!currentPassword || !newPassword) return res.status(400).json({ message: 'Both passwords are required' });
  if (newPassword.length < 8) return res.status(400).json({ message: 'New password must be at least 8 characters' });

  const admin = await Admin.findById(req.admin._id).select('+password');
  if (!(await admin.matchPassword(currentPassword))) {
    return res.status(400).json({ message: 'Current password is incorrect' });
  }
  admin.password = await Admin.hash(newPassword);
  await admin.save();
  res.json({ message: 'Password updated' });
});

module.exports = router;
