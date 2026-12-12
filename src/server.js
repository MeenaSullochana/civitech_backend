const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const morgan = require('morgan');

const env = require('./config/env');
const connectDB = require('./config/db');
const Admin = require('./models/Admin');
const Enquiry = require('./models/Enquiry');
const { notFound, errorHandler } = require('./middleware/error');
const { startScheduler } = require('./services/scheduler');

const app = express();

app.use(
  helmet({
    // Allow the Netlify frontend to call this API from another origin
    crossOriginResourcePolicy: { policy: 'cross-origin' },
  })
);
app.use(
  cors({
    origin(origin, cb) {
      // Non-browser clients (curl, Render health checks) send no Origin
      if (!origin || env.corsOrigins.includes(origin)) return cb(null, true);
      return cb(new Error(`CORS blocked for origin: ${origin}`));
    },
    credentials: true,
  })
);
app.use(express.json({ limit: '1mb' }));
if (env.nodeEnv !== 'test') app.use(morgan('dev'));

app.get('/api/health', (req, res) => res.json({ ok: true, time: new Date().toISOString() }));
app.use('/api/auth', require('./routes/auth'));
app.use('/api/settings', require('./routes/settings'));
app.use('/api/enquiries', require('./routes/enquiries'));
app.use('/api/dashboard', require('./routes/dashboard'));
app.use('/api/quotes', require('./routes/quotes'));

app.use(notFound);
app.use(errorHandler);

async function seedAdmin() {
  if (await Admin.countDocuments()) return;
  await Admin.create({
    name: env.adminName,
    email: env.adminEmail,
    password: await Admin.hash(env.adminPassword),
  });
  console.log(`[seed] admin created: ${env.adminEmail}`);
}

(async () => {
  try {
    await connectDB();
    await seedAdmin();
    // Older enquiries predate conversation tracking: give them an activity time.
    await Enquiry.updateMany(
      { lastActivityAt: { $exists: false } },
      [{ $set: { lastActivityAt: '$receivedAt' } }],
      { updatePipeline: true }
    );
    startScheduler();
    app.listen(env.port, () => console.log(`[api] listening on http://localhost:${env.port}`));
  } catch (err) {
    console.error('[fatal]', err.message);
    if (/ECONNREFUSED|ENOTFOUND|ServerSelection|querySrv/i.test(err.message + err.name)) {
      console.error(
        `[fatal] Cannot reach MongoDB at "${env.mongoUri.replace(/\/\/[^@]*@/, '//***@')}".\n` +
          '        Start a local MongoDB, or set MONGODB_URI in backend/.env to a MongoDB Atlas connection string.'
      );
    }
    process.exit(1);
  }
})();
