// Nomor WA yang ditautkan lewat scan QR (WhatsApp Web, library Baileys — TIDAK resmi dari Meta).
// HANYA BACA: modul ini tidak punya fungsi kirim, dan socket-nya tidak diekspor.
// Tidak menandai chat "dibaca" dan tidak menampilkan status online.
import { mkdir, writeFile, rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { listChannels, setChannelNumber } from './db.js';
import { storeMedia } from './store.js';
import { EXT } from './wa.js';

// Sesi = kunci akses ke akun WA. Disimpan di disk server, jangan pernah di-commit / dibagikan.
const DIR = process.env.WA_SESSION_DIR || fileURLToPath(new URL('../wa-session/', import.meta.url));
const MAX_MEDIA = 25 * 1024 * 1024; // lebih besar dari ini tidak diunduh (jaga RAM server kecil)
const sessions = new Map(); // channelId -> { status, qr, error, sock, close, timer, tries }
let onMessage = async () => {};

const dbFile = (id) => `${DIR}/ch-${Number(id)}.db`;
const wipe = (id) => Promise.all(['', '-wal', '-shm', '-journal'].map((x) => rm(dbFile(id) + x, { force: true })));
const noop = () => {};
const logger = { level: 'silent', trace: noop, debug: noop, info: noop, warn: noop, child: () => logger,
  error: (o, m) => console.error('WA QR:', m || (typeof o === 'string' ? o : o?.err?.message || o?.error?.message || 'error')) };

// Pesan Baileys -> {type, body, media}. null = bukan isi chat (reaksi, hapus pesan, sinkron, dll).
export function parseContent(b, message) {
  const c = b.normalizeMessageContent(message);
  const key = c && b.getContentType(c);
  if (!key) return null;
  const v = c[key];
  if (key === 'conversation') return v ? { type: 'text', body: v } : null;
  if (key === 'extendedTextMessage') return { type: 'text', body: v.text || '' };
  const media = { imageMessage: 'image', videoMessage: 'video', ptvMessage: 'video', audioMessage: 'audio', documentMessage: 'document', stickerMessage: 'sticker' }[key];
  if (media) return { type: media, body: v.caption || v.fileName || `[${media}]`, media: { mime: (v.mimetype || '').split(';')[0], size: Number(v.fileLength || 0) } };
  if (key === 'locationMessage' || key === 'liveLocationMessage') return { type: 'location', body: `📍 ${v.name || ''} https://maps.google.com/?q=${v.degreesLatitude},${v.degreesLongitude}`.replace('  ', ' ') };
  if (key === 'contactMessage') return { type: 'contacts', body: `👤 ${v.displayName || 'Kontak'}` };
  const pilihan = { buttonsResponseMessage: v?.selectedDisplayText, templateButtonReplyMessage: v?.selectedDisplayText, listResponseMessage: v?.title }[key];
  if (pilihan) return { type: 'text', body: pilihan };
  if (/^(protocol|reaction|encReaction|senderKeyDistribution|pollUpdate|keepInChat|pinInChat|messageContextInfo|deviceSent|placeholder)/.test(key)) return null;
  return { type: 'other', body: `[${key.replace(/Message.*$/, '')}]` };
}

// Nomor lawan bicara (628xxx). WA kadang memakai ID acak "@lid", jadi dicari nomor aslinya dulu.
async function peerOf(b, sock, key) {
  const jids = [key.remoteJid, key.remoteJidAlt];
  let pn = jids.find((j) => b.isPnUser(j));
  if (!pn && b.isLidUser(key.remoteJid)) pn = await Promise.resolve(sock.signalRepository.lidMapping.getPNForLID(key.remoteJid)).catch(() => null);
  const user = (pn || key.remoteJid).split('@')[0].split(':')[0];
  return pn ? user : 'lid_' + user;
}

async function handle(b, sock, channelId, m) {
  const jid = m.key?.remoteJid;
  if (!b.isPnUser(jid) && !b.isLidUser(jid)) return; // cuma chat pribadi: grup, status, channel dilewati
  const c = parseContent(b, m.message);
  if (!c) return;
  const waId = await peerOf(b, sock, m.key);
  const me = [sock.user?.id, sock.user?.lid].filter(Boolean).map((j) => j.split('@')[0].split(':')[0]);
  if (me.includes(waId.replace('lid_', ''))) return; // chat ke diri sendiri
  const fetchMedia = c.media && (async () => {
    if (c.media.size > MAX_MEDIA) throw new Error('file terlalu besar');
    const buf = await b.downloadMediaMessage(m, 'buffer', {}, { logger, reuploadRequest: sock.updateMediaMessage });
    const ext = EXT[c.media.mime];
    return storeMedia(`qr-${randomUUID()}.${ext || 'bin'}`, buf, ext ? c.media.mime : 'application/octet-stream');
  });
  await onMessage({ channelId, waId, fromMe: !!m.key.fromMe, name: m.key.fromMe ? null : m.pushName || null,
    msgId: `qr${channelId}:${m.key.id}`, type: c.type, body: c.body, fetchMedia,
    createdAt: Number(m.messageTimestamp || 0) * 1000 || Date.now() });
}

// Scan QR dikunci sejak 1 Jan 2027 (nomor 8080 terblokir). Buka lagi hanya dengan WA_QR_AKTIF=1 di .env lalu restart.
export const qrAktif = process.env.WA_QR_AKTIF === '1';
export const QR_DIKUNCI = 'Scan QR dimatikan oleh admin';

export async function startQr(id) {
  stop(id);
  if (!qrAktif) { sessions.set(id, { status: 'error', qr: null, error: QR_DIKUNCI, dead: true }); return; }
  const s = { status: 'connecting', qr: null, error: null, tries: sessions.get(id)?.tries || 0 };
  sessions.set(id, s);
  const alive = () => sessions.get(id) === s && !s.dead; // false kalau sudah dihentikan / diganti
  try {
    const b = await import('baileys');
    await mkdir(DIR, { recursive: true, mode: 0o700 });
    await writeFile(`${DIR}/.gitignore`, '*\n');
    const { state, saveCreds, close } = await b.useSqliteAuthState({ dbPath: dbFile(id) });
    if (!alive()) return close();
    s.close = close;
    const sock = b.makeWASocket({
      auth: state, logger, browser: b.Browsers.ubuntu('Chrome'),
      markOnlineOnConnect: false,            // HP tetap dapat notifikasi seperti biasa
      syncFullHistory: false, shouldSyncHistoryMessage: () => false, // chat lama tidak ditarik
      shouldIgnoreJid: (j) => b.isJidGroup(j) || b.isJidBroadcast(j) || b.isJidNewsletter(j),
    });
    s.sock = sock;
    let queue = Promise.resolve(); // satu per satu supaya urutan chat tetap benar
    sock.ev.on('creds.update', () => { if (alive()) saveCreds().catch((e) => console.error('WA QR simpan sesi gagal', e.message)); });
    sock.ev.on('messages.upsert', ({ messages }) => {
      for (const m of messages) queue = queue.then(() => alive() && handle(b, sock, id, m)).catch((e) => console.error('WA QR pesan gagal', e.message));
    });
    sock.ev.on('connection.update', (u) => {
      if (!alive()) return;
      if (u.qr) { s.status = 'qr'; s.qr = u.qr; s.shown = true; }
      if (u.connection === 'open') {
        Object.assign(s, { status: 'open', qr: null, error: null, tries: 0 });
        setChannelNumber(id, '+' + sock.user.id.split('@')[0].split(':')[0]).catch((e) => console.error('WA QR nomor gagal', e.message));
      }
      if (u.connection === 'close') {
        const code = u.lastDisconnect?.error?.output?.statusCode;
        const linked = !!state.creds.me;
        s.qr = null;
        const D = b.DisconnectReason;
        if (code === D.restartRequired) return void startQr(id); // normal, sesaat setelah scan
        if (code === D.loggedOut) {
          stop(id); s.status = 'logged_out';
          return void wipe(id).catch((e) => console.error('WA QR hapus sesi gagal', e.message));
        }
        if (code === D.connectionReplaced || code === D.forbidden) {
          stop(id); s.status = 'error';
          s.error = code === D.forbidden ? 'Ditolak WhatsApp (nomor mungkin dibatasi)' : 'Sesi ini dipakai proses lain';
          return;
        }
        if (!linked) { // QR tidak di-scan, atau server tidak bisa menghubungi WhatsApp
          stop(id); s.status = s.shown ? 'expired' : 'error';
          if (!s.shown) s.error = 'Server tidak bisa terhubung ke WhatsApp';
          return;
        }
        s.status = 'connecting';
        s.tries += 1;
        s.timer = setTimeout(() => startQr(id), Math.min(5000 * 2 ** (s.tries - 1), 300000));
      }
    });
  } catch (e) {
    console.error('WA QR gagal mulai', e.message);
    if (alive()) { stop(id); s.status = 'error'; s.error = /sqlite/i.test(e.message) ? 'Server perlu Node.js 22.13 atau lebih baru' : e.message; }
  }
}

// Putus koneksi tanpa logout (sesi di disk tetap ada)
function stop(id) {
  const s = sessions.get(id);
  if (!s) return;
  s.dead = true;
  clearTimeout(s.timer);
  const { sock, close } = s;
  s.sock = s.close = null;
  if (sock) { try { Promise.resolve(sock.end(undefined)).catch(noop); } catch { /* sudah tertutup */ } }
  if (close) setTimeout(() => { try { close(); } catch { /* sudah tertutup */ } }, 0);
}

export const qrStatus = (id) => {
  const s = sessions.get(id);
  return { status: s?.status || 'off', qr: s?.qr || null, error: s?.error || null };
};

// Hapus nomor: cabut dari "Perangkat tertaut" di HP, lalu buang sesinya
export async function removeQr(id) {
  const s = sessions.get(id);
  if (s?.sock && s.status === 'open') {
    try { await Promise.race([s.sock.logout(), new Promise((r) => setTimeout(r, 5000))]); }
    catch (e) { console.error('WA QR logout gagal', e.message); }
  }
  stop(id);
  sessions.delete(id);
  await new Promise((r) => setTimeout(r, 50));
  await wipe(id);
}

export async function initQr(handler) {
  onMessage = handler;
  for (const c of await listChannels()) if (c.type === 'qr') startQr(c.id);
}
