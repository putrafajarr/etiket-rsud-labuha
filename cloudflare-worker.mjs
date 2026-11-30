const CLEAN_HTML_ROUTES = {
  '/': '/index.html',
  '/lapor': '/lapor.html',
  '/track': '/track.html',
  '/qrcodes': '/qrcodes.html'
};

const SUPABASE_REST_URL = 'https://kwjmzugilxbuqlrgangt.supabase.co/rest/v1';
const SUPABASE_ANON_KEY = 'sb_publishable_XafHR40fyOY_VKGKLn-paA_QDa_2xb6';

function jsonRes(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' }
  });
}

function normalizeWaPhone(raw) {
  let cleaned = String(raw || '').replace(/\D/g, '');
  if (!cleaned) return '';
  if (cleaned.startsWith('0')) cleaned = '62' + cleaned.slice(1);
  else if (cleaned.startsWith('8')) cleaned = '62' + cleaned;
  return cleaned;
}

async function sbRest(path, options = {}, serviceKey = null) {
  const key = serviceKey || SUPABASE_ANON_KEY;
  const headers = Object.assign(
    {
      apikey: key,
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json'
    },
    options.headers || {}
  );
  const res = await fetch(`${SUPABASE_REST_URL}${path}`, {
    method: options.method || 'GET',
    headers,
    body: options.body ? JSON.stringify(options.body) : undefined
  });
  const text = await res.text();
  try {
    return { ok: res.ok, status: res.status, data: JSON.parse(text) };
  } catch {
    return { ok: res.ok, status: res.status, data: text };
  }
}

async function logNotif(entry, serviceKey = null) {
  try {
    await sbRest('/notifications_log', {
      method: 'POST',
      body: {
        ticket_id: entry.ticket_id ? Number(entry.ticket_id) : null,
        channel: entry.channel || 'system',
        recipient: entry.recipient || '-',
        title: entry.title || '',
        message: entry.message || '',
        status: entry.status || 'simulated',
        error_message: entry.error_message || null
      }
    }, serviceKey);
  } catch {}
}

async function loadGatewayConfig(env, sessionToken) {
  let dbCfg = {};
  if (sessionToken) {
    const rpc = await sbRest('/rpc/etiket_get_gateway_secrets', {
      method: 'POST',
      body: { p_token: sessionToken }
    }, env?.SUPABASE_SERVICE_KEY || null);
    if (rpc.ok && rpc.data && rpc.data.ok && rpc.data.settings) {
      dbCfg = rpc.data.settings;
    }
  } else if (env && env.SUPABASE_SERVICE_KEY) {
    const rows = await sbRest('/system_settings?select=key,value', {}, env.SUPABASE_SERVICE_KEY);
    if (rows.ok && Array.isArray(rows.data)) {
      rows.data.forEach(r => { dbCfg[r.key] = r.value; });
    }
  } else {
    const pub = await sbRest('/rpc/etiket_get_settings', { method: 'POST', body: { p_token: null } });
    if (pub.ok && pub.data) dbCfg = pub.data;
  }

  return Object.assign({}, dbCfg, {
    telegram_bot_token: (env?.TELEGRAM_BOT_TOKEN || dbCfg.telegram_bot_token || '').trim(),
    telegram_chat_id: (env?.TELEGRAM_CHAT_ID || dbCfg.telegram_chat_id || '').trim(),
    wa_api_token: (env?.WA_API_TOKEN || dbCfg.wa_api_token || '').trim(),
    wa_api_url: (env?.WA_API_URL || dbCfg.wa_api_url || 'https://api.fonnte.com/send').trim(),
    email_webhook_url: (env?.EMAIL_WEBHOOK_URL || dbCfg.email_webhook_url || '').trim(),
    resend_api_key: (env?.RESEND_API_KEY || dbCfg.smtp_pass || '').trim()
  });
}

async function dispatchTelegram(cfg, text, chatIdOverride = null, ticketId = null, serviceKey = null) {
  const token = cfg.telegram_bot_token || '';
  const chatId = (chatIdOverride || cfg.telegram_chat_id || '').trim();
  if (!token || !chatId || token.includes('SAMPLE_')) {
    await logNotif({ channel: 'telegram', recipient: chatId || '-', title: 'Notifikasi Telegram', message: text, status: 'simulated' }, serviceKey);
    return { status: 'simulated', message: 'Token Bot Telegram belum diisi (atau simpan di Cloudflare Secret TELEGRAM_BOT_TOKEN); dicatat sebagai simulasi.' };
  }
  try {
    const r = await fetch(`https://api.telegram.org/bot${encodeURIComponent(token)}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text, parse_mode: 'HTML' })
    });
    const j = await r.json().catch(() => ({}));
    if (r.ok && j.ok) {
      await logNotif({ ticket_id: ticketId, channel: 'telegram', recipient: chatId, title: 'Telegram Terkirim', message: text, status: 'sent' }, serviceKey);
      return { status: 'sent', message: 'Pesan berhasil dikirim ke Telegram!' };
    }
    const err = j.description || `HTTP ${r.status}`;
    await logNotif({ ticket_id: ticketId, channel: 'telegram', recipient: chatId, title: 'Telegram Gagal', message: text, status: 'failed', error_message: err }, serviceKey);
    return { status: 'failed', message: `Telegram menolak permintaan: ${err}` };
  } catch (err) {
    await logNotif({ ticket_id: ticketId, channel: 'telegram', recipient: chatId, title: 'Telegram Error', message: text, status: 'failed', error_message: err.message }, serviceKey);
    return { status: 'failed', message: err.message };
  }
}

async function dispatchWhatsApp(cfg, phone, message, ticketId = null, serviceKey = null) {
  const token = cfg.wa_api_token || '';
  const apiUrl = cfg.wa_api_url || 'https://api.fonnte.com/send';
  const target = normalizeWaPhone(phone);
  if (!token || !target || token.includes('SAMPLE_')) {
    await logNotif({ ticket_id: ticketId, channel: 'whatsapp', recipient: target || '-', title: 'WhatsApp Gateway', message, status: 'simulated' }, serviceKey);
    return { status: 'simulated', message: 'API Token WhatsApp Gateway belum diisi (simpan di Pengaturan / Cloudflare Secret WA_API_TOKEN); dicatat di log.' };
  }
  try {
    const provider = String(cfg.wa_gateway_provider || 'fonnte').toLowerCase();
    let payload = { target, message };
    if (provider === 'wablas') payload = { phone: target, message };
    else if (provider === 'generic') payload = { phone: target, target, message, text: message };
    const r = await fetch(apiUrl, {
      method: 'POST',
      headers: { Authorization: token, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const txt = await r.text();
    let j = null;
    try { j = JSON.parse(txt); } catch {}
    const ok = r.ok && (!j || j.status !== false);
    if (ok) {
      await logNotif({ ticket_id: ticketId, channel: 'whatsapp', recipient: target, title: 'WhatsApp Gateway', message, status: 'sent' }, serviceKey);
      return { status: 'sent', message: 'Pesan WhatsApp Gateway berhasil dikirim!' };
    }
    const err = (j && (j.reason || j.message || j.error)) || txt.slice(0, 200) || `HTTP ${r.status}`;
    await logNotif({ ticket_id: ticketId, channel: 'whatsapp', recipient: target, title: 'WhatsApp Gateway Gagal', message, status: 'failed', error_message: err }, serviceKey);
    return { status: 'failed', message: `Gateway WA menolak: ${err}` };
  } catch (err) {
    await logNotif({ ticket_id: ticketId, channel: 'whatsapp', recipient: target, title: 'WhatsApp Gateway Error', message, status: 'failed', error_message: err.message }, serviceKey);
    return { status: 'failed', message: err.message };
  }
}

async function dispatchEmailRelay(cfg, toEmail, subject, html, text, ticketId = null, serviceKey = null) {
  const webhook = cfg.email_webhook_url || '';
  const resendKey = cfg.resend_api_key && cfg.resend_api_key.startsWith('re_') ? cfg.resend_api_key : '';
  if (!toEmail) return { status: 'skipped', message: 'Email tujuan kosong' };
  try {
    if (resendKey) {
      const r = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: `Bearer ${resendKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          from: cfg.smtp_user || 'Helpdesk IT RSUD Labuha <onboarding@resend.dev>',
          to: [toEmail],
          subject,
          html
        })
      });
      const j = await r.json().catch(() => ({}));
      if (r.ok) {
        await logNotif({ ticket_id: ticketId, channel: 'email', recipient: toEmail, title: subject, message: text, status: 'sent' }, serviceKey);
        return { status: 'sent', message: 'Email terkirim via Resend HTTP API!' };
      }
      const err = j.message || `HTTP ${r.status}`;
      await logNotif({ ticket_id: ticketId, channel: 'email', recipient: toEmail, title: subject, message: text, status: 'failed', error_message: err }, serviceKey);
      return { status: 'failed', message: err };
    }
    if (webhook) {
      const r = await fetch(webhook, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ to: toEmail, subject, html, text })
      });
      if (r.ok) {
        await logNotif({ ticket_id: ticketId, channel: 'email', recipient: toEmail, title: subject, message: text, status: 'sent' }, serviceKey);
        return { status: 'sent', message: 'Email dikirim melalui Email Webhook!' };
      }
      const err = `Webhook HTTP ${r.status}`;
      await logNotif({ ticket_id: ticketId, channel: 'email', recipient: toEmail, title: subject, message: text, status: 'failed', error_message: err }, serviceKey);
      return { status: 'failed', message: err };
    }
  } catch (err) {
    await logNotif({ ticket_id: ticketId, channel: 'email', recipient: toEmail, title: subject, message: text, status: 'failed', error_message: err.message }, serviceKey);
    return { status: 'failed', message: err.message };
  }
  await logNotif({ ticket_id: ticketId, channel: 'email', recipient: toEmail, title: subject, message: text, status: 'simulated' }, serviceKey);
  return { status: 'simulated', message: 'SMTP TCP butuh server Node lokal; di mode Cloudflare isi URL Email Webhook atau API Key Resend (re_...) untuk kirim email otomatis.' };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const normalizedPath = url.pathname.length > 1
      ? url.pathname.replace(/\/+$/, '')
      : url.pathname;

    if (request.method === 'POST' && normalizedPath === '/api/gateway/test') {
      const body = await request.json().catch(() => ({}));
      const sessionToken = request.headers.get('x-session-token') || body.sessionToken || '';
      if (!sessionToken) return jsonRes({ error: 'Sesi Koordinator diperlukan' }, 401);
      const cfg = await loadGatewayConfig(env, sessionToken);
      const type = String(body.type || '').toLowerCase();
      if (type === 'telegram') {
        const res = await dispatchTelegram(cfg, '🔔 <b>[TEST] SIM-ETIKET RSUD Labuha</b>\nKoneksi Bot Telegram aktif dari Cloudflare Worker!', body.chatId || null, null, env?.SUPABASE_SERVICE_KEY || null);
        return jsonRes(res, 200);
      }
      if (type === 'wa') {
        const res = await dispatchWhatsApp(cfg, body.phone || '', '🔔 *[TEST] SIM-ETIKET RSUD Labuha*\nKoneksi WhatsApp Gateway aktif!', null, env?.SUPABASE_SERVICE_KEY || null);
        return jsonRes(res, 200);
      }
      if (type === 'email') {
        const res = await dispatchEmailRelay(cfg, body.email || '', '[RSUD LABUHA] Tes Koneksi Email E-Tiket IT', '<p>Koneksi Email Webhook / Resend API SIM-ETIKET RSUD Labuha aktif.</p>', 'Tes koneksi email berhasil.', null, env?.SUPABASE_SERVICE_KEY || null);
        return jsonRes(res, 200);
      }
      return jsonRes({ error: 'Tipe gateway tidak dikenal' }, 400);
    }

    if (request.method === 'POST' && normalizedPath === '/api/gateway/notify-ticket') {
      const body = await request.json().catch(() => ({}));
      const sessionToken = request.headers.get('x-session-token') || body.sessionToken || '';
      const ticket = body.ticket || {};
      const event = String(body.event || 'created');
      const cfg = await loadGatewayConfig(env, sessionToken || null);
      const results = {};

      if (event === 'created' && ticket.ticket_no) {
        if (cfg.telegram_enabled !== '0') {
          const tgMsg = `🚨 <b>TIKET BARU: ${ticket.ticket_no}</b>\n🏥 <b>Ruangan:</b> ${ticket.room_name || '-'}\n👤 <b>Pelapor:</b> ${ticket.reporter_name || '-'} (${ticket.reporter_phone || '-'})\n⚡ <b>Prioritas:</b> ${String(ticket.priority || 'medium').toUpperCase()}\n📝 <b>Keluhan:</b> ${ticket.title || '-'}`;
          results.telegram = await dispatchTelegram(cfg, tgMsg, null, ticket.id, env?.SUPABASE_SERVICE_KEY || null);
        }
        if (cfg.wa_gateway_enabled !== '0' && ticket.reporter_phone) {
          const waMsg = `*RSUD LABUHA - TIKET IT DITERIMA*\nHalo *${ticket.reporter_name || 'Pelapor'}*, laporan Anda tercatat dengan nomor *${ticket.ticket_no}* (${ticket.room_name || '-'}). Tim IT akan segera menindaklanjuti.`;
          results.whatsapp = await dispatchWhatsApp(cfg, ticket.reporter_phone, waMsg, ticket.id, env?.SUPABASE_SERVICE_KEY || null);
        }
        if (cfg.email_enabled !== '0' && ticket.reporter_email) {
          results.email = await dispatchEmailRelay(
            cfg,
            ticket.reporter_email,
            `[RSUD LABUHA] Tiket Diterima - ${ticket.ticket_no}`,
            `<p>Halo <b>${ticket.reporter_name || ''}</b>, tiket <b>${ticket.ticket_no}</b> (${ticket.room_name || '-'}) telah diterima oleh Helpdesk IT RSUD Labuha.</p>`,
            `Tiket ${ticket.ticket_no} diterima.`,
            ticket.id,
            env?.SUPABASE_SERVICE_KEY || null
          );
        }
      }
      return jsonRes({ ok: true, results }, 200);
    }

    const targetPath = CLEAN_HTML_ROUTES[normalizedPath];
    if (targetPath && env && env.ASSETS) {
      const targetUrl = new URL(targetPath + url.search, url.origin);
      return env.ASSETS.fetch(new Request(targetUrl.toString(), request));
    }

    return new Response('Not Found', { status: 404 });
  }
};
