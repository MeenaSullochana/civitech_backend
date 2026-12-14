const mongoose = require('mongoose');

// Singleton document holding the Gmail account that enquiries are pulled from.
const settingsSchema = new mongoose.Schema(
  {
    key: { type: String, default: 'main', unique: true },
    enquiryEmail: { type: String, default: '', lowercase: true, trim: true },
    appPasswordEnc: { type: String, default: '' },

    imapHost: { type: String, default: 'imap.gmail.com' },
    imapPort: { type: Number, default: 993 },
    smtpHost: { type: String, default: 'smtp.gmail.com' },
    smtpPort: { type: Number, default: 465 },
    mailbox: { type: String, default: 'INBOX' },

    autoSync: { type: Boolean, default: true },
    syncIntervalMin: { type: Number, default: 2, min: 1, max: 1440 },
    importDays: { type: Number, default: 30, min: 1, max: 3650 },
    // Optional: only import mails whose subject contains one of these keywords
    subjectKeywords: { type: [String], default: [] },
    // Optional: skip mails whose subject / body / sender contains any of these words (e.g. chatgpt, openai)
    excludeKeywords: { type: [String], default: [] },
    // Optional: ignore mails from these senders / domains
    blockedSenders: { type: [String], default: [] },

    // Also import mail that Gmail filed under Spam
    includeSpam: { type: Boolean, default: false },

    // Company profile used on quotations / invoices
    companyName: { type: String, default: 'Civitech India Pvt Ltd', trim: true },
    companyEmail: { type: String, default: 'civitechin@gmail.com', trim: true },
    companyPhone: { type: String, default: '+91 9840098890 / 8056013267 | Ph: 044-2660 2359', trim: true },
    companyAddress: {
      type: String,
      default: '#7, Inner Circular Road, Near JJ Indoor Stadium, Kilpauk Garden, Chennai - 600 010.',
      trim: true,
    },
    companyGstin: { type: String, default: '', trim: true },
    companyWebsite: { type: String, default: 'https://www.civitechindia.net/', trim: true },
    companyLogo: { type: String, default: 'https://www.civitechindia.net/img/logo.jpg', trim: true },
    defaultTaxPercent: { type: Number, default: 18 },
    defaultTaxLabel: { type: String, default: 'GST' },
    defaultCurrency: { type: String, default: 'INR' },
    defaultTerms: {
      type: String,
      default:
        '1. This quotation is valid for 15 days from the date of issue.\n2. 50% advance is required to start the work.\n3. Delivery timeline starts after advance payment and final scope confirmation.\n4. Prices are exclusive of applicable taxes unless stated.',
    },
    quoteIntro: {
      type: String,
      default: 'Thank you for your enquiry. Please find below our quotation for the requested work.',
    },


    // Sync state (one bookmark per folder)
    uidValidity: { type: String, default: '' },
    lastUid: { type: Number, default: 0 },
    spamUidValidity: { type: String, default: '' },
    spamLastUid: { type: Number, default: 0 },
    lastSyncAt: { type: Date, default: null },
    lastSyncStatus: { type: String, enum: ['idle', 'success', 'error'], default: 'idle' },
    lastSyncError: { type: String, default: '' },
    lastSyncImported: { type: Number, default: 0 },
  },
  { timestamps: true }
);

settingsSchema.statics.get = async function () {
  return (await this.findOne({ key: 'main' })) || (await this.create({ key: 'main' }));
};

module.exports = mongoose.model('Settings', settingsSchema);
