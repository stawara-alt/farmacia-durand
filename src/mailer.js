const nodemailer = require('nodemailer');
const { getSettings, DEFAULT_SETTINGS } = require('./db');

const PREF_LABELS = { mano: 'Entregar en mano', portero: 'Dejar al portero / encargado', puerta: 'Dejar en la puerta' };
const deliveryText = (o) => (o.delivery_method === 'envio'
  ? `Envío a ${esc(o.address)}${o.city ? ', ' + esc(o.city) : ''} (${PREF_LABELS[o.delivery_pref] || PREF_LABELS.mano})`
  : 'Retiro en local');

const STATUS = {
  pendiente: { label: 'Pendiente de confirmación', emoji: '🕒', text: 'Recibimos tu pedido. Lo vamos a revisar y confirmar a la brevedad.' },
  aceptado: { label: 'Pedido aceptado', emoji: '✅', text: '¡Confirmamos tu pago y aceptamos tu pedido!' },
  en_preparacion: { label: 'En preparación', emoji: '📦', text: 'Estamos preparando tu pedido.' },
  en_envio: { label: 'En camino', emoji: '🚚', text: 'Tu pedido salió y está en camino.' },
  no_entregado: { label: 'No pudimos entregarlo', emoji: '📭', text: 'Pasamos por tu domicilio pero no pudimos entregar el pedido. Te vamos a contactar para coordinar otra entrega, o podés retirarlo en la farmacia.' },
  listo_retiro: { label: 'Listo para retirar', emoji: '🏪', text: 'Tu pedido está listo para retirar en la farmacia.' },
  entregado: { label: 'Entregado', emoji: '🎉', text: '¡Tu pedido llegó! Gracias por elegirnos.' },
  rechazado: { label: 'Rechazado', emoji: '⚠️', text: 'No pudimos aceptar tu pedido. Comunicate con nosotros para más información.' },
  cancelado: { label: 'Cancelado', emoji: '❌', text: 'Tu pedido fue cancelado.' },
};

// Dos formas de mandar mails:
// 1) BREVO_API_KEY: por la API web de Brevo (https). Es la que funciona en Railway, que bloquea el SMTP en los planes Free/Hobby.
// 2) SMTP_HOST: por SMTP (Gmail, etc.), para servidores que lo permiten.
const BREVO_KEY = process.env.BREVO_API_KEY || '';
let transporter = null;
if (!BREVO_KEY && process.env.SMTP_HOST) {
  transporter = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT || 587),
    secure: String(process.env.SMTP_SECURE) === 'true',
    auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } : undefined,
  });
}

const money = (n) => '$' + Number(n).toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function baseUrl() {
  // en Railway, si no se definió BASE_URL, usa el dominio público que asigna Railway
  const railway = process.env.RAILWAY_PUBLIC_DOMAIN && `https://${process.env.RAILWAY_PUBLIC_DOMAIN}`;
  return (process.env.BASE_URL || railway || `http://localhost:${process.env.PORT || 3000}`).replace(/\/$/, '');
}

// "Farmacia DURAND / Desde 1916" como en el logo (con fuentes seguras para email)
function wordmark(s) {
  const words = String(s.name || '').trim().split(/\s+/);
  const big = words.length > 1 ? words.pop() : words[0] || '';
  return `<span style="font-size:13px">${esc(words.join(' '))}</span><br><span style="font-size:26px;font-weight:bold;letter-spacing:1px">${esc(big.toUpperCase())}</span>${s.since_year ? `<br><i style="font-size:11px">Desde ${esc(s.since_year)}</i>` : ''}`;
}

const absUrl = (u) => (/^https?:\/\//.test(u) ? u : baseUrl() + (u.startsWith('/') ? '' : '/') + u);

function layout(s, inner) {
  const c = s.color_primary || '#0f9d76';
  return `<!doctype html><html><body style="margin:0;background:#f4f6f5;font-family:Arial,Helvetica,sans-serif;color:#1f2a27">
  <table width="100%" cellpadding="0" cellspacing="0" style="padding:24px 0"><tr><td align="center">
  <table width="600" cellpadding="0" cellspacing="0" style="max-width:600px;background:#fff;border-radius:14px;overflow:hidden">
    <tr><td style="background:#fff;padding:16px 28px;border-bottom:5px solid ${c};color:${c};font-family:Georgia,'Times New Roman',serif">
      ${!/\.svg$/i.test(s.logo || '') ? `<img src="${absUrl(s.logo || '/img/logo-durand-completo.png')}" alt="${esc(s.name)}" width="200" style="display:block;width:200px;height:auto;border:0">` : wordmark(s)}</td></tr>
    <tr><td style="padding:28px">${inner}</td></tr>
    <tr><td style="background:#f0f3f2;padding:18px 28px;font-size:12px;color:#5b6b66">
      ${esc(s.address)} · ${esc(s.city)}<br>Tel: ${esc(s.phone)} · ${esc(s.email)}
    </td></tr>
  </table></td></tr></table></body></html>`;
}

function itemsTable(order) {
  const rows = order.items.map((i) => `<tr><td style="padding:6px 0">${esc(i.name)} × ${i.qty}</td><td align="right">${money(i.unit_price * i.qty)}</td></tr>`).join('');
  return `<table width="100%" style="border-top:1px solid #e3e8e6;margin-top:16px;font-size:14px">${rows}
    <tr><td style="padding-top:8px;color:#5b6b66">Envío</td><td align="right" style="padding-top:8px">${money(order.shipping_fee)}</td></tr>
    <tr><td style="font-weight:bold;padding-top:6px">Total</td><td align="right" style="font-weight:bold;padding-top:6px">${money(order.total)}</td></tr></table>`;
}

function button(s, href, label) {
  return `<p style="text-align:center;margin:26px 0"><a href="${href}" style="background:${s.color_primary};color:#fff;text-decoration:none;padding:14px 26px;border-radius:30px;font-weight:bold;display:inline-block">${label}</a></p>`;
}

function paymentBlock(s, order) {
  if (order.payment_method === 'transferencia') {
    return `<div style="background:#f0faf6;border-radius:10px;padding:16px;font-size:14px;margin-top:16px">
      <b>Datos para la transferencia</b><br>
      Titular: ${esc(s.bank_holder)}<br>CUIT: ${esc(s.bank_cuit)}<br>Banco: ${esc(s.bank_name)}<br>
      CBU/CVU: ${esc(s.bank_cbu)}<br>Alias: <b>${esc(s.bank_alias)}</b><br>Monto: <b>${money(order.total)}</b><br>
      <span style="color:#5b6b66">Podés subir el comprobante desde el link de seguimiento.</span></div>`;
  }
  return `<div style="background:#f0faf6;border-radius:10px;padding:16px;font-size:14px;margin-top:16px">
    <b>Pago con QR</b><br>Escaneá el código QR que aparece en la página de tu pedido y aboná <b>${money(order.total)}</b>.
    Luego subí el comprobante desde el mismo link.</div>`;
}

// "Farmacia Durand <x@gmail.com>" -> { name, email }
function parseAddress(str, fallbackName) {
  const m = String(str || '').match(/^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/);
  if (m) return { name: m[1].trim() || fallbackName, email: m[2].trim() };
  return { name: fallbackName, email: String(str || '').trim() };
}
const replyToOf = (s) => process.env.MAIL_REPLY_TO || (s.email && s.email !== DEFAULT_SETTINGS.email ? s.email : undefined);

async function sendBrevo(s, to, subject, html, headers) {
  const sender = parseAddress(process.env.MAIL_FROM || process.env.SMTP_USER, s.name);
  if (!sender.email) return { error: 'Falta MAIL_FROM (el mail que figura como remitente)' };
  const replyTo = replyToOf(s);
  const body = { sender, to: [{ email: String(to) }], subject, htmlContent: html };
  if (replyTo) body.replyTo = { email: replyTo };
  if (headers && Object.keys(headers).length) body.headers = headers;
  try {
    const r = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: { 'api-key': BREVO_KEY, 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15000),
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) {
      const msg = `Brevo ${r.status}: ${data.message || data.code || 'error'}`;
      console.error('Error enviando email:', msg);
      return { error: msg };
    }
    return { messageId: data.messageId };
  } catch (e) {
    console.error('Error enviando email:', e.message);
    return { error: e.message };
  }
}

async function send(to, subject, html, headers = {}) {
  if (/@ejemplo\.invalid$/i.test(String(to))) return { skipped: true }; // pedidos de ejemplo: no se manda nada
  if (!transporter && !BREVO_KEY) {
    console.log(`\n📧 [EMAIL SIMULADO - configurá SMTP en .env]\n   Para: ${to}\n   Asunto: ${subject}\n`);
    return { simulated: true };
  }
  const s = getSettings();
  if (BREVO_KEY) return sendBrevo(s, to, subject, html, headers);
  try {
    // las respuestas de los clientes van al mail de la farmacia (ej. el Hotmail), aunque se mande desde otra cuenta
    const replyTo = replyToOf(s);
    return await transporter.sendMail({ from: process.env.MAIL_FROM || `"${s.name}" <${process.env.SMTP_USER}>`, to, subject, html, headers, replyTo });
  } catch (e) {
    console.error('Error enviando email:', e.message);
    return { error: e.message };
  }
}

function sendOrderCreated(order) {
  const s = getSettings();
  const link = `${baseUrl()}/pedido/${order.code}`;
  const html = layout(s, `
    <h2 style="margin:0 0 8px">¡Gracias por tu compra, ${esc(order.customer_name.split(' ')[0])}!</h2>
    <p>Recibimos tu pedido <b>#${order.id}</b>. Estado actual: <b>${STATUS.pendiente.emoji} ${STATUS.pendiente.label}</b>.</p>
    <p>Te vamos a avisar por mail cada vez que cambie el estado. También podés seguirlo en todo momento desde este link:</p>
    ${button(s, link, 'Ver el estado de mi pedido')}
    <p style="font-size:12px;color:#5b6b66;word-break:break-all">${link}</p>
    <p>Entrega: <b>${deliveryText(order)}</b></p>
    ${paymentBlock(s, order)}
    ${itemsTable(order)}`);
  send(order.email, `Recibimos tu pedido #${order.id} - ${s.name}`, html);

  // aviso a la farmacia
  const adminTo = process.env.ADMIN_EMAIL || s.email;
  if (adminTo) {
    send(adminTo, `🛒 Nuevo pedido #${order.id} - ${money(order.total)}`, layout(s, `
      <h2>Nuevo pedido #${order.id}</h2>
      <p>${esc(order.customer_name)} · ${esc(order.email)} · ${esc(order.phone)}</p>
      <p>Pago: ${order.payment_method === 'qr' ? 'QR' : 'Transferencia'} · Entrega: ${deliveryText(order)}</p>
      ${itemsTable(order)}
      ${button(s, `${baseUrl()}/admin`, 'Abrir panel de administración')}`));
  }
}

function sendStatusChanged(order, note, extraHtml = '') {
  const s = getSettings();
  const st = STATUS[order.status] || { label: order.status, emoji: '', text: '' };
  const link = `${baseUrl()}/pedido/${order.code}`;
  const html = layout(s, `
    <h2 style="margin:0 0 8px">${st.emoji} ${st.label}</h2>
    <p>Hola ${esc(order.customer_name.split(' ')[0])}, tu pedido <b>#${order.id}</b> cambió de estado.</p>
    <p>${st.text}</p>
    ${note ? `<div style="background:#fff7e6;border-radius:10px;padding:14px;font-size:14px"><b>Mensaje de la farmacia:</b><br>${esc(note)}</div>` : ''}
    ${extraHtml || button(s, link, 'Seguir mi pedido')}
    ${itemsTable(order)}`);
  const subject = order.status === 'entregado' && order.arrival_code
    ? `📬 ¡Tu pedido #${order.id} llegó! Guardá tu código de llegada - ${s.name}`
    : `${st.emoji} Pedido #${order.id}: ${st.label} - ${s.name}`;
  send(order.email, subject, html);
}

function sendContactNotice(msg) {
  const s = getSettings();
  const adminTo = process.env.ADMIN_EMAIL || s.email;
  if (!adminTo) return;
  send(adminTo, `💬 Nueva consulta de ${msg.name}`, layout(s, `
    <h2>Nueva consulta desde la web</h2>
    <p><b>${esc(msg.name)}</b> · ${esc(msg.email)} · ${esc(msg.phone)}</p>
    <p style="white-space:pre-wrap">${esc(msg.message)}</p>`));
}

module.exports = { STATUS, sendOrderCreated, sendStatusChanged, sendContactNotice, baseUrl, send, layout, button, money, esc, hasSMTP: () => !!(BREVO_KEY || transporter), mailMode: () => (BREVO_KEY ? 'brevo' : transporter ? 'smtp' : 'none') };
