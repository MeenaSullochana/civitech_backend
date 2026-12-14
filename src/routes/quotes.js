const router = require('express').Router();
const mongoose = require('mongoose');
const Quote = require('../models/Quote');
const Enquiry = require('../models/Enquiry');
const Settings = require('../models/Settings');
const { protect } = require('../middleware/auth');
const { decrypt } = require('../utils/crypto');
const nodemailer = require('nodemailer');
const { buildQuotePdf } = require('../services/quotePdf');

router.use(protect);

const STATUSES = ['draft', 'sent', 'accepted', 'rejected', 'expired'];
const money = (n) => Math.round((Number(n) || 0) * 100) / 100;

function cleanItems(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((it) => ({
      description: String(it.description || '').trim(),
      quantity: Math.max(0, Number(it.quantity) || 0),
      unit: String(it.unit || 'nos').trim() || 'nos',
      rate: Math.max(0, Number(it.rate) || 0),
    }))
    .filter((it) => it.description);
}

function applyBody(quote, b, { adminName } = {}) {
  if (b.clientName !== undefined) quote.clientName = String(b.clientName).trim();
  if (b.clientEmail !== undefined) quote.clientEmail = String(b.clientEmail).toLowerCase().trim();
  if (b.clientPhone !== undefined) quote.clientPhone = String(b.clientPhone).trim();
  if (b.clientCompany !== undefined) quote.clientCompany = String(b.clientCompany).trim();
  if (b.clientAddress !== undefined) quote.clientAddress = String(b.clientAddress).trim();
  if (b.title !== undefined) quote.title = String(b.title).trim() || 'Quotation';
  if (b.intro !== undefined) quote.intro = String(b.intro);
  if (b.items !== undefined) quote.items = cleanItems(b.items);
  if (b.currency !== undefined) quote.currency = String(b.currency || 'INR').toUpperCase().trim();
  if (b.discountPercent !== undefined) quote.discountPercent = Math.min(100, Math.max(0, Number(b.discountPercent) || 0));
  if (b.taxPercent !== undefined) quote.taxPercent = Math.min(100, Math.max(0, Number(b.taxPercent) || 0));
  if (b.taxLabel !== undefined) quote.taxLabel = String(b.taxLabel || 'GST').trim();
  if (b.notes !== undefined) quote.notes = String(b.notes);
  if (b.terms !== undefined) quote.terms = String(b.terms);
  if (b.validUntil !== undefined) quote.validUntil = b.validUntil ? new Date(b.validUntil) : null;
  if (b.status !== undefined && STATUSES.includes(b.status)) quote.status = b.status;
  if (adminName) quote.createdBy = quote.createdBy || adminName;
  quote.recompute();
  return quote;
}

function present(quote, company) {
  const o = quote.toObject ? quote.toObject({ virtuals: true }) : { ...quote };
  o.items = (o.items || []).map((it) => ({
    ...it,
    amount: money((Number(it.quantity) || 0) * (Number(it.rate) || 0)),
  }));
  if (company) o.company = company;
  return o;
}

function companyFrom(s) {
  return {
    name: s.companyName || 'Civitech India Pvt Ltd',
    email: s.companyEmail || s.enquiryEmail || 'civitechin@gmail.com',
    phone: s.companyPhone || '+91 9840098890 / 8056013267 | Ph: 044-2660 2359',
    address:
      s.companyAddress ||
      '#7, Inner Circular Road, Near JJ Indoor Stadium, Kilpauk Garden, Chennai - 600 010.',
    gstin: s.companyGstin || '',
    website: s.companyWebsite || 'https://www.civitechindia.net/',
    logo: s.companyLogo || 'https://www.civitechindia.net/img/logo.jpg',
  };
}

function formatMoney(amount, currency = 'INR') {
  try {
    return new Intl.NumberFormat('en-IN', { style: 'currency', currency, maximumFractionDigits: 2 }).format(amount || 0);
  } catch {
    return `${currency} ${(amount || 0).toFixed(2)}`;
  }
}

function quoteEmailText(quote, company) {
  const lines = [
    `Quotation ${quote.number}`,
    company.name,
    '',
    `Dear ${quote.clientName || 'Customer'},`,
    '',
    quote.intro || 'Please find our quotation attached as a PDF.',
    '',
    `Total: ${formatMoney(quote.total, quote.currency)}`,
  ];
  if (quote.validUntil) lines.push(`Valid until: ${new Date(quote.validUntil).toLocaleDateString('en-IN')}`);
  lines.push('', 'The full quotation PDF is attached to this email.', '', 'Regards,', company.name, company.email, company.phone);
  return lines.filter((l) => l !== undefined).join('\n');
}

function quoteEmailHtml(quote, company) {
  const name = quote.clientName || 'Customer';
  return `
    <div style="font-family:Arial,Helvetica,sans-serif;color:#111827;line-height:1.5;font-size:14px">
      <p>Dear ${name},</p>
      <p>${quote.intro || 'Please find our quotation attached as a PDF.'}</p>
      <p><strong>Quotation:</strong> ${quote.number}<br/>
      <strong>Total:</strong> ${formatMoney(quote.total, quote.currency)}
      ${quote.validUntil ? `<br/><strong>Valid until:</strong> ${new Date(quote.validUntil).toLocaleDateString('en-IN')}` : ''}
      </p>
      <p>Please see the attached PDF for full details.</p>
      <p>Regards,<br/>${company.name || ''}<br/>
      ${company.email || ''}${company.phone ? `<br/>${company.phone}` : ''}</p>
    </div>
  `;
}

router.get('/', async (req, res) => {
  const { status, q, enquiry, page = 1, limit = 20 } = req.query;
  const filter = {};
  if (STATUSES.includes(status)) filter.status = status;
  if (enquiry && mongoose.isValidObjectId(enquiry)) filter.enquiry = enquiry;
  if (q?.trim()) {
    const re = new RegExp(q.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    filter.$or = [{ number: re }, { clientName: re }, { clientEmail: re }, { title: re }, { clientCompany: re }];
  }
  const p = Math.max(1, parseInt(page, 10) || 1);
  const l = Math.min(100, Math.max(1, parseInt(limit, 10) || 20));
  const [items, total] = await Promise.all([
    Quote.find(filter).sort({ createdAt: -1 }).skip((p - 1) * l).limit(l).lean(),
    Quote.countDocuments(filter),
  ]);
  res.json({ items, total, page: p, pages: Math.max(1, Math.ceil(total / l)) });
});

router.get('/defaults', async (req, res) => {
  const s = await Settings.get();
  let client = {};
  if (req.query.enquiry && mongoose.isValidObjectId(req.query.enquiry)) {
    const e = await Enquiry.findById(req.query.enquiry).lean();
    if (e) {
      client = {
        enquiry: e._id,
        clientName: e.fromName || '',
        clientEmail: e.fromEmail || '',
        title: e.subject?.replace(/^\s*((re|fwd?)\s*:\s*)+/i, '').trim() || 'Quotation',
        intro: s.quoteIntro || '',
      };
    }
  }
  res.json({
    company: companyFrom(s),
    taxPercent: s.defaultTaxPercent ?? 18,
    taxLabel: s.defaultTaxLabel || 'GST',
    currency: s.defaultCurrency || 'INR',
    terms: s.defaultTerms || '',
    intro: s.quoteIntro || '',
    validDays: 15,
    ...client,
  });
});

router.get('/:id', async (req, res) => {
  const quote = await Quote.findById(req.params.id);
  if (!quote) return res.status(404).json({ message: 'Quote not found' });
  const s = await Settings.get();
  res.json(present(quote, companyFrom(s)));
});

router.post('/', async (req, res) => {
  const b = req.body || {};
  if (!cleanItems(b.items || []).length) {
    return res.status(400).json({ message: 'Add at least one line item with a description' });
  }
  if (b.enquiry && !mongoose.isValidObjectId(b.enquiry)) {
    return res.status(400).json({ message: 'Invalid enquiry id' });
  }
  if (b.enquiry) {
    const e = await Enquiry.findById(b.enquiry);
    if (!e) return res.status(404).json({ message: 'Enquiry not found' });
  }

  const s = await Settings.get();
  const quote = new Quote({
    number: await Quote.nextNumber(),
    enquiry: b.enquiry || null,
    currency: s.defaultCurrency || 'INR',
    taxPercent: s.defaultTaxPercent ?? 18,
    taxLabel: s.defaultTaxLabel || 'GST',
    terms: s.defaultTerms || '',
    intro: s.quoteIntro || '',
    validUntil: new Date(Date.now() + 15 * 86_400_000),
    createdBy: req.admin.name,
  });
  applyBody(quote, b, { adminName: req.admin.name });
  await quote.save();
  res.status(201).json(present(quote, companyFrom(s)));
});

router.put('/:id', async (req, res) => {
  const quote = await Quote.findById(req.params.id);
  if (!quote) return res.status(404).json({ message: 'Quote not found' });
  const b = req.body || {};
  if (b.items !== undefined && !cleanItems(b.items).length) {
    return res.status(400).json({ message: 'Add at least one line item with a description' });
  }
  applyBody(quote, b);
  await quote.save();
  const s = await Settings.get();
  res.json(present(quote, companyFrom(s)));
});

router.delete('/:id', async (req, res) => {
  const r = await Quote.deleteOne({ _id: req.params.id });
  if (!r.deletedCount) return res.status(404).json({ message: 'Quote not found' });
  res.json({ ok: true });
});

router.post('/:id/send', async (req, res) => {
  const quote = await Quote.findById(req.params.id);
  if (!quote) return res.status(404).json({ message: 'Quote not found' });
  if (!quote.clientEmail) return res.status(400).json({ message: 'Client email is missing on this quote' });

  const s = await Settings.get();
  if (!s.enquiryEmail || !s.appPasswordEnc) {
    return res.status(400).json({ message: 'Configure your enquiry Gmail in Settings before sending quotes' });
  }
  const company = companyFrom(s);
  const subject = req.body?.subject?.trim() || `${quote.title || 'Quotation'} ${quote.number}`;
  const message = req.body?.message?.trim() || quoteEmailText(quote, company);

  let pdfBuffer = null;
  try {
    pdfBuffer = await buildQuotePdf(quote.toObject ? quote.toObject() : quote, company);
  } catch (err) {
    console.error('[quotes/send] PDF failed, sending email without attachment:', err.message);
  }

  const transporter = nodemailer.createTransport({
    host: s.smtpHost,
    port: s.smtpPort,
    secure: s.smtpPort === 465,
    auth: { user: s.enquiryEmail, pass: decrypt(s.appPasswordEnc) },
    connectionTimeout: 20000,
    greetingTimeout: 15000,
    socketTimeout: 30000,
  });

  try {
    await transporter.sendMail({
      from: company.name ? `"${company.name.replace(/"/g, '')}" <${s.enquiryEmail}>` : s.enquiryEmail,
      to: quote.clientName ? `"${quote.clientName.replace(/"/g, '')}" <${quote.clientEmail}>` : quote.clientEmail,
      subject,
      text: message,
      html: quoteEmailHtml(quote, company),
      attachments: pdfBuffer
        ? [
            {
              filename: `${quote.number || 'quotation'}.pdf`,
              content: pdfBuffer,
              contentType: 'application/pdf',
            },
          ]
        : [],
    });
  } catch (err) {
    console.error('[quotes/send] SMTP failed:', err.message);
    const e = new Error(err.responseText || err.message || 'Failed to send quote email');
    e.status = 502;
    throw e;
  }

  quote.status = 'sent';
  quote.sentAt = new Date();
  await quote.save();

  // Optionally drop a note into the enquiry conversation as an outgoing reply marker
  if (quote.enquiry) {
    const enquiry = await Enquiry.findById(quote.enquiry);
    if (enquiry) {
      enquiry.replies.push({
        direction: 'out',
        text: `Quotation ${quote.number} sent.\n\nTotal: ${formatMoney(quote.total, quote.currency)}\n\n${message}`,
        subject,
        fromEmail: s.enquiryEmail,
        sentBy: req.admin.name,
      });
      enquiry.status = 'replied';
      enquiry.lastFrom = 'you';
      enquiry.lastActivityAt = new Date();
      enquiry.snippet = `↩ Quotation ${quote.number} sent`;
      await enquiry.save();
    }
  }

  res.json(present(quote, company));
});

module.exports = router;
