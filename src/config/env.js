require('dotenv').config();

const env = {
  nodeEnv: process.env.NODE_ENV || 'development',
  port: Number(process.env.PORT) || 5000,
  mongoUri: process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/leademail',
  jwtSecret: process.env.JWT_SECRET || 'insecure-dev-secret',
  encryptionKey: process.env.ENCRYPTION_KEY || process.env.JWT_SECRET || 'insecure-dev-key',
  adminEmail: (process.env.ADMIN_EMAIL || 'admin@leademail.com').toLowerCase(),
  adminPassword: process.env.ADMIN_PASSWORD || 'Admin@12345',
  adminName: process.env.ADMIN_NAME || 'Administrator',
  clientUrl: process.env.CLIENT_URL || 'http://localhost:5173',
};

// Always allow the production Netlify app + local Vite, plus anything in CLIENT_URL.
env.corsOrigins = [
  ...String(env.clientUrl)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
  'https://civi-tech.netlify.app',
  'http://localhost:5173',
].filter((v, i, a) => a.indexOf(v) === i);


// Always allow the production Netlify app + local Vite, plus anything in CLIENT_URL.
env.corsOrigins = [
  ...String(env.clientUrl)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
  'https://civi-tech.netlify.app',
  'http://localhost:5173',
].filter((v, i, a) => a.indexOf(v) === i);


if (env.nodeEnv === 'production' && env.jwtSecret === 'insecure-dev-secret') {
  throw new Error('JWT_SECRET must be set in production');
}

module.exports = env;
