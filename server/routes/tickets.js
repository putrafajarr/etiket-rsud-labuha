const express = require('express');
const router = express.Router();
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const jwt = require('jsonwebtoken');
const { query } = require('../config/db');
const NotificationManager = require('../services/notification');

const JWT_SECRET = process.env.JWT_SECRET || 'rsud-labuha-secret-key-2026';

async function resolveExpressActor(req) {
  try {
    const authHeader = req.headers && req.headers.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) {
      const decoded = jwt.verify(authHeader.split(' ')[1], JWT_SECRET);
      if (decoded && decoded.id) {
        return { id: Number(decoded.id), role: decoded.role || 'teknisi', name: decoded.name || '' };
      }
    }
  } catch { }
  const rawId = (req.body && (req.body.assigned_by_id || req.body.removed_by_id)) || (req.query && req.query.actor_id);
  const uid = parseInt(rawId, 10);
  if (uid && !Number.isNaN(uid)) {
    const u = await query.get('SELECT id, role, name FROM users WHERE id = ?', [uid]);
    if (u) return { id: Number(u.id), role: u.role || 'teknisi', name: u.name || '' };
  }
  return null;
}

function isCoordinatorRoleName(role) {
  return ['koordinator', 'kepala_it', 'superadmin'].includes(String(role || '').toLowerCase());
}

// Setup multer for photo uploads
const uploadDir = path.join(__dirname, '..', 'uploads');
if (!fs.existsSync(uploadDir)) {
  fs.mkdirSync(uploadDir, { recursive: true });
}

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, uploadDir),
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname);
    const uniqueName = `tkt_${Date.now()}_${Math.round(Math.random() * 1E6)}${ext}`;
    cb(null, uniqueName);
  }
});
const upload = multer({
  storage,
  limits: { fileSize: 10 * 1024 * 1024 } // 10MB
});

// Helper to normalize team collaborators JSON array on a ticket
function parseTicketCollaborators(ticket) {
  let list = [];
  const raw = ticket && ticket.collaborators;
  if (Array.isArray(raw)) {
    list = raw;
  } else if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) list = parsed;
    } catch { }
  }
  const seen = new Set();
  const normalized = [];
  list.forEach(item => {
    if (!item) return;
    const uid = Number(item.id || item.user_id || 0);
    const uname = String(item.name || '').trim();
    if (!uid || seen.has(uid)) return;
    seen.add(uid);
    normalized.push({
      id: uid,
      name: uname || 'Teknisi IT',
      role: item.role === 'lead' ? 'lead' : 'member',
      joined_at: item.joined_at || null
    });
  });
  if (ticket && ticket.assigned_to && !seen.has(Number(ticket.assigned_to))) {
    const primaryName = String(ticket.assigned_to_name || ticket.tech_name || 'Teknisi IT').split(',')[0].trim();
    normalized.unshift({
      id: Number(ticket.assigned_to),
      name: primaryName,
      role: 'lead',
      joined_at: ticket.assigned_at || ticket.created_at || null
    });
  }
  if (normalized.length > 0 && !normalized.some(c => c.role === 'lead')) {
    normalized[0].role = 'lead';
  }
  return normalized;
}

function hydrateTicketTeam(row) {
  if (!row || typeof row !== 'object') return row;
  const collaborators = parseTicketCollaborators(row);
  return Object.assign({}, row, { collaborators });
}

// Helper to generate ticket number: TKT-202611-0001 (uses max existing sequence to avoid collisions after deletes)
async function generateTicketNumber() {
  const now = new Date();
  const yearMonth = now.getFullYear().toString() + String(now.getMonth() + 1).padStart(2, '0');
  const existing = await query.all(`
    SELECT ticket_no FROM tickets
    WHERE ticket_no LIKE 'TKT-${yearMonth}-%'
    ORDER BY id DESC
    LIMIT 30
  `);
  let maxSeq = 0;
  (existing || []).forEach(r => {
    if (r.ticket_no) {
      const parts = String(r.ticket_no).split('-');
      const seqNum = parseInt(parts[2], 10);
      if (!Number.isNaN(seqNum) && seqNum > maxSeq) maxSeq = seqNum;
    }
  });
  return `TKT-${yearMonth}-${String(maxSeq + 1).padStart(4, '0')}`;
}

// GET all tickets with filtering (supports ?digest=1, ?summary=1, and ?photosOnly=1&ids=...)
router.get('/', async (req, res) => {
  try {
    const { status, priority, roomId, categoryId, search, techId, summary, digest, photosOnly, ids } = req.query;

    if (photosOnly === '1') {
      const idList = String(ids || '')
        .split(',')
        .map(v => parseInt(v, 10))
        .filter(n => Number.isInteger(n) && n > 0)
        .slice(0, 100);
      if (idList.length === 0) return res.json([]);
      const rows = await query.all(
        `SELECT id, photo_url, proof_photo_url FROM tickets WHERE id IN (${idList.join(',')})`
      );
      return res.json(rows);
    }

    let selectCols = `
      t.*, u.name as tech_name, u.phone as tech_phone,
      CASE WHEN t.photo_url IS NOT NULL AND t.photo_url != '' THEN 1 ELSE 0 END as has_photo,
      CASE WHEN t.proof_photo_url IS NOT NULL AND t.proof_photo_url != '' THEN 1 ELSE 0 END as has_proof
    `;
    if (digest === '1') {
      selectCols = 't.id, t.status, t.assigned_to, t.assigned_to_name, t.collaborators, t.priority, t.updated_at, t.title, t.created_at';
    } else if (summary === '1') {
      selectCols = `
        t.id, t.ticket_no, t.room_id, t.room_name, t.category_id, t.category_name,
        t.asset_id, t.asset_name,
        t.reporter_name, t.reporter_phone, t.reporter_email, t.reporter_role,
        t.title, t.description, t.priority, t.channel, t.status,
        t.assigned_to, t.assigned_to_name, t.assigned_at, t.collaborators,
        t.target_response_time, t.actual_response_time, t.target_resolve_time, t.actual_resolve_time,
        t.sla_status, t.pending_reason, t.pending_started_at, t.paused_minutes,
        t.resolution_notes, t.improvement_suggestion,
        t.wa_sent_at, t.satisfaction_rating, t.satisfaction_feedback,
        t.created_at, t.updated_at, t.resolved_at, t.closed_at,
        u.name as tech_name, u.phone as tech_phone,
        CASE WHEN t.photo_url IS NOT NULL AND t.photo_url != '' THEN 1 ELSE 0 END as has_photo,
        CASE WHEN t.proof_photo_url IS NOT NULL AND t.proof_photo_url != '' THEN 1 ELSE 0 END as has_proof
      `;
    }

    let sql = `
      SELECT ${selectCols}
      FROM tickets t
      LEFT JOIN users u ON t.assigned_to = u.id
      WHERE 1=1
    `;
    const params = [];

    if (status && status !== 'all') {
      sql += ' AND t.status = ?';
      params.push(status);
    }
    if (priority && priority !== 'all') {
      sql += ' AND t.priority = ?';
      params.push(priority);
    }
    if (roomId) {
      sql += ' AND t.room_id = ?';
      params.push(roomId);
    }
    if (categoryId) {
      sql += ' AND t.category_id = ?';
      params.push(categoryId);
    }
    if (search) {
      sql += ' AND (t.ticket_no LIKE ? OR t.title LIKE ? OR t.reporter_name LIKE ? OR t.room_name LIKE ?)';
      const s = `%${search}%`;
      params.push(s, s, s, s);
    }

    sql += ' ORDER BY t.created_at DESC, t.id DESC';

    const rawTickets = await query.all(sql, params);
    let tickets = (rawTickets || []).map(hydrateTicketTeam);
    if (techId) {
      const targetTid = Number(techId);
      tickets = tickets.filter(t =>
        Number(t.assigned_to) === targetTid ||
        (Array.isArray(t.collaborators) && t.collaborators.some(c => Number(c.id) === targetTid))
      );
    }
    res.json(tickets);
  } catch (err) {
    console.error('Fetch tickets error:', err);
    res.status(500).json({ error: 'Gagal mengambil data tiket' });
  }
});

// GET lightweight latest ticket alert for mobile background service polling
router.get('/latest-alert', async (req, res) => {
  try {
    const sinceId = parseInt(req.query.sinceId, 10);
    const maxRow = await query.get('SELECT MAX(id) as maxId FROM tickets');
    const latestId = Number(maxRow && (maxRow.maxId ?? maxRow.maxid)) || 0;
    const openRow = await query.get("SELECT COUNT(*) as openCount FROM tickets WHERE status = 'open'");
    const openCount = Number(openRow && (openRow.openCount ?? openRow.opencount)) || 0;

    let newTickets = [];
    if (!Number.isNaN(sinceId) && sinceId >= 0) {
      newTickets = await query.all(`
        SELECT id, ticket_no, room_name, category_name, reporter_name, reporter_phone, title, priority, status, assigned_to, created_at
        FROM tickets
        WHERE id > ?
        ORDER BY id ASC
        LIMIT 5
      `, [sinceId]);
    }

    const recentTickets = await query.all(`
      SELECT id, ticket_no, room_name, category_name, reporter_name, reporter_phone, title, priority, status, assigned_to, assigned_to_name, collaborators, updated_at, created_at
      FROM tickets
      ORDER BY updated_at DESC, id DESC
      LIMIT 30
    `);

    res.json({ latestId, openCount, newTickets, recentTickets: (recentTickets || []).map(hydrateTicketTeam) });
  } catch (err) {
    console.error('Latest alert error:', err);
    res.status(500).json({ error: 'Gagal memeriksa alert tiket' });
  }
});

// GET ticket detail by ID or Ticket Number
router.get('/:identifier', async (req, res) => {
  try {
    const { identifier } = req.params;
    const cleanId = String(identifier || '').trim();
    const isNumeric = /^\d+$/.test(cleanId);
    let ticket;
    if (isNumeric) {
      ticket = await query.get(`
        SELECT t.*, u.name as tech_name, u.phone as tech_phone
        FROM tickets t
        LEFT JOIN users u ON t.assigned_to = u.id
        WHERE t.id = ?
      `, [parseInt(cleanId, 10)]);
    } else {
      ticket = await query.get(`
        SELECT t.*, u.name as tech_name, u.phone as tech_phone
        FROM tickets t
        LEFT JOIN users u ON t.assigned_to = u.id
        WHERE LOWER(t.ticket_no) = LOWER(?)
      `, [cleanId]);
    }

    if (!ticket) {
      return res.status(404).json({ error: 'Tiket tidak ditemukan' });
    }

    // Get logs for this ticket
    const logs = await query.all(`
      SELECT * FROM ticket_logs WHERE ticket_id = ? ORDER BY created_at ASC
    `, [ticket.id]);

    res.json({ ticket: hydrateTicketTeam(ticket), logs });
  } catch (err) {
    console.error('Detail ticket error:', err);
    res.status(500).json({ error: 'Gagal mengambil detail tiket' });
  }
});

// POST create new ticket (Jalur 1 Web/QR, Jalur 2 Mobile App, Jalur 3 Bot)
router.post('/', upload.fields([
  { name: 'photo', maxCount: 1 },
  { name: 'sis_photo_lab', maxCount: 1 },
  { name: 'sis_photo_ekg', maxCount: 1 },
  { name: 'sis_photo_radio', maxCount: 1 }
]), async (req, res) => {
  try {
    const {
      room_id, category_id, asset_id,
      reporter_name, reporter_phone, reporter_email, reporter_role,
      title, description, priority = 'medium', channel = 'web_qr'
    } = req.body;

    const rawDesc = (description || '').trim();
    const finalTitle = (title && title.trim()) ? title.trim() : (rawDesc.length > 70 ? rawDesc.substring(0, 70) + '...' : rawDesc || 'Laporan Kendala IT');

    if (!room_id || !reporter_name || !reporter_phone || !rawDesc) {
      return res.status(400).json({ error: 'Ruangan, Nama Pelapor, No. WhatsApp, dan Rincian kendala wajib diisi' });
    }

    // Get room details
    const room = await query.get('SELECT name FROM rooms WHERE id = ?', [room_id]);
    const room_name = room ? room.name : 'Ruangan Umum';

    // Get category details
    let category_name = 'Umum';
    let sla_resolve_hours = 4;
    if (category_id) {
      const cat = await query.get('SELECT name, sla_resolve_hours FROM categories WHERE id = ?', [category_id]);
      if (cat) {
        category_name = cat.name;
        sla_resolve_hours = cat.sla_resolve_hours || 4;
      }
    }

    const ticket_no = await generateTicketNumber();
    const fMap = req.files || {};
    const mainFile = (fMap.photo && fMap.photo[0]) || req.file || null;
    const labFile = fMap.sis_photo_lab && fMap.sis_photo_lab[0];
    const ekgFile = fMap.sis_photo_ekg && fMap.sis_photo_ekg[0];
    const radioFile = fMap.sis_photo_radio && fMap.sis_photo_radio[0];

    const mainUrl = mainFile ? `/uploads/${mainFile.filename}` : null;
    const labUrl = labFile ? `/uploads/${labFile.filename}` : null;
    const ekgUrl = ekgFile ? `/uploads/${ekgFile.filename}` : null;
    const radioUrl = radioFile ? `/uploads/${radioFile.filename}` : null;
    const photo_url = mainUrl || labUrl || ekgUrl || radioUrl || null;

    const extraAttachmentLines = [];
    if (mainUrl && (labUrl || ekgUrl || radioUrl)) {
      extraAttachmentLines.push(`- Foto Utama / Kendala : ${mainUrl}`);
    }
    if (labUrl) extraAttachmentLines.push(`- Foto Hasil Lab : ${labUrl}`);
    if (ekgUrl) extraAttachmentLines.push(`- Foto Hasil EKG : ${ekgUrl}`);
    if (radioUrl) extraAttachmentLines.push(`- Foto Hasil Radiologi : ${radioUrl}`);

    const finalDescription = extraAttachmentLines.length > 0
      ? `${rawDesc}\n\nLampiran Foto Penunjang :\n${extraAttachmentLines.join('\n')}`
      : rawDesc;

    let asset_name = null;
    if (asset_id) {
      const asset = await query.get('SELECT name FROM assets WHERE id = ?', [asset_id]).catch(() => null);
      if (asset) asset_name = asset.name;
    }

    // Calculate SLA target
    const now = new Date();
    const targetResolveTime = new Date(now.getTime() + (sla_resolve_hours * 3600 * 1000)).toISOString();

    const result = await query.run(`
      INSERT INTO tickets (
        ticket_no, room_id, room_name, category_id, category_name, asset_id, asset_name,
        reporter_name, reporter_phone, reporter_email, reporter_role,
        title, description, photo_url, priority, channel, status,
        target_resolve_time
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?)
    `, [
      ticket_no, room_id, room_name, category_id || null, category_name, asset_id || null, asset_name,
      reporter_name, reporter_phone, reporter_email || null, reporter_role || 'Staff Ruangan',
      finalTitle, finalDescription, photo_url, priority, channel, targetResolveTime
    ]);

    const ticketId = result.lastID;

    // Log action
    await query.run(`
      INSERT INTO ticket_logs (ticket_id, user_name, action, notes)
      VALUES (?, ?, 'TIKET DIBUAT', ?)
    `, [ticketId, reporter_name, `Tiket dibuat melalui jalur ${channel}`]);

    // Fetch created ticket
    const createdTicket = await query.get('SELECT * FROM tickets WHERE id = ?', [ticketId]);

    // Trigger Multi-channel notifications & Socket.io broadcast
    const io = req.app.get('io');
    NotificationManager.notifyTicketCreated(createdTicket, io).catch(e => console.error('Notif error:', e));

    res.status(201).json({
      message: 'Tiket berhasil dibuat',
      ticket: createdTicket
    });
  } catch (err) {
    console.error('Create ticket error:', err);
    res.status(500).json({ error: 'Gagal membuat tiket: ' + err.message });
  }
});

// PATCH assign technician to ticket (supports mode: 'replace' | 'add'; self-join is disabled)
router.patch('/:id/assign', async (req, res) => {
  try {
    const { id } = req.params;
    const { technician_id, assigned_by_name = 'Helpdesk IT', mode = 'replace' } = req.body;
    const cleanMode = String(mode || 'replace').trim().toLowerCase();

    if (cleanMode === 'join') {
      return res.status(403).json({ error: 'Rekan IT tidak dapat bergabung sendiri. Hanya pengambil utama tiket atau Koordinator IT yang berhak mengajak kerja sama.' });
    }

    if (!technician_id) {
      return res.status(400).json({ error: 'ID teknisi wajib disertakan' });
    }

    const currentTicket = await query.get('SELECT * FROM tickets WHERE id = ?', [id]);
    if (!currentTicket) {
      return res.status(404).json({ error: 'Tiket tidak ditemukan' });
    }

    if (currentTicket.status === 'resolved' || currentTicket.status === 'closed') {
      return res.status(400).json({ error: 'Tiket ini telah selesai dikerjakan dan dikunci secara permanen. Tidak dapat diubah atau diotak-atik lagi.' });
    }

    const actor = await resolveExpressActor(req);
    if (currentTicket.assigned_to && actor) {
      const isLead = Number(currentTicket.assigned_to) === Number(actor.id);
      if (!isLead && !isCoordinatorRoleName(actor.role)) {
        return res.status(403).json({ error: 'Hanya pengambil utama tiket atau Koordinator IT yang berhak mengatur rekan kerja sama atau mengalihkan tiket.' });
      }
    }

    const tech = await query.get('SELECT id, name, phone, email FROM users WHERE id = ?', [technician_id]);
    if (!tech) {
      return res.status(404).json({ error: 'Teknisi tidak ditemukan' });
    }

    const now = new Date().toISOString();
    const nextStatus = (currentTicket.status === 'in_progress' || currentTicket.status === 'pending')
      ? currentTicket.status
      : 'assigned';

    let nextCollabs = [];
    let actionLabel = 'PENUGASAN TEKNISI';
    let logNote = `Tiket diambil / ditugaskan kepada teknisi: ${tech.name}`;
    let messageOut = 'Teknisi berhasil ditugaskan';

    if (cleanMode === 'add') {
      nextCollabs = parseTicketCollaborators(currentTicket);
      const alreadyIn = nextCollabs.some(c => Number(c.id) === Number(tech.id));
      if (!alreadyIn) {
        nextCollabs.push({
          id: Number(tech.id),
          name: tech.name,
          role: nextCollabs.length === 0 ? 'lead' : 'member',
          joined_at: now
        });
      }
      const lead = nextCollabs.find(c => c.role === 'lead') || nextCollabs[0];
      const teamNames = nextCollabs.map(c => c.name).join(', ');
      actionLabel = 'TAMBAH REKAN TIM';
      logNote = alreadyIn
        ? `${tech.name} sudah tergabung dalam tim penanganan tiket`
        : `${assigned_by_name} mengajak ${tech.name} bekerja sama menangani tiket (${teamNames})`;
      messageOut = alreadyIn ? 'Teknisi sudah tergabung di tim' : `${tech.name} diajak bekerja sama dalam tim`;

      await query.run(`
        UPDATE tickets
        SET assigned_to = ?, assigned_to_name = ?, assigned_at = COALESCE(assigned_at, ?), collaborators = ?, status = ?, actual_response_time = COALESCE(actual_response_time, ?), updated_at = ?
        WHERE id = ?
      `, [lead.id, teamNames, now, JSON.stringify(nextCollabs), nextStatus, now, now, id]);
    } else {
      nextCollabs = [{
        id: Number(tech.id),
        name: tech.name,
        role: 'lead',
        joined_at: now
      }];
      await query.run(`
        UPDATE tickets 
        SET assigned_to = ?, assigned_to_name = ?, assigned_at = ?, collaborators = ?, status = ?, actual_response_time = COALESCE(actual_response_time, ?), updated_at = ?
        WHERE id = ?
      `, [tech.id, tech.name, now, JSON.stringify(nextCollabs), nextStatus, now, now, id]);
    }

    await query.run(`
      INSERT INTO ticket_logs (ticket_id, user_name, action, notes)
      VALUES (?, ?, ?, ?)
    `, [id, assigned_by_name, actionLabel, logNote]);

    const updatedTicket = hydrateTicketTeam(await query.get('SELECT * FROM tickets WHERE id = ?', [id]));
    const io = req.app.get('io');
    NotificationManager.notifyTicketAssigned(updatedTicket, tech, io).catch(e => console.error(e));

    res.json({ message: messageOut, ticket: updatedTicket });
  } catch (err) {
    console.error('Assign tech error:', err);
    res.status(500).json({ error: 'Gagal menugaskan / bergabung ke tim teknisi' });
  }
});

// DELETE remove a collaborator from ticket team
router.delete('/:id/collaborators/:userId', async (req, res) => {
  try {
    const { id, userId } = req.params;
    const removedBy = (req.body && req.body.removed_by_name) || req.query.removed_by_name || 'Tim IT';
    const currentTicket = await query.get('SELECT * FROM tickets WHERE id = ?', [id]);
    if (!currentTicket) {
      return res.status(404).json({ error: 'Tiket tidak ditemukan' });
    }
    if (currentTicket.status === 'resolved' || currentTicket.status === 'closed') {
      return res.status(400).json({ error: 'Tiket yang sudah selesai dikunci permanen.' });
    }

    const actor = await resolveExpressActor(req);
    if (actor) {
      const isLead = Number(currentTicket.assigned_to) === Number(actor.id);
      if (!isLead && !isCoordinatorRoleName(actor.role)) {
        return res.status(403).json({ error: 'Hanya pengambil utama tiket atau Koordinator IT yang berhak melepas anggota tim.' });
      }
    }

    const collabs = parseTicketCollaborators(currentTicket);
    const targetId = Number(userId);
    const removed = collabs.find(c => Number(c.id) === targetId);
    if (!removed) {
      return res.status(404).json({ error: 'Petugas tersebut tidak berada dalam tim tiket ini' });
    }
    if (collabs.length <= 1) {
      return res.status(400).json({ error: 'Minimal harus ada 1 petugas penanggung jawab. Gunakan menu Disposisi untuk mengalihkan ke petugas lain.' });
    }

    const nextCollabs = collabs.filter(c => Number(c.id) !== targetId);
    if (!nextCollabs.some(c => c.role === 'lead')) {
      nextCollabs[0].role = 'lead';
    }
    const lead = nextCollabs.find(c => c.role === 'lead') || nextCollabs[0];
    const teamNames = nextCollabs.map(c => c.name).join(', ');
    const now = new Date().toISOString();

    await query.run(`
      UPDATE tickets
      SET assigned_to = ?, assigned_to_name = ?, collaborators = ?, updated_at = ?
      WHERE id = ?
    `, [lead.id, teamNames, JSON.stringify(nextCollabs), now, id]);

    await query.run(`
      INSERT INTO ticket_logs (ticket_id, user_name, action, notes)
      VALUES (?, ?, 'PERUBAHAN TIM TIKET', ?)
    `, [id, removedBy, `${removed.name} dilepas / keluar dari tim kerja sama (tim tersisa: ${teamNames})`]);

    const updatedTicket = hydrateTicketTeam(await query.get('SELECT * FROM tickets WHERE id = ?', [id]));
    res.json({ message: `${removed.name} dilepas dari tim tiket`, ticket: updatedTicket });
  } catch (err) {
    console.error('Remove collaborator error:', err);
    res.status(500).json({ error: 'Gagal melepas anggota tim tiket' });
  }
});

// POST record WhatsApp notification dispatch to reporter
router.post('/:id/wa-log', async (req, res) => {
  try {
    const { id } = req.params;
    const { wa_type = 'info', user_name = 'Teknisi IT', message = '' } = req.body || {};

    const currentTicket = await query.get('SELECT * FROM tickets WHERE id = ?', [id]);
    if (!currentTicket) {
      return res.status(404).json({ error: 'Tiket tidak ditemukan' });
    }

    const now = new Date().toISOString();
    const waSentAt = currentTicket.wa_sent_at || now;
    await query.run('UPDATE tickets SET wa_sent_at = ?, updated_at = ? WHERE id = ?', [waSentAt, now, id]);

    const preview = String(message || `Kirim WhatsApp (${wa_type}) ke pelapor`).trim().slice(0, 600);
    await query.run(`
      INSERT INTO ticket_logs (ticket_id, user_name, action, notes)
      VALUES (?, ?, ?, ?)
    `, [id, user_name, `KIRIM WA KE PELAPOR (${String(wa_type).toUpperCase()})`, preview]);

    const updatedTicket = await query.get('SELECT * FROM tickets WHERE id = ?', [id]);
    res.json({ success: true, wa_sent_at: waSentAt, ticket: updatedTicket });
  } catch (err) {
    console.error('WA log error:', err);
    res.status(500).json({ error: 'Gagal mencatat riwayat WhatsApp' });
  }
});

// PATCH update status (in_progress, pending, resolved, closed)
router.patch('/:id/status', upload.single('proof_photo'), async (req, res) => {
  try {
    const { id } = req.params;
    const { status, user_name = 'Teknisi IT', notes, pending_reason, improvement_suggestion, is_draft, action_label } = req.body;

    if (!status) {
      return res.status(400).json({ error: 'Status baru wajib disertakan' });
    }

    const now = new Date().toISOString();
    let proof_photo_url = req.file ? `/uploads/${req.file.filename}` : null;

    const currentTicket = await query.get('SELECT * FROM tickets WHERE id = ?', [id]);
    if (!currentTicket) {
      return res.status(404).json({ error: 'Tiket tidak ditemukan' });
    }

    if (currentTicket.status === 'resolved' || currentTicket.status === 'closed') {
      return res.status(400).json({ error: 'Tiket ini telah selesai dikerjakan dan dikunci secara permanen. Tidak dapat diubah atau diotak-atik lagi.' });
    }

    const hasPhone = String(currentTicket.reporter_phone || '').replace(/\D/g, '').length >= 6;
    if ((status === 'resolved' || status === 'closed') && hasPhone && !currentTicket.wa_sent_at) {
      const waLog = await query.get(
        `SELECT id FROM ticket_logs WHERE ticket_id = ? AND UPPER(action) LIKE '%KIRIM WA%' LIMIT 1`,
        [id]
      );
      if (!waLog) {
        return res.status(400).json({
          error: 'Wajib kirim WhatsApp ke pelapor terlebih dahulu sebelum mengubah status menjadi Selesai.',
          code: 'WA_REQUIRED'
        });
      }
    }

    let sql = 'UPDATE tickets SET status = ?, updated_at = ?';
    const params = [status, now];

    if (proof_photo_url) {
      sql += ', proof_photo_url = ?';
      params.push(proof_photo_url);
    }
    if (notes) {
      sql += ', resolution_notes = ?';
      params.push(notes);
    }
    if (improvement_suggestion && String(improvement_suggestion).trim()) {
      sql += ', improvement_suggestion = ?';
      params.push(String(improvement_suggestion).trim());
    }
    if (pending_reason) {
      sql += ', pending_reason = ?';
      params.push(pending_reason);
    }

    // SLA Pause handling when entering/exiting 'pending'
    if (status === 'pending' && currentTicket.status !== 'pending') {
      sql += ', pending_started_at = ?';
      params.push(now);
    } else if (status !== 'pending' && currentTicket.status === 'pending' && currentTicket.pending_started_at) {
      const pauseMs = Math.max(0, Date.now() - new Date(currentTicket.pending_started_at).getTime());
      const pausedDelta = Math.round(pauseMs / 60000);
      const nextPausedTotal = (Number(currentTicket.paused_minutes) || 0) + pausedDelta;
      sql += ', pending_started_at = NULL, paused_minutes = ?';
      params.push(nextPausedTotal);
      if (currentTicket.target_resolve_time && pauseMs > 0) {
        const shiftedResolve = new Date(new Date(currentTicket.target_resolve_time).getTime() + pauseMs).toISOString();
        sql += ', target_resolve_time = ?';
        params.push(shiftedResolve);
      }
    }

    if ((status === 'assigned' || status === 'in_progress') && !currentTicket.actual_response_time) {
      sql += ', actual_response_time = ?';
      params.push(now);
    }
    if (status === 'resolved') {
      sql += ', resolved_at = ?';
      if (!currentTicket.actual_resolve_time) {
        sql += ', actual_resolve_time = ?';
        params.push(now, now);
      } else {
        params.push(now);
      }
    }
    if (status === 'closed') {
      sql += ', closed_at = ?';
      params.push(now);
    }

    sql += ' WHERE id = ?';
    params.push(id);

    await query.run(sql, params);

    const isDraft = is_draft === '1' || is_draft === true || is_draft === 'true';
    if (!isDraft) {
      const logAction = action_label ? String(action_label).trim() : `STATUS DIUBAH: ${status.toUpperCase()}`;
      await query.run(`
        INSERT INTO ticket_logs (ticket_id, user_name, action, notes)
        VALUES (?, ?, ?, ?)
      `, [id, user_name, logAction, notes || pending_reason || `Status tiket diperbarui menjadi ${status}`]);
    }

    const updatedTicket = await query.get('SELECT * FROM tickets WHERE id = ?', [id]);
    const io = req.app.get('io');

    if (status === 'resolved') {
      NotificationManager.notifyTicketResolved(updatedTicket, io).catch(e => console.error(e));
    } else if (io) {
      io.emit('ticket_updated', { ticket: updatedTicket, action: status });
    }

    res.json({ message: 'Status berhasil diperbarui', ticket: updatedTicket });
  } catch (err) {
    console.error('Update status error:', err);
    res.status(500).json({ error: 'Gagal memperbarui status' });
  }
});

// POST submit satisfaction rating (Rating Bintang 1-5)
router.post('/:id/rate', async (req, res) => {
  try {
    const { id } = req.params;
    const { rating, feedback } = req.body;

    if (!rating || rating < 1 || rating > 5) {
      return res.status(400).json({ error: 'Rating harus antara 1 sampai 5 bintang' });
    }

    await query.run(`
      UPDATE tickets 
      SET satisfaction_rating = ?, satisfaction_feedback = ?, status = 'closed', closed_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `, [rating, feedback || null, id]);

    await query.run(`
      INSERT INTO ticket_logs (ticket_id, user_name, action, notes)
      VALUES (?, 'Pelapor', 'PENILAIAN KEPUASAN', ?)
    `, [id, `Memberikan rating ${rating} Bintang: "${feedback || 'Tanpa komentar'}"`]);

    res.json({ message: 'Terima kasih atas penilaian kepuasan Anda' });
  } catch (err) {
    console.error('Rating error:', err);
    res.status(500).json({ error: 'Gagal menyimpan penilaian' });
  }
});

// PUT edit ticket metadata (Coordinator correction)
router.put('/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const { room_id, category_id, asset_id, priority, title, description, user_name = 'Koordinator IT' } = req.body || {};
    const current = await query.get('SELECT * FROM tickets WHERE id = ?', [id]);
    if (!current) return res.status(404).json({ error: 'Tiket tidak ditemukan' });

    let room_name = current.room_name;
    if (room_id) {
      const room = await query.get('SELECT name FROM rooms WHERE id = ?', [room_id]);
      if (room) room_name = room.name;
    }
    let category_name = current.category_name;
    if (category_id) {
      const cat = await query.get('SELECT name FROM categories WHERE id = ?', [category_id]);
      if (cat) category_name = cat.name;
    }
    let asset_name = current.asset_name;
    if (asset_id !== undefined) {
      if (asset_id) {
        const asset = await query.get('SELECT name FROM assets WHERE id = ?', [asset_id]);
        asset_name = asset ? asset.name : null;
      } else {
        asset_name = null;
      }
    }

    const nextPriority = ['critical', 'high', 'medium', 'low'].includes(String(priority || '').toLowerCase())
      ? String(priority).toLowerCase()
      : current.priority;

    await query.run(`
      UPDATE tickets SET
        room_id = ?, room_name = ?, category_id = ?, category_name = ?,
        asset_id = ?, asset_name = ?, priority = ?, title = ?, description = ?,
        updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `, [
      room_id || current.room_id, room_name,
      category_id || current.category_id, category_name,
      asset_id !== undefined ? (asset_id || null) : current.asset_id, asset_name,
      nextPriority,
      (title && title.trim()) || current.title,
      (description && description.trim()) || current.description,
      id
    ]);

    await query.run(`
      INSERT INTO ticket_logs (ticket_id, user_name, action, notes)
      VALUES (?, ?, 'KOREKSI DATA TIKET', 'Koordinator memperbarui detail/lokasi/prioritas tiket.')
    `, [id, user_name]);

    const updated = await query.get('SELECT * FROM tickets WHERE id = ?', [id]);
    res.json({ message: 'Data tiket diperbarui', ticket: updated });
  } catch (err) {
    res.status(500).json({ error: 'Gagal memperbarui data tiket: ' + err.message });
  }
});

// DELETE ticket (Admin cleanup)
router.delete('/:id', async (req, res) => {
  try {
    const { id } = req.params;
    await query.run('DELETE FROM notifications_log WHERE ticket_id = ?', [id]);
    await query.run('DELETE FROM ticket_logs WHERE ticket_id = ?', [id]);
    await query.run('DELETE FROM tickets WHERE id = ?', [id]);
    res.json({ message: 'Tiket berhasil dihapus secara permanen dari Supabase' });
  } catch (err) {
    res.status(500).json({ error: 'Gagal menghapus tiket: ' + err.message });
  }
});

module.exports = router;

