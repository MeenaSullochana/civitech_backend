const PDFDocument = require('pdfkit');
const https = require('https');
const http = require('http');

function formatMoney(amount, currency = 'INR') {
  try {
    return new Intl.NumberFormat('en-IN', { style: 'currency', currency, maximumFractionDigits: 2 }).format(amount || 0);
  } catch {
    return `${currency} ${Number(amount || 0).toFixed(2)}`;
  }
}

function shortDate(d) {
  if (!d) return '';
  try {
    return new Date(d).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
  } catch {
    return '';
  }
}

function fetchBuffer(url, timeoutMs = 2500) {
  return new Promise((resolve) => {
    if (!url || !/^https?:\/\//i.test(url)) return resolve(null);
    let settled = false;
    const done = (v) => {
      if (settled) return;
      settled = true;
      resolve(v);
    };
    const lib = url.startsWith('https') ? https : http;
    const req = lib.get(url, { timeout: timeoutMs }, (res) => {
      if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        return fetchBuffer(res.headers.location, timeoutMs).then(done);
      }
      if (res.statusCode !== 200) {
        res.resume();
        return done(null);
      }
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => done(Buffer.concat(chunks)));
      res.on('error', () => done(null));
    });
    req.on('error', () => done(null));
    req.on('timeout', () => {
      req.destroy();
      done(null);
    });
    setTimeout(() => {
      req.destroy();
      done(null);
    }, timeoutMs + 200);
  });
}

function lineAmount(it) {
  return Math.round((Number(it.quantity) || 0) * (Number(it.rate) || 0) * 100) / 100;
}

/**
 * Build a quotation PDF buffer (logo + bill-to + items + totals).
 */
async function buildQuotePdf(quote, company = {}) {
  const logoBuf = await fetchBuffer(company.logo, 2500);

  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 48 });
    const chunks = [];
    const timer = setTimeout(() => {
      try { doc.end(); } catch { /* ignore */ }
      reject(new Error('PDF generation timed out'));
    }, 15000);

    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => {
      clearTimeout(timer);
      resolve(Buffer.concat(chunks));
    });
    doc.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });

    try {
      const pageW = doc.page.width;
      const left = doc.page.margins.left;
      const right = pageW - doc.page.margins.right;
      const navy = '#0b2a6b';
      const muted = '#4b5563';
      const contentW = right - left;

      let y = 48;
      if (logoBuf) {
        try {
          doc.image(logoBuf, left, y, { width: 100, height: 90, fit: [100, 90] });
        } catch {
          doc.fillColor(navy).font('Helvetica-Bold').fontSize(16).text(company.name || 'Civitech India Pvt Ltd', left, y, { width: 220 });
        }
      } else {
        doc.fillColor(navy).font('Helvetica-Bold').fontSize(16).text(company.name || 'Civitech India Pvt Ltd', left, y, { width: 220 });
      }

      const metaX = right - 200;
      doc.fillColor('#c4122f').font('Helvetica-Bold').fontSize(10).text('QUOTATION', metaX, y, { width: 200, align: 'right' });
      doc.fillColor(navy).font('Helvetica-Bold').fontSize(16).text(String(quote.number || ''), metaX, y + 16, { width: 200, align: 'right' });
      doc.fillColor(muted).font('Helvetica').fontSize(9);
      doc.text(`Date: ${shortDate(quote.createdAt || new Date())}`, metaX, y + 38, { width: 200, align: 'right' });
      if (quote.validUntil) {
        doc.text(`Valid until: ${shortDate(quote.validUntil)}`, metaX, y + 52, { width: 200, align: 'right' });
      }

      y = 150;
      doc.moveTo(left, y).strokeColor(navy).lineWidth(2).lineTo(right, y).stroke();
      y += 16;

      const colW = contentW / 2 - 12;
      doc.fillColor(navy).font('Helvetica-Bold').fontSize(9).text('BILL TO', left, y);
      doc.text('REGARDING', left + colW + 24, y);
      y += 14;

      doc.fillColor('#111827').font('Helvetica-Bold').fontSize(11).text(quote.clientName || quote.clientEmail || 'Client', left, y, { width: colW });
      doc.text(quote.title || 'Quotation', left + colW + 24, y, { width: colW });
      y += 16;

      doc.fillColor(muted).font('Helvetica').fontSize(9);
      const billLines = [
        quote.clientCompany,
        quote.clientEmail ? `Email: ${quote.clientEmail}` : '',
        quote.clientPhone ? `Phone: ${quote.clientPhone}` : '',
        quote.clientAddress || '',
      ].filter(Boolean);
      const billStart = y;
      billLines.forEach((line) => {
        doc.text(String(line), left, y, { width: colW });
        y += 12;
      });

      let ry = billStart;
      if (quote.intro) {
        doc.fillColor(muted).font('Helvetica').fontSize(9).text(String(quote.intro), left + colW + 24, ry, { width: colW });
        ry = doc.y;
      }
      y = Math.max(y, ry) + 16;

      const cols = [
        { key: '#', w: 28, align: 'center' },
        { key: 'Description', w: contentW - 28 - 48 - 48 - 80 - 90, align: 'left' },
        { key: 'Qty', w: 48, align: 'center' },
        { key: 'Unit', w: 48, align: 'center' },
        { key: 'Rate', w: 80, align: 'right' },
        { key: 'Amount', w: 90, align: 'right' },
      ];

      doc.rect(left, y, contentW, 22).fill(navy);
      let x = left;
      doc.fillColor('#fff').font('Helvetica-Bold').fontSize(8);
      cols.forEach((c) => {
        doc.text(c.key.toUpperCase(), x + 4, y + 7, { width: c.w - 8, align: c.align });
        x += c.w;
      });
      y += 26;

      doc.fillColor('#111827').font('Helvetica').fontSize(9);
      (quote.items || []).forEach((it, i) => {
        if (y > doc.page.height - 120) {
          doc.addPage();
          y = 48;
        }
        const desc = String(it.description || '');
        const rowH = Math.max(18, doc.heightOfString(desc, { width: cols[1].w - 8 }) + 8);
        x = left;
        const vals = [
          String(i + 1),
          desc,
          String(it.quantity ?? ''),
          String(it.unit || ''),
          formatMoney(it.rate, quote.currency),
          formatMoney(lineAmount(it), quote.currency),
        ];
        vals.forEach((v, idx) => {
          doc.text(v, x + 4, y + 4, { width: cols[idx].w - 8, align: cols[idx].align });
          x += cols[idx].w;
        });
        y += rowH;
        doc.moveTo(left, y).strokeColor('#e5e7eb').lineWidth(0.5).lineTo(right, y).stroke();
        y += 4;
      });

      y += 10;
      doc.moveTo(left, y).strokeColor(navy).lineWidth(1.5).lineTo(right, y).stroke();
      y += 14;

      const termsW = contentW * 0.55;
      const totalsX = left + termsW + 16;
      const totalsW = contentW - termsW - 16;
      let termsY = y;

      if (quote.notes) {
        doc.fillColor(navy).font('Helvetica-Bold').fontSize(9).text('NOTES', left, termsY);
        termsY += 12;
        doc.fillColor(muted).font('Helvetica').fontSize(8).text(String(quote.notes), left, termsY, { width: termsW });
        termsY = doc.y + 10;
      }
      if (quote.terms) {
        doc.fillColor(navy).font('Helvetica-Bold').fontSize(9).text('TERMS & CONDITIONS', left, termsY);
        termsY += 12;
        doc.fillColor(muted).font('Helvetica').fontSize(8).text(String(quote.terms), left, termsY, { width: termsW });
        termsY = doc.y;
      }

      let ty = y;
      const rows = [['Subtotal', formatMoney(quote.subtotal, quote.currency)]];
      if (quote.discountAmount > 0) {
        rows.push([`Discount (${quote.discountPercent}%)`, `-${formatMoney(quote.discountAmount, quote.currency)}`]);
      }
      rows.push([`${quote.taxLabel || 'GST'} (${quote.taxPercent}%)`, formatMoney(quote.taxAmount, quote.currency)]);

      doc.font('Helvetica').fontSize(9).fillColor(muted);
      rows.forEach(([label, val]) => {
        doc.text(label, totalsX, ty, { width: totalsW * 0.5 });
        doc.fillColor('#111827').text(val, totalsX + totalsW * 0.45, ty, { width: totalsW * 0.55, align: 'right' });
        doc.fillColor(muted);
        ty += 16;
      });

      doc.rect(totalsX, ty, totalsW, 28).fill(navy);
      doc.fillColor('#fff').font('Helvetica-Bold').fontSize(11);
      doc.text('Total', totalsX + 10, ty + 8);
      doc.text(formatMoney(quote.total, quote.currency), totalsX + 10, ty + 8, { width: totalsW - 20, align: 'right' });

      const footY = Math.max(termsY, ty + 48) + 24;
      doc.fillColor(muted).font('Helvetica').fontSize(8);
      doc.text(`Prepared by ${quote.createdBy || 'Admin'}`, left, footY);
      doc.fillColor(navy).font('Helvetica-Oblique').text('Thank you for your business.', right - 180, footY, { width: 180, align: 'right' });

      doc.end();
    } catch (err) {
      clearTimeout(timer);
      reject(err);
    }
  });
}

module.exports = { buildQuotePdf, formatMoney };
