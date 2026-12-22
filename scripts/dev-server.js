const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC_DIR = path.resolve(__dirname, '..');
const API_PROXY_TARGET = (
  process.env.API_PROXY_TARGET ||
  process.env.BACKEND_URL ||
  'http://127.0.0.1:4000'
).replace(/\/+$/, '');

function loadPublicEnv() {
  const out = {};
  for (const filename of ['.env', '.env.local']) {
    const envPath = path.join(PUBLIC_DIR, filename);
    if (!fs.existsSync(envPath)) continue;
    const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const idx = trimmed.indexOf('=');
      if (idx <= 0) continue;
      const k = trimmed.slice(0, idx).trim();
      const v = trimmed.slice(idx + 1).trim();
      if (
        [
          'VITE_SUPABASE_URL',
          'VITE_SUPABASE_ANON_KEY',
          'VITE_SUPABASE_PUBLISHABLE_KEY',
          'VITE_API_BASE_URL',
          'VITE_GOOGLE_CLIENT_ID',
          'VITE_GOOGLE_PICKER_API_KEY',
          'VITE_CUSTOMER_SITE_URL',
          'VITE_ADMIN_SITE_URL',
          'SUPABASE_URL',
          'SUPABASE_PUBLISHABLE_KEY',
          'SUPABASE_ANON_KEY'
        ].includes(k)
      ) {
        out[k] = v;
      }
    }
  }
  return {
    supabaseUrl: process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL || out.VITE_SUPABASE_URL || out.SUPABASE_URL || '',
    supabaseAnonKey:
      process.env.VITE_SUPABASE_ANON_KEY ||
      process.env.VITE_SUPABASE_PUBLISHABLE_KEY ||
      out.VITE_SUPABASE_ANON_KEY ||
      out.SUPABASE_PUBLISHABLE_KEY ||
      out.SUPABASE_ANON_KEY ||
      '',
    apiBaseUrl: (process.env.VITE_API_BASE_URL || out.VITE_API_BASE_URL || '').replace(/\/+$/, ''),
    googleClientId: process.env.VITE_GOOGLE_CLIENT_ID || out.VITE_GOOGLE_CLIENT_ID || '',
    googlePickerApiKey: process.env.VITE_GOOGLE_PICKER_API_KEY || out.VITE_GOOGLE_PICKER_API_KEY || '',
    customerSiteUrl: (process.env.VITE_CUSTOMER_SITE_URL || out.VITE_CUSTOMER_SITE_URL || '').replace(/\/+$/, ''),
    adminSiteUrl: (process.env.VITE_ADMIN_SITE_URL || out.VITE_ADMIN_SITE_URL || '').replace(/\/+$/, '')
  };
}

const BLOCKED_PREFIXES = [
  '.git',
  '.github',
  '.agents',
  'node_modules',
  'scripts',
  'backend',
  'supabase',
  'server.js',
  'package.json',
  'package-lock.json',
  'skills-lock.json',
  '.gitignore'
];

const MIME_TYPES = {
  '.html': 'text/html',
  '.xml': 'application/xml; charset=utf-8',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.mp4': 'video/mp4',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2'
};

const CATEGORY_ROUTE_ALIASES = new Set([
  '/agricultural.html',
  '/construction.html',
  '/industrial.html',
  '/food-processing.html',
  '/printing-machinery.html',
  '/medical-cleaning.html',
  '/recycling-waste.html',
  '/commercial-vehicles.html',
  '/power-tools.html',
  '/components-parts.html'
]);

function proxyToBackend(req, res) {
  const target = new URL(req.url, API_PROXY_TARGET);
  const client = target.protocol === 'https:' ? https : http;
  const proxyReq = client.request(
    target,
    {
      method: req.method,
      headers: {
        ...req.headers,
        host: target.host
      }
    },
    (proxyRes) => {
      res.writeHead(proxyRes.statusCode || 502, proxyRes.headers);
      proxyRes.pipe(res);
    }
  );
  proxyReq.on('error', () => {
    if (!res.headersSent) {
      res.writeHead(502, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: 'Backend API is unavailable at ' + API_PROXY_TARGET }));
    }
  });
  req.pipe(proxyReq);
}

function tryProxyXmlWithStaticFallback(reqPath, res, serveStaticFallback) {
  const target = new URL(`/api${reqPath}`, API_PROXY_TARGET);
  const client = target.protocol === 'https:' ? https : http;
  let settled = false;

  const proxyReq = client.get(target, { timeout: 3000 }, (proxyRes) => {
    if (proxyRes.statusCode !== 200) {
      proxyRes.resume();
      if (!settled) {
        settled = true;
        serveStaticFallback();
      }
      return;
    }
    const chunks = [];
    proxyRes.on('data', (chunk) => chunks.push(chunk));
    proxyRes.on('end', () => {
      if (settled) return;
      settled = true;
      const body = Buffer.concat(chunks);
      if (!body.toString('utf8').includes('<urlset')) {
        serveStaticFallback();
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'application/xml; charset=utf-8',
        'Content-Length': body.length,
        'Cache-Control': 'no-cache'
      });
      res.end(body);
    });
  });

  proxyReq.on('timeout', () => proxyReq.destroy());
  proxyReq.on('error', () => {
    if (!settled) {
      settled = true;
      serveStaticFallback();
    }
  });
}

const server = http.createServer((req, res) => {
  let reqPath;
  try {
    reqPath = decodeURI((req.url || '/').split('?')[0]);
  } catch {
    res.writeHead(400, { 'Content-Type': 'text/plain' });
    res.end('Bad Request');
    return;
  }

  if (reqPath.startsWith('/api/') || reqPath.startsWith('/images/')) {
    return proxyToBackend(req, res);
  }

  if (reqPath === '/sitemap.xml' || reqPath === '/image-sitemap.xml') {
    const staticXmlPath = path.join(PUBLIC_DIR, reqPath.slice(1));
    return tryProxyXmlWithStaticFallback(reqPath, res, () => {
      fs.readFile(staticXmlPath, (err, content) => {
        if (err) {
          res.writeHead(404, { 'Content-Type': 'text/plain' });
          res.end('404 Not Found');
          return;
        }
        res.writeHead(200, {
          'Content-Type': 'application/xml; charset=utf-8',
          'Content-Length': content.length,
          'Cache-Control': 'no-cache'
        });
        res.end(content);
      });
    });
  }

  if (reqPath === '/js/runtime-config.js') {
    const cfg = loadPublicEnv();
    res.writeHead(200, {
      'Content-Type': 'text/javascript',
      'Cache-Control': 'no-cache'
    });
    res.end(`window.__SVL_CONFIG__ = Object.freeze(${JSON.stringify(cfg, null, 2)});\n`);
    return;
  }

  const CLEAN_PAGE_MAP = new Map([
    ['/admin', '/admin.html'],
    ['/category', '/category.html'],
    ['/product', '/product.html'],
    ['/products-and-services', '/products-and-services.html'],
    ['/profile', '/profile.html'],
    ['/photos', '/photos.html'],
    ['/corporate-video', '/corporate-video.html'],
    ['/testimonial', '/testimonial.html'],
    ['/sitemap', '/sitemap.html'],
    ['/privacy-policy', '/privacy-policy.html'],
    ['/terms-of-service', '/terms-of-service.html']
  ]);

  const queryPart = (req.url || '').includes('?') ? (req.url || '').slice((req.url || '').indexOf('?')) : '';
  if (reqPath === '/index.html') {
    res.writeHead(302, { Location: `/${queryPart}` });
    return;
  }
  if (/^\/(category|product|products-and-services|profile|photos|corporate-video|testimonial|sitemap|privacy-policy|terms-of-service)\.html$/i.test(reqPath)) {
    res.writeHead(302, { Location: `${reqPath.replace(/\.html$/i, '')}${queryPart}` });
    return;
  }

  const hostLower = String(req.headers['x-forwarded-host'] || req.headers.host || '').toLowerCase();
  if ((hostLower.startsWith('adminsree.') || hostLower.startsWith('admin.')) && (reqPath === '/' || reqPath === '')) {
    reqPath = '/admin.html';
  } else if (reqPath === '/' || reqPath === '') {
    reqPath = '/index.html';
  } else if (CLEAN_PAGE_MAP.has(reqPath)) {
    reqPath = CLEAN_PAGE_MAP.get(reqPath);
  } else if (CATEGORY_ROUTE_ALIASES.has(reqPath)) {
    reqPath = '/category.html';
  } else if (reqPath === '/enquiry.html') {
    reqPath = '/index.html';
  }

  const filePath = path.resolve(PUBLIC_DIR, '.' + path.posix.normalize('/' + reqPath));
  const rel = path.relative(PUBLIC_DIR, filePath);

  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    res.writeHead(403, { 'Content-Type': 'text/plain' });
    res.end('Forbidden');
    return;
  }

  const topSegment = rel.split(path.sep)[0].toLowerCase();
  if (topSegment.startsWith('.') || BLOCKED_PREFIXES.includes(topSegment)) {
    res.writeHead(403, { 'Content-Type': 'text/plain' });
    res.end('Forbidden');
    return;
  }

  fs.stat(filePath, (err, stats) => {
    if (err || !stats.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('404 Not Found');
      return;
    }

    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';

    res.writeHead(200, {
      'Content-Type': contentType,
      'Content-Length': stats.size,
      'Cache-Control': ['.jpg', '.jpeg', '.png', '.webp', '.svg'].includes(ext) ? 'public, max-age=86400' : 'no-cache',
      'Access-Control-Allow-Origin': '*'
    });

    const stream = fs.createReadStream(filePath);
    stream.on('error', () => {
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'text/plain' });
        res.end('Internal Server Error');
      } else {
        res.destroy();
      }
    });
    res.on('close', () => stream.destroy());
    stream.pipe(res);
  });
});

if (require.main === module) {
  server.listen(PORT, '0.0.0.0', () => {
    process.stdout.write(`Frontend server running at http://localhost:${PORT}/ (proxying /api/* to ${API_PROXY_TARGET})\n`);
  });
}

module.exports = (req, res) => server.emit('request', req, res);
module.exports.server = server;
