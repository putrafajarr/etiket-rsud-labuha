let roomsData = [];
let categoriesData = [];
let roomAssetsData = [];
let deferredPrompt = null;
let lastSubmittedSisruteText = '';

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
      title: '📲 Pasang Aplikasi di HP Android',
      html: `
        <div class="text-left text-xs space-y-2.5 p-3 bg-slate-50 rounded-xl border border-slate-200">
          <p><b>1.</b> Buka tautan ini di browser <b>Google Chrome</b> di HP Anda.</p>
          <p><b>2.</b> Ketuk tanda titik tiga (<b>⋮</b>) di pojok kanan atas browser.</p>
          <p><b>3.</b> Pilih menu <b>"Instal aplikasi"</b> atau <b>"Tambahkan ke Layar Utama"</b>.</p>
          <p class="text-emerald-700 font-bold">✓ Ikon aplikasi akan langsung muncul di menu HP Anda!</p>
        </div>
      `,
      confirmButtonText: 'Mengerti',
      confirmButtonColor: '#0284c7'
    });
  }
}

document.addEventListener('DOMContentLoaded', async () => {
  await Promise.all([loadRooms(), loadCategories()]);
  await checkUrlParams();
  loadSavedIdentity();
  setupSisruteBindings();
  toggleCategorySpecificForm();
  setupForm();
  const roomSelect = document.getElementById('room_id');
  if (roomSelect) {
    roomSelect.addEventListener('change', () => {
      loadRoomAssets(roomSelect.value);
    });
  }
  const catSelect = document.getElementById('category_id');
  if (catSelect) {
    catSelect.addEventListener('change', toggleCategorySpecificForm);
  }
  if (window.lucide) window.lucide.createIcons();
});

const SISRUTE_REQUIRED_FIELDS = [
  { id: 'sis_no_rm', label: 'No Rm' },
  { id: 'sis_nama_pasien', label: 'Nama pasien' },
  { id: 'sis_diagnosa', label: 'Diagnosa' },
  { id: 'sis_faskes_tujuan', label: 'Faskes tujuan rujukan' },
  { id: 'sis_nama_petugas', label: 'Nama petugas' }
];

function isSisruteCategorySelected() {
  const sel = document.getElementById('category_id');
  if (!sel || !sel.value) return false;
  const opt = sel.selectedOptions && sel.selectedOptions[0];
  const label = String((opt ? opt.textContent : '') || '').toLowerCase();
  return label.includes('sisrute');
}

function setupSisruteBindings() {
  const petugasInput = document.getElementById('sis_nama_petugas');
  const reporterInput = document.getElementById('reporter_name');
  if (petugasInput && reporterInput) {
    petugasInput.addEventListener('input', () => {
      if (!reporterInput.dataset.manualEdited || !reporterInput.value.trim()) {
        reporterInput.value = petugasInput.value;
      }
    });
    reporterInput.addEventListener('input', () => {
      reporterInput.dataset.manualEdited = reporterInput.value.trim() ? '1' : '';
    });
  }
}

const SISRUTE_ATTACHMENTS = {
  lab: {
    fileId: 'sis_file_lab',
    formField: 'sis_photo_lab',
    textId: 'sis_hasil_lab',
    wrapId: 'sis_preview_wrap_lab',
    imgId: 'sis_preview_img_lab',
    nameId: 'sis_file_name_lab',
    japriBtnId: 'sis_btn_japri_lab',
    uploadBtnId: 'sis_btn_upload_lab',
    label: 'Foto Lab'
  },
  ekg: {
    fileId: 'sis_file_ekg',
    formField: 'sis_photo_ekg',
    textId: 'sis_hasil_ekg',
    wrapId: 'sis_preview_wrap_ekg',
    imgId: 'sis_preview_img_ekg',
    nameId: 'sis_file_name_ekg',
    japriBtnId: 'sis_btn_japri_ekg',
    uploadBtnId: 'sis_btn_upload_ekg',
    label: 'Foto EKG'
  },
  radio: {
    fileId: 'sis_file_radio',
    formField: 'sis_photo_radio',
    textId: 'sis_hasil_radio',
    wrapId: 'sis_preview_wrap_radio',
    imgId: 'sis_preview_img_radio',
    nameId: 'sis_file_name_radio',
    japriBtnId: 'sis_btn_japri_radio',
    uploadBtnId: 'sis_btn_upload_radio',
    label: 'Foto Radio'
  }
};

function updateSisruteAttachmentToggleUi(key, hasFile) {
  const cfg = SISRUTE_ATTACHMENTS[key];
  if (!cfg) return;
  const japriBtn = document.getElementById(cfg.japriBtnId);
  const uploadBtn = document.getElementById(cfg.uploadBtnId);
  if (japriBtn) {
    japriBtn.className = hasFile
      ? 'px-2 py-0.5 rounded-md text-[10px] font-bold bg-slate-100 hover:bg-amber-50 text-slate-600 border border-slate-200 transition'
      : 'px-2 py-0.5 rounded-md text-[10px] font-bold bg-amber-100 text-amber-900 border border-amber-300 transition';
  }
  if (uploadBtn) {
    uploadBtn.className = hasFile
      ? 'px-2 py-0.5 rounded-md text-[10px] font-bold bg-emerald-600 text-white border border-emerald-700 transition'
      : 'px-2 py-0.5 rounded-md text-[10px] font-bold bg-sky-50 hover:bg-sky-100 text-sky-800 border border-sky-200 transition';
  }
}

async function previewSisruteAttachment(key, input) {
  const cfg = SISRUTE_ATTACHMENTS[key];
  if (!cfg) return;
  if (!input || !input.files || !input.files[0]) {
    clearSisruteAttachment(key);
    return;
  }
  const file = input.files[0];
  try {
    let previewUrl = null;
    if (typeof window.compressImageFile === 'function') {
      previewUrl = await window.compressImageFile(file, { maxDim: 720, quality: 0.70, maxLength: 350000 });
    } else {
      previewUrl = await new Promise((resolve, reject) => {
        const r = new FileReader();
        r.onload = e => resolve(e.target.result);
        r.onerror = reject;
        r.readAsDataURL(file);
      });
    }
    const imgEl = document.getElementById(cfg.imgId);
    const wrapEl = document.getElementById(cfg.wrapId);
    const nameEl = document.getElementById(cfg.nameId);
    const textEl = document.getElementById(cfg.textId);
    if (imgEl) imgEl.src = previewUrl || '';
    if (nameEl) nameEl.textContent = file.name || `${cfg.label} siap upload`;
    if (wrapEl) wrapEl.classList.remove('hidden');
    if (textEl && (!textEl.value.trim() || textEl.value.trim().toLowerCase() === 'foto japri')) {
      textEl.value = 'Terlampir foto upload';
    }
    updateSisruteAttachmentToggleUi(key, true);
  } catch (err) {
    clearSisruteAttachment(key);
    Swal.fire({
      icon: 'warning',
      title: 'Format Foto Tidak Didukung',
      text: err.message || 'Silakan pilih file foto/gambar (JPG/PNG).',
      confirmButtonColor: '#0284c7'
    });
  }
}

function clearSisruteAttachment(key) {
  const cfg = SISRUTE_ATTACHMENTS[key];
  if (!cfg) return;
  const input = document.getElementById(cfg.fileId);
  const wrap = document.getElementById(cfg.wrapId);
  const img = document.getElementById(cfg.imgId);
  const textEl = document.getElementById(cfg.textId);
  if (input) input.value = '';
  if (img) img.src = '';
  if (wrap) wrap.classList.add('hidden');
  if (textEl && (!textEl.value.trim() || textEl.value.trim().toLowerCase() === 'terlampir foto upload')) {
    textEl.value = 'foto japri';
  }
  updateSisruteAttachmentToggleUi(key, false);
}

function clearAllSisruteAttachments() {
  Object.keys(SISRUTE_ATTACHMENTS).forEach(clearSisruteAttachment);
}

function resetSisruteFormDefaults() {
  const defaults = {
    sis_hasil_lab: 'foto japri',
    sis_hasil_ekg: 'foto japri',
    sis_hasil_radio: 'foto japri'
  };
  Object.entries(defaults).forEach(([id, val]) => {
    const el = document.getElementById(id);
    if (el && !el.value.trim()) el.value = val;
  });
  Object.entries(SISRUTE_ATTACHMENTS).forEach(([key, cfg]) => {
    const input = document.getElementById(cfg.fileId);
    updateSisruteAttachmentToggleUi(key, Boolean(input && input.files && input.files[0]));
  });
  const savedNik = localStorage.getItem('sisrute_nik_petugas') || '';
  const savedPetugas = localStorage.getItem('sisrute_nama_petugas') || localStorage.getItem('reporter_name') || '';
  const nikEl = document.getElementById('sis_nik_petugas');
  const petEl = document.getElementById('sis_nama_petugas');
  if (nikEl && !nikEl.value.trim() && savedNik) nikEl.value = savedNik;
  if (petEl && !petEl.value.trim() && savedPetugas) petEl.value = savedPetugas;
}

function toggleCategorySpecificForm() {
  const isSisrute = isSisruteCategorySelected();
  const stdWrap = document.getElementById('standardDescriptionWrap');
  const descEl = document.getElementById('description');
  const sisSection = document.getElementById('sisruteFormSection');
  const assetContainer = document.getElementById('assetSelectContainer');

  if (stdWrap) stdWrap.classList.toggle('hidden', isSisrute);
  if (descEl) descEl.required = !isSisrute;
  if (sisSection) sisSection.classList.toggle('hidden', !isSisrute);
  if (isSisrute && assetContainer) assetContainer.classList.add('hidden');

  SISRUTE_REQUIRED_FIELDS.forEach(f => {
    const el = document.getElementById(f.id);
    if (el) el.required = isSisrute;
  });

  if (isSisrute) {
    resetSisruteFormDefaults();
  }
}

function formatDateDdMmYyyy(rawDate) {
  const val = String(rawDate || '').trim();
  if (!val) return '-';
  const m = val.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (m) return `${m[3]}-${m[2]}-${m[1]}`;
  return val;
}

function getSisruteFieldVal(id, fallback = '-') {
  const raw = String(document.getElementById(id)?.value || '').trim();
  return raw || fallback;
}

function buildSisrutePayloadText() {
  const lines = [
    `No Rm : ${getSisruteFieldVal('sis_no_rm')}`,
    `Nik : ${getSisruteFieldVal('sis_nik')}`,
    `No Jkn : ${getSisruteFieldVal('sis_no_jkn')}`,
    `Nama pasien : ${getSisruteFieldVal('sis_nama_pasien')}`,
    `Jenis kelamin : ${getSisruteFieldVal('sis_jk')}`,
    `Tempat lahir : ${getSisruteFieldVal('sis_tempat_lahir')}`,
    `Tanggal lahir : ${formatDateDdMmYyyy(document.getElementById('sis_tgl_lahir')?.value)}`,
    `Alamat : ${getSisruteFieldVal('sis_alamat')}`,
    `No kontak pasien : ${getSisruteFieldVal('sis_kontak_pasien')}`,
    `No Rujukan BPJS : ${getSisruteFieldVal('sis_no_rujukan')}`,
    `Transportasi : ${getSisruteFieldVal('sis_transportasi')}`,
    `Diagnosa : ${getSisruteFieldVal('sis_diagnosa')}`,
    `Kode ICD : ${getSisruteFieldVal('sis_kode_icd')}`,
    `Alasan rujuk : ${getSisruteFieldVal('sis_alasan_rujuk')}`,
    `Permintaan layanan : ${getSisruteFieldVal('sis_permintaan_layanan')}`,
    `Faskes tujuan rujukan : ${getSisruteFieldVal('sis_faskes_tujuan')}`,
    `Anamnesis : ${getSisruteFieldVal('sis_anamnesis')}`,
    `Kesadaran : ${getSisruteFieldVal('sis_kesadaran')}`,
    `Gcs : ${getSisruteFieldVal('sis_gcs')}`,
    `Tekanan darah : ${getSisruteFieldVal('sis_td')}`,
    `Frek nadi : ${getSisruteFieldVal('sis_nadi')}`,
    `Suhu : ${getSisruteFieldVal('sis_suhu')}`,
    `Frek napas : ${getSisruteFieldVal('sis_napas')}`,
    `Nyeri : ${getSisruteFieldVal('sis_nyeri')}`,
    `Riwayat alergi : ${getSisruteFieldVal('sis_alergi')}`,
    `Hasil Lab : ${getSisruteFieldVal('sis_hasil_lab', 'foto japri')}`,
    `Hasil ekg : ${getSisruteFieldVal('sis_hasil_ekg', 'foto japri')}`,
    `Hasil radio : ${getSisruteFieldVal('sis_hasil_radio', 'foto japri')}`,
    `Terapi yang sudah diberikan : ${getSisruteFieldVal('sis_terapi')}`,
    `Tindakan yang sudah diberikan : ${getSisruteFieldVal('sis_tindakan')}`,
    `Keterangan lain : ${getSisruteFieldVal('sis_keterangan')}`,
    `Nik petugas : ${getSisruteFieldVal('sis_nik_petugas')}`,
    `Nama petugas : ${getSisruteFieldVal('sis_nama_petugas')}`
  ];
  return lines.join('\n');
}

async function copyTextClipboardSafe(text) {
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch (e) { }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return Boolean(ok);
  } catch (e) {
    return false;
  }
}

async function copySisruteDraft() {
  const txt = buildSisrutePayloadText();
  await copyTextClipboardSafe(txt);
  Swal.fire({
    toast: true,
    position: 'top-end',
    icon: 'success',
    title: 'Format SISRUTE disalin!',
    showConfirmButton: false,
    timer: 2200
  });
}

async function copyLastSisruteSummary(btnEl) {
  if (!lastSubmittedSisruteText) return;
  await copyTextClipboardSafe(lastSubmittedSisruteText);
  if (btnEl) {
    btnEl.textContent = '✓ Data SISRUTE Tersalin!';
    btnEl.classList.add('bg-emerald-600', 'text-white', 'border-emerald-600');
  }
}

function loadSavedIdentity() {
  const savedName = localStorage.getItem('reporter_name');
  const savedPhone = localStorage.getItem('reporter_phone');
  const savedEmail = localStorage.getItem('reporter_email');
  if (savedName) document.getElementById('reporter_name').value = savedName;
  if (savedPhone) document.getElementById('reporter_phone').value = savedPhone;
  if (savedEmail) document.getElementById('reporter_email').value = savedEmail;
}

async function loadCategories() {
  try {
    const res = await fetch('/api/categories');
    if (!res.ok) throw new Error('Gagal memuat kategori');
    categoriesData = await res.json();

    const select = document.getElementById('category_id');
    if (!select) return;

    select.innerHTML = '<option value="">-- Pilih Jenis Masalah / Kategori --</option>';
    (categoriesData || []).forEach(c => {
      const opt = document.createElement('option');
      opt.value = c.id;
      opt.textContent = c.name;
      select.appendChild(opt);
    });
  } catch (err) {
    console.error('Failed to load categories:', err);
  }
}

async function loadRooms() {
  try {
    const res = await fetch('/api/rooms');
    if (!res.ok) throw new Error('Gagal memuat ruangan');
    roomsData = await res.json();

    const select = document.getElementById('room_id');
    if (!select) return;

    const grouped = {};
    (roomsData || []).forEach(r => {
      const b = r.building || 'Lainnya';
      if (!grouped[b]) grouped[b] = [];
      grouped[b].push(r);
    });

    select.innerHTML = '<option value="">-- Pilih Ruangan Anda --</option>';
    for (const [building, rooms] of Object.entries(grouped)) {
      const optgroup = document.createElement('optgroup');
      optgroup.label = `📍 ${building}`;
      rooms.forEach(r => {
        const opt = document.createElement('option');
        opt.value = r.id;
        opt.textContent = `${r.name} (${r.code})`;
        opt.dataset.code = r.code;
        optgroup.appendChild(opt);
      });
      select.appendChild(optgroup);
    }
  } catch (err) {
    console.error('Failed to load rooms:', err);
  }
}

async function loadRoomAssets(roomId, preselectAssetId = null) {
  const select = document.getElementById('asset_id');
  if (!select) return;
  select.innerHTML = '<option value="">-- Tidak Spesifik / Lainnya (Opsional) --</option>';
  if (!roomId) {
    roomAssetsData = [];
    return;
  }
  try {
    const res = await fetch(`/api/assets?roomId=${encodeURIComponent(roomId)}`);
    if (!res.ok) return;
    roomAssetsData = await res.json();
    (roomAssetsData || []).forEach(a => {
      const opt = document.createElement('option');
      opt.value = a.id;
      opt.textContent = `${a.name} (${a.asset_code})${a.brand_model ? ' - ' + a.brand_model : ''}`;
      select.appendChild(opt);
    });
    if (preselectAssetId) {
      select.value = String(preselectAssetId);
    }
  } catch (err) {
    console.warn('Failed loading room assets:', err);
  }
}

async function checkUrlParams() {
  const params = new URLSearchParams(window.location.search);
  const roomCode = params.get('room');
  const roomId = params.get('id');
  const assetId = params.get('asset');

  if (roomId || roomCode) {
    let matched = null;
    if (roomId) {
      matched = roomsData.find(r => r.id == roomId);
    } else if (roomCode) {
      matched = roomsData.find(r => r.code && r.code.toUpperCase() === roomCode.toUpperCase());
    }

    if (matched) {
      const select = document.getElementById('room_id');
      select.value = matched.id;

      const badge = document.getElementById('qrDetectedBadge');
      const roomNameEl = document.getElementById('qrRoomName');
      const extraLoc = [matched.building, matched.floor].filter(Boolean).join(' • ');
      roomNameEl.textContent = extraLoc
        ? `${matched.name} [${matched.code}] — ${extraLoc}`
        : `${matched.name} [${matched.code}]`;
      badge.classList.remove('hidden');

      const selectContainer = document.getElementById('roomSelectContainer');
      if (selectContainer) selectContainer.classList.add('hidden');

      await loadRoomAssets(matched.id, assetId);
    }
  } else if (assetId) {
    try {
      const res = await fetch('/api/assets');
      if (res.ok) {
        const list = await res.json();
        const found = (list || []).find(a => String(a.id) === String(assetId));
        if (found && found.room_id) {
          document.getElementById('room_id').value = found.room_id;
          await loadRoomAssets(found.room_id, found.id);
        }
      }
    } catch (e) {}
  }
}

function resetRoomSelection() {
  const badge = document.getElementById('qrDetectedBadge');
  const select = document.getElementById('room_id');
  const selectContainer = document.getElementById('roomSelectContainer');
  if (badge) badge.classList.add('hidden');
  if (select) select.value = '';
  if (selectContainer) selectContainer.classList.remove('hidden');
}

function clearPhotoSelection() {
  const input = document.getElementById('photoInput');
  const previewImg = document.getElementById('imagePreview');
  const placeholder = document.getElementById('uploadPlaceholder');
  const container = document.getElementById('imagePreviewContainer');
  if (input) input.value = '';
  if (previewImg) previewImg.src = '';
  if (placeholder) placeholder.classList.remove('hidden');
  if (container) container.classList.add('hidden');
}

async function previewImage(input) {
  if (!input || !input.files || !input.files[0]) return;
  const file = input.files[0];

  try {
    let previewUrl = null;
    if (typeof window.compressImageFile === 'function') {
      previewUrl = await window.compressImageFile(file, { maxDim: 960, quality: 0.70, maxLength: 450000 });
    } else {
      previewUrl = await new Promise((resolve, reject) => {
        const r = new FileReader();
        r.onload = e => resolve(e.target.result);
        r.onerror = reject;
        r.readAsDataURL(file);
      });
    }

    if (!previewUrl) throw new Error('Gagal membaca foto');
    document.getElementById('imagePreview').src = previewUrl;
    document.getElementById('uploadPlaceholder').classList.add('hidden');
    document.getElementById('imagePreviewContainer').classList.remove('hidden');
    if (window.lucide) window.lucide.createIcons();
  } catch (err) {
    clearPhotoSelection();
    Swal.fire({
      icon: 'warning',
      title: 'Format Foto Tidak Didukung',
      text: err.message || 'Silakan pilih file foto/gambar lain (JPG/PNG).',
      confirmButtonColor: '#0284c7'
    });
  }
}

function setupForm() {
  const form = document.getElementById('reportForm');
  const btn = document.getElementById('btnSubmit');
  if (!form || !btn) return;

  form.addEventListener('submit', async (e) => {
    e.preventDefault();

    const roomVal = document.getElementById('room_id').value;
    const catVal = document.getElementById('category_id').value;
    const isSisrute = isSisruteCategorySelected();
    let descVal = (document.getElementById('description').value || '').trim();
    let nameVal = (document.getElementById('reporter_name').value || '').trim();
    const phone = (document.getElementById('reporter_phone').value || '').trim();
    const emailVal = (document.getElementById('reporter_email').value || '').trim();

    if (!roomVal) {
      Swal.fire({ icon: 'warning', title: 'Ruangan Belum Dipilih', text: 'Silakan pilih ruangan tempat kendala terjadi.', confirmButtonColor: '#0284c7' });
      return;
    }
    if (!catVal) {
      Swal.fire({ icon: 'warning', title: 'Kategori Belum Dipilih', text: 'Silakan pilih jenis kendala IT.', confirmButtonColor: '#0284c7' });
      return;
    }

    let derivedTitle = '';
    if (isSisrute) {
      for (const f of SISRUTE_REQUIRED_FIELDS) {
        const el = document.getElementById(f.id);
        if (!el || !String(el.value || '').trim()) {
          if (el) el.focus();
          Swal.fire({ icon: 'warning', title: 'Lengkapi Data SISRUTE', text: `Kolom "${f.label}" wajib diisi sebelum mengirim laporan SISRUTE.`, confirmButtonColor: '#0284c7' });
          return;
        }
      }
      descVal = buildSisrutePayloadText();
      lastSubmittedSisruteText = descVal;
      const noRm = getSisruteFieldVal('sis_no_rm', '');
      const namaPasien = getSisruteFieldVal('sis_nama_pasien', '');
      const faskes = getSisruteFieldVal('sis_faskes_tujuan', '');
      const rawTitle = `Rujukan SISRUTE: ${namaPasien} (RM: ${noRm})${faskes ? ' → ' + faskes : ''}`;
      derivedTitle = rawTitle.length > 180 ? rawTitle.substring(0, 177) + '...' : rawTitle;
      const namaPetugas = getSisruteFieldVal('sis_nama_petugas', '');
      const nikPetugas = getSisruteFieldVal('sis_nik_petugas', '');
      if (!nameVal && namaPetugas) {
        nameVal = namaPetugas;
        const repEl = document.getElementById('reporter_name');
        if (repEl) repEl.value = namaPetugas;
      }
      if (nikPetugas && nikPetugas !== '-') localStorage.setItem('sisrute_nik_petugas', nikPetugas);
      if (namaPetugas && namaPetugas !== '-') localStorage.setItem('sisrute_nama_petugas', namaPetugas);
    } else {
      lastSubmittedSisruteText = '';
      if (!descVal) {
        Swal.fire({ icon: 'warning', title: 'Rincian Kendala Kosong', text: 'Tuliskan keluhan/kerusakan secara singkat dan jelas.', confirmButtonColor: '#0284c7' });
        return;
      }
      derivedTitle = descVal.length > 75 ? descVal.substring(0, 75) + '...' : descVal;
    }

    if (phone.length < 9) {
      Swal.fire({
        icon: 'warning',
        title: 'Nomor WhatsApp Tidak Valid',
        text: 'Mohon masukkan nomor WhatsApp yang aktif untuk menerima update tiket.',
        confirmButtonColor: '#0284c7'
      });
      return;
    }

    const selectedPriority = (form.querySelector('input[name="priority"]:checked')?.value || 'medium').trim();

    const formData = new FormData(form);
    formData.set('room_id', roomVal);
    formData.set('category_id', catVal);
    formData.set('priority', selectedPriority);
    formData.set('title', derivedTitle);
    formData.set('description', descVal);
    formData.set('reporter_name', nameVal);
    formData.set('reporter_phone', phone);
    const assetVal = (document.getElementById('asset_id')?.value || '').trim();
    if (assetVal) formData.set('asset_id', assetVal);
    if (emailVal) formData.set('reporter_email', emailVal);
    if (isSisrute) {
      Object.values(SISRUTE_ATTACHMENTS).forEach(cfg => {
        const fInput = document.getElementById(cfg.fileId);
        if (fInput && fInput.files && fInput.files[0]) {
          formData.set(cfg.formField, fInput.files[0]);
        }
      });
    }

    btn.disabled = true;
    btn.innerHTML = `<span class="inline-block animate-spin mr-2">🔄</span> Mengirim Laporan...`;

    try {
      const res = await fetch('/api/tickets', {
        method: 'POST',
        body: formData
      });
      const data = await res.json();
      if (!res.ok || !data || !data.ticket) {
        throw new Error((data && data.error) || 'Gagal menyimpan laporan ke server');
      }

      const ticket = data.ticket;
      const esc = typeof window.escapeHtml === 'function' ? window.escapeHtml : (v => String(v || ''));

      localStorage.setItem('reporter_name', nameVal);
      localStorage.setItem('reporter_phone', phone);
      if (emailVal) localStorage.setItem('reporter_email', emailVal);

      Swal.fire({
        icon: 'success',
        title: 'Laporan Berhasil Terkirim!',
        html: `
          <div class="text-left bg-slate-50 p-4 rounded-xl border border-slate-200 mt-2 space-y-2 text-sm">
            <div class="flex justify-between items-center pb-2 border-b">
              <span class="text-xs text-slate-500 font-semibold uppercase">Nomor Tiket:</span>
              <span class="font-bold text-sky-700 text-base font-mono">${esc(ticket.ticket_no)}</span>
            </div>
            <div>
              <span class="text-xs text-slate-500">Ruangan:</span>
              <p class="font-semibold text-slate-800">${esc(ticket.room_name)}</p>
            </div>
            <div>
              <span class="text-xs text-slate-500">Keluhan:</span>
              <p class="text-slate-700">${esc(ticket.title)}</p>
            </div>
            ${isSisrute && lastSubmittedSisruteText ? `<div class="pt-1"><button type="button" onclick="copyLastSisruteSummary(this)" class="w-full py-2 px-3 bg-teal-50 hover:bg-teal-100 text-teal-800 border border-teal-300 rounded-xl text-xs font-bold transition">📋 Salin Format Lengkap SISRUTE</button></div>` : ''}
          </div>
          <p class="text-xs text-slate-500 mt-4 leading-relaxed">
            Laporan Anda sudah tercatat di sistem helpdesk &amp; Supabase. Simpan atau catat nomor tiket untuk melacak progres penanganan.
          </p>
        `,
        confirmButtonText: 'Lacak Progres Tiket',
        showCancelButton: true,
        cancelButtonText: 'Buat Laporan Baru',
        confirmButtonColor: '#0284c7',
        cancelButtonColor: '#64748b'
      }).then((result) => {
        if (result.isConfirmed) {
          window.location.href = `/track.html?ticket=${encodeURIComponent(ticket.ticket_no)}`;
        } else {
          form.reset();
          clearPhotoSelection();
          clearAllSisruteAttachments();
          resetRoomSelection();
          checkUrlParams();
          loadSavedIdentity();
          resetSisruteFormDefaults();
          toggleCategorySpecificForm();
        }
      });
    } catch (err) {
      Swal.fire({
        icon: 'error',
        title: 'Terjadi Kesalahan',
        text: err.message,
        confirmButtonColor: '#0284c7'
      });
    } finally {
      btn.disabled = false;
      btn.innerHTML = `
        <svg xmlns="http://www.w3.org/2000/svg" class="w-4 h-4 mr-2" fill="none" viewBox="0 0 24 24" stroke="currentColor">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 19l9 2-9-18-9 18 9-2zm0 0v-8" />
        </svg>
        <span>KIRIM LAPORAN SEKARANG</span>
      `;
    }
  });
}
