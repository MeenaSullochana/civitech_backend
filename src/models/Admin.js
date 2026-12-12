const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

const adminSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    password: { type: String, required: true, select: false },
  },
  { timestamps: true }
);

adminSchema.methods.matchPassword = function (plain) {
  return bcrypt.compare(plain, this.password);
};

adminSchema.statics.hash = (plain) => bcrypt.hash(plain, 12);

module.exports = mongoose.model('Admin', adminSchema);
