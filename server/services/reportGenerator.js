const fs = require('fs');
const path = require('path');
const ExcelJS = require('exceljs');
const { query } = require('../config/db');

function escapeReportHtml(value) {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatReportDateTime(iso) {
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

function formatReportDuration(ticket) {
  if (!ticket) return '-';
  const startAt = ticket.assigned_at || ticket.actual_response_time || ticket.created_at;
  const endAt = ticket.resolved_at || ticket.actual_resolve_time || ticket.closed_at;
  if (!endAt) {
    return (ticket.status === 'resolved' || ticket.status === 'closed') ? 'Selesai' : 'Dalam Proses';
  }
  const s = new Date(startAt).getTime();
  const e = new Date(endAt).getTime();
  const fallbackStart = new Date(ticket.created_at).getTime();
  const useS = (!Number.isNaN(s) && !Number.isNaN(e) && e >= s) ? s : fallbackStart;
  if (Number.isNaN(useS) || Number.isNaN(e) || e < useS) return '-';
  const diffSec = Math.floor((e - useS) / 1000);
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

function resolveDocImageBuffer(photoUrl) {
  if (!photoUrl || typeof photoUrl !== 'string') return null;
  const dataMatch = photoUrl.match(/^data:image\/(png|jpe?g);base64,([A-Za-z0-9+/=]+)$/i);
  if (dataMatch) {
    const ext = dataMatch[1].toLowerCase() === 'png' ? 'png' : 'jpeg';
    return { buffer: Buffer.from(dataMatch[2], 'base64'), extension: ext };
  }
  if (photoUrl.startsWith('/uploads/')) {
    const absPath = path.join(__dirname, '..', photoUrl.replace(/^\/+/, ''));
    if (fs.existsSync(absPath)) {
      const extName = path.extname(absPath).toLowerCase();
      if (extName === '.png' || extName === '.jpg' || extName === '.jpeg') {
        return {
          buffer: fs.readFileSync(absPath),
          extension: extName === '.png' ? 'png' : 'jpeg'
        };
      }
    }
  }
  return null;
}

async function getSettingsConfig() {
  const rows = await query.all('SELECT key, value FROM system_settings');
  const config = {};
  (rows || []).forEach((s) => { config[s.key] = s.value; });
  return config;
}

function resolveSigners(config = {}) {
  const directorName = (config.director_name || '').trim() || 'dr. Surahman, Sp.PD';
  const directorNip = config.director_nip !== undefined ? String(config.director_nip).trim() : 'NIP. 19780512 200604 1 008';
  const headName = (config.head_simrs_name || '').trim() || 'Fahmi Mansur, S.Kom';
  const headNip = config.head_simrs_nip !== undefined ? String(config.head_simrs_nip).trim() : 'NIP. 19850914 201001 1 012';
  return { directorName, directorNip, headName, headNip };
}

function isSisruteReportTicket(t) {
  if (!t) return false;
  const cat = String(t.category_name || '').toLowerCase();
  const title = String(t.title || '').toLowerCase();
  const desc = String(t.description || '');
  return cat.includes('sisrute')
    || title.includes('rujukan sisrute:')
    || (/^\s*No Rm\s*:/im.test(desc) && /Diagnosa\s*:/im.test(desc));
}

function extractSisruteFieldsMap(rawDesc) {
  const map = {};
  const lines = String(rawDesc || '').split(/\r?\n/);
  let currentKey = '';
  for (const ln of lines) {
    if (/^\s*Lampiran Foto Penunjang\s*:/i.test(ln)) break;
    const m = ln.match(/^\s*([A-Za-z0-9 ()\/._-]{2,48}?)\s*:\s*(.*)$/);
    if (m && !/^(https?|ftp)$/i.test(m[1].trim())) {
      currentKey = m[1].trim().toLowerCase();
      map[currentKey] = String(m[2] ?? '').trim();
    } else if (currentKey && ln.trim()) {
      map[currentKey] = map[currentKey] ? `${map[currentKey]}\n${ln.trim()}` : ln.trim();
    }
  }
  return map;
}

class ReportGenerator {
  /**
   * Generate complete Excel file (.xlsx) with multiple analytical sheets
   */
  static async generateExcel(filter = {}) {
    const config = await getSettingsConfig();
    const signers = resolveSigners(config);
    const reportType = filter.reportType === 'sisrute' ? 'sisrute' : (filter.reportType === 'all' ? 'all' : 'kendala');
    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'SIM-ETIKET RSUD LABUHA';
    workbook.created = new Date();

    // 1. Fetch tickets with filters
    let sql = `
      SELECT t.*, u.name as tech_name
      FROM tickets t
      LEFT JOIN users u ON t.assigned_to = u.id
      WHERE 1=1
    `;
    const params = [];

    if (filter.startDate) {
      sql += ' AND t.created_at >= ?';
      params.push(filter.startDate + ' 00:00:00');
    }
    if (filter.endDate) {
      sql += ' AND t.created_at <= ?';
      params.push(filter.endDate + ' 23:59:59');
    }
    if (filter.roomId) {
      sql += ' AND t.room_id = ?';
      params.push(filter.roomId);
    }
    if (filter.status) {
      sql += ' AND t.status = ?';
      params.push(filter.status);
    }
    sql += ' ORDER BY t.created_at DESC';

    const rawTickets = await query.all(sql, params);
    const tickets = reportType === 'all'
      ? rawTickets
      : rawTickets.filter(t => (reportType === 'sisrute' ? isSisruteReportTicket(t) : !isSisruteReportTicket(t)));

    // SHEET 1: Data Rekapitulasi (SISRUTE atau Kendala IT)
    const sheet1 = workbook.addWorksheet(reportType === 'sisrute' ? 'Rekap Rujukan SISRUTE' : 'Rekap Kendala IT', {
      views: [{ showGridLines: true }]
    });

    if (reportType === 'sisrute') {
      sheet1.columns = [
        { header: 'No', key: 'no', width: 6 },
        { header: 'Nomor Tiket', key: 'ticket_no', width: 18 },
        { header: 'Tanggal & Jam Lapor', key: 'date', width: 20 },
        { header: 'Tanggal & Jam Selesai', key: 'resolved_date', width: 20 },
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
      sheet1.columns = [
        { header: 'No', key: 'no', width: 6 },
        { header: 'No Tiket', key: 'ticket_no', width: 18 },
        { header: 'Tanggal & Jam Lapor', key: 'date', width: 20 },
        { header: 'Tanggal & Jam Selesai', key: 'resolved_date', width: 20 },
        { header: 'Lama Pengerjaan', key: 'duration', width: 18 },
        { header: 'Ruangan / Unit', key: 'room_name', width: 26 },
        { header: 'Kategori Kendala', key: 'category_name', width: 24 },
        { header: 'Prioritas', key: 'priority', width: 12 },
        { header: 'Pelapor', key: 'reporter_name', width: 20 },
        { header: 'Kontak WA', key: 'reporter_phone', width: 16 },
        { header: 'Status', key: 'status', width: 14 },
        { header: 'Teknisi IT', key: 'assigned_to_name', width: 22 },
        { header: 'Keluhan', key: 'title', width: 32 },
        { header: 'Tindak Lanjut', key: 'resolution_notes', width: 32 },
        { header: 'Usulan Perbaikan', key: 'improvement_suggestion', width: 30 },
        { header: 'Dokumentasi', key: 'documentation', width: 16 }
      ];
    }

    sheet1.getRow(1).height = 28;
    sheet1.getRow(1).eachCell((cell) => {
      cell.fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: reportType === 'sisrute' ? 'FF0F766E' : 'FF0284C7' }
      };
      cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 11 };
      cell.alignment = { vertical: 'middle', horizontal: 'center' };
      cell.border = {
        top: { style: 'thin' },
        left: { style: 'thin' },
        bottom: { style: 'medium' },
        right: { style: 'thin' }
      };
    });

    const docColIndex = reportType === 'sisrute' ? 26 : 15;
    tickets.forEach((t, idx) => {
      const docUrl = t.proof_photo_url || t.photo_url || '';
      const imgData = resolveDocImageBuffer(docUrl);
      const docLabel = t.proof_photo_url && t.photo_url
        ? 'Bukti & Lampiran'
        : (t.proof_photo_url ? 'Foto Bukti Selesai' : (t.photo_url ? 'Lampiran Foto' : '-'));

      let rowObj;
      if (reportType === 'sisrute') {
        const f = extractSisruteFieldsMap(t.description);
        const ttl = [f['tempat lahir'], f['tanggal lahir']].filter(v => v && v !== '-').join(', ') || '-';
        rowObj = {
          no: idx + 1,
          ticket_no: t.ticket_no,
          date: formatReportDateTime(t.created_at),
          resolved_date: formatReportDateTime(t.resolved_at || t.actual_resolve_time || t.closed_at),
          duration: formatReportDuration(t),
          room_name: t.room_name,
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
          assigned_to_name: t.assigned_to_name || 'Belum Ditugaskan',
          status: (t.status || '').toUpperCase(),
          resolution_notes: t.resolution_notes || t.pending_reason || '-',
          documentation: imgData ? '' : docLabel
        };
      } else {
        rowObj = {
          no: idx + 1,
          ticket_no: t.ticket_no,
          date: formatReportDateTime(t.created_at),
          resolved_date: formatReportDateTime(t.resolved_at || t.actual_resolve_time || t.closed_at),
          duration: formatReportDuration(t),
          room_name: t.room_name,
          category_name: t.category_name,
          priority: (t.priority || '').toUpperCase(),
          reporter_name: t.reporter_name,
          reporter_phone: t.reporter_phone,
          status: (t.status || '').toUpperCase(),
          assigned_to_name: t.assigned_to_name || 'Belum Ditugaskan',
          title: t.description || t.title || '-',
          resolution_notes: t.resolution_notes || t.pending_reason || '-',
          improvement_suggestion: t.improvement_suggestion || '-',
          documentation: imgData ? '' : docLabel
        };
      }

      const row = sheet1.addRow(rowObj);

      if (imgData) {
        try {
          const imgId = workbook.addImage({ buffer: imgData.buffer, extension: imgData.extension });
          row.height = 48;
          sheet1.addImage(imgId, {
            tl: { col: docColIndex + 0.12, row: row.number - 1 + 0.08 },
            ext: { width: 68, height: 48 },
            editAs: 'oneCell'
          });
        } catch (imgErr) {
          row.getCell('documentation').value = docLabel;
        }
      }

      row.eachCell((cell) => {
        cell.alignment = { vertical: 'middle', wrapText: true };
        cell.border = {
          top: { style: 'thin', color: { argb: 'FFE2E8F0' } },
          left: { style: 'thin', color: { argb: 'FFE2E8F0' } },
          bottom: { style: 'thin', color: { argb: 'FFE2E8F0' } },
          right: { style: 'thin', color: { argb: 'FFE2E8F0' } }
        };
      });
    });

    // SHEET 2: Kinerja Teknisi
    const sheet2 = workbook.addWorksheet('Kinerja Teknisi', {
      views: [{ showGridLines: true }]
    });

    sheet2.columns = [
      { header: 'No', key: 'no', width: 6 },
      { header: 'Nama Teknisi', key: 'name', width: 30 },
      { header: 'Bidang Keahlian', key: 'specialization', width: 28 },
      { header: 'Total Tiket Ditangani', key: 'total_assigned', width: 22 },
      { header: 'Tiket Selesai (Resolved)', key: 'total_resolved', width: 24 },
      { header: 'Tingkat Penyelesaian (%)', key: 'completion_rate', width: 24 },
      { header: 'Rata-rata Rating Kepuasan', key: 'avg_rating', width: 25 }
    ];

    sheet2.getRow(1).height = 28;
    sheet2.getRow(1).eachCell((cell) => {
      cell.fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: 'FF0D9488' } // Teal
      };
      cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 11 };
      cell.alignment = { vertical: 'middle', horizontal: 'center' };
    });

    const techStats = await query.all(`
      SELECT 
        u.id, u.name, u.specialization,
        COUNT(t.id) as total_assigned,
        SUM(CASE WHEN t.status IN ('resolved', 'closed') THEN 1 ELSE 0 END) as total_resolved,
        AVG(t.satisfaction_rating) as avg_rating
      FROM users u
      LEFT JOIN tickets t ON u.id = t.assigned_to
      WHERE u.role = 'teknisi'
      GROUP BY u.id
      ORDER BY total_resolved DESC
    `);

    techStats.forEach((ts, idx) => {
      const total = ts.total_assigned || 0;
      const resolved = ts.total_resolved || 0;
      const rate = total > 0 ? Math.round((resolved / total) * 100) : 0;
      const avgR = ts.avg_rating ? parseFloat(ts.avg_rating).toFixed(1) + ' / 5.0' : '-';

      sheet2.addRow({
        no: idx + 1,
        name: ts.name,
        specialization: ts.specialization || 'Umum',
        total_assigned: total,
        total_resolved: resolved,
        completion_rate: `${rate}%`,
        avg_rating: avgR
      });
    });

    const todayStr = new Date().toLocaleDateString('id-ID', {
      day: 'numeric',
      month: 'long',
      year: 'numeric'
    });
    sheet1.addRow([]);
    const sigTitleRow = sheet1.addRow([]);
    sigTitleRow.getCell(3).value = 'Mengetahui, Direktur RSUD Labuha';
    sigTitleRow.getCell(12).value = `Labuha, ${todayStr} • Kepala Instalasi SIMRS & IT`;
    sigTitleRow.getCell(3).font = { bold: true };
    sigTitleRow.getCell(12).font = { bold: true };
    sheet1.addRow([]);
    sheet1.addRow([]);
    const sigNameRow = sheet1.addRow([]);
    sigNameRow.getCell(3).value = signers.directorName;
    sigNameRow.getCell(12).value = signers.headName;
    sigNameRow.getCell(3).font = { bold: true, underline: true };
    sigNameRow.getCell(12).font = { bold: true, underline: true };
    const sigNipRow = sheet1.addRow([]);
    sigNipRow.getCell(3).value = signers.directorNip;
    sigNipRow.getCell(12).value = signers.headNip;

    return workbook;
  }

  /**
   * Generate Official HTML Ready for Print / PDF Export
   */
  static async generatePrintableHtml(filter = {}) {
    const config = await getSettingsConfig();
    const signers = resolveSigners(config);
    const reportType = filter.reportType === 'sisrute' ? 'sisrute' : (filter.reportType === 'all' ? 'all' : 'kendala');

    let sql = `
      SELECT t.*, u.name as tech_name
      FROM tickets t
      LEFT JOIN users u ON t.assigned_to = u.id
      WHERE 1=1
    `;
    const params = [];

    if (filter.startDate) {
      sql += ' AND t.created_at >= ?';
      params.push(filter.startDate + ' 00:00:00');
    }
    if (filter.endDate) {
      sql += ' AND t.created_at <= ?';
      params.push(filter.endDate + ' 23:59:59');
    }
    if (filter.status) {
      sql += ' AND t.status = ?';
      params.push(filter.status);
    }
    sql += ' ORDER BY t.created_at DESC';

    const rawTickets = await query.all(sql, params);
    const tickets = reportType === 'all'
      ? rawTickets
      : rawTickets.filter(t => (reportType === 'sisrute' ? isSisruteReportTicket(t) : !isSisruteReportTicket(t)));

    // Summary statistics
    const totalCount = tickets.length;
    const resolvedCount = tickets.filter(t => t.status === 'resolved' || t.status === 'closed').length;
    const inProgressCount = tickets.filter(t => t.status === 'in_progress').length;
    const openCount = tickets.filter(t => t.status === 'open' || t.status === 'assigned').length;

    const rowsHtml = tickets.map((t, idx) => {
      const docUrl = t.proof_photo_url || t.photo_url || '';
      const docLabel = t.proof_photo_url ? 'Bukti Selesai' : (t.photo_url ? 'Lampiran Foto' : '');
      const docCell = docUrl
        ? `<div style="text-align:center;"><img src="${escapeReportHtml(docUrl)}" alt="${escapeReportHtml(docLabel)}" style="width:46px;height:46px;object-fit:cover;border-radius:4px;border:1px solid #cbd5e1;display:block;margin:0 auto 2px;"><span style="font-size:6.5pt;color:#475569;">${escapeReportHtml(docLabel)}</span></div>`
        : '<span style="color:#94a3b8;">-</span>';
      const actionText = escapeReportHtml(t.resolution_notes || t.pending_reason || '-');

      if (reportType === 'sisrute') {
        const f = extractSisruteFieldsMap(t.description);
        const diagnosaLine = [f['diagnosa'], (f['kode icd'] && f['kode icd'] !== '-') ? `(${f['kode icd']})` : ''].filter(Boolean).join(' ');
        const pengirimLine = [f['nama petugas'] || t.reporter_name || '-', (f['nik petugas'] && f['nik petugas'] !== '-') ? `NIK: ${f['nik petugas']}` : ''].filter(Boolean).join('<br>');
        return `
        <tr>
          <td style="text-align: center;">${idx + 1}</td>
          <td style="font-weight: bold; white-space: nowrap;">${escapeReportHtml(t.ticket_no)}</td>
          <td style="white-space: nowrap; text-align: center; font-size: 7.5pt;">${formatReportDateTime(t.created_at)}</td>
          <td><strong>${escapeReportHtml(t.room_name)}</strong></td>
          <td style="text-align:center; font-weight:bold;">${escapeReportHtml(f['no rm'] || '-')}</td>
          <td><strong>${escapeReportHtml(f['nama pasien'] || t.title || '-')}</strong><br><small style="color:#475569;">JKN: ${escapeReportHtml(f['no jkn'] || '-')}</small></td>
          <td style="font-size: 7.5pt;"><strong>${escapeReportHtml(diagnosaLine || '-')}</strong><br><small style="color:#64748b;">${escapeReportHtml(f['alasan rujuk'] || '-')}</small></td>
          <td style="font-size: 7.5pt;"><strong>${escapeReportHtml(f['faskes tujuan rujukan'] || '-')}</strong><br><small style="color:#0369a1;">${escapeReportHtml(f['permintaan layanan'] || '-')}</small></td>
          <td style="font-size: 7.5pt;">${pengirimLine}</td>
          <td style="font-size: 7.5pt;">${t.assigned_to_name ? escapeReportHtml(t.assigned_to_name) : '<em style="color:#94a3b8;">-</em>'}<br><small style="color:#475569;">${actionText}</small></td>
          <td style="text-align: center;">${docCell}</td>
          <td style="text-align: center;"><span class="status-badge ${escapeReportHtml(t.status)}">${escapeReportHtml(String(t.status || '').toUpperCase())}</span></td>
        </tr>`;
      }

      const suggestionText = escapeReportHtml(t.improvement_suggestion || '-');

      return `
      <tr>
        <td style="text-align: center;">${idx + 1}</td>
        <td style="font-weight: bold; white-space: nowrap;">${escapeReportHtml(t.ticket_no)}</td>
        <td style="white-space: nowrap; text-align: center; font-size: 7.5pt;">${formatReportDateTime(t.created_at)}</td>
        <td><strong>${escapeReportHtml(t.room_name)}</strong></td>
        <td>${escapeReportHtml(t.reporter_name)}</td>
        <td><strong>${escapeReportHtml(t.title)}</strong><br><small style="color:#0369a1;">${escapeReportHtml(t.category_name)}</small><br><small style="color:#64748b;">${escapeReportHtml((t.description || '').substring(0, 70))}</small></td>
        <td>${t.assigned_to_name ? escapeReportHtml(t.assigned_to_name) : '<em style="color:#94a3b8;">Belum Ditugaskan</em>'}</td>
        <td style="text-align: center; white-space: nowrap; font-size: 7.5pt; font-weight: bold;">${escapeReportHtml(formatReportDuration(t))}</td>
        <td style="font-size: 7.5pt;">${actionText}</td>
        <td style="font-size: 7.5pt;">${suggestionText}</td>
        <td style="text-align: center;">${docCell}</td>
        <td style="text-align: center;">
          <span class="status-badge ${escapeReportHtml(t.status)}">${escapeReportHtml(String(t.status || '').toUpperCase())}</span>
        </td>
      </tr>
    `;
    }).join('');

    const todayStr = new Date().toLocaleDateString('id-ID', {
      day: 'numeric',
      month: 'long',
      year: 'numeric'
    });

    return `
      <!DOCTYPE html>
      <html lang="id">
      <head>
        <meta charset="utf-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no">
        <title>Laporan Rekapitulasi E-Tiket IT RSUD Labuha</title>
        <style>
          @page { size: A4 landscape; margin: 12mm; }
          * { box-sizing: border-box; }
          body { font-family: 'Times New Roman', Times, serif; font-size: 11pt; color: #111; margin: 0; padding: 12px; background: #fff; }
          
          /* Top bar with back button & print */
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
          <p>${config.rsud_address || 'Jl. Trans Halmahera, Labuha, Kab. Halmahera Selatan, Maluku Utara'} | Telp: ${config.rsud_phone || '(0927) 21118'}</p>
        </div>

        <div class="report-title">
          <h3>${reportType === 'sisrute' ? 'LAPORAN REKAPITULASI RUJUKAN PASIEN SISRUTE' : 'LAPORAN REKAPITULASI PELAYANAN KENDALA HELPDESK IT &amp; SIMRS'}</h3>
          <p>Periode: ${filter.startDate || 'Semua Data'} s/d ${filter.endDate || todayStr}</p>
        </div>

        <div class="kpi-container">
          <div class="kpi-card">
            <div class="kpi-num">${totalCount}</div>
            <div class="kpi-label">${reportType === 'sisrute' ? 'Total Rujukan SISRUTE' : 'Total Tiket Kendala'}</div>
          </div>
          <div class="kpi-card">
            <div class="kpi-num" style="color: #166534;">${resolvedCount}</div>
            <div class="kpi-label">Tiket Berhasil Diselesaikan</div>
          </div>
          <div class="kpi-card">
            <div class="kpi-num" style="color: #2563eb;">${inProgressCount}</div>
            <div class="kpi-label">Sedang Dalam Pengerjaan</div>
          </div>
          <div class="kpi-card">
            <div class="kpi-num" style="color: #dc2626;">${openCount}</div>
            <div class="kpi-label">Tiket Menunggu Tindakan</div>
          </div>
        </div>

        <div class="table-responsive-wrapper">
          <table>
            <thead>
              ${reportType === 'sisrute' ? `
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
            <p style="text-decoration: underline; font-weight: bold; margin-bottom: 2px;">${escapeReportHtml(signers.directorName)}</p>
            <p style="margin: 0; font-size: 10pt;">${escapeReportHtml(signers.directorNip)}</p>
          </div>

          <div class="sig-column">
            <p>Labuha, ${todayStr}<br><strong>Kepala Instalasi SIMRS & IT</strong></p>
            <div class="sig-space"></div>
            <p style="text-decoration: underline; font-weight: bold; margin-bottom: 2px;">${escapeReportHtml(signers.headName)}</p>
            <p style="margin: 0; font-size: 10pt;">${escapeReportHtml(signers.headNip)}</p>
          </div>
        </div>
      </body>
      </html>
    `;
  }
}

module.exports = ReportGenerator;

