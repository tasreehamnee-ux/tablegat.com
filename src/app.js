require('dotenv').config();
const path = require('path');
const express = require('express');
const helmet = require('helmet');
const cookieParser = require('cookie-parser');
const { initDatabase } = require('./db');
const { attachUser } = require('./auth');
const authRoutes = require('./routes/authRoutes');
const subscriberRoutes = require('./routes/subscriberRoutes');
const adminRoutes = require('./routes/adminRoutes');
const devRoutes = require('./routes/devRoutes');

function createApp() {
  const app = express();

  // Required behind Vercel / cloud reverse proxies for Secure cookies & rate limiting
  app.set('trust proxy', 1);

  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
          fontSrc: ["'self'", 'https://fonts.gstatic.com', 'data:'],
          scriptSrc: ["'self'"],
          imgSrc: ["'self'", 'data:', 'blob:'],
          frameSrc: ["'self'", 'blob:'],
          objectSrc: ["'self'", 'blob:']
        }
      }
    })
  );

  app.use(express.json({ limit: '4mb' }));
  app.use(express.urlencoded({ extended: true }));
  app.use(cookieParser(process.env.SESSION_SECRET || 'dev-session-secret'));

  // Lightweight health check (runs before DB init, exposes zero secrets)
  app.get('/api/health', (req, res) => {
    res.json({
      ok: true,
      vercel: Boolean(process.env.VERCEL),
      netlify: Boolean(process.env.NETLIFY || process.env.AWS_LAMBDA_FUNCTION_NAME),
      node: process.version,
      env_check: {
        FIREBASE_PROJECT_ID: Boolean(process.env.FIREBASE_PROJECT_ID),
        FIREBASE_WEB_API_KEY: Boolean(process.env.FIREBASE_WEB_API_KEY),
        FIREBASE_SERVER_EMAIL: Boolean(process.env.FIREBASE_SERVER_EMAIL),
        FIREBASE_SERVER_PASSWORD: Boolean(process.env.FIREBASE_SERVER_PASSWORD),
        SERVICE_ACCOUNT: Boolean(
          process.env.FIREBASE_SERVICE_ACCOUNT_JSON ||
          process.env.FIREBASE_SERVICE_ACCOUNT_BASE64 ||
          (process.env.FIREBASE_CLIENT_EMAIL && process.env.FIREBASE_PRIVATE_KEY)
        ),
        EMAIL_CONFIGURED: Boolean(
          process.env.GAS_EMAIL_URL ||
          (process.env.BREVO_API_KEY && process.env.SMTP_FROM_EMAIL) ||
          (process.env.RESEND_API_KEY && process.env.SMTP_FROM_EMAIL) ||
          (process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS)
        ),
        EMAIL_PROVIDER_ENV: process.env.EMAIL_PROVIDER || null,
        SMTP_ENABLED_ENV: process.env.SMTP_ENABLED || null,
        GAS_URL_TAIL: process.env.GAS_EMAIL_URL ? process.env.GAS_EMAIL_URL.trim().slice(-12) : null,
        HAS_GAS_SECRET: Boolean(process.env.GAS_EMAIL_SECRET)
      }
    });
  });

  // Ensure Firebase / DB is initialized cleanly on every serverless cold start
  app.use('/api', async (req, res, next) => {
    try {
      await initDatabase();
      return next();
    } catch (err) {
      return next(err);
    }
  });

  app.use('/api', attachUser);

  // API routes
  app.use('/api/dev', devRoutes);
  app.use('/api', authRoutes);
  app.use('/api', subscriberRoutes);
  app.use('/api/admin', adminRoutes);

  // Static frontend ONLY (uploads are NEVER exposed publicly!)
  const publicDir = path.resolve(__dirname, '..', 'public');
  app.use(
    express.static(publicDir, {
      setHeaders: (res, filePath) => {
        if (/\.(html|json)$/i.test(filePath) || /sw\.js$/i.test(filePath)) {
          res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
        } else if (/\.(ico|png|jpg|jpeg|svg|css|js)$/i.test(filePath)) {
          res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate');
        }
      }
    })
  );

  // Dedicated Developer Control Panel page (completely hidden from regular portal UI)
  app.get(['/dev', '/dev/*'], (req, res) => {
    return res.sendFile(path.join(publicDir, 'dev.html'));
  });

  // SPA fallback
  app.get('*', (req, res) => {
    if (req.path.startsWith('/api/')) {
      return res.status(404).json({ error: 'المسار المطلوب غير موجود.' });
    }
    return res.sendFile(path.join(publicDir, 'index.html'));
  });

  // Global error handler
  app.use((err, req, res, next) => {
    console.error('[Server Error]', err);
    if (err.code === 'LIMIT_FILE_SIZE') {
      return res.status(400).json({ error: 'حجم الملف يتجاوز الحد الأقصى المسموح به.' });
    }
    const status = err.status || 500;
    res.status(status).json({
      error: err.message || 'حدث خطأ غير متوقع في الخادم.'
    });
  });

  return app;
}

module.exports = { createApp };
