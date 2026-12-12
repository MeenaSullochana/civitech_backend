const mongoose = require('mongoose');

const lineSchema = new mongoose.Schema(
  {
    description: { type: String, required: true, trim: true },
    quantity: { type: Number, default: 1, min: 0 },
    unit: { type: String, default: 'nos', trim: true },
    rate: { type: Number, default: 0, min: 0 },
  },
  { _id: true }
);

lineSchema.virtual('amount').get(function amount() {
  return Math.round((Number(this.quantity) || 0) * (Number(this.rate) || 0) * 100) / 100;
});

const quoteSchema = new mongoose.Schema(
  {
    number: { type: String, required: true, unique: true },
    enquiry: { type: mongoose.Schema.Types.ObjectId, ref: 'Enquiry', default: null, index: true },

    // Snapshot of customer at quote time (so it stays correct if enquiry later changes)
    clientName: { type: String, default: '', trim: true },
    clientEmail: { type: String, default: '', lowercase: true, trim: true },
    clientPhone: { type: String, default: '', trim: true },
    clientCompany: { type: String, default: '', trim: true },
    clientAddress: { type: String, default: '', trim: true },

    title: { type: String, default: 'Quotation', trim: true },
    intro: { type: String, default: '' },
    items: { type: [lineSchema], default: [] },

    currency: { type: String, default: 'INR', uppercase: true, trim: true },
    discountPercent: { type: Number, default: 0, min: 0, max: 100 },
    taxPercent: { type: Number, default: 18, min: 0, max: 100 },
    taxLabel: { type: String, default: 'GST', trim: true },

    notes: { type: String, default: '' },
    terms: { type: String, default: '' },
    validUntil: { type: Date, default: null },

    status: {
      type: String,
      enum: ['draft', 'sent', 'accepted', 'rejected', 'expired'],
      default: 'draft',
      index: true,
    },
    sentAt: { type: Date, default: null },
    createdBy: { type: String, default: '' },

    // Frozen totals (recomputed on every save)
    subtotal: { type: Number, default: 0 },
    discountAmount: { type: Number, default: 0 },
    taxAmount: { type: Number, default: 0 },
    total: { type: Number, default: 0 },
  },
  { timestamps: true }
);

quoteSchema.methods.recompute = function recompute() {
  const sub = (this.items || []).reduce((sum, it) => sum + (Number(it.quantity) || 0) * (Number(it.rate) || 0), 0);
  const disc = Math.round(sub * (Number(this.discountPercent) || 0)) / 100;
  const taxable = Math.max(0, sub - disc);
  const tax = Math.round(taxable * (Number(this.taxPercent) || 0)) / 100;
  this.subtotal = Math.round(sub * 100) / 100;
  this.discountAmount = Math.round(disc * 100) / 100;
  this.taxAmount = Math.round(tax * 100) / 100;
  this.total = Math.round((taxable + tax) * 100) / 100;
  return this;
};

quoteSchema.statics.nextNumber = async function nextNumber() {
  const year = new Date().getFullYear();
  const prefix = `QT-${year}-`;
  const last = await this.findOne({ number: new RegExp(`^${prefix}`) }).sort({ number: -1 }).select('number').lean();
  const seq = last ? parseInt(last.number.slice(prefix.length), 10) + 1 : 1;
  return `${prefix}${String(seq).padStart(4, '0')}`;
};

module.exports = mongoose.model('Quote', quoteSchema);
