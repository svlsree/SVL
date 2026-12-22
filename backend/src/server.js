const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const { env, validateStartupEnv } = require('./config/env');
const logger = require('./lib/logger');

const healthRoutes = require('./routes/health');
const authRoutes = require('./routes/auth');
const catalogRoutes = require('./routes/catalog');
const driveRoutes = require('./routes/drive');
const leadershipRoutes = require('./routes/leadership');
const quotationRoutes = require('./routes/quotations');
const adminRoutes = require('./routes/admin');
const maintenanceRoutes = require('./routes/maintenance');
const siteInfoRoutes = require('./routes/siteInfo');
const sitemapRoutes = require('./routes/sitemap');

function createApp() {
  const app = express();

  app.set('trust proxy', 1);

  app.use(
    helmet({
      crossOriginResourcePolicy: { policy: 'cross-origin' }
    })
  );

  app.use(
    cors({
      origin(origin, callback) {
        // Allow server-to-server, curl, or same-origin requests with no Origin header
        if (!origin) return callback(null, true);
        if (env.nodeEnv !== 'production') {
          if (/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin)) {
            return callback(null, true);
          }
        }
        if (env.allowedOrigins.length === 0 || env.allowedOrigins.includes(origin)) {
          return callback(null, true);
        }
        const vercelOrigins = [
          process.env.VERCEL_URL,
          process.env.VERCEL_BRANCH_URL,
          process.env.VERCEL_PROJECT_PRODUCTION_URL
        ]
          .filter(Boolean)
          .map((host) => `https://${String(host).replace(/^https?:\/\//, '').replace(/\/+$/, '')}`);
        if (vercelOrigins.includes(origin)) {
          return callback(null, true);
        }
        return callback(new Error('Origin not allowed by CORS policy.'));
      },
      credentials: true,
      methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
      allowedHeaders: ['Content-Type', 'Authorization', 'X-Idempotency-Key']
    })
  );

  app.use(
    rateLimit({
      windowMs: 60 * 1000,
      max: 240,
      standardHeaders: true,
      legacyHeaders: false,
      skip: (req) =>
        req.method === 'GET' &&
        (req.path.startsWith('/api/drive/images/') ||
          req.path.startsWith('/images/') ||
          req.path === '/sitemap.xml' ||
          req.path === '/image-sitemap.xml' ||
          req.path === '/api/sitemap.xml' ||
          req.path === '/api/image-sitemap.xml')
    })
  );

  app.use(express.json({ limit: '2mb' }));
  app.use(express.urlencoded({ extended: false }));

  app.use((req, res, next) => {
    const start = Date.now();
    res.on('finish', () => {
      logger.info('http_request', {
        method: req.method,
        path: req.originalUrl.split('?')[0],
        status: res.statusCode,
        durationMs: Date.now() - start
      });
    });
    next();
  });

  app.get('/', (_req, res) => {
    res.json({
      ok: true,
      service: 'svl-machines-backend',
      status: 'running',
      health: '/api/health'
    });
  });

  app.use('/api/health', healthRoutes);
  app.use('/api/auth', authRoutes);
  app.use('/api', catalogRoutes);
  app.use('/api/drive', driveRoutes);
  app.use('/images', driveRoutes.seoImagesRouter);
  app.use('/api/leadership', leadershipRoutes);
  app.use('/api/quotations', quotationRoutes);
  app.use('/api/admin', adminRoutes);
  app.use('/api/maintenance', maintenanceRoutes);
  app.use('/api', siteInfoRoutes);
  app.use('/api', sitemapRoutes);
  app.use('/', sitemapRoutes);

  app.use('/api', (_req, res) => {
    res.status(404).json({ ok: false, error: 'API route not found.' });
  });

  app.use((err, _req, res, _next) => {
    const status = err.status || (err.message?.includes('CORS') ? 403 : 500);
    logger.error('unhandled_api_error', {
      status,
      message: err.message
    });
    res.status(status).json({
      ok: false,
      error: status >= 500 ? 'Internal server error.' : err.message
    });
  });

  return app;
}

const app = createApp();
app.createApp = createApp;

if (require.main === module) {
  validateStartupEnv(logger);
  app.listen(env.port, '0.0.0.0', () => {
    logger.info('server_listening', {
      port: env.port,
      nodeEnv: env.nodeEnv
    });
  });
}

module.exports = app;
