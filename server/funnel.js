// Jalur baca khusus untuk Funnel PMB (palcomtech.ac.id): kontak baru dari chat WhatsApp.
// Kuncinya FUNNEL_TOKEN di .env, terpisah dari API key (yang aksesnya penuh). Kosong = jalur ini mati.
import { createHash, timingSafeEqual } from 'node:crypto';
import { q } from './db.js';

const sha = (s) => createHash('sha256').update(String(s)).digest();
const allowed = (req) => {
  const tok = process.env.FUNNEL_TOKEN || '';
  return tok.length >= 32 && timingSafeEqual(sha(req.headers['x-funnel-token'] || ''), sha(tok));
};

// Kontak yang chat PERTAMA-nya ada di rentang [since, until). Teks awal hanya untuk menentukan topik di sisi funnel.
export const newLeads = async (since, until, limit) =>
  (await q(`
    SELECT f.wa_id, f.first_at, c.name, c.assignee, u.name AS agent,
           (SELECT left(string_agg(b.body, ' '), 1500) FROM
             (SELECT body FROM messages WHERE wa_id=f.wa_id AND direction='in' AND body IS NOT NULL ORDER BY id LIMIT 12) b) AS teks
    FROM (SELECT wa_id, min(created_at) AS first_at FROM messages WHERE direction='in' AND wa_id ~ '^62[0-9]{8,13}$' GROUP BY wa_id) f
    JOIN contacts c ON c.wa_id = f.wa_id
    LEFT JOIN users u ON u.email = c.assignee
    WHERE f.first_at >= $1 AND f.first_at < $2
    ORDER BY f.first_at, f.wa_id LIMIT $3`, [since, until, limit])).rows
    .map((r) => ({ hp: r.wa_id, nama: r.name || '', mulai: Number(r.first_at), agen: r.agent || '', teks: r.teks || '' }));

// Percakapan nomor resmi yang butuh petugas: pesan TERAKHIR dari calon (AI tidak membalas), atau ditandai
// butuh petugas (contacts.butuh_sejak) dan petugas belum membalas sejak itu. Tanpa nama & nomor: id hanya sidik.
export const waiting = async (since, until) =>
  (await q(`
    SELECT x.wa_id, x.sejak, x.perlu,
           (SELECT left(string_agg(b.body, ' '), 1500) FROM
             (SELECT body FROM messages WHERE wa_id=x.wa_id AND direction='in' AND body IS NOT NULL ORDER BY id DESC LIMIT 12) b) AS teks
    FROM (
      SELECT t.wa_id, p.ada AS perlu, CASE WHEN p.ada THEN c.butuh_sejak ELSE t.created_at END AS sejak, t.direction
      FROM (SELECT DISTINCT ON (m.wa_id) m.wa_id, m.direction, m.created_at
            FROM messages m JOIN channels ch ON ch.id = m.channel_id AND ch.type IS DISTINCT FROM 'qr'
            WHERE m.direction IN ('in','out') AND m.type NOT IN ('reaction','sticker') AND m.created_at >= $1
            ORDER BY m.wa_id, m.created_at DESC, m.id DESC) t
      JOIN contacts c ON c.wa_id = t.wa_id
      CROSS JOIN LATERAL (SELECT c.butuh_sejak IS NOT NULL AND c.butuh_sejak >= $1 AND NOT EXISTS (
        SELECT 1 FROM messages o WHERE o.wa_id = c.wa_id AND o.direction = 'out' AND o.created_at >= c.butuh_sejak
          AND COALESCE(o.sent_by, '') NOT IN ('AI','Auto')) AS ada) p) x
    WHERE (x.perlu OR x.direction = 'in') AND x.sejak <= $2
    ORDER BY x.sejak LIMIT 200`, [since, until])).rows
    .map((r) => ({ id: sha(`${process.env.FUNNEL_TOKEN}|${r.wa_id}`).toString('hex').slice(0, 24), terakhir: Number(r.sejak), perlu: !!r.perlu, teks: r.teks || '' }));

export function mountFunnel(app) {
  app.get('/integrasi/menunggu', async (req, res, next) => {
    if (!allowed(req)) return res.sendStatus(404);
    try {
      const since = Number(req.query.since), until = Number(req.query.until) || Date.now();
      if (!Number.isFinite(since) || since <= 0) return res.status(400).json({ error: 'since wajib (milidetik)' });
      res.set('Cache-Control', 'no-store').json({ chats: await waiting(since, until) });
    } catch (e) { next(e); }
  });
  app.get('/integrasi/funnel', async (req, res, next) => {
    if (!allowed(req)) return res.sendStatus(404);
    try {
      const since = Number(req.query.since), until = Number(req.query.until) || Date.now();
      if (!Number.isFinite(since) || since <= 0) return res.status(400).json({ error: 'since wajib (milidetik)' });
      res.set('Cache-Control', 'no-store').json({ leads: await newLeads(since, until, 200) });
    } catch (e) { next(e); }
  });
}
