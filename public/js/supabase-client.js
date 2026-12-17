/**
 * Shared Supabase Cloud & API Resilience Layer for SIM-ETIKET RSUD Labuha
 * Handles direct Supabase REST operations when running on static hosting
 * (Cloudflare Workers / PWA / Capacitor APK) and falls back cleanly when
 * an optional local Node.js server is unreachable.
 */
(function (global) {
  'use strict';

  const SUPABASE_BASE_URL = 'https://kwjmzugilxbuqlrgangt.supabase.co';
  const SUPABASE_REST_URL = `${SUPABASE_BASE_URL}/rest/v1`;
  const SUPABASE_ANON_KEY = 'sb_publishable_XafHR40fyOY_VKGKLn-paA_QDa_2xb6';
  const STORAGE_BUCKET = 'ticket-photos';

  global.ETIKET_CONFIG = {
    SUPABASE_REST_URL,
    SUPABASE_ANON_KEY,
    STORAGE_BUCKET
  };

  if (!global._originalFetch) {
    global._originalFetch = global.fetch.bind(global);
  }

  // -------------------- Shared Utility Helpers --------------------

  function escapeHtml(value) {
    if (value === null || value === undefined) return '';
    return String(value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function jsonResponse(data, status = 200) {
    return new Response(JSON.stringify(data), {
      status,
      headers: { 'Content-Type': 'application/json' }
    });
  }

  function sanitizeBaseUrl(rawUrl) {
    if (!rawUrl || typeof rawUrl !== 'string') return '';
    let clean = rawUrl.trim().replace(/\/+$/, '');
    if (!clean) return '';
    if (!clean.startsWith('http://') && !clean.startsWith('https://')) {
      const isLocal = /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/i.test(clean);
      clean = (isLocal ? 'http://' : 'https://') + clean;
    }
    return clean;
  }

  function isLocalHostname(hostname) {
    if (!hostname) return false;
    return (
      hostname === 'localhost' ||
      hostname === '127.0.0.1' ||
      hostname.endsWith('.local') ||
      /^192\.168\./.test(hostname) ||
      /^10\./.test(hostname) ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(hostname)
    );
  }

  function isUsableLocalBackend() {
    const customBase = sanitizeBaseUrl(localStorage.getItem('server_api_url') || '');
    const pageIsHttps = global.location && global.location.protocol === 'https:';
    const currentHost = (global.location && global.location.hostname) || '';

    // Ignore stale HTTP LAN URLs, old dead trycloudflare tunnels, or static workers.dev host
    if (customBase) {
      if (customBase.includes('trycloudflare.com') || customBase.includes('workers.dev')) return null;
      if (pageIsHttps && customBase.startsWith('http://')) return null;
      return customBase;
    }

    // Inside Capacitor bundled APK (https://localhost), there is no local Express /api backend
    if (global.Capacitor && isLocalHostname(currentHost)) {
      return null;
    }

    if (isLocalHostname(currentHost)) {
      return '';
    }
    return null;
  }

  const scriptPromises = {};

  function ensureScriptLoaded(src) {
    const basePath = src.split('?')[0];
    if (scriptPromises[basePath]) return scriptPromises[basePath];

    scriptPromises[basePath] = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = src;
      script.async = true;
      script.onload = () => resolve();
      script.onerror = () => {
        delete scriptPromises[basePath];
        reject(new Error('Gagal memuat ' + src));
      };
      document.head.appendChild(script);
    });
    return scriptPromises[basePath];
  }

  function readFileAsDataUrl(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error('Gagal membaca file gambar'));
      reader.readAsDataURL(file);
    });
  }

  function loadImageElement(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('Format gambar tidak didukung oleh browser ini'));
      img.src = src;
    });
  }

  async function compressImageFile(file, opts = {}) {
    if (!file || typeof file !== 'object' || file.size === 0) return null;

    const maxDimStart = opts.maxDim || 1024;
    const maxLength = opts.maxLength || 700000;
    const rawDataUrl = await readFileAsDataUrl(file);

    try {
      const img = await loadImageElement(rawDataUrl);
      const steps = [
        { dim: maxDimStart, quality: opts.quality || 0.75 },
        { dim: Math.min(maxDimStart, 800), quality: 0.62 },
        { dim: Math.min(maxDimStart, 640), quality: 0.5 }
      ];

      let bestDataUrl = '';
      for (const step of steps) {
        let w = img.naturalWidth || img.width;
        let h = img.naturalHeight || img.height;
        if (!w || !h) break;

        if (w > step.dim || h > step.dim) {
          if (w >= h) {
            h = Math.round((h * step.dim) / w);
            w = step.dim;
          } else {
            w = Math.round((w * step.dim) / h);
            h = step.dim;
          }
        }

        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, w, h);
        ctx.drawImage(img, 0, 0, w, h);

        bestDataUrl = canvas.toDataURL('image/jpeg', step.quality);
        if (bestDataUrl.length <= maxLength) {
          return bestDataUrl;
        }
      }

      if (bestDataUrl) return bestDataUrl;
    } catch (imgErr) {
      // Fallback if small valid image data URL couldn't decode onto canvas in limited WebViews
      if (typeof rawDataUrl === 'string' && rawDataUrl.startsWith('data:image/') && rawDataUrl.length <= maxLength) {
        return rawDataUrl;
      }
      throw new Error('File yang dipilih bukan gambar yang valid atau ukurannya terlalu besar');
    }

    return rawDataUrl;
  }

  async function generateQrDataUrl(text, size = 320) {
    if (!global.QRCode) {
      await ensureScriptLoaded('/js/qrcode.min.js?v=4.14');
    }
    const qrLib = global.QRCode;
    if (!qrLib || typeof qrLib.toDataURL !== 'function') {
      throw new Error('Library QRCode belum siap');
    }
    return qrLib.toDataURL(String(text), {
      width: size,
      margin: 2,
      color: {
        dark: '#0f172a',
        light: '#ffffff'
      }
    });
  }

  async function getBcryptLib() {
    let lib = global.bcrypt || (global.dcodeIO && global.dcodeIO.bcrypt);
    if (!lib) {
      await ensureScriptLoaded('/js/bcrypt.min.js?v=4.14').catch(() => {});
      lib = global.bcrypt || (global.dcodeIO && global.dcodeIO.bcrypt);
    }
    return lib;
  }

  // -------------------- Supabase REST Transport --------------------

  function parseSupabaseError(text, fallbackMsg) {
    try {
      const parsed = JSON.parse(text);
      if (parsed && parsed.code === '23505') {
        return 'Data duplikat: kode, username, atau nomor tersebut sudah digunakan.';
      }
      if (parsed && (parsed.message || parsed.error_description || parsed.details)) {
        return parsed.message || parsed.error_description || parsed.details;
      }
    } catch (e) {
      // ignore non-JSON text
    }
    return text || fallbackMsg || 'Terjadi kesalahan pada koneksi Supabase';
  }

  function getSessionToken(options) {
    const fromHeader = options && options.headers && (options.headers['x-session-token'] || options.headers['X-Session-Token']);
    if (fromHeader) return String(fromHeader).trim();
    try {
      return localStorage.getItem('etiket_session_token') || '';
    } catch (e) {
      return '';
    }
  }

  function setSessionToken(token) {
    try {
      if (token) localStorage.setItem('etiket_session_token', String(token));
      else localStorage.removeItem('etiket_session_token');
    } catch (e) {}
  }

  async function callSupabaseRpc(fnName, body = {}) {
    return supabaseRequest(`/rpc/${fnName}`, {
      method: 'POST',
      body
    });
  }

  function dataUrlToBlob(dataUrl) {
    const parts = String(dataUrl || '').split(',');
    const meta = parts[0] || '';
    const b64 = parts[1] || '';
    const mimeMatch = meta.match(/data:([^;]+);base64/i);
    const mime = mimeMatch ? mimeMatch[1] : 'image/jpeg';
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new Blob([bytes], { type: mime });
  }

  async function uploadCompressedImageToStorage(fileOrBlob, folder = 'complaints') {
    const compressedDataUrl = await compressImageFile(fileOrBlob, {
      maxDim: 960,
      quality: 0.70,
      maxLength: 450000
    });
    if (!compressedDataUrl || !compressedDataUrl.startsWith('data:image/')) {
      return compressedDataUrl;
    }
    try {
      const blob = dataUrlToBlob(compressedDataUrl);
      const ext = blob.type === 'image/png' ? 'png' : 'jpg';
      const rand = Math.random().toString(36).slice(2, 8);
      const objectPath = `${folder}/${Date.now()}_${rand}.${ext}`;
      const uploadRes = await global._originalFetch(`${SUPABASE_BASE_URL}/storage/v1/object/${STORAGE_BUCKET}/${objectPath}`, {
        method: 'POST',
        headers: {
          apikey: SUPABASE_ANON_KEY,
          Authorization: `Bearer ${SUPABASE_ANON_KEY}`,
          'Content-Type': blob.type || 'image/jpeg'
        },
        body: blob
      });
      if (uploadRes.ok) {
        return `${SUPABASE_BASE_URL}/storage/v1/object/public/${STORAGE_BUCKET}/${objectPath}`;
      }
    } catch (e) {
      console.warn('[Storage] Upload fallback to DataURL:', e.message);
    }
    return compressedDataUrl;
  }

  async function imageUrlToDataUrl(url) {
    if (!url) return '';
    const str = String(url).trim();
    if (str.startsWith('data:image/')) return str;
    const res = await global._originalFetch(str);
    if (!res.ok) throw new Error(`Gagal memuat gambar (${res.status})`);
    const blob = await res.blob();
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('Gagal membaca data gambar'));
      reader.readAsDataURL(blob);
    });
  }

  async function supabaseRequest(path, options = {}) {
    const method = options.method || 'GET';
    const headers = Object.assign(
      {
        apikey: SUPABASE_ANON_KEY,
        Authorization: `Bearer ${SUPABASE_ANON_KEY}`,
        'Content-Type': 'application/json'
      },
      options.headers || {}
    );

    const fetchOpts = {
      method,
      headers
    };
    if (options.body !== undefined) {
      fetchOpts.body = typeof options.body === 'string' ? options.body : JSON.stringify(options.body);
    }

    const res = await global._originalFetch(`${SUPABASE_REST_URL}${path}`, fetchOpts);
    const text = await res.text();

    if (!res.ok) {
      const msg = parseSupabaseError(text, `HTTP ${res.status}`);
      const err = new Error(msg);
      err.status = res.status;
      err.raw = text;
      throw err;
    }

    if (!text) return null;
    try {
      return JSON.parse(text);
    } catch (e) {
      return text;
    }
  }

  async function supabaseRequestAllPages(pathPrefix) {
    const pageSize = 1000;
    const all = [];
    for (let offset = 0; offset < 20000; offset += pageSize) {
      const sep = pathPrefix.includes('?') ? '&' : '?';
      const batch = await supabaseRequest(`${pathPrefix}${sep}limit=${pageSize}&offset=${offset}`);
      if (!Array.isArray(batch) || batch.length === 0) break;
      all.push(...batch);
      if (batch.length < pageSize) break;
    }
    return all;
  }

  async function parseRequestBody(options = {}) {
    const body = options.body;
    const fields = {};
    const files = {};

    if (!body) return { fields, files };

    if (typeof FormData !== 'undefined' && body instanceof FormData) {
      for (const [k, v] of body.entries()) {
        if (typeof File !== 'undefined' && (v instanceof File || v instanceof Blob)) {
          if (v.size > 0) files[k] = v;
        } else {
          fields[k] = v;
        }
      }
      return { fields, files };
    }

    if (typeof URLSearchParams !== 'undefined' && body instanceof URLSearchParams) {
      for (const [k, v] of body.entries()) {
        fields[k] = v;
      }
      return { fields, files };
    }

    if (typeof body === 'string') {
      try {
        Object.assign(fields, JSON.parse(body));
      } catch (e) {
        // non-JSON string
      }
      return { fields, files };
    }

    if (typeof body === 'object') {
      Object.assign(fields, body);
    }
    return { fields, files };
  }

  function sortTicketsDateDesc(tickets) {
    return (tickets || []).slice().sort((a, b) => {
      const tb = new Date(b.created_at || 0).getTime() || 0;
      const ta = new Date(a.created_at || 0).getTime() || 0;
      if (tb !== ta) return tb - ta;
      return Number(b.id || 0) - Number(a.id || 0);
    });
  }

  async function fetchSettingsMap(options) {
    const res = await callSupabaseRpc('etiket_get_settings', {
      p_token: getSessionToken(options) || null
    });
    return res && typeof res === 'object' ? res : {};
  }

  async function insertTicketLog(ticketId, userName, action, notes, userId = null) {
    try {
      await supabaseRequest('/ticket_logs', {
        method: 'POST',
        body: {
          ticket_id: Number(ticketId),
          user_id: userId ? Number(userId) : null,
          user_name: userName || 'Sistem',
          action,
          notes: notes || ''
        }
      });
    } catch (e) {
      console.warn('[SupabaseClient] Non-fatal log write failure:', e.message);
    }
  }

  async function insertNotificationLog(entry) {
    try {
      const rows = await supabaseRequest('/notifications_log', {
        method: 'POST',
        headers: { Prefer: 'return=representation' },
        body: {
          ticket_id: entry.ticket_id ? Number(entry.ticket_id) : null,
          channel: entry.channel || 'system',
          recipient: entry.recipient || '-',
          title: entry.title || '',
          message: entry.message || '',
          status: entry.status || 'simulated',
          error_message: entry.error_message || null
        }
      });
      return Array.isArray(rows) ? rows[0] : rows;
    } catch (e) {
      console.warn('[SupabaseClient] Non-fatal notification log failure:', e.message);
      return null;
    }
  }

  async function generateUniqueTicketNo() {
    const now = new Date();
    const ym = now.getFullYear().toString() + String(now.getMonth() + 1).padStart(2, '0');
    const existing = await supabaseRequest(
      `/tickets?ticket_no=like.TKT-${ym}-*&select=id,ticket_no&order=id.desc&limit=20`
    );

    let maxSeq = 0;
    (existing || []).forEach(row => {
      if (row.ticket_no) {
        const parts = String(row.ticket_no).split('-');
        const seqNum = parseInt(parts[2], 10);
        if (!Number.isNaN(seqNum) && seqNum > maxSeq) maxSeq = seqNum;
      }
    });

    return `TKT-${ym}-${String(maxSeq + 1).padStart(4, '0')}`;
  }

  // -------------------- Domain Handlers --------------------

  async function handleAuthLogin(options) {
    const { fields } = await parseRequestBody(options);
    const rawUsername = (fields.username || '').trim();
    const password = fields.password || '';

    if (!rawUsername || !password) {
      return jsonResponse({ error: 'Username dan password wajib diisi' }, 400);
    }

    const res = await callSupabaseRpc('etiket_login', {
      p_username: rawUsername,
      p_password: password
    });

    if (!res || !res.ok || !res.user) {
      return jsonResponse({ error: (res && res.error) || 'Username atau password salah' }, 401);
    }

    setSessionToken(res.token || '');
    return jsonResponse({ user: res.user, token: res.token }, 200);
  }

  async function handleAuthLogout(options) {
    const token = getSessionToken(options);
    if (token) {
      await callSupabaseRpc('etiket_logout', { p_token: token }).catch(() => {});
    }
    setSessionToken('');
    return jsonResponse({ ok: true }, 200);
  }

  function parseTicketCollaborators(ticket) {
    let list = [];
    const raw = ticket && ticket.collaborators;
    if (Array.isArray(raw)) {
      list = raw;
    } else if (typeof raw === 'string' && raw.trim()) {
      try {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) list = parsed;
      } catch {}
    }
    const seen = new Set();
    const out = [];
    list.forEach(item => {
      if (!item) return;
      const uid = Number(item.id || item.user_id || 0);
      const uname = String(item.name || '').trim();
      if (!uid || seen.has(uid)) return;
      seen.add(uid);
      out.push({
        id: uid,
        name: uname || 'Teknisi IT',
        role: item.role === 'lead' ? 'lead' : 'member',
        joined_at: item.joined_at || null
      });
    });
    if (ticket && ticket.assigned_to && !seen.has(Number(ticket.assigned_to))) {
      const leadName = String(ticket.assigned_to_name || ticket.tech_name || 'Teknisi IT').split(',')[0].trim();
      out.unshift({
        id: Number(ticket.assigned_to),
        name: leadName,
        role: 'lead',
        joined_at: ticket.assigned_at || ticket.created_at || null
      });
    }
    if (out.length > 0 && !out.some(c => c.role === 'lead')) {
      out[0].role = 'lead';
    }
    return out;
  }

  function isUserInTicketTeam(ticket, user) {
    if (!ticket || !user) return false;
    const uid = Number(user.id || 0);
    if (uid && Number(ticket.assigned_to || 0) === uid) return true;
    const team = parseTicketCollaborators(ticket);
    if (uid && team.some(c => Number(c.id) === uid)) return true;
    const uname = String(user.name || '').trim();
    if (uname && String(ticket.assigned_to_name || '').split(',').map(s => s.trim()).includes(uname)) {
      return true;
    }
    return false;
  }

  function hydrateTicketTeam(row) {
    if (!row || typeof row !== 'object') return row;
    return Object.assign({}, row, { collaborators: parseTicketCollaborators(row) });
  }

  const TICKET_DIGEST_COLS = 'id,status,assigned_to,assigned_to_name,collaborators,priority,updated_at,title,created_at';
  const TICKET_SUMMARY_COLS = 'id,ticket_no,room_id,room_name,category_id,category_name,asset_id,asset_name,reporter_name,reporter_phone,reporter_email,reporter_role,title,description,priority,channel,status,assigned_to,assigned_to_name,assigned_at,collaborators,target_response_time,actual_response_time,target_resolve_time,actual_resolve_time,sla_status,pending_reason,pending_started_at,paused_minutes,resolution_notes,improvement_suggestion,wa_sent_at,satisfaction_rating,satisfaction_feedback,created_at,updated_at,resolved_at,closed_at';

  async function handleGetTickets(queryString) {
    const params = new URLSearchParams(queryString);
    const status = params.get('status');
    const priority = params.get('priority');
    const roomId = params.get('roomId');
    const categoryId = params.get('categoryId');
    const techId = params.get('techId');
    const summaryMode = params.get('summary') === '1';
    const digestMode = params.get('digest') === '1';
    const photosOnlyMode = params.get('photosOnly') === '1';
    const search = (params.get('search') || '').trim().toLowerCase();

    if (photosOnlyMode) {
      const ids = String(params.get('ids') || '')
        .split(',')
        .map(v => parseInt(v, 10))
        .filter(n => Number.isInteger(n) && n > 0)
        .slice(0, 100);
      if (ids.length === 0) return jsonResponse([], 200);
      const photoRows = await supabaseRequest(`/tickets?select=id,photo_url,proof_photo_url&id=in.(${ids.join(',')})`);
      return jsonResponse(photoRows || [], 200);
    }

    const selectCols = digestMode
      ? TICKET_DIGEST_COLS
      : (summaryMode ? TICKET_SUMMARY_COLS : '*');

    const supaFilters = [`select=${selectCols}`, 'order=created_at.desc'];
    if (status && status !== 'all') supaFilters.push(`status=eq.${encodeURIComponent(status)}`);
    if (priority && priority !== 'all') supaFilters.push(`priority=eq.${encodeURIComponent(priority)}`);
    if (roomId) supaFilters.push(`room_id=eq.${encodeURIComponent(roomId)}`);
    if (categoryId) supaFilters.push(`category_id=eq.${encodeURIComponent(categoryId)}`);

    if (digestMode) {
      const rows = await supabaseRequestAllPages(`/tickets?${supaFilters.join('&')}`);
      return jsonResponse(sortTicketsDateDesc((rows || []).map(hydrateTicketTeam)), 200);
    }

    let rows;
    if (summaryMode) {
      const [summaryRows, photoIdRows, proofIdRows] = await Promise.all([
        supabaseRequestAllPages(`/tickets?${supaFilters.join('&')}`),
        supabaseRequestAllPages('/tickets?select=id&photo_url=not.is.null').catch(() => []),
        supabaseRequestAllPages('/tickets?select=id&proof_photo_url=not.is.null').catch(() => [])
      ]);
      const photoIdSet = new Set((photoIdRows || []).map(r => Number(r.id)));
      const proofIdSet = new Set((proofIdRows || []).map(r => Number(r.id)));
      rows = (summaryRows || []).map(r => hydrateTicketTeam(Object.assign({}, r, {
        has_photo: photoIdSet.has(Number(r.id)),
        has_proof: proofIdSet.has(Number(r.id))
      })));
    } else {
      const fullRows = await supabaseRequestAllPages(`/tickets?${supaFilters.join('&')}`);
      rows = (fullRows || []).map(r => hydrateTicketTeam(Object.assign({}, r, {
        has_photo: Boolean(r.photo_url),
        has_proof: Boolean(r.proof_photo_url)
      })));
    }

    if (techId) {
      const tid = Number(techId);
      rows = rows.filter(t => isUserInTicketTeam(t, { id: tid }));
    }

    if (search) {
      rows = rows.filter(t =>
        String(t.ticket_no || '').toLowerCase().includes(search) ||
        String(t.title || '').toLowerCase().includes(search) ||
        String(t.description || '').toLowerCase().includes(search) ||
        String(t.room_name || '').toLowerCase().includes(search) ||
        String(t.reporter_name || '').toLowerCase().includes(search) ||
        String(t.category_name || '').toLowerCase().includes(search)
      );
    }

    return jsonResponse(sortTicketsDateDesc(rows), 200);
  }

  async function handleLatestAlert(queryString) {
    const params = new URLSearchParams(queryString);
    const sinceId = parseInt(params.get('sinceId'), 10);

    const rows = await supabaseRequest('/tickets?select=id,status&order=id.desc&limit=500');
    const latestId = rows && rows.length > 0 ? Number(rows[0].id) : 0;
    const openCount = (rows || []).filter(r => r.status === 'open').length;

    let newTickets = [];
    if (!Number.isNaN(sinceId) && sinceId >= 0) {
      newTickets = await supabaseRequest(
        `/tickets?select=id,ticket_no,room_name,category_name,reporter_name,reporter_phone,title,priority,status,assigned_to,created_at&id=gt.${sinceId}&order=id.asc&limit=5`
      );
    }

    return jsonResponse({ latestId, openCount, newTickets: newTickets || [] }, 200);
  }

  async function handleGetTicketDetail(identifier) {
    const cleanId = decodeURIComponent(identifier).trim();
    const isNumeric = /^\d+$/.test(cleanId);
    const filter = isNumeric
      ? `id=eq.${cleanId}`
      : `ticket_no=ilike.${encodeURIComponent(cleanId)}`;

    const rows = await supabaseRequest(`/tickets?select=*&${filter}&limit=1`);
    if (!rows || rows.length === 0) {
      return jsonResponse({ error: 'Tiket tidak ditemukan. Periksa kembali nomor tiket Anda.' }, 404);
    }

    const ticket = hydrateTicketTeam(rows[0]);
    const logs = await supabaseRequest(`/ticket_logs?select=*&ticket_id=eq.${ticket.id}&order=created_at.asc`);
    return jsonResponse({ ticket, logs: logs || [] }, 200);
  }

  async function handleCreateTicket(options) {
    const { fields, files } = await parseRequestBody(options);

    const roomId = fields.room_id ? parseInt(fields.room_id, 10) : null;
    const categoryId = fields.category_id ? parseInt(fields.category_id, 10) : null;
    const assetId = fields.asset_id ? parseInt(fields.asset_id, 10) : null;
    const reporterName = (fields.reporter_name || '').trim();
    const reporterPhone = (fields.reporter_phone || '').trim();
    const reporterEmail = (fields.reporter_email || '').trim() || null;
    const reporterRole = (fields.reporter_role || 'Staff Ruangan').trim();
    const description = (fields.description || '').trim();
    const channel = (fields.channel || 'web_qr').trim();

    if (!roomId || !reporterName || !reporterPhone || !description) {
      return jsonResponse({ error: 'Ruangan, Nama Pelapor, No. WhatsApp, dan Rincian kendala wajib diisi' }, 400);
    }

    const [roomRows, catRows, assetRows, settings] = await Promise.all([
      supabaseRequest(`/rooms?select=id,name&id=eq.${roomId}&limit=1`),
      categoryId ? supabaseRequest(`/categories?select=*&id=eq.${categoryId}&limit=1`) : Promise.resolve([]),
      assetId ? supabaseRequest(`/assets?select=id,name&id=eq.${assetId}&limit=1`).catch(() => []) : Promise.resolve([]),
      fetchSettingsMap().catch(() => ({}))
    ]);

    const roomName = roomRows && roomRows[0] ? roomRows[0].name : 'Ruangan Umum';
    const cat = catRows && catRows[0] ? catRows[0] : null;
    const categoryName = cat ? cat.name : 'Umum';
    const assetRow = assetRows && assetRows[0] ? assetRows[0] : null;
    const assetName = assetRow ? assetRow.name : null;

    const allowedPriorities = ['critical', 'high', 'medium', 'low'];
    const rawPriority = (fields.priority || '').trim().toLowerCase();
    const priority = allowedPriorities.includes(rawPriority)
      ? rawPriority
      : (cat && allowedPriorities.includes(cat.default_priority) ? cat.default_priority : 'medium');

    const title = (fields.title && fields.title.trim())
      ? fields.title.trim()
      : (description.length > 75 ? description.substring(0, 75) + '...' : description);

    const [uploadedMainPhoto, uploadedLabPhoto, uploadedEkgPhoto, uploadedRadioPhoto] = await Promise.all([
      files.photo ? uploadCompressedImageToStorage(files.photo, 'complaints') : Promise.resolve(null),
      files.sis_photo_lab ? uploadCompressedImageToStorage(files.sis_photo_lab, 'complaints') : Promise.resolve(null),
      files.sis_photo_ekg ? uploadCompressedImageToStorage(files.sis_photo_ekg, 'complaints') : Promise.resolve(null),
      files.sis_photo_radio ? uploadCompressedImageToStorage(files.sis_photo_radio, 'complaints') : Promise.resolve(null)
    ]);

    const photoUrl = uploadedMainPhoto || uploadedLabPhoto || uploadedEkgPhoto || uploadedRadioPhoto || fields.photo_url || null;
    const extraAttachmentLines = [];
    if (uploadedMainPhoto && (uploadedLabPhoto || uploadedEkgPhoto || uploadedRadioPhoto)) {
      extraAttachmentLines.push(`- Foto Utama / Kendala : ${uploadedMainPhoto}`);
    }
    if (uploadedLabPhoto) extraAttachmentLines.push(`- Foto Hasil Lab : ${uploadedLabPhoto}`);
    if (uploadedEkgPhoto) extraAttachmentLines.push(`- Foto Hasil EKG : ${uploadedEkgPhoto}`);
    if (uploadedRadioPhoto) extraAttachmentLines.push(`- Foto Hasil Radiologi : ${uploadedRadioPhoto}`);

    const finalDescription = extraAttachmentLines.length > 0
      ? `${description}\n\nLampiran Foto Penunjang :\n${extraAttachmentLines.join('\n')}`
      : description;

    const slaHoursMap = {
      critical: parseFloat(settings.sla_critical_hours) || 1,
      high: parseFloat(settings.sla_high_hours) || 3,
      medium: parseFloat(settings.sla_medium_hours) || 8,
      low: parseFloat(settings.sla_low_hours) || 24
    };
    const resolveHours = (cat && Number(cat.sla_resolve_hours)) || slaHoursMap[priority] || 4;
    const responseMinutes = (cat && Number(cat.sla_response_minutes)) || 30;
    const now = Date.now();
    const targetResponseTime = new Date(now + responseMinutes * 60 * 1000).toISOString();
    const targetResolveTime = new Date(now + resolveHours * 3600 * 1000).toISOString();

    let created = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      let ticketNo = await generateUniqueTicketNo();
      if (attempt > 0) {
        ticketNo += '-' + String(Math.floor(10 + Math.random() * 89));
      }

      try {
        const inserted = await supabaseRequest('/tickets', {
          method: 'POST',
          headers: { Prefer: 'return=representation' },
          body: {
            ticket_no: ticketNo,
            room_id: roomId,
            room_name: roomName,
            category_id: categoryId,
            category_name: categoryName,
            asset_id: assetRow ? assetRow.id : null,
            asset_name: assetName,
            reporter_name: reporterName,
            reporter_phone: reporterPhone,
            reporter_email: reporterEmail,
            reporter_role: reporterRole,
            title,
            description: finalDescription,
            photo_url: photoUrl,
            priority,
            channel,
            status: 'open',
            sla_status: 'on_track',
            target_response_time: targetResponseTime,
            target_resolve_time: targetResolveTime
          }
        });
        created = Array.isArray(inserted) ? inserted[0] : inserted;
        break;
      } catch (insErr) {
        if (attempt === 2 || !String(insErr.raw || '').includes('23505')) {
          throw insErr;
        }
      }
    }

    if (created && created.id) {
      await insertTicketLog(
        created.id,
        reporterName,
        'TIKET DIBUAT',
        `Tiket dibuat melalui jalur ${channel} (Prioritas: ${priority.toUpperCase()})${assetName ? ' [Aset: ' + assetName + ']' : ''}`
      );

      // Trigger Cloudflare Worker server-side notification relay when running on static production host
      const host = (global.location && global.location.hostname) || '';
      if (host && !isLocalHostname(host) && typeof global._originalFetch === 'function') {
        global._originalFetch('/api/gateway/notify-ticket', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ event: 'created', ticket: created })
        }).catch(() => {});
      }
    }

    return jsonResponse({ success: true, message: 'Tiket berhasil dibuat', ticket: created }, 201);
  }

  async function handleAssignTicket(ticketId, options) {
    const { fields } = await parseRequestBody(options);
    const techId = parseInt(fields.technician_id || fields.assigned_to, 10);
    const assignedByName = (fields.assigned_by_name || 'Tim IT').trim();
    const mode = String(fields.mode || 'replace').trim().toLowerCase();

    if (mode === 'join') {
      return jsonResponse({ error: 'Rekan IT tidak dapat bergabung sendiri. Hanya pengambil utama tiket atau Koordinator IT yang berhak mengajak kerja sama.' }, 403);
    }

    if (!techId || Number.isNaN(techId)) {
      return jsonResponse({ error: 'ID teknisi wajib dipilih' }, 400);
    }

    const sessionTok = getSessionToken(options);
    const [ticketRows, usersRpc, who] = await Promise.all([
      supabaseRequest(`/tickets?select=${TICKET_SUMMARY_COLS}&id=eq.${ticketId}&limit=1`),
      callSupabaseRpc('etiket_list_users', { p_token: sessionTok, p_only_tech: false }),
      callSupabaseRpc('etiket_whoami', { p_token: sessionTok })
    ]);

    if (!ticketRows || ticketRows.length === 0) {
      return jsonResponse({ error: 'Tiket tidak ditemukan' }, 404);
    }
    const ticket = ticketRows[0];
    if (ticket.status === 'resolved' || ticket.status === 'closed') {
      return jsonResponse({ error: 'Tiket ini telah selesai dikerjakan dan dikunci permanen.' }, 400);
    }
    if (!usersRpc || !usersRpc.ok || !who || !who.ok) {
      return jsonResponse({ error: 'Sesi login tidak valid, silakan login ulang.', code: 'SESSION_EXPIRED' }, 401);
    }
    if (ticket.assigned_to) {
      const isCoord = ['koordinator', 'kepala_it', 'superadmin'].includes(String(who.role || '').toLowerCase());
      const isLead = Number(ticket.assigned_to) === Number(who.user_id);
      if (!isCoord && !isLead) {
        return jsonResponse({ error: 'Hanya pengambil utama tiket atau Koordinator IT yang berhak mengatur rekan kerja sama atau mengalihkan tiket ini.' }, 403);
      }
    }
    const tech = (usersRpc.users || []).find(u => Number(u.id) === techId);
    if (!tech) {
      return jsonResponse({ error: 'Data teknisi tidak ditemukan' }, 404);
    }
    const nowIso = new Date().toISOString();
    const nextStatus = (ticket.status === 'in_progress' || ticket.status === 'pending')
      ? ticket.status
      : 'assigned';

    let nextCollabs = [];
    let leadId = tech.id;
    let teamNames = tech.name;
    let logAction = 'PENUGASAN TEKNISI';
    let logNote = `Tiket diambil / ditugaskan kepada ${tech.name} oleh ${assignedByName}`;
    let messageOut = 'Teknisi berhasil ditugaskan';

    if (mode === 'add') {
      nextCollabs = parseTicketCollaborators(ticket);
      const alreadyIn = nextCollabs.some(c => Number(c.id) === Number(tech.id));
      if (!alreadyIn) {
        nextCollabs.push({
          id: Number(tech.id),
          name: tech.name,
          role: nextCollabs.length === 0 ? 'lead' : 'member',
          joined_at: nowIso
        });
      }
      const lead = nextCollabs.find(c => c.role === 'lead') || nextCollabs[0];
      leadId = Number(lead.id);
      teamNames = nextCollabs.map(c => c.name).join(', ');
      logAction = 'TAMBAH REKAN TIM';
      logNote = alreadyIn
        ? `${tech.name} sudah tergabung dalam tim penanganan`
        : `${assignedByName} mengajak ${tech.name} bekerja sama menangani tiket (${teamNames})`;
      messageOut = alreadyIn ? 'Teknisi sudah tergabung di tim' : `${tech.name} diajak bekerja sama dalam tim`;
    } else {
      nextCollabs = [{
        id: Number(tech.id),
        name: tech.name,
        role: 'lead',
        joined_at: nowIso
      }];
    }

    const patchData = {
      assigned_to: leadId,
      assigned_to_name: teamNames,
      assigned_at: ticket.assigned_at || nowIso,
      collaborators: nextCollabs,
      status: nextStatus,
      actual_response_time: ticket.actual_response_time || nowIso,
      updated_at: nowIso
    };

    const updated = await supabaseRequest(`/tickets?id=eq.${ticketId}&select=${TICKET_SUMMARY_COLS}`, {
      method: 'PATCH',
      headers: { Prefer: 'return=representation' },
      body: patchData
    });
    const updatedTicket = hydrateTicketTeam(Array.isArray(updated) ? updated[0] : updated);

    await insertTicketLog(ticketId, assignedByName, logAction, logNote);

    return jsonResponse({ success: true, message: messageOut, ticket: updatedTicket }, 200);
  }

  async function handleRemoveTicketCollaborator(ticketId, userId, options) {
    const { fields } = await parseRequestBody(options);
    const removedBy = (fields.removed_by_name || 'Tim IT').trim();
    const targetUid = parseInt(userId, 10);
    if (!targetUid || Number.isNaN(targetUid)) {
      return jsonResponse({ error: 'ID teknisi tidak valid' }, 400);
    }

    const sessionTok = getSessionToken(options);
    const [ticketRows, usersRpc, who] = await Promise.all([
      supabaseRequest(`/tickets?select=${TICKET_SUMMARY_COLS}&id=eq.${ticketId}&limit=1`),
      callSupabaseRpc('etiket_list_users', { p_token: sessionTok, p_only_tech: false }),
      callSupabaseRpc('etiket_whoami', { p_token: sessionTok })
    ]);
    if (!usersRpc || !usersRpc.ok || !who || !who.ok) {
      return jsonResponse({ error: 'Sesi login tidak valid, silakan login ulang.', code: 'SESSION_EXPIRED' }, 401);
    }
    if (!ticketRows || ticketRows.length === 0) {
      return jsonResponse({ error: 'Tiket tidak ditemukan' }, 404);
    }
    const ticket = ticketRows[0];
    if (ticket.status === 'resolved' || ticket.status === 'closed') {
      return jsonResponse({ error: 'Tiket yang sudah selesai dikunci permanen.' }, 400);
    }
    const isCoord = ['koordinator', 'kepala_it', 'superadmin'].includes(String(who.role || '').toLowerCase());
    const isLead = Number(ticket.assigned_to) === Number(who.user_id);
    if (!isCoord && !isLead) {
      return jsonResponse({ error: 'Hanya pengambil utama tiket atau Koordinator IT yang berhak melepas anggota tim.' }, 403);
    }

    const collabs = parseTicketCollaborators(ticket);
    const targetMember = collabs.find(c => Number(c.id) === targetUid);
    if (!targetMember) {
      return jsonResponse({ error: 'Petugas tersebut tidak berada dalam tim tiket ini' }, 404);
    }
    if (collabs.length <= 1) {
      return jsonResponse({ error: 'Minimal harus ada 1 petugas penanggung jawab. Gunakan Disposisi untuk mengalihkan ke petugas lain.' }, 400);
    }

    const nextCollabs = collabs.filter(c => Number(c.id) !== targetUid);
    if (!nextCollabs.some(c => c.role === 'lead')) {
      nextCollabs[0].role = 'lead';
    }
    const lead = nextCollabs.find(c => c.role === 'lead') || nextCollabs[0];
    const teamNames = nextCollabs.map(c => c.name).join(', ');
    const nowIso = new Date().toISOString();

    const updated = await supabaseRequest(`/tickets?id=eq.${ticketId}&select=${TICKET_SUMMARY_COLS}`, {
      method: 'PATCH',
      headers: { Prefer: 'return=representation' },
      body: {
        assigned_to: Number(lead.id),
        assigned_to_name: teamNames,
        collaborators: nextCollabs,
        updated_at: nowIso
      }
    });
    const updatedTicket = hydrateTicketTeam(Array.isArray(updated) ? updated[0] : updated);

    await insertTicketLog(
      ticketId,
      removedBy,
      'PERUBAHAN TIM TIKET',
      `${targetMember.name} dilepas / keluar dari tim kerja sama (tim tersisa: ${teamNames})`
    );

    return jsonResponse({ success: true, message: `${targetMember.name} dilepas dari tim tiket`, ticket: updatedTicket }, 200);
  }

  async function handleRecordTicketWaLog(ticketId, options) {
    const { fields } = await parseRequestBody(options);
    const waType = (fields.wa_type || 'info').trim();
    const userName = (fields.user_name || 'Teknisi IT').trim();
    const messagePreview = (fields.message || `Kirim WhatsApp (${waType}) ke pelapor`).trim().slice(0, 600);

    const ticketRows = await supabaseRequest(`/tickets?select=id,wa_sent_at&id=eq.${ticketId}&limit=1`);
    if (!ticketRows || ticketRows.length === 0) {
      return jsonResponse({ error: 'Tiket tidak ditemukan' }, 404);
    }
    const currentTicket = ticketRows[0];
    const nowIso = new Date().toISOString();
    const waSentAt = currentTicket.wa_sent_at || nowIso;

    const updated = await supabaseRequest(`/tickets?id=eq.${ticketId}&select=${TICKET_SUMMARY_COLS}`, {
      method: 'PATCH',
      headers: { Prefer: 'return=representation' },
      body: {
        wa_sent_at: waSentAt,
        updated_at: nowIso
      }
    });
    const updatedTicket = hydrateTicketTeam(Array.isArray(updated) ? updated[0] : updated);

    await insertTicketLog(
      ticketId,
      userName,
      `KIRIM WA KE PELAPOR (${waType.toUpperCase()})`,
      messagePreview
    );

    return jsonResponse({ success: true, wa_sent_at: waSentAt, ticket: updatedTicket }, 200);
  }

  async function handleUpdateTicketStatus(ticketId, options) {
    const { fields, files } = await parseRequestBody(options);
    const status = (fields.status || '').trim();
    const notes = (fields.notes || fields.resolution_notes || '').trim();
    const improvementSuggestion = (fields.improvement_suggestion || '').trim();
    const pendingReason = (fields.pending_reason || notes || '').trim();
    const userName = (fields.user_name || 'Teknisi IT').trim();

    if (!status) {
      return jsonResponse({ error: 'Status tiket wajib dipilih' }, 400);
    }

    const ticketRows = await supabaseRequest(`/tickets?select=id,status,reporter_phone,wa_sent_at,actual_response_time,resolved_at,actual_resolve_time,target_resolve_time,pending_started_at,paused_minutes&id=eq.${ticketId}&limit=1`);
    if (!ticketRows || ticketRows.length === 0) {
      return jsonResponse({ error: 'Tiket tidak ditemukan' }, 404);
    }

    const currentTicket = ticketRows[0];
    if (currentTicket.status === 'resolved' || currentTicket.status === 'closed') {
      return jsonResponse({ error: 'Tiket ini telah selesai dan dikunci secara permanen.' }, 400);
    }

    const hasPhone = String(currentTicket.reporter_phone || '').replace(/\D/g, '').length >= 6;
    if ((status === 'resolved' || status === 'closed') && hasPhone && !currentTicket.wa_sent_at) {
      const logs = await supabaseRequest(`/ticket_logs?select=id,action&ticket_id=eq.${ticketId}`).catch(() => []);
      const hasWaLog = Array.isArray(logs) && logs.some(l => String(l.action || '').toUpperCase().includes('KIRIM WA'));
      if (!hasWaLog) {
        return jsonResponse({
          error: 'Wajib kirim WhatsApp ke pelapor terlebih dahulu sebelum mengubah status menjadi Selesai.',
          code: 'WA_REQUIRED'
        }, 400);
      }
    }

    const nowIso = new Date().toISOString();
    const patchData = {
      status,
      updated_at: nowIso
    };

    // SLA Pause calculation when entering/leaving 'pending'
    let effectiveTargetResolve = currentTicket.target_resolve_time;
    if (status === 'pending' && currentTicket.status !== 'pending') {
      patchData.pending_started_at = nowIso;
    } else if (status !== 'pending' && currentTicket.status === 'pending' && currentTicket.pending_started_at) {
      const pauseMs = Math.max(0, Date.now() - new Date(currentTicket.pending_started_at).getTime());
      const pausedDelta = Math.round(pauseMs / 60000);
      patchData.pending_started_at = null;
      patchData.paused_minutes = (Number(currentTicket.paused_minutes) || 0) + pausedDelta;
      if (effectiveTargetResolve && pauseMs > 0) {
        effectiveTargetResolve = new Date(new Date(effectiveTargetResolve).getTime() + pauseMs).toISOString();
        patchData.target_resolve_time = effectiveTargetResolve;
      }
    }

    if (files.proof_photo) {
      patchData.proof_photo_url = await uploadCompressedImageToStorage(files.proof_photo, 'proofs');
    } else if (fields.proof_photo_url) {
      patchData.proof_photo_url = fields.proof_photo_url;
    }

    if (improvementSuggestion) {
      patchData.improvement_suggestion = improvementSuggestion;
    }

    if (status === 'assigned' || status === 'in_progress') {
      patchData.actual_response_time = currentTicket.actual_response_time || nowIso;
      if (notes) patchData.resolution_notes = notes;
    } else if (status === 'pending') {
      patchData.pending_reason = pendingReason || 'Menunggu kelengkapan / tindak lanjut';
      if (notes) patchData.resolution_notes = notes;
    } else if (status === 'resolved' || status === 'closed') {
      patchData.resolved_at = currentTicket.resolved_at || nowIso;
      patchData.actual_resolve_time = currentTicket.actual_resolve_time || nowIso;
      if (status === 'closed') patchData.closed_at = nowIso;
      if (notes) patchData.resolution_notes = notes;

      if (effectiveTargetResolve) {
        const deadline = new Date(effectiveTargetResolve).getTime();
        patchData.sla_status = Date.now() <= deadline ? 'on_track' : 'breached';
      } else {
        patchData.sla_status = 'on_track';
      }
    }

    const updated = await supabaseRequest(`/tickets?id=eq.${ticketId}&select=${TICKET_SUMMARY_COLS}`, {
      method: 'PATCH',
      headers: { Prefer: 'return=representation' },
      body: patchData
    });
    const updatedTicket = hydrateTicketTeam(Array.isArray(updated) ? updated[0] : updated);

    const isDraft = fields.is_draft === '1' || fields.is_draft === true;
    if (!isDraft) {
      const actionLabel = (fields.action_label || '').trim();
      await insertTicketLog(
        ticketId,
        userName,
        actionLabel || `STATUS DIUBAH: ${status.toUpperCase()}`,
        notes || pendingReason || `Status tiket diperbarui menjadi ${status}`
      );
    }

    return jsonResponse({ success: true, message: 'Status berhasil diperbarui', ticket: updatedTicket }, 200);
  }

  async function handleRateTicket(ticketId, options) {
    const { fields } = await parseRequestBody(options);
    const rating = parseInt(fields.rating, 10);
    const feedback = (fields.feedback || '').trim() || null;

    if (Number.isNaN(rating) || rating < 1 || rating > 5) {
      return jsonResponse({ error: 'Rating harus antara 1 sampai 5 bintang' }, 400);
    }

    const nowIso = new Date().toISOString();
    const updated = await supabaseRequest(`/tickets?id=eq.${ticketId}`, {
      method: 'PATCH',
      headers: { Prefer: 'return=representation' },
      body: {
        satisfaction_rating: rating,
        satisfaction_feedback: feedback,
        status: 'closed',
        closed_at: nowIso,
        updated_at: nowIso
      }
    });

    await insertTicketLog(
      ticketId,
      'Pelapor',
      'PENILAIAN KEPUASAN',
      `Memberikan rating ${rating} Bintang: "${feedback || 'Tanpa komentar'}"`
    );

    const updatedTicket = hydrateTicketTeam(Array.isArray(updated) ? updated[0] : updated);
    return jsonResponse({ success: true, message: 'Terima kasih atas penilaian kepuasan Anda', ticket: updatedTicket }, 200);
  }

  async function handleEditTicketMetadata(ticketId, options) {
    const { fields } = await parseRequestBody(options);
    const res = await callSupabaseRpc('etiket_manage_ticket', {
      p_token: getSessionToken(options),
      p_action: 'update',
      p_id: parseInt(ticketId, 10),
      p_payload: fields
    });
    if (!res || !res.ok) {
      return jsonResponse({ error: (res && res.error) || 'Gagal memperbarui tiket' }, 403);
    }
    return jsonResponse({ success: true, ticket: res.ticket }, 200);
  }

  async function handleDeleteTicket(ticketId, options) {
    const res = await callSupabaseRpc('etiket_manage_ticket', {
      p_token: getSessionToken(options),
      p_action: 'delete',
      p_id: parseInt(ticketId, 10),
      p_payload: {}
    });
    if (!res || !res.ok) {
      return jsonResponse({ error: (res && res.error) || 'Gagal menghapus tiket' }, 403);
    }
    return jsonResponse({ success: true, message: res.message || 'Tiket berhasil dihapus permanen' }, 200);
  }

  const DEFAULT_CLOUD_ORIGIN = 'https://etiket-rsud-labuha.etiket-itrsudlabuha.workers.dev';

  async function resolvePublicOrigin(queryString) {
    const params = new URLSearchParams(queryString || '');
    const customHost = (params.get('customHost') || '').trim();
    if (customHost) return sanitizeBaseUrl(customHost);

    try {
      const settings = await fetchSettingsMap();
      const configured = (settings.app_server_url || '').trim();
      if (configured && !configured.includes('trycloudflare.com') && !configured.includes('localhost')) {
        const currentIsHttps = global.location && global.location.protocol === 'https:';
        const configuredSanitized = sanitizeBaseUrl(configured);
        if (!currentIsHttps || configuredSanitized.startsWith('https://')) {
          return configuredSanitized;
        }
      }
    } catch (e) {
      // ignore
    }

    const origin = (global.location && global.location.origin) || '';
    if (!origin || origin === 'null' || (global.Capacitor && origin.includes('localhost'))) {
      return DEFAULT_CLOUD_ORIGIN;
    }
    return origin;
  }

  async function handleGetRooms() {
    const rooms = await supabaseRequest('/rooms?select=*&is_active=neq.0&order=name.asc');
    return jsonResponse(rooms || [], 200);
  }

  async function handleRoomQr(roomId, queryString) {
    const rows = await supabaseRequest(`/rooms?select=*&id=eq.${roomId}&limit=1`);
    if (!rows || rows.length === 0) {
      return jsonResponse({ error: 'Ruangan tidak ditemukan' }, 404);
    }
    const room = rows[0];
    const origin = await resolvePublicOrigin(queryString);
    const reportUrl = `${origin}/lapor.html?room=${encodeURIComponent(room.code)}&id=${room.id}`;
    const qrDataUrl = await generateQrDataUrl(reportUrl, 320);
    return jsonResponse({ room, reportUrl, qrDataUrl }, 200);
  }

  async function handleAllRoomQrs(queryString) {
    const [rooms, origin] = await Promise.all([
      supabaseRequest('/rooms?select=*&is_active=neq.0&order=name.asc'),
      resolvePublicOrigin(queryString)
    ]);

    const result = await Promise.all(
      (rooms || []).map(async room => {
        const reportUrl = `${origin}/lapor.html?room=${encodeURIComponent(room.code)}&id=${room.id}`;
        const qrDataUrl = await generateQrDataUrl(reportUrl, 280);
        return Object.assign({}, room, { reportUrl, qrDataUrl });
      })
    );
    return jsonResponse(result, 200);
  }

  async function handleSaveRoom(roomId, options) {
    const { fields } = await parseRequestBody(options);
    const res = await callSupabaseRpc('etiket_manage_room', {
      p_token: getSessionToken(options),
      p_action: 'save',
      p_id: roomId ? parseInt(roomId, 10) : null,
      p_payload: fields
    });
    if (!res || !res.ok) {
      return jsonResponse({ error: (res && res.error) || 'Gagal menyimpan ruangan' }, 400);
    }
    return jsonResponse({ success: true, room: res.room }, roomId ? 200 : 201);
  }

  async function handleDeleteRoom(roomId, options) {
    const res = await callSupabaseRpc('etiket_manage_room', {
      p_token: getSessionToken(options),
      p_action: 'delete',
      p_id: parseInt(roomId, 10),
      p_payload: {}
    });
    if (!res || !res.ok) {
      return jsonResponse({ error: (res && res.error) || 'Gagal menghapus ruangan' }, 403);
    }
    return jsonResponse({ success: true, message: res.message || 'Ruangan berhasil dihapus' }, 200);
  }

  async function handleGetCategories() {
    const categories = await supabaseRequest('/categories?select=*&is_active=neq.0&order=id.asc');
    return jsonResponse(categories || [], 200);
  }

  async function handleSaveCategory(catId, options) {
    const { fields } = await parseRequestBody(options);
    const res = await callSupabaseRpc('etiket_manage_category', {
      p_token: getSessionToken(options),
      p_action: 'save',
      p_id: catId ? parseInt(catId, 10) : null,
      p_payload: fields
    });
    if (!res || !res.ok) {
      return jsonResponse({ error: (res && res.error) || 'Gagal menyimpan kategori' }, 400);
    }
    return jsonResponse({ success: true, category: res.category }, catId ? 200 : 201);
  }

  async function handleDeleteCategory(catId, options) {
    const res = await callSupabaseRpc('etiket_manage_category', {
      p_token: getSessionToken(options),
      p_action: 'delete',
      p_id: parseInt(catId, 10),
      p_payload: {}
    });
    if (!res || !res.ok) {
      return jsonResponse({ error: (res && res.error) || 'Gagal menghapus kategori' }, 403);
    }
    return jsonResponse({ success: true, message: res.message || 'Kategori dihapus' }, 200);
  }

  async function handleGetAssets(queryString) {
    const params = new URLSearchParams(queryString || '');
    const roomId = params.get('roomId');
    let path = '/assets?select=*&is_active=neq.0';
    if (roomId && /^\d+$/.test(roomId)) {
      path += `&room_id=eq.${roomId}`;
    }
    path += '&order=room_name.asc.nullslast,name.asc,id.desc';
    const rows = await supabaseRequest(path);
    return jsonResponse(rows || [], 200);
  }

  async function handleAssetQr(assetId, queryString) {
    const rows = await supabaseRequest(`/assets?select=*&id=eq.${assetId}&limit=1`);
    if (!rows || rows.length === 0) {
      return jsonResponse({ error: 'Aset tidak ditemukan' }, 404);
    }
    const asset = rows[0];
    const origin = await resolvePublicOrigin(queryString);
    const roomParam = asset.room_id ? `id=${asset.room_id}&` : '';
    const reportUrl = `${origin}/lapor.html?${roomParam}asset=${encodeURIComponent(asset.id)}`;
    const qrDataUrl = await generateQrDataUrl(reportUrl, 320);
    return jsonResponse({ asset, reportUrl, qrDataUrl }, 200);
  }

  async function handleSaveAsset(assetId, options) {
    const { fields } = await parseRequestBody(options);
    const res = await callSupabaseRpc('etiket_manage_asset', {
      p_token: getSessionToken(options),
      p_action: 'save',
      p_id: assetId ? parseInt(assetId, 10) : null,
      p_payload: fields
    });
    if (!res || !res.ok) {
      return jsonResponse({ error: (res && res.error) || 'Gagal menyimpan aset' }, 400);
    }
    return jsonResponse({ success: true, asset: res.asset }, assetId ? 200 : 201);
  }

  async function handleDeleteAsset(assetId, options) {
    const res = await callSupabaseRpc('etiket_manage_asset', {
      p_token: getSessionToken(options),
      p_action: 'delete',
      p_id: parseInt(assetId, 10),
      p_payload: {}
    });
    if (!res || !res.ok) {
      return jsonResponse({ error: (res && res.error) || 'Gagal menghapus aset' }, 403);
    }
    return jsonResponse({ success: true, message: res.message || 'Aset dihapus' }, 200);
  }

  async function handleGetUsers(withTicketCounts, options) {
    const rpc = await callSupabaseRpc('etiket_list_users', {
      p_token: getSessionToken(options),
      p_only_tech: Boolean(withTicketCounts)
    });
    if (!rpc || !rpc.ok) {
      return jsonResponse({ error: 'Sesi login tidak valid atau berakhir. Silakan login ulang.', code: 'SESSION_EXPIRED' }, 401);
    }
    const list = rpc.users || [];
    if (withTicketCounts) {
      const tickets = await supabaseRequestAllPages('/tickets?select=id,assigned_to,collaborators,status').catch(() => []);
      const counts = {};
      (tickets || []).forEach(t => {
        const uidSet = new Set();
        if (t.assigned_to) uidSet.add(Number(t.assigned_to));
        parseTicketCollaborators(t).forEach(c => uidSet.add(Number(c.id)));
        const isDone = t.status === 'resolved' || t.status === 'closed';
        uidSet.forEach(uid => {
          if (!counts[uid]) counts[uid] = { active: 0, resolved: 0 };
          if (isDone) counts[uid].resolved++;
          else counts[uid].active++;
        });
      });
      return jsonResponse(
        list.map(u => Object.assign({}, u, {
          active_tickets: (counts[u.id] && counts[u.id].active) || 0,
          resolved_tickets: (counts[u.id] && counts[u.id].resolved) || 0
        })),
        200
      );
    }
    return jsonResponse(list, 200);
  }

  async function handleSaveUser(userId, options) {
    const { fields } = await parseRequestBody(options);
    const rpc = await callSupabaseRpc('etiket_save_user', {
      p_token: getSessionToken(options),
      p_id: userId ? parseInt(userId, 10) : null,
      p_payload: fields
    });
    if (!rpc || !rpc.ok) {
      return jsonResponse({ error: (rpc && rpc.error) || 'Gagal menyimpan data pengguna' }, 403);
    }
    return jsonResponse({ success: true, user: rpc.user }, userId ? 200 : 201);
  }

  async function handleDeleteUser(userId, options) {
    const rpc = await callSupabaseRpc('etiket_delete_user', {
      p_token: getSessionToken(options),
      p_id: parseInt(userId, 10)
    });
    if (!rpc || !rpc.ok) {
      return jsonResponse({ error: (rpc && rpc.error) || 'Gagal menghapus akun pengguna' }, 403);
    }
    return jsonResponse({ success: true, message: rpc.message || 'Akun pengguna berhasil dihapus' }, 200);
  }

  async function handleReportsStats() {
    const rows = await supabaseRequestAllPages('/tickets?select=id,status,priority,sla_status,target_resolve_time,resolved_at');
    const list = rows || [];
    const total = list.length;
    const open = list.filter(r => r.status === 'open' || r.status === 'assigned').length;
    const inProgress = list.filter(r => r.status === 'in_progress' || r.status === 'pending').length;
    const resolvedRows = list.filter(r => r.status === 'resolved' || r.status === 'closed');
    const resolved = resolvedRows.length;

    let slaCompliance = 100;
    if (resolved > 0) {
      const onTrack = resolvedRows.filter(r => {
        if (r.sla_status === 'breached') return false;
        if (r.sla_status === 'on_track') return true;
        if (r.resolved_at && r.target_resolve_time) {
          return new Date(r.resolved_at).getTime() <= new Date(r.target_resolve_time).getTime();
        }
        return true;
      }).length;
      slaCompliance = Math.round((onTrack / resolved) * 100);
    }

    return jsonResponse({ total, open, inProgress, resolved, slaCompliance }, 200);
  }

  async function handleGetSettings(options) {
    const map = await fetchSettingsMap(options);
    return jsonResponse(map, 200);
  }

  async function handleSaveSettings(options) {
    const { fields } = await parseRequestBody(options);
    const keys = Object.keys(fields || {});
    if (keys.length === 1 && keys[0] === 'it_action_buttons') {
      const rpcBtn = await callSupabaseRpc('etiket_save_action_buttons', {
        p_token: getSessionToken(options),
        p_buttons: String(fields.it_action_buttons || '')
      });
      if (!rpcBtn || !rpcBtn.ok) {
        return jsonResponse({ error: (rpcBtn && rpcBtn.error) || 'Gagal menyimpan button aksi' }, 403);
      }
      return jsonResponse({ success: true, message: rpcBtn.message || 'Button aksi disimpan ke Supabase' }, 200);
    }

    const rpc = await callSupabaseRpc('etiket_save_settings', {
      p_token: getSessionToken(options),
      p_entries: fields
    });
    if (!rpc || !rpc.ok) {
      return jsonResponse({ error: (rpc && rpc.error) || 'Gagal menyimpan pengaturan' }, 403);
    }
    return jsonResponse({ success: true, message: rpc.message || 'Pengaturan disimpan ke Supabase' }, 200);
  }

  async function handleGetNotificationLogs() {
    const rows = await supabaseRequest('/notifications_log?select=*&order=created_at.desc&limit=100');
    return jsonResponse(rows || [], 200);
  }

  async function handleGetBackup(queryString, options) {
    const params = new URLSearchParams(queryString || '');
    const recordTimestamp = params.get('record') !== '0';
    const generatedAt = new Date().toISOString();
    const token = getSessionToken(options);

    const [
      tickets,
      ticketLogs,
      rooms,
      categories,
      assets,
      usersRpc,
      notificationsLog,
      systemSettings
    ] = await Promise.all([
      supabaseRequestAllPages('/tickets?select=*&order=id.asc'),
      supabaseRequestAllPages('/ticket_logs?select=*&order=id.asc'),
      supabaseRequest('/rooms?select=*&order=id.asc'),
      supabaseRequest('/categories?select=*&order=id.asc'),
      supabaseRequest('/assets?select=*&order=id.asc').catch(() => []),
      callSupabaseRpc('etiket_list_users', { p_token: token, p_only_tech: false }).catch(() => ({ users: [] })),
      supabaseRequest('/notifications_log?select=*&order=id.desc&limit=1000'),
      supabaseRequest('/system_settings?select=*&order=key.asc')
    ]);

    if (recordTimestamp && token) {
      await callSupabaseRpc('etiket_record_backup_at', { p_token: token, p_iso: generatedAt }).catch(() => {});
    }

    const safeTickets = Array.isArray(tickets) ? tickets : [];
    const safeLogs = Array.isArray(ticketLogs) ? ticketLogs : [];
    const safeRooms = Array.isArray(rooms) ? rooms : [];
    const safeCategories = Array.isArray(categories) ? categories : [];
    const safeAssets = Array.isArray(assets) ? assets : [];
    const safeUsers = Array.isArray(usersRpc?.users) ? usersRpc.users : [];
    const safeNotifLogs = Array.isArray(notificationsLog) ? notificationsLog : [];
    const safeSettings = Array.isArray(systemSettings) ? systemSettings : [];

    return jsonResponse({
      backupVersion: '4.7',
      appName: 'SIM-ETIKET IT RSUD LABUHA',
      source: 'cloud-supabase-download',
      generatedAt,
      storageEngine: 'Supabase PostgreSQL Cloud',
      counts: {
        tickets: safeTickets.length,
        ticket_logs: safeLogs.length,
        rooms: safeRooms.length,
        categories: safeCategories.length,
        assets: safeAssets.length,
        users: safeUsers.length,
        notifications_log: safeNotifLogs.length,
        system_settings: safeSettings.length
      },
      tables: {
        tickets: safeTickets,
        ticket_logs: safeLogs,
        rooms: safeRooms,
        categories: safeCategories,
        assets: safeAssets,
        users: safeUsers,
        notifications_log: safeNotifLogs,
        system_settings: safeSettings
      }
    }, 200);
  }

  async function handleRestoreBackup(options) {
    const { fields } = await parseRequestBody(options);
    const rpc = await callSupabaseRpc('etiket_restore_backup', {
      p_token: getSessionToken(options),
      p_bundle: fields
    });
    if (!rpc || !rpc.ok) {
      return jsonResponse({ error: (rpc && rpc.error) || 'Gagal memulihkan data backup' }, 403);
    }
    return jsonResponse({ ok: true, restored: rpc.restored || {} }, 200);
  }

  async function handleTestGateway(type, options) {
    const { fields } = await parseRequestBody(options);
    const token = getSessionToken(options);
    const host = (global.location && global.location.hostname) || '';

    // When deployed on Cloudflare Workers, dispatch real server-side relay
    if (host && !isLocalHostname(host)) {
      try {
        const res = await global._originalFetch('/api/gateway/test', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-session-token': token
          },
          body: JSON.stringify(Object.assign({ type, sessionToken: token }, fields))
        });
        if (res.ok) {
          const data = await res.json();
          return jsonResponse(data, 200);
        }
      } catch (e) {
        console.warn('[Gateway] Relay fallback:', e.message);
      }
    }

    const settings = await fetchSettingsMap(options).catch(() => ({}));

    if (type === 'telegram') {
      const chatId = (fields.chatId || settings.telegram_chat_id || '').trim();
      await insertNotificationLog({
        channel: 'telegram',
        recipient: chatId || '-',
        title: 'Uji Coba Telegram (Simulasi)',
        message: 'Token Telegram masih default/kosong atau diuji dari mode lokal static. Uji coba dicatat di log.',
        status: 'simulated'
      });
      return jsonResponse({
        status: 'simulated',
        message: 'Token Bot Telegram masih sampel/kosong, sehingga uji coba dicatat sebagai simulasi di Log Notifikasi.'
      }, 200);
    }

    if (type === 'wa') {
      const phone = (fields.phone || '').trim();
      const msg = 'Halo, ini pesan uji coba WhatsApp Gateway SIM-ETIKET RSUD Labuha.';
      await insertNotificationLog({
        channel: 'whatsapp',
        recipient: phone || '-',
        title: 'Uji Coba WhatsApp Gateway',
        message: msg,
        status: 'simulated'
      });
      return jsonResponse({
        status: 'simulated',
        message: 'Di mode Cloud Static, pengiriman otomatis gateway dicatat ke Log Notifikasi. Untuk kirim langsung gratis dari HP teknisi, gunakan tombol WA di detail tiket.'
      }, 200);
    }

    const email = (fields.email || '').trim();
    const msg = 'Uji coba notifikasi Email SMTP Helpdesk IT RSUD Labuha.';
    await insertNotificationLog({
      channel: 'email',
      recipient: email || '-',
      title: 'Uji Coba Email SMTP',
      message: msg,
      status: 'simulated'
    });
    return jsonResponse({
      status: 'simulated',
      message: 'Protokol SMTP memerlukan relay server lokal (atau isi Email Webhook / Resend API di Cloudflare Workers); uji coba dicatat sebagai simulasi di Log Notifikasi Supabase.'
    }, 200);
  }

  // -------------------- Router --------------------

  async function handleSupabaseApi(apiPath, options = {}) {
    const method = (options.method || 'GET').toUpperCase();
    const qIndex = apiPath.indexOf('?');
    const pathname = qIndex >= 0 ? apiPath.slice(0, qIndex) : apiPath;
    const queryString = qIndex >= 0 ? apiPath.slice(qIndex + 1) : '';

    try {
      // Auth
      if (method === 'POST' && pathname === '/api/auth/login') {
        return await handleAuthLogin(options);
      }
      if (method === 'POST' && pathname === '/api/auth/logout') {
        return await handleAuthLogout(options);
      }

      // Tickets
      if (method === 'GET' && pathname === '/api/tickets/latest-alert') {
        return await handleLatestAlert(queryString);
      }
      if (method === 'GET' && pathname === '/api/tickets') {
        return await handleGetTickets(queryString);
      }
      if (method === 'GET' && /^\/api\/tickets\/[^/]+$/.test(pathname)) {
        return await handleGetTicketDetail(pathname.split('/')[3]);
      }
      if (method === 'POST' && pathname === '/api/tickets') {
        return await handleCreateTicket(options);
      }
      if (method === 'PUT' && /^\/api\/tickets\/\d+$/.test(pathname)) {
        return await handleEditTicketMetadata(pathname.split('/')[3], options);
      }
      if (method === 'PATCH' && /^\/api\/tickets\/\d+\/assign$/.test(pathname)) {
        return await handleAssignTicket(pathname.split('/')[3], options);
      }
      if (method === 'DELETE' && /^\/api\/tickets\/\d+\/collaborators\/\d+$/.test(pathname)) {
        const parts = pathname.split('/');
        return await handleRemoveTicketCollaborator(parts[3], parts[5], options);
      }
      if (method === 'POST' && /^\/api\/tickets\/\d+\/wa-log$/.test(pathname)) {
        return await handleRecordTicketWaLog(pathname.split('/')[3], options);
      }
      if (method === 'PATCH' && /^\/api\/tickets\/\d+\/status$/.test(pathname)) {
        return await handleUpdateTicketStatus(pathname.split('/')[3], options);
      }
      if (method === 'POST' && /^\/api\/tickets\/\d+\/rate$/.test(pathname)) {
        return await handleRateTicket(pathname.split('/')[3], options);
      }
      if (method === 'DELETE' && /^\/api\/tickets\/\d+$/.test(pathname)) {
        return await handleDeleteTicket(pathname.split('/')[3], options);
      }

      // Rooms
      if (method === 'GET' && pathname === '/api/rooms/all/qrcodes') {
        return await handleAllRoomQrs(queryString);
      }
      if (method === 'GET' && /^\/api\/rooms\/\d+\/qr$/.test(pathname)) {
        return await handleRoomQr(pathname.split('/')[3], queryString);
      }
      if (method === 'GET' && pathname === '/api/rooms') {
        return await handleGetRooms();
      }
      if (method === 'POST' && pathname === '/api/rooms') {
        return await handleSaveRoom(null, options);
      }
      if (method === 'PUT' && /^\/api\/rooms\/\d+$/.test(pathname)) {
        return await handleSaveRoom(pathname.split('/')[3], options);
      }
      if (method === 'DELETE' && /^\/api\/rooms\/\d+$/.test(pathname)) {
        return await handleDeleteRoom(pathname.split('/')[3], options);
      }

      // Categories
      if (method === 'GET' && pathname === '/api/categories') {
        return await handleGetCategories();
      }
      if (method === 'POST' && pathname === '/api/categories') {
        return await handleSaveCategory(null, options);
      }
      if (method === 'PUT' && /^\/api\/categories\/\d+$/.test(pathname)) {
        return await handleSaveCategory(pathname.split('/')[3], options);
      }
      if (method === 'DELETE' && /^\/api\/categories\/\d+$/.test(pathname)) {
        return await handleDeleteCategory(pathname.split('/')[3], options);
      }

      // Assets
      if (method === 'GET' && pathname === '/api/assets') {
        return await handleGetAssets(queryString);
      }
      if (method === 'GET' && /^\/api\/assets\/\d+\/qr$/.test(pathname)) {
        return await handleAssetQr(pathname.split('/')[3], queryString);
      }
      if (method === 'POST' && pathname === '/api/assets') {
        return await handleSaveAsset(null, options);
      }
      if (method === 'PUT' && /^\/api\/assets\/\d+$/.test(pathname)) {
        return await handleSaveAsset(pathname.split('/')[3], options);
      }
      if (method === 'DELETE' && /^\/api\/assets\/\d+$/.test(pathname)) {
        return await handleDeleteAsset(pathname.split('/')[3], options);
      }

      // Users
      if (method === 'GET' && pathname === '/api/users/technicians') {
        return await handleGetUsers(true, options);
      }
      if (method === 'GET' && pathname === '/api/users') {
        return await handleGetUsers(false, options);
      }
      if (method === 'POST' && pathname === '/api/users') {
        return await handleSaveUser(null, options);
      }
      if (method === 'PUT' && /^\/api\/users\/\d+$/.test(pathname)) {
        return await handleSaveUser(pathname.split('/')[3], options);
      }
      if (method === 'DELETE' && /^\/api\/users\/\d+$/.test(pathname)) {
        return await handleDeleteUser(pathname.split('/')[3], options);
      }

      // Reports
      if (method === 'GET' && pathname === '/api/reports/stats') {
        return await handleReportsStats();
      }

      // Settings & Notification Logs
      if (method === 'GET' && pathname === '/api/settings/logs') {
        return await handleGetNotificationLogs();
      }
      if (method === 'GET' && pathname === '/api/settings/backup') {
        return await handleGetBackup(queryString, options);
      }
      if (method === 'POST' && pathname === '/api/settings/restore') {
        return await handleRestoreBackup(options);
      }
      if (method === 'GET' && pathname === '/api/settings') {
        return await handleGetSettings(options);
      }
      if (method === 'POST' && pathname === '/api/settings') {
        return await handleSaveSettings(options);
      }
      if (method === 'POST' && pathname === '/api/settings/test-wa') {
        return await handleTestGateway('wa', options);
      }
      if (method === 'POST' && pathname === '/api/settings/test-telegram') {
        return await handleTestGateway('telegram', options);
      }
      if (method === 'POST' && pathname === '/api/settings/test-email') {
        return await handleTestGateway('email', options);
      }

      return jsonResponse({ error: `Endpoint API tidak dikenali: ${method} ${pathname}` }, 404);
    } catch (err) {
      console.error('[SupabaseClient] API error:', method, pathname, err);
      return jsonResponse({ error: err.message || 'Gagal memproses permintaan ke Supabase' }, err.status || 500);
    }
  }

  function extractApiPath(url) {
    if (typeof url !== 'string') return null;
    if (url.startsWith('/api/')) return url;
    try {
      const parsed = new URL(url, global.location ? global.location.origin : 'https://localhost');
      if (global.location && parsed.origin === global.location.origin && parsed.pathname.startsWith('/api/')) {
        return parsed.pathname + parsed.search;
      }
    } catch (e) {
      // ignore invalid URL
    }
    return null;
  }

  let verifiedLocalExpress = false;

  async function smartFetch(url, options = {}) {
    const apiPath = extractApiPath(url);
    if (!apiPath) {
      return global._originalFetch(url, options);
    }

    // Try local Node.js backend first ONLY when actively running on a local/custom server
    const localBase = isUsableLocalBackend();
    if (localBase !== null) {
      const targetUrl = localBase ? localBase + apiPath : apiPath;
      try {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 2500);
        const res = await global._originalFetch(targetUrl, Object.assign({}, options, { signal: controller.signal }));
        clearTimeout(timeout);
        const contentType = res.headers.get('content-type') || '';
        if (res.ok && (contentType.includes('application/json') || apiPath.includes('/export-excel') || apiPath.includes('/print-html'))) {
          verifiedLocalExpress = true;
          return res;
        }
      } catch (err) {
        console.debug(`[SmartFetch] Local backend ${targetUrl} unreachable, using Supabase Cloud.`);
      }
    }

    return handleSupabaseApi(apiPath, options);
  }

  function buildRoomStickerPrintHtml(rooms, options = {}) {
    const items = Array.isArray(rooms) ? rooms : [];
    const singleMode = options.singleCentered !== undefined ? Boolean(options.singleCentered) : items.length === 1;
    const title = escapeHtml(options.title || (items.length === 1 ? `Stiker QR - ${items[0].name}` : 'Stiker QR Code Ruangan RSUD Labuha'));

    const cardsHtml = items.map((r) => {
      const buildingText = escapeHtml(r.building || 'Gedung RSUD Labuha');
      const floorText = r.floor ? ` &bull; ${escapeHtml(r.floor)}` : '';
      const safeName = escapeHtml(r.name || 'Unit RSUD');
      const safeCode = escapeHtml(r.code || '-');
      const safeUrl = escapeHtml(r.reportUrl || '');
      const qrSrc = escapeHtml(r.qrDataUrl || '');
      return `
        <div class="sticker-card ${singleMode ? 'single-card' : ''}">
          <div class="card-head">
            <span class="rs-title">RSUD LABUHA</span>
            <span class="dept-badge">IT HELPDESK</span>
          </div>
          <div class="building-pill">${buildingText}${floorText}</div>
          <div class="qr-wrap">
            <img src="${qrSrc}" alt="${safeCode}" />
          </div>
          <div class="unit-info">
            <div class="unit-name">${safeName}</div>
            <div class="unit-code">${safeCode}</div>
          </div>
          <div class="scan-banner">SCAN DENGAN HP UNTUK LAPOR</div>
          <div class="scan-url">${safeUrl}</div>
        </div>`;
    }).join('\n');

    return `<!DOCTYPE html>
<html lang="id">
<head>
<meta charset="UTF-8">
<title>${title}</title>
<style>
  @page { size: A4 portrait; margin: 10mm; }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { font-family: Arial, Helvetica, sans-serif; color: #0f172a; background: #fff; }
  .sheet { width: 100%; display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
  .sheet.single-sheet { display: flex; justify-content: center; align-items: flex-start; padding-top: 8mm; }
  .sticker-card {
    border: 2.2px solid #0f172a;
    border-radius: 14px;
    padding: 14px;
    text-align: center;
    background: #fff;
    break-inside: avoid;
    page-break-inside: avoid;
  }
  .sticker-card.single-card {
    width: 102mm;
    max-width: 100%;
    padding: 18px;
  }
  .card-head {
    display: flex;
    justify-content: space-between;
    align-items: center;
    padding-bottom: 8px;
    margin-bottom: 8px;
    border-bottom: 2px solid #0f172a;
  }
  .rs-title { font-size: 13px; font-weight: 900; letter-spacing: 0.6px; }
  .dept-badge { background: #0284c7; color: #fff; font-size: 9px; font-weight: 800; padding: 3px 8px; border-radius: 5px; letter-spacing: 0.4px; }
  .building-pill {
    display: inline-block;
    background: #e0f2fe;
    color: #0369a1;
    border: 1px solid #bae6fd;
    font-size: 10px;
    font-weight: 800;
    padding: 4px 10px;
    border-radius: 999px;
    margin-bottom: 8px;
    text-transform: uppercase;
  }
  .qr-wrap img { width: 175px; height: 175px; display: block; margin: 4px auto; }
  .single-card .qr-wrap img { width: 225px; height: 225px; }
  .unit-info { border-top: 1px solid #e2e8f0; margin-top: 8px; padding-top: 8px; }
  .unit-name { font-size: 15px; font-weight: 900; text-transform: uppercase; color: #0f172a; line-height: 1.25; }
  .single-card .unit-name { font-size: 18px; }
  .unit-code { font-size: 11px; font-weight: 700; font-family: monospace; color: #475569; margin-top: 3px; }
  .scan-banner {
    margin-top: 10px;
    background: #0f172a;
    color: #fff;
    font-size: 9.5px;
    font-weight: 800;
    padding: 6px 8px;
    border-radius: 7px;
    letter-spacing: 0.5px;
  }
  .scan-url { font-size: 8.5px; font-family: monospace; color: #64748b; margin-top: 5px; word-break: break-all; }
  @media print { body { -webkit-print-color-adjust: exact; print-color-adjust: exact; } }
</style>
</head>
<body>
  <div class="sheet ${singleMode ? 'single-sheet' : ''}">${cardsHtml}</div>
</body>
</html>`;
  }

  async function printRoomStickersHtml(rooms, docTitle) {
    const items = Array.isArray(rooms) ? rooms : [];
    if (items.length === 0) {
      throw new Error('Tidak ada stiker unit untuk dicetak');
    }
    const title = docTitle || (items.length === 1 ? `Stiker QR - ${items[0].name}` : 'Stiker QR Code Ruangan RSUD Labuha');
    const html = buildRoomStickerPrintHtml(items, { title, singleCentered: items.length === 1 });

    if (global.Capacitor && global.Capacitor.Plugins && global.Capacitor.Plugins.EtiketNative && typeof global.Capacitor.Plugins.EtiketNative.printHtml === 'function') {
      await global.Capacitor.Plugins.EtiketNative.printHtml({ title, html });
      return { native: true, html };
    }

    await new Promise((resolve) => {
      const iframe = document.createElement('iframe');
      iframe.setAttribute('aria-hidden', 'true');
      iframe.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden;';
      iframe.onload = () => {
        try {
          iframe.contentWindow.focus();
          iframe.contentWindow.print();
        } catch (err) {
          console.error('Iframe print error:', err);
        }
        setTimeout(() => {
          if (iframe.parentNode) iframe.parentNode.removeChild(iframe);
        }, 60000);
        resolve();
      };
      iframe.srcdoc = html;
      document.body.appendChild(iframe);
    });
    return { native: false, html };
  }

  async function downloadQrPng(dataUrl, filename) {
    if (!dataUrl) throw new Error('Gambar QR belum tersedia');
    const safeName = String(filename || 'QR-Unit-RSUD-Labuha.png').replace(/[^a-zA-Z0-9._-]+/g, '-');
    if (global.Capacitor && global.Capacitor.Plugins && global.Capacitor.Plugins.EtiketNative && typeof global.Capacitor.Plugins.EtiketNative.exportBase64File === 'function') {
      const base64 = String(dataUrl).includes(',') ? String(dataUrl).split(',')[1] : String(dataUrl);
      await global.Capacitor.Plugins.EtiketNative.exportBase64File({
        filename: safeName,
        mimeType: 'image/png',
        base64
      });
      return { native: true, filename: safeName };
    }
    const link = document.createElement('a');
    link.href = dataUrl;
    link.download = safeName;
    document.body.appendChild(link);
    link.click();
    link.remove();
    return { native: false, filename: safeName };
  }

  function formatDateTimeId(iso) {
    if (!iso) return '-';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '-';
    const dd = String(d.getDate()).padStart(2, '0');
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const yyyy = d.getFullYear();
    const hh = String(d.getHours()).padStart(2, '0');
    const min = String(d.getMinutes()).padStart(2, '0');
    return `${dd}/${mm}/${yyyy} ${hh}:${min}`;
  }

  function formatDurationDiff(startIso, endIso) {
    if (!startIso || !endIso) return null;
    const s = new Date(startIso).getTime();
    const e = new Date(endIso).getTime();
    if (Number.isNaN(s) || Number.isNaN(e) || e < s) return null;
    const diffSec = Math.floor((e - s) / 1000);
    if (diffSec < 60) return '< 1 mnt';
    const totalMin = Math.round(diffSec / 60);
    const days = Math.floor(totalMin / 1440);
    const hours = Math.floor((totalMin % 1440) / 60);
    const mins = totalMin % 60;
    const parts = [];
    if (days > 0) parts.push(`${days} hr`);
    if (hours > 0) parts.push(`${hours} jam`);
    if (mins > 0) parts.push(`${mins} mnt`);
    return parts.join(' ') || '< 1 mnt';
  }

  function formatWorkDurationId(ticket) {
    if (!ticket) return '-';
    const startAt = ticket.assigned_at || ticket.actual_response_time || ticket.created_at;
    const endAt = ticket.resolved_at || ticket.actual_resolve_time || ticket.closed_at;
    if (!endAt) {
      return (ticket.status === 'resolved' || ticket.status === 'closed') ? 'Selesai' : 'Dalam Proses';
    }
    return formatDurationDiff(startAt, endAt) || formatDurationDiff(ticket.created_at, endAt) || '-';
  }

  // Expose helpers and transparent fetch wrapper
  if (!global.lucide) {
    global.lucide = { createIcons: function () {} };
  }
  global.escapeHtml = escapeHtml;
  global.formatDateTimeId = formatDateTimeId;
  global.formatDurationDiff = formatDurationDiff;
  global.formatWorkDurationId = formatWorkDurationId;
  global.compressImageFile = compressImageFile;
  global.imageUrlToDataUrl = imageUrlToDataUrl;
  global.getEtiketSessionToken = getSessionToken;
  global.setEtiketSessionToken = setSessionToken;
  global.getTicketTeamMembers = parseTicketCollaborators;
  global.isUserInTicketTeam = isUserInTicketTeam;
  global.generateQrDataUrl = generateQrDataUrl;
  global.buildRoomStickerPrintHtml = buildRoomStickerPrintHtml;
  global.printRoomStickersHtml = printRoomStickersHtml;
  global.downloadQrPng = downloadQrPng;
  global.ensureScriptLoaded = ensureScriptLoaded;
  global.smartFetch = smartFetch;
  global.isLocalBackendHost = () => isUsableLocalBackend() !== null && verifiedLocalExpress;
  global.handleSupabaseApi = handleSupabaseApi;

  global.fetch = function (input, options) {
    if (typeof input === 'string' && extractApiPath(input)) {
      return smartFetch(input, options);
    }
    return global._originalFetch.apply(global, arguments);
  };
})(typeof window !== 'undefined' ? window : globalThis);
