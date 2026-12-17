// SIM-ETIKET RSUD LABUHA - Core Application Controller
const APP_WEB_VERSION = '4.25';
let activeReportType = 'kendala';
let latestServerVersionInfo = null;
let updateCheckInFlight = false;

let socket = null;
let allTickets = [];
let allRooms = [];
let allCategories = [];
let allAssets = [];
let allTechnicians = [];
let filterOnlyOverdueSla = false;
let currentTab = 'tickets';
let viewMode = 'kanban';
let activeUser = {
  id: 1,
  username: 'superadmin',
  name: 'Super Administrator IT',
  role: 'koordinator'
};
let selectedTicketForModal = null;
let selectedTicketLogs = [];
let categoryChartInstance = null;
let roomChartInstance = null;
let filterTimeout = null;
let appSettings = {};

window._ticketPhotoCache = window._ticketPhotoCache || {};

function normalizeWaPhone(rawPhone) {
  let clean = String(rawPhone || '').replace(/\D/g, '');
  if (!clean) return '';
  if (clean.startsWith('0')) return '62' + clean.substring(1);
  if (clean.startsWith('8') && clean.length >= 8) return '62' + clean;
  return clean;
}

function getTicketTeam(ticket) {
  if (!ticket) return [];
  let list = [];
  if (Array.isArray(ticket.collaborators)) list = ticket.collaborators;
  else if (typeof ticket.collaborators === 'string' && ticket.collaborators.trim()) {
    try { const p = JSON.parse(ticket.collaborators); if (Array.isArray(p)) list = p; } catch { }
  }
  const seen = new Set();
  const out = [];
  list.forEach(item => {
    if (!item) return;
    const uid = Number(item.id || item.user_id || 0);
    if (!uid || seen.has(uid)) return;
    seen.add(uid);
    out.push({
      id: uid,
      name: String(item.name || 'Teknisi IT').trim(),
      role: item.role === 'lead' ? 'lead' : 'member',
      joined_at: item.joined_at || null
    });
  });
  if (ticket.assigned_to && !seen.has(Number(ticket.assigned_to))) {
    out.unshift({
      id: Number(ticket.assigned_to),
      name: String(ticket.assigned_to_name || 'Teknisi IT').split(',')[0].trim(),
      role: 'lead',
      joined_at: ticket.assigned_at || ticket.created_at || null
    });
  }
  if (out.length > 0 && !out.some(c => c.role === 'lead')) out[0].role = 'lead';
  return out;
}

function isUserInTicketTeam(ticket, user = activeUser) {
  if (!ticket || !user) return false;
  const uid = Number(user.id || 0);
  if (uid && Number(ticket.assigned_to || 0) === uid) return true;
  const team = getTicketTeam(ticket);
  if (uid && team.some(c => Number(c.id) === uid)) return true;
  const uname = String(user.name || '').trim();
  return Boolean(uname && String(ticket.assigned_to_name || '').split(',').map(s => s.trim()).includes(uname));
}

function isTicketLead(ticket, user = activeUser) {
  const uid = Number(user?.id || 0);
  if (!ticket || !uid) return false;
  return Number(ticket.assigned_to || 0) === uid;
}

function canManageTicketTeam(ticket, user = activeUser) {
  if (!ticket || !user || !ticket.assigned_to) return false;
  return isTicketLead(ticket, user) || isCoordinatorRole(user);
}

function getTicketTeamNamesDisplay(ticket) {
  const team = getTicketTeam(ticket);
  if (team.length > 0) {
    return team.map(c => c.name).filter(Boolean).join(', ');
  }
  if (ticket && ticket.assigned_to_name && String(ticket.assigned_to_name).trim()) {
    return String(ticket.assigned_to_name).trim();
  }
  return activeUser ? activeUser.name : 'Tim IT RSUD Labuha';
}

function buildTicketTeamUiMeta(ticket) {
  const team = getTicketTeam(ticket);
  const isMe = isUserInTicketTeam(ticket, activeUser);
  const hasTeam = Boolean(ticket && (ticket.assigned_to || team.length > 0));
  if (!hasTeam) {
    return {
      team: [],
      isMe: false,
      tableBadge: '<span class="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-bold bg-rose-50 text-rose-700 border border-rose-200 whitespace-nowrap">⏳ Belum Ditugaskan</span>',
      cardBadge: '<span class="text-rose-500 font-bold text-[10px]">⏳ Belum ada</span>'
    };
  }
  const namesStr = esc(ticket.assigned_to_name || team.map(c => c.name).join(', ') || 'Teknisi IT');
  const lead = team[0] || { name: ticket.assigned_to_name || 'Teknisi' };
  const leadFirst = esc(String(lead.name || 'Teknisi').split(' ')[0]);

  if (team.length > 1) {
    if (isMe) {
      return {
        team,
        isMe: true,
        tableBadge: `<span class="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-bold bg-emerald-50 text-emerald-800 border border-emerald-300 whitespace-nowrap" title="${namesStr}">🤝 Anda + ${team.length - 1} rekan</span>`,
        cardBadge: `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-300" title="${namesStr}">🤝 Anda + ${team.length - 1}</span>`
      };
    }
    return {
      team,
      isMe: false,
      tableBadge: `<span class="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-bold bg-sky-50 text-sky-900 border border-sky-300 whitespace-nowrap" title="${namesStr}">🤝 Tim (${team.length}): ${leadFirst} +${team.length - 1}</span>`,
      cardBadge: `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-sky-100 text-sky-900 border border-sky-300" title="${namesStr}">🤝 Tim ${leadFirst} +${team.length - 1}</span>`
    };
  }

  if (isMe) {
    return {
      team,
      isMe: true,
      tableBadge: `<span class="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-bold bg-emerald-50 text-emerald-800 border border-emerald-300 whitespace-nowrap">👤 ${namesStr} (Anda)</span>`,
      cardBadge: '<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-300">👤 Anda</span>'
    };
  }
  return {
    team,
    isMe: false,
    tableBadge: `<span class="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-bold bg-amber-50 text-amber-900 border border-amber-300 whitespace-nowrap">🔒 ${namesStr}</span>`,
    cardBadge: `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-900 border border-amber-300">🔒 ${leadFirst}</span>`
  };
}

function cacheTicketPhotos(ticket) {
  if (!ticket || !ticket.id) return ticket;
  const tid = Number(ticket.id);
  const existing = window._ticketPhotoCache[tid] || {};
  const photo_url = ticket.photo_url || existing.photo_url || null;
  const proof_photo_url = ticket.proof_photo_url || existing.proof_photo_url || null;
  if (photo_url || proof_photo_url) {
    window._ticketPhotoCache[tid] = { photo_url, proof_photo_url };
  }
  if (photo_url) {
    ticket.photo_url = photo_url;
    ticket.has_photo = true;
  }
  if (proof_photo_url) {
    ticket.proof_photo_url = proof_photo_url;
    ticket.has_proof = true;
  }
  return ticket;
}

function applyCachedPhotosToTicket(ticket) {
  if (!ticket || !ticket.id) return ticket;
  const cached = window._ticketPhotoCache[Number(ticket.id)];
  if (cached) {
    if (!ticket.photo_url && cached.photo_url) {
      ticket.photo_url = cached.photo_url;
      ticket.has_photo = true;
    }
    if (!ticket.proof_photo_url && cached.proof_photo_url) {
      ticket.proof_photo_url = cached.proof_photo_url;
      ticket.has_proof = true;
    }
  }
  return ticket;
}

function applyCachedPhotosToList(rows) {
  return (rows || []).map(row => {
    cacheTicketPhotos(row);
    return applyCachedPhotosToTicket(row);
  });
}

async function fetchTicketPhotosOnDemand(ticketIds) {
  const uniqueIds = Array.from(new Set((ticketIds || []).map(Number).filter(id => Number.isInteger(id) && id > 0)));
  if (uniqueIds.length === 0) return;

  for (let i = 0; i < uniqueIds.length; i += 15) {
    const batch = uniqueIds.slice(i, i + 15);
    const res = await fetch(`/api/tickets?photosOnly=1&ids=${encodeURIComponent(batch.join(','))}`);
    if (!res || !res.ok) continue;
    const rows = await res.json();
    if (!Array.isArray(rows)) continue;
    rows.forEach(p => {
      cacheTicketPhotos(p);
      const match = (allTickets || []).find(item => Number(item.id) === Number(p.id));
      if (match) applyCachedPhotosToTicket(match);
      if (selectedTicketForModal && Number(selectedTicketForModal.id) === Number(p.id)) {
        applyCachedPhotosToTicket(selectedTicketForModal);
      }
    });
  }
}

async function ensureTicketPhotosForExport(tickets) {
  const list = Array.isArray(tickets) ? tickets : [];
  const missingIds = [];
  list.forEach(t => {
    applyCachedPhotosToTicket(t);
    const needsPhoto = (t.has_photo && !t.photo_url) || (t.has_proof && !t.proof_photo_url);
    if (needsPhoto) missingIds.push(Number(t.id));
  });
  if (missingIds.length > 0) {
    await fetchTicketPhotosOnDemand(missingIds);
    list.forEach(t => applyCachedPhotosToTicket(t));
  }
}

document.addEventListener('DOMContentLoaded', async () => {
  initMobileNativeBridge();
  updateUiVersionBadges();
  const authed = await checkAuthSession();
  const bootTasks = [
    loadRoomsMaster(),
    loadCategoriesMaster(),
    loadAssetsMaster(),
    loadTickets(),
    loadStats(),
    loadAppSettings()
  ];
  if (authed) bootTasks.unshift(loadTechnicians());
  await Promise.all(bootTasks);
  initSocket();
  startAutoSync();
  startInAppUpdateWatcher();
  lucide.createIcons();

  // Keep internal page links inside Capacitor APK WebView so they never open external broken localhost tabs
  if (window.Capacitor) {
    document.addEventListener('click', (ev) => {
      const anchor = ev.target && ev.target.closest ? ev.target.closest('a[href]') : null;
      if (!anchor) return;
      const href = anchor.getAttribute('href') || '';
      if (href.startsWith('/') && !href.endsWith('.apk') && anchor.target === '_blank') {
        ev.preventDefault();
        window.location.href = href;
      }
    });
  }

  // Unlock AudioContext and request notification permission on first user click
  document.addEventListener('click', () => {
    if (window.soundAlert) window.soundAlert.init();
    if (window.Capacitor?.Plugins?.EtiketNative) {
      window.Capacitor.Plugins.EtiketNative.requestPermission().then(refreshMobileNotifBadge).catch(() => { });
    } else if ('Notification' in window && Notification.permission === 'default') {
      Notification.requestPermission().then(refreshMobileNotifBadge).catch(() => { });
    }
  }, { once: true });
});

function isNewerWebVersion(remoteVer, localVer) {
  const a = String(remoteVer || '').split('.').map(n => parseInt(n, 10) || 0);
  const b = String(localVer || '').split('.').map(n => parseInt(n, 10) || 0);
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const va = a[i] || 0;
    const vb = b[i] || 0;
    if (va > vb) return true;
    if (va < vb) return false;
  }
  return false;
}

function showInAppUpdateBanner(info) {
  const banner = document.getElementById('appUpdateBanner');
  const txt = document.getElementById('appUpdateBannerText');
  const notes = document.getElementById('appUpdateBannerNotes');
  if (!banner) return;
  if (txt) txt.textContent = `Pembaruan Aplikasi Tersedia (v${info.version})`;
  if (notes) notes.textContent = info.notes || 'Klik Update Sekarang untuk menerapkan versi terbaru tanpa install APK.';
  banner.classList.remove('hidden');
}

async function applyInAppWebUpdate(targetVersion) {
  const ver = targetVersion || latestServerVersionInfo?.version || String(Date.now());
  try {
    Swal.fire({
      title: 'Memperbarui Aplikasi...',
      text: `Mengunduh pembaruan sistem (v${ver}) langsung di dalam aplikasi.`,
      allowOutsideClick: false,
      didOpen: () => Swal.showLoading()
    });
  } catch (e) { }

  try {
    sessionStorage.removeItem('dismissed_web_ver');
  } catch (e) { }

  try {
    if ('caches' in window) {
      const keys = await caches.keys();
      await Promise.all(keys.map(k => caches.delete(k)));
    }
    if ('serviceWorker' in navigator) {
      const regs = await navigator.serviceWorker.getRegistrations();
      await Promise.all(regs.map(r => r.update().catch(() => { })));
    }
  } catch (e) {
    console.warn('Cache cleanup on OTA update:', e);
  }

  const basePath = (window.location.pathname && window.location.pathname !== '/') ? window.location.pathname : '/index.html';
  window.location.replace(`${basePath}?app_v=${encodeURIComponent(ver)}&t=${Date.now()}`);
}

let apkMandatoryPromptedThisRun = false;

function isRunningInsideApk() {
  const cap = window.Capacitor;
  if (!cap) return false;
  if (typeof cap.isNativePlatform === 'function' && cap.isNativePlatform()) return true;
  return Boolean(cap.Plugins && cap.Plugins.EtiketNative);
}

async function getCurrentApkState() {
  if (!isRunningInsideApk()) return { isApk: false };
  const plugin = window.Capacitor?.Plugins?.EtiketNative;
  if (plugin && typeof plugin.getAppInfo === 'function') {
    try {
      const info = await plugin.getAppInfo();
      return {
        isApk: true,
        versionCode: Number(info?.versionCode || 0),
        versionName: String(info?.versionName || ''),
        hasWhatsAppPhotoShare: Boolean(info?.hasWhatsAppPhotoShare || typeof plugin.shareToWhatsApp === 'function')
      };
    } catch (err) {
      console.warn('getAppInfo failed:', err);
    }
  }
  const hasShare = Boolean(plugin && typeof plugin.shareToWhatsApp === 'function');
  return {
    isApk: true,
    versionCode: hasShare ? 6 : 5,
    versionName: hasShare ? '1.5' : '1.4',
    hasWhatsAppPhotoShare: hasShare
  };
}

function needsMandatoryApkUpdate(apkState, remoteInfo) {
  if (!apkState || !apkState.isApk || !remoteInfo) return false;
  if (!remoteInfo.forceApkUpdate) return false;
  const targetCode = Number(remoteInfo.apkVersionCode || 0);
  if (targetCode > 0 && apkState.versionCode > 0 && apkState.versionCode < targetCode) {
    return true;
  }
  if (remoteInfo.minApkVersion && isNewerWebVersion(remoteInfo.minApkVersion, apkState.versionName || '1.0')) {
    return true;
  }
  if (!apkState.hasWhatsAppPhotoShare) {
    return true;
  }
  return false;
}

function showApkMandatoryBanner(info) {
  const banner = document.getElementById('apkForceUpdateBanner');
  const txt = document.getElementById('apkForceBannerText');
  const notes = document.getElementById('apkForceBannerNotes');
  if (!banner) return;
  if (txt) {
    txt.textContent = `Pembaruan Wajib APK v${info.apkVersion || info.minApkVersion || '1.6'} Tersedia!`;
  }
  if (notes) {
    notes.textContent = info.apkNotes || info.notes || 'Wajib update APK di masing-masing HP tanpa hapus aplikasi lama.';
  }
  banner.classList.remove('hidden');
}

function hideApkMandatoryBanner() {
  const banner = document.getElementById('apkForceUpdateBanner');
  if (banner) banner.classList.add('hidden');
}

async function triggerApkUpdateDownload(useFallback = false) {
  const info = latestServerVersionInfo || {};
  const primaryUrl = info.apkUrl || 'https://raw.githubusercontent.com/putrafajarr/etiket-rsud-labuha/main/public/downloads/ETIKET-RSUD-LABUHA.apk';
  const rawFallback = info.apkFallbackUrl || '/downloads/ETIKET-RSUD-LABUHA.apk';
  const chosenUrl = useFallback ? rawFallback : primaryUrl;
  const absUrl = /^https?:\/\//i.test(chosenUrl)
    ? chosenUrl
    : new URL(chosenUrl, window.location.origin).href;

  const plugin = window.Capacitor?.Plugins?.EtiketNative;
  if (plugin && typeof plugin.openApkUpdateUrl === 'function') {
    try {
      await plugin.openApkUpdateUrl({ url: absUrl });
      return true;
    } catch (err) {
      console.warn('openApkUpdateUrl fallback:', err);
    }
  }

  const a = document.createElement('a');
  a.href = absUrl;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  return true;
}

async function promptMandatoryApkUpdate(info, apkState) {
  const targetVer = esc(info.apkVersion || info.minApkVersion || '1.6');
  const currentVer = esc(apkState?.versionName || '1.4');
  const noteText = esc(info.apkNotes || info.notes || 'Pembaruan ini menambahkan kirim foto bukti + keterangan lengkap + nomor WA otomatis dalam 1 klik.');

  const ans = await Swal.fire({
    icon: 'warning',
    title: `📲 Wajib Update APK ke v${targetVer}`,
    html: `
      <div class="text-left text-xs space-y-2.5">
        <div class="p-2.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-900">
          APK yang terpasang di HP Anda masih <b>v${currentVer}</b>. Tersedia pembaruan wajib <b>APK v${targetVer}</b>.
        </div>
        <p class="text-slate-700 leading-relaxed">${noteText}</p>
        <p class="text-emerald-700 font-semibold leading-relaxed">
          ✓ Tidak perlu hapus aplikasi lama — cukup tekan tombol <b>Update Sekarang</b>, tunggu unduhan selesai, lalu ketuk <b>Update / Instal</b> agar langsung menimpa versi lama (login &amp; data aman).
        </p>
      </div>
    `,
    allowOutsideClick: false,
    allowEscapeKey: false,
    showCancelButton: false,
    showDenyButton: true,
    confirmButtonText: `⬇️ Update APK ke v${targetVer}`,
    denyButtonText: '🔗 Link Alternatif',
    confirmButtonColor: '#e11d48',
    denyButtonColor: '#475569'
  });

  if (ans.isConfirmed) {
    await triggerApkUpdateDownload(false);
  } else if (ans.isDenied) {
    await triggerApkUpdateDownload(true);
  }
}

function updateUiVersionBadges(apkState = null) {
  const verLabel = apkState && apkState.isApk
    ? `Web v${APP_WEB_VERSION} • APK v${apkState.versionName || '1.9'}`
    : `Web v${APP_WEB_VERSION}`;
  ['appVersionBadgeDrawer', 'appVersionBadgeSidebar'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.textContent = verLabel;
  });
}

async function checkForWebAppUpdate(manual = false) {
  if (updateCheckInFlight) return;
  updateCheckInFlight = true;
  try {
    const isOfflineApkHost = isRunningInsideApk()
      && window.location?.protocol === 'https:'
      && window.location?.hostname === 'localhost';
    let res = null;
    if (isOfflineApkHost) {
      res = await fetch(`https://etiket-rsud-labuha.etiket-itrsudlabuha.workers.dev/version.json?t=${Date.now()}`, { cache: 'no-store' })
        .catch(() => null);
    }
    if (!res || !res.ok) {
      res = await fetch(`/version.json?t=${Date.now()}`, { cache: 'no-store' });
    }
    if (!res.ok) throw new Error('Gagal memeriksa pembaruan server');
    const info = await res.json();
    if (!info || !info.version) return;

    latestServerVersionInfo = info;
    const apkState = await getCurrentApkState();
    updateUiVersionBadges(apkState);
    const ticketModalOpen = !document.getElementById('ticketModal')?.classList.contains('hidden');
    const loginOverlayOpen = !document.getElementById('loginOverlay')?.classList.contains('hidden');
    const swalVisible = typeof Swal !== 'undefined' && Swal.isVisible();

    if (needsMandatoryApkUpdate(apkState, info)) {
      showApkMandatoryBanner(info);
      if (manual || (!apkMandatoryPromptedThisRun && !ticketModalOpen && !swalVisible)) {
        apkMandatoryPromptedThisRun = true;
        await promptMandatoryApkUpdate(info, apkState);
      }
      return;
    } else {
      hideApkMandatoryBanner();
    }

    if (isNewerWebVersion(info.version, APP_WEB_VERSION)) {
      showInAppUpdateBanner(info);

      let dismissed = '';
      try { dismissed = sessionStorage.getItem('dismissed_web_ver') || ''; } catch (e) { }
      const hasBlockingDialog = swalVisible || ticketModalOpen || loginOverlayOpen;

      if (manual || (dismissed !== info.version && !hasBlockingDialog)) {
        const ans = await Swal.fire({
          icon: 'info',
          title: `🚀 Pembaruan Tersedia (v${info.version})`,
          html: `
            <div class="text-left text-xs space-y-2">
              <p class="text-slate-700 leading-relaxed">${esc(info.notes || 'Versi baru aplikasi SIM-ETIKET telah siap.')}</p>
              <p class="text-emerald-700 font-semibold">✓ Pembaruan langsung di dalam aplikasi (tanpa download &amp; install ulang APK).</p>
            </div>
          `,
          showCancelButton: true,
          confirmButtonText: '🔄 Update Sekarang',
          cancelButtonText: 'Nanti',
          confirmButtonColor: '#0284c7'
        });
        if (ans.isConfirmed) {
          await applyInAppWebUpdate(info.version);
        } else {
          try { sessionStorage.setItem('dismissed_web_ver', info.version); } catch (e) { }
        }
      }
    } else if (manual) {
      Swal.fire({
        icon: 'success',
        title: 'Aplikasi Sudah Versi Terbaru',
        text: apkState.isApk
          ? `Anda sedang menggunakan APK v${apkState.versionName || '1.7'} & Web v${APP_WEB_VERSION} (versi terbaru).`
          : `Anda sedang menggunakan SIM-ETIKET versi terbaru (v${APP_WEB_VERSION}).`,
        timer: 2400,
        showConfirmButton: false
      });
    }
  } catch (err) {
    if (manual) {
      Swal.fire('Info Pembaruan', err.message || 'Tidak dapat menghubungi server pembaruan saat ini.', 'info');
    }
  } finally {
    updateCheckInFlight = false;
  }
}

function startInAppUpdateWatcher() {
  setTimeout(() => checkForWebAppUpdate(false), 1800);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      checkForWebAppUpdate(false);
    }
  });
  try {
    if (window.Capacitor?.Plugins?.App?.addListener) {
      window.Capacitor.Plugins.App.addListener('appStateChange', (state) => {
        if (state && state.isActive) checkForWebAppUpdate(false);
      });
    }
  } catch (e) { }
  setInterval(() => checkForWebAppUpdate(false), 90000);
}

async function initMobileNativeBridge() {
  try {
    const cap = window.Capacitor;
    if (!cap) {
      refreshMobileNotifBadge();
      return;
    }

    if (cap.Plugins && cap.Plugins.EtiketNative) {
      await cap.Plugins.EtiketNative.configure({
        monitorEnabled: true
      });
      await cap.Plugins.EtiketNative.requestPermission();
    } else if (cap.Plugins && cap.Plugins.LocalNotifications) {
      await cap.Plugins.LocalNotifications.requestPermissions();
      await cap.Plugins.LocalNotifications.createChannel({
        id: 'etiket_urgent_alerts_v2',
        name: 'Tiket Masuk & Peringatan Darurat IT',
        description: 'Notifikasi banner beranda HP saat ada laporan kendala baru',
        importance: 5,
        visibility: 1,
        vibration: true
      });
    }
  } catch (e) {
    console.warn('Mobile native bridge init warning:', e);
  } finally {
    refreshMobileNotifBadge();
  }
}

async function refreshMobileNotifBadge() {
  const badge = document.getElementById('mobileNotifStatusBadge');
  if (!badge) return;

  try {
    const cap = window.Capacitor;
    if (cap && cap.Plugins && cap.Plugins.EtiketNative) {
      const st = await cap.Plugins.EtiketNative.checkStatus();
      if (st.notificationsEnabled && st.permissionGranted) {
        badge.textContent = '✓ Aktif (Beranda & Latar Belakang)';
        badge.className = 'px-2.5 py-1 bg-emerald-100 text-emerald-800 text-[10px] font-bold rounded-full shrink-0';
      } else {
        badge.textContent = '⚠ Izin Notifikasi Dimatikan';
        badge.className = 'px-2.5 py-1 bg-rose-100 text-rose-700 text-[10px] font-bold rounded-full shrink-0';
      }
      return;
    }
  } catch (e) { }

  if (!window.isSecureContext) {
    badge.textContent = 'ℹ Browser HTTP (Gunakan APK)';
    badge.className = 'px-2.5 py-1 bg-amber-100 text-amber-800 text-[10px] font-bold rounded-full shrink-0';
  } else if ('Notification' in window && Notification.permission === 'granted') {
    badge.textContent = '✓ Aktif di Browser';
    badge.className = 'px-2.5 py-1 bg-emerald-100 text-emerald-800 text-[10px] font-bold rounded-full shrink-0';
  } else {
    badge.textContent = '⚠ Belum Diizinkan';
    badge.className = 'px-2.5 py-1 bg-slate-200 text-slate-700 text-[10px] font-bold rounded-full shrink-0';
  }
  refreshBatteryOptimizationBadge();
}

async function refreshBatteryOptimizationBadge() {
  const badge = document.getElementById('batteryOptBadge');
  if (!badge) return;
  try {
    const plugin = window.Capacitor?.Plugins?.EtiketNative;
    if (plugin && typeof plugin.isBatteryOptimizationIgnored === 'function') {
      const st = await plugin.isBatteryOptimizationIgnored();
      badge.classList.remove('hidden');
      if (st && st.ignored) {
        badge.textContent = '✓ Baterai Tanpa Batas';
        badge.className = 'px-2.5 py-1.5 rounded-xl text-[11px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-200';
      } else {
        badge.textContent = '⚠ Masih Dibatasi OS';
        badge.className = 'px-2.5 py-1.5 rounded-xl text-[11px] font-bold bg-amber-100 text-amber-800 border border-amber-200';
      }
      return;
    }
  } catch (e) { }
  badge.classList.add('hidden');
}

async function requestBatteryOptimizationWhitelist() {
  const plugin = window.Capacitor?.Plugins?.EtiketNative;
  if (!plugin || typeof plugin.requestIgnoreBatteryOptimization !== 'function') {
    Swal.fire('Info APK Android', 'Fitur Mode Baterai Tanpa Batas tersedia pada aplikasi Android APK v1.7.', 'info');
    return;
  }
  try {
    await plugin.requestIgnoreBatteryOptimization();
    setTimeout(refreshBatteryOptimizationBadge, 1500);
  } catch (err) {
    Swal.fire('Gagal Membuka Pengaturan', err.message || 'Tidak dapat membuka izin baterai', 'warning');
  }
}

let deferredPrompt = null;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredPrompt = e;
});

function installApp() {
  if (deferredPrompt) {
    deferredPrompt.prompt();
    deferredPrompt.userChoice.then(() => { deferredPrompt = null; });
  } else {
    Swal.fire({
      title: '📲 Cara Pasang di HP Android',
      html: `
        <div class="text-left text-xs space-y-2.5 p-3 bg-slate-50 rounded-xl border border-slate-200">
          <p><b>Langkah 1:</b> Buka link sistem ini di browser <b>Google Chrome</b> di HP Anda.</p>
          <p><b>Langkah 2:</b> Ketuk ikon titik tiga (<b>⋮</b>) di pojok kanan atas browser Chrome.</p>
          <p><b>Langkah 3:</b> Pilih menu <b>"Instal aplikasi"</b> atau <b>"Tambahkan ke Layar Utama"</b>.</p>
          <p class="text-emerald-700 font-bold">✓ Ikon ETIKET RSUD akan langsung muncul di menu HP Anda dan berjalan seperti aplikasi native!</p>
        </div>
      `,
      confirmButtonText: 'Tutup',
      confirmButtonColor: '#0284c7'
    });
  }
}

// Role Helper & Authentication System for IT Staff & Technicians
function isCoordinatorRole(user = activeUser) {
  const r = String(user?.role || '').toLowerCase();
  return r === 'koordinator' || r === 'kepala_it' || r === 'superadmin';
}

function applyRolePermissions() {
  const isCoord = isCoordinatorRole(activeUser);
  document.querySelectorAll('.coord-only-nav, .coord-only-btn').forEach(el => {
    el.classList.toggle('hidden', !isCoord);
  });
  const modalCoord = document.getElementById('modalCoordControls');
  if (modalCoord) {
    modalCoord.classList.toggle('hidden', !isCoord);
  }
}

async function checkAuthSession() {
  const token = localStorage.getItem('etiket_token');
  const sessionToken = typeof window.getEtiketSessionToken === 'function'
    ? window.getEtiketSessionToken()
    : (localStorage.getItem('etiket_session_token') || '');
  const overlay = document.getElementById('loginOverlay');
  const host = String(window.location?.hostname || '').toLowerCase();
  const isLocalBackend = !window.Capacitor && (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host)
  );

  if (!token) {
    if (overlay) overlay.classList.remove('hidden');
    return false;
  }

  // Cloud RLS sessions require a valid PostgreSQL session token in addition to cached metadata
  if (token.startsWith('sb_') && !sessionToken && !isLocalBackend) {
    localStorage.removeItem('etiket_token');
    localStorage.removeItem('etiket_cached_user');
    if (overlay) overlay.classList.remove('hidden');
    return false;
  }

  // 1. Direct decode if token is Supabase standalone token
  if (token.startsWith('sb_')) {
    try {
      const user = JSON.parse(decodeURIComponent(escape(atob(token.slice(3)))));
      setAuthenticatedUser(user);
      if (overlay) overlay.classList.add('hidden');
      return true;
    } catch (e) {
      localStorage.removeItem('etiket_token');
      if (overlay) overlay.classList.remove('hidden');
      return false;
    }
  }

  // 2. Verify with backend (or Supabase session helper)
  try {
    const res = await fetch('/api/auth/me', {
      headers: { 'Authorization': `Bearer ${token}` }
    });
    if (!res.ok) throw new Error('Sesi tidak valid');
    const data = await res.json();
    setAuthenticatedUser(data.user);
    if (overlay) overlay.classList.add('hidden');
    return true;
  } catch (e) {
    const cached = localStorage.getItem('etiket_cached_user');
    if (cached && (sessionToken || isLocalBackend)) {
      try {
        const u = JSON.parse(cached);
        setAuthenticatedUser(u);
        if (overlay) overlay.classList.add('hidden');
        return true;
      } catch (err) { }
    }
    localStorage.removeItem('etiket_token');
    if (typeof window.setEtiketSessionToken === 'function') window.setEtiketSessionToken('');
    if (overlay) overlay.classList.remove('hidden');
    return false;
  }
}

function setAuthenticatedUser(user) {
  activeUser = user;
  if (user) {
    try {
      localStorage.setItem('etiket_cached_user', JSON.stringify(user));
    } catch (e) { }
  }
  const navName = document.getElementById('navUserName');
  const navRole = document.getElementById('navUserRole');
  if (navName) navName.textContent = user.name;
  if (navRole) {
    const roleLabels = {
      koordinator: 'Koordinator IT',
      superadmin: 'Super Admin',
      kepala_it: 'Koordinator IT',
      helpdesk: 'Helpdesk IT',
      teknisi: 'Teknisi IT'
    };
    navRole.textContent = roleLabels[user.role] || user.role.toUpperCase();
  }
  const techDisplay = document.getElementById('techDisplayName');
  const techRoleEl = document.getElementById('techRoleBadge');
  if (techDisplay) techDisplay.textContent = user.name || user.username;
  if (techRoleEl) {
    techRoleEl.textContent = isCoordinatorRole(user) ? 'Koordinator IT' : 'Teknisi IT';
  }
  applyRolePermissions();
  loadTechnicianTickets();
}

async function handleLogin(e) {
  e.preventDefault();
  const usernameInput = document.getElementById('loginUsername');
  const passwordInput = document.getElementById('loginPassword');
  const errDiv = document.getElementById('loginErrorMsg');
  const btnSubmit = document.getElementById('btnLoginSubmit');

  const username = usernameInput.value.trim();
  const password = passwordInput.value;

  if (errDiv) errDiv.classList.add('hidden');
  btnSubmit.disabled = true;
  btnSubmit.innerHTML = `<span>Memverifikasi...</span>`;

  try {
    const res = await fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password })
    });
    const data = await res.json();
    if (!res.ok || !data || !data.user) {
      throw new Error((data && data.error) || 'Username atau password salah');
    }

    const authUser = data.user;
    const authToken = data.token;

    localStorage.setItem('etiket_token', authToken);
    if (typeof window.setEtiketSessionToken === 'function' && !String(authToken || '').startsWith('sb_')) {
      window.setEtiketSessionToken(authToken);
    }
    setAuthenticatedUser(authUser);
    document.getElementById('loginOverlay').classList.add('hidden');
    setTimeout(() => checkForWebAppUpdate(false), 600);

    await Promise.all([
      loadTechnicians(),
      loadRoomsMaster(),
      loadCategoriesMaster(),
      loadAssetsMaster(),
      loadTickets(),
      loadStats()
    ]);

    Swal.fire({
      icon: 'success',
      title: 'Selamat Datang!',
      text: `Halo, ${authUser.name}. Selamat bertugas!`,
      timer: 1800,
      showConfirmButton: false
    });
  } catch (err) {
    if (errDiv) {
      errDiv.textContent = err.message;
      errDiv.classList.remove('hidden');
    }
  } finally {
    btnSubmit.disabled = false;
    btnSubmit.innerHTML = `<i data-lucide="log-in" class="w-4 h-4"></i><span>Masuk ke Dashboard IT</span>`;
    lucide.createIcons();
  }
}

function logoutUser() {
  Swal.fire({
    title: 'Konfirmasi Keluar',
    text: 'Apakah Anda yakin ingin logout dari portal IT RSUD Labuha?',
    icon: 'question',
    showCancelButton: true,
    confirmButtonText: 'Ya, Keluar',
    cancelButtonText: 'Batal',
    confirmButtonColor: '#dc2626'
  }).then(async result => {
    if (result.isConfirmed) {
      try { await fetch('/api/auth/logout', { method: 'POST' }); } catch (e) { }
      localStorage.removeItem('etiket_token');
      localStorage.removeItem('etiket_cached_user');
      if (typeof window.setEtiketSessionToken === 'function') window.setEtiketSessionToken('');
      else localStorage.removeItem('etiket_session_token');
      closeMobileMenu();
      const loginOverlay = document.getElementById('loginOverlay');
      if (loginOverlay) loginOverlay.classList.remove('hidden');
      const pwd = document.getElementById('loginPassword');
      if (pwd) pwd.value = '';
      Swal.fire({
        toast: true,
        position: 'top-end',
        icon: 'success',
        title: 'Berhasil Logout',
        showConfirmButton: false,
        timer: 1500
      });
    }
  });
}

// Socket.io Realtime Listener (loaded only on local Node.js host)
async function initSocket() {
  try {
    if (typeof io !== 'function' && window.isLocalBackendHost && window.isLocalBackendHost() && typeof window.ensureScriptLoaded === 'function') {
      await window.ensureScriptLoaded('/socket.io/socket.io.js').catch(() => { });
    }
    if (typeof io === 'function') {
      socket = io();

      socket.on('connect', () => {
        console.log('[Socket] Connected to RSUD Labuha server');
      });

      socket.on('ticket_created', (data) => {
        const t = data.ticket;
        if (window.soundAlert) {
          if (t.priority === 'critical' || t.priority === 'high') {
            window.soundAlert.playEmergency();
          } else {
            window.soundAlert.playChime();
          }
        }
        notifyNativeOrBrowser(t);
        Swal.fire({
          toast: true,
          position: 'top-end',
          icon: t.priority === 'critical' ? 'error' : 'info',
          title: `${t.priority === 'critical' ? '🚨 KRITIS: ' : '🎫 Tiket Baru: '}${t.room_name}`,
          text: t.title,
          showConfirmButton: false,
          timer: 6000,
          timerProgressBar: true
        });
        loadTickets();
        loadStats();
        if (currentTab === 'technician') loadTechnicianTickets();
      });

      socket.on('ticket_updated', (data) => {
        const ut = data && data.ticket;
        if (data.action === 'resolved') {
          if (window.soundAlert) window.soundAlert.playSuccess();
          if (ut) {
            notifyNativeGeneric(
              `✅ Tiket Selesai: ${ut.room_name || 'Ruangan RSUD'}`,
              `${ut.ticket_no || ''} telah diselesaikan oleh ${ut.assigned_to_name || 'Tim IT'}`,
              {
                ticketId: ut.id,
                ticketNo: ut.ticket_no,
                roomName: ut.room_name,
                status: ut.status || 'resolved',
                assignedTo: ut.assigned_to || 0,
                eventType: 'resolved'
              }
            );
          }
        } else if (data.action === 'assigned' && ut) {
          if (window.soundAlert) window.soundAlert.playChime();
          notifyNativeGeneric(
            `👨‍🔧 Disposisi Tiket: ${ut.room_name || 'Ruangan RSUD'}`,
            `${ut.ticket_no || ''} ditugaskan ke ${ut.assigned_to_name || 'Teknisi IT'}`,
            {
              ticketId: ut.id,
              ticketNo: ut.ticket_no,
              roomName: ut.room_name,
              status: ut.status || 'in_progress',
              assignedTo: ut.assigned_to || 0,
              eventType: 'assigned'
            }
          );
        }
        loadTickets();
        loadStats();
        if (currentTab === 'technician') loadTechnicianTickets();
      });
    }
  } catch (err) {
    console.debug('[Socket] Using Supabase Cloud auto-sync polling');
  }
}

// =============================================================================
// Supabase Cloud & Resilient Fetch Layer provided by /js/supabase-client.js
// =============================================================================

// =============================================================================
// Comprehensive 2-Second Supabase Real-Time Auto-Sync Engine
// (Tiket, Ruangan, & Petugas IT dengan Notifikasi Beranda Mengambang)
// =============================================================================
let autoSyncTimer = null;
let lastSyncSignature = '';
let knownTicketIds = new Set();
let isInitialSyncRan = false;

let lastRoomsSignature = '';
let knownRoomIds = new Set();
let isInitialRoomsRan = false;

let lastTechsSignature = '';
let knownTechIds = new Set();
let isInitialTechsRan = false;

let isSyncInProgress = false;

async function runRealtimeSyncCycle(forceFullMeta = false) {
  if (isSyncInProgress) return;
  isSyncInProgress = true;
  window._syncMetaCycle = (window._syncMetaCycle || 0) + 1;

  try {
    // -------------------------------------------------------------------------
    // 1. SINKRONISASI TIKET REAL-TIME HEMAT KUOTA (Digest ~4 KB dulu, summary ~17 KB hanya saat berubah)
    // -------------------------------------------------------------------------
    let ticketsChangedThisCycle = false;
    const digestRes = await smartFetch('/api/tickets?digest=1');
    if (digestRes && digestRes.ok) {
      const digestRows = await digestRes.json();
      if (Array.isArray(digestRows)) {
        const currentSig = digestRows.map(t =>
          `${t.id}:${t.status}:${t.assigned_to || ''}:${t.assigned_to_name || ''}:${getTicketTeam(t).map(c => c.id).join(',')}:${t.priority}:${t.updated_at || ''}:${t.title || ''}`
        ).join('|');

        if (!isInitialSyncRan) {
          lastSyncSignature = currentSig;
          knownTicketIds = new Set(digestRows.map(t => t.id));
          isInitialSyncRan = true;
          if (!window._ticketsLoadedOnce) {
            const sumRes = await smartFetch('/api/tickets?summary=1');
            if (sumRes && sumRes.ok) {
              const initTickets = await sumRes.json();
              if (Array.isArray(initTickets)) {
                allTickets = applyCachedPhotosToList(initTickets);
                window._ticketsLoadedOnce = true;
              }
            }
          }
        } else if (currentSig !== lastSyncSignature) {
          ticketsChangedThisCycle = true;
          const sumRes = await smartFetch('/api/tickets?summary=1');
          if (sumRes && sumRes.ok) {
            const freshTickets = await sumRes.json();
            if (Array.isArray(freshTickets)) {
              const mergedFresh = applyCachedPhotosToList(freshTickets);
              const currentIds = new Set(mergedFresh.map(t => t.id));

              // A. Tiket Baru Ditambahkan di Supabase
              const newTickets = mergedFresh.filter(t => !knownTicketIds.has(t.id));
              if (newTickets.length > 0) {
                newTickets.forEach(newest => {
                  if (window.soundAlert) {
                    if (newest.priority === 'critical' || newest.priority === 'high') {
                      window.soundAlert.playEmergency();
                    } else {
                      window.soundAlert.playChime();
                    }
                  }
                  notifyNativeOrBrowser(newest);
                  Swal.fire({
                    toast: true,
                    position: 'top-end',
                    icon: newest.priority === 'critical' ? 'error' : 'info',
                    title: `${newest.priority === 'critical' ? '🚨 TIKET KRITIS: ' : '🎫 Tiket Baru: '}${newest.room_name || 'Ruangan RSUD'}`,
                    text: `${newest.ticket_no || ''} - ${newest.title}`,
                    showConfirmButton: false,
                    timer: 5000,
                    timerProgressBar: true
                  });
                });
              }

              // B. Tiket Dihapus di Supabase
              const deletedTickets = (allTickets || []).filter(oldT => !currentIds.has(oldT.id));
              if (deletedTickets.length > 0) {
                deletedTickets.forEach(dt => {
                  Swal.fire({
                    toast: true,
                    position: 'top-end',
                    icon: 'warning',
                    title: '🗑️ Tiket Dihapus di Supabase',
                    text: `Tiket #${dt.ticket_no || dt.id} (${dt.room_name || 'Ruangan'}) telah dihapus dari sistem`,
                    showConfirmButton: false,
                    timer: 4500,
                    timerProgressBar: true
                  });
                });
                if (selectedTicketForModal && deletedTickets.some(dt => dt.id === selectedTicketForModal.id)) {
                  closeTicketModal();
                }
              }

              // C. Perubahan Status, Disposisi / Klaim / Kolaborasi Tim Teknisi
              mergedFresh.forEach(ft => {
                const oldT = (allTickets || []).find(ot => ot.id === ft.id);
                if (oldT) {
                  const newTeamIds = getTicketTeam(ft).map(c => c.id).join(',');
                  const oldTeamIds = getTicketTeam(oldT).map(c => c.id).join(',');
                  if (ft.assigned_to !== oldT.assigned_to || newTeamIds !== oldTeamIds || ft.assigned_to_name !== oldT.assigned_to_name) {
                    const isMe = isUserInTicketTeam(ft, activeUser);
                    const wasMe = isUserInTicketTeam(oldT, activeUser);
                    if (window.soundAlert) window.soundAlert.playChime();
                    if (isMe && !wasMe) {
                      notifyNativeGeneric(
                        `📋 Tugas Tim untuk Anda: ${ft.room_name || 'Ruangan RSUD'}`,
                        `${ft.ticket_no || ''} melibatkan Anda (${ft.assigned_to_name || ft.title || ''})`,
                        {
                          ticketId: ft.id,
                          ticketNo: ft.ticket_no,
                          roomName: ft.room_name,
                          status: ft.status || 'in_progress',
                          assignedTo: ft.assigned_to || 0,
                          eventType: 'assigned'
                        }
                      );
                      Swal.fire({
                        toast: true,
                        position: 'top-end',
                        icon: 'info',
                        title: `🤝 Tugas Tim untuk Anda: ${ft.room_name}`,
                        text: `${ft.ticket_no} (${ft.assigned_to_name || 'Tim IT'})`,
                        showConfirmButton: false,
                        timer: 5000,
                        timerProgressBar: true
                      });
                    } else if (newTeamIds !== oldTeamIds && getTicketTeam(ft).length > getTicketTeam(oldT).length) {
                      Swal.fire({
                        toast: true,
                        position: 'top-end',
                        icon: 'info',
                        title: `🤝 Tim Kerja Sama Bertambah: ${ft.room_name}`,
                        text: `${ft.ticket_no} sekarang ditangani: ${ft.assigned_to_name || 'Tim IT'}`,
                        showConfirmButton: false,
                        timer: 4500,
                        timerProgressBar: true
                      });
                    } else {
                      if (ft.assigned_to) {
                        notifyNativeGeneric(
                          `👨‍🔧 Disposisi Tiket: ${ft.room_name || 'Ruangan RSUD'}`,
                          `${ft.ticket_no || ''} ditugaskan ke ${ft.assigned_to_name || 'Teknisi IT'}`,
                          {
                            ticketId: ft.id,
                            ticketNo: ft.ticket_no,
                            roomName: ft.room_name,
                            status: ft.status || 'in_progress',
                            assignedTo: ft.assigned_to || 0,
                            eventType: 'assigned'
                          }
                        );
                      }
                      Swal.fire({
                        toast: true,
                        position: 'top-end',
                        icon: 'info',
                        title: `🔒 Tiket Diambil: ${ft.room_name}`,
                        text: `${ft.ticket_no} diambil oleh ${ft.assigned_to_name || 'Teknisi lain'}`,
                        showConfirmButton: false,
                        timer: 4500,
                        timerProgressBar: true
                      });
                    }
                  }

                  if (ft.status !== oldT.status) {
                    if (ft.status === 'resolved' || ft.status === 'closed') {
                      if (window.soundAlert) window.soundAlert.playSuccess();
                      notifyNativeGeneric(
                        `✅ Tiket Selesai: ${ft.room_name || 'Ruangan RSUD'}`,
                        `${ft.ticket_no || ''} telah diselesaikan oleh ${ft.assigned_to_name || 'Tim IT'}`,
                        {
                          ticketId: ft.id,
                          ticketNo: ft.ticket_no,
                          roomName: ft.room_name,
                          status: ft.status,
                          assignedTo: ft.assigned_to || 0,
                          eventType: 'resolved'
                        }
                      );
                      Swal.fire({
                        toast: true,
                        position: 'top-end',
                        icon: 'success',
                        title: `✅ Tiket Selesai: ${ft.room_name}`,
                        text: `${ft.ticket_no} telah diselesaikan oleh ${ft.assigned_to_name || 'Tim IT'}`,
                        showConfirmButton: false,
                        timer: 4500,
                        timerProgressBar: true
                      });
                    } else if (ft.status === 'in_progress' && (oldT.status === 'open' || oldT.status === 'assigned')) {
                      Swal.fire({
                        toast: true,
                        position: 'top-end',
                        icon: 'info',
                        title: `🔧 Sedang Diproses: ${ft.room_name}`,
                        text: `${ft.ticket_no} sedang diproses oleh ${ft.assigned_to_name || 'Tim IT'}`,
                        showConfirmButton: false,
                        timer: 4000
                      });
                    } else if (ft.status === 'assigned' && oldT.status === 'open') {
                      Swal.fire({
                        toast: true,
                        position: 'top-end',
                        icon: 'info',
                        title: `👤 Diambil / Ditugaskan: ${ft.room_name}`,
                        text: `${ft.ticket_no} diambil oleh ${ft.assigned_to_name || 'Tim IT'}`,
                        showConfirmButton: false,
                        timer: 3800
                      });
                    } else {
                      Swal.fire({
                        toast: true,
                        position: 'top-end',
                        icon: 'info',
                        title: `🔄 Status Tiket Diperbarui: ${ft.room_name}`,
                        text: `${ft.ticket_no} status: ${ft.status.toUpperCase()}`,
                        showConfirmButton: false,
                        timer: 3500
                      });
                    }
                  }
                }
              });

              allTickets = mergedFresh;
              window._ticketsLoadedOnce = true;
              lastSyncSignature = currentSig;
              knownTicketIds = currentIds;

              renderTickets();
              loadStats();
              loadTechnicianTickets();
              if (currentTab === 'reports') loadTechnicians();

              // Refresh modal live jika sedang dibuka
              if (selectedTicketForModal) {
                const up = mergedFresh.find(t => t.id === selectedTicketForModal.id);
                const upTeam = getTicketTeam(up).map(c => c.id).join(',');
                const curTeam = getTicketTeam(selectedTicketForModal).map(c => c.id).join(',');
                if (up && (up.status !== selectedTicketForModal.status || up.assigned_to !== selectedTicketForModal.assigned_to || upTeam !== curTeam)) {
                  selectedTicketForModal = up;
                  openTicketModal(up.id);
                }
              }
            }
          }
        } else {
          // Real-time midnight date rollover guard for 'Hari Ini (Live)' filter
          const todayYmd = formatLocalYmd(new Date());
          const dateMode = document.getElementById('filterDatePreset')?.value || 'today';
          if (dateMode === 'today' && window._lastRenderedLocalYmd && window._lastRenderedLocalYmd !== todayYmd) {
            renderTickets();
            loadStats();
          }
        }
      }
    }

    // -------------------------------------------------------------------------
    // 2 & 3. SINKRONISASI RUANGAN & PETUGAS IT (Hanya saat inisial, tiket berubah, sync manual, atau tiap ~48 detik)
    // -------------------------------------------------------------------------
    const shouldSyncMeta = forceFullMeta || !isInitialRoomsRan || !isInitialTechsRan || ticketsChangedThisCycle || (window._syncMetaCycle % 6 === 0);
    if (shouldSyncMeta) {
      const roomsRes = await smartFetch('/api/rooms');
      if (roomsRes && roomsRes.ok) {
        const freshRooms = await roomsRes.json();
        if (Array.isArray(freshRooms)) {
          const freshRoomsSig = freshRooms.map(r => `${r.id}:${r.name}:${r.code}:${r.is_active || 1}:${r.building || ''}`).join('|');
          if (!isInitialRoomsRan) {
            lastRoomsSignature = freshRoomsSig;
            knownRoomIds = new Set(freshRooms.map(r => r.id));
            allRooms = freshRooms;
            isInitialRoomsRan = true;
          } else if (freshRoomsSig !== lastRoomsSignature) {
            const currentRoomIds = new Set(freshRooms.map(r => r.id));
            const addedRooms = freshRooms.filter(r => !knownRoomIds.has(r.id));
            const deletedRooms = (allRooms || []).filter(r => !currentRoomIds.has(r.id));
            const modRooms = freshRooms.filter(r => {
              const oldR = (allRooms || []).find(o => o.id === r.id);
              return oldR && (oldR.name !== r.name || oldR.code !== r.code || oldR.building !== r.building);
            });

            if (addedRooms.length > 0) {
              addedRooms.forEach(ar => {
                Swal.fire({
                  toast: true,
                  position: 'top-end',
                  icon: 'success',
                  title: '🏥 Unit Baru di Supabase',
                  text: `${ar.name} (${ar.code}) berhasil disinkronkan ke aplikasi`,
                  showConfirmButton: false,
                  timer: 4000
                });
              });
            }
            if (modRooms.length > 0) {
              modRooms.forEach(mr => {
                Swal.fire({
                  toast: true,
                  position: 'top-end',
                  icon: 'info',
                  title: '🏥 Unit Diperbarui di Supabase',
                  text: `${mr.name} (${mr.code}) telah diperbarui`,
                  showConfirmButton: false,
                  timer: 4000
                });
              });
            }
            if (deletedRooms.length > 0) {
              deletedRooms.forEach(dr => {
                Swal.fire({
                  toast: true,
                  position: 'top-end',
                  icon: 'warning',
                  title: '🗑️ Unit Dihapus di Supabase',
                  text: `Ruangan ${dr.name} telah dihapus dari sistem`,
                  showConfirmButton: false,
                  timer: 4000
                });
              });
            }

            allRooms = freshRooms;
            lastRoomsSignature = freshRoomsSig;
            knownRoomIds = currentRoomIds;

            // Re-populate filter dropdown
            const filterSelect = document.getElementById('filterRoom');
            if (filterSelect) {
              const curVal = filterSelect.value;
              filterSelect.innerHTML = '<option value="">Semua Ruangan RSUD</option>';
              allRooms.forEach(r => {
                filterSelect.innerHTML += `<option value="${r.id}" ${r.id == curVal ? 'selected' : ''}>${esc(r.name)}</option>`;
              });
            }
            if (currentTab === 'rooms') loadRoomsMaster();
          }
        }
      }

      // -------------------------------------------------------------------------
      // 3. SINKRONISASI PETUGAS IT REAL-TIME (Tambah, Edit, Ganti Role, Beban Tiket)
      // -------------------------------------------------------------------------
      const techRes = await smartFetch('/api/users/technicians');
      if (techRes && techRes.ok) {
        const freshTechs = await techRes.json();
        if (Array.isArray(freshTechs)) {
          const freshTechsSig = freshTechs.map(u => `${u.id}:${u.name}:${u.role}:${u.username}:${u.active_tickets || 0}:${u.resolved_tickets || 0}:${u.is_active ?? 1}`).join('|');
          const profileSig = freshTechs.map(u => `${u.id}:${u.name}:${u.role}:${u.username}:${u.is_active ?? 1}`).join('|');
          if (!isInitialTechsRan) {
            lastTechsSignature = freshTechsSig;
            window._lastTechProfileSig = profileSig;
            knownTechIds = new Set(freshTechs.map(u => u.id));
            allTechnicians = freshTechs;
            renderTechniciansViews();
            isInitialTechsRan = true;
          } else if (freshTechsSig !== lastTechsSignature) {
            if (window._lastTechProfileSig && profileSig !== window._lastTechProfileSig) {
              Swal.fire({
                toast: true,
                position: 'top-end',
                icon: 'info',
                title: '👤 Data Petugas IT Diperbarui',
                text: 'Perubahan akun petugas IT di Supabase telah disinkronkan',
                showConfirmButton: false,
                timer: 3500
              });
            }

            allTechnicians = freshTechs;
            lastTechsSignature = freshTechsSig;
            window._lastTechProfileSig = profileSig;
            knownTechIds = new Set(freshTechs.map(u => u.id));
            renderTechniciansViews();

            if (currentTab === 'users') loadUsers();
          }
        }
      }
    }
  } catch (err) {
    console.debug('[Real-Time Sync Error]:', err);
  } finally {
    isSyncInProgress = false;
  }
}

function startAutoSync() {
  if (autoSyncTimer) clearInterval(autoSyncTimer);
  // Interval cerdas & hemat kuota: 8 detik dan HANYA berjalan jika aplikasi / layar sedang aktif dilihat!
  autoSyncTimer = setInterval(() => {
    if (document.hidden) return; // Menghemat kuota saat HP terkunci atau tab diminimalkan
    runRealtimeSyncCycle();
  }, 8000);
}

// Saat user kembali membuka tab / menghidupkan layar HP, lakukan sinkronisasi instan seketika!
if (!window._visibilityListenerAttached) {
  window._visibilityListenerAttached = true;
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) {
      runRealtimeSyncCycle();
    }
  });
}

// 1-Click Instant Manual Sync Button on Header
async function triggerManualSync() {
  const icon = document.getElementById('iconManualSync');
  if (icon) icon.classList.add('animate-spin');

  await runRealtimeSyncCycle(true);
  await Promise.all([loadStats(), loadAppSettings()]);

  setTimeout(() => {
    if (icon) icon.classList.remove('animate-spin');
    Swal.fire({
      toast: true,
      position: 'top-end',
      icon: 'success',
      title: '🔄 Sinkronisasi Supabase Sukses',
      text: 'Data tiket, unit ruangan, dan staf IT telah disinkronkan langsung dari Supabase Cloud',
      showConfirmButton: false,
      timer: 3000
    });
  }, 350);
}

// Toggle audio alert sound
function toggleSound() {
  const isMuted = window.soundAlert.toggleMute();
  const icon = document.getElementById('soundIcon');
  const label = document.getElementById('soundLabel');

  if (isMuted) {
    icon.className = 'w-4 h-4 text-slate-400';
    icon.setAttribute('data-lucide', 'volume-x');
    label.textContent = 'Alarm Hening';
  } else {
    icon.className = 'w-4 h-4 text-emerald-600';
    icon.setAttribute('data-lucide', 'volume-2');
    label.textContent = 'Alarm Aktif';
    window.soundAlert.playChime();
  }
  lucide.createIcons();
}

// Mobile Navigation Drawer Toggle
function toggleMobileMenu() {
  const drawer = document.getElementById('mobileDrawer');
  const backdrop = document.getElementById('mobileDrawerBackdrop');
  if (!drawer || !backdrop) return;

  const isOpen = drawer.classList.contains('open');
  if (isOpen) {
    closeMobileMenu();
  } else {
    const user = activeUser || {};
    const userNameEl = document.getElementById('drawerUserName');
    const userRoleEl = document.getElementById('drawerUserRole');
    if (userNameEl) userNameEl.textContent = user.name || user.username || 'Petugas IT';
    if (userRoleEl) userRoleEl.textContent = (user.role || 'PETUGAS IT').toUpperCase();

    backdrop.classList.add('open');
    drawer.classList.add('open');
    lucide.createIcons();
  }
}

function closeMobileMenu() {
  const drawer = document.getElementById('mobileDrawer');
  const backdrop = document.getElementById('mobileDrawerBackdrop');
  if (drawer) drawer.classList.remove('open');
  if (backdrop) backdrop.classList.remove('open');
}

// Global App Back Button Handler (Physical Back Key & UI Button)
window.handleAppBack = function () {
  // 1. If mobile drawer is open, close it
  const drawer = document.getElementById('mobileDrawer');
  if (drawer && drawer.classList.contains('open')) {
    closeMobileMenu();
    return true;
  }

  // 2. If any modal is open, close it
  const modals = ['ticketModal', 'addRoomModal', 'userModal'];
  for (const mId of modals) {
    const m = document.getElementById(mId);
    if (m && !m.classList.contains('hidden')) {
      m.classList.add('hidden');
      return true;
    }
  }

  // 3. If currently on a sub-view (not tickets), return to tickets dashboard
  if (currentTab !== 'tickets') {
    switchTab('tickets');
    return true;
  }

  return false;
};

// Switch view tabs
function switchTab(tab) {
  const coordOnlyTabs = ['rooms', 'categories', 'users', 'gateway'];
  if (coordOnlyTabs.includes(tab) && !isCoordinatorRole(activeUser)) {
    Swal.fire({
      toast: true,
      position: 'top-end',
      icon: 'warning',
      title: 'Menu ini hanya dapat diakses Koordinator / Kepala IT',
      showConfirmButton: false,
      timer: 2200
    });
    tab = 'tickets';
  }

  currentTab = tab;
  closeMobileMenu();

  // Control Back button in top header
  const btnBack = document.getElementById('btnHeaderBack');
  if (btnBack) {
    if (tab === 'tickets') {
      btnBack.classList.add('hidden');
    } else {
      btnBack.classList.remove('hidden');
    }
  }

  const tabs = ['tickets', 'technician', 'reports', 'assets', 'rooms', 'categories', 'users', 'gateway', 'logs'];
  tabs.forEach(t => {
    const el = document.getElementById(`view-${t}`);
    const navDesktop = document.getElementById(`nav-${t}`);
    const navMob = document.getElementById(`mob-${t}`) || document.getElementById(`mob-nav-${t}`);

    if (t === tab) {
      if (el) el.classList.remove('hidden');
      if (navDesktop) {
        navDesktop.className = 'w-full flex items-center space-x-3 px-3 py-2.5 rounded-xl font-bold text-xs text-sky-700 bg-sky-50 transition text-left';
      }
      if (navMob) {
        navMob.classList.add('active');
      }
    } else {
      if (el) el.classList.add('hidden');
      if (navDesktop) {
        navDesktop.className = 'w-full flex items-center space-x-3 px-3 py-2.5 rounded-xl font-semibold text-xs text-slate-600 hover:bg-slate-100 transition text-left';
      }
      if (navMob) {
        navMob.classList.remove('active');
      }
    }
  });

  const mobMenu = document.getElementById('mob-menu');
  if (mobMenu) mobMenu.classList.remove('active');

  if (tab === 'tickets') {
    loadTickets();
    loadStats();
    if (!allTechnicians || allTechnicians.length === 0) loadTechnicians();
  } else if (tab === 'assets') {
    loadAssetsMaster();
  } else if (tab === 'rooms') {
    loadRoomsMaster();
  } else if (tab === 'categories') {
    loadCategoriesMaster();
  } else if (tab === 'reports') {
    updateSignersPreview();
    loadAppSettings();
    loadTechnicians();
    loadReportsData();
  } else if (tab === 'gateway') {
    loadGatewaySettings();
  } else if (tab === 'logs') {
    loadNotificationLogs();
  } else if (tab === 'technician') {
    if (!allTickets || allTickets.length === 0) loadTickets();
    else loadTechnicianTickets();
  } else if (tab === 'users') {
    loadUsers();
  }

  applyRolePermissions();
  lucide.createIcons();
}

// Set View Mode (Kanban vs Table)
function setViewMode(mode) {
  viewMode = mode;
  const kanban = document.getElementById('kanbanContainer');
  const table = document.getElementById('tableViewContainer');
  const btnK = document.getElementById('btnViewKanban');
  const btnT = document.getElementById('btnViewTable');

  if (mode === 'kanban') {
    kanban.classList.remove('hidden');
    table.classList.add('hidden');
    btnK.className = 'px-3 py-1.5 rounded-lg text-xs font-bold bg-sky-600 text-white transition flex items-center space-x-1';
    btnT.className = 'px-3 py-1.5 rounded-lg text-xs font-semibold text-slate-600 hover:bg-slate-100 transition flex items-center space-x-1';
  } else {
    kanban.classList.add('hidden');
    table.classList.remove('hidden');
    btnT.className = 'px-3 py-1.5 rounded-lg text-xs font-bold bg-sky-600 text-white transition flex items-center space-x-1';
    btnK.className = 'px-3 py-1.5 rounded-lg text-xs font-semibold text-slate-600 hover:bg-slate-100 transition flex items-center space-x-1';
    lucide.createIcons();
  }
}

// Sub-toggle for Mobile Table View: Cards vs Full Table
let tableSubViewMode = 'cards';
function setTableSubView(mode) {
  tableSubViewMode = mode;
  const cardContainer = document.getElementById('ticketsMobileCardContainer');
  const tableWrapper = document.getElementById('ticketsFullTableWrapper');
  const swipeHint = document.getElementById('mobileTableSwipeHint');
  const btnC = document.getElementById('btnSubMobileCards');
  const btnT = document.getElementById('btnSubMobileTable');

  if (mode === 'cards') {
    if (cardContainer) {
      cardContainer.classList.remove('hidden');
      cardContainer.classList.add('block');
    }
    if (tableWrapper) {
      tableWrapper.classList.add('hidden');
      tableWrapper.classList.remove('block');
      tableWrapper.classList.add('sm:block');
    }
    if (swipeHint) swipeHint.classList.add('hidden');
    if (btnC) {
      btnC.className = 'px-2.5 py-1 text-[11px] font-bold rounded-lg bg-sky-600 text-white transition';
    }
    if (btnT) {
      btnT.className = 'px-2.5 py-1 text-[11px] font-semibold text-slate-600 rounded-lg hover:bg-slate-100 transition';
    }
  } else {
    if (cardContainer) {
      cardContainer.classList.add('hidden');
      cardContainer.classList.remove('block');
    }
    if (tableWrapper) {
      tableWrapper.classList.remove('hidden');
      tableWrapper.classList.remove('sm:block');
      tableWrapper.classList.add('block');
    }
    if (swipeHint) swipeHint.classList.remove('hidden');
    if (btnT) {
      btnT.className = 'px-2.5 py-1 text-[11px] font-bold rounded-lg bg-sky-600 text-white transition';
    }
    if (btnC) {
      btnC.className = 'px-2.5 py-1 text-[11px] font-semibold text-slate-600 rounded-lg hover:bg-slate-100 transition';
    }
  }
  lucide.createIcons();
}

// Safe HTML escaping delegate (uses helper from supabase-client.js)
function esc(value) {
  return typeof window.escapeHtml === 'function' ? window.escapeHtml(value) : String(value ?? '');
}

// Debounce search filter
function debounceFilter() {
  clearTimeout(filterTimeout);
  filterTimeout = setTimeout(() => {
    renderTickets();
  }, 200);
}

function formatLocalYmd(date) {
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function formatShortIdDate(ymd) {
  if (!ymd || !/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return '';
  const [y, m, d] = ymd.split('-');
  return `${d}/${m}/${y}`;
}

function getActiveTicketDateBounds() {
  const mode = document.getElementById('filterDatePreset')?.value || 'today';
  const now = new Date();
  const todayYmd = formatLocalYmd(now);

  if (mode === 'today') {
    return {
      mode,
      startMs: new Date(`${todayYmd}T00:00:00`).getTime(),
      endMs: new Date(`${todayYmd}T23:59:59.999`).getTime(),
      label: `Hari Ini (${formatShortIdDate(todayYmd)})`
    };
  }
  if (mode === 'yesterday') {
    const y = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
    const ymd = formatLocalYmd(y);
    return {
      mode,
      startMs: new Date(`${ymd}T00:00:00`).getTime(),
      endMs: new Date(`${ymd}T23:59:59.999`).getTime(),
      label: `Kemarin (${formatShortIdDate(ymd)})`
    };
  }
  if (mode === '7days') {
    const s = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6);
    const sYmd = formatLocalYmd(s);
    return {
      mode,
      startMs: new Date(`${sYmd}T00:00:00`).getTime(),
      endMs: new Date(`${todayYmd}T23:59:59.999`).getTime(),
      label: '7 Hari Terakhir'
    };
  }
  if (mode === 'month') {
    const s = new Date(now.getFullYear(), now.getMonth(), 1);
    const sYmd = formatLocalYmd(s);
    return {
      mode,
      startMs: new Date(`${sYmd}T00:00:00`).getTime(),
      endMs: new Date(`${todayYmd}T23:59:59.999`).getTime(),
      label: 'Bulan Ini'
    };
  }
  if (mode === 'custom') {
    const sVal = document.getElementById('filterTicketStartDate')?.value || '';
    const eVal = document.getElementById('filterTicketEndDate')?.value || '';
    const startMs = sVal ? new Date(`${sVal}T00:00:00`).getTime() : null;
    const endMs = eVal ? new Date(`${eVal}T23:59:59.999`).getTime() : null;
    let label = 'Tanggal Kustom';
    if (sVal && eVal && sVal === eVal) label = `Tanggal ${formatShortIdDate(sVal)}`;
    else if (sVal && eVal) label = `${formatShortIdDate(sVal)} – ${formatShortIdDate(eVal)}`;
    else if (sVal) label = `Mulai ${formatShortIdDate(sVal)}`;
    else if (eVal) label = `Sampai ${formatShortIdDate(eVal)}`;
    return { mode, startMs, endMs, label };
  }
  return { mode: 'all', startMs: null, endMs: null, label: 'Semua Tanggal' };
}

function getDateFilteredTickets(list) {
  const bounds = getActiveTicketDateBounds();
  if (bounds.startMs === null && bounds.endMs === null) {
    return (list || []).slice();
  }
  return (list || []).filter(t => {
    const ts = new Date(t.created_at || 0).getTime();
    if (!ts || Number.isNaN(ts)) return false;
    if (bounds.startMs !== null && ts < bounds.startMs) return false;
    if (bounds.endMs !== null && ts > bounds.endMs) return false;
    return true;
  });
}

function onTicketDatePresetChange() {
  const mode = document.getElementById('filterDatePreset')?.value || 'today';
  const wrap = document.getElementById('filterCustomDateWrap');
  const startEl = document.getElementById('filterTicketStartDate');
  const endEl = document.getElementById('filterTicketEndDate');

  if (mode === 'custom') {
    if (wrap) wrap.classList.remove('hidden');
    const todayYmd = formatLocalYmd(new Date());
    if (startEl && !startEl.value) startEl.value = todayYmd;
    if (endEl && !endEl.value) {
      endEl.value = startEl?.value || todayYmd;
      endEl.dataset.userEdited = 'false';
    }
  } else if (wrap) {
    wrap.classList.add('hidden');
  }

  renderTickets();
  loadStats();
}

function onTicketCustomDateChange(source) {
  const startEl = document.getElementById('filterTicketStartDate');
  const endEl = document.getElementById('filterTicketEndDate');
  if (source === 'end' && endEl) {
    endEl.dataset.userEdited = endEl.value ? 'true' : 'false';
  } else if (source === 'start' && startEl && endEl) {
    if (startEl.value && (endEl.dataset.userEdited !== 'true' || !endEl.value || endEl.value < startEl.value)) {
      endEl.value = startEl.value;
    }
  }
  renderTickets();
  loadStats();
}

function showAllTicketsWithBacklog() {
  const presetEl = document.getElementById('filterDatePreset');
  if (presetEl) {
    presetEl.value = 'all';
    onTicketDatePresetChange();
  }
}

// Load Tickets (uses lightweight summary mode to avoid re-downloading base64 photos)
async function loadTickets() {
  try {
    const res = await fetch('/api/tickets?summary=1');
    const rows = await res.json();
    if (res.ok && Array.isArray(rows)) {
      allTickets = applyCachedPhotosToList(rows);
      window._ticketsLoadedOnce = true;
    }
    renderTickets();
    loadStats();
    loadTechnicianTickets();
  } catch (err) {
    console.error('Failed to load tickets:', err);
  }
}

function computeTicketSlaMeta(t) {
  if (!t) {
    return { isOverdue: false, isPaused: false, badgeHtml: '', label: 'SLA -' };
  }
  const st = String(t.status || 'open').toLowerCase();
  const pausedMins = Number(t.paused_minutes || 0);
  if (st === 'resolved' || st === 'closed') {
    const breached = t.sla_status === 'breached' || (t.resolved_at && t.target_resolve_time && new Date(t.resolved_at) > new Date(t.target_resolve_time));
    return breached
      ? { isOverdue: false, isPaused: false, label: 'SLA Terlambat', badgeHtml: '<span class="inline-flex items-center px-2 py-0.5 rounded-full text-[9.5px] font-bold bg-amber-100 text-amber-800 border border-amber-200">⚠ SLA Terlambat</span>' }
      : { isOverdue: false, isPaused: false, label: 'SLA Tepat Waktu', badgeHtml: '<span class="inline-flex items-center px-2 py-0.5 rounded-full text-[9.5px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-200">✓ SLA Tepat Waktu</span>' };
  }
  if (st === 'pending') {
    const extraMin = t.pending_started_at ? Math.max(0, Math.round((Date.now() - new Date(t.pending_started_at).getTime()) / 60000)) : 0;
    const totalPause = pausedMins + extraMin;
    return {
      isOverdue: false,
      isPaused: true,
      label: `SLA Dijeda (${totalPause} mnt)`,
      badgeHtml: `<span class="inline-flex items-center px-2 py-0.5 rounded-full text-[9.5px] font-bold bg-purple-100 text-purple-800 border border-purple-200">⏸ SLA Dijeda (${totalPause}m)</span>`
    };
  }
  if (!t.target_resolve_time) {
    return { isOverdue: false, isPaused: false, label: 'SLA Aktif', badgeHtml: '' };
  }
  const diffMin = Math.round((new Date(t.target_resolve_time).getTime() - Date.now()) / 60000);
  if (diffMin < 0) {
    const overAbs = Math.abs(diffMin);
    const overText = overAbs >= 60 ? `${Math.floor(overAbs / 60)}j ${overAbs % 60}m` : `${overAbs}m`;
    return {
      isOverdue: true,
      isPaused: false,
      label: `Lewat SLA +${overText}`,
      badgeHtml: `<span class="inline-flex items-center px-2 py-0.5 rounded-full text-[9.5px] font-extrabold bg-rose-100 text-rose-700 border border-rose-300">⏰ Lewat SLA +${overText}</span>`
    };
  }
  const remText = diffMin >= 60 ? `${Math.floor(diffMin / 60)}j ${diffMin % 60}m` : `${diffMin}m`;
  if (diffMin <= 60) {
    return {
      isOverdue: false,
      isPaused: false,
      label: `Sisa SLA ${remText}`,
      badgeHtml: `<span class="inline-flex items-center px-2 py-0.5 rounded-full text-[9.5px] font-bold bg-amber-100 text-amber-800 border border-amber-300">⏳ Sisa ${remText}</span>`
    };
  }
  return {
    isOverdue: false,
    isPaused: false,
    label: `Target ${remText}`,
    badgeHtml: `<span class="inline-flex items-center px-2 py-0.5 rounded-full text-[9.5px] font-semibold bg-slate-100 text-slate-600">⏱ ${remText}</span>`
  };
}

function filterTicketsByOverdueSla() {
  filterOnlyOverdueSla = !filterOnlyOverdueSla;
  renderTickets();
}

function getFilteredTickets(list) {
  const search = (document.getElementById('filterSearch')?.value || '').trim().toLowerCase();
  const priority = document.getElementById('filterPriority')?.value || 'all';
  const ticketKind = document.getElementById('filterTicketKind')?.value || 'all';
  const roomId = document.getElementById('filterRoom')?.value || '';
  const sortBy = document.getElementById('filterSort')?.value || 'newest';

  const dateScoped = getDateFilteredTickets(list);
  const filtered = dateScoped.filter(t => {
    if (filterOnlyOverdueSla && !computeTicketSlaMeta(t).isOverdue) return false;
    if (ticketKind === 'sisrute' && !isSisruteTicket(t)) return false;
    if (ticketKind === 'kendala' && isSisruteTicket(t)) return false;
    if (priority && priority !== 'all' && t.priority !== priority) return false;
    if (roomId && String(t.room_id) !== String(roomId)) return false;
    if (search) {
      const hay = [t.ticket_no, t.title, t.description, t.room_name, t.category_name, t.asset_name, t.reporter_name, t.assigned_to_name]
        .map(v => String(v || '').toLowerCase())
        .join(' ');
      if (!hay.includes(search)) return false;
    }
    return true;
  });

  const priorityWeights = { critical: 1, high: 2, medium: 3, low: 4 };
  return filtered.sort((a, b) => {
    if (sortBy === 'priority') {
      const wa = priorityWeights[a.priority] || 4;
      const wb = priorityWeights[b.priority] || 4;
      if (wa !== wb) return wa - wb;
    }
    const ta = new Date(a.created_at || 0).getTime() || 0;
    const tb = new Date(b.created_at || 0).getTime() || 0;
    if (sortBy === 'oldest') {
      if (ta !== tb) return ta - tb;
      return Number(a.id || 0) - Number(b.id || 0);
    }
    if (tb !== ta) return tb - ta;
    return Number(b.id || 0) - Number(a.id || 0);
  });
}

function formatTicketCreatedDateTime(iso) {
  const d = new Date(iso);
  if (!iso || Number.isNaN(d.getTime())) {
    return { dateFormatted: '-', timeFormatted: '-', fullText: '-' };
  }
  const dateFormatted = d.toLocaleDateString('id-ID', { day: '2-digit', month: '2-digit', year: 'numeric' });
  const timeFormatted = d.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });
  return { dateFormatted, timeFormatted, fullText: `${dateFormatted} • ${timeFormatted} WIT` };
}

// Render Kanban, Desktop Table & Mobile Cards
function renderTickets() {
  const openList = document.getElementById('colOpenList');
  const assignedList = document.getElementById('colAssignedList');
  const progressList = document.getElementById('colProgressList');
  const resolvedList = document.getElementById('colResolvedList');
  const tableBody = document.getElementById('ticketsTableBody');
  const mobileCardContainer = document.getElementById('ticketsMobileCardContainer');

  if (openList) openList.innerHTML = '';
  if (assignedList) assignedList.innerHTML = '';
  if (progressList) progressList.innerHTML = '';
  if (resolvedList) resolvedList.innerHTML = '';
  if (tableBody) tableBody.innerHTML = '';
  if (mobileCardContainer) mobileCardContainer.innerHTML = '';

  const visibleTickets = getFilteredTickets(allTickets);
  const dateBounds = getActiveTicketDateBounds();
  const dateScopedTickets = getDateFilteredTickets(allTickets);
  window._lastRenderedLocalYmd = formatLocalYmd(new Date());
  let countOpen = 0, countAssigned = 0, countProgress = 0, countResolved = 0;

  const overdueBanner = document.getElementById('slaAlertBanner');
  const overdueText = document.getElementById('slaAlertText');
  if (overdueBanner && overdueText) {
    const overdueCount = (dateScopedTickets || []).filter(t => computeTicketSlaMeta(t).isOverdue).length;
    if (overdueCount > 0 || filterOnlyOverdueSla) {
      overdueText.textContent = filterOnlyOverdueSla
        ? `Menampilkan tiket melewati batas SLA (${overdueCount} tiket)`
        : `${overdueCount} tiket aktif telah melewati target waktu SLA!`;
      const btn = overdueBanner.querySelector('button');
      if (btn) btn.textContent = filterOnlyOverdueSla ? 'Tampilkan Semua' : 'Lihat Tiket Lewat SLA';
      overdueBanner.classList.remove('hidden');
    } else {
      overdueBanner.classList.add('hidden');
    }
  }

  const summaryTextEl = document.getElementById('ticketFilterSummaryText');
  if (summaryTextEl) {
    summaryTextEl.textContent = `${dateBounds.label} • ${visibleTickets.length} tiket`;
  }

  const backlogBtn = document.getElementById('ticketBacklogAlertBtn');
  const backlogTextEl = document.getElementById('ticketBacklogAlertText');
  if (backlogBtn && backlogTextEl) {
    const inScopeIds = new Set(dateScopedTickets.map(t => t.id));
    const olderActive = (allTickets || []).filter(t => !inScopeIds.has(t.id) && t.status !== 'resolved' && t.status !== 'closed');
    if (olderActive.length > 0 && dateBounds.mode !== 'all') {
      backlogTextEl.textContent = `⚠️ ${olderActive.length} tiket hari lalu belum selesai — Lihat Semua`;
      backlogBtn.classList.remove('hidden');
    } else {
      backlogBtn.classList.add('hidden');
    }
  }

  if (visibleTickets.length === 0) {
    const emptyHint = dateBounds.mode !== 'all'
      ? `Tidak ada tiket pada filter ${esc(dateBounds.label)}. <button type="button" onclick="showAllTicketsWithBacklog()" class="ml-1 underline font-bold text-sky-600">Tampilkan Semua Tanggal</button>`
      : 'Belum ada tiket yang sesuai dengan filter atau pencarian Anda.';
    if (tableBody) {
      tableBody.innerHTML = `
        <tr>
          <td colspan="10" class="p-8 text-center text-slate-400">
            <div class="text-3xl mb-2">📭</div>
            <p class="font-bold text-sm text-slate-700">Tidak Ada Data Tiket</p>
            <p class="text-xs text-slate-400 mt-1">${emptyHint}</p>
          </td>
        </tr>
      `;
    }
    if (mobileCardContainer) {
      mobileCardContainer.innerHTML = `
        <div class="p-8 text-center text-slate-400 bg-white">
          <div class="text-3xl mb-2">📭</div>
          <p class="font-bold text-sm text-slate-700">Tidak Ada Data Tiket</p>
          <p class="text-xs text-slate-400 mt-1">${emptyHint}</p>
        </div>
      `;
    }
  }

  visibleTickets.forEach(t => {
    const safeTicketNo = esc(t.ticket_no);
    const safeTitle = esc(t.title);
    const safeRoom = esc(t.room_name);
    const safeCategory = esc(t.category_name);
    const safeReporter = esc(t.reporter_name);
    const safeTechName = esc(t.assigned_to_name);
    const hasPhoto = Boolean(t.photo_url || t.has_photo);
    const hasProof = Boolean(t.proof_photo_url || t.has_proof);

    const priorityClasses = {
      critical: 'ticket-critical bg-rose-50/40 border-rose-200',
      high: 'ticket-high bg-orange-50/40 border-orange-200',
      medium: 'ticket-medium bg-amber-50/40 border-amber-200',
      low: 'ticket-low bg-sky-50/40 border-sky-200'
    }[t.priority] || 'bg-white border-slate-200';

    const mobileBorderAccent = {
      critical: 'border-l-4 border-l-rose-600',
      high: 'border-l-4 border-l-orange-500',
      medium: 'border-l-4 border-l-amber-500',
      low: 'border-l-4 border-l-sky-500'
    }[t.priority] || 'border-l-4 border-l-slate-300';

    const priorityBadge = {
      critical: '<span class="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-lg text-[10px] font-black bg-rose-600 text-white whitespace-nowrap shadow-sm">🚨 Kritis</span>',
      high: '<span class="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-lg text-[10px] font-bold bg-orange-500 text-white whitespace-nowrap shadow-sm">🔴 Tinggi</span>',
      medium: '<span class="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-lg text-[10px] font-bold bg-amber-500 text-white whitespace-nowrap shadow-sm">🟡 Sedang</span>',
      low: '<span class="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-lg text-[10px] font-bold bg-sky-500 text-white whitespace-nowrap shadow-sm">🟢 Rendah</span>'
    }[t.priority] || `<span class="px-2 py-0.5 rounded text-[10px] font-bold bg-slate-200 text-slate-700 whitespace-nowrap">${esc(t.priority)}</span>`;

    const statusBadge = {
      open: '<span class="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-bold bg-rose-100 text-rose-700 whitespace-nowrap"><span class="w-1.5 h-1.5 rounded-full bg-rose-500 animate-pulse"></span>Tiket Baru</span>',
      assigned: '<span class="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800 whitespace-nowrap"><span class="w-1.5 h-1.5 rounded-full bg-amber-500"></span>Diambil / Ditugaskan</span>',
      in_progress: '<span class="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-bold bg-sky-100 text-sky-800 whitespace-nowrap"><span class="w-1.5 h-1.5 rounded-full bg-sky-500 animate-pulse"></span>Sedang Diproses</span>',
      pending: '<span class="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-bold bg-purple-100 text-purple-800 whitespace-nowrap"><span class="w-1.5 h-1.5 rounded-full bg-purple-500"></span>Pending</span>',
      resolved: '<span class="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800 whitespace-nowrap">✓ Selesai</span>',
      closed: '<span class="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-bold bg-slate-100 text-slate-700 whitespace-nowrap">✓ Ditutup</span>'
    }[t.status] || `<span class="px-2.5 py-1 rounded-full text-[10px] font-bold bg-slate-100 text-slate-700 whitespace-nowrap">${esc(t.status)}</span>`;

    const { dateFormatted, timeFormatted, fullText: createdFullText } = formatTicketCreatedDateTime(t.created_at);

    const teamUi = buildTicketTeamUiMeta(t);
    const techBadge = teamUi.tableBadge;

    const slaMeta = computeTicketSlaMeta(t);
    const assetChip = t.asset_name
      ? `<span class="inline-flex items-center px-1.5 py-0.5 rounded bg-teal-50 text-teal-800 border border-teal-200 text-[9px] font-bold">💻 ${esc(t.asset_name)}</span>`
      : '';
    const attachmentChips =
      (hasPhoto ? '<span class="inline-flex items-center px-1.5 py-0.5 rounded bg-sky-100 text-sky-700 text-[9px] font-bold">📷 Foto</span>' : '') +
      (hasProof ? '<span class="inline-flex items-center px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-700 text-[9px] font-bold">✅ Bukti</span>' : '');

    // Card element for Kanban (Responsive across APK & Desktop)
    const card = document.createElement('div');
    card.className = `p-3.5 rounded-xl border bg-white shadow-sm hover:shadow-md transition cursor-pointer space-y-2 ${priorityClasses}`;
    card.onclick = () => openTicketModal(t.id);
    card.innerHTML = `
      <div class="flex flex-wrap items-center justify-between gap-1.5">
        <div class="flex items-center gap-1.5 min-w-0 flex-wrap">
          <span class="font-mono font-bold text-xs text-sky-700 truncate">${safeTicketNo}</span>
          ${attachmentChips}
        </div>
        <div class="shrink-0">${priorityBadge}</div>
      </div>
      <div class="flex flex-wrap items-center gap-1.5">
        <span class="ticket-date-chip">🕒 ${createdFullText}</span>
        ${slaMeta.badgeHtml}
      </div>
      <div>
        <h4 class="font-bold text-slate-800 text-xs line-clamp-2 leading-snug">${safeTitle}</h4>
        <p class="text-[11px] text-slate-500 font-semibold mt-1 flex items-center min-w-0">
          <i data-lucide="map-pin" class="w-3 h-3 mr-1 text-slate-400 shrink-0"></i>
          <span class="truncate">${safeRoom}</span>
        </p>
        ${assetChip ? `<div class="mt-1">${assetChip}</div>` : ''}
      </div>
      <div class="pt-2 border-t border-slate-100 flex flex-wrap items-center justify-between gap-1.5 text-[10px] text-slate-500">
        <span class="truncate max-w-[135px]">👤 ${safeReporter}</span>
        <div class="shrink-0">${teamUi.cardBadge}</div>
      </div>
    `;

    if (t.status === 'open') {
      if (openList) openList.appendChild(card);
      countOpen++;
    } else if (t.status === 'assigned') {
      if (assignedList) assignedList.appendChild(card);
      countAssigned++;
    } else if (t.status === 'in_progress' || t.status === 'pending') {
      if (progressList) progressList.appendChild(card);
      countProgress++;
    } else if (t.status === 'resolved' || t.status === 'closed') {
      if (resolvedList) resolvedList.appendChild(card);
      countResolved++;
    }

    // Append to Full Desktop/Tablet Table (aligned, zebra, compact)
    if (tableBody) {
      const tr = document.createElement('tr');
      tr.className = 'even:bg-slate-50/40 hover:bg-sky-50/60 cursor-pointer transition whitespace-nowrap border-b border-slate-100';
      tr.onclick = () => openTicketModal(t.id);
      tr.innerHTML = `
        <td class="px-3.5 py-3 font-mono font-bold text-sky-700 whitespace-nowrap text-xs align-middle">
          <div class="flex items-center gap-1.5">
            <span>${safeTicketNo}</span>
            ${attachmentChips}
          </div>
          ${slaMeta.badgeHtml ? `<div class="mt-1">${slaMeta.badgeHtml}</div>` : ''}
        </td>
        <td class="px-3.5 py-3 text-slate-500 whitespace-nowrap text-xs align-middle">
          <div class="font-bold text-slate-700 leading-tight">${dateFormatted}</div>
          <div class="text-[10px] text-slate-400 font-mono mt-0.5">${timeFormatted} WIT</div>
        </td>
        <td class="px-3.5 py-3 font-bold text-slate-800 whitespace-nowrap text-xs align-middle max-w-[180px] truncate" title="${safeRoom}">
          <span>🏥 ${safeRoom}</span>
          ${assetChip ? `<div class="mt-0.5">${assetChip}</div>` : ''}
        </td>
        <td class="px-3.5 py-3 whitespace-nowrap text-xs align-middle">
          <span class="px-2.5 py-1 bg-slate-100 text-slate-700 rounded-lg text-[10px] font-bold">${safeCategory}</span>
        </td>
        <td class="px-3.5 py-3 whitespace-nowrap text-xs align-middle">${priorityBadge}</td>
        <td class="px-3.5 py-3 text-slate-700 whitespace-nowrap text-xs font-semibold align-middle max-w-[130px] truncate" title="${safeReporter}">${safeReporter}</td>
        <td class="px-3.5 py-3 text-slate-800 text-xs max-w-[220px] truncate font-medium align-middle" title="${safeTitle}">${safeTitle}</td>
        <td class="px-3.5 py-3 whitespace-nowrap text-xs align-middle">${techBadge}</td>
        <td class="px-3.5 py-3 whitespace-nowrap text-xs align-middle">${statusBadge}</td>
        <td class="px-3.5 py-3 text-center whitespace-nowrap text-xs align-middle">
          <button onclick="event.stopPropagation(); openTicketModal(${t.id})" class="px-3 py-1.5 bg-sky-600 hover:bg-sky-700 text-white rounded-xl text-xs font-bold transition shadow-sm inline-flex items-center space-x-1 active:scale-95">
            <i data-lucide="eye" class="w-3.5 h-3.5"></i>
            <span>Buka</span>
          </button>
        </td>
      `;
      tableBody.appendChild(tr);
    }

    // Append to Mobile Card List (APK & Mobile Web)
    if (mobileCardContainer) {
      const mCard = document.createElement('div');
      mCard.className = `p-3.5 sm:p-4 bg-white hover:bg-sky-50/40 transition cursor-pointer space-y-2.5 active:bg-slate-50 border-b border-slate-100 ${mobileBorderAccent}`;
      mCard.onclick = () => openTicketModal(t.id);
      mCard.innerHTML = `
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="flex items-center flex-wrap gap-1.5 min-w-0">
            <span class="font-mono font-bold text-sky-700 text-xs">${safeTicketNo}</span>
            ${attachmentChips}
          </div>
          <div class="shrink-0">
            ${statusBadge}
          </div>
        </div>

        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="flex flex-wrap items-center gap-1.5">
            <span class="ticket-date-chip">🕒 ${createdFullText}</span>
            ${slaMeta.badgeHtml}
          </div>
          <div class="shrink-0">
            ${priorityBadge}
          </div>
        </div>

        <div class="flex flex-wrap items-center gap-1.5 min-w-0 font-bold text-slate-800 text-sm">
          <span class="text-base shrink-0">🏥</span>
          <span class="truncate">${safeRoom}</span>
          ${assetChip}
        </div>

        <div class="bg-slate-50 p-2.5 rounded-xl border border-slate-100 text-xs text-slate-700 font-medium leading-relaxed">
          <span class="text-slate-400 text-[10px] block font-bold uppercase tracking-wider mb-0.5">Uraian Kendala:</span>
          <p class="line-clamp-2">${safeTitle}</p>
        </div>

        <div class="flex flex-wrap items-center justify-between gap-2 pt-1.5 border-t border-slate-100 text-xs">
          <div class="flex items-center space-x-1.5 text-slate-500 text-[11px] min-w-0">
            <span class="font-semibold text-slate-700 truncate max-w-[115px]">👤 ${safeReporter}</span>
            <span class="text-slate-300">•</span>
            <span class="text-slate-500 truncate max-w-[95px]">${safeCategory}</span>
          </div>
          <div class="flex items-center space-x-1.5 shrink-0">
            ${techBadge}
            <button onclick="event.stopPropagation(); openTicketModal(${t.id})" class="px-3 py-1 bg-sky-600 hover:bg-sky-700 text-white rounded-lg text-xs font-bold transition shadow-sm">
              Buka
            </button>
          </div>
        </div>
      `;
      mobileCardContainer.appendChild(mCard);
    }
  });

  const countOpenEl = document.getElementById('colCountOpen');
  const countAssignedEl = document.getElementById('colCountAssigned');
  const countProgressEl = document.getElementById('colCountProgress');
  const countResolvedEl = document.getElementById('colCountResolved');
  const badgeOpenCountEl = document.getElementById('badgeOpenCount');

  if (countOpenEl) countOpenEl.textContent = countOpen;
  if (countAssignedEl) countAssignedEl.textContent = countAssigned;
  if (countProgressEl) countProgressEl.textContent = countProgress;
  if (countResolvedEl) countResolvedEl.textContent = countResolved;
  if (badgeOpenCountEl) {
    const allOpenCount = (allTickets || []).filter(t => t.status === 'open').length;
    badgeOpenCountEl.textContent = allOpenCount;
  }

  lucide.createIcons();
}

const DEFAULT_BUILDING_OPTIONS = [
  'Gedung Rawat Jalan',
  'Gedung Rawat Inap',
  'Gedung Utama',
  'Gedung Penunjang',
  'Gedung Rawat Khusus',
  'Gedung Bedah',
  'Gedung VIP',
  'Gedung Kebidanan / PONEK',
  'Gedung IGD',
  'Gedung Administrasi',
  'Gedung Manajemen'
];

function getKnownBuildingNames() {
  const seen = new Map();
  DEFAULT_BUILDING_OPTIONS.forEach(b => {
    const clean = String(b || '').trim();
    if (clean) seen.set(clean.toLowerCase(), clean);
  });
  (Array.isArray(allRooms) ? allRooms : []).forEach(r => {
    const clean = String(r.building || '').trim();
    if (clean && !seen.has(clean.toLowerCase())) {
      seen.set(clean.toLowerCase(), clean);
    }
  });
  return Array.from(seen.values());
}

function populateBuildingOptions() {
  const known = getKnownBuildingNames();
  const roomsList = Array.isArray(allRooms) ? allRooms : [];
  const datalist = document.getElementById('buildingSuggestions');
  if (datalist) {
    datalist.innerHTML = known.map(b => `<option value="${esc(b)}"></option>`).join('');
  }

  const filterSelect = document.getElementById('roomBuildingFilter');
  if (filterSelect) {
    const prev = filterSelect.value || '';
    const dbBuildings = Array.from(new Set(roomsList.map(r => String(r.building || '').trim()).filter(Boolean)))
      .sort((a, b) => a.localeCompare(b, 'id'));
    filterSelect.innerHTML = '<option value="">🏢 Semua Gedung RSUD</option>';
    dbBuildings.forEach(b => {
      const opt = document.createElement('option');
      opt.value = b;
      opt.textContent = `🏢 ${b}`;
      filterSelect.appendChild(opt);
    });
    if (prev && dbBuildings.includes(prev)) filterSelect.value = prev;
  }
}

function openFilteredQrPage() {
  const b = (document.getElementById('roomBuildingFilter')?.value || '').trim();
  const target = b ? `/qrcodes.html?building=${encodeURIComponent(b)}` : '/qrcodes.html';
  if (window.Capacitor?.isNativePlatform?.()) {
    window.location.href = target;
  } else {
    window.open(target, '_blank');
  }
}

// Load Rooms Master & Filter Options
async function loadRoomsMaster() {
  try {
    const res = await fetch('/api/rooms');
    const data = await res.json();
    if (!res.ok || !Array.isArray(data)) {
      throw new Error((data && data.error) || 'Gagal memuat daftar ruangan');
    }
    allRooms = data;

    // Filter dropdown (preserve current filter selection)
    const filterSelect = document.getElementById('filterRoom');
    const prevSelected = filterSelect ? filterSelect.value : '';
    if (filterSelect) {
      filterSelect.innerHTML = '<option value="">Semua Ruangan RSUD</option>';
      allRooms.forEach(r => {
        const opt = document.createElement('option');
        opt.value = String(r.id);
        opt.textContent = r.building ? `${r.name} (${r.building})` : r.name;
        filterSelect.appendChild(opt);
      });
      if (prevSelected) filterSelect.value = prevSelected;
    }

    populateBuildingOptions();
    renderRoomsGrid();
  } catch (err) {
    console.error('Failed to load rooms:', err);
  }
}

function renderRoomsGrid() {
  const roomsGrid = document.getElementById('roomsGrid');
  if (!roomsGrid) return;
  roomsGrid.innerHTML = '';

  if (!allRooms || allRooms.length === 0) {
    roomsGrid.innerHTML = `
      <div class="col-span-full py-12 px-4 text-center bg-white rounded-2xl border-2 border-dashed border-slate-200">
        <div class="w-14 h-14 bg-sky-50 text-sky-600 rounded-2xl flex items-center justify-center mx-auto mb-3 text-2xl font-bold shadow-sm">
          🏢
        </div>
        <h3 class="font-bold text-slate-800 text-sm">Belum Ada Data Ruangan / Unit</h3>
        <p class="text-xs text-slate-400 mt-1 max-w-sm mx-auto">Semua data unit lama telah dibersihkan. Anda sekarang dapat menambahkan unit/ruangan RSUD Labuha baru dari nol.</p>
        <button onclick="openAddRoomModal()" class="mt-4 px-4 py-2.5 bg-gradient-to-r from-sky-600 to-teal-600 text-white font-bold rounded-xl text-xs transition inline-flex items-center space-x-1.5 shadow-md shadow-sky-600/20 active:scale-95">
          <i data-lucide="plus-circle" class="w-4 h-4"></i>
          <span>Tambah Unit Pertama</span>
        </button>
      </div>
    `;
    lucide.createIcons();
    return;
  }

  const q = (document.getElementById('roomSearchInput')?.value || '').trim().toLowerCase();
  const bFilter = (document.getElementById('roomBuildingFilter')?.value || '').trim();
  const filtered = allRooms.filter(r => {
    if (bFilter && String(r.building || '').trim() !== bFilter) return false;
    if (!q) return true;
    const hay = `${r.name || ''} ${r.code || ''} ${r.building || ''} ${r.floor || ''}`.toLowerCase();
    return hay.includes(q);
  });

  if (filtered.length === 0) {
    roomsGrid.innerHTML = `
      <div class="col-span-full py-10 px-4 text-center bg-white rounded-2xl border border-dashed border-slate-200">
        <p class="text-xs font-bold text-slate-600">Tidak ada unit yang cocok dengan pencarian/filter gedung.</p>
        <button onclick="document.getElementById('roomSearchInput').value=''; document.getElementById('roomBuildingFilter').value=''; renderRoomsGrid();" class="mt-3 px-3.5 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg text-xs font-bold transition">Tampilkan Semua Unit</button>
      </div>
    `;
    return;
  }

  filtered.forEach(r => {
    const card = document.createElement('div');
    card.className = 'bg-white p-4 rounded-2xl border border-slate-200 shadow-sm flex flex-col justify-between space-y-3';
    card.innerHTML = `
      <div>
        <div class="flex items-center justify-between gap-1">
          <span class="text-[10px] font-mono font-bold bg-slate-100 text-slate-700 px-2 py-0.5 rounded">${esc(r.code)}</span>
          <span class="text-[10px] text-slate-400 font-semibold truncate">${esc(r.floor || 'Lantai 1')}</span>
        </div>
        <h4 class="font-bold text-slate-800 text-xs mt-2 leading-snug">${esc(r.name)}</h4>
        <p class="text-[11px] font-semibold text-sky-700 mt-1 flex items-center gap-1">
          <i data-lucide="building-2" class="w-3 h-3 shrink-0"></i>
          <span class="truncate">${esc(r.building || 'Gedung RSUD')}</span>
        </p>
      </div>
      <div class="pt-3 border-t border-slate-100 flex items-center justify-between gap-1">
        <div class="flex items-center flex-wrap gap-1">
          <a href="/lapor.html?room=${encodeURIComponent(r.code)}&id=${r.id}" target="_blank" class="text-[11px] text-sky-600 font-bold hover:underline flex items-center px-1.5 py-0.5">
            <i data-lucide="external-link" class="w-3 h-3 mr-1"></i> Form
          </a>
          <button onclick="previewRoomQR(${r.id})" class="px-2 py-1 bg-slate-100 hover:bg-slate-200 rounded-md text-[10px] font-bold text-slate-700 transition" title="Preview & Unduh QR">
            QR
          </button>
          <button onclick="printSingleRoomQR(${r.id})" class="px-2 py-1 bg-sky-50 hover:bg-sky-100 text-sky-700 border border-sky-200 rounded-md text-[10px] font-bold transition inline-flex items-center gap-1" title="Cetak Stiker Unit Ini">
            <i data-lucide="printer" class="w-3 h-3"></i>
            <span>Cetak</span>
          </button>
        </div>
        <div class="flex items-center space-x-0.5 shrink-0">
          <button onclick="openEditRoomModal(${r.id})" class="p-1.5 text-slate-400 hover:text-sky-600 hover:bg-sky-50 rounded-lg transition" title="Edit Unit">
            <i data-lucide="pencil" class="w-3.5 h-3.5"></i>
          </button>
          <button onclick="deleteRoomById(${r.id})" class="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition" title="Hapus Unit">
            <i data-lucide="trash-2" class="w-3.5 h-3.5"></i>
          </button>
        </div>
      </div>
    `;
    roomsGrid.appendChild(card);
  });
  lucide.createIcons();
}

// Auto-generate standardized room/unit code based on room name & sequence
function generateAutoRoomCode(name) {
  if (!name || !name.trim()) return '';
  const clean = name.trim().toUpperCase();

  let prefix = 'UNIT';
  if (clean.includes('POLI') || clean.includes('KLINIK')) {
    prefix = 'POLI';
  } else if (clean.includes('IGD') || clean.includes('UGD') || clean.includes('DARURAT')) {
    prefix = 'UGD';
  } else if (clean.includes('INAP') || clean.includes('BANGSAL') || clean.includes('RUANG RAWAT')) {
    prefix = 'INAP';
  } else if (clean.includes('ICU') || clean.includes('ICCU') || clean.includes('NICU') || clean.includes('PICU')) {
    prefix = 'ICU';
  } else if (clean.includes('LAB') || clean.includes('PATOLOGI')) {
    prefix = 'LAB';
  } else if (clean.includes('FARMASI') || clean.includes('APOTEK') || clean.includes('OBAT')) {
    prefix = 'FAR';
  } else if (clean.includes('RAD') || clean.includes('RONTGEN')) {
    prefix = 'RAD';
  } else if (clean.includes('BEDAH') || clean.includes('OPERASI') || clean.includes(' OK ') || clean.endsWith(' OK') || clean.startsWith('OK ')) {
    prefix = 'OK';
  } else if (clean.includes('GIZI') || clean.includes('DAPUR')) {
    prefix = 'GIZI';
  } else if (clean.includes('REKAM MEDIS') || clean.includes(' RM ') || clean.startsWith('RM ')) {
    prefix = 'RM';
  } else if (clean.includes('ADMIN') || clean.includes(' TU ') || clean.includes('MANAJEMEN') || clean.includes('DIREKSI')) {
    prefix = 'ADM';
  } else if (clean.includes('IT') || clean.includes('SIMRS') || clean.includes('SERVER')) {
    prefix = 'IT';
  } else {
    const words = clean.split(/\s+/).filter(w => w.length > 0);
    if (words.length >= 2) {
      prefix = (words[0].substring(0, 2) + words[1].substring(0, 2)).toUpperCase();
    } else {
      prefix = clean.replace(/[^A-Z0-9]/g, '').substring(0, 4) || 'UNIT';
    }
  }

  let maxNum = 0;
  (allRooms || []).forEach(r => {
    if (r.code && r.code.toUpperCase().startsWith(prefix + '-')) {
      const parts = r.code.toUpperCase().split('-');
      const num = parseInt(parts[1], 10);
      if (!isNaN(num) && num > maxNum) maxNum = num;
    }
  });

  const nextNum = String(maxNum + 1).padStart(2, '0');
  return prefix + '-' + nextNum;
}

function onRoomNameInput(val) {
  const editId = document.getElementById('editRoomId')?.value;
  if (!editId) {
    const codeEl = document.getElementById('newRoomCode');
    if (codeEl) {
      codeEl.value = generateAutoRoomCode(val);
      codeEl.readOnly = true;
    }
  }
}

// Modal Tambah / Edit Ruangan / Unit
function openAddRoomModal() {
  populateBuildingOptions();
  document.getElementById('editRoomId').value = '';
  document.getElementById('roomModalTitle').textContent = 'Tambah Ruangan / Unit RSUD';
  document.getElementById('addRoomForm').reset();
  const codeEl = document.getElementById('newRoomCode');
  if (codeEl) {
    codeEl.value = '';
    codeEl.readOnly = true;
  }
  document.getElementById('addRoomModal').classList.remove('hidden');
  document.getElementById('newRoomName').focus();
  lucide.createIcons();
}

function openEditRoomModal(roomId) {
  const room = allRooms.find(r => r.id === roomId);
  if (!room) return;

  populateBuildingOptions();
  document.getElementById('editRoomId').value = room.id;
  document.getElementById('roomModalTitle').textContent = 'Edit Ruangan / Unit RSUD';
  document.getElementById('newRoomName').value = room.name;
  const codeEl = document.getElementById('newRoomCode');
  if (codeEl) {
    codeEl.value = room.code;
    codeEl.readOnly = true;
  }
  document.getElementById('newRoomBuilding').value = room.building || '';
  document.getElementById('newRoomFloor').value = room.floor || '';
  document.getElementById('newRoomPic').value = room.pic_name || '';
  document.getElementById('newRoomPhone').value = room.pic_phone || '';

  document.getElementById('addRoomModal').classList.remove('hidden');
  document.getElementById('newRoomName').focus();
  lucide.createIcons();
}

function closeAddRoomModal() {
  document.getElementById('addRoomModal').classList.add('hidden');
  document.getElementById('editRoomId').value = '';
  document.getElementById('addRoomForm').reset();
}

async function submitAddRoom(e) {
  e.preventDefault();
  const editId = document.getElementById('editRoomId').value;
  const name = document.getElementById('newRoomName').value.trim();
  const code = document.getElementById('newRoomCode').value.trim().toUpperCase();
  const building = (document.getElementById('newRoomBuilding').value || '').trim();
  const floor = document.getElementById('newRoomFloor').value.trim();
  const pic_name = document.getElementById('newRoomPic').value.trim();
  const pic_phone = document.getElementById('newRoomPhone').value.trim();

  if (!name || !code) {
    Swal.fire('Peringatan', 'Nama dan Kode Ruangan wajib diisi', 'warning');
    return;
  }

  try {
    let res;
    if (editId) {
      res = await fetch(`/api/rooms/${editId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, code, building, floor, pic_name, pic_phone })
      });
    } else {
      res = await fetch('/api/rooms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, code, building, floor, pic_name, pic_phone })
      });
    }

    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Gagal menyimpan ruangan');

    Swal.fire({
      icon: 'success',
      title: editId ? 'Ruangan Berhasil Diperbarui!' : 'Ruangan Berhasil Ditambahkan!',
      text: `${name} telah terdaftar dan QR Code otomatis siap digunakan.`,
      timer: 2000,
      showConfirmButton: false
    });

    closeAddRoomModal();
    await loadRoomsMaster();
  } catch (err) {
    Swal.fire('Error', err.message, 'error');
  }
}

function deleteRoomById(roomId) {
  const room = (allRooms || []).find(r => r.id === roomId);
  return deleteRoom(roomId, room ? room.name : 'Ruangan Ini');
}

async function deleteRoom(roomId, roomName) {
  const result = await Swal.fire({
    title: 'Hapus Ruangan / Unit?',
    text: `Apakah Anda yakin ingin menghapus "${roomName}"? Data unit akan terhapus langsung dari database Supabase.`,
    icon: 'warning',
    showCancelButton: true,
    confirmButtonColor: '#dc2626',
    cancelButtonColor: '#64748b',
    confirmButtonText: 'Ya, Hapus Permanen',
    cancelButtonText: 'Batal'
  });

  if (result.isConfirmed) {
    try {
      const res = await fetch(`/api/rooms/${roomId}`, { method: 'DELETE' });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || 'Gagal menghapus ruangan');
      }

      Swal.fire('Terhapus', 'Ruangan berhasil dihapus dari database', 'success');
      await loadRoomsMaster();
    } catch (err) {
      Swal.fire('Error', err.message, 'error');
    }
  }
}

// ================= USER MANAGEMENT =================
let allUsersData = [];

async function loadUsers() {
  const tbody = document.getElementById('usersTableBody');
  try {
    const res = await fetch('/api/users');
    const data = await res.json();
    if (!res.ok || !Array.isArray(data)) {
      throw new Error((data && data.error) || 'Gagal mengambil daftar pengguna');
    }
    allUsersData = data;

    if (!tbody) return;
    tbody.innerHTML = '';

    if (allUsersData.length === 0) {
      tbody.innerHTML = `
        <tr>
          <td colspan="7" class="p-8 text-center text-slate-400 text-xs">
            Belum ada akun pengguna aktif di database Supabase.
          </td>
        </tr>
      `;
      return;
    }

    allUsersData.forEach(u => {
      const roleBadge = {
        koordinator: '<span class="bg-indigo-100 text-indigo-700 font-bold px-2.5 py-1 rounded-lg text-[10px] whitespace-nowrap inline-block">Koordinator IT</span>',
        kepala_it: '<span class="bg-indigo-100 text-indigo-700 font-bold px-2.5 py-1 rounded-lg text-[10px] whitespace-nowrap inline-block">Koordinator IT</span>',
        superadmin: '<span class="bg-indigo-100 text-indigo-700 font-bold px-2.5 py-1 rounded-lg text-[10px] whitespace-nowrap inline-block">Koordinator IT</span>',
        teknisi: '<span class="bg-emerald-100 text-emerald-700 font-bold px-2.5 py-1 rounded-lg text-[10px] whitespace-nowrap inline-block">Teknisi IT</span>'
      }[u.role] || `<span class="bg-slate-100 text-slate-700 font-bold px-2.5 py-1 rounded-lg text-[10px] whitespace-nowrap inline-block">${esc(u.role)}</span>`;

      const isActive = u.is_active === undefined || u.is_active === null || u.is_active === 1 || u.is_active === true;
      const statusBadge = isActive
        ? '<span class="text-emerald-600 font-bold whitespace-nowrap">● Aktif</span>'
        : '<span class="text-rose-500 font-bold whitespace-nowrap">● Nonaktif</span>';

      const cleanDigits = u.phone ? String(u.phone).replace(/\D/g, '') : '';
      const tr = document.createElement('tr');
      tr.className = 'even:bg-slate-50/40 hover:bg-sky-50/50 transition whitespace-nowrap';
      tr.innerHTML = `
        <td class="px-3.5 py-3 font-bold text-slate-800 align-middle">${esc(u.name)}</td>
        <td class="px-3.5 py-3 font-mono text-slate-600 font-bold align-middle">${esc(u.username)}</td>
        <td class="px-3.5 py-3 align-middle">${roleBadge}</td>
        <td class="px-3.5 py-3 font-mono text-slate-700 align-middle">${u.phone ? `<a href="https://wa.me/${cleanDigits}" target="_blank" class="text-emerald-600 font-bold hover:underline inline-flex items-center"><i data-lucide="message-circle" class="w-3 h-3 mr-1"></i>${esc(u.phone)}</a>` : '-'}</td>
        <td class="px-3.5 py-3 text-slate-600 align-middle">${esc(u.specialization || '-')}</td>
        <td class="px-3.5 py-3 text-xs align-middle">${statusBadge}</td>
        <td class="px-3.5 py-3 text-center align-middle">
          <div class="flex items-center justify-center space-x-1.5">
            <button onclick="openEditUserModal(${u.id})" class="p-1.5 text-slate-400 hover:text-sky-600 hover:bg-sky-50 rounded-lg transition" title="Edit Akun">
              <i data-lucide="pencil" class="w-3.5 h-3.5"></i>
            </button>
            <button onclick="deleteUserById(${u.id})" class="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition" title="Hapus Akun">
              <i data-lucide="user-x" class="w-3.5 h-3.5"></i>
            </button>
          </div>
        </td>
      `;
      tbody.appendChild(tr);
    });

    lucide.createIcons();
  } catch (err) {
    console.error('Failed to load users:', err);
    if (tbody && (!allUsersData || allUsersData.length === 0)) {
      tbody.innerHTML = `
        <tr>
          <td colspan="7" class="p-6 text-center text-rose-500 text-xs">
            Gagal memuat data akun IT: ${esc(err.message || 'Cek koneksi internet')}.
            <button type="button" onclick="loadUsers()" class="ml-2 px-2.5 py-1 bg-sky-600 text-white rounded-lg font-bold">Muat Ulang</button>
          </td>
        </tr>
      `;
    }
  }
}

function openAddUserModal() {
  document.getElementById('editUserId').value = '';
  document.getElementById('userModalTitle').textContent = 'Tambah Akun Pengguna IT';
  document.getElementById('userUsername').disabled = false;
  document.getElementById('userPassword').required = true;
  document.getElementById('pwdReqSpan').classList.remove('hidden');
  document.getElementById('pwdHint').classList.add('hidden');
  document.getElementById('userForm').reset();
  document.getElementById('userModal').classList.remove('hidden');
  document.getElementById('userFullName').focus();
  lucide.createIcons();
}

function openEditUserModal(userId) {
  const user = allUsersData.find(u => u.id === userId);
  if (!user) return;

  document.getElementById('editUserId').value = user.id;
  document.getElementById('userModalTitle').textContent = 'Edit Akun: ' + user.name;
  document.getElementById('userFullName').value = user.name;
  document.getElementById('userUsername').value = user.username;
  document.getElementById('userUsername').disabled = false;
  document.getElementById('userRole').value = (user.role === 'koordinator' || user.role === 'kepala_it' || user.role === 'superadmin') ? 'koordinator' : 'teknisi';
  document.getElementById('userPassword').value = '';
  document.getElementById('userPassword').required = false;
  document.getElementById('pwdReqSpan').classList.add('hidden');
  document.getElementById('pwdHint').classList.remove('hidden');
  document.getElementById('userPhone').value = user.phone || '';
  document.getElementById('userEmail').value = user.email || '';
  document.getElementById('userSpecialization').value = user.specialization || '';

  document.getElementById('userModal').classList.remove('hidden');
  document.getElementById('userFullName').focus();
  lucide.createIcons();
}

function closeUserModal() {
  document.getElementById('userModal').classList.add('hidden');
  document.getElementById('editUserId').value = '';
  document.getElementById('userForm').reset();
}

async function submitUserForm(e) {
  e.preventDefault();
  const editId = document.getElementById('editUserId').value;
  const name = document.getElementById('userFullName').value.trim();
  const username = document.getElementById('userUsername').value.trim();
  const role = document.getElementById('userRole').value;
  const password = document.getElementById('userPassword').value;
  const phone = document.getElementById('userPhone').value.trim();
  const email = document.getElementById('userEmail').value.trim();
  const specialization = document.getElementById('userSpecialization').value.trim();

  if (!name || (!editId && (!username || !password))) {
    Swal.fire('Peringatan', 'Data wajib belum lengkap', 'warning');
    return;
  }

  try {
    let res;
    if (editId) {
      res = await fetch(`/api/users/${editId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, username, role, phone, email, specialization, password })
      });
    } else {
      res = await fetch('/api/users', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, username, role, password, phone, email, specialization })
      });
    }

    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Gagal menyimpan akun');

    Swal.fire({
      icon: 'success',
      title: editId ? 'Akun Diperbarui!' : 'Akun Berhasil Dibuat!',
      text: `${name} telah tersimpan di sistem.`,
      timer: 2000,
      showConfirmButton: false
    });

    closeUserModal();
    await loadUsers();
    await loadTechnicians();
  } catch (err) {
    Swal.fire('Error', err.message, 'error');
  }
}

function deleteUserById(userId) {
  const user = (allUsersData || []).find(u => u.id === userId);
  return deleteUser(userId, user ? user.name : 'Pengguna Ini');
}

async function deleteUser(userId, userName) {
  const result = await Swal.fire({
    title: 'Hapus Akun Pengguna?',
    text: `Apakah Anda yakin ingin menghapus akun "${userName}"? Data akun akan terhapus langsung dari database Supabase.`,
    icon: 'warning',
    showCancelButton: true,
    confirmButtonColor: '#dc2626',
    cancelButtonColor: '#64748b',
    confirmButtonText: 'Ya, Hapus Permanen',
    cancelButtonText: 'Batal'
  });

  if (result.isConfirmed) {
    try {
      const res = await fetch(`/api/users/${userId}`, { method: 'DELETE' });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || 'Gagal menghapus pengguna');
      }

      Swal.fire('Terhapus', 'Akun pengguna berhasil dihapus dari database', 'success');
      await loadUsers();
      await loadTechnicians();
    } catch (err) {
      Swal.fire('Error', err.message, 'error');
    }
  }
}

async function fetchSingleRoomQr(roomId) {
  const res = await fetch(`/api/rooms/${roomId}/qr`);
  const data = await res.json();
  if (!res.ok || !data.room) {
    throw new Error(data.error || 'Gagal memuat QR unit');
  }
  return Object.assign({}, data.room, {
    qrDataUrl: data.qrDataUrl,
    reportUrl: data.reportUrl
  });
}

async function printSingleRoomQR(roomId) {
  try {
    const stickerRoom = await fetchSingleRoomQr(roomId);
    if (typeof window.printRoomStickersHtml === 'function') {
      await window.printRoomStickersHtml([stickerRoom], `Stiker QR - ${stickerRoom.name}`);
    } else {
      window.open(`/qrcodes.html?room_id=${encodeURIComponent(roomId)}`, '_blank');
    }
  } catch (err) {
    console.error(err);
    Swal.fire('Gagal Mencetak QR', err.message || 'Tidak dapat memuat QR ruangan', 'error');
  }
}

async function downloadRoomQR(roomId) {
  try {
    const stickerRoom = await fetchSingleRoomQr(roomId);
    const filename = `QR-${stickerRoom.code || 'UNIT'}-${stickerRoom.name || 'RSUD'}.png`;
    if (typeof window.downloadQrPng === 'function') {
      const res = await window.downloadQrPng(stickerRoom.qrDataUrl, filename);
      if (res?.native) {
        Swal.fire({
          icon: 'success',
          title: 'QR PNG Tersimpan',
          text: `File ${res.filename} berhasil disimpan di perangkat.`,
          timer: 1800,
          showConfirmButton: false
        });
      }
    }
  } catch (err) {
    console.error(err);
    Swal.fire('Gagal Unduh QR', err.message || 'Tidak dapat mengunduh QR PNG', 'error');
  }
}

// Preview single room QR Code
async function previewRoomQR(roomId) {
  try {
    const item = await fetchSingleRoomQr(roomId);
    const buildingBadge = esc(item.building || 'Gedung RSUD Labuha') + (item.floor ? ` • ${esc(item.floor)}` : '');
    Swal.fire({
      title: esc(item.name),
      html: `
        <div class="inline-block px-3 py-1 rounded-full bg-sky-50 border border-sky-200 text-sky-800 text-[11px] font-bold mb-2">
          🏢 ${buildingBadge}
        </div>
        <img src="${item.qrDataUrl}" alt="${esc(item.code)}" class="w-48 h-48 mx-auto rounded-xl border border-slate-200 p-2 my-1 shadow-sm">
        <p class="text-xs text-slate-600 font-mono font-bold mt-1">${esc(item.code)}</p>
        <p class="text-[11px] text-slate-500 mt-2">Scan QR Code ini untuk membuka formulir pelaporan khusus unit ini.</p>
        <div class="mt-4 flex flex-wrap justify-center gap-2">
          <button type="button" onclick="printSingleRoomQR(${item.id})" class="px-3.5 py-2 bg-sky-600 hover:bg-sky-700 text-white rounded-xl text-xs font-bold transition shadow-sm">
            🖨️ Cetak Stiker Unit Ini
          </button>
          <button type="button" onclick="downloadRoomQR(${item.id})" class="px-3.5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold transition shadow-sm">
            ⬇️ Download PNG
          </button>
        </div>
      `,
      confirmButtonText: 'Tutup',
      confirmButtonColor: '#475569'
    });
  } catch (err) {
    console.error(err);
    Swal.fire('Error', err.message || 'Gagal memuat QR Code ruangan', 'error');
  }
}

function renderTechniciansViews() {
  const select = document.getElementById('modalAssignTech');
  if (select) {
    const curVal = select.value;
    select.innerHTML = '<option value="">-- Pilih Petugas / Teknisi IT --</option>';
    (allTechnicians || []).forEach(t => {
      const roleLabel = (t.role === 'koordinator' || t.role === 'kepala_it' || t.role === 'superadmin') ? 'Koordinator IT' : 'Teknisi IT';
      const isSelf = activeUser && (activeUser.id === t.id || activeUser.username === t.username) ? ' [Akun Anda]' : '';
      select.innerHTML += `<option value="${t.id}" ${String(t.id) === String(curVal) ? 'selected' : ''}>${esc(t.name)} (${roleLabel})${isSelf} - ${t.active_tickets || 0} aktif</option>`;
    });
  }

  const claimCollabSel = document.getElementById('modalClaimCollabSelect');
  if (claimCollabSel) {
    const curClaimVal = claimCollabSel.value;
    claimCollabSel.innerHTML = '<option value="">-- Sendiri dulu (bisa tambah rekan nanti) --</option>';
    (allTechnicians || []).forEach(t => {
      if (activeUser && Number(t.id) === Number(activeUser.id)) return;
      const roleLabel = (t.role === 'koordinator' || t.role === 'kepala_it' || t.role === 'superadmin') ? 'Koordinator IT' : 'Teknisi IT';
      claimCollabSel.innerHTML += `<option value="${t.id}" ${String(t.id) === String(curClaimVal) ? 'selected' : ''}>${esc(t.name)} (${roleLabel}) - ${t.active_tickets || 0} aktif</option>`;
    });
  }

  populateCollabTechDropdown(selectedTicketForModal);

  const tbody = document.getElementById('techLeaderboardBody');
  if (tbody) {
    tbody.innerHTML = '';
    if (!allTechnicians || allTechnicians.length === 0) {
      tbody.innerHTML = `
        <tr>
          <td colspan="4" class="p-6 text-center text-slate-400 text-xs">Belum ada data teknisi IT aktif.</td>
        </tr>
      `;
    } else {
      allTechnicians.forEach(t => {
        const tr = document.createElement('tr');
        tr.className = 'even:bg-slate-50/40 whitespace-nowrap hover:bg-sky-50/50 transition';
        tr.innerHTML = `
          <td class="px-3.5 py-3 font-bold text-slate-800 whitespace-nowrap align-middle">${esc(t.name)} <span class="text-[10px] text-slate-400 font-mono">(@${esc(t.username)})</span></td>
          <td class="px-3.5 py-3 text-slate-500 whitespace-nowrap align-middle">${esc(t.specialization || ((t.role === 'koordinator' || t.role === 'kepala_it' || t.role === 'superadmin') ? 'Koordinator SIMRS' : 'Teknisi IT'))}</td>
          <td class="px-3.5 py-3 font-bold text-amber-600 whitespace-nowrap align-middle">${Number(t.active_tickets) || 0} Tiket</td>
          <td class="px-3.5 py-3 font-bold text-emerald-600 whitespace-nowrap align-middle">${Number(t.resolved_tickets) || 0} Tiket Selesai</td>
        `;
        tbody.appendChild(tr);
      });
    }
  }
}

// Load Technicians
async function loadTechnicians() {
  try {
    const res = await fetch('/api/users/technicians');
    const data = await res.json();
    if (!res.ok || !Array.isArray(data)) {
      throw new Error((data && data.error) || 'Gagal memuat daftar teknisi');
    }
    allTechnicians = data;
    renderTechniciansViews();
  } catch (err) {
    console.error('Failed to load technicians:', err);
    const tbody = document.getElementById('techLeaderboardBody');
    if (tbody && (!allTechnicians || allTechnicians.length === 0)) {
      tbody.innerHTML = `
        <tr>
          <td colspan="4" class="p-6 text-center text-rose-500 text-xs">
            Gagal memuat data teknisi: ${esc(err.message || 'Cek koneksi')}.
            <button type="button" onclick="loadTechnicians()" class="ml-2 px-2.5 py-1 bg-sky-600 text-white rounded-lg font-bold">Muat Ulang</button>
          </td>
        </tr>
      `;
    }
  }
}

function populateCollabTechDropdown(ticket) {
  const collabSel = document.getElementById('modalCollabTechSelect');
  if (!collabSel) return;
  const teamIds = new Set(getTicketTeam(ticket).map(c => Number(c.id)));
  const prevVal = collabSel.value;
  collabSel.innerHTML = '<option value="">-- Pilih rekan IT untuk kerja sama --</option>';
  (allTechnicians || []).forEach(t => {
    if (teamIds.has(Number(t.id))) return;
    const roleLabel = (t.role === 'koordinator' || t.role === 'kepala_it' || t.role === 'superadmin') ? 'Koordinator IT' : 'Teknisi IT';
    const isSelf = activeUser && Number(activeUser.id) === Number(t.id) ? ' [Akun Anda]' : '';
    collabSel.innerHTML += `<option value="${t.id}" ${String(t.id) === String(prevVal) ? 'selected' : ''}>${esc(t.name)} (${roleLabel})${isSelf} - ${t.active_tickets || 0} aktif</option>`;
  });
}

function renderModalTeamSection(ticket, isDone, isAssignedToMe, isCoordinator) {
  const teamSection = document.getElementById('modalCollabTeamSection');
  const chipsContainer = document.getElementById('modalTeamMemberChips');
  const countBadge = document.getElementById('modalTeamCountBadge');
  const roChips = document.getElementById('modalReadOnlyTeamChips');
  const addControls = document.getElementById('modalCollabAddControls');
  const team = getTicketTeam(ticket);

  if (roChips) {
    roChips.innerHTML = team.map(c => {
      const roleTag = c.role === 'lead' ? ' <span class="text-[9px] px-1.5 py-0.5 rounded bg-sky-200 text-sky-900 font-extrabold">Utama</span>' : '';
      return `<span class="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold bg-white text-slate-800 border border-sky-200 shadow-xs">👤 ${esc(c.name)}${roleTag}</span>`;
    }).join('');
  }

  if (!teamSection || !chipsContainer) return;
  if (isDone || team.length === 0) {
    teamSection.classList.add('hidden');
    if (addControls) addControls.classList.add('hidden');
    return;
  }

  teamSection.classList.remove('hidden');
  if (countBadge) {
    countBadge.textContent = team.length > 1 ? `🤝 ${team.length} Petugas Tim` : '1 Petugas';
  }

  // Hanya Pengambil Utama (Lead) atau Koordinator IT yang dapat menambah/mengelola anggota tim kerja sama
  const canManageTeam = Boolean(canManageTicketTeam(ticket, activeUser) || (isCoordinator && ticket?.assigned_to));
  if (addControls) addControls.classList.toggle('hidden', !canManageTeam);

  chipsContainer.innerHTML = team.map(c => {
    const isSelfMember = activeUser && Number(c.id) === Number(activeUser.id);
    const canRemove = canManageTeam && team.length > 1;
    const chipBg = isSelfMember
      ? 'bg-emerald-100 text-emerald-900 border-emerald-300'
      : 'bg-white text-slate-800 border-sky-200';
    const leadTag = c.role === 'lead'
      ? '<span class="text-[9px] px-1.5 py-0.5 rounded bg-sky-600 text-white font-bold">Lead</span>'
      : '<span class="text-[9px] px-1.5 py-0.5 rounded bg-teal-100 text-teal-800 font-bold">Rekan</span>';
    const removeBtn = canRemove
      ? `<button type="button" onclick="removeTicketCollaborator(${Number(c.id)}, '${esc(c.name).replace(/'/g, "\\'")}')" title="Keluarkan dari tim" class="ml-0.5 w-4 h-4 rounded-full bg-rose-100 hover:bg-rose-200 text-rose-700 flex items-center justify-center text-[10px] font-black leading-none">×</button>`
      : '';
    return `<span class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-bold border shadow-xs ${chipBg}"><span>👤 ${esc(c.name)}${isSelfMember ? ' (Anda)' : ''}</span>${leadTag}${removeBtn}</span>`;
  }).join('');

  if (canManageTeam) {
    populateCollabTechDropdown(ticket);
  }
}

// Quick 1-Click Ticket Claim (+ Optional Collaborator)
async function claimTicketSelf() {
  if (!selectedTicketForModal) return;
  if (!activeUser || !activeUser.id) {
    Swal.fire('Info', 'Sesi login tidak terdeteksi. Silakan login terlebih dahulu.', 'info');
    return;
  }

  const isDone = selectedTicketForModal.status === 'resolved' || selectedTicketForModal.status === 'closed';
  if (isDone) {
    Swal.fire('Tiket Terkunci', 'Tiket ini telah selesai dikerjakan dan dikunci secara permanen.', 'info');
    return;
  }

  // Tiket yang sudah diambil petugas lain terkunci: hanya Pengambil Utama atau Koordinator IT yang bisa mengajak kerja sama / mengalihkan
  if (selectedTicketForModal.assigned_to && !isUserInTicketTeam(selectedTicketForModal, activeUser)) {
    if (!isCoordinatorRole(activeUser)) {
      Swal.fire(
        'Tiket Sedang Ditangani',
        `Tiket ini sedang ditangani oleh ${selectedTicketForModal.assigned_to_name || 'Teknisi Lain'}. Anda tidak dapat bergabung atau mengambilnya sendiri — minta pengambil utama tiket atau Koordinator IT untuk menambahkan Anda sebagai rekan kerja sama.`,
        'warning'
      );
      return;
    }
    const resChoice = await Swal.fire({
      title: 'Alihkan Tiket ke Akun Anda?',
      html: `Tiket ini sedang ditangani oleh <b>${esc(selectedTicketForModal.assigned_to_name || 'Teknisi Lain')}</b>.<br><br>Sebagai Koordinator IT, lanjutkan mengambil alih tanggung jawab utama tiket ini ke akun Anda?`,
      icon: 'question',
      showCancelButton: true,
      confirmButtonText: 'Ya, Ambil Alih',
      cancelButtonText: 'Batal',
      confirmButtonColor: '#d97706'
    });
    if (!resChoice.isConfirmed) return;
  }

  const partnerId = document.getElementById('modalClaimCollabSelect')?.value || '';
  const savedTicketNo = selectedTicketForModal.ticket_no;
  const savedRoom = selectedTicketForModal.room_name;
  const ticketId = selectedTicketForModal.id;

  try {
    const res = await fetch(`/api/tickets/${ticketId}/assign`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ technician_id: activeUser.id, assigned_by_id: activeUser.id, assigned_by_name: activeUser.name, mode: 'replace' })
    });
    const resData = await res.json();
    if (!res.ok) throw new Error(resData.error || 'Gagal mengambil tiket');

    let finalTicket = resData?.ticket;
    if (partnerId && String(partnerId) !== String(activeUser.id)) {
      const resPartner = await fetch(`/api/tickets/${ticketId}/assign`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ technician_id: partnerId, assigned_by_id: activeUser.id, assigned_by_name: activeUser.name, mode: 'add' })
      });
      const partnerData = await resPartner.json().catch(() => ({}));
      if (resPartner.ok && partnerData.ticket) finalTicket = partnerData.ticket;
      else if (!resPartner.ok) console.warn('Gagal menambah rekan kerja sama awal:', partnerData?.error);
    }

    const nextStatus = finalTicket?.status || 'assigned';
    const teamLabel = finalTicket?.assigned_to_name || activeUser.name;

    if (window.soundAlert) window.soundAlert.playSuccess();

    Swal.fire({
      toast: true,
      position: 'top-end',
      icon: 'success',
      title: partnerId ? '🤝 Tiket Diambil Bersama Tim!' : '🔒 Tiket Berhasil Anda Ambil!',
      text: `${savedTicketNo} (${savedRoom}) ditangani: ${teamLabel}. Silakan pilih OTW / Sedang Diproses.`,
      showConfirmButton: false,
      timer: 4500,
      timerProgressBar: true
    });

    notifyNativeGeneric(
      partnerId ? `🤝 Tiket Tim Diambil: ${savedRoom}` : `🔒 Tiket Diambil: ${savedRoom}`,
      `${savedTicketNo} ditangani oleh ${teamLabel}`,
      {
        ticketId,
        ticketNo: savedTicketNo,
        roomName: savedRoom,
        status: nextStatus,
        assignedTo: Number(activeUser.id) || 0,
        assignedToName: teamLabel,
        eventType: 'assigned'
      }
    );

    await Promise.all([loadTickets(), loadTechnicians(), loadStats()]);
    if (currentTab === 'technician') loadTechnicianTickets();
    await openTicketModal(ticketId);
  } catch (err) {
    Swal.fire('Error', err.message, 'error');
  }
}

async function addTicketCollaborator() {
  if (!selectedTicketForModal || !activeUser || !activeUser.id) return;
  if (selectedTicketForModal.assigned_to && !canManageTicketTeam(selectedTicketForModal, activeUser)) {
    Swal.fire('Akses Ditolak', 'Hanya pengambil utama tiket atau Koordinator IT yang dapat menambah rekan kerja sama.', 'warning');
    return;
  }
  const sel = document.getElementById('modalCollabTechSelect');
  const partnerId = sel ? sel.value : '';
  if (!partnerId) {
    Swal.fire('Pilih Rekan Dulu', 'Silakan pilih rekan teknisi IT yang ingin diajak kerja sama.', 'warning');
    return;
  }
  const ticketId = selectedTicketForModal.id;
  try {
    const res = await fetch(`/api/tickets/${ticketId}/assign`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ technician_id: partnerId, assigned_by_id: activeUser.id, assigned_by_name: activeUser.name, mode: 'add' })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Gagal menambahkan rekan tim');

    if (window.soundAlert) window.soundAlert.playSuccess();
    Swal.fire({
      toast: true,
      position: 'top-end',
      icon: 'success',
      title: '🤝 Rekan Kerja Sama Ditambahkan!',
      text: data.message || `Tim saat ini: ${data?.ticket?.assigned_to_name || ''}`,
      showConfirmButton: false,
      timer: 3800,
      timerProgressBar: true
    });

    await Promise.all([loadTickets(), loadTechnicians(), loadStats()]);
    if (currentTab === 'technician') loadTechnicianTickets();
    await openTicketModal(ticketId);
  } catch (err) {
    Swal.fire('Error', err.message, 'error');
  }
}

async function removeTicketCollaborator(userId, memberName) {
  if (!selectedTicketForModal || !activeUser) return;
  if (selectedTicketForModal.assigned_to && !canManageTicketTeam(selectedTicketForModal, activeUser)) {
    Swal.fire('Akses Ditolak', 'Hanya pengambil utama tiket atau Koordinator IT yang dapat mengeluarkan anggota tim.', 'warning');
    return;
  }
  const isSelf = Number(userId) === Number(activeUser.id);
  const ask = await Swal.fire({
    icon: 'question',
    title: isSelf ? 'Keluar dari Tim Tiket Ini?' : `Lepas ${esc(memberName)} dari Tim?`,
    text: isSelf
      ? 'Anda akan keluar dari kolaborasi tiket ini (rekan tim tersisa masih menanganinya).'
      : `${memberName} akan dilepas dari daftar teknisi yang menangani tiket ini.`,
    showCancelButton: true,
    confirmButtonText: isSelf ? 'Ya, Keluar dari Tim' : 'Ya, Lepas Rekan',
    cancelButtonText: 'Batal',
    confirmButtonColor: '#d97706'
  });
  if (!ask.isConfirmed) return;

  const ticketId = selectedTicketForModal.id;
  try {
    const res = await fetch(`/api/tickets/${ticketId}/collaborators/${userId}`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ removed_by_id: activeUser.id, removed_by_name: activeUser.name })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Gagal memperbarui anggota tim');

    Swal.fire({
      toast: true,
      position: 'top-end',
      icon: 'info',
      title: 'Tim Tiket Diperbarui',
      text: data.message || 'Anggota tim diperbarui',
      showConfirmButton: false,
      timer: 3000
    });

    await Promise.all([loadTickets(), loadTechnicians(), loadStats()]);
    if (currentTab === 'technician') loadTechnicianTickets();
    await openTicketModal(ticketId);
  } catch (err) {
    Swal.fire('Gagal', err.message, 'error');
  }
}

// Quick Assign to Logged-in User
function assignToSelf() {
  const select = document.getElementById('modalAssignTech');
  if (!select || !activeUser || !activeUser.id) return;
  select.value = String(activeUser.id);
  if (!select.value) {
    const opt = document.createElement('option');
    opt.value = String(activeUser.id);
    opt.textContent = `${activeUser.name} [Akun Anda]`;
    opt.selected = true;
    select.appendChild(opt);
  }
  Swal.fire({
    icon: 'info',
    title: 'Akun Dipilih',
    text: `Tiket akan ditugaskan kepada Anda: ${activeUser.name}`,
    timer: 1200,
    showConfirmButton: false
  });
}

// Load KPI Stats (follows active date filter once tickets are loaded for real-time accuracy)
async function loadStats() {
  try {
    let stats;
    if (window._ticketsLoadedOnce && Array.isArray(allTickets)) {
      const list = getDateFilteredTickets(allTickets);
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
      stats = { total, open, inProgress, resolved, slaCompliance };
    } else {
      const res = await fetch('/api/reports/stats');
      stats = await res.json();
    }

    document.getElementById('kpiTotal').textContent = stats.total;
    document.getElementById('kpiOpen').textContent = stats.open;
    document.getElementById('kpiInProgress').textContent = stats.inProgress;
    document.getElementById('kpiResolved').textContent = stats.resolved;
    document.getElementById('kpiSla').textContent = `${stats.slaCompliance}%`;
  } catch (err) {
    console.error('Failed to load stats:', err);
  }
}

// Open Ticket Detail Modal
async function openTicketModal(ticketId) {
  try {
    const res = await fetch(`/api/tickets/${ticketId}`);
    const data = await res.json();
    if (!res.ok || !data || !data.ticket) {
      throw new Error((data && data.error) || 'Data tiket tidak ditemukan');
    }
    selectedTicketForModal = cacheTicketPhotos(data.ticket);
    selectedTicketLogs = data.logs || [];
    const tIdx = (allTickets || []).findIndex(item => Number(item.id) === Number(selectedTicketForModal.id));
    if (tIdx !== -1) {
      allTickets[tIdx] = Object.assign({}, allTickets[tIdx], selectedTicketForModal);
    }

    // Ensure custom IT action buttons stay synchronized across IT users
    if (!appSettings || !appSettings._buttonsFetchedAt || (Date.now() - appSettings._buttonsFetchedAt) > 15000) {
      await loadAppSettings();
    }

    // Strict Lock + Collaboration Team Permission Checks
    const isDone = selectedTicketForModal.status === 'resolved' || selectedTicketForModal.status === 'closed';
    const isCoordinator = isCoordinatorRole(activeUser);
    const isLead = isTicketLead(selectedTicketForModal, activeUser);
    const isAssignedToMe = isUserInTicketTeam(selectedTicketForModal, activeUser);
    const teamList = getTicketTeam(selectedTicketForModal);
    const isUnassigned = !selectedTicketForModal.assigned_to && teamList.length === 0;

    const actionContainer = document.getElementById('modalActionContainer');
    const readOnlyBanner = document.getElementById('modalReadOnlyBanner');
    const resolvedBanner = document.getElementById('modalResolvedBanner');
    const resolvedSummary = document.getElementById('modalResolvedSummary');
    const resolvedWaBox = document.getElementById('modalResolvedWaBox');
    const btnResendWaPhoto = document.getElementById('btnResendResolvedWaPhoto');
    const claimBox = document.getElementById('modalClaimBox');
    const delegateSection = document.getElementById('modalDelegateSection');
    const delegateLabel = document.getElementById('modalDelegateLabel');
    const lockBanner = document.getElementById('modalLockBanner');
    const lockText = document.getElementById('modalLockText');
    const needClaimNotice = document.getElementById('modalNeedClaimNotice');
    const waBox = document.getElementById('modalWaBox');

    if (isDone) {
      // Tiket telah selesai dikerjakan: KUNCI PERMANEN UNTUK SEMUA ORANG (kecuali tombol Kirim Ulang WA)
      if (lockBanner) lockBanner.classList.add('hidden');
      if (readOnlyBanner) readOnlyBanner.classList.add('hidden');
      if (claimBox) claimBox.classList.add('hidden');
      if (delegateSection) delegateSection.classList.add('hidden');
      if (needClaimNotice) needClaimNotice.classList.add('hidden');
      if (waBox) waBox.classList.add('hidden');
      if (actionContainer) actionContainer.classList.add('hidden');
      if (resolvedBanner) resolvedBanner.classList.remove('hidden');
      if (resolvedSummary) {
        const durText = typeof window.formatWorkDurationId === 'function'
          ? window.formatWorkDurationId(selectedTicketForModal)
          : '-';
        const notesVal = selectedTicketForModal.resolution_notes || selectedTicketForModal.pending_reason || '-';
        const suggVal = selectedTicketForModal.improvement_suggestion || '';
        resolvedSummary.innerHTML = `
          <div><span class="font-bold text-slate-500">⏱️ Lama Pengerjaan:</span> <span class="font-bold text-emerald-800">${esc(durText)}</span></div>
          <div><span class="font-bold text-slate-500">🛠️ Hasil Pengerjaan / Tindak Lanjut:</span> <span class="text-slate-800">${esc(notesVal)}</span></div>
          ${suggVal ? `<div><span class="font-bold text-slate-500">💡 Usulan Perbaikan:</span> <span class="text-sky-800 font-semibold">${esc(suggVal)}</span></div>` : ''}
        `;
        resolvedSummary.classList.remove('hidden');
      }
      const cleanPhone = normalizeWaPhone(selectedTicketForModal.reporter_phone);
      const canResendWa = cleanPhone.length >= 6 && (isAssignedToMe || isCoordinator || !selectedTicketForModal.assigned_to);
      if (resolvedWaBox) resolvedWaBox.classList.toggle('hidden', !canResendWa);
      if (btnResendWaPhoto) {
        const hasAnyPhoto = Boolean(selectedTicketForModal.proof_photo_url || selectedTicketForModal.photo_url || selectedTicketForModal.has_proof || selectedTicketForModal.has_photo);
        btnResendWaPhoto.classList.toggle('hidden', !hasAnyPhoto);
      }
    } else {
      if (resolvedBanner) resolvedBanner.classList.add('hidden');
      if (resolvedSummary) resolvedSummary.classList.add('hidden');
      if (resolvedWaBox) resolvedWaBox.classList.add('hidden');
      if (delegateSection) delegateSection.classList.toggle('hidden', !(isUnassigned || isLead || isCoordinator));
      if (isUnassigned) {
        // Tiket belum diambil siapapun: IT wajib ambil/tugaskan dulu sebelum aksi WA & pengerjaan terbuka
        if (lockBanner) lockBanner.classList.add('hidden');
        if (readOnlyBanner) readOnlyBanner.classList.add('hidden');
        if (actionContainer) actionContainer.classList.remove('hidden');
        if (claimBox) claimBox.classList.remove('hidden');
        if (needClaimNotice) needClaimNotice.classList.remove('hidden');
        if (waBox) waBox.classList.add('hidden');
        if (delegateLabel) delegateLabel.textContent = 'Atau Disposisikan ke Petugas Lain:';
      } else if (isAssignedToMe) {
        // Tiket sedang ditangani oleh user yang sedang login (pengambil utama atau rekan kerja sama)
        if (lockBanner) {
          lockBanner.classList.remove('hidden');
          lockBanner.className = 'p-3.5 bg-emerald-50 border-2 border-emerald-300 rounded-2xl flex items-center space-x-3 text-emerald-950 shadow-sm';
          const iconBox = lockBanner.querySelector('div');
          if (iconBox) {
            iconBox.className = 'w-10 h-10 rounded-xl bg-emerald-500 text-white flex items-center justify-center font-bold text-lg shrink-0 shadow-sm';
            iconBox.textContent = teamList.length > 1 ? '🤝' : '👤';
          }
          if (teamList.length > 1) {
            lockText.innerHTML = isLead
              ? `🤝 <b>Kerja Sama Tim (${teamList.length} Petugas):</b> ${esc(selectedTicketForModal.assigned_to_name)}. Sebagai pengambil utama, Anda dapat mengatur tim serta menyelesaikan tiket.`
              : `🤝 <b>Rekan Kerja Sama Tim (${teamList.length} Petugas):</b> ${esc(selectedTicketForModal.assigned_to_name)}. Anda dapat memperbarui progres, mengirim WA, dan menekan <b>Selesai</b> bila tuntas.`;
          } else {
            lockText.innerHTML = `Tiket ini sedang <b>Anda</b> tangani. Pilih tombol aksi (<b>OTW Lokasi</b>, <b>Sedang Diproses</b>, atau <b>Selesai</b>) untuk mengirim WA, atau tambah rekan kerja sama tim di bawah.`;
          }
        }
        if (readOnlyBanner) readOnlyBanner.classList.add('hidden');
        if (actionContainer) actionContainer.classList.remove('hidden');
        if (claimBox) claimBox.classList.add('hidden');
        if (needClaimNotice) needClaimNotice.classList.add('hidden');
        if (waBox) waBox.classList.remove('hidden');
        if (delegateLabel) delegateLabel.textContent = 'Atau Alihkan / Disposisi Penuh ke Petugas Lain:';
      } else if (isCoordinator) {
        // Tiket sedang ditangani orang lain, tapi yang buka adalah KOORDINATOR IT
        if (lockBanner) {
          lockBanner.classList.remove('hidden');
          lockBanner.className = 'p-3.5 bg-sky-50 border-2 border-sky-300 rounded-2xl flex items-center space-x-3 text-sky-950 shadow-sm';
          const iconBox = lockBanner.querySelector('div');
          if (iconBox) {
            iconBox.className = 'w-10 h-10 rounded-xl bg-sky-600 text-white flex items-center justify-center font-bold text-lg shrink-0 shadow-sm';
            iconBox.textContent = '👔';
          }
          lockText.innerHTML = `Tiket sedang dikerjakan oleh <b>${esc(selectedTicketForModal.assigned_to_name)}</b>. Sebagai Koordinator IT, Anda dapat menambah rekan kerja sama atau mendisposisikan tugas.`;
        }
        if (readOnlyBanner) readOnlyBanner.classList.add('hidden');
        if (actionContainer) actionContainer.classList.remove('hidden');
        if (claimBox) claimBox.classList.add('hidden');
        if (needClaimNotice) needClaimNotice.classList.add('hidden');
        if (waBox) waBox.classList.remove('hidden');
        if (delegateLabel) delegateLabel.textContent = `Disposisikan Ulang / Alihkan dari ${selectedTicketForModal.assigned_to_name} ke:`;
      } else {
        // Tiket sedang ditangani rekan IT lain, user BUKAN bagian tim -> KUNCI (Hanya Pengambil Utama / Koordinator yang bisa mengajak)
        if (lockBanner) lockBanner.classList.add('hidden');
        if (needClaimNotice) needClaimNotice.classList.add('hidden');
        if (waBox) waBox.classList.add('hidden');
        if (readOnlyBanner) {
          readOnlyBanner.classList.remove('hidden');
          const readOnlyName = document.getElementById('modalReadOnlyTechName');
          if (readOnlyName) readOnlyName.textContent = selectedTicketForModal.assigned_to_name || 'Petugas Lain';
        }
        if (actionContainer) actionContainer.classList.add('hidden');
      }
    }

    const headerStatusBadge = document.getElementById('modalCurrentStatusBadge');
    if (headerStatusBadge) {
      const statusTextMap = {
        open: 'Tiket Baru (Belum Diambil)',
        assigned: 'Diambil / Ditugaskan',
        in_progress: 'Sedang Diproses',
        pending: 'Pending',
        resolved: 'Selesai Diperbaiki',
        closed: 'Ditutup'
      };
      headerStatusBadge.textContent = statusTextMap[selectedTicketForModal.status] || String(selectedTicketForModal.status || '').toUpperCase();
    }

    document.getElementById('modalTicketNo').textContent = selectedTicketForModal.ticket_no;
    document.getElementById('modalRoom').textContent = selectedTicketForModal.room_name;
    document.getElementById('modalCategory').textContent = selectedTicketForModal.category_name;
    document.getElementById('modalReporter').textContent = selectedTicketForModal.reporter_name;
    document.getElementById('modalPhone').textContent = selectedTicketForModal.reporter_phone;
    const modalAssetRow = document.getElementById('modalAssetRow');
    const modalAssetBadge = document.getElementById('modalAssetBadge');
    if (modalAssetRow && modalAssetBadge) {
      if (selectedTicketForModal.asset_name) {
        modalAssetBadge.textContent = `💻 ${selectedTicketForModal.asset_name}`;
        modalAssetRow.classList.remove('hidden');
      } else {
        modalAssetRow.classList.add('hidden');
      }
    }
    const modalSlaBadge = document.getElementById('modalSlaBadge');
    if (modalSlaBadge) {
      const sla = computeTicketSlaMeta(selectedTicketForModal);
      modalSlaBadge.textContent = sla.label || 'SLA -';
      modalSlaBadge.className = sla.isOverdue
        ? 'text-[10px] font-bold px-2 py-0.5 rounded-full bg-rose-100 text-rose-700 border border-rose-300'
        : (sla.isPaused
          ? 'text-[10px] font-bold px-2 py-0.5 rounded-full bg-purple-100 text-purple-800 border border-purple-200'
          : 'text-[10px] font-bold px-2 py-0.5 rounded-full bg-slate-100 text-slate-700 border border-slate-200');
    }
    const modalCoord = document.getElementById('modalCoordControls');
    if (modalCoord) {
      modalCoord.classList.toggle('hidden', !isCoordinator);
    }
    const modalCreatedAtEl = document.getElementById('modalCreatedAt');
    if (modalCreatedAtEl) {
      const { fullText } = formatTicketCreatedDateTime(selectedTicketForModal.created_at);
      modalCreatedAtEl.textContent = `🕒 ${fullText}`;
    }
    document.getElementById('modalTitle').textContent = selectedTicketForModal.title;
    renderModalDescription(selectedTicketForModal);

    // Populate Photos (Foto Kendala, Foto Penunjang Upload, & Foto Bukti Penyelesaian)
    const photosSection = document.getElementById('modalPhotosSection');
    const issuePhotoWrap = document.getElementById('modalIssuePhotoWrap');
    const issuePhotoImg = document.getElementById('modalIssuePhoto');
    const issuePhotoLabel = document.getElementById('modalIssuePhotoLabel');
    const issuePhotoLink = document.getElementById('modalIssuePhotoLink');
    const proofPhotoWrap = document.getElementById('modalProofPhotoWrap');
    const proofPhotoImg = document.getElementById('modalProofPhotoPreview');
    const proofPhotoLink = document.getElementById('modalProofPhotoLink');
    const extraPhotosWrap = document.getElementById('modalExtraPhotosWrap');

    const ticketUploadPhotos = extractUploadedTicketPhotos(selectedTicketForModal);
    const primaryIssuePhoto = ticketUploadPhotos[0] || null;
    const extraIssuePhotos = ticketUploadPhotos.slice(1);
    window._modalUploadedPhotos = {
      issue: primaryIssuePhoto,
      proof: selectedTicketForModal.proof_photo_url
        ? { label: 'Foto Bukti Penyelesaian', url: selectedTicketForModal.proof_photo_url }
        : null,
      extra: extraIssuePhotos
    };

    let anyPhoto = false;
    if (primaryIssuePhoto && issuePhotoWrap && issuePhotoImg) {
      issuePhotoImg.src = primaryIssuePhoto.url;
      if (issuePhotoLabel) {
        issuePhotoLabel.textContent = primaryIssuePhoto.label || '📷 Foto Kendala dari Pelapor';
      }
      if (issuePhotoLink) {
        issuePhotoLink.onclick = (e) => {
          e.preventDefault();
          openImageLightbox(primaryIssuePhoto.url, `${primaryIssuePhoto.label || 'Foto Kendala'} - ${selectedTicketForModal.ticket_no}`);
        };
      }
      issuePhotoWrap.classList.remove('hidden');
      anyPhoto = true;
    } else if (issuePhotoWrap) {
      issuePhotoWrap.classList.add('hidden');
    }

    if (selectedTicketForModal.proof_photo_url && proofPhotoWrap && proofPhotoImg) {
      proofPhotoImg.src = selectedTicketForModal.proof_photo_url;
      if (proofPhotoLink) {
        proofPhotoLink.onclick = (e) => {
          e.preventDefault();
          openImageLightbox(selectedTicketForModal.proof_photo_url, 'Foto Bukti Penyelesaian - ' + selectedTicketForModal.ticket_no);
        };
      }
      proofPhotoWrap.classList.remove('hidden');
      anyPhoto = true;
    } else if (proofPhotoWrap) {
      proofPhotoWrap.classList.add('hidden');
    }

    if (extraPhotosWrap) {
      extraPhotosWrap.innerHTML = '';
      if (extraIssuePhotos.length > 0) {
        extraIssuePhotos.forEach((pItem, idx) => {
          const card = document.createElement('div');
          card.className = 'bg-slate-50 p-2.5 rounded-xl border border-slate-200 space-y-1.5';
          card.innerHTML = `
            <div class="flex items-center justify-between gap-2">
              <span class="text-[10px] font-bold uppercase tracking-wider text-teal-700 truncate">${esc(pItem.label)}</span>
              <button type="button" onclick="downloadModalPhoto(${idx}, this)" class="px-2 py-0.5 bg-sky-600 hover:bg-sky-700 text-white rounded-md text-[10px] font-bold transition shadow-xs shrink-0">⬇️ Unduh Foto</button>
            </div>
            <button type="button" onclick="openModalExtraLightbox(${idx})" class="block w-full text-left cursor-zoom-in">
              <img src="${esc(pItem.url)}" alt="${esc(pItem.label)}" class="w-full max-h-56 object-contain rounded-lg bg-white border border-slate-100">
            </button>
          `;
          extraPhotosWrap.appendChild(card);
        });
        extraPhotosWrap.classList.remove('hidden');
        anyPhoto = true;
      } else {
        extraPhotosWrap.classList.add('hidden');
      }
    }

    if (photosSection) {
      if (anyPhoto) photosSection.classList.remove('hidden');
      else photosSection.classList.add('hidden');
    }

    if (!allTechnicians || allTechnicians.length === 0) {
      await loadTechnicians();
    } else {
      renderTechniciansViews();
    }
    const claimCollabSel = document.getElementById('modalClaimCollabSelect');
    if (claimCollabSel) claimCollabSel.value = '';
    renderModalTeamSection(selectedTicketForModal, isDone, isAssignedToMe, isCoordinator);
    document.getElementById('modalAssignTech').value = selectedTicketForModal.assigned_to || '';
    document.getElementById('modalResolutionNotes').value = selectedTicketForModal.resolution_notes || '';
    const impInput = document.getElementById('modalImprovementSuggestion');
    if (impInput) impInput.value = selectedTicketForModal.improvement_suggestion || '';
    const proofFileInput = document.getElementById('modalProofPhoto');
    if (proofFileInput) proofFileInput.value = '';

    renderActionButtonsInTicketModal();
    refreshModalWaStatusBadge();
    renderModalLogsList(selectedTicketLogs);

    document.getElementById('ticketModal').classList.remove('hidden');
    lucide.createIcons();
  } catch (err) {
    console.error(err);
    Swal.fire('Gagal Memuat Tiket', err.message || 'Detail tiket tidak dapat dibuka.', 'error');
  }
}

function hasTicketSentWa(ticket, logs) {
  if (ticket && ticket.wa_sent_at) return true;
  if (Array.isArray(logs) && logs.some(l => String(l.action || '').toUpperCase().includes('KIRIM WA'))) return true;
  return false;
}

function refreshModalWaStatusBadge() {
  if (!selectedTicketForModal) return;
  const badge = document.getElementById('modalWaStatusBadge');
  const resolvedBadge = document.getElementById('modalResolvedWaStatus');
  const sent = hasTicketSentWa(selectedTicketForModal, selectedTicketLogs);
  const timeStr = sent && selectedTicketForModal.wa_sent_at && typeof window.formatDateTimeId === 'function'
    ? ` (${window.formatDateTimeId(selectedTicketForModal.wa_sent_at)})`
    : '';
  if (badge) {
    if (sent) {
      badge.className = 'inline-flex items-center px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-200';
      badge.textContent = `✓ Sudah Kirim WA${timeStr}`;
    } else {
      badge.className = 'inline-flex items-center px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800 border border-amber-200';
      badge.textContent = '⚠️ Wajib Kirim WA sebelum Selesai';
    }
  }
  if (resolvedBadge) {
    if (sent) {
      resolvedBadge.className = 'text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 border border-emerald-200';
      resolvedBadge.textContent = `✓ Sudah Kirim WA${timeStr}`;
    } else {
      resolvedBadge.className = 'text-[10px] font-bold px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 border border-amber-200';
      resolvedBadge.textContent = 'Belum Pernah Kirim WA';
    }
  }
}

function renderModalLogsList(logs) {
  const logsList = document.getElementById('modalLogsList');
  if (!logsList) return;
  logsList.innerHTML = '';
  if (!logs || logs.length === 0) {
    logsList.innerHTML = '<div class="text-slate-400 text-xs italic p-2 bg-slate-50 rounded-xl border border-slate-100">Belum ada riwayat aktivitas tercatat.</div>';
    return;
  }
  logs.forEach(l => {
    const item = document.createElement('div');
    item.className = 'bg-slate-50 p-2.5 rounded-xl border border-slate-100 flex justify-between items-start gap-2';
    item.innerHTML = `
      <div class="min-w-0">
        <span class="font-bold text-slate-800">${esc(l.action)}</span>
        <p class="text-slate-600 mt-0.5 break-words whitespace-pre-line">${esc(l.notes || '-')}</p>
        <span class="text-[10px] text-slate-400 block mt-0.5">Oleh: ${esc(l.user_name)}</span>
      </div>
      <span class="text-[10px] text-slate-400 shrink-0">${new Date(l.created_at).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })}</span>
    `;
    logsList.appendChild(item);
  });
}

async function openImageLightbox(src, caption) {
  if (!src) return;
  const res = await Swal.fire({
    title: caption || 'Lampiran Foto',
    imageUrl: src,
    imageAlt: caption || 'Lampiran Foto',
    width: 680,
    showDenyButton: true,
    confirmButtonText: 'Tutup',
    denyButtonText: '⬇️ Simpan Foto',
    confirmButtonColor: '#0284c7',
    denyButtonColor: '#059669'
  });
  if (res.isDenied) {
    const cleanBase = String(caption || `Foto-${(selectedTicketForModal && selectedTicketForModal.ticket_no) || 'etiket'}`)
      .replace(/[^\w\s.-]+/g, ' ')
      .trim()
      .replace(/\s+/g, '-');
    await downloadTicketPhoto(src, cleanBase || 'Foto-ETIKET');
  }
}

function closeModal() {
  document.getElementById('ticketModal').classList.add('hidden');
  const proofFileInput = document.getElementById('modalProofPhoto');
  if (proofFileInput) proofFileInput.value = '';
  selectedTicketForModal = null;
}

// Assign Technician
async function assignTechnician() {
  if (!selectedTicketForModal) return;

  const isDone = selectedTicketForModal.status === 'resolved' || selectedTicketForModal.status === 'closed';
  if (isDone) {
    Swal.fire('Tiket Terkunci', 'Tiket ini telah selesai dikerjakan dan dikunci secara permanen.', 'info');
    return;
  }

  const techId = document.getElementById('modalAssignTech').value;
  if (!techId) {
    Swal.fire('Peringatan', 'Silakan pilih teknisi terlebih dahulu', 'warning');
    return;
  }

  const selectedOpt = document.getElementById('modalAssignTech').selectedOptions[0];
  const targetTechName = selectedOpt ? selectedOpt.textContent.split('(')[0].trim() : 'Teknisi IT';

  const isCoordinator = isCoordinatorRole(activeUser);
  const isLead = isTicketLead(selectedTicketForModal, activeUser);

  // Hanya pengambil utama tiket (Lead) atau Koordinator IT yang boleh mengalihkan penugasan (Disposisi)
  if (selectedTicketForModal.assigned_to && !isLead && !isCoordinator) {
    Swal.fire('Akses Ditolak', `Tiket ini sedang dikerjakan oleh ${selectedTicketForModal.assigned_to_name || 'Teknisi Lain'}. Hanya pengambil utama tiket atau Koordinator IT yang dapat melakukan disposisi / alih tugas.`, 'error');
    return;
  }

  if (selectedTicketForModal.assigned_to && selectedTicketForModal.assigned_to != techId) {
    const confirmOverlap = await Swal.fire({
      title: 'Konfirmasi Disposisi / Alih Tugas Penuh',
      html: `Disposisi ini akan mengganti penanggung jawab utama dari <b>${esc(selectedTicketForModal.assigned_to_name || 'Petugas Sebelumnya')}</b> ke <b>${esc(targetTechName)}</b>.<br><br><span class="text-xs text-slate-500">Tip: Jika ingin bekerja sama tanpa mengganti petugas awal, gunakan panel <b>+ Tambah Rekan Kerja Sama</b>.</span>`,
      icon: 'question',
      showCancelButton: true,
      confirmButtonText: 'Ya, Alihkan Tiket',
      cancelButtonText: 'Batal',
      confirmButtonColor: '#0284c7'
    });
    if (!confirmOverlap.isConfirmed) return;
  }

  const savedTicketNo = selectedTicketForModal.ticket_no;
  const savedRoom = selectedTicketForModal.room_name;
  const savedAssignedTo = Number(selectedTicketForModal.assigned_to || 0);
  const ticketId = selectedTicketForModal.id;

  try {
    const res = await fetch(`/api/tickets/${ticketId}/assign`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ technician_id: techId, assigned_by_id: activeUser?.id || 0, assigned_by_name: activeUser?.name || 'Admin', mode: 'replace' })
    });
    const resData = await res.json();
    if (!res.ok) throw new Error(resData.error || 'Gagal menugaskan teknisi');

    const assignedSelf = Number(techId) === Number(activeUser?.id);
    if (!assignedSelf) {
      closeModal();
    }

    if (window.soundAlert) window.soundAlert.playSuccess();

    Swal.fire({
      toast: true,
      position: 'top-end',
      icon: 'success',
      title: `👨‍🔧 Teknisi Ditugaskan!`,
      text: `${savedTicketNo} ditugaskan ke ${targetTechName}`,
      showConfirmButton: false,
      timer: 4500,
      timerProgressBar: true
    });

    notifyNativeGeneric(
      `👨‍🔧 Disposisi Tiket: ${savedRoom}`,
      `${savedTicketNo} didisposisikan ke ${targetTechName}`,
      {
        ticketId,
        ticketNo: savedTicketNo,
        roomName: savedRoom,
        status: resData?.ticket?.status || 'assigned',
        assignedTo: Number(techId) || 0,
        assignedToName: targetTechName,
        eventType: 'assigned'
      }
    );

    await loadTickets();
    await loadTechnicians();
    await loadStats();
    if (currentTab === 'technician') loadTechnicianTickets();
    if (assignedSelf) {
      await openTicketModal(ticketId);
    }
  } catch (err) {
    Swal.fire('Error', err.message, 'error');
  }
}

// =============================================================================
// Configurable IT Action Buttons (OTW, Sedang Diproses, Selesai & Custom)
// =============================================================================

const ACTION_BTN_COLOR_MAP = {
  sky: 'bg-sky-600 hover:bg-sky-700 text-white',
  amber: 'bg-amber-500 hover:bg-amber-600 text-white',
  indigo: 'bg-indigo-600 hover:bg-indigo-700 text-white',
  purple: 'bg-purple-600 hover:bg-purple-700 text-white',
  emerald: 'bg-emerald-600 hover:bg-emerald-700 text-white',
  rose: 'bg-rose-600 hover:bg-rose-700 text-white',
  slate: 'bg-slate-800 hover:bg-black text-white'
};

const ACTION_BADGE_COLOR_MAP = {
  sky: 'bg-sky-100 text-sky-800 border-sky-200',
  amber: 'bg-amber-100 text-amber-800 border-amber-200',
  indigo: 'bg-indigo-100 text-indigo-800 border-indigo-200',
  purple: 'bg-purple-100 text-purple-800 border-purple-200',
  emerald: 'bg-emerald-100 text-emerald-800 border-emerald-200',
  rose: 'bg-rose-100 text-rose-800 border-rose-200',
  slate: 'bg-slate-200 text-slate-800 border-slate-300'
};

function getDefaultItActionButtons() {
  return [
    {
      id: 'btn_otw',
      key: 'otw',
      label: 'OTW Lokasi',
      emoji: '🚀',
      color: 'sky',
      targetStatus: '',
      requireNotes: false,
      attachPhoto: false,
      template:
        'Halo {pelapor},\n\nSaya *{teknisi}* dari Tim IT RSUD Labuha saat ini *SEDANG MENUJU KE {ruangan}* (Tiket: *{tiket}*).\n\n*Keluhan / Penjelasan:*\n{keluhan}\n\n*Catatan / Tindakan Awal:*\n{hasil}\n\n🔍 *Pantau Progres:* {link}\n\nMohon ditunggu, terima kasih.'
    },
    {
      id: 'btn_proses',
      key: 'in_progress',
      label: 'Sedang Diproses',
      emoji: '🔧',
      color: 'amber',
      targetStatus: 'in_progress',
      requireNotes: false,
      attachPhoto: false,
      template:
        'Halo {pelapor},\n\nLaporan kendala IT di *{ruangan}* (Tiket: *{tiket}*) saat ini *SEDANG DIPROSES / DIKERJAKAN* oleh *{teknisi}* (Tim IT RSUD Labuha).\n\n*Keluhan / Penjelasan:*\n{keluhan}\n\n*Tindakan Awal / Catatan:*\n{hasil}\n\n🔍 *Pantau Progres:* {link}\n\nAkan segera kami kabari kembali setelah selesai.'
    },
    {
      id: 'btn_selesai',
      key: 'done',
      label: 'Selesai',
      emoji: '✅',
      color: 'emerald',
      targetStatus: 'resolved',
      requireNotes: true,
      attachPhoto: true,
      template:
        'Halo {pelapor},\n\nLaporan kendala IT di *{ruangan}* (Tiket: *{tiket}*) telah ditangani oleh *{teknisi}* (Tim IT RSUD Labuha) dan dinyatakan *SELESAI DIPERBAIKI*.\n\n*Keluhan / Penjelasan Masalah:*\n{keluhan}\n\n*Hasil Pengerjaan / Tindak Lanjut:*\n{hasil}\n\n*Usulan Perbaikan:*\n{usulan}\n\n📸 *Lihat Foto Bukti & Beri Rating:*\n{link}\n\nSilakan dicek kembali fungsinya. Terima kasih atas kerja samanya.'
    }
  ];
}

function getConfiguredActionButtons() {
  const raw = appSettings && appSettings.it_action_buttons;
  if (raw) {
    try {
      const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed.map((b, idx) => ({
          id: String(b.id || `btn_custom_${idx}`),
          key: String(b.key || b.id || `custom_${idx}`),
          label: String(b.label || 'Aksi').trim(),
          emoji: String(b.emoji || '💬').trim(),
          color: ACTION_BTN_COLOR_MAP[b.color] ? b.color : 'sky',
          targetStatus: ['assigned', 'in_progress', 'pending', 'resolved', 'closed'].includes(b.targetStatus) ? b.targetStatus : '',
          requireNotes: Boolean(b.requireNotes),
          attachPhoto: Boolean(b.attachPhoto),
          template: String(b.template || '')
        }));
      }
    } catch (e) {
      console.warn('Invalid it_action_buttons config:', e);
    }
  }
  return getDefaultItActionButtons();
}

async function persistConfiguredActionButtons(list) {
  const cleanJson = JSON.stringify(list);
  const res = await fetch('/api/settings', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ it_action_buttons: cleanJson })
  });
  if (!res.ok) {
    const errData = await res.json().catch(() => ({}));
    throw new Error(errData?.error || 'Gagal menyimpan konfigurasi button ke server');
  }
  appSettings = Object.assign({}, appSettings || {}, {
    it_action_buttons: cleanJson,
    _buttonsFetchedAt: Date.now()
  });
  renderActionButtonsInTicketModal();
  if (currentTab === 'technician') loadTechnicianTickets();
}

function renderActionWaTemplate(template, ticket, liveNotes, liveSuggestion, options = {}) {
  const techName = getTicketTeamNamesDisplay(ticket);
  const reporterName = ticket?.reporter_name || 'Bapak/Ibu';
  const roomName = ticket?.room_name || 'Ruangan RSUD';
  const ticketNo = ticket?.ticket_no || '';
  const rawTitle = String(ticket?.title || '').trim();
  const rawDesc = String(ticket?.description || '').trim();
  const fullProblem = (rawDesc && rawDesc.length >= rawTitle.length) ? rawDesc : (rawTitle || '-');
  const actionText = String(liveNotes !== undefined ? liveNotes : (ticket?.resolution_notes || '')).trim();
  const suggText = String(liveSuggestion !== undefined ? liveSuggestion : (ticket?.improvement_suggestion || '')).trim();
  const trackingUrl = ticketNo ? getTicketPublicTrackingUrl(ticketNo) : '';
  const actionLabel = String(options.actionLabel || 'Sedang Diproses').trim();

  let msg = String(template || '').trim();
  if (!msg) {
    return buildWhatsAppMessage(ticket, options.fallbackType || 'in_progress', actionText, suggText, { ...options, actionLabel });
  }

  if (!actionText) {
    msg = msg.replace(/\n*\*[^\n*]*:\*\s*\n?\{hasil\}[ \t]*/gi, '');
  }
  if (!suggText) {
    msg = msg.replace(/\n*\*[^\n*]*:\*\s*\n?\{usulan\}[ \t]*/gi, '');
  }

  return msg
    .replace(/\{(?:aksi|button|label)\}/gi, actionLabel)
    .replace(/\{pelapor\}/gi, reporterName)
    .replace(/\{ruangan\}/gi, roomName)
    .replace(/\{tiket\}/gi, ticketNo)
    .replace(/\{teknisi\}/gi, techName)
    .replace(/\{keluhan\}/gi, fullProblem)
    .replace(/\{hasil\}/gi, actionText || '-')
    .replace(/\{usulan\}/gi, suggText || '-')
    .replace(/\{link\}/gi, trackingUrl)
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function renderActionButtonsInTicketModal() {
  const grid = document.getElementById('modalActionButtonsGrid');
  if (!grid) return;
  const buttons = getConfiguredActionButtons();
  grid.innerHTML = '';

  buttons.forEach(btn => {
    const colorCls = ACTION_BTN_COLOR_MAP[btn.color] || ACTION_BTN_COLOR_MAP.sky;
    const statusHint = btn.targetStatus === 'in_progress'
      ? 'Ubah ke Sedang Diproses + Kirim WA'
      : btn.targetStatus === 'resolved'
        ? 'Kirim WA + Tandai Selesai & Kunci'
        : btn.targetStatus === 'pending'
          ? 'Ubah ke Pending + Kirim WA'
          : 'Kirim WA ke Pelapor';
    const el = document.createElement('button');
    el.type = 'button';
    el.className = `flex-1 min-w-[130px] px-3 py-2.5 ${colorCls} rounded-xl text-xs font-bold transition flex items-center justify-center space-x-1.5 shadow-sm active:scale-95`;
    el.title = statusHint;
    el.setAttribute('data-action-btn-id', btn.id);
    el.setAttribute('data-action-btn-key', btn.key);
    el.onclick = () => executeItActionButton(btn.id);
    el.innerHTML = `<span>${esc(btn.emoji || '💬')}</span><span>${esc(btn.label)}</span>`;
    grid.appendChild(el);
  });
}

async function submitTicketStatusChange(ticket, status, opts = {}) {
  const formData = new FormData();
  formData.append('status', status);
  formData.append('notes', opts.notes || '');
  formData.append('improvement_suggestion', opts.improvementSuggestion || '');
  formData.append('user_name', activeUser ? activeUser.name : 'Teknisi IT');
  if (opts.isDraft) {
    formData.append('is_draft', '1');
  }
  if (opts.actionLabel) {
    formData.append('action_label', opts.actionLabel);
  }
  if (opts.proofFile) {
    formData.append('proof_photo', opts.proofFile);
  }

  const res = await fetch(`/api/tickets/${ticket.id}/status`, {
    method: 'PATCH',
    body: formData
  });
  const resData = await res.json();
  if (!res.ok) {
    throw new Error(resData.error || 'Gagal memperbarui status tiket');
  }
  return cacheTicketPhotos(resData.ticket);
}

async function executeItActionOnTicket(ticket, btn, opts = {}) {
  if (!ticket || !btn) return false;

  const isDone = ticket.status === 'resolved' || ticket.status === 'closed';
  if (isDone) {
    Swal.fire('Tiket Terkunci', 'Tiket ini telah selesai dikerjakan dan dikunci secara permanen.', 'info');
    return false;
  }

  if (!ticket.assigned_to) {
    Swal.fire('Ambil Tiket Dulu', 'Silakan klik tombol "Ambil Tiket Ini" terlebih dahulu sebelum melakukan tindakan atau mengirim WhatsApp.', 'warning');
    return false;
  }

  const isCoordinator = isCoordinatorRole(activeUser);
  const isAssignedToMe = isUserInTicketTeam(ticket, activeUser);
  if (ticket.assigned_to && !isAssignedToMe && !isCoordinator) {
    Swal.fire('Akses Ditolak', `Tiket ini sedang dikerjakan oleh ${ticket.assigned_to_name || 'Teknisi lain'}. Hanya pengambil utama tiket atau Koordinator IT yang dapat menambahkan Anda ke tim kerja sama.`, 'warning');
    return false;
  }

  const inModal = Boolean(opts.inModal && selectedTicketForModal && Number(selectedTicketForModal.id) === Number(ticket.id));
  const notesEl = inModal ? document.getElementById('modalResolutionNotes') : null;
  const suggEl = inModal ? document.getElementById('modalImprovementSuggestion') : null;
  const proofInput = inModal ? document.getElementById('modalProofPhoto') : null;

  const liveNotes = String(opts.liveNotes !== undefined ? opts.liveNotes : (notesEl ? notesEl.value : (ticket.resolution_notes || ''))).trim();
  const liveSuggestion = String(opts.liveSuggestion !== undefined ? opts.liveSuggestion : (suggEl ? suggEl.value : (ticket.improvement_suggestion || ''))).trim();
  const selectedProofFile = opts.proofFile || (proofInput && proofInput.files && proofInput.files[0] ? proofInput.files[0] : null);

  if (btn.requireNotes && !liveNotes) {
    if (!inModal) {
      await openTicketModal(ticket.id);
      const focusEl = document.getElementById('modalResolutionNotes');
      if (focusEl) focusEl.focus();
    }
    await Swal.fire({
      icon: 'warning',
      title: 'Isi Hasil Pengerjaan Dulu',
      text: `Mohon isi kolom "Hasil Pengerjaan / Tindak Lanjut" terlebih dahulu sebelum menekan tombol "${btn.label}".`,
      confirmButtonColor: '#0284c7'
    });
    const elAfter = document.getElementById('modalResolutionNotes');
    if (elAfter) elAfter.focus();
    return false;
  }

  const hasPhoto = Boolean(selectedProofFile || ticket.proof_photo_url || ticket.photo_url || ticket.has_proof || ticket.has_photo);
  const message = renderActionWaTemplate(btn.template, ticket, liveNotes, liveSuggestion, {
    hasPhoto,
    fallbackType: btn.key,
    actionLabel: btn.label
  });

  const cleanPhone = normalizeWaPhone(ticket.reporter_phone);
  const hasPhone = cleanPhone.length >= 6;
  const waUrl = hasPhone ? `https://wa.me/${cleanPhone}?text=${encodeURIComponent(message)}` : '';
  const nativePlugin = window.Capacitor?.Plugins?.EtiketNative;

  // Dispatch WA cleanly:
  // - Android APK v1.5+: native shareToWhatsApp (photo + text + jid)
  // - Android APK <=v1.4: native exportBase64File chooser + clipboard
  // - Mobile Web Browser: navigator.share(files + text) if available
  // - Desktop Web Browser: synchronous window.open(waUrl) + copy PNG image to clipboard
  let waDispatched = false;
  let webImageCopied = false;
  if (hasPhone) {
    if (btn.attachPhoto && hasPhoto && nativePlugin && typeof nativePlugin.shareToWhatsApp === 'function') {
      const imgDataUrl = await resolveImageDataUrlForShare(ticket, selectedProofFile);
      if (imgDataUrl && imgDataUrl.startsWith('data:image/')) {
        await copyTextSafe(message);
        try {
          const mimeMatch = imgDataUrl.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,/i);
          const mimeType = mimeMatch ? mimeMatch[1] : 'image/jpeg';
          const ext = mimeType.includes('png') ? 'png' : 'jpg';
          const shareRes = await nativePlugin.shareToWhatsApp({
            phone: cleanPhone,
            message,
            imageBase64: imgDataUrl,
            mimeType,
            filename: `Bukti-${ticket.ticket_no || ticket.id}.${ext}`
          });
          if (shareRes && shareRes.ok) {
            waDispatched = true;
          }
        } catch (nativeErr) {
          console.warn('Native WA share fallback ke wa.me:', nativeErr);
        }
      }
      if (!waDispatched) {
        window.open(waUrl, '_blank');
        waDispatched = true;
      }
    } else if (btn.attachPhoto && hasPhoto && nativePlugin && typeof nativePlugin.exportBase64File === 'function') {
      const imgDataUrl = await resolveImageDataUrlForShare(ticket, selectedProofFile);
      if (imgDataUrl && imgDataUrl.startsWith('data:image/')) {
        const mimeMatch = imgDataUrl.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,/i);
        const mimeType = mimeMatch ? mimeMatch[1] : 'image/jpeg';
        const ext = mimeType.includes('png') ? 'png' : 'jpg';
        const base64Only = imgDataUrl.includes(',') ? imgDataUrl.split(',')[1] : imgDataUrl;
        await copyTextSafe(message);
        await nativePlugin.exportBase64File({
          filename: `Bukti-${ticket.ticket_no || ticket.id}.${ext}`,
          mimeType,
          base64: base64Only
        });
        waDispatched = true;
      } else {
        window.open(waUrl, '_blank');
        waDispatched = true;
      }
    } else if (btn.attachPhoto && hasPhoto && /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || '') && typeof navigator.canShare === 'function') {
      const imgDataUrl = await resolveImageDataUrlForShare(ticket, selectedProofFile);
      if (imgDataUrl && imgDataUrl.startsWith('data:image/')) {
        try {
          const mimeMatch = imgDataUrl.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,/i);
          const mimeType = mimeMatch ? mimeMatch[1] : 'image/jpeg';
          const ext = mimeType.includes('png') ? 'png' : 'jpg';
          const blob = await (await fetch(imgDataUrl)).blob();
          const shareFile = new File([blob], `Bukti-${ticket.ticket_no || ticket.id}.${ext}`, { type: mimeType });
          if (navigator.canShare({ files: [shareFile] })) {
            await copyTextSafe(message);
            await navigator.share({ files: [shareFile], text: message, title: `Bukti ${ticket.ticket_no || ''}` });
            waDispatched = true;
          }
        } catch (shareErr) {
          if (shareErr && shareErr.name === 'AbortError') {
            // Fall through cleanly if user backed out of share sheet
          }
        }
      }
      if (!waDispatched) {
        window.open(waUrl, '_blank');
        waDispatched = true;
      }
    } else {
      window.open(waUrl, '_blank');
      waDispatched = true;
      if (btn.attachPhoto && hasPhoto) {
        const imgDataUrl = await resolveImageDataUrlForShare(ticket, selectedProofFile);
        if (imgDataUrl && imgDataUrl.startsWith('data:image/')) {
          webImageCopied = await copyImageDataUrlToClipboard(imgDataUrl);
        }
      }
    }
  }

  try {
    if (waDispatched) {
      const logWaType = ['otw', 'in_progress', 'done'].includes(btn.key)
        ? btn.key
        : (btn.label || btn.key || 'custom');
      await recordTicketWaSent(ticket.id, logWaType, message);
    }

    const targetStatus = (btn.targetStatus || '').trim();
    const notesChanged = Boolean(liveNotes && liveNotes !== String(ticket.resolution_notes || '').trim());
    const suggChanged = Boolean(liveSuggestion && liveSuggestion !== String(ticket.improvement_suggestion || '').trim());
    const willChangeStatus = Boolean(targetStatus && targetStatus !== ticket.status);

    if (willChangeStatus || selectedProofFile || notesChanged || suggChanged) {
      const nextStatus = targetStatus || ticket.status || 'assigned';
      const updated = await submitTicketStatusChange(ticket, nextStatus, {
        notes: liveNotes || ticket.resolution_notes || '',
        improvementSuggestion: liveSuggestion || ticket.improvement_suggestion || '',
        proofFile: selectedProofFile,
        isDraft: !willChangeStatus,
        actionLabel: willChangeStatus ? `${btn.emoji || ''} ${btn.label}`.trim() : ''
      });
      if (updated) {
        Object.assign(ticket, updated);
      }
    }

    if (window.soundAlert) window.soundAlert.playSuccess();

    const isResolvedStatus = targetStatus === 'resolved' || targetStatus === 'closed';
    if (willChangeStatus) {
      notifyNativeGeneric(
        isResolvedStatus ? `✅ Tiket Selesai: ${ticket.room_name}` : `${btn.emoji || '🔧'} ${btn.label}: ${ticket.room_name}`,
        isResolvedStatus
          ? `${ticket.ticket_no} telah selesai dikerjakan oleh ${getTicketTeamNamesDisplay(ticket)}${liveNotes ? ' • ' + liveNotes : ''}`
          : `${ticket.ticket_no} status: ${targetStatus.toUpperCase()}`,
        {
          ticketId: ticket.id,
          ticketNo: ticket.ticket_no,
          roomName: ticket.room_name,
          status: targetStatus,
          assignedTo: Number(ticket.assigned_to || 0),
          eventType: isResolvedStatus ? 'resolved' : 'status'
        }
      );
    }

    await loadTickets();
    await loadStats();
    if (currentTab === 'technician') loadTechnicianTickets();

    if (isResolvedStatus) {
      if (inModal) closeModal();
      Swal.fire({
        toast: true,
        position: 'top-end',
        icon: 'success',
        title: `✅ Tiket Selesai & Dikunci!`,
        text: webImageCopied
          ? `${ticket.ticket_no}: WA dibuka & foto disalin ke Clipboard (tekan Ctrl+V di chat WA Web jika ingin menempel gambar).`
          : `${ticket.ticket_no} (${ticket.room_name}) telah dikabarkan ke pelapor via WA`,
        showConfirmButton: false,
        timer: webImageCopied ? 6000 : 4500,
        timerProgressBar: true
      });
    } else {
      if (inModal) {
        await openTicketModal(ticket.id);
      }
      Swal.fire({
        toast: true,
        position: 'top-end',
        icon: 'success',
        title: `${btn.emoji || '✅'} ${btn.label}`,
        text: willChangeStatus
          ? `WA dibuka & status diubah menjadi ${targetStatus === 'in_progress' ? 'Sedang Diproses' : targetStatus.toUpperCase()}`
          : 'Pesan WhatsApp dibuka & aktivitas tercatat di log tiket.',
        showConfirmButton: false,
        timer: 3800,
        timerProgressBar: true
      });
    }
    return true;
  } catch (err) {
    Swal.fire('Error', err.message || 'Gagal menjalankan aksi tiket', 'error');
    return false;
  }
}

async function executeItActionButton(buttonId) {
  if (!selectedTicketForModal) return false;
  const buttons = getConfiguredActionButtons();
  const btn = buttons.find(b => b.id === buttonId || b.key === buttonId);
  if (!btn) return false;
  return executeItActionOnTicket(selectedTicketForModal, btn, { inModal: true });
}

async function executeItActionByTicketId(ticketId, buttonId) {
  const t = (allTickets || []).find(item => Number(item.id) === Number(ticketId)) || selectedTicketForModal;
  if (!t) return false;
  const buttons = getConfiguredActionButtons();
  const btn = buttons.find(b => b.id === buttonId || b.key === buttonId);
  if (!btn) return false;
  return executeItActionOnTicket(t, btn, { inModal: false });
}

async function openManageActionButtonsModal() {
  const modal = document.getElementById('actionButtonsManagerModal');
  if (!modal) return;
  renderActionButtonsManagerList();
  startNewActionButton();
  modal.classList.remove('hidden');
  await loadAppSettings();
  renderActionButtonsManagerList();
  renderActionButtonsInTicketModal();
}

function closeManageActionButtonsModal() {
  const modal = document.getElementById('actionButtonsManagerModal');
  if (modal) modal.classList.add('hidden');
}

function renderActionButtonsManagerList() {
  const container = document.getElementById('actionButtonsManagerList');
  if (!container) return;
  const buttons = getConfiguredActionButtons();
  container.innerHTML = '';

  const statusLabels = {
    '': 'Hanya Kirim WA (Status Tetap)',
    in_progress: 'Ubah Status → Sedang Diproses',
    pending: 'Ubah Status → Pending',
    resolved: 'Ubah Status → Selesai & Kunci',
    closed: 'Ubah Status → Ditutup'
  };

  buttons.forEach(btn => {
    const badgeCls = ACTION_BADGE_COLOR_MAP[btn.color] || ACTION_BADGE_COLOR_MAP.sky;
    const row = document.createElement('div');
    row.className = 'bg-white border border-slate-200 rounded-xl p-3 flex flex-wrap items-center justify-between gap-2 shadow-xs';
    row.innerHTML = `
      <div class="flex items-center gap-2.5 min-w-0">
        <span class="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border text-xs font-bold ${badgeCls}">
          <span>${esc(btn.emoji || '💬')}</span>
          <span>${esc(btn.label)}</span>
        </span>
        <div class="text-[11px] text-slate-600 min-w-0">
          <span class="font-semibold block truncate">${esc(statusLabels[btn.targetStatus || ''] || btn.targetStatus)}</span>
          <span class="text-[10px] text-slate-400">
            ${btn.requireNotes ? 'Wajib Hasil' : 'Tanpa Wajib Hasil'}${btn.attachPhoto ? ' • Foto WA APK' : ''}
          </span>
        </div>
      </div>
      <div class="flex items-center gap-1.5 shrink-0">
        <button type="button" onclick="editActionButton('${esc(btn.id)}')" class="px-2.5 py-1 bg-sky-50 hover:bg-sky-100 text-sky-700 border border-sky-200 rounded-lg text-[11px] font-bold transition">✏️ Edit</button>
        <button type="button" onclick="deleteActionButton('${esc(btn.id)}')" class="px-2.5 py-1 bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 rounded-lg text-[11px] font-bold transition">🗑️</button>
      </div>
    `;
    container.appendChild(row);
  });
}

function updateActionTemplatePreview() {
  const previewEl = document.getElementById('abTemplatePreview');
  if (!previewEl) return;
  const tpl = document.getElementById('abTemplate')?.value || '';
  const rawLabel = (document.getElementById('abLabel')?.value || '').trim();
  const sampleTicket = selectedTicketForModal || {
    ticket_no: 'TKT-202612-0001',
    room_name: 'Poli Umum',
    reporter_name: 'Ibu Sari',
    title: 'Printer/Jaringan tidak terhubung'
  };
  previewEl.textContent = renderActionWaTemplate(
    tpl,
    sampleTicket,
    'Menunggu vendor memperbaiki perangkat.',
    'Perlu pengecekan berkala.',
    { actionLabel: rawLabel || 'Nama Button' }
  );
}

function startNewActionButton() {
  document.getElementById('abEditId').value = '';
  document.getElementById('abFormTitle').textContent = '➕ Tambah Button Baru';
  document.getElementById('abSubmitBtn').textContent = 'Tambah Button';
  document.getElementById('abEmoji').value = '💬';
  document.getElementById('abLabel').value = '';
  document.getElementById('abColor').value = 'indigo';
  document.getElementById('abTargetStatus').value = '';
  document.getElementById('abRequireNotes').checked = false;
  document.getElementById('abAttachPhoto').checked = false;
  document.getElementById('abTemplate').value =
    'Halo {pelapor},\n\nUpdate status penanganan kendala IT di *{ruangan}* (Tiket: *{tiket}*): *{aksi}* oleh *{teknisi}* (Tim IT RSUD Labuha).\n\n*Keluhan:*\n{keluhan}\n\n*Keterangan / Tindak Lanjut:*\n{hasil}\n\n🔍 *Pantau Progres:* {link}\n\nTerima kasih.';
  updateActionTemplatePreview();
}

function editActionButton(buttonId) {
  const buttons = getConfiguredActionButtons();
  const btn = buttons.find(b => b.id === buttonId);
  if (!btn) return;
  document.getElementById('abEditId').value = btn.id;
  document.getElementById('abFormTitle').textContent = `✏️ Edit Button: ${btn.label}`;
  document.getElementById('abSubmitBtn').textContent = 'Simpan Perubahan Button';
  document.getElementById('abEmoji').value = btn.emoji || '💬';
  document.getElementById('abLabel').value = btn.label || '';
  document.getElementById('abColor').value = btn.color || 'sky';
  document.getElementById('abTargetStatus').value = btn.targetStatus || '';
  document.getElementById('abRequireNotes').checked = Boolean(btn.requireNotes);
  document.getElementById('abAttachPhoto').checked = Boolean(btn.attachPhoto);
  document.getElementById('abTemplate').value = btn.template || '';
  updateActionTemplatePreview();
  document.getElementById('abLabel').focus();
}

function insertActionPlaceholder(token) {
  const ta = document.getElementById('abTemplate');
  if (!ta) return;
  const start = ta.selectionStart ?? ta.value.length;
  const end = ta.selectionEnd ?? ta.value.length;
  ta.value = ta.value.slice(0, start) + token + ta.value.slice(end);
  ta.focus();
  const nextPos = start + token.length;
  ta.setSelectionRange(nextPos, nextPos);
  updateActionTemplatePreview();
}

async function submitActionButtonForm(event) {
  event.preventDefault();
  const editId = (document.getElementById('abEditId')?.value || '').trim();
  const label = (document.getElementById('abLabel')?.value || '').trim();
  const emoji = (document.getElementById('abEmoji')?.value || '💬').trim() || '💬';
  const color = (document.getElementById('abColor')?.value || 'sky').trim();
  const targetStatus = (document.getElementById('abTargetStatus')?.value || '').trim();
  const requireNotes = Boolean(document.getElementById('abRequireNotes')?.checked);
  const attachPhoto = Boolean(document.getElementById('abAttachPhoto')?.checked);
  const template = (document.getElementById('abTemplate')?.value || '').trim();

  if (!label || !template) {
    Swal.fire('Peringatan', 'Nama button dan template pesan WhatsApp wajib diisi.', 'warning');
    return;
  }

  const list = getConfiguredActionButtons().map(item => Object.assign({}, item));
  if (editId) {
    const idx = list.findIndex(item => item.id === editId);
    if (idx !== -1) {
      list[idx] = Object.assign({}, list[idx], {
        label,
        emoji,
        color,
        targetStatus,
        requireNotes,
        attachPhoto,
        template
      });
    }
  } else {
    const slug = label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'custom';
    list.push({
      id: `btn_${slug}_${Date.now()}`,
      key: `${slug}_${Date.now()}`,
      label,
      emoji,
      color,
      targetStatus,
      requireNotes,
      attachPhoto,
      template
    });
  }

  try {
    await persistConfiguredActionButtons(list);
    renderActionButtonsManagerList();
    startNewActionButton();
    Swal.fire({
      toast: true,
      position: 'top-end',
      icon: 'success',
      title: editId ? 'Button Diperbarui!' : 'Button Baru Ditambahkan!',
      text: 'Perubahan langsung aktif di modal tiket & HP teknisi.',
      showConfirmButton: false,
      timer: 2500
    });
  } catch (err) {
    Swal.fire('Error', err.message, 'error');
  }
}

async function deleteActionButton(buttonId) {
  const list = getConfiguredActionButtons();
  if (list.length <= 1) {
    Swal.fire('Peringatan', 'Minimal harus ada 1 button aksi yang aktif.', 'warning');
    return;
  }
  const target = list.find(b => b.id === buttonId);
  const ans = await Swal.fire({
    icon: 'warning',
    title: `Hapus Button "${target?.label || ''}"?`,
    text: 'Button akan dihapus untuk seluruh petugas IT. Anda tetap bisa Reset Bawaan kapan saja.',
    showCancelButton: true,
    confirmButtonText: 'Ya, Hapus',
    cancelButtonText: 'Batal',
    confirmButtonColor: '#e11d48'
  });
  if (!ans.isConfirmed) return;

  try {
    await persistConfiguredActionButtons(list.filter(b => b.id !== buttonId));
    renderActionButtonsManagerList();
    startNewActionButton();
  } catch (err) {
    Swal.fire('Error', err.message, 'error');
  }
}

async function resetDefaultActionButtons() {
  const ans = await Swal.fire({
    icon: 'question',
    title: 'Kembalikan 3 Button Bawaan?',
    text: 'Mengembalikan button OTW Lokasi, Sedang Diproses, dan Selesai ke setelan awal.',
    showCancelButton: true,
    confirmButtonText: 'Ya, Kembalikan',
    cancelButtonText: 'Batal'
  });
  if (!ans.isConfirmed) return;

  try {
    await persistConfiguredActionButtons(getDefaultItActionButtons());
    renderActionButtonsManagerList();
    startNewActionButton();
    Swal.fire({
      toast: true,
      position: 'top-end',
      icon: 'success',
      title: 'Button dikembalikan ke setelan awal!',
      showConfirmButton: false,
      timer: 2000
    });
  } catch (err) {
    Swal.fire('Error', err.message, 'error');
  }
}

// Technician Ward Mode
function loadTechnicianTickets() {
  const container = document.getElementById('techTicketList');
  container.innerHTML = '';

  const techNameEl = document.getElementById('techDisplayName');
  const techRoleEl = document.getElementById('techRoleBadge');
  if (techNameEl) {
    techNameEl.textContent = activeUser.name || activeUser.username;
  }
  if (techRoleEl) {
    const isCoord = activeUser.role === 'koordinator' || activeUser.role === 'kepala_it' || activeUser.role === 'superadmin';
    techRoleEl.textContent = isCoord ? 'Koordinator IT' : 'Teknisi IT';
  }

  const myTickets = allTickets.filter(t => isUserInTicketTeam(t, activeUser) && t.status !== 'resolved' && t.status !== 'closed');
  document.getElementById('techActiveCount').textContent = myTickets.length;
  document.getElementById('badgeMyTickets').textContent = myTickets.length;

  if (myTickets.length === 0) {
    container.innerHTML = `
      <div class="bg-white p-8 rounded-2xl text-center border border-slate-200">
        <div class="text-4xl mb-2">🎉</div>
        <h4 class="font-bold text-slate-800 text-sm">Tidak Ada Tugas Aktif Saat Ini</h4>
        <p class="text-xs text-slate-400 mt-1">Semua tiket yang ditugaskan kepada Anda telah terselesaikan dengan baik.</p>
      </div>
    `;
    return;
  }

  const actionButtons = getConfiguredActionButtons();
  const statusLabels = {
    assigned: 'Diambil / Ditugaskan',
    in_progress: 'Sedang Diproses',
    pending: 'Pending'
  };

  myTickets.forEach(t => {
    const card = document.createElement('div');
    card.className = 'bg-white p-4 sm:p-5 rounded-2xl border border-slate-200 shadow-sm space-y-3';
    const { fullText: techDateText } = formatTicketCreatedDateTime(t.created_at);
    const team = getTicketTeam(t);
    const teamChipHtml = team.length > 1
      ? `<span class="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-teal-50 text-teal-800 border border-teal-200">🤝 Tim (${team.length}): ${esc(t.assigned_to_name || team.map(c => c.name).join(', '))}</span>`
      : '';
    const quickButtonsHtml = actionButtons.map(btn => {
      const cls = ACTION_BTN_COLOR_MAP[btn.color] || ACTION_BTN_COLOR_MAP.sky;
      return `<button type="button" onclick="executeItActionByTicketId(${t.id}, '${esc(btn.id)}')" class="px-3 py-2 ${cls} rounded-xl text-xs font-bold transition flex items-center space-x-1 shadow-sm"><span>${esc(btn.emoji || '💬')}</span><span>${esc(btn.label)}</span></button>`;
    }).join('');

    card.innerHTML = `
      <div class="flex flex-wrap items-center justify-between gap-2">
        <span class="font-mono font-bold text-xs text-sky-700">${esc(t.ticket_no)}</span>
        <div class="flex flex-wrap items-center gap-1.5">
          <span class="px-2 py-0.5 rounded text-[10px] font-bold bg-sky-100 text-sky-800">${esc(statusLabels[t.status] || t.status)}</span>
          <span class="px-2 py-0.5 rounded text-[10px] font-bold uppercase ${t.priority === 'critical' ? 'bg-rose-100 text-rose-700' : 'bg-slate-100 text-slate-700'}">
            ${esc(t.priority)}
          </span>
        </div>
      </div>
      <div class="flex flex-wrap items-center gap-1.5">
        <span class="ticket-date-chip">🕒 ${techDateText}</span>
        ${teamChipHtml}
      </div>
      <div>
        <h3 class="font-bold text-slate-800 text-sm">${esc(t.title)}</h3>
        <p class="text-xs text-slate-500 mt-1 whitespace-pre-line line-clamp-6">${esc(stripAttachmentFooterFromDesc(t.description).cleanDesc)}</p>
      </div>
      <div class="p-3 bg-slate-50 rounded-xl text-xs space-y-1">
        <p><strong>🏥 Lokasi:</strong> ${esc(t.room_name)}</p>
        <p><strong>👤 Pelapor:</strong> ${esc(t.reporter_name)} (${esc(t.reporter_phone)})</p>
      </div>
      <div class="pt-2 flex flex-wrap gap-2">
        ${quickButtonsHtml}
        <button type="button" onclick="openTicketModal(${t.id})" class="flex-1 min-w-[120px] py-2 px-3 bg-slate-800 hover:bg-black text-white rounded-xl text-xs font-bold transition">
          Buka Detail / Isi Hasil
        </button>
      </div>
    `;
    container.appendChild(card);
  });

  lucide.createIcons();
}

function getTicketPublicTrackingUrl(ticketNo) {
  let baseOrigin = '';
  const configured = String((appSettings && appSettings.app_server_url) || '').trim();
  if (configured && /^https?:\/\//i.test(configured) && !configured.includes('localhost') && !configured.includes('127.0.0.1')) {
    try {
      baseOrigin = new URL(configured).origin;
    } catch (e) { }
  }
  if (!baseOrigin && typeof window !== 'undefined' && window.location && /^https?:$/i.test(window.location.protocol)) {
    const host = window.location.hostname || '';
    if (host && host !== 'localhost' && host !== '127.0.0.1') {
      baseOrigin = window.location.origin;
    }
  }
  if (!baseOrigin) {
    baseOrigin = 'https://etiket-rsud-labuha.etiket-itrsudlabuha.workers.dev';
  }
  return `${baseOrigin}/track.html?ticket=${encodeURIComponent(ticketNo || '')}`;
}

function buildWhatsAppMessage(ticket, type, liveNotes, liveSuggestion, options = {}) {
  const buttons = getConfiguredActionButtons();
  const matched = buttons.find(b => b.key === type || b.id === type);
  if (matched && matched.template) {
    return renderActionWaTemplate(matched.template, ticket, liveNotes, liveSuggestion, {
      ...options,
      actionLabel: matched.label || options.actionLabel
    });
  }
  const techName = getTicketTeamNamesDisplay(ticket);
  const reporterName = ticket?.reporter_name || 'Bapak/Ibu';
  const roomName = ticket?.room_name || 'Ruangan RSUD';
  const ticketNo = ticket?.ticket_no || '';
  const rawTitle = String(ticket?.title || '').trim();
  const rawDesc = String(ticket?.description || '').trim();
  const fullProblem = (rawDesc && rawDesc.length >= rawTitle.length) ? rawDesc : (rawTitle || '-');
  const actionText = String(liveNotes !== undefined ? liveNotes : (ticket?.resolution_notes || '')).trim();
  const suggText = String(liveSuggestion !== undefined ? liveSuggestion : (ticket?.improvement_suggestion || '')).trim();
  const trackingUrl = ticketNo ? getTicketPublicTrackingUrl(ticketNo) : '';
  const hasPhoto = Boolean(options.hasPhoto || ticket?.proof_photo_url || ticket?.photo_url);

  if (type === 'otw') {
    let otwMsg = `Halo ${reporterName},\n\nSaya *${techName}* dari Tim IT RSUD Labuha saat ini *SEDANG MENUJU KE ${roomName}* (Tiket: *${ticketNo}*).\n\n*Keluhan / Penjelasan:*\n${fullProblem}`;
    if (actionText) {
      otwMsg += `\n\n*Catatan / Tindakan Awal:*\n${actionText}`;
    }
    if (trackingUrl) {
      otwMsg += `\n\n🔍 *Pantau Progres:* ${trackingUrl}`;
    }
    otwMsg += `\n\nMohon ditunggu, terima kasih.`;
    return otwMsg;
  }

  let msg = `Halo ${reporterName},\n\nLaporan kendala IT di *${roomName}* (Tiket: *${ticketNo}*) telah ditangani oleh *${techName}* (Tim IT RSUD Labuha).\n\n*Keluhan / Penjelasan Masalah:*\n${fullProblem}`;
  if (actionText) {
    msg += `\n\n*Hasil Pengerjaan / Tindak Lanjut:*\n${actionText}`;
  } else {
    msg += `\n\nStatus pengerjaan saat ini telah dinyatakan *SELESAI DIPERBAIKI*.`;
  }
  if (suggText) {
    msg += `\n\n*Usulan Perbaikan:*\n${suggText}`;
  }
  if (trackingUrl) {
    msg += hasPhoto
      ? `\n\n📸 *Lihat Foto Bukti & Rincian Lengkap:*\n${trackingUrl}`
      : `\n\n🔍 *Rincian Penanganan & Beri Rating:*\n${trackingUrl}`;
  }
  msg += `\n\nSilakan dicek kembali fungsinya. Terima kasih atas kerja samanya.`;
  return msg;
}

async function fileToImageDataUrl(file) {
  if (!file) return '';
  if (typeof window.compressImageFile === 'function') {
    try {
      return await window.compressImageFile(file, { maxDim: 960, quality: 0.70, maxLength: 450000 });
    } catch (e) { }
  }
  return new Promise((resolve) => {
    const fr = new FileReader();
    fr.onload = () => resolve(typeof fr.result === 'string' ? fr.result : '');
    fr.onerror = () => resolve('');
    fr.readAsDataURL(file);
  });
}

async function resolveImageDataUrlForShare(ticket, proofFile) {
  if (proofFile) {
    const dataUrl = await fileToImageDataUrl(proofFile);
    if (dataUrl) return dataUrl;
  }
  if (ticket) {
    applyCachedPhotosToTicket(ticket);
  }
  let srcUrl = ticket?.proof_photo_url || ticket?.photo_url || '';
  if (!srcUrl && ticket?.id && (ticket.has_proof || ticket.has_photo)) {
    try {
      const detailRes = await fetch(`/api/tickets/${ticket.id}`);
      if (detailRes && detailRes.ok) {
        const detailData = await detailRes.json();
        if (detailData && detailData.ticket) {
          cacheTicketPhotos(detailData.ticket);
          Object.assign(ticket, {
            photo_url: detailData.ticket.photo_url || ticket.photo_url,
            proof_photo_url: detailData.ticket.proof_photo_url || ticket.proof_photo_url
          });
          srcUrl = ticket.proof_photo_url || ticket.photo_url || '';
        }
      }
    } catch (e) { }
  }
  if (!srcUrl) return '';
  if (String(srcUrl).startsWith('data:image/')) return srcUrl;
  if (typeof window.imageUrlToDataUrl === 'function') {
    const viaHelper = await window.imageUrlToDataUrl(srcUrl);
    if (viaHelper) return viaHelper;
  }
  try {
    const resp = await fetch(srcUrl);
    if (!resp.ok) return '';
    const blob = await resp.blob();
    return await new Promise((resolve) => {
      const fr = new FileReader();
      fr.onload = () => resolve(typeof fr.result === 'string' ? fr.result : '');
      fr.onerror = () => resolve('');
      fr.readAsDataURL(blob);
    });
  } catch (e) {
    return '';
  }
}

async function saveTicketDraftBeforeWa(ticket, liveNotes, liveSuggestion, proofFile) {
  if (!ticket || !ticket.id) return ticket;
  const isDone = ticket.status === 'resolved' || ticket.status === 'closed';
  if (isDone) return ticket;

  const trimmedNotes = String(liveNotes || '').trim();
  const trimmedSugg = String(liveSuggestion || '').trim();
  const notesChanged = trimmedNotes && trimmedNotes !== String(ticket.resolution_notes || '').trim();
  const suggChanged = trimmedSugg && trimmedSugg !== String(ticket.improvement_suggestion || '').trim();
  if (!proofFile && !notesChanged && !suggChanged) return ticket;

  try {
    const draftStatus = ticket.status === 'pending' ? 'pending' : (ticket.status === 'in_progress' ? 'in_progress' : 'assigned');
    const updated = await submitTicketStatusChange(ticket, draftStatus, {
      notes: trimmedNotes || ticket.resolution_notes || '',
      improvementSuggestion: trimmedSugg || ticket.improvement_suggestion || '',
      proofFile,
      isDraft: true
    });
    if (updated) {
      Object.assign(ticket, updated);
      const idx = (allTickets || []).findIndex(item => Number(item.id) === Number(ticket.id));
      if (idx !== -1) {
        allTickets[idx] = Object.assign({}, allTickets[idx], updated);
      }
      if (selectedTicketForModal && Number(selectedTicketForModal.id) === Number(ticket.id)) {
        if (updated.proof_photo_url) {
          const proofWrap = document.getElementById('modalProofPhotoWrap');
          const proofImg = document.getElementById('modalProofPhotoPreview');
          const photosSec = document.getElementById('modalPhotosSection');
          if (proofImg) proofImg.src = updated.proof_photo_url;
          if (proofWrap) proofWrap.classList.remove('hidden');
          if (photosSec) photosSec.classList.remove('hidden');
        }
        const proofInput = document.getElementById('modalProofPhoto');
        if (proofInput && proofFile) proofInput.value = '';
      }
    }
  } catch (e) {
    console.warn('Draft save before WA warning:', e);
  }
  return ticket;
}

async function recordTicketWaSent(ticketId, waType, message) {
  try {
    const res = await fetch(`/api/tickets/${ticketId}/wa-log`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        wa_type: waType,
        user_name: activeUser ? activeUser.name : 'Tim IT RSUD Labuha',
        message
      })
    });
    const data = await res.json();
    const waSentAt = data?.wa_sent_at || new Date().toISOString();

    if (selectedTicketForModal && Number(selectedTicketForModal.id) === Number(ticketId)) {
      selectedTicketForModal.wa_sent_at = selectedTicketForModal.wa_sent_at || waSentAt;
      selectedTicketLogs.push({
        action: `KIRIM WA KE PELAPOR (${String(waType).toUpperCase()})`,
        notes: message,
        user_name: activeUser ? activeUser.name : 'Tim IT RSUD Labuha',
        created_at: waSentAt
      });
      refreshModalWaStatusBadge();
      renderModalLogsList(selectedTicketLogs);
    }

    const idx = (allTickets || []).findIndex(item => Number(item.id) === Number(ticketId));
    if (idx !== -1) {
      allTickets[idx].wa_sent_at = allTickets[idx].wa_sent_at || waSentAt;
    }
    return waSentAt;
  } catch (err) {
    console.warn('Gagal menyimpan log WA:', err);
    return null;
  }
}

async function dispatchDirectWa(ticket, type, liveNotes, liveSuggestion) {
  if (!ticket) return false;
  const reporterPhone = ticket.reporter_phone || '';
  if (!reporterPhone) {
    Swal.fire('Info', 'Nomor WhatsApp pelapor tidak tertera', 'info');
    return false;
  }

  const cleanPhone = normalizeWaPhone(reporterPhone);

  const inThisModal = selectedTicketForModal && Number(selectedTicketForModal.id) === Number(ticket.id);
  const proofInput = inThisModal ? document.getElementById('modalProofPhoto') : null;
  const selectedProofFile = proofInput && proofInput.files && proofInput.files[0] ? proofInput.files[0] : null;
  const hasPhoto = Boolean(selectedProofFile || ticket.proof_photo_url || ticket.photo_url || ticket.has_proof || ticket.has_photo);

  const message = buildWhatsAppMessage(ticket, type, liveNotes, liveSuggestion, { hasPhoto });
  const waUrl = `https://wa.me/${cleanPhone}?text=${encodeURIComponent(message)}`;

  const nativePlugin = window.Capacitor?.Plugins?.EtiketNative;
  if (hasPhoto && nativePlugin && typeof nativePlugin.shareToWhatsApp === 'function') {
    const imgDataUrl = await resolveImageDataUrlForShare(ticket, selectedProofFile);
    await saveTicketDraftBeforeWa(ticket, liveNotes, liveSuggestion, selectedProofFile);
    if (imgDataUrl && imgDataUrl.startsWith('data:image/')) {
      try {
        const mimeMatch = imgDataUrl.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,/i);
        const mimeType = mimeMatch ? mimeMatch[1] : 'image/jpeg';
        const ext = mimeType.includes('png') ? 'png' : 'jpg';
        const shareRes = await nativePlugin.shareToWhatsApp({
          phone: cleanPhone,
          message,
          imageBase64: imgDataUrl,
          mimeType,
          filename: `Bukti-${ticket.ticket_no || ticket.id}.${ext}`
        });
        if (shareRes && shareRes.ok) {
          await recordTicketWaSent(ticket.id, type, message);
          return true;
        }
      } catch (nativeErr) {
        console.warn('Native WhatsApp image share fallback ke wa.me:', nativeErr);
      }
    }
    window.open(waUrl, '_blank');
    await recordTicketWaSent(ticket.id, type, message);
    return true;
  }

  window.open(waUrl, '_blank');
  await saveTicketDraftBeforeWa(ticket, liveNotes, liveSuggestion, selectedProofFile);
  await recordTicketWaSent(ticket.id, type, message);
  return true;
}

async function copyImageDataUrlToClipboard(imgDataUrl) {
  if (!imgDataUrl || !navigator.clipboard || typeof ClipboardItem === 'undefined') return false;
  try {
    const img = await new Promise((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = reject;
      el.src = imgDataUrl;
    });
    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth || img.width || 1;
    canvas.height = img.naturalHeight || img.height || 1;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0);
    const pngBlob = await new Promise(res => canvas.toBlob(res, 'image/png'));
    if (!pngBlob) return false;
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': pngBlob })]);
    return true;
  } catch (e) {
    return false;
  }
}

function stripAttachmentFooterFromDesc(rawDesc) {
  const full = String(rawDesc || '');
  const markerRe = /\n*Lampiran Foto Penunjang\s*:\s*\n([\s\S]*)$/i;
  const match = full.match(markerRe);
  const attachments = [];
  let cleanDesc = full;
  if (match) {
    const blockLines = String(match[1] || '').split(/\r?\n/);
    let allValid = true;
    for (const ln of blockLines) {
      const trimmed = ln.trim();
      if (!trimmed) continue;
      const m = trimmed.match(/^-?\s*(Foto [^:\n]+?)\s*:\s*((?:https?:\/\/|data:image\/|\/uploads\/)\S+)$/i);
      if (m) {
        attachments.push({ label: m[1].trim(), url: m[2].trim() });
      } else {
        allValid = false;
        break;
      }
    }
    if (allValid && attachments.length > 0) {
      cleanDesc = full.slice(0, match.index).trim();
    }
  }
  return { cleanDesc, attachments };
}

function extractUploadedTicketPhotos(ticket) {
  const result = [];
  const seenUrls = new Set();
  const { attachments } = stripAttachmentFooterFromDesc(ticket?.description || '');
  const attachMap = new Map();
  attachments.forEach(a => {
    if (a.url && !attachMap.has(a.url)) attachMap.set(a.url, a.label);
  });

  if (ticket && ticket.photo_url) {
    const primaryUrl = String(ticket.photo_url).trim();
    seenUrls.add(primaryUrl);
    result.push({
      label: attachMap.get(primaryUrl) || '📷 Foto Kendala dari Pelapor',
      url: primaryUrl
    });
  }

  attachments.forEach(a => {
    if (a.url && !seenUrls.has(a.url)) {
      seenUrls.add(a.url);
      result.push({ label: `📸 ${a.label}`, url: a.url });
    }
  });
  return result;
}

function parseStructuredTicketFields(rawDesc) {
  const { cleanDesc } = stripAttachmentFooterFromDesc(rawDesc);
  const lines = String(cleanDesc || '').split(/\r?\n/);
  const fields = [];
  let matchedLineCount = 0;
  let nonEmptyCount = 0;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    nonEmptyCount += 1;
    const m = rawLine.match(/^\s*([A-Za-z0-9][A-Za-z0-9 ()\/._-]{1,48}?)\s*:\s*(.*)$/);
    const keyCandidate = m ? m[1].trim() : '';
    const isLikelyNonField = !m || /^(https?|ftp)$/i.test(keyCandidate) || /^\d{1,2}$/.test(keyCandidate);
    if (!isLikelyNonField) {
      matchedLineCount += 1;
      fields.push({ label: keyCandidate, value: String(m[2] ?? '').trim() });
    } else if (fields.length > 0) {
      const prev = fields[fields.length - 1];
      prev.value = prev.value ? `${prev.value}\n${trimmed}` : trimmed;
    }
  }

  const hasSisruteHint = fields.some(f => /^(no\s*rm|nama\s*pasien|diagnosa|faskes\s*tujuan)/i.test(f.label));
  const isStructured = fields.length >= 3 && (hasSisruteHint || matchedLineCount >= Math.max(3, Math.ceil(nonEmptyCount * 0.4)));
  return { isStructured, fields, cleanDesc };
}

function renderModalDescription(ticket) {
  const modalDescEl = document.getElementById('modalDesc');
  const fieldsWrap = document.getElementById('modalDescFields');
  const parsed = parseStructuredTicketFields(ticket?.description || '');
  window._modalStructuredFields = parsed.fields;
  window._modalCleanDescText = parsed.cleanDesc;

  if (modalDescEl) {
    modalDescEl.textContent = parsed.cleanDesc;
  }

  if (!fieldsWrap) return;
  if (!parsed.isStructured) {
    fieldsWrap.innerHTML = '';
    fieldsWrap.classList.add('hidden');
    if (modalDescEl) modalDescEl.classList.remove('hidden');
    return;
  }

  if (modalDescEl) modalDescEl.classList.add('hidden');
  fieldsWrap.classList.remove('hidden');

  const isWideField = (label, value) => {
    const lower = label.toLowerCase();
    return lower.includes('alamat')
      || lower.includes('diagnosa')
      || lower.includes('alasan')
      || lower.includes('faskes')
      || lower.includes('anamnesis')
      || lower.includes('terapi')
      || lower.includes('tindakan')
      || lower.includes('keterangan')
      || String(value || '').length > 42
      || String(value || '').includes('\n');
  };

  fieldsWrap.innerHTML = `
    <div class="flex flex-wrap items-center justify-between gap-1.5 px-1">
      <span class="text-[10.5px] font-bold text-sky-900">📋 ${parsed.fields.length} Kolom Data — klik <b>Salin</b> pada masing-masing kolom</span>
    </div>
    <div class="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
      ${parsed.fields.map((f, idx) => {
        const spanClass = isWideField(f.label, f.value) ? 'sm:col-span-2' : '';
        const isPlaceholder = !f.value || f.value === '-';
        return `
          <div class="${spanClass} bg-white rounded-lg border border-sky-200/80 px-2.5 py-2 flex items-start justify-between gap-2 min-w-0">
            <div class="min-w-0 flex-1">
              <span class="block text-[10px] font-bold text-slate-500 uppercase tracking-wide truncate">${esc(f.label)}</span>
              <span class="block text-xs font-semibold ${isPlaceholder ? 'text-slate-400' : 'text-slate-800'} break-words whitespace-pre-line select-all mt-0.5">${esc(f.value || '-')}</span>
            </div>
            <button type="button" onclick="copySingleModalField(this, ${idx})" class="px-2 py-1 rounded-md bg-sky-50 hover:bg-sky-100 text-sky-800 border border-sky-200 text-[10px] font-bold transition shrink-0 active:scale-95" title="Salin nilai ${esc(f.label)}">
              📋 Salin
            </button>
          </div>
        `;
      }).join('')}
    </div>
  `;
}

async function copySingleModalField(btnEl, idx) {
  const list = window._modalStructuredFields || [];
  const item = list[idx];
  if (!item) return;
  const val = String(item.value ?? '');
  await copyTextSafe(val);
  if (btnEl) {
    if (!btnEl.dataset.origHtml) btnEl.dataset.origHtml = btnEl.innerHTML;
    btnEl.innerHTML = '✓ Disalin';
    btnEl.classList.remove('bg-sky-50', 'hover:bg-sky-100', 'text-sky-800', 'border-sky-200');
    btnEl.classList.add('bg-emerald-600', 'text-white', 'border-emerald-700');
    clearTimeout(btnEl._copyResetTimer);
    btnEl._copyResetTimer = setTimeout(() => {
      btnEl.innerHTML = btnEl.dataset.origHtml || '📋 Salin';
      btnEl.classList.remove('bg-emerald-600', 'text-white', 'border-emerald-700');
      btnEl.classList.add('bg-sky-50', 'hover:bg-sky-100', 'text-sky-800', 'border-sky-200');
    }, 1500);
  }
  Swal.fire({
    toast: true,
    position: 'top-end',
    icon: 'success',
    title: `Disalin: ${item.label}`,
    showConfirmButton: false,
    timer: 1400
  });
}

async function copyModalDescText() {
  const raw = String(window._modalCleanDescText || selectedTicketForModal?.description || document.getElementById('modalDesc')?.textContent || '').trim();
  if (!raw) return;
  await copyTextSafe(raw);
  Swal.fire({
    toast: true,
    position: 'top-end',
    icon: 'success',
    title: 'Semua rincian tiket disalin!',
    showConfirmButton: false,
    timer: 2000
  });
}

async function blobToPureBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const str = String(reader.result || '');
      resolve(str.includes(',') ? str.split(',')[1] : str);
    };
    reader.onerror = () => reject(new Error('Gagal membaca data gambar'));
    reader.readAsDataURL(blob);
  });
}

async function downloadTicketPhoto(src, filenameBase, triggerBtn = null) {
  if (!src) return;
  const origHtml = triggerBtn ? triggerBtn.innerHTML : '';
  if (triggerBtn) {
    triggerBtn.disabled = true;
    triggerBtn.innerHTML = '⏳ Mengunduh...';
  }
  try {
    let blob;
    if (String(src).startsWith('data:image/')) {
      const parts = String(src).split(',');
      const mimeMatch = (parts[0] || '').match(/data:([^;]+);base64/i);
      const mime = mimeMatch ? mimeMatch[1] : 'image/jpeg';
      const bin = atob(parts[1] || '');
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      blob = new Blob([bytes], { type: mime });
    } else {
      const resp = await fetch(src);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      blob = await resp.blob();
    }

    const mime = (blob.type && blob.type.startsWith('image/')) ? blob.type : 'image/jpeg';
    const ext = mime.includes('png') ? 'png' : (mime.includes('webp') ? 'webp' : 'jpg');
    const cleanBase = String(filenameBase || 'Foto-ETIKET')
      .replace(/[^\w.-]+/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-|-$/g, '');
    const safeName = /\.(jpe?g|png|webp)$/i.test(cleanBase) ? cleanBase : `${cleanBase || 'Foto-ETIKET'}.${ext}`;

    const nativePlugin = window.Capacitor?.Plugins?.EtiketNative;
    if (nativePlugin) {
      const base64 = await blobToPureBase64(blob);
      if (typeof nativePlugin.saveImageToDevice === 'function') {
        const res = await nativePlugin.saveImageToDevice({ filename: safeName, mimeType: mime, base64 });
        if (triggerBtn) triggerBtn.innerHTML = '✓ Tersimpan';
        Swal.fire({
          toast: true,
          position: 'top-end',
          icon: 'success',
          title: res?.savedToGallery ? `Foto disimpan ke Galeri (${safeName})` : `Foto diekspor (${safeName})`,
          showConfirmButton: false,
          timer: 2500
        });
        return;
      }
      if (typeof nativePlugin.exportBase64File === 'function') {
        await nativePlugin.exportBase64File({ filename: safeName, mimeType: mime, base64 });
        if (triggerBtn) triggerBtn.innerHTML = '✓ Diekspor';
        return;
      }
    }

    const blobUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = blobUrl;
    a.download = safeName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(blobUrl), 10000);
    if (triggerBtn) triggerBtn.innerHTML = '✓ Diunduh';
  } catch (err) {
    console.warn('downloadTicketPhoto error:', err);
    Swal.fire('Gagal Mengunduh Foto', err.message || 'Coba buka foto lalu tekan simpan.', 'error');
  } finally {
    if (triggerBtn) {
      setTimeout(() => {
        triggerBtn.disabled = false;
        triggerBtn.innerHTML = origHtml || '⬇️ Unduh Foto';
      }, 1600);
    }
  }
}

async function downloadModalPhoto(target, triggerBtn) {
  const photos = window._modalUploadedPhotos || {};
  const tNo = (selectedTicketForModal && selectedTicketForModal.ticket_no) || 'etiket';
  let item = null;
  if (target === 'issue') item = photos.issue;
  else if (target === 'proof') item = photos.proof;
  else if (typeof target === 'number' && Array.isArray(photos.extra)) item = photos.extra[target];
  if (!item || !item.url) return;
  const labelSlug = String(item.label || 'Foto').replace(/[^\w\s-]+/g, '').trim();
  await downloadTicketPhoto(item.url, `Foto-${tNo}-${labelSlug}`, triggerBtn);
}

function openModalExtraLightbox(idx) {
  const photos = window._modalUploadedPhotos || {};
  const item = Array.isArray(photos.extra) ? photos.extra[idx] : null;
  if (!item || !item.url) return;
  const tNo = (selectedTicketForModal && selectedTicketForModal.ticket_no) || '';
  openImageLightbox(item.url, `${item.label}${tNo ? ' - ' + tNo : ''}`);
}

async function copyTextSafe(text) {
  if (!text) return false;
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch (e) { }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0;';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return Boolean(ok);
  } catch (e) {
    return false;
  }
}

async function dispatchWaPhotoShare(ticket, imgDataUrl, message, waType = 'done_photo') {
  await copyTextSafe(message);
  const cleanPhone = normalizeWaPhone(ticket?.reporter_phone);

  const mimeMatch = imgDataUrl.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,/i);
  const mimeType = mimeMatch ? mimeMatch[1] : 'image/jpeg';
  const ext = mimeType.includes('png') ? 'png' : 'jpg';
  const filename = `Bukti-${ticket.ticket_no || ticket.id}.${ext}`;
  const nativePlugin = window.Capacitor?.Plugins?.EtiketNative;

  if (nativePlugin && typeof nativePlugin.shareToWhatsApp === 'function') {
    const shareRes = await nativePlugin.shareToWhatsApp({
      phone: cleanPhone,
      message,
      imageBase64: imgDataUrl,
      mimeType,
      filename
    });
    if (shareRes && shareRes.ok) {
      await recordTicketWaSent(ticket.id, waType, message);
      return true;
    }
  }

  if (nativePlugin && typeof nativePlugin.exportBase64File === 'function') {
    const base64Only = imgDataUrl.includes(',') ? imgDataUrl.split(',')[1] : imgDataUrl;
    Swal.fire({
      toast: true,
      position: 'top-end',
      icon: 'success',
      title: 'Teks penjelasan disalin! Pilih WhatsApp lalu Tempel (Paste) keterangan.',
      showConfirmButton: false,
      timer: 4000
    });
    await nativePlugin.exportBase64File({ filename, mimeType, base64: base64Only });
    await recordTicketWaSent(ticket.id, waType, message);
    return true;
  }

  try {
    const blob = await (await fetch(imgDataUrl)).blob();
    const file = new File([blob], filename, { type: mimeType });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({ files: [file], text: message, title: `Bukti ${ticket.ticket_no}` });
      await recordTicketWaSent(ticket.id, waType, message);
      return true;
    }
  } catch (shareErr) {
    if (shareErr && shareErr.name === 'AbortError') return false;
  }

  if (typeof window.downloadQrPng === 'function') {
    await window.downloadQrPng(imgDataUrl, filename).catch(() => { });
  }
  if (cleanPhone) {
    window.open(`https://wa.me/${cleanPhone}?text=${encodeURIComponent(message)}`, '_blank');
  }
  await recordTicketWaSent(ticket.id, waType, message);
  return true;
}

async function sendWaPhotoDirect() {
  if (!selectedTicketForModal) return;
  const t = selectedTicketForModal;
  if (!t.assigned_to && getTicketTeam(t).length === 0) {
    Swal.fire('Ambil Tiket Dulu', 'Ambil tiket terlebih dahulu sebelum mengirim foto ke WhatsApp.', 'warning');
    return;
  }
  if (!isUserInTicketTeam(t, activeUser) && !isCoordinatorRole(activeUser)) {
    Swal.fire('Akses Ditolak', 'Hanya anggota tim yang ditugaskan atau Koordinator IT yang dapat mengirim foto WhatsApp tiket ini.', 'warning');
    return;
  }
  const isDone = t.status === 'resolved' || t.status === 'closed';
  if (isDone) {
    return resendResolvedWa(true);
  }

  const notesEl = document.getElementById('modalResolutionNotes');
  const suggEl = document.getElementById('modalImprovementSuggestion');
  const proofInput = document.getElementById('modalProofPhoto');
  const liveNotes = (notesEl ? notesEl.value : (t.resolution_notes || '')).trim();
  const liveSuggestion = (suggEl ? suggEl.value : (t.improvement_suggestion || '')).trim();
  const selectedProofFile = proofInput && proofInput.files && proofInput.files[0] ? proofInput.files[0] : null;

  const imgDataUrl = await resolveImageDataUrlForShare(t, selectedProofFile);
  if (!imgDataUrl || !imgDataUrl.startsWith('data:image/')) {
    Swal.fire({
      icon: 'warning',
      title: 'Belum Ada Foto',
      text: 'Pilih terlebih dahulu "Foto Bukti Perbaikan" atau pastikan tiket memiliki lampiran foto kendala.'
    });
    return;
  }

  await saveTicketDraftBeforeWa(t, liveNotes, liveSuggestion, selectedProofFile);
  const message = buildWhatsAppMessage(t, 'done', liveNotes, liveSuggestion, { hasPhoto: true });
  await dispatchWaPhotoShare(t, imgDataUrl, message, 'done_photo');
}

async function resendResolvedWa(withPhoto = false) {
  if (!selectedTicketForModal) return;
  const t = selectedTicketForModal;
  if (t.assigned_to && !isUserInTicketTeam(t, activeUser) && !isCoordinatorRole(activeUser)) {
    Swal.fire('Akses Ditolak', 'Hanya tim yang menangani tiket ini atau Koordinator IT yang dapat mengirim ulang WA pelapor.', 'warning');
    return;
  }
  const cleanPhone = normalizeWaPhone(t.reporter_phone);
  if (cleanPhone.length < 6) {
    Swal.fire('Info', 'Nomor WhatsApp pelapor tidak tertera atau tidak valid.', 'info');
    return;
  }

  const liveNotes = String(t.resolution_notes || t.pending_reason || '').trim();
  const liveSuggestion = String(t.improvement_suggestion || '').trim();

  if (withPhoto) {
    const imgDataUrl = await resolveImageDataUrlForShare(t, null);
    if (!imgDataUrl || !imgDataUrl.startsWith('data:image/')) {
      Swal.fire('Info', 'Foto bukti atau lampiran kendala tidak tersedia pada tiket ini.', 'info');
      return;
    }
    const message = buildWhatsAppMessage(t, 'done', liveNotes, liveSuggestion, { hasPhoto: true });
    await dispatchWaPhotoShare(t, imgDataUrl, message, 'done_resend_photo');
    return;
  }

  const message = buildWhatsAppMessage(t, 'done', liveNotes, liveSuggestion, { hasPhoto: false });
  await copyTextSafe(message);
  window.open(`https://wa.me/${cleanPhone}?text=${encodeURIComponent(message)}`, '_blank');
  await recordTicketWaSent(t.id, 'done_resend', message);
  Swal.fire({
    toast: true,
    position: 'top-end',
    icon: 'success',
    title: '📲 WhatsApp Selesai Dikirim',
    text: 'Status tiket tetap terkunci permanen dan riwayat WA tercatat.',
    showConfirmButton: false,
    timer: 3200
  });
}

async function sendDirectWaByTicketId(ticketId, type) {
  return executeItActionByTicketId(ticketId, type);
}

async function sendWhatsAppDirect(type) {
  return executeItActionButton(type);
}

function sendDirectWaFromCard(ticketNo, roomName, reporterName, reporterPhone, title, type, resolutionNotes, improvementSuggestion) {
  return dispatchDirectWa({
    id: selectedTicketForModal?.id || 0,
    ticket_no: ticketNo,
    room_name: roomName,
    reporter_name: reporterName,
    reporter_phone: reporterPhone,
    title,
    resolution_notes: resolutionNotes || '',
    improvement_suggestion: improvementSuggestion || ''
  }, type, resolutionNotes || '', improvementSuggestion || '');
}

// Set quick period for reports
function setReportPeriod(period) {
  const startEl = document.getElementById('reportStartDate');
  const endEl = document.getElementById('reportEndDate');
  const labelEl = document.getElementById('activePeriodLabel');
  if (!startEl || !endEl) return;

  const now = new Date();
  const formatYmd = d => {
    const year = d.getFullYear();
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  };

  const labels = {
    today: 'Hari Ini',
    '7days': '7 Hari Terakhir',
    month: 'Bulan Ini',
    all: 'Semua Data'
  };

  if (period === 'today') {
    startEl.value = formatYmd(now);
    endEl.value = formatYmd(now);
  } else if (period === '7days') {
    const past7 = new Date();
    past7.setDate(now.getDate() - 6);
    startEl.value = formatYmd(past7);
    endEl.value = formatYmd(now);
  } else if (period === 'month') {
    const firstDay = new Date(now.getFullYear(), now.getMonth(), 1);
    startEl.value = formatYmd(firstDay);
    endEl.value = formatYmd(now);
  } else if (period === 'all') {
    startEl.value = '';
    endEl.value = '';
  }

  if (labelEl) labelEl.textContent = labels[period] || 'Kustom';
  loadReportsData();
}

function onReportDateChange() {
  const labelEl = document.getElementById('activePeriodLabel');
  if (labelEl) labelEl.textContent = 'Rentang Kustom';
  loadReportsData();
}

function isSisruteTicket(t) {
  if (!t) return false;
  const cat = String(t.category_name || '').toLowerCase();
  const title = String(t.title || '').toLowerCase();
  const desc = String(t.description || '');
  return cat.includes('sisrute')
    || title.includes('rujukan sisrute:')
    || (/^\s*No Rm\s*:/im.test(desc) && /Diagnosa\s*:/im.test(desc));
}

function extractSisruteFieldMap(rawDesc) {
  const map = {};
  const { cleanDesc } = stripAttachmentFooterFromDesc(rawDesc || '');
  const lines = String(cleanDesc || '').split(/\r?\n/);
  let currentKey = '';
  for (const ln of lines) {
    const m = ln.match(/^\s*([A-Za-z0-9 ()\/._-]{2,48}?)\s*:\s*(.*)$/);
    const k = m ? m[1].trim().toLowerCase() : '';
    if (m && !/^(https?|ftp)$/i.test(k) && !/^\d{1,2}$/.test(k)) {
      currentKey = k;
      map[currentKey] = String(m[2] ?? '').trim();
    } else if (currentKey && ln.trim()) {
      map[currentKey] = map[currentKey] ? `${map[currentKey]}\n${ln.trim()}` : ln.trim();
    }
  }
  return map;
}

function setReportType(type = 'kendala') {
  activeReportType = type === 'sisrute' ? 'sisrute' : 'kendala';
  const isSis = activeReportType === 'sisrute';

  const btnKendala = document.getElementById('btnReportScopeKendala');
  const btnSisrute = document.getElementById('btnReportScopeSisrute');
  const badgeKendala = document.getElementById('repCountKendalaBadge');
  const badgeSisrute = document.getElementById('repCountSisruteBadge');

  if (btnKendala) {
    btnKendala.className = isSis
      ? 'px-3 py-2 rounded-lg text-xs font-bold text-slate-600 hover:bg-white/80 flex items-center justify-center gap-1.5 whitespace-nowrap transition active:scale-95 min-w-0'
      : 'px-3 py-2 rounded-lg text-xs font-bold bg-sky-600 text-white shadow-sm flex items-center justify-center gap-1.5 whitespace-nowrap transition active:scale-95 min-w-0';
  }
  if (badgeKendala) {
    badgeKendala.className = isSis
      ? 'px-1.5 py-0.5 rounded-full text-[10px] font-extrabold bg-sky-100 text-sky-800 shrink-0'
      : 'px-1.5 py-0.5 rounded-full text-[10px] font-extrabold bg-white/20 text-white shrink-0';
  }
  if (btnSisrute) {
    btnSisrute.className = isSis
      ? 'px-3 py-2 rounded-lg text-xs font-bold bg-teal-600 text-white shadow-sm flex items-center justify-center gap-1.5 whitespace-nowrap transition active:scale-95 min-w-0'
      : 'px-3 py-2 rounded-lg text-xs font-bold text-slate-600 hover:bg-white/80 flex items-center justify-center gap-1.5 whitespace-nowrap transition active:scale-95 min-w-0';
  }
  if (badgeSisrute) {
    badgeSisrute.className = isSis
      ? 'px-1.5 py-0.5 rounded-full text-[10px] font-extrabold bg-white/20 text-white shrink-0'
      : 'px-1.5 py-0.5 rounded-full text-[10px] font-extrabold bg-teal-100 text-teal-800 shrink-0';
  }

  const titleEl = document.getElementById('reportMainTitle');
  const subEl = document.getElementById('reportMainSubtitle');
  const excelLbl = document.getElementById('btnExportExcelLabel');
  const printLbl = document.getElementById('btnPrintReportLabel');
  const ch1El = document.getElementById('chart1Title');
  const ch2El = document.getElementById('chart2Title');
  const techCard = document.getElementById('techLeaderboardCard');
  const sisCard = document.getElementById('sisruteReportTableCard');

  if (titleEl) {
    titleEl.textContent = isSis
      ? 'Laporan & Rekapitulasi Rujukan SISRUTE RSUD Labuha'
      : 'Laporan & Analitik Kendala IT RSUD Labuha';
  }
  if (subEl) {
    subEl.textContent = isSis
      ? 'Rekapitulasi pengajuan rujukan pasien SISRUTE (terpisah dari laporan kendala teknis IT)'
      : 'Rekapitulasi kendala teknis, waktu respon MTTR, dan kepatuhan SLA (terpisah dari rujukan SISRUTE)';
  }
  if (excelLbl) excelLbl.textContent = isSis ? 'Excel SISRUTE' : 'Excel Kendala';
  if (printLbl) printLbl.textContent = isSis ? 'Cetak SISRUTE' : 'Cetak Kendala';
  if (ch1El) ch1El.textContent = isSis ? 'Top Faskes Tujuan Rujukan SISRUTE' : 'Distribusi Kendala Berdasarkan Kategori';
  if (ch2El) ch2El.textContent = isSis ? 'Ruangan Pengirim Rujukan SISRUTE' : 'Top 5 Ruangan Paling Sering Melapor';
  if (techCard) techCard.classList.toggle('hidden', isSis);
  if (sisCard) sisCard.classList.toggle('hidden', !isSis);

  loadReportsData();
}

function renderSisruteReportTable(sisTickets) {
  const tbody = document.getElementById('sisruteReportTableBody');
  if (!tbody) return;
  tbody.innerHTML = '';
  if (!sisTickets || sisTickets.length === 0) {
    tbody.innerHTML = '<tr><td colspan="10" class="p-6 text-center text-slate-400 text-xs">Belum ada data rujukan SISRUTE pada periode ini.</td></tr>';
    return;
  }
  const fmtDt = typeof window.formatDateTimeId === 'function' ? window.formatDateTimeId : (iso => new Date(iso).toLocaleString('id-ID'));
  sisTickets.forEach(t => {
    const f = extractSisruteFieldMap(t.description);
    const rm = f['no rm'] || '-';
    const pasien = f['nama pasien'] || t.title || '-';
    const diagnosa = [f['diagnosa'], (f['kode icd'] && f['kode icd'] !== '-') ? `(${f['kode icd']})` : ''].filter(Boolean).join(' ') || '-';
    const faskes = f['faskes tujuan rujukan'] || '-';
    const pengirim = f['nama petugas'] || t.reporter_name || '-';
    const itTeam = getTicketTeamNamesDisplay(t) || t.assigned_to_name || '-';
    const tr = document.createElement('tr');
    tr.className = 'hover:bg-teal-50/40 transition cursor-pointer';
    tr.onclick = () => openTicketModal(t.id);
    tr.innerHTML = `
      <td class="p-3 font-mono font-bold text-teal-800 whitespace-nowrap">${esc(t.ticket_no)}</td>
      <td class="p-3 text-slate-600 whitespace-nowrap">${esc(fmtDt(t.created_at))}</td>
      <td class="p-3 font-semibold text-slate-800">${esc(t.room_name || '-')}</td>
      <td class="p-3"><span class="font-mono text-[11px] font-bold text-teal-700">${esc(rm)}</span><br><span class="font-semibold text-slate-800">${esc(pasien)}</span></td>
      <td class="p-3 text-slate-700">${esc(diagnosa)}</td>
      <td class="p-3 font-semibold text-slate-800">${esc(faskes)}</td>
      <td class="p-3 text-slate-700">${esc(pengirim)}</td>
      <td class="p-3 text-slate-700">${esc(t.assigned_to ? itTeam : 'Menunggu')}</td>
      <td class="p-3"><span class="px-2 py-0.5 rounded text-[10px] font-bold bg-slate-100 text-slate-700 uppercase">${esc(t.status)}</span></td>
      <td class="p-3 text-right"><button type="button" onclick="event.stopPropagation(); openTicketModal(${t.id})" class="px-2.5 py-1 bg-teal-600 hover:bg-teal-700 text-white rounded-lg text-[10px] font-bold">Detail / Salin</button></td>
    `;
    tbody.appendChild(tr);
  });
}

function getScopedReportTickets(startDate, endDate, reportType = activeReportType) {
  let tickets = (allTickets || []).slice();
  if (startDate) {
    const sTime = new Date(startDate + 'T00:00:00').getTime();
    tickets = tickets.filter(t => new Date(t.created_at).getTime() >= sTime);
  }
  if (endDate) {
    const eTime = new Date(endDate + 'T23:59:59').getTime();
    tickets = tickets.filter(t => new Date(t.created_at).getTime() <= eTime);
  }
  const kendalaList = tickets.filter(t => !isSisruteTicket(t));
  const sisruteList = tickets.filter(t => isSisruteTicket(t));
  const activeList = reportType === 'sisrute' ? sisruteList : (reportType === 'all' ? tickets : kendalaList);
  return { activeList, kendalaList, sisruteList, allInPeriod: tickets };
}

// Load Reports Charts (Separated: Kendala IT vs Rujukan SISRUTE)
function loadReportsData() {
  updateSignersPreview();
  try {
    const start = document.getElementById('reportStartDate')?.value || '';
    const end = document.getElementById('reportEndDate')?.value || '';
    const isSis = activeReportType === 'sisrute';

    const { activeList: tickets, kendalaList, sisruteList } = getScopedReportTickets(start, end, activeReportType);

    const badgeKendala = document.getElementById('repCountKendalaBadge');
    const badgeSisrute = document.getElementById('repCountSisruteBadge');
    if (badgeKendala) badgeKendala.textContent = kendalaList.length;
    if (badgeSisrute) badgeSisrute.textContent = sisruteList.length;

    const sumTotal = document.getElementById('repSummaryTotal');
    const sumResolved = document.getElementById('repSummaryResolved');
    const sumProgress = document.getElementById('repSummaryProgress');
    const sumOpen = document.getElementById('repSummaryOpen');
    if (sumTotal) sumTotal.textContent = tickets.length;
    if (sumResolved) sumResolved.textContent = tickets.filter(t => t.status === 'resolved' || t.status === 'closed').length;
    if (sumProgress) sumProgress.textContent = tickets.filter(t => t.status === 'in_progress' || t.status === 'pending').length;
    if (sumOpen) sumOpen.textContent = tickets.filter(t => t.status === 'open' || t.status === 'assigned').length;

    if (isSis) {
      renderSisruteReportTable(tickets);
    } else {
      const sisCard = document.getElementById('sisruteReportTableCard');
      const techCard = document.getElementById('techLeaderboardCard');
      if (sisCard) sisCard.classList.add('hidden');
      if (techCard) techCard.classList.remove('hidden');
    }

    // Category / Faskes & Room Counts
    const group1Map = {};
    const roomMap = {};
    tickets.forEach(t => {
      if (isSis) {
        const fMap = extractSisruteFieldMap(t.description);
        const faskes = (fMap['faskes tujuan rujukan'] && fMap['faskes tujuan rujukan'] !== '-') ? fMap['faskes tujuan rujukan'] : 'Belum Diisi';
        group1Map[faskes] = (group1Map[faskes] || 0) + 1;
      } else {
        const cat = t.category_name || 'SIMRS & IT';
        group1Map[cat] = (group1Map[cat] || 0) + 1;
      }
      const room = (t.room_name || 'Ruangan').split('(')[0].trim();
      roomMap[room] = (roomMap[room] || 0) + 1;
    });

    const sortedGroup1 = Object.entries(group1Map).sort((a, b) => b[1] - a[1]);
    const catLabels = (isSis ? sortedGroup1.slice(0, 6) : sortedGroup1).map(x => x[0]);
    const catCounts = (isSis ? sortedGroup1.slice(0, 6) : sortedGroup1).map(x => x[1]);

    const sortedRooms = Object.entries(roomMap)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5);
    const roomLabels = sortedRooms.map(r => r[0]);
    const roomCounts = sortedRooms.map(r => r[1]);

    if (typeof Chart === 'undefined') return;

    // Doughnut Chart
    const canvasCat = document.getElementById('categoryChart');
    if (canvasCat) {
      const ctxCat = canvasCat.getContext('2d');
      if (categoryChartInstance) {
        categoryChartInstance.data.labels = catLabels.length > 0 ? catLabels : ['Belum Ada Data'];
        categoryChartInstance.data.datasets[0].data = catCounts.length > 0 ? catCounts : [0];
        categoryChartInstance.update('none');
      } else {
        categoryChartInstance = new Chart(ctxCat, {
          type: 'doughnut',
          data: {
            labels: catLabels.length > 0 ? catLabels : ['Belum Ada Data'],
            datasets: [{
              data: catCounts.length > 0 ? catCounts : [1],
              backgroundColor: ['#0284c7', '#0d9488', '#f59e0b', '#dc2626', '#8b5cf6', '#64748b']
            }]
          },
          options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: {
              legend: {
                position: 'bottom',
                labels: { boxWidth: 12, font: { size: 10 } }
              }
            }
          }
        });
      }
    }

    // Top Rooms Bar Chart
    const canvasRoom = document.getElementById('roomChart');
    if (canvasRoom) {
      const ctxRoom = canvasRoom.getContext('2d');
      if (roomChartInstance) {
        roomChartInstance.data.labels = roomLabels.length > 0 ? roomLabels : ['Belum Ada Data'];
        roomChartInstance.data.datasets[0].label = isSis ? 'Jumlah Rujukan SISRUTE' : 'Jumlah Kendala';
        roomChartInstance.data.datasets[0].backgroundColor = isSis ? '#0d9488' : '#0284c7';
        roomChartInstance.data.datasets[0].data = roomCounts.length > 0 ? roomCounts : [0];
        roomChartInstance.update('none');
      } else {
        roomChartInstance = new Chart(ctxRoom, {
          type: 'bar',
          data: {
            labels: roomLabels.length > 0 ? roomLabels : ['Belum Ada Data'],
            datasets: [{
              label: isSis ? 'Jumlah Rujukan SISRUTE' : 'Jumlah Kendala',
              data: roomCounts.length > 0 ? roomCounts : [0],
              backgroundColor: isSis ? '#0d9488' : '#0284c7',
              borderRadius: 6
            }]
          },
          options: {
            responsive: true,
            maintainAspectRatio: false,
            scales: {
              y: { beginAtZero: true, ticks: { precision: 0 } }
            },
            plugins: { legend: { display: false } }
          }
        });
      }
    }
  } catch (err) {
    console.error('Failed to load reports charts:', err);
  }
}

// Generate Official Printable Report HTML Client-Side (Separated Kendala vs SISRUTE)
function generateClientPrintHtml(startDate, endDate, reportType = activeReportType) {
  const isSis = reportType === 'sisrute';
  const { activeList: tickets } = getScopedReportTickets(startDate, endDate, isSis ? 'sisrute' : 'kendala');

  const totalCount = tickets.length;
  const resolvedCount = tickets.filter(t => t.status === 'resolved' || t.status === 'closed').length;
  const inProgressCount = tickets.filter(t => t.status === 'in_progress').length;
  const openCount = tickets.filter(t => t.status === 'open' || t.status === 'assigned').length;

  const signers = getReportSigners();
  const todayStr = new Date().toLocaleDateString('id-ID', {
    day: 'numeric',
    month: 'long',
    year: 'numeric'
  });

  const fmtDt = typeof window.formatDateTimeId === 'function'
    ? window.formatDateTimeId
    : (iso => (iso ? new Date(iso).toLocaleString('id-ID') : '-'));
  const fmtDur = typeof window.formatWorkDurationId === 'function'
    ? window.formatWorkDurationId
    : (() => '-');

  const rowsHtml = tickets.map((t, idx) => {
    const docUrl = t.proof_photo_url || t.photo_url || '';
    const docLabel = t.proof_photo_url ? 'Bukti Selesai' : (t.photo_url ? 'Lampiran Foto' : '');
    const docCell = docUrl
      ? `<div style="text-align:center;"><img src="${esc(docUrl)}" alt="${esc(docLabel)}" style="width:46px;height:46px;object-fit:cover;border-radius:4px;border:1px solid #cbd5e1;display:block;margin:0 auto 2px;"><span style="font-size:6.5pt;color:#475569;">${esc(docLabel)}</span></div>`
      : '<span style="color:#94a3b8;">-</span>';
    const actionText = esc(t.resolution_notes || t.pending_reason || '-');

    if (isSis) {
      const f = extractSisruteFieldMap(t.description);
      const diagnosaLine = [f['diagnosa'], (f['kode icd'] && f['kode icd'] !== '-') ? `(${f['kode icd']})` : ''].filter(Boolean).join(' ');
      const pengirimLine = [f['nama petugas'] || t.reporter_name || '-', (f['nik petugas'] && f['nik petugas'] !== '-') ? `NIK: ${f['nik petugas']}` : ''].filter(Boolean).map(esc).join('<br>');
      const techNames = getTicketTeamNamesDisplay(t) || t.assigned_to_name || '';
      return `
      <tr>
        <td style="text-align: center;">${idx + 1}</td>
        <td style="font-weight: bold; white-space: nowrap;">${esc(t.ticket_no)}</td>
        <td style="white-space: nowrap; text-align: center; font-size: 7.5pt;">${esc(fmtDt(t.created_at))}</td>
        <td><strong>${esc(t.room_name)}</strong></td>
        <td style="text-align:center; font-weight:bold;">${esc(f['no rm'] || '-')}</td>
        <td><strong>${esc(f['nama pasien'] || t.title || '-')}</strong><br><small style="color:#475569;">JKN: ${esc(f['no jkn'] || '-')}</small></td>
        <td style="font-size: 7.5pt;"><strong>${esc(diagnosaLine || '-')}</strong><br><small style="color:#64748b;">${esc(f['alasan rujuk'] || '-')}</small></td>
        <td style="font-size: 7.5pt;"><strong>${esc(f['faskes tujuan rujukan'] || '-')}</strong><br><small style="color:#0369a1;">${esc(f['permintaan layanan'] || '-')}</small></td>
        <td style="font-size: 7.5pt;">${pengirimLine}</td>
        <td style="font-size: 7.5pt;">${t.assigned_to ? esc(techNames) : '<em style="color:#94a3b8;">-</em>'}<br><small style="color:#475569;">${actionText}</small></td>
        <td style="text-align: center;">${docCell}</td>
        <td style="text-align: center;"><span class="status-badge ${esc(t.status)}">${esc(String(t.status || '').toUpperCase())}</span></td>
      </tr>`;
    }

    const suggestionText = esc(t.improvement_suggestion || '-');

    return `
    <tr>
      <td style="text-align: center;">${idx + 1}</td>
      <td style="font-weight: bold; white-space: nowrap;">${esc(t.ticket_no)}</td>
      <td style="white-space: nowrap; text-align: center; font-size: 7.5pt;">${esc(fmtDt(t.created_at))}</td>
      <td><strong>${esc(t.room_name)}</strong></td>
      <td>${esc(t.reporter_name)}</td>
      <td><strong>${esc(t.title)}</strong><br><small style="color:#0369a1;">${esc(t.category_name)}</small><br><small style="color:#64748b;">${esc((t.description || '').substring(0, 70))}</small></td>
      <td>${t.assigned_to_name ? esc(t.assigned_to_name) : '<em style="color:#94a3b8;">Belum Ditugaskan</em>'}</td>
      <td style="text-align: center; white-space: nowrap; font-size: 7.5pt; font-weight: bold;">${esc(fmtDur(t))}</td>
      <td style="font-size: 7.5pt;">${actionText}</td>
      <td style="font-size: 7.5pt;">${suggestionText}</td>
      <td style="text-align: center;">${docCell}</td>
      <td style="text-align: center;">
        <span class="status-badge ${esc(t.status)}">${esc(String(t.status || '').toUpperCase())}</span>
      </td>
    </tr>
  `;
  }).join('');

  return `<!DOCTYPE html>
<html lang="id">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no">
  <title>Laporan Rekapitulasi E-Tiket IT RSUD Labuha</title>
  <style>
    @page { size: A4 landscape; margin: 12mm; }
    * { box-sizing: border-box; }
    body { font-family: 'Times New Roman', Times, serif; font-size: 11pt; color: #111; margin: 0; padding: 12px; background: #fff; }
    
    .print-header-bar {
      position: sticky;
      top: 0;
      z-index: 999;
      background: #0f172a;
      color: #fff;
      padding: 10px 16px;
      margin: -12px -12px 18px -12px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      box-shadow: 0 4px 10px rgba(0,0,0,0.15);
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    }
    .btn-back {
      background: rgba(255,255,255,0.15);
      color: #fff;
      text-decoration: none;
      padding: 8px 14px;
      font-size: 12px;
      font-weight: 700;
      border-radius: 8px;
      display: inline-flex;
      align-items: center;
      gap: 6px;
      border: 1px solid rgba(255,255,255,0.25);
      cursor: pointer;
      transition: 0.2s;
    }
    .btn-back:hover { background: rgba(255,255,255,0.25); }
    .btn-print {
      background: #0284c7;
      color: #fff;
      border: none;
      padding: 8px 16px;
      font-size: 12px;
      font-weight: 700;
      border-radius: 8px;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      gap: 6px;
      box-shadow: 0 2px 4px rgba(0,0,0,0.2);
      transition: 0.2s;
    }
    .btn-print:hover { background: #0369a1; }

    .kop-surat { border-bottom: 3px double #000; padding-bottom: 12px; margin-bottom: 16px; text-align: center; }
    .kop-surat h2 { margin: 0; font-size: 13pt; letter-spacing: 0.5px; font-weight: bold; text-transform: uppercase; }
    .kop-surat h1 { margin: 2px 0; font-size: 15pt; letter-spacing: 1px; font-weight: bold; text-transform: uppercase; }
    .kop-surat p { margin: 2px 0 0; font-size: 9.5pt; font-style: italic; }
    .report-title { text-align: center; margin: 14px 0; }
    .report-title h3 { margin: 0; font-size: 12pt; text-decoration: underline; text-transform: uppercase; }
    .report-title p { margin: 4px 0 0; font-size: 9.5pt; }
    
    .kpi-container { display: grid; grid-template-columns: repeat(4, 1fr); gap: 10px; margin-bottom: 16px; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
    .kpi-card { border: 1px solid #cbd5e1; border-radius: 8px; padding: 10px 8px; text-align: center; background: #f8fafc; }
    .kpi-num { font-size: 16pt; font-weight: 900; color: #0284c7; }
    .kpi-label { font-size: 8.5pt; color: #475569; text-transform: uppercase; font-weight: 700; margin-top: 2px; }

    .table-responsive-wrapper {
      width: 100%;
      overflow-x: auto;
      -webkit-overflow-scrolling: touch;
      border: 1px solid #cbd5e1;
      border-radius: 6px;
      margin-top: 10px;
    }
    table { width: 100%; border-collapse: collapse; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; font-size: 7.5pt; min-width: 980px; }
    th, td { border: 1px solid #cbd5e1; padding: 5px 6px; vertical-align: middle; word-break: break-word; }
    th { background-color: #f1f5f9; font-weight: bold; text-align: center; color: #334155; }
    
    .badge { padding: 2px 6px; border-radius: 4px; font-size: 7pt; font-weight: bold; color: #fff; display: inline-block; }
    .badge.critical { background: #dc2626; }
    .badge.high { background: #ea580c; }
    .badge.medium { background: #d97706; }
    .badge.low { background: #2563eb; }

    .status-badge { padding: 2px 6px; border-radius: 4px; font-size: 7pt; font-weight: bold; display: inline-block; white-space: nowrap; }
    .status-badge.open { background: #fee2e2; color: #991b1b; }
    .status-badge.assigned { background: #fef3c7; color: #92400e; }
    .status-badge.in_progress { background: #dbeafe; color: #1e40af; }
    .status-badge.resolved { background: #dcfce7; color: #166534; }
    .status-badge.closed { background: #f1f5f9; color: #334155; }

    .signature-box { margin-top: 30px; width: 100%; display: flex; justify-content: space-between; font-family: 'Times New Roman', serif; }
    .sig-column { width: 35%; text-align: center; }
    .sig-space { height: 60px; }

    @media screen and (max-width: 640px) {
      .kpi-container { grid-template-columns: repeat(2, 1fr) !important; gap: 6px !important; }
      .kpi-num { font-size: 14pt !important; }
      .kpi-label { font-size: 7.5pt !important; }
      .kop-surat h2 { font-size: 10pt !important; }
      .kop-surat h1 { font-size: 12pt !important; }
      .kop-surat p { font-size: 8pt !important; }
      .signature-box { flex-direction: column !important; gap: 20px !important; align-items: center !important; }
      .sig-column { width: 100% !important; }
    }

    @media print {
      .no-print { display: none !important; }
      .print-header-bar { display: none !important; }
      body { padding: 0 !important; background: transparent !important; }
      .table-responsive-wrapper { overflow: visible !important; border: none !important; }
      table { min-width: 100% !important; }
      th, td { border: 1px solid #000 !important; }
      @page { size: A4 landscape; margin: 10mm; }
    }
  </style>
</head>
<body>
  <div class="print-header-bar no-print">
    <button type="button" onclick="goBackToApp()" class="btn-back">
      <span>⬅ Kembali ke Aplikasi</span>
    </button>
    <div style="display: flex; align-items: center; gap: 8px;">
      <button type="button" onclick="window.print()" class="btn-print">
        <span>🖨 Cetak Sekarang (PDF)</span>
      </button>
    </div>
  </div>

  <script>
    function goBackToApp() {
      if (window.parent && window.parent !== window && typeof window.parent.closeReportPrintModal === 'function') {
        window.parent.closeReportPrintModal();
      } else if (window.history.length > 1) {
        window.history.back();
      } else {
        window.location.href = '/';
      }
    }
  </script>

  <div class="kop-surat">
    <h2>PEMERINTAH KABUPATEN HALMAHERA SELATAN</h2>
    <h1>RUMAH SAKIT UMUM DAERAH LABUHA</h1>
    <p>Jl. Trans Halmahera, Labuha, Kab. Halmahera Selatan, Maluku Utara | Telp: (0927) 21118</p>
  </div>

  <div class="report-title">
    <h3>${isSis ? 'LAPORAN REKAPITULASI RUJUKAN PASIEN SISRUTE' : 'LAPORAN REKAPITULASI PELAYANAN KENDALA HELPDESK IT &amp; SIMRS'}</h3>
    <p>Periode: ${startDate || 'Semua Data'} s/d ${endDate || todayStr}</p>
  </div>

  <div class="kpi-container">
    <div class="kpi-card">
      <div class="kpi-num">${totalCount}</div>
      <div class="kpi-label">${isSis ? 'Total Rujukan SISRUTE' : 'Total Tiket Kendala'}</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-num" style="color: #166534;">${resolvedCount}</div>
      <div class="kpi-label">Tiket Selesai</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-num" style="color: #2563eb;">${inProgressCount}</div>
      <div class="kpi-label">Sedang Dikerjakan</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-num" style="color: #dc2626;">${openCount}</div>
      <div class="kpi-label">Menunggu Tindakan</div>
    </div>
  </div>

  <div class="table-responsive-wrapper">
    <table>
      <thead>
        ${isSis ? `
        <tr>
          <th style="width: 26px; text-align: center;">No</th>
          <th style="width: 92px; text-align: center; white-space: nowrap;">No Tiket</th>
          <th style="width: 84px; text-align: center; white-space: nowrap;">Tanggal &amp; Jam</th>
          <th style="min-width: 85px;">Ruangan Asal</th>
          <th style="width: 68px; text-align: center;">No RM</th>
          <th style="min-width: 100px;">Nama Pasien</th>
          <th style="min-width: 110px;">Diagnosa &amp; Alasan</th>
          <th style="min-width: 100px;">Faskes Tujuan</th>
          <th style="min-width: 85px;">Petugas Pengirim</th>
          <th style="min-width: 95px;">Petugas IT &amp; Hasil</th>
          <th style="width: 68px; text-align: center;">Dokumentasi</th>
          <th style="width: 70px; text-align: center;">Status</th>
        </tr>` : `
        <tr>
          <th style="width: 26px; text-align: center;">No</th>
          <th style="width: 92px; text-align: center; white-space: nowrap;">No Tiket</th>
          <th style="width: 84px; text-align: center; white-space: nowrap;">Tanggal &amp; Jam</th>
          <th style="min-width: 90px;">Ruangan / Unit</th>
          <th style="min-width: 78px;">Pelapor</th>
          <th style="min-width: 120px;">Kendala</th>
          <th style="min-width: 80px;">Teknisi</th>
          <th style="width: 72px; text-align: center;">Lama Pengerjaan</th>
          <th style="min-width: 110px;">Tindak Lanjut</th>
          <th style="min-width: 105px;">Usulan Perbaikan</th>
          <th style="width: 68px; text-align: center;">Dokumentasi</th>
          <th style="width: 72px; text-align: center;">Status</th>
        </tr>`}
      </thead>
      <tbody>
        ${rowsHtml || '<tr><td colspan="12" style="text-align: center; padding: 20px;">Tidak ada data tiket untuk filter ini.</td></tr>'}
      </tbody>
    </table>
  </div>

  <div class="signature-box">
    <div class="sig-column">
      <p>Mengetahui,<br><strong>Direktur RSUD Labuha</strong></p>
      <div class="sig-space"></div>
      <p style="text-decoration: underline; font-weight: bold; margin-bottom: 2px;">${esc(signers.directorName)}</p>
      <p style="margin: 0; font-size: 10pt;">${esc(signers.directorNip)}</p>
    </div>

    <div class="sig-column">
      <p>Labuha, ${todayStr}<br><strong>Kepala Instalasi SIMRS &amp; IT</strong></p>
      <div class="sig-space"></div>
      <p style="text-decoration: underline; font-weight: bold; margin-bottom: 2px;">${esc(signers.headName)}</p>
      <p style="margin: 0; font-size: 10pt;">${esc(signers.headNip)}</p>
    </div>
  </div>
</body>
</html>`;
}

// Export Excel (.xlsx) directly client-side using ExcelJS (Separated Kendala vs SISRUTE)
async function exportExcel(reportType = activeReportType) {
  const isSis = reportType === 'sisrute';
  const start = document.getElementById('reportStartDate')?.value || '';
  const end = document.getElementById('reportEndDate')?.value || '';

  const { activeList: tickets } = getScopedReportTickets(start, end, isSis ? 'sisrute' : 'kendala');

  Swal.fire({ title: `Menyiapkan Excel ${isSis ? 'SISRUTE' : 'Kendala IT'}...`, didOpen: () => Swal.showLoading(), allowOutsideClick: false });

  try {
    await Promise.all([
      loadAppSettings(),
      ensureTicketPhotosForExport(tickets),
      (!window.ExcelJS && typeof window.ensureScriptLoaded === 'function')
        ? window.ensureScriptLoaded('/js/exceljs.min.js?v=4.21')
        : Promise.resolve()
    ]);
    if (!window.ExcelJS) {
      throw new Error('Komponen pembuat Excel gagal dimuat');
    }

    const toJpegOrPngDataUrl = async (rawSrc) => {
      let dataUrl = rawSrc || '';
      if (!dataUrl) return '';
      if (!dataUrl.startsWith('data:image/')) {
        if (typeof window.imageUrlToDataUrl === 'function') {
          dataUrl = await window.imageUrlToDataUrl(dataUrl);
        } else {
          try {
            const r = await fetch(dataUrl);
            if (r.ok) {
              const b = await r.blob();
              dataUrl = await new Promise((resolve) => {
                const fr = new FileReader();
                fr.onload = () => resolve(typeof fr.result === 'string' ? fr.result : '');
                fr.onerror = () => resolve('');
                fr.readAsDataURL(b);
              });
            }
          } catch (e) { dataUrl = ''; }
        }
      }
      if (!dataUrl || !dataUrl.startsWith('data:image/')) return '';
      if (/^data:image\/(png|jpe?g);base64,/i.test(dataUrl)) return dataUrl;
      // Convert WebP or non-PNG/JPEG formats into JPEG via canvas for ExcelJS compatibility
      try {
        return await new Promise((resolve) => {
          const img = new Image();
          img.onload = () => {
            const c = document.createElement('canvas');
            c.width = img.width || 480;
            c.height = img.height || 360;
            const ctx = c.getContext('2d');
            if (!ctx) return resolve('');
            ctx.drawImage(img, 0, 0);
            resolve(c.toDataURL('image/jpeg', 0.8));
          };
          img.onerror = () => resolve('');
          img.src = dataUrl;
        });
      } catch (e) {
        return '';
      }
    };

    const resolvedExcelImgs = {};
    for (let i = 0; i < tickets.length; i += 1) {
      const t = tickets[i];
      const docUrl = t.proof_photo_url || t.photo_url || '';
      if (docUrl) {
        resolvedExcelImgs[t.id] = await toJpegOrPngDataUrl(docUrl);
      }
    }

    const fmtDt = typeof window.formatDateTimeId === 'function'
      ? window.formatDateTimeId
      : (iso => (iso ? new Date(iso).toLocaleString('id-ID') : '-'));
    const fmtDur = typeof window.formatWorkDurationId === 'function'
      ? window.formatWorkDurationId
      : (() => '-');

    const workbook = new window.ExcelJS.Workbook();
    workbook.creator = 'SIM-ETIKET IT RSUD Labuha';
    const sheet = workbook.addWorksheet(isSis ? 'Rekap Rujukan SISRUTE' : 'Rekap Kendala IT');

    if (isSis) {
      sheet.columns = [
        { header: 'No', key: 'no', width: 6 },
        { header: 'Nomor Tiket', key: 'ticket_no', width: 18 },
        { header: 'Tanggal & Jam Lapor', key: 'created_at', width: 20 },
        { header: 'Tanggal & Jam Selesai', key: 'resolved_at', width: 20 },
        { header: 'Lama Proses', key: 'duration', width: 16 },
        { header: 'Ruangan Asal', key: 'room_name', width: 24 },
        { header: 'No RM', key: 'no_rm', width: 14 },
        { header: 'NIK Pasien', key: 'nik', width: 20 },
        { header: 'No JKN', key: 'no_jkn', width: 18 },
        { header: 'Nama Pasien', key: 'nama_pasien', width: 24 },
        { header: 'Jenis Kelamin', key: 'jk', width: 14 },
        { header: 'Tempat & Tgl Lahir', key: 'ttl', width: 22 },
        { header: 'Diagnosa', key: 'diagnosa', width: 28 },
        { header: 'Kode ICD', key: 'kode_icd', width: 12 },
        { header: 'Alasan Rujuk', key: 'alasan_rujuk', width: 24 },
        { header: 'Permintaan Layanan', key: 'layanan', width: 22 },
        { header: 'Faskes Tujuan Rujukan', key: 'faskes_tujuan', width: 26 },
        { header: 'Transportasi', key: 'transportasi', width: 18 },
        { header: 'Hasil Lab', key: 'hasil_lab', width: 18 },
        { header: 'Hasil EKG', key: 'hasil_ekg', width: 18 },
        { header: 'Hasil Radio', key: 'hasil_radio', width: 18 },
        { header: 'NIK Petugas', key: 'nik_petugas', width: 20 },
        { header: 'Nama Petugas', key: 'nama_petugas', width: 22 },
        { header: 'Petugas IT', key: 'assigned_to_name', width: 22 },
        { header: 'Status', key: 'status', width: 14 },
        { header: 'Tindak Lanjut IT', key: 'resolution_notes', width: 30 },
        { header: 'Dokumentasi', key: 'documentation', width: 16 }
      ];
    } else {
      sheet.columns = [
        { header: 'No', key: 'no', width: 6 },
        { header: 'Nomor Tiket', key: 'ticket_no', width: 18 },
        { header: 'Tanggal & Jam Lapor', key: 'created_at', width: 20 },
        { header: 'Tanggal & Jam Selesai', key: 'resolved_at', width: 20 },
        { header: 'Lama Pengerjaan', key: 'duration', width: 18 },
        { header: 'Ruangan / Unit', key: 'room_name', width: 26 },
        { header: 'Kategori', key: 'category_name', width: 22 },
        { header: 'Prioritas', key: 'priority', width: 12 },
        { header: 'Pelapor', key: 'reporter_name', width: 20 },
        { header: 'No. WhatsApp', key: 'reporter_phone', width: 16 },
        { header: 'Keluhan', key: 'description', width: 34 },
        { header: 'Teknisi Bertugas', key: 'assigned_to_name', width: 22 },
        { header: 'Status', key: 'status', width: 14 },
        { header: 'Tindak Lanjut', key: 'resolution_notes', width: 32 },
        { header: 'Usulan Perbaikan', key: 'improvement_suggestion', width: 30 },
        { header: 'Dokumentasi', key: 'documentation', width: 16 }
      ];
    }

    const headerRow = sheet.getRow(1);
    headerRow.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    headerRow.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: isSis ? 'FF0F766E' : 'FF0284C7' } };
    headerRow.alignment = { vertical: 'middle', horizontal: 'center' };
    headerRow.height = 24;

    const excelDocColIndex = isSis ? 26 : 15;
    tickets.forEach((t, idx) => {
      const docUrl = resolvedExcelImgs[t.id] || t.proof_photo_url || t.photo_url || '';
      const dataImgMatch = typeof docUrl === 'string'
        ? docUrl.match(/^data:image\/(png|jpe?g);base64,([A-Za-z0-9+/=]+)$/i)
        : null;
      const docLabel = t.proof_photo_url && t.photo_url
        ? 'Bukti & Lampiran'
        : (t.proof_photo_url ? 'Foto Bukti Selesai' : (t.photo_url ? 'Lampiran Foto' : '-'));

      let rowObj;
      if (isSis) {
        const f = extractSisruteFieldMap(t.description);
        const ttl = [f['tempat lahir'], f['tanggal lahir']].filter(v => v && v !== '-').join(', ') || '-';
        rowObj = {
          no: idx + 1,
          ticket_no: t.ticket_no || '-',
          created_at: fmtDt(t.created_at),
          resolved_at: fmtDt(t.resolved_at || t.actual_resolve_time || t.closed_at),
          duration: fmtDur(t),
          room_name: t.room_name || '-',
          no_rm: f['no rm'] || '-',
          nik: f['nik'] || '-',
          no_jkn: f['no jkn'] || '-',
          nama_pasien: f['nama pasien'] || t.title || '-',
          jk: f['jenis kelamin'] || '-',
          ttl,
          diagnosa: f['diagnosa'] || '-',
          kode_icd: f['kode icd'] || '-',
          alasan_rujuk: f['alasan rujuk'] || '-',
          layanan: f['permintaan layanan'] || '-',
          faskes_tujuan: f['faskes tujuan rujukan'] || '-',
          transportasi: f['transportasi'] || '-',
          hasil_lab: f['hasil lab'] || '-',
          hasil_ekg: f['hasil ekg'] || '-',
          hasil_radio: f['hasil radio'] || '-',
          nik_petugas: f['nik petugas'] || '-',
          nama_petugas: f['nama petugas'] || t.reporter_name || '-',
          assigned_to_name: (t.assigned_to ? (getTicketTeamNamesDisplay(t) || t.assigned_to_name) : '') || 'Belum Ditugaskan',
          status: String(t.status || 'open').toUpperCase(),
          resolution_notes: t.resolution_notes || t.pending_reason || '-',
          documentation: dataImgMatch ? '' : docLabel
        };
      } else {
        rowObj = {
          no: idx + 1,
          ticket_no: t.ticket_no || '-',
          created_at: fmtDt(t.created_at),
          resolved_at: fmtDt(t.resolved_at || t.actual_resolve_time || t.closed_at),
          duration: fmtDur(t),
          room_name: t.room_name || '-',
          category_name: t.category_name || '-',
          priority: String(t.priority || 'medium').toUpperCase(),
          reporter_name: t.reporter_name || '-',
          reporter_phone: t.reporter_phone || '-',
          description: t.description || t.title || '-',
          assigned_to_name: (t.assigned_to ? (getTicketTeamNamesDisplay(t) || t.assigned_to_name) : '') || 'Belum Ditugaskan',
          status: String(t.status || 'open').toUpperCase(),
          resolution_notes: t.resolution_notes || t.pending_reason || '-',
          improvement_suggestion: t.improvement_suggestion || '-',
          documentation: dataImgMatch ? '' : docLabel
        };
      }

      const row = sheet.addRow(rowObj);

      if (dataImgMatch) {
        try {
          const ext = dataImgMatch[1].toLowerCase() === 'png' ? 'png' : 'jpeg';
          const imgId = workbook.addImage({ base64: dataImgMatch[2], extension: ext });
          row.height = 48;
          sheet.addImage(imgId, {
            tl: { col: excelDocColIndex + 0.12, row: row.number - 1 + 0.08 },
            ext: { width: 68, height: 48 },
            editAs: 'oneCell'
          });
        } catch (imgErr) {
          row.getCell('documentation').value = docLabel;
        }
      }

      row.eachCell((cell) => {
        cell.alignment = { vertical: 'middle', wrapText: true };
      });
    });

    const signers = getReportSigners();
    const todayStr = new Date().toLocaleDateString('id-ID', {
      day: 'numeric',
      month: 'long',
      year: 'numeric'
    });
    sheet.addRow([]);
    const sigHeaderRow = sheet.addRow([]);
    sigHeaderRow.getCell(3).value = 'Mengetahui, Direktur RSUD Labuha';
    sigHeaderRow.getCell(12).value = `Labuha, ${todayStr} • Kepala Instalasi SIMRS & IT`;
    sigHeaderRow.getCell(3).font = { bold: true };
    sigHeaderRow.getCell(12).font = { bold: true };
    sheet.addRow([]);
    sheet.addRow([]);
    const sigNamesRow = sheet.addRow([]);
    sigNamesRow.getCell(3).value = signers.directorName;
    sigNamesRow.getCell(12).value = signers.headName;
    sigNamesRow.getCell(3).font = { bold: true, underline: true };
    sigNamesRow.getCell(12).font = { bold: true, underline: true };
    const sigNipsRow = sheet.addRow([]);
    sigNipsRow.getCell(3).value = signers.directorNip;
    sigNipsRow.getCell(12).value = signers.headNip;

    const buffer = await workbook.xlsx.writeBuffer();
    const prefix = isSis ? 'Rekap-SISRUTE-RSUD-Labuha' : 'Rekap-Kendala-IT-RSUD-Labuha';
    const filename = `${prefix}-${new Date().toISOString().slice(0, 10)}.xlsx`;
    const mimeType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

    if (window.Capacitor?.Plugins?.EtiketNative?.exportBase64File) {
      const bytes = new Uint8Array(buffer);
      let binary = '';
      for (let i = 0; i < bytes.length; i += 8192) {
        binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
      }
      await window.Capacitor.Plugins.EtiketNative.exportBase64File({
        filename,
        mimeType,
        base64: btoa(binary)
      });
    } else {
      const blob = new Blob([buffer], { type: mimeType });
      const blobUrl = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = blobUrl;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(blobUrl), 5000);
    }

    Swal.fire({
      icon: 'success',
      title: 'File Excel Berhasil Dibuat!',
      text: `${tickets.length} tiket diekspor ke ${filename}.`,
      timer: 2200,
      showConfirmButton: false
    });
  } catch (err) {
    console.error('Export Excel error:', err);
    Swal.fire('Gagal Ekspor Excel', err.message || 'Terjadi kesalahan saat membuat file Excel.', 'error');
  }
}

// Print Official HTML / PDF (Separated Kendala vs SISRUTE)
async function printOfficialReport(reportType = activeReportType) {
  const isSis = reportType === 'sisrute';
  const start = document.getElementById('reportStartDate')?.value || '';
  const end = document.getElementById('reportEndDate')?.value || '';

  const modal = document.getElementById('reportPrintModal');
  const frame = document.getElementById('reportPrintFrame');
  const loading = document.getElementById('reportPrintLoading');

  if (modal && frame) {
    modal.classList.remove('hidden');
    frame.srcdoc = '';
    if (loading) loading.classList.remove('hidden');
    try {
      const { activeList: ticketsForPeriod } = getScopedReportTickets(start, end, isSis ? 'sisrute' : 'kendala');
      await Promise.all([
        loadAppSettings(),
        ensureTicketPhotosForExport(ticketsForPeriod)
      ]);
      const html = generateClientPrintHtml(start, end, isSis ? 'sisrute' : 'kendala');
      frame.srcdoc = html;
    } catch (err) {
      console.error('Print report error:', err);
      Swal.fire('Gagal Menyiapkan Cetak', err.message || 'Gagal memuat lampiran laporan.', 'error');
    } finally {
      if (loading) loading.classList.add('hidden');
    }
  } else {
    let url = '/api/reports/print-html';
    const params = [`reportType=${encodeURIComponent(isSis ? 'sisrute' : 'kendala')}`];
    if (start) params.push(`startDate=${encodeURIComponent(start)}`);
    if (end) params.push(`endDate=${encodeURIComponent(end)}`);
    if (params.length > 0) url += `?${params.join('&')}`;
    const customBase = localStorage.getItem('server_api_url');
    let fullUrl = url;
    if (customBase && url.startsWith('/api/')) {
      fullUrl = customBase.replace(/\/+$/, '') + url;
    }
    window.location.href = fullUrl;
  }
}

function closeReportPrintModal() {
  const modal = document.getElementById('reportPrintModal');
  const frame = document.getElementById('reportPrintFrame');
  if (modal) modal.classList.add('hidden');
  if (frame) frame.srcdoc = '';
}

function printReportIframe() {
  const frame = document.getElementById('reportPrintFrame');
  if (window.Capacitor?.Plugins?.EtiketNative?.printHtml && frame && frame.srcdoc) {
    window.Capacitor.Plugins.EtiketNative.printHtml({
      title: activeReportType === 'sisrute'
        ? 'Laporan Rekapitulasi Rujukan SISRUTE RSUD Labuha'
        : 'Laporan Rekapitulasi Kendala IT RSUD Labuha',
      html: frame.srcdoc
    }).catch(err => {
      Swal.fire('Info Cetak', err.message || 'Gagal membuka dialog cetak Android', 'info');
    });
    return;
  }
  if (frame && frame.contentWindow) {
    frame.contentWindow.focus();
    frame.contentWindow.print();
  }
}

function getDefaultPublicOrigin() {
  const origin = window.location.origin || '';
  if (window.Capacitor && origin.includes('localhost')) {
    return 'https://etiket-rsud-labuha.etiket-itrsudlabuha.workers.dev';
  }
  return origin;
}

function getReportSigners() {
  const s = appSettings || {};
  const directorName = (s.director_name || '').trim() || 'dr. Surahman, Sp.PD';
  const directorNip = s.director_nip !== undefined ? String(s.director_nip).trim() : 'NIP. 19780512 200604 1 008';
  const headName = (s.head_simrs_name || '').trim() || 'Fahmi Mansur, S.Kom';
  const headNip = s.head_simrs_nip !== undefined ? String(s.head_simrs_nip).trim() : 'NIP. 19850914 201001 1 012';
  return { directorName, directorNip, headName, headNip };
}

function updateSignersPreview() {
  const signers = getReportSigners();
  const dirEl = document.getElementById('reportDirectorPreview');
  const dirNipEl = document.getElementById('reportDirectorNipPreview');
  const headEl = document.getElementById('reportHeadPreview');
  const headNipEl = document.getElementById('reportHeadNipPreview');
  if (dirEl) dirEl.textContent = signers.directorName;
  if (dirNipEl) dirNipEl.textContent = signers.directorNip || '-';
  if (headEl) headEl.textContent = signers.headName;
  if (headNipEl) headNipEl.textContent = signers.headNip || '-';

  const cfgDir = document.getElementById('cfg_director_name');
  const cfgDirNip = document.getElementById('cfg_director_nip');
  const cfgHead = document.getElementById('cfg_head_simrs_name');
  const cfgHeadNip = document.getElementById('cfg_head_simrs_nip');
  if (cfgDir) cfgDir.value = signers.directorName;
  if (cfgDirNip) cfgDirNip.value = signers.directorNip;
  if (cfgHead) cfgHead.value = signers.headName;
  if (cfgHeadNip) cfgHeadNip.value = signers.headNip;
}

async function loadAppSettings() {
  try {
    const res = await fetch('/api/settings');
    if (res && res.ok) {
      const cfg = await res.json();
      if (cfg && typeof cfg === 'object') {
        appSettings = cfg;
        appSettings._buttonsFetchedAt = Date.now();
        updateSignersPreview();
      }
    }
  } catch (err) {
    console.debug('Load app settings warning:', err);
  }
  return appSettings;
}

async function saveSignersPayload(payload) {
  const res = await fetch('/api/settings', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
  if (!res.ok) throw new Error('Gagal menyimpan data penandatangan');
  appSettings = Object.assign({}, appSettings || {}, payload);
  updateSignersPreview();
}

async function openEditSignersModal() {
  await loadAppSettings();
  const signers = getReportSigners();
  const result = await Swal.fire({
    title: 'Edit Pejabat Penandatangan Laporan',
    html: `
      <div class="text-left text-xs space-y-3 pt-1">
        <div class="p-3 bg-sky-50/70 rounded-xl border border-sky-200 space-y-2">
          <p class="font-bold text-sky-900">Direktur RSUD Labuha</p>
          <div>
            <label class="block font-semibold text-slate-700 mb-1">Nama Direktur &amp; Gelar</label>
            <input id="swalDirectorName" type="text" value="${esc(signers.directorName)}" class="w-full p-2.5 border border-slate-300 rounded-xl text-xs font-semibold text-slate-800">
          </div>
          <div>
            <label class="block font-semibold text-slate-700 mb-1">NIP Direktur</label>
            <input id="swalDirectorNip" type="text" value="${esc(signers.directorNip)}" class="w-full p-2.5 border border-slate-300 rounded-xl text-xs font-mono text-slate-700">
          </div>
        </div>
        <div class="p-3 bg-teal-50/70 rounded-xl border border-teal-200 space-y-2">
          <p class="font-bold text-teal-900">Kepala Instalasi SIMRS &amp; IT</p>
          <div>
            <label class="block font-semibold text-slate-700 mb-1">Nama Kepala Instalasi SIMRS &amp; IT</label>
            <input id="swalHeadName" type="text" value="${esc(signers.headName)}" class="w-full p-2.5 border border-slate-300 rounded-xl text-xs font-semibold text-slate-800">
          </div>
          <div>
            <label class="block font-semibold text-slate-700 mb-1">NIP Kepala Instalasi SIMRS &amp; IT</label>
            <input id="swalHeadNip" type="text" value="${esc(signers.headNip)}" class="w-full p-2.5 border border-slate-300 rounded-xl text-xs font-mono text-slate-700">
          </div>
        </div>
      </div>
    `,
    showCancelButton: true,
    confirmButtonText: 'Simpan Perubahan',
    cancelButtonText: 'Batal',
    confirmButtonColor: '#0284c7',
    preConfirm: () => {
      const director_name = (document.getElementById('swalDirectorName')?.value || '').trim();
      const director_nip = (document.getElementById('swalDirectorNip')?.value || '').trim();
      const head_simrs_name = (document.getElementById('swalHeadName')?.value || '').trim();
      const head_simrs_nip = (document.getElementById('swalHeadNip')?.value || '').trim();
      if (!director_name || !head_simrs_name) {
        Swal.showValidationMessage('Nama Direktur dan Kepala Instalasi SIMRS & IT wajib diisi');
        return false;
      }
      return { director_name, director_nip, head_simrs_name, head_simrs_nip };
    }
  });

  if (result.isConfirmed && result.value) {
    try {
      await saveSignersPayload(result.value);
      Swal.fire({
        icon: 'success',
        title: 'Penandatangan Diperbarui!',
        text: 'Nama Direktur & Kepala Instalasi SIMRS & IT tersimpan ke Supabase dan langsung sinkron ke Web & APK.',
        timer: 2200,
        showConfirmButton: false
      });
    } catch (err) {
      Swal.fire('Error', err.message, 'error');
    }
  }
}

async function saveSignersFromGateway() {
  const director_name = (document.getElementById('cfg_director_name')?.value || '').trim();
  const director_nip = (document.getElementById('cfg_director_nip')?.value || '').trim();
  const head_simrs_name = (document.getElementById('cfg_head_simrs_name')?.value || '').trim();
  const head_simrs_nip = (document.getElementById('cfg_head_simrs_nip')?.value || '').trim();

  if (!director_name || !head_simrs_name) {
    Swal.fire('Peringatan', 'Nama Direktur dan Kepala Instalasi SIMRS & IT tidak boleh kosong', 'warning');
    return;
  }

  try {
    await saveSignersPayload({ director_name, director_nip, head_simrs_name, head_simrs_nip });
    Swal.fire({
      icon: 'success',
      title: 'Nama Penandatangan Disimpan!',
      text: 'Perubahan langsung berlaku pada laporan cetak PDF & Excel di Web maupun APK.',
      timer: 2000,
      showConfirmButton: false
    });
  } catch (err) {
    Swal.fire('Error', err.message, 'error');
  }
}

function updateBackupStatusUi() {
  const badge = document.getElementById('backupLastAtBadge');
  if (!badge) return;
  const lastIso = (appSettings?.last_backup_at || '').trim();
  if (!lastIso) {
    badge.textContent = 'Belum Pernah Backup Manual';
    badge.className = 'text-[10px] font-bold px-2.5 py-1 rounded-full bg-amber-100 text-amber-800 border border-amber-200';
    return;
  }
  const formatted = typeof window.formatDateTimeId === 'function'
    ? window.formatDateTimeId(lastIso)
    : new Date(lastIso).toLocaleString('id-ID');
  badge.textContent = `Backup Terakhir: ${formatted}`;
  badge.className = 'text-[10px] font-bold px-2.5 py-1 rounded-full bg-emerald-100 text-emerald-800 border border-emerald-200';
}

function maybeShowWeeklyBackupReminder() {
  try {
    if (sessionStorage.getItem('etiket_backup_reminded') === '1') return;
    if (appSettings?.auto_backup_reminder === '0') return;
    let user = (typeof activeUser !== 'undefined' && activeUser) ? activeUser : null;
    if (!user) {
      try { user = JSON.parse(localStorage.getItem('etiket_cached_user') || 'null'); } catch (e) { }
    }
    const isCoord = user && (user.role === 'koordinator' || user.role === 'kepala_it' || user.role === 'superadmin');
    if (!isCoord) return;

    const lastIso = (appSettings?.last_backup_at || '').trim();
    const lastMs = lastIso ? new Date(lastIso).getTime() : 0;
    const sevenDaysMs = 7 * 24 * 60 * 60 * 1000;
    if (!lastMs || Number.isNaN(lastMs) || (Date.now() - lastMs) > sevenDaysMs) {
      sessionStorage.setItem('etiket_backup_reminded', '1');
      if (typeof Swal !== 'undefined' && !Swal.isVisible()) {
        Swal.fire({
          toast: true,
          position: 'bottom-end',
          icon: 'info',
          title: 'Pengingat Backup Mingguan',
          text: 'Silakan unduh backup JSON terbaru di menu Pengaturan Server -> Backup Database.',
          showConfirmButton: false,
          timer: 6500,
          timerProgressBar: true
        });
      }
    }
  } catch (e) { }
}

async function downloadDatabaseBackup() {
  Swal.fire({
    title: 'Menyiapkan File Backup...',
    text: 'Mengumpulkan seluruh data tiket, log, ruangan, petugas, dan pengaturan.',
    allowOutsideClick: false,
    didOpen: () => Swal.showLoading()
  });

  try {
    const res = await fetch('/api/settings/backup');
    if (!res.ok) throw new Error('Gagal mengunduh backup dari server');
    const bundle = await res.json();
    const jsonStr = JSON.stringify(bundle, null, 2);
    const dateStamp = new Date().toISOString().slice(0, 10);
    const filename = `Backup-ETiket-RSUD-Labuha-${dateStamp}.json`;

    const cap = window.Capacitor;
    if (cap?.Plugins?.EtiketNative && typeof cap.Plugins.EtiketNative.exportBase64File === 'function') {
      const bytes = new TextEncoder().encode(jsonStr);
      let binary = '';
      const chunkSize = 0x8000;
      for (let i = 0; i < bytes.length; i += chunkSize) {
        binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
      }
      await cap.Plugins.EtiketNative.exportBase64File({
        filename,
        mimeType: 'application/json',
        base64: btoa(binary)
      });
    } else {
      const blob = new Blob([jsonStr], { type: 'application/json;charset=utf-8' });
      const blobUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = blobUrl;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(blobUrl), 15000);
    }

    appSettings = Object.assign({}, appSettings || {}, {
      last_backup_at: bundle.generatedAt || new Date().toISOString()
    });
    updateBackupStatusUi();

    const counts = bundle.counts || {};
    Swal.fire({
      icon: 'success',
      title: 'Backup Database Berhasil Diunduh!',
      html: `
        <div class="text-left text-xs space-y-1.5">
          <p>File <b>${esc(filename)}</b> siap disimpan di perangkat Anda.</p>
          <ul class="list-disc pl-4 text-slate-600 space-y-0.5">
            <li>Tiket Pengaduan: <b>${counts.tickets ?? 0}</b> data</li>
            <li>Riwayat Log Tiket: <b>${counts.ticket_logs ?? 0}</b> data</li>
            <li>Master Ruangan: <b>${counts.rooms ?? 0}</b> unit</li>
            <li>Akun Petugas: <b>${counts.users ?? 0}</b> akun</li>
            <li>Log Notifikasi &amp; Pengaturan: <b>${(counts.notifications_log ?? 0) + (counts.system_settings ?? 0)}</b> entri</li>
          </ul>
        </div>
      `,
      confirmButtonColor: '#4f46e5'
    });
  } catch (err) {
    Swal.fire('Gagal Backup', err.message || 'Terjadi kesalahan saat menyiapkan backup.', 'error');
  }
}

// Load Gateway & Server Settings
async function loadGatewaySettings() {
  try {
    const res = await fetch('/api/settings');
    const cfg = await res.json();
    if (cfg && typeof cfg === 'object') {
      appSettings = cfg;
    }

    const serverUrlInput = document.getElementById('cfg_app_server_url');
    if (serverUrlInput) {
      const savedOrigin = (cfg.app_server_url || '').trim();
      serverUrlInput.value = (savedOrigin && !savedOrigin.includes('localhost') && !savedOrigin.includes('trycloudflare'))
        ? savedOrigin
        : getDefaultPublicOrigin();
    }

    updateSignersPreview();
    updateBackupStatusUi();
    renderActionButtonsInTicketModal();
    const autoBackupCheckbox = document.getElementById('cfg_auto_backup_reminder');
    if (autoBackupCheckbox) {
      autoBackupCheckbox.checked = cfg.auto_backup_reminder !== '0';
    }
    maybeShowWeeklyBackupReminder();

    document.getElementById('cfg_wa_enabled').checked = cfg.wa_gateway_enabled === '1';
    document.getElementById('cfg_wa_provider').value = cfg.wa_gateway_provider || 'fonnte';
    document.getElementById('cfg_wa_url').value = cfg.wa_api_url || 'https://api.fonnte.com/send';
    const waTokenEl = document.getElementById('cfg_wa_token');
    if (waTokenEl) {
      waTokenEl.value = cfg.wa_api_token || '';
      waTokenEl.placeholder = cfg.has_wa_api_token
        ? '•••• Tersimpan aman di server (kosongkan jika tidak diganti)'
        : 'Masukkan token API gateway Anda';
    }

    document.getElementById('cfg_tg_enabled').checked = cfg.telegram_enabled === '1';
    const tgTokenEl = document.getElementById('cfg_tg_token');
    if (tgTokenEl) {
      tgTokenEl.value = cfg.telegram_bot_token || '';
      tgTokenEl.placeholder = cfg.has_telegram_bot_token
        ? '•••• Tersimpan aman di server (kosongkan jika tidak diganti)'
        : '123456789:ABCDefgh...';
    }
    document.getElementById('cfg_tg_chat_id').value = cfg.telegram_chat_id || '';

    document.getElementById('cfg_email_enabled').checked = cfg.email_enabled === '1';
    document.getElementById('cfg_smtp_host').value = cfg.smtp_host || 'smtp.gmail.com';
    document.getElementById('cfg_smtp_port').value = cfg.smtp_port || '587';
    document.getElementById('cfg_smtp_from').value = cfg.smtp_from_name || 'Helpdesk IT RSUD Labuha';
    document.getElementById('cfg_smtp_user').value = cfg.smtp_user || '';
    const emailWebhookEl = document.getElementById('cfg_email_webhook_url');
    if (emailWebhookEl) {
      emailWebhookEl.value = cfg.email_webhook_url || '';
    }
    const smtpPassEl = document.getElementById('cfg_smtp_pass');
    if (smtpPassEl) {
      smtpPassEl.value = cfg.smtp_pass || '';
      smtpPassEl.placeholder = cfg.has_smtp_pass
        ? '•••• Tersimpan aman di server (kosongkan jika tidak diganti)'
        : '••••••••••••••••';
    }
    refreshBatteryOptimizationBadge();
  } catch (err) {
    console.error(err);
  }
}

function setQuickServerIp() {
  const input = document.getElementById('cfg_app_server_url');
  if (input) {
    input.value = getDefaultPublicOrigin();
  }
}

// Save Gateway Settings
async function saveGatewaySettings() {
  const serverUrlInput = document.getElementById('cfg_app_server_url');
  const signers = getReportSigners();
  const autoBackupCheckbox = document.getElementById('cfg_auto_backup_reminder');
  const payload = {
    app_server_url: serverUrlInput ? serverUrlInput.value.trim() : '',
    auto_backup_reminder: autoBackupCheckbox && !autoBackupCheckbox.checked ? '0' : '1',
    it_action_buttons: appSettings && appSettings.it_action_buttons ? appSettings.it_action_buttons : JSON.stringify(getConfiguredActionButtons()),
    director_name: (document.getElementById('cfg_director_name')?.value || '').trim() || signers.directorName,
    director_nip: document.getElementById('cfg_director_nip') ? document.getElementById('cfg_director_nip').value.trim() : signers.directorNip,
    head_simrs_name: (document.getElementById('cfg_head_simrs_name')?.value || '').trim() || signers.headName,
    head_simrs_nip: document.getElementById('cfg_head_simrs_nip') ? document.getElementById('cfg_head_simrs_nip').value.trim() : signers.headNip,
    wa_gateway_enabled: document.getElementById('cfg_wa_enabled').checked ? '1' : '0',
    wa_gateway_provider: document.getElementById('cfg_wa_provider').value,
    wa_api_url: document.getElementById('cfg_wa_url').value,

    telegram_enabled: document.getElementById('cfg_tg_enabled').checked ? '1' : '0',
    telegram_chat_id: document.getElementById('cfg_tg_chat_id').value,

    email_enabled: document.getElementById('cfg_email_enabled').checked ? '1' : '0',
    smtp_host: document.getElementById('cfg_smtp_host').value,
    smtp_port: document.getElementById('cfg_smtp_port').value,
    smtp_from_name: document.getElementById('cfg_smtp_from').value,
    smtp_user: document.getElementById('cfg_smtp_user').value,
    email_webhook_url: (document.getElementById('cfg_email_webhook_url')?.value || '').trim()
  };

  const waTokenVal = (document.getElementById('cfg_wa_token')?.value || '').trim();
  const tgTokenVal = (document.getElementById('cfg_tg_token')?.value || '').trim();
  const smtpPassVal = (document.getElementById('cfg_smtp_pass')?.value || '').trim();
  if (waTokenVal) payload.wa_api_token = waTokenVal;
  if (tgTokenVal) payload.telegram_bot_token = tgTokenVal;
  if (smtpPassVal) payload.smtp_pass = smtpPassVal;

  try {
    const res = await fetch('/api/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    if (!res.ok) throw new Error('Gagal menyimpan pengaturan');
    appSettings = Object.assign({}, appSettings || {}, payload);
    updateSignersPreview();
    updateBackupStatusUi();
    renderActionButtonsInTicketModal();

    Swal.fire({
      icon: 'success',
      title: 'Pengaturan Berhasil Disimpan!',
      text: 'Alamat server aplikasi (APK), konfigurasi gateway, backup, dan barcode QR telah diperbarui.',
      timer: 2000,
      showConfirmButton: false
    });
  } catch (err) {
    Swal.fire('Error', err.message, 'error');
  }
}

// Native APK & Browser Notification Dispatcher
async function notifyNativeOrBrowser(t) {
  const notifTitle = `${t.priority === 'critical' ? '🚨 KRITIS: ' : '🎫 Tiket Baru: '}${t.room_name}`;
  const notifBody = `${t.title} • Pelapor: ${t.reporter_name} (${t.reporter_phone || '-'})`;

  try {
    const cap = window.Capacitor;
    if (cap && cap.Plugins && cap.Plugins.EtiketNative) {
      await cap.Plugins.EtiketNative.notifyTicketNow({
        id: Number(t.id) || Date.now() % 100000,
        ticketNo: t.ticket_no || '',
        roomName: t.room_name || 'Ruangan RSUD',
        title: t.title || 'Laporan Kendala IT',
        reporterName: t.reporter_name || 'Staf RSUD',
        priority: t.priority || 'medium'
      });
      return;
    }

    if (cap && cap.Plugins && cap.Plugins.LocalNotifications) {
      await cap.Plugins.LocalNotifications.schedule({
        notifications: [{
          id: (Number(t.id) || 1) + 10000,
          title: notifTitle,
          body: notifBody,
          channelId: 'etiket_urgent_alerts_v2'
        }]
      });
      return;
    }
  } catch (e) {
    console.warn('Capacitor notify fallback:', e);
  }

  // Fallback for HTTPS / localhost desktop browser
  if ('Notification' in window && Notification.permission === 'granted') {
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.ready.then(reg => {
        reg.showNotification(notifTitle, {
          body: notifBody,
          icon: '/icons/icon-192.png',
          badge: '/icons/icon-192.png',
          vibrate: [200, 100, 200],
          tag: 'ticket-' + t.id,
          data: { url: '/index.html' }
        });
      }).catch(() => {
        try { new Notification(notifTitle, { body: notifBody, icon: '/icons/icon-192.png' }); } catch (e) { }
      });
    } else {
      try { new Notification(notifTitle, { body: notifBody, icon: '/icons/icon-192.png' }); } catch (e) { }
    }
  }
}

/**
 * Dispatcher notifikasi umum (Disposisi / Selesai / Perubahan Status) ke Android APK & Browser.
 */
async function notifyNativeGeneric(title, body, meta = {}) {
  const notifTitle = String(title || 'Update Tiket SIMRS & IT');
  const notifBody = String(body || 'Ada pembaruan status tiket.');
  const ticketId = Number(meta.ticketId || meta.id || (Date.now() % 100000));
  const assignedTo = Number(meta.assignedTo || 0);
  const status = String(meta.status || '');
  const eventType = String(
    meta.eventType ||
    (status === 'resolved' || status === 'closed' ? 'resolved' : (assignedTo > 0 ? 'assigned' : 'status'))
  );
  const offsetId = ticketId + (eventType === 'resolved' ? 20000 : eventType === 'assigned' ? 30000 : 40000);

  try {
    const cap = window.Capacitor;
    if (cap && cap.Plugins && cap.Plugins.EtiketNative) {
      if (typeof cap.Plugins.EtiketNative.notifyEventNow === 'function') {
        await cap.Plugins.EtiketNative.notifyEventNow({
          ticketId,
          id: ticketId,
          eventType,
          status,
          assignedTo,
          title: notifTitle,
          body: notifBody,
          highPriority: true
        });
        return;
      }
      if (typeof cap.Plugins.EtiketNative.notifyTicketNow === 'function') {
        await cap.Plugins.EtiketNative.notifyTicketNow({
          id: offsetId,
          ticketNo: meta.ticketNo || '',
          roomName: notifTitle,
          title: notifBody,
          reporterName: meta.assignedToName || 'Tim IT RSUD',
          priority: 'high'
        });
        return;
      }
    }

    if (cap && cap.Plugins && cap.Plugins.LocalNotifications) {
      await cap.Plugins.LocalNotifications.schedule({
        notifications: [{
          id: offsetId,
          title: notifTitle,
          body: notifBody,
          channelId: 'etiket_urgent_alerts_v2'
        }]
      });
      return;
    }
  } catch (e) {
    console.warn('Capacitor notifyEvent fallback:', e);
  }

  if (typeof Notification !== 'undefined') {
    const triggerBrowserNotif = () => {
      if ('serviceWorker' in navigator) {
        navigator.serviceWorker.ready.then(reg => {
          reg.showNotification(notifTitle, {
            body: notifBody,
            icon: '/icons/icon-192.png',
            badge: '/icons/icon-192.png',
            vibrate: [200, 100, 200],
            tag: `ticket-${eventType}-${ticketId}`,
            data: { url: '/index.html' }
          });
        }).catch(() => {
          try { new Notification(notifTitle, { body: notifBody, icon: '/icons/icon-192.png' }); } catch (e) { }
        });
      } else {
        try { new Notification(notifTitle, { body: notifBody, icon: '/icons/icon-192.png' }); } catch (e) { }
      }
    };

    if (Notification.permission === 'granted') {
      triggerBrowserNotif();
    } else if (Notification.permission === 'default') {
      Notification.requestPermission().then(perm => {
        if (perm === 'granted') triggerBrowserNotif();
      }).catch(() => { });
    }
  }
}

async function testMobileHomeNotification() {
  const cap = window.Capacitor;
  if (cap && cap.Plugins && cap.Plugins.EtiketNative) {
    try {
      const perm = await cap.Plugins.EtiketNative.requestPermission();
      await refreshMobileNotifBadge();
      if (!perm.granted) {
        Swal.fire({
          icon: 'warning',
          title: 'Izin Notifikasi HP Belum Aktif',
          text: 'Aktifkan izin notifikasi untuk ETIKET RSUD LABUHA agar notifikasi bisa muncul di beranda HP.',
          showCancelButton: true,
          confirmButtonText: 'Buka Pengaturan HP',
          cancelButtonText: 'Tutup'
        }).then(r => {
          if (r.isConfirmed) cap.Plugins.EtiketNative.openNotificationSettings();
        });
        return;
      }

      await cap.Plugins.EtiketNative.testNotification({ delayMs: 3000 });
      Swal.fire({
        icon: 'success',
        title: 'Tes Notifikasi Berjalan!',
        html: 'Silakan tekan tombol <b>Beranda / Home</b> di HP Anda sekarang!<br><br>Dalam <b>3 detik</b>, notifikasi akan muncul langsung di layar beranda HP Anda.',
        timer: 3500,
        showConfirmButton: false
      });
    } catch (e) {
      Swal.fire('Error', 'Gagal memicu tes notifikasi: ' + e.message, 'error');
    }
    return;
  }

  // Fallback for Web Browser
  if (!window.isSecureContext) {
    Swal.fire({
      icon: 'info',
      title: 'Gunakan Aplikasi APK untuk Notif Beranda HP',
      html: `
        <div class="text-left text-xs space-y-2">
          <p>Browser Chrome di HP secara otomatis memblokir notifikasi website jika server masih memakai alamat IP HTTP biasa (belum ada domain HTTPS).</p>
          <p class="font-bold text-sky-700">Solusinya sangat mudah: Gunakan aplikasi APK <b>ETIKET-RSUD-LABUHA.apk</b> versi terbaru karena APK memiliki mesin notifikasi native Android sendiri!</p>
        </div>
      `,
      confirmButtonText: 'Mengerti'
    });
    return;
  }

  if ('Notification' in window) {
    const p = Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission();
    refreshMobileNotifBadge();
    if (p === 'granted') {
      setTimeout(() => {
        new Notification('🔔 TES BERHASIL: SIM-ETIKET RSUD LABUHA', {
          body: 'Notifikasi layar komputer/HP sudah aktif!',
          icon: '/icons/icon-192.png'
        });
      }, 2000);
      Swal.fire('Tes Dikirim', 'Perkecil (minimize) browser sekarang, notifikasi tes muncul dalam 2 detik.', 'success');
    } else {
      Swal.fire('Izin Ditolak', 'Silakan izinkan notifikasi pada ikon gembok/pengaturan browser Anda.', 'warning');
    }
  }
}

function openMobileNotificationSettings() {
  if (window.Capacitor?.Plugins?.EtiketNative) {
    window.Capacitor.Plugins.EtiketNative.openNotificationSettings();
  } else {
    Swal.fire('Info', 'Tombol ini berfungsi langsung saat dibuka dari aplikasi Android APK.', 'info');
  }
}

function openApkServerDialog() {
  if (window.Capacitor?.Plugins?.EtiketNative) {
    window.Capacitor.Plugins.EtiketNative.promptServerUrl();
  } else {
    switchTab('gateway');
    const el = document.getElementById('cfg_app_server_url');
    if (el) el.focus();
  }
}

// Test Send WhatsApp
async function testWhatsApp() {
  const phone = document.getElementById('testWaPhone').value.trim();
  if (!phone) {
    Swal.fire('Peringatan', 'Masukkan nomor WhatsApp uji coba', 'warning');
    return;
  }

  Swal.fire({ title: 'Mengirim Tes WhatsApp...', didOpen: () => Swal.showLoading() });

  try {
    const res = await fetch('/api/settings/test-wa', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone })
    });
    const data = await res.json();
    Swal.fire('Hasil Uji Coba WhatsApp', `Status: <b>${data.status.toUpperCase()}</b><br>${data.message || 'Pesan berhasil diproses'}`, 'info');
  } catch (err) {
    Swal.fire('Error', err.message, 'error');
  }
}

// Test Send Telegram
async function testTelegram() {
  const chatId = document.getElementById('cfg_tg_chat_id').value.trim();
  Swal.fire({ title: 'Mengirim Tes Telegram...', didOpen: () => Swal.showLoading() });

  try {
    const res = await fetch('/api/settings/test-telegram', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chatId })
    });
    const data = await res.json();
    Swal.fire('Hasil Uji Coba Telegram', `Status: <b>${data.status.toUpperCase()}</b><br>${data.message || 'Pesan terkirim ke Telegram'}`, 'info');
  } catch (err) {
    Swal.fire('Error', err.message, 'error');
  }
}

// Test Send Email
async function testEmail() {
  const email = document.getElementById('testEmailTarget').value.trim();
  if (!email) {
    Swal.fire('Peringatan', 'Masukkan alamat email tujuan pengujian', 'warning');
    return;
  }

  Swal.fire({ title: 'Mengirim Tes Email...', didOpen: () => Swal.showLoading() });

  try {
    const res = await fetch('/api/settings/test-email', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email })
    });
    const data = await res.json();
    Swal.fire('Hasil Uji Coba Email', `Status: <b>${data.status.toUpperCase()}</b><br>${data.message || 'Email berhasil dikirim'}`, 'info');
  } catch (err) {
    Swal.fire('Error', err.message, 'error');
  }
}

// Load Notification Logs
async function loadNotificationLogs() {
  try {
    const res = await fetch('/api/settings/logs');
    const logs = await res.json();

    const tbody = document.getElementById('logsTableBody');
    tbody.innerHTML = '';

    if (!logs || logs.length === 0) {
      tbody.innerHTML = `
        <tr>
          <td colspan="6" class="p-8 text-center text-slate-400 text-xs font-sans">
            Belum ada catatan log notifikasi tersimpan di Supabase.
          </td>
        </tr>
      `;
      return;
    }

    logs.forEach(l => {
      const tr = document.createElement('tr');
      tr.className = 'even:bg-slate-50/40 whitespace-nowrap hover:bg-sky-50/50 transition border-b border-slate-100';
      const badgeStatus = {
        sent: '<span class="bg-emerald-100 text-emerald-700 px-2 py-0.5 rounded text-[10px] font-bold">SENT</span>',
        simulated: '<span class="bg-sky-100 text-sky-700 px-2 py-0.5 rounded text-[10px] font-bold">LOGGED (CLOUD)</span>',
        failed: '<span class="bg-rose-100 text-rose-700 px-2 py-0.5 rounded text-[10px] font-bold">FAILED</span>'
      }[l.status] || `<span class="bg-slate-100 text-slate-700 px-2 py-0.5 rounded text-[10px] font-bold">${esc(l.status)}</span>`;

      const timeStr = l.created_at
        ? new Date(l.created_at).toLocaleString('id-ID', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
        : '-';
      const msgSnippet = l.message ? String(l.message).substring(0, 60) + (l.message.length > 60 ? '...' : '') : '-';

      tr.innerHTML = `
        <td class="px-3.5 py-3 text-slate-500 whitespace-nowrap align-middle">${esc(timeStr)}</td>
        <td class="px-3.5 py-3 font-bold uppercase text-slate-700 whitespace-nowrap align-middle">${esc(l.channel)}</td>
        <td class="px-3.5 py-3 font-semibold text-slate-800 whitespace-nowrap align-middle">${esc(l.recipient)}</td>
        <td class="px-3.5 py-3 text-slate-600 whitespace-nowrap align-middle">${esc(l.title || '-')}</td>
        <td class="px-3.5 py-3 max-w-xs truncate text-slate-500 align-middle" title="${esc(l.message || '')}">${esc(msgSnippet)}</td>
        <td class="px-3.5 py-3 whitespace-nowrap align-middle">${badgeStatus}</td>
      `;
      tbody.appendChild(tr);
    });
  } catch (err) {
    console.error('Failed to load logs:', err);
  }
}

// ============================================================================
// KATEGORI & TARGET SLA CRUD (KOORDINATOR ONLY)
// ============================================================================
async function loadCategoriesMaster() {
  try {
    const res = await fetch('/api/categories');
    const data = await res.json();
    if (res.ok && Array.isArray(data)) {
      allCategories = data;
      renderCategoriesGrid();
    }
  } catch (err) {
    console.warn('Load categories warning:', err);
  }
}

function renderCategoriesGrid() {
  const grid = document.getElementById('categoriesGrid');
  if (!grid) return;
  if (!allCategories || allCategories.length === 0) {
    grid.innerHTML = '<div class="col-span-full p-8 text-center text-slate-400 bg-white rounded-2xl border border-dashed">Belum ada data kategori kendala.</div>';
    return;
  }
  const prioColors = {
    critical: 'bg-rose-100 text-rose-800',
    high: 'bg-orange-100 text-orange-800',
    medium: 'bg-amber-100 text-amber-800',
    low: 'bg-sky-100 text-sky-800'
  };
  grid.innerHTML = allCategories.map(c => {
    const badgeCls = prioColors[c.default_priority] || 'bg-slate-100 text-slate-700';
    return `
      <div class="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm space-y-2.5 flex flex-col justify-between">
        <div>
          <div class="flex items-start justify-between gap-2">
            <div>
              <span class="font-mono text-[10px] font-bold px-2 py-0.5 rounded bg-violet-50 text-violet-700 border border-violet-200">${esc(c.code || '-')}</span>
              <h3 class="font-bold text-slate-800 text-sm mt-1.5">${esc(c.name)}</h3>
            </div>
            <span class="px-2 py-0.5 rounded-lg text-[10px] font-bold uppercase ${badgeCls}">${esc(c.default_priority || 'medium')}</span>
          </div>
          ${c.description ? `<p class="text-[11px] text-slate-500 mt-1">${esc(c.description)}</p>` : ''}
        </div>
        <div class="pt-2.5 border-t border-slate-100 flex items-center justify-between text-[11px]">
          <div class="text-slate-600 font-semibold">
            <span>⏱ Respon: <b>${Number(c.sla_response_minutes || 30)}m</b></span>
            <span class="mx-1">•</span>
            <span>Selesai: <b>${Number(c.sla_resolve_hours || 4)}j</b></span>
          </div>
          <div class="flex items-center gap-1">
            <button type="button" onclick="openCategoryModal(${Number(c.id)})" class="p-1.5 text-sky-600 hover:bg-sky-50 rounded-lg" title="Edit Kategori">
              <i data-lucide="pencil" class="w-3.5 h-3.5"></i>
            </button>
            <button type="button" onclick="deleteCategoryById(${Number(c.id)})" class="p-1.5 text-rose-600 hover:bg-rose-50 rounded-lg" title="Hapus Kategori">
              <i data-lucide="trash-2" class="w-3.5 h-3.5"></i>
            </button>
          </div>
        </div>
      </div>
    `;
  }).join('');
  if (typeof lucide !== 'undefined') lucide.createIcons();
}

function openCategoryModal(catId = null) {
  const modal = document.getElementById('categoryModal');
  const form = document.getElementById('categoryForm');
  if (!modal || !form) return;
  form.reset();
  const cat = catId ? allCategories.find(x => Number(x.id) === Number(catId)) : null;
  document.getElementById('catFormId').value = cat ? String(cat.id) : '';
  document.getElementById('categoryModalTitle').textContent = cat ? `Edit Kategori: ${cat.name}` : 'Tambah Kategori & Target SLA';
  document.getElementById('catFormName').value = cat ? (cat.name || '') : '';
  document.getElementById('catFormCode').value = cat ? (cat.code || '') : '';
  document.getElementById('catFormSlaResp').value = cat ? (cat.sla_response_minutes || 30) : 30;
  document.getElementById('catFormSlaHours').value = cat ? (cat.sla_resolve_hours || 4) : 4;
  document.getElementById('catFormPriority').value = cat ? (cat.default_priority || 'medium') : 'medium';
  document.getElementById('catFormDesc').value = cat ? (cat.description || '') : '';
  modal.classList.remove('hidden');
  if (typeof lucide !== 'undefined') lucide.createIcons();
}

function closeCategoryModal() {
  document.getElementById('categoryModal')?.classList.add('hidden');
}

async function deleteCategoryById(id) {
  const c = allCategories.find(x => Number(x.id) === Number(id));
  const ask = await Swal.fire({
    icon: 'warning',
    title: 'Hapus Kategori?',
    text: `Kategori "${c ? c.name : id}" akan dihapus dari daftar pilihan.`,
    showCancelButton: true,
    confirmButtonColor: '#dc2626',
    confirmButtonText: 'Ya, Hapus',
    cancelButtonText: 'Batal'
  });
  if (!ask.isConfirmed) return;
  try {
    const res = await fetch(`/api/categories/${id}`, { method: 'DELETE' });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Gagal menghapus kategori');
    await loadCategoriesMaster();
    Swal.fire({ toast: true, position: 'top-end', icon: 'success', title: 'Kategori dihapus', showConfirmButton: false, timer: 1800 });
  } catch (err) {
    Swal.fire('Gagal', err.message, 'error');
  }
}

document.getElementById('categoryForm')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const id = document.getElementById('catFormId').value;
  const payload = {
    name: document.getElementById('catFormName').value.trim(),
    code: document.getElementById('catFormCode').value.trim().toUpperCase(),
    sla_response_minutes: parseInt(document.getElementById('catFormSlaResp').value, 10) || 30,
    sla_resolve_hours: parseInt(document.getElementById('catFormSlaHours').value, 10) || 4,
    default_priority: document.getElementById('catFormPriority').value,
    description: document.getElementById('catFormDesc').value.trim()
  };
  try {
    const res = await fetch(id ? `/api/categories/${id}` : '/api/categories', {
      method: id ? 'PUT' : 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Gagal menyimpan kategori');
    closeCategoryModal();
    await loadCategoriesMaster();
    Swal.fire({ toast: true, position: 'top-end', icon: 'success', title: 'Kategori & SLA disimpan', showConfirmButton: false, timer: 2000 });
  } catch (err) {
    Swal.fire('Gagal', err.message, 'error');
  }
});

// ============================================================================
// INVENTARIS ASET & PERANGKAT IT + QR PERANGKAT
// ============================================================================
async function loadAssetsMaster() {
  try {
    const res = await fetch('/api/assets');
    const data = await res.json();
    if (res.ok && Array.isArray(data)) {
      allAssets = data;
      populateAssetRoomOptions();
      renderAssetsGrid();
    }
  } catch (err) {
    console.warn('Load assets warning:', err);
  }
}

function populateAssetRoomOptions() {
  const filterSel = document.getElementById('assetFilterRoom');
  const formSel = document.getElementById('assetFormRoom');
  const prevFilter = filterSel ? filterSel.value : '';
  const rooms = Array.isArray(allRooms) ? allRooms : [];
  if (filterSel) {
    filterSel.innerHTML = '<option value="">Semua Ruangan</option>' +
      rooms.map(r => `<option value="${r.id}">${esc(r.name)}${r.building ? ` (${esc(r.building)})` : ''}</option>`).join('');
    if (prevFilter) filterSel.value = prevFilter;
  }
  if (formSel) {
    formSel.innerHTML = '<option value="">-- Pilih Ruangan / Unit --</option>' +
      rooms.map(r => `<option value="${r.id}">${esc(r.name)}${r.building ? ` (${esc(r.building)})` : ''}</option>`).join('');
  }
}

function renderAssetsGrid() {
  const grid = document.getElementById('assetsGrid');
  if (!grid) return;
  const roomFilter = document.getElementById('assetFilterRoom')?.value || '';
  const search = (document.getElementById('assetSearchInput')?.value || '').trim().toLowerCase();
  const isCoord = isCoordinatorRole(activeUser);

  const list = (allAssets || []).filter(a => {
    if (roomFilter && String(a.room_id || '') !== String(roomFilter)) return false;
    if (search) {
      const hay = [a.asset_code, a.name, a.asset_type, a.brand_model, a.serial_number, a.room_name]
        .map(v => String(v || '').toLowerCase()).join(' ');
      if (!hay.includes(search)) return false;
    }
    return true;
  });

  if (list.length === 0) {
    grid.innerHTML = '<div class="col-span-full p-8 text-center text-slate-400 bg-white rounded-2xl border border-dashed">Belum ada data aset perangkat IT yang sesuai filter.</div>';
    return;
  }

  const condBadge = {
    baik: '<span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800">● Baik / Aktif</span>',
    perlu_servis: '<span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800">● Perlu Servis</span>',
    rusak: '<span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-100 text-rose-800">● Rusak / Afkir</span>'
  };

  grid.innerHTML = list.map(a => `
    <div class="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm flex flex-col justify-between space-y-3">
      <div>
        <div class="flex items-start justify-between gap-2">
          <span class="font-mono text-[10px] font-bold px-2 py-0.5 rounded bg-teal-50 text-teal-800 border border-teal-200">${esc(a.asset_code)}</span>
          ${condBadge[a.condition] || condBadge.baik}
        </div>
        <h3 class="font-bold text-slate-800 text-sm mt-2">${esc(a.name)}</h3>
        <p class="text-[11px] text-slate-500 mt-0.5">${esc(a.asset_type || 'Perangkat IT')}${a.brand_model ? ` • ${esc(a.brand_model)}` : ''}</p>
        <div class="mt-2 space-y-0.5 text-[11px] text-slate-600">
          <div>🏥 Unit: <b>${esc(a.room_name || 'Belum ditetapkan')}</b></div>
          ${a.serial_number ? `<div class="font-mono text-[10px] text-slate-500">S/N: ${esc(a.serial_number)}</div>` : ''}
        </div>
      </div>
      <div class="pt-2.5 border-t border-slate-100 flex flex-wrap items-center justify-between gap-1.5">
        <button type="button" onclick="printAssetQrSticker(${Number(a.id)})" class="px-2.5 py-1.5 bg-teal-50 hover:bg-teal-100 text-teal-800 border border-teal-200 rounded-xl text-[11px] font-bold inline-flex items-center space-x-1">
          <i data-lucide="qr-code" class="w-3.5 h-3.5"></i>
          <span>QR Aset</span>
        </button>
        <div class="flex items-center gap-1">
          <button type="button" onclick="openAssetModal(${Number(a.id)})" class="p-1.5 text-sky-600 hover:bg-sky-50 rounded-lg" title="Edit Aset">
            <i data-lucide="pencil" class="w-3.5 h-3.5"></i>
          </button>
          ${isCoord ? `
          <button type="button" onclick="deleteAssetById(${Number(a.id)})" class="p-1.5 text-rose-600 hover:bg-rose-50 rounded-lg" title="Hapus Aset">
            <i data-lucide="trash-2" class="w-3.5 h-3.5"></i>
          </button>` : ''}
        </div>
      </div>
    </div>
  `).join('');
  if (typeof lucide !== 'undefined') lucide.createIcons();
}

function openAssetModal(assetId = null) {
  populateAssetRoomOptions();
  const modal = document.getElementById('assetModal');
  const form = document.getElementById('assetForm');
  if (!modal || !form) return;
  form.reset();
  const a = assetId ? allAssets.find(x => Number(x.id) === Number(assetId)) : null;
  document.getElementById('assetFormId').value = a ? String(a.id) : '';
  document.getElementById('assetModalTitle').textContent = a ? `Edit Aset: ${a.name}` : 'Tambah Aset / Perangkat IT';
  document.getElementById('assetFormCode').value = a ? (a.asset_code || '') : '';
  document.getElementById('assetFormType').value = a ? (a.asset_type || 'PC / Laptop') : 'PC / Laptop';
  document.getElementById('assetFormName').value = a ? (a.name || '') : '';
  document.getElementById('assetFormBrand').value = a ? (a.brand_model || '') : '';
  document.getElementById('assetFormSerial').value = a ? (a.serial_number || '') : '';
  document.getElementById('assetFormRoom').value = a && a.room_id ? String(a.room_id) : '';
  document.getElementById('assetFormCondition').value = a ? (a.condition || 'baik') : 'baik';
  modal.classList.remove('hidden');
  if (typeof lucide !== 'undefined') lucide.createIcons();
}

function closeAssetModal() {
  document.getElementById('assetModal')?.classList.add('hidden');
}

async function deleteAssetById(id) {
  const a = allAssets.find(x => Number(x.id) === Number(id));
  const ask = await Swal.fire({
    icon: 'warning',
    title: 'Hapus Data Aset IT?',
    text: `Perangkat "${a ? a.name : id}" akan dihapus dari inventaris.`,
    showCancelButton: true,
    confirmButtonColor: '#dc2626',
    confirmButtonText: 'Ya, Hapus',
    cancelButtonText: 'Batal'
  });
  if (!ask.isConfirmed) return;
  try {
    const res = await fetch(`/api/assets/${id}`, { method: 'DELETE' });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Gagal menghapus aset');
    await loadAssetsMaster();
    Swal.fire({ toast: true, position: 'top-end', icon: 'success', title: 'Aset dihapus', showConfirmButton: false, timer: 1800 });
  } catch (err) {
    Swal.fire('Gagal', err.message, 'error');
  }
}

document.getElementById('assetForm')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const id = document.getElementById('assetFormId').value;
  const payload = {
    asset_code: document.getElementById('assetFormCode').value.trim().toUpperCase(),
    asset_type: document.getElementById('assetFormType').value,
    name: document.getElementById('assetFormName').value.trim(),
    brand_model: document.getElementById('assetFormBrand').value.trim(),
    serial_number: document.getElementById('assetFormSerial').value.trim(),
    room_id: document.getElementById('assetFormRoom').value ? parseInt(document.getElementById('assetFormRoom').value, 10) : null,
    condition: document.getElementById('assetFormCondition').value
  };
  try {
    const res = await fetch(id ? `/api/assets/${id}` : '/api/assets', {
      method: id ? 'PUT' : 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Gagal menyimpan data aset');
    closeAssetModal();
    await loadAssetsMaster();
    Swal.fire({ toast: true, position: 'top-end', icon: 'success', title: 'Data aset disimpan', showConfirmButton: false, timer: 2000 });
  } catch (err) {
    Swal.fire('Gagal', err.message, 'error');
  }
});

async function printAssetQrSticker(assetId) {
  try {
    const res = await fetch(`/api/assets/${assetId}/qr`);
    const data = await res.json();
    if (!res.ok || !data || !data.qrDataUrl) {
      throw new Error((data && data.error) || 'Gagal membuat QR stiker aset');
    }
    const a = data.asset || {};
    const filename = `QR-ASET-${String(a.asset_code || assetId).replace(/[^A-Za-z0-9_-]/g, '_')}.png`;
    Swal.fire({
      title: `Stiker QR: ${esc(a.asset_code || '')}`,
      html: `
        <div class="space-y-3 text-center">
          <div class="inline-block p-3 bg-white border-2 border-slate-200 rounded-2xl shadow-sm">
            <img src="${data.qrDataUrl}" alt="QR Aset" class="w-48 h-48 mx-auto object-contain">
            <p class="font-bold text-slate-800 text-xs mt-2">${esc(a.name || '-')}</p>
            <p class="text-[11px] text-slate-500">${esc(a.room_name || 'RSUD Labuha')} • ${esc(a.asset_code || '')}</p>
          </div>
          <p class="text-[10px] text-slate-400 break-all font-mono">${esc(data.reportUrl)}</p>
          <div class="flex flex-wrap justify-center gap-2 pt-1">
            <a href="${data.qrDataUrl}" download="${esc(filename)}" class="px-3.5 py-2 bg-teal-600 text-white rounded-xl text-xs font-bold">⬇ Unduh PNG</a>
            <a href="${esc(data.reportUrl)}" target="_blank" class="px-3.5 py-2 bg-sky-600 text-white rounded-xl text-xs font-bold">📝 Uji Form Lapor</a>
          </div>
        </div>
      `,
      confirmButtonText: 'Tutup',
      confirmButtonColor: '#334155'
    });
  } catch (err) {
    Swal.fire('Error', err.message, 'error');
  }
}

// ============================================================================
// EDIT & HAPUS TIKET (KOORDINATOR ONLY)
// ============================================================================
async function openEditTicketModal() {
  if (!isCoordinatorRole(activeUser)) {
    Swal.fire('Akses Ditolak', 'Hanya Koordinator / Kepala IT yang berwenang mengedit metadata tiket.', 'warning');
    return;
  }
  const t = selectedTicketForModal;
  if (!t) return;
  if (!allCategories || allCategories.length === 0) await loadCategoriesMaster();
  if (!allAssets || allAssets.length === 0) await loadAssetsMaster();

  document.getElementById('editTicketId').value = String(t.id);
  const roomSel = document.getElementById('editTicketRoom');
  const catSel = document.getElementById('editTicketCategory');
  const assetSel = document.getElementById('editTicketAsset');

  if (roomSel) {
    roomSel.innerHTML = (allRooms || []).map(r => `<option value="${r.id}">${esc(r.name)}</option>`).join('');
    if (t.room_id) roomSel.value = String(t.room_id);
  }
  if (catSel) {
    catSel.innerHTML = (allCategories || []).map(c => `<option value="${c.id}">${esc(c.name)}</option>`).join('');
    if (t.category_id) catSel.value = String(t.category_id);
  }
  if (assetSel) {
    assetSel.innerHTML = '<option value="">-- Tidak terkait aset tertentu --</option>' +
      (allAssets || []).map(a => `<option value="${a.id}">${esc(a.asset_code)} - ${esc(a.name)}</option>`).join('');
    assetSel.value = t.asset_id ? String(t.asset_id) : '';
  }
  document.getElementById('editTicketPriority').value = t.priority || 'medium';
  document.getElementById('editTicketTitle').value = t.title || '';
  document.getElementById('editTicketDesc').value = t.description || '';
  document.getElementById('editTicketModal')?.classList.remove('hidden');
}

function closeEditTicketModal() {
  document.getElementById('editTicketModal')?.classList.add('hidden');
}

document.getElementById('editTicketForm')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const id = document.getElementById('editTicketId').value;
  if (!id) return;
  const payload = {
    room_id: parseInt(document.getElementById('editTicketRoom').value, 10) || undefined,
    category_id: parseInt(document.getElementById('editTicketCategory').value, 10) || undefined,
    asset_id: document.getElementById('editTicketAsset').value ? parseInt(document.getElementById('editTicketAsset').value, 10) : null,
    priority: document.getElementById('editTicketPriority').value,
    title: document.getElementById('editTicketTitle').value.trim(),
    description: document.getElementById('editTicketDesc').value.trim()
  };
  try {
    const res = await fetch(`/api/tickets/${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Gagal memperbarui tiket');
    closeEditTicketModal();
    await loadTickets();
    await openTicketModal(Number(id));
    Swal.fire({ toast: true, position: 'top-end', icon: 'success', title: 'Metadata tiket diperbarui', showConfirmButton: false, timer: 2000 });
  } catch (err) {
    Swal.fire('Gagal', err.message, 'error');
  }
});

async function confirmDeleteCurrentTicket() {
  if (!isCoordinatorRole(activeUser)) {
    Swal.fire('Akses Ditolak', 'Hanya Koordinator / Kepala IT yang dapat menghapus tiket.', 'warning');
    return;
  }
  const t = selectedTicketForModal;
  if (!t) return;
  const ask = await Swal.fire({
    icon: 'warning',
    title: `Hapus Tiket ${esc(t.ticket_no)}?`,
    text: 'Tiket dan riwayat lognya akan dihapus permanen. Gunakan hanya untuk laporan spam/dobel.',
    showCancelButton: true,
    confirmButtonColor: '#dc2626',
    confirmButtonText: 'Ya, Hapus Permanen',
    cancelButtonText: 'Batal'
  });
  if (!ask.isConfirmed) return;
  try {
    const res = await fetch(`/api/tickets/${t.id}`, { method: 'DELETE' });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Gagal menghapus tiket');
    document.getElementById('ticketModal')?.classList.add('hidden');
    await Promise.all([loadTickets(), loadStats()]);
    Swal.fire({ toast: true, position: 'top-end', icon: 'success', title: 'Tiket berhasil dihapus', showConfirmButton: false, timer: 2000 });
  } catch (err) {
    Swal.fire('Gagal', err.message, 'error');
  }
}

// ============================================================================
// RESTORE BACKUP DATABASE (.JSON)
// ============================================================================
async function handleRestoreBackupFile(event) {
  const file = event?.target?.files?.[0];
  if (!file) return;
  event.target.value = '';
  try {
    const text = await file.text();
    const bundle = JSON.parse(text);
    const tables = bundle?.tables || bundle;
    if (!tables || typeof tables !== 'object') {
      throw new Error('Format file backup JSON tidak valid');
    }
    const counts = {
      rooms: Array.isArray(tables.rooms) ? tables.rooms.length : 0,
      categories: Array.isArray(tables.categories) ? tables.categories.length : 0,
      assets: Array.isArray(tables.assets) ? tables.assets.length : 0,
      tickets: Array.isArray(tables.tickets) ? tables.tickets.length : 0
    };
    const confirm = await Swal.fire({
      icon: 'question',
      title: 'Pulihkan Data dari Backup?',
      html: `
        <div class="text-left text-xs space-y-1.5">
          <p>File <b>${esc(file.name)}</b> berisi:</p>
          <ul class="list-disc pl-4 text-slate-600">
            <li>Ruangan: <b>${counts.rooms}</b></li>
            <li>Kategori SLA: <b>${counts.categories}</b></li>
            <li>Aset IT: <b>${counts.assets}</b></li>
            <li>Tiket: <b>${counts.tickets}</b></li>
          </ul>
          <p class="text-amber-700 font-semibold pt-1">Data yang sudah ada akan di-upsert (aman tanpa menghapus akun login).</p>
        </div>
      `,
      showCancelButton: true,
      confirmButtonText: 'Ya, Pulihkan Sekarang',
      cancelButtonText: 'Batal',
      confirmButtonColor: '#d97706'
    });
    if (!confirm.isConfirmed) return;

    Swal.fire({ title: 'Memulihkan Backup...', allowOutsideClick: false, didOpen: () => Swal.showLoading() });
    const res = await fetch('/api/settings/restore', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(bundle)
    });
    const out = await res.json();
    if (!res.ok) throw new Error(out.error || 'Gagal memulihkan backup');

    await Promise.all([loadRoomsMaster(), loadCategoriesMaster(), loadAssetsMaster(), loadTickets(), loadStats(), loadGatewaySettings()]);
    Swal.fire({ icon: 'success', title: 'Pemulihan Backup Selesai!', text: 'Seluruh data dari file JSON telah disinkronkan.' });
  } catch (err) {
    Swal.fire('Gagal Restore Backup', err.message || 'Pastikan file JSON berasal dari ekspor resmi SIM-ETIKET.', 'error');
  }
}

// ============================================================================
// IN-APP QR CODE SCANNER MODAL (BarcodeDetector + bundled jsQR)
// ============================================================================
let qrScannerStream = null;
let qrScannerRaf = null;
let qrScannerActive = false;

async function openQrScannerModal() {
  const modal = document.getElementById('qrScannerModal');
  const video = document.getElementById('qrScannerVideo');
  const canvas = document.getElementById('qrScannerCanvas');
  const statusEl = document.getElementById('qrScannerStatus');
  if (!modal || !video || !canvas) return;

  modal.classList.remove('hidden');
  qrScannerActive = true;
  if (statusEl) statusEl.textContent = 'Mengaktifkan kamera...';

  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    if (statusEl) statusEl.textContent = 'Kamera browser tidak tersedia pada mode ini. Gunakan Form Lapor Manual atau browser HTTPS.';
    return;
  }

  try {
    qrScannerStream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' } },
      audio: false
    });
    video.srcObject = qrScannerStream;
    await video.play();
    if (statusEl) statusEl.textContent = 'Arahkan kamera ke stiker QR ruangan atau aset IT...';

    const detector = ('BarcodeDetector' in window) ? new window.BarcodeDetector({ formats: ['qr_code'] }) : null;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });

    const tick = async () => {
      if (!qrScannerActive) return;
      if (video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0) {
        try {
          if (detector) {
            const codes = await detector.detect(video);
            if (codes && codes.length > 0 && codes[0].rawValue) {
              handleDecodedQrValue(codes[0].rawValue);
              return;
            }
          }
          if (typeof window.jsQR === 'function' && ctx) {
            canvas.width = video.videoWidth;
            canvas.height = video.videoHeight;
            ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
            const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
            const code = window.jsQR(imgData.data, imgData.width, imgData.height, { inversionAttempts: 'dontInvert' });
            if (code && code.data) {
              handleDecodedQrValue(code.data);
              return;
            }
          }
        } catch (scanErr) { }
      }
      qrScannerRaf = requestAnimationFrame(tick);
    };
    qrScannerRaf = requestAnimationFrame(tick);
  } catch (err) {
    if (statusEl) {
      statusEl.textContent = `Izin kamera belum diberikan (${err.message || 'Camera blocked'}).`;
    }
  }
}

function closeQrScannerModal() {
  qrScannerActive = false;
  if (qrScannerRaf) {
    cancelAnimationFrame(qrScannerRaf);
    qrScannerRaf = null;
  }
  if (qrScannerStream) {
    qrScannerStream.getTracks().forEach(tr => tr.stop());
    qrScannerStream = null;
  }
  const video = document.getElementById('qrScannerVideo');
  if (video) video.srcObject = null;
  document.getElementById('qrScannerModal')?.classList.add('hidden');
}

function handleDecodedQrValue(rawText) {
  closeQrScannerModal();
  const val = String(rawText || '').trim();
  if (!val) return;
  try {
    const u = new URL(val, window.location.origin);
    if (u.pathname.includes('lapor')) {
      const targetUrl = `/lapor.html${u.search}`;
      window.location.href = targetUrl;
      return;
    }
    if (u.pathname.includes('track')) {
      window.location.href = `/track.html${u.search}`;
      return;
    }
  } catch (e) { }

  Swal.fire({
    icon: 'info',
    title: 'QR Code Terbaca',
    text: val,
    showCancelButton: true,
    confirmButtonText: 'Buka Form Lapor',
    cancelButtonText: 'Tutup'
  }).then(r => {
    if (r.isConfirmed) window.location.href = '/lapor.html';
  });
}

// Bersihkan badge & drawer Netlify secara otomatis di web & APK
(() => {
  const purgeNetlify = () => {
    document.querySelectorAll('[id*="netlify"], [class*="netlify"], iframe[src*="netlify"], netlify-drawer').forEach(el => el.remove());
  };
  purgeNetlify();
  setInterval(purgeNetlify, 1500);
})();


