const express = require('express');
const { requireAdmin } = require('../lib/supabase');

const router = express.Router();

router.get('/verify', requireAdmin, (req, res) => {
  res.json({
    ok: true,
    authenticated: true,
    admin: req.admin
  });
});

router.post('/verify', requireAdmin, (req, res) => {
  res.json({
    ok: true,
    authenticated: true,
    admin: req.admin
  });
});

module.exports = router;
