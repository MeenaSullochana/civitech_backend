const mongoose = require('mongoose');

// One message in the conversation after the original enquiry.
// direction 'out' = sent from LeadMail, 'in' = the customer's reply arriving in Gmail.
const replySchema = new mongoose.Schema(
  {
    direction: { type: String, enum: ['in', 'out'], default: 'out' },
    text: String,
    subject: String,
    messageId: String,
    fromName: String,
    fromEmail: String,
    attachments: [{ filename: String, size: Number, contentType: String, _id: false }],
    sentAt: { type: Date, default: Date.now },
    sentBy: String,
  },
  { _id: true }
);

const enquirySchema = new mongoose.Schema(
  {
    // Unique identity of the email (Message-ID header, or uidValidity:uid fallback)
    messageId: { type: String, required: true, unique: true },
    uid: Number,
    threadRefs: [String],

    fromName: { type: String, default: '' },
    fromEmail: { type: String, required: true, lowercase: true, index: true },
    toEmail: { type: String, default: '' },
    subject: { type: String, default: '(no subject)' },
    text: { type: String, default: '' },
    html: { type: String, default: '' }, // sanitized
    snippet: { type: String, default: '' },
    attachments: [{ filename: String, size: Number, contentType: String, _id: false }],
    receivedAt: { type: Date, required: true, index: true },
    // Bumped whenever a message is added to the thread (used for sorting the inbox)
    lastActivityAt: { type: Date, index: true },
    lastFrom: { type: String, enum: ['customer', 'you'], default: 'customer' },
    folder: { type: String, enum: ['inbox', 'spam'], default: 'inbox', index: true },

    status: { type: String, enum: ['new', 'read', 'replied', 'archived'], default: 'new', index: true },
    starred: { type: Boolean, default: false },
    note: { type: String, default: '' },
    replies: [replySchema],
  },
  { timestamps: true }
);

enquirySchema.index({ subject: 'text', text: 'text', fromName: 'text', fromEmail: 'text' });

module.exports = mongoose.model('Enquiry', enquirySchema);
