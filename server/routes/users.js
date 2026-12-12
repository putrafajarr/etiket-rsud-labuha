const express = require('express');
const router = express.Router();
const bcrypt = require('bcryptjs');
const { query } = require('../config/db');

// GET all technicians / IT staff for assignment (counts both lead & collaborator team tickets)
router.get('/technicians', async (req, res) => {
  try {
    const [techRows, ticketRows] = await Promise.all([
      query.all(`
        SELECT id, username, name, role, phone, email, specialization
        FROM users
        WHERE role IN ('teknisi', 'koordinator', 'kepala_it', 'superadmin', 'admin') AND is_active = 1
        ORDER BY name ASC
      `),
      query.all('SELECT id, status, assigned_to, collaborators, satisfaction_rating FROM tickets')
    ]);

    const statsByUid = {};
    (ticketRows || []).forEach(t => {
      const uidSet = new Set();
      if (t.assigned_to) uidSet.add(Number(t.assigned_to));
      let collabs = [];
      if (Array.isArray(t.collaborators)) collabs = t.collaborators;
      else if (typeof t.collaborators === 'string' && t.collaborators.trim()) {
        try { const p = JSON.parse(t.collaborators); if (Array.isArray(p)) collabs = p; } catch {}
      }
      collabs.forEach(c => { if (c && (c.id || c.user_id)) uidSet.add(Number(c.id || c.user_id)); });

      const isDone = t.status === 'resolved' || t.status === 'closed';
      const isActive = t.status === 'assigned' || t.status === 'in_progress' || t.status === 'pending';
      uidSet.forEach(uid => {
        if (!statsByUid[uid]) statsByUid[uid] = { active: 0, resolved: 0, ratingSum: 0, ratingCnt: 0 };
        if (isDone) statsByUid[uid].resolved += 1;
        else if (isActive) statsByUid[uid].active += 1;
        if (t.satisfaction_rating != null) {
          statsByUid[uid].ratingSum += Number(t.satisfaction_rating) || 0;
          statsByUid[uid].ratingCnt += 1;
        }
      });
    });

    const technicians = (techRows || []).map(u => {
      const st = statsByUid[Number(u.id)] || { active: 0, resolved: 0, ratingSum: 0, ratingCnt: 0 };
      return Object.assign({}, u, {
        active_tickets: st.active,
        resolved_tickets: st.resolved,
        avg_rating: st.ratingCnt > 0 ? (st.ratingSum / st.ratingCnt) : null
      });
    }).sort((a, b) => (a.active_tickets - b.active_tickets) || String(a.name || '').localeCompare(String(b.name || '')));

    res.json(technicians);
  } catch (err) {
    console.error('Fetch tech error:', err);
    res.status(500).json({ error: 'Gagal memuat data teknisi' });
  }
});

// GET all users
router.get('/', async (req, res) => {
  try {
    const users = await query.all(`
      SELECT id, username, name, role, phone, email, room_id, specialization, is_active, created_at
      FROM users
      ORDER BY role, name
    `);
    res.json(users);
  } catch (err) {
    res.status(500).json({ error: 'Gagal memuat data pengguna' });
  }
});

// POST add user
router.post('/', async (req, res) => {
  try {
    const { username, password, name, role, phone, email, specialization, room_id } = req.body;
    if (!username || !password || !name || !role) {
      return res.status(400).json({ error: 'Data wajib belum lengkap' });
    }

    const salt = await bcrypt.genSalt(10);
    const password_hash = await bcrypt.hash(password, salt);

    const result = await query.run(`
      INSERT INTO users (username, password_hash, name, role, phone, email, specialization, room_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `, [username, password_hash, name, role, phone, email, specialization, room_id || null]);

    res.status(201).json({ id: result.lastID, message: 'Pengguna berhasil dibuat' });
  } catch (err) {
    res.status(500).json({ error: 'Gagal menambah pengguna: ' + err.message });
  }
});

// PUT edit user
router.put('/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const { username, name, role, phone, email, specialization, password } = req.body;

    if (!name || !role) {
      return res.status(400).json({ error: 'Nama dan peran (role) wajib diisi' });
    }

    if (username && username.trim().length > 0) {
      const existing = await query.get('SELECT id FROM users WHERE username = ? AND id != ?', [username.trim(), id]);
      if (existing) {
        return res.status(400).json({ error: 'Username "' + username + '" sudah digunakan oleh akun lain' });
      }
    }

    if (password && password.trim().length > 0) {
      const salt = await bcrypt.genSalt(10);
      const password_hash = await bcrypt.hash(password.trim(), salt);
      if (username && username.trim().length > 0) {
        await query.run(`
          UPDATE users 
          SET username = ?, name = ?, role = ?, phone = ?, email = ?, specialization = ?, password_hash = ?
          WHERE id = ?
        `, [username.trim(), name, role, phone, email, specialization, password_hash, id]);
      } else {
        await query.run(`
          UPDATE users 
          SET name = ?, role = ?, phone = ?, email = ?, specialization = ?, password_hash = ?
          WHERE id = ?
        `, [name, role, phone, email, specialization, password_hash, id]);
      }
    } else {
      if (username && username.trim().length > 0) {
        await query.run(`
          UPDATE users 
          SET username = ?, name = ?, role = ?, phone = ?, email = ?, specialization = ?
          WHERE id = ?
        `, [username.trim(), name, role, phone, email, specialization, id]);
      } else {
        await query.run(`
          UPDATE users 
          SET name = ?, role = ?, phone = ?, email = ?, specialization = ?
          WHERE id = ?
        `, [name, role, phone, email, specialization, id]);
      }
    }

    res.json({ message: 'Data pengguna berhasil diperbarui' });
  } catch (err) {
    res.status(500).json({ error: 'Gagal memperbarui pengguna: ' + err.message });
  }
});

// DELETE user (Hard delete with unassignment)
router.delete('/:id', async (req, res) => {
  try {
    const { id } = req.params;
    await query.run('UPDATE tickets SET assigned_to = NULL WHERE assigned_to = ?', [id]);
    await query.run('DELETE FROM users WHERE id = ?', [id]);
    res.json({ message: 'Pengguna berhasil dihapus secara permanen dari Supabase' });
  } catch (err) {
    res.status(500).json({ error: 'Gagal menghapus pengguna: ' + err.message });
  }
});

module.exports = router;

