const nodemailer = require('nodemailer');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
let tx = null;
if (process.env.SMTP_HOST) {
  const port = +process.env.SMTP_PORT || 587;
  tx = nodemailer.createTransport({ host: process.env.SMTP_HOST, port, secure: port === 465,
    auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } : undefined });
}
// With no SMTP settings, emails are printed to the console so you can test locally.
async function send(to, subject, html, text) {
  if (!tx) { console.log(`\n[email → ${to}] ${subject}\n${text}\n`); return; }
  await tx.sendMail({ from: process.env.MAIL_FROM || 'TaskMate <no-reply@localhost>', to, subject, html, text });
}
module.exports = { send, esc };
