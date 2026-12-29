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

export function mountFunnel(app) {
  app.get('/integrasi/funnel', async (req, res, next) => {
    if (!allowed(req)) return res.sendStatus(404);
    try {
      const since = Number(req.query.since), until = Number(req.query.until) || Date.now();
      if (!Number.isFinite(since) || since <= 0) return res.status(400).json({ error: 'since wajib (milidetik)' });
      res.set('Cache-Control', 'no-store').json({ leads: await newLeads(since, until, 200) });
    } catch (e) { next(e); }
  });
}
