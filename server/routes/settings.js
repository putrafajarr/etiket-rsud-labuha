const express = require('express');
const router = express.Router();
const fs = require('fs');
const path = require('path');
const { query } = require('../config/db');
const WhatsAppService = require('../services/whatsapp');
const TelegramService = require('../services/telegram');
const EmailService = require('../services/email');
const { createDatabaseBackupBundle } = require('../services/backupService');

// GET all settings
router.get('/', async (req, res) => {
  try {
    const rows = await query.all('SELECT * FROM system_settings');
    const settings = {};
    rows.forEach(r => settings[r.key] = r.value);
    res.json(settings);
  } catch (err) {
    res.status(500).json({ error: 'Gagal memuat pengaturan' });
  }
});

// POST save settings
router.post('/', async (req, res) => {
  try {
    const settings = req.body;
    for (const [key, value] of Object.entries(settings)) {
      await query.run(`
        INSERT INTO system_settings (key, value, updated_at)
        VALUES (?, ?, CURRENT_TIMESTAMP)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP
      `, [key, String(value)]);
    }

    // Automatically synchronize capacitor.config.json in root and android assets if app_server_url was updated!
    if (settings.app_server_url && settings.app_server_url.trim().length > 0) {
      try {
        let targetUrl = settings.app_server_url.trim();
        if (!targetUrl.startsWith('http://') && !targetUrl.startsWith('https://')) {
          targetUrl = `http://${targetUrl}`;
        }
        const targetPaths = [
          path.join(__dirname, '../../capacitor.config.json'),
          path.join(__dirname, '../../android/app/src/main/assets/capacitor.config.json')
        ];
        for (const configPath of targetPaths) {
          if (fs.existsSync(configPath)) {
            const configContent = JSON.parse(fs.readFileSync(configPath, 'utf8'));
            configContent.server = configContent.server || {};
            configContent.server.url = targetUrl;
            configContent.server.cleartext = true;
            fs.writeFileSync(configPath, JSON.stringify(configContent, null, 2), 'utf8');
            console.log('[Settings] Synchronized with server URL:', configPath, targetUrl);
          }
        }
      } catch (syncErr) {
        console.error('Failed to sync capacitor.config.json:', syncErr);
      }
    }

    res.json({ message: 'Pengaturan berhasil disimpan' });
  } catch (err) {
    res.status(500).json({ error: 'Gagal menyimpan pengaturan: ' + err.message });
  }
});

// POST test send WhatsApp
router.post('/test-wa', async (req, res) => {
  try {
    const { phone } = req.body;
    if (!phone) return res.status(400).json({ error: 'Nomor WhatsApp wajib diisi' });

    const testMsg = `*TEST NOTIFIKASI WHATSAPP - E-TIKET IT RSUD LABUHA*\n` +
      `Halo, ini adalah pesan uji coba integrasi WhatsApp Gateway Sistem E-Tiket IT RSUD Labuha.\n` +
      `Waktu Server: ${new Date().toLocaleString('id-ID')}\n` +
      `Status: TERHUBUNG & BERFUNGSI NORMAL.`;

    const result = await WhatsAppService.send(phone, testMsg);
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST test send Telegram
router.post('/test-telegram', async (req, res) => {
  try {
    const { chatId } = req.body;
    const testMsg = `<b>🔔 UJI COBA BOT TELEGRAM - RSUD LABUHA</b>\n\n` +
      `Notifikasi ini adalah tes koneksi Bot Telegram E-Tiket IT RSUD Labuha.\n` +
      `Waktu: <code>${new Date().toLocaleString('id-ID')}</code>\n` +
      `Status: <b>BERHASIL TERHUBUNG</b>.`;

    const result = await TelegramService.send(testMsg, chatId || null);
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST test send Email
router.post('/test-email', async (req, res) => {
  try {
    const { email } = req.body;
    if (!email) return res.status(400).json({ error: 'Alamat email wajib diisi' });

    const dummyTicket = {
      ticket_no: 'TKT-TEST-0001',
      room_name: 'Ruang Uji Coba Server IT',
      category_name: 'SIMRS & Jaringan',
      reporter_name: 'Administrator IT',
      priority: 'high',
      status: 'open',
      title: 'Uji Coba Pengiriman Notifikasi Email SMTP',
      description: 'Ini adalah pesan email pengujian sistem E-Tiket Helpdesk IT RSUD Labuha.'
    };

    const html = EmailService.generateTemplate(
      dummyTicket,
      'Uji Coba Pengiriman Email Notifikasi',
      'Jika Anda menerima email ini, berarti konfigurasi SMTP Server E-Tiket IT RSUD Labuha telah berhasil terhubung dengan benar.'
    );

    const result = await EmailService.send(email, '[RSUD LABUHA] Tes Koneksi Email E-Tiket IT', html);
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET notification log history
router.get('/logs', async (req, res) => {
  try {
    const logs = await query.all('SELECT * FROM notifications_log ORDER BY created_at DESC LIMIT 100');
    res.json(logs);
  } catch (err) {
    res.status(500).json({ error: 'Gagal memuat log notifikasi' });
  }
});

// GET full database backup JSON
router.get('/backup', async (req, res) => {
  try {
    const recordTimestamp = req.query.record !== '0';
    const bundle = await createDatabaseBackupBundle({
      recordTimestamp,
      source: 'express-api-download'
    });
    const stamp = new Date().toISOString().slice(0, 10);
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="Backup-ETiket-RSUD-Labuha-${stamp}.json"`);
    res.send(JSON.stringify(bundle, null, 2));
  } catch (err) {
    res.status(500).json({ error: 'Gagal membuat backup database: ' + err.message });
  }
});

// POST restore database backup JSON
router.post('/restore', async (req, res) => {
  try {
    const bundle = req.body;
    const tables = bundle && bundle.tables;
    if (!tables) {
      return res.status(400).json({ error: 'Format file backup tidak valid' });
    }
    const counts = { settings: 0, categories: 0, rooms: 0, assets: 0, tickets: 0 };
    for (const s of (tables.system_settings || [])) {
      await query.run(`
        INSERT INTO system_settings (key, value, description, updated_at)
        VALUES (?, ?, ?, CURRENT_TIMESTAMP)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP
      `, [s.key, s.value || '', s.description || null]);
      counts.settings++;
    }
    for (const c of (tables.categories || [])) {
      await query.run(`
        INSERT INTO categories (id, name, code, description, icon, default_priority, sla_response_minutes, sla_resolve_hours, is_active)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET name = excluded.name, code = excluded.code, default_priority = excluded.default_priority, sla_response_minutes = excluded.sla_response_minutes, sla_resolve_hours = excluded.sla_resolve_hours
      `, [c.id, c.name, c.code, c.description || null, c.icon || 'wrench', c.default_priority || 'medium', c.sla_response_minutes || 30, c.sla_resolve_hours || 4, c.is_active ?? 1]);
      counts.categories++;
    }
    for (const r of (tables.rooms || [])) {
      await query.run(`
        INSERT INTO rooms (id, name, code, building, floor, pic_name, pic_phone, is_active)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET name = excluded.name, code = excluded.code, building = excluded.building, floor = excluded.floor, pic_name = excluded.pic_name, pic_phone = excluded.pic_phone
      `, [r.id, r.name, r.code, r.building || null, r.floor || null, r.pic_name || null, r.pic_phone || null, r.is_active ?? 1]);
      counts.rooms++;
    }
    for (const a of (tables.assets || [])) {
      await query.run(`
        INSERT INTO assets (id, asset_code, name, asset_type, brand_model, serial_number, room_id, room_name, condition, purchase_year, notes, is_active)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET name = excluded.name, asset_code = excluded.asset_code, condition = excluded.condition, room_id = excluded.room_id, room_name = excluded.room_name
      `, [a.id, a.asset_code, a.name, a.asset_type || 'PC / Laptop', a.brand_model || null, a.serial_number || null, a.room_id || null, a.room_name || null, a.condition || 'baik', a.purchase_year || null, a.notes || null, a.is_active ?? 1]);
      counts.assets++;
    }
    for (const t of (tables.tickets || [])) {
      const collabsVal = Array.isArray(t.collaborators)
        ? JSON.stringify(t.collaborators)
        : (typeof t.collaborators === 'string' && t.collaborators.trim() ? t.collaborators : '[]');
      await query.run(`
        INSERT INTO tickets (id, ticket_no, room_id, room_name, category_id, category_name, asset_id, asset_name, reporter_name, reporter_phone, reporter_email, reporter_role, title, description, photo_url, priority, channel, status, assigned_to, assigned_to_name, collaborators, resolution_notes, improvement_suggestion, proof_photo_url, satisfaction_rating, satisfaction_feedback, created_at, updated_at, resolved_at, closed_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET status = excluded.status, collaborators = excluded.collaborators, assigned_to = excluded.assigned_to, assigned_to_name = excluded.assigned_to_name, resolution_notes = excluded.resolution_notes, improvement_suggestion = excluded.improvement_suggestion, proof_photo_url = excluded.proof_photo_url
      `, [t.id, t.ticket_no, t.room_id || null, t.room_name, t.category_id || null, t.category_name, t.asset_id || null, t.asset_name || null, t.reporter_name, t.reporter_phone, t.reporter_email || null, t.reporter_role || 'Staff Ruangan', t.title, t.description, t.photo_url || null, t.priority || 'medium', t.channel || 'web_qr', t.status || 'open', t.assigned_to || null, t.assigned_to_name || null, collabsVal, t.resolution_notes || null, t.improvement_suggestion || null, t.proof_photo_url || null, t.satisfaction_rating || null, t.satisfaction_feedback || null, t.created_at, t.updated_at || t.created_at, t.resolved_at || null, t.closed_at || null]);
      counts.tickets++;
    }
    res.json({ ok: true, restored: counts });
  } catch (err) {
    res.status(500).json({ error: 'Gagal memulihkan backup: ' + err.message });
  }
});

module.exports = router;

