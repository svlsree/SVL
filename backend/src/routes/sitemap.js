const express = require('express');
const logger = require('../lib/logger');
const { generateLiveSitemapXml } = require('../services/sitemapService');

const router = express.Router();

async function sendSitemapResponse(req, res, productImagesOnly) {
  try {
    const { xml } = await generateLiveSitemapXml(null, { productImagesOnly });
    res.setHeader('Content-Type', 'application/xml; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=30, must-revalidate');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return res.status(200).send(xml);
  } catch (err) {
    logger.error('sitemap_generation_failed', {
      productImagesOnly,
      status: err.status || 500,
      message: err.message
    });
    const status = err.status || 500;
    return res
      .status(status)
      .type('text/plain; charset=utf-8')
      .send('Sitemap is temporarily unavailable.');
  }
}

router.get('/sitemap.xml', (req, res) => sendSitemapResponse(req, res, false));
router.get('/image-sitemap.xml', (req, res) => sendSitemapResponse(req, res, true));

module.exports = router;
