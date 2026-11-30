const express = require('express');
const router = express.Router();
const { query } = require('../config/db');

// GET all active IT issue categories
router.get('/', async (req, res) => {
  try {
    const categories = await query.all(
      'SELECT * FROM categories WHERE is_active = 1 OR is_active IS NULL ORDER BY id ASC'
    );
    res.json(categories);
  } catch (err) {
    console.error('Error fetching categories:', err);
    res.status(500).json({ error: 'Gagal memuat kategori kendala' });
  }
});

// POST create category
router.post('/', async (req, res) => {
  try {
    const { name, code, description, icon = 'wrench', default_priority = 'medium', sla_response_minutes = 30, sla_resolve_hours = 4 } = req.body;
    if (!name || !code) {
      return res.status(400).json({ error: 'Nama dan kode kategori wajib diisi' });
    }
    const result = await query.run(`
      INSERT INTO categories (name, code, description, icon, default_priority, sla_response_minutes, sla_resolve_hours, is_active)
      VALUES (?, ?, ?, ?, ?, ?, ?, 1)
    `, [name.trim(), String(code).trim().toUpperCase(), description || null, icon, default_priority, Number(sla_response_minutes) || 30, Number(sla_resolve_hours) || 4]);
    res.status(201).json({ id: result.lastID, message: 'Kategori berhasil ditambahkan' });
  } catch (err) {
    res.status(500).json({ error: 'Gagal menambah kategori: ' + err.message });
  }
});

// PUT update category
router.put('/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const { name, code, description, icon = 'wrench', default_priority = 'medium', sla_response_minutes = 30, sla_resolve_hours = 4 } = req.body;
    if (!name) return res.status(400).json({ error: 'Nama kategori wajib diisi' });

    await query.run(`
      UPDATE categories SET
        name = ?,
        code = COALESCE(?, code),
        description = ?,
        icon = ?,
        default_priority = ?,
        sla_response_minutes = ?,
        sla_resolve_hours = ?
      WHERE id = ?
    `, [name.trim(), code ? String(code).trim().toUpperCase() : null, description || null, icon, default_priority, Number(sla_response_minutes) || 30, Number(sla_resolve_hours) || 4, id]);
    res.json({ message: 'Kategori berhasil diperbarui' });
  } catch (err) {
    res.status(500).json({ error: 'Gagal memperbarui kategori: ' + err.message });
  }
});

// DELETE category
router.delete('/:id', async (req, res) => {
  try {
    const { id } = req.params;
    await query.run('UPDATE tickets SET category_id = NULL WHERE category_id = ?', [id]);
    await query.run('DELETE FROM categories WHERE id = ?', [id]);
    res.json({ message: 'Kategori berhasil dihapus' });
  } catch (err) {
    res.status(500).json({ error: 'Gagal menghapus kategori: ' + err.message });
  }
});

module.exports = router;
