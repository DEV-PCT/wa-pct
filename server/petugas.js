// Penanda chat yang perlu ditangani petugas (bukti bayar, janji AI, minta admin, AI gagal).
// Tanda hilang sendiri begitu petugas membalas lewat CRM (lihat waiting() di funnel.js).
import { q } from './db.js';
import { sendTelegram } from './telegram.js';

// Ditambahkan ke prompt AI: AI menandai sendiri balasan yang butuh tindak lanjut petugas.
export const ATURAN_TANDA = '\n\nTANDA UNTUK PETUGAS (tidak terlihat pelanggan): kalau balasanmu membuat petugas HARUS melakukan sesuatu, tambahkan baris terakhir persis seperti ini: [[PETUGAS: alasan singkat]]. '
  + 'Pakai HANYA kalau: kamu menjanjikan petugas akan mengecek, mengabari, atau menjawab hal yang faktanya tidak ada (misalnya jadwal kelas atau promo yang belum pasti); pelanggan bilang sudah bayar; pelanggan mengalami kendala daftar atau bayar; pelanggan mengeluh; atau perusahaan/instansi meminta pelatihan. '
  + 'JANGAN dipakai kalau kamu hanya menjelaskan langkah daftar atau cara bayar, menyapa, bertanya balik, atau pertanyaannya sudah terjawab. Alasan maksimal 8 kata, tanpa nama atau nomor.';

// Pisahkan tanda dari teks. Tanda yang terpotong (tanpa kurung tutup) ikut dibuang supaya tidak pernah terkirim.
// Pengaman kalau AI lupa memberi tanda: pelanggan bilang sudah bayar, atau balasan menjanjikan jawaban petugas.
const SUDAH_BAYAR = /\b(sudah|udah|dah|sdh|udh|barusan|baru saja|telah)\b[^.?!\n]{0,15}\b(bayar|dibayar|membayar|transfer|ditransfer|tf)\b/i;
const JANJI = /petugas(?: kami)?(?: yang| akan| nanti| bisa| di chat ini)*\s*(?:\S+\s+){0,2}(?:mengabari|kabari|kabarin|menjawab|jawab|tindak ?lanjut\w*|menindaklanjuti|cek apakah|mengecek apakah)(?! langkah)|(?:dijawab|dibantu jawab|dikabari|dikabarin|dicek|dicekkan|ditindaklanjuti)\s+(?:\S+\s+){0,2}petugas/i;
export function pisahTanda(reply, pesan = '') {
  let alasan = null;
  const teks = String(reply || '').replace(/\*?\[{1,2}\s*PETUGAS\b\s*:?\s*([^\]\n]*)(?:\]{1,2}|$|(?=\n))\*?/gi, (_, a) => { alasan ||= a.trim().slice(0, 100) || 'perlu dicek'; return ''; })
    .replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n').trim();
  if (!alasan && SUDAH_BAYAR.test(pesan)) alasan = 'Bilang sudah bayar';
  if (!alasan && JANJI.test(teks)) alasan = 'AI menjanjikan jawaban petugas';
  return { teks, alasan };
}

// Balasan untuk pesan yang tidak bisa dibaca AI. null = tidak perlu dibalas (stiker, reaksi, dll).
export function balasanMedia(type) {
  if (type === 'image' || type === 'document') return { alasan: 'Kirim gambar/berkas (mungkin bukti bayar)',
    teks: 'Terima kasih, kirimannya sudah kami terima 🙏 Petugas kami akan memeriksanya dan membalas di chat ini.\n\nKalau ini bukti pembayaran, mohon tuliskan juga nama lengkap dan program yang didaftar ya.' };
  if (type === 'audio' || type === 'video') return { alasan: 'Kirim pesan suara/video',
    teks: 'Terima kasih, pesannya sudah kami terima 🙏 Petugas kami akan mengeceknya dan membalas di chat ini.\n\nSupaya lebih cepat, boleh juga dituliskan pertanyaannya ya.' };
  return null;
}

// Beberapa gambar sekaligus cukup dibalas sekali.
const ackTerakhir = new Map();
export function bolehAck(waId, kini = Date.now()) {
  if (kini - (ackTerakhir.get(waId) || 0) < 10 * 60e3) return false;
  if (ackTerakhir.size > 5000) ackTerakhir.clear();
  ackTerakhir.set(waId, kini);
  return true;
}

export const initPetugas = () => q('ALTER TABLE contacts ADD COLUMN IF NOT EXISTS butuh_sejak bigint');

// Simpan tanda + kabari Telegram. Kalau tanda lama belum ditangani, waktunya tidak diundur.
export async function tandaiPetugas(waId, nama, alasan) {
  await q(`UPDATE contacts c SET butuh_sejak = $2 WHERE wa_id = $1 AND (c.butuh_sejak IS NULL OR EXISTS (
      SELECT 1 FROM messages m WHERE m.wa_id = c.wa_id AND m.direction = 'out' AND m.created_at >= c.butuh_sejak AND COALESCE(m.sent_by, '') NOT IN ('AI', 'Auto')))`, [waId, Date.now()])
    .catch((e) => console.error('tanda petugas gagal', e.message));
  await sendTelegram(`🔴 PERLU PETUGAS\n${nama || waId} (${waId})\nAlasan: ${alasan}\n\nBalas lewat https://crm.palcomtech.ac.id`);
}
