import React, { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { api, post } from '../api.js';

const QR_STATUS = { open: '🟢 Terhubung', qr: '🟡 Menunggu scan', connecting: '🟡 Menghubungkan…', logged_out: '🔴 Terputus dari HP', expired: '⚪ Belum ditautkan', error: '🔴 Gagal', off: '⚪ Tidak aktif' };

// Popup scan QR: tanya status tiap 2 detik sampai terhubung
function QrModal({ id, onClose }) {
  const [s, setS] = useState({ status: 'connecting' });
  const [img, setImg] = useState('');
  useEffect(() => {
    let on = true, t;
    const tick = async () => {
      try { const d = await api('/channels/' + id + '/qr'); if (on) setS(d); } catch { /* coba lagi */ }
      if (on) t = setTimeout(tick, 2000);
    };
    tick();
    return () => { on = false; clearTimeout(t); };
  }, [id]);
  useEffect(() => {
    if (!s.qr) return setImg('');
    let on = true;
    QRCode.toDataURL(s.qr, { width: 280, margin: 2 }).then((u) => on && setImg(u));
    return () => { on = false; };
  }, [s.qr]);
  const retry = async () => { await post('/channels/' + id + '/qr', {}); setS({ status: 'connecting' }); };
  const waiting = ['connecting', 'qr'].includes(s.status);
  return (
    <div className="modal-bg" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h2>Hubungkan WhatsApp lewat QR</h2>
        {s.status === 'open' && <p>✅ Terhubung. Chat baru akan masuk ke menu Percakapan.</p>}
        {waiting && (img
          ? <><img src={img} alt="QR WhatsApp" width="280" height="280" style={{ alignSelf: 'center' }} />
            <p className="muted" style={{ fontSize: 13, margin: 0 }}>Di HP: WhatsApp → Perangkat tertaut → Tautkan perangkat, lalu scan. QR berganti otomatis.</p></>
          : <p className="muted">Menyiapkan…</p>)}
        {!waiting && s.status !== 'open' && <p>{s.error || (s.status === 'expired' ? 'QR kedaluwarsa karena belum di-scan.' : 'Koneksi terputus dari HP.')}</p>}
        <div className="modal-actions">
          <button className="link" onClick={onClose}>Tutup</button>
          {!waiting && s.status !== 'open' && <button onClick={retry}>Buat QR baru</button>}
        </div>
      </div>
    </div>
  );
}

export default function Channels() {
  const [qrId, setQrId] = useState(null);
  const [qrLabel, setQrLabel] = useState('');
  const [qrErr, setQrErr] = useState('');
  const [rows, setRows] = useState([]);
  const [f, setF] = useState({ label: '', phone_id: '', waba_id: '', token: '' });
  const [err, setErr] = useState('');
  const load = () => api('/channels').then(setRows);
  useEffect(() => { load(); }, []);

  const add = async (e) => {
    e.preventDefault();
    const res = await post('/channels', f);
    const d = await res.json();
    if (!res.ok) return setErr(d.error);
    setF({ label: '', phone_id: '', waba_id: '', token: '' }); setErr(''); load();
  };
  const addQr = async (e) => {
    e.preventDefault();
    const res = await post('/channels/qr', { label: qrLabel });
    const d = await res.json();
    if (!res.ok) return setQrErr(d.error);
    setQrLabel(''); setQrErr(''); setQrId(d.id); load();
  };
  const openQr = async (c) => { await post('/channels/' + c.id + '/qr', {}); setQrId(c.id); };
  const del = async (id) => {
    if (!confirm('Hapus nomor ini? Chat lamanya tetap ada tapi tak bisa balas via nomor ini.')) return;
    await fetch('/api/channels/' + id, { method: 'DELETE' }); load();
  };
  const toggleAi = async (c) => { await post('/channels/' + c.id + '/ai', { on: !c.ai_enabled }); load(); };

  return (
    <div className="page">
      <h1 className="page-title">Nomor WhatsApp <small>({rows.length})</small></h1>
      <div className="card nopad">
        <table className="tbl">
          <thead><tr><th>Label</th><th>Nomor WA</th><th>Token / status</th><th>AI otomatis</th><th></th></tr></thead>
          <tbody>
            {rows.map((c) => (
              <tr key={c.id}>
                <td><b>{c.label}</b></td>
                <td><span className="mono">{c.phone_number || '—'}</span><br /><small className="muted">{c.type === 'qr' ? 'Lewat QR · hanya baca' : 'ID: ' + c.phone_id}</small></td>
                <td>{c.type === 'qr' ? (QR_STATUS[c.qr_status] || c.qr_status) : c.hasToken ? '✓ sendiri' : 'global'}</td>
                <td>
                  {c.type === 'qr' ? <span className="muted">—</span> : <label className="ai-toggle">
                    <input type="checkbox" checked={c.ai_enabled} onChange={() => toggleAi(c)} />
                    <span>{c.ai_enabled ? '🤖 ON' : 'OFF'}</span>
                  </label>}
                </td>
                <td>{c.type === 'qr' && c.qr_status !== 'open' && <><button className="link" onClick={() => openQr(c)}>scan QR</button>{' '}</>}<button className="link" onClick={() => del(c.id)}>hapus</button></td>
              </tr>
            ))}
          </tbody>
        </table>
        {rows.length === 0 && <p className="muted" style={{ padding: 16 }}>Belum ada nomor.</p>}
      </div>

      <div className="card">
        <h2>Hubungkan lewat QR (hanya baca)</h2>
        <p className="muted">Chat pribadi yang masuk dan balasan dari HP tersimpan di CRM. CRM tidak bisa mengirim lewat nomor ini. Grup dan chat lama tidak ditarik.</p>
        <p className="muted">⚠️ Cara ini tidak resmi dari Meta, jadi ada risiko nomor dibatasi. Semua staf CRM bisa melihat chat nomor ini, jangan pakai nomor pribadi.</p>
        <form onSubmit={addQr}>
          <div className="field"><label>Label</label><input required maxLength={80} value={qrLabel} placeholder="HP Front Office" onChange={(e) => setQrLabel(e.target.value)} /></div>
          <div className="row"><button>Tampilkan QR</button>{qrErr && <span className="err">{qrErr}</span>}</div>
        </form>
      </div>
      {qrId && <QrModal id={qrId} onClose={() => { setQrId(null); load(); }} />}

      <div className="card">
        <h2>Tambah nomor resmi (Cloud API)</h2>
        <p className="muted">Nomor harus sudah terdaftar di WhatsApp Manager & app ter-subscribe ke WABA-nya. Token dikosongkan = pakai token global (Setting).</p>
        <form onSubmit={add}>
          <div className="field"><label>Label</label><input required value={f.label} placeholder="CS Sales" onChange={(e) => setF({ ...f, label: e.target.value })} /></div>
          <div className="field"><label>Phone Number ID</label><input required inputMode="numeric" value={f.phone_id} onChange={(e) => setF({ ...f, phone_id: e.target.value })} /></div>
          <div className="field"><label>WhatsApp Business Account ID</label><input required inputMode="numeric" value={f.waba_id} onChange={(e) => setF({ ...f, waba_id: e.target.value })} /></div>
          <div className="field"><label>Access Token (opsional)</label><input value={f.token} placeholder="kosong = token global" onChange={(e) => setF({ ...f, token: e.target.value })} /></div>
          <div className="row"><button>Tambah nomor</button>{err && <span className="err">{err}</span>}</div>
        </form>
      </div>

      <p className="muted" style={{ fontSize: 13 }}>💡 Webhook Meta cukup satu (URL sama) — semua nomor masuk ke sini. Pastikan tiap WABA ter-subscribe ke app.</p>
      <p className="muted" style={{ fontSize: 13 }}>🤖 <b>AI otomatis ON</b> = chat masuk ke nomor itu dibalas AI otomatis (pakai peran AI di Setting). OFF = manual (agen tetap bisa pakai tombol 🤖 buat draft).</p>
    </div>
  );
}
