const express = require('express');
const router = express.Router();
const { query } = require('../config/db');
const QRCodeService = require('../services/qrcodeService');

// GET all active IT assets
router.get('/', async (req, res) => {
  try {
    const { roomId } = req.query;
    let sql = 'SELECT * FROM assets WHERE is_active = 1 OR is_active IS NULL';
    const params = [];
    if (roomId) {
      sql += ' AND room_id = ?';
      params.push(roomId);
    }
    sql += ' ORDER BY room_name ASC, name ASC, id DESC';
    const assets = await query.all(sql, params);
    res.json(assets);
  } catch (err) {
    res.status(500).json({ error: 'Gagal memuat daftar aset IT: ' + err.message });
  }
});

// GET QR for specific asset
router.get('/:id/qr', async (req, res) => {
  try {
    const asset = await query.get('SELECT * FROM assets WHERE id = ?', [req.params.id]);
    if (!asset) return res.status(404).json({ error: 'Aset tidak ditemukan' });
    const setting = await query.get("SELECT value FROM system_settings WHERE key = 'app_server_url'");
    const base = ((setting && setting.value) || `${req.protocol}://${req.get('host')}`).replace(/\/+$/, '');
    const reportUrl = `${base}/lapor.html?id=${encodeURIComponent(asset.room_id || '')}&asset=${encodeURIComponent(asset.id)}`;
    const qrDataUrl = await QRCodeService.generateQRDataUrl
      ? await QRCodeService.generateQRDataUrl(reportUrl)
      : await require('qrcode').toDataURL(reportUrl, { width: 320, margin: 2 });
    res.json({ asset, reportUrl, qrDataUrl });
  } catch (err) {
    res.status(500).json({ error: 'Gagal membuat QR aset: ' + err.message });
  }
});

// POST create IT asset
router.post('/', async (req, res) => {
  try {
    const { asset_code, name, asset_type = 'PC / Laptop', brand_model, serial_number, room_id, condition = 'baik', purchase_year, notes } = req.body;
    if (!asset_code || !name) {
      return res.status(400).json({ error: 'Kode aset dan nama perangkat wajib diisi' });
    }
    let room_name = null;
    if (room_id) {
      const room = await query.get('SELECT name FROM rooms WHERE id = ?', [room_id]);
      room_name = room ? room.name : null;
    }
    const result = await query.run(`
      INSERT INTO assets (asset_code, name, asset_type, brand_model, serial_number, room_id, room_name, condition, purchase_year, notes, is_active)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
    `, [String(asset_code).trim().toUpperCase(), name.trim(), asset_type, brand_model || null, serial_number || null, room_id || null, room_name, condition, purchase_year || null, notes || null]);
    res.status(201).json({ id: result.lastID, message: 'Aset IT berhasil ditambahkan' });
  } catch (err) {
    res.status(500).json({ error: 'Gagal menambah aset IT: ' + err.message });
  }
});

// PUT update IT asset
router.put('/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const { asset_code, name, asset_type = 'PC / Laptop', brand_model, serial_number, room_id, condition = 'baik', purchase_year, notes } = req.body;
    if (!name) return res.status(400).json({ error: 'Nama perangkat wajib diisi' });

    let room_name = null;
    if (room_id) {
      const room = await query.get('SELECT name FROM rooms WHERE id = ?', [room_id]);
      room_name = room ? room.name : null;
    }
    await query.run(`
      UPDATE assets SET
        asset_code = COALESCE(?, asset_code),
        name = ?, asset_type = ?, brand_model = ?, serial_number = ?,
        room_id = ?, room_name = ?, condition = ?, purchase_year = ?, notes = ?,
        updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `, [asset_code ? String(asset_code).trim().toUpperCase() : null, name.trim(), asset_type, brand_model || null, serial_number || null, room_id || null, room_name, condition, purchase_year || null, notes || null, id]);
    res.json({ message: 'Data aset IT diperbarui' });
  } catch (err) {
    res.status(500).json({ error: 'Gagal memperbarui aset: ' + err.message });
  }
});

// DELETE IT asset
router.delete('/:id', async (req, res) => {
  try {
    const { id } = req.params;
    await query.run('UPDATE tickets SET asset_id = NULL WHERE asset_id = ?', [id]);
    await query.run('DELETE FROM assets WHERE id = ?', [id]);
    res.json({ message: 'Aset IT berhasil dihapus' });
  } catch (err) {
    res.status(500).json({ error: 'Gagal menghapus aset: ' + err.message });
  }
});

module.exports = router;
