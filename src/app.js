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
  app.use('/api', authRoutes);
  app.use('/api', subscriberRoutes);
  app.use('/api/admin', adminRoutes);

  // Static frontend ONLY (uploads are NEVER exposed publicly!)
  const publicDir = path.resolve(__dirname, '..', 'public');
  app.use(express.static(publicDir));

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
