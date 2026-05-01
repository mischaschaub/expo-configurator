const express = require('express');
const cors = require('cors');
const multer = require('multer');
const nodemailer = require('nodemailer');

const app = express();
const PORT = Number(process.env.MAIL_SERVER_PORT || 8787);
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 30 * 1024 * 1024 }, // 30 MB
});

app.use(
  cors({
    origin: process.env.MAIL_SERVER_CORS_ORIGIN || true,
  })
);

app.get('/health', (_req, res) => {
  res.json({ ok: true });
});

app.post('/send-usdz', upload.single('file'), async (req, res) => {
  try {
    const smtpHost = process.env.SMTP_HOST;
    const smtpPort = Number(process.env.SMTP_PORT || 587);
    const smtpUser = process.env.SMTP_USER;
    const smtpPass = process.env.SMTP_PASS;
    const fromEmail = process.env.SMTP_FROM || smtpUser;

    if (!smtpHost || !smtpUser || !smtpPass || !fromEmail) {
      return res.status(500).json({
        ok: false,
        error: 'SMTP ist nicht vollstaendig konfiguriert.',
      });
    }

    const targetEmail = String(req.body?.email || '').trim();
    const subject = String(req.body?.subject || 'USDZ Export');
    const file = req.file;
    const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

    if (!emailPattern.test(targetEmail)) {
      return res.status(400).json({ ok: false, error: 'Ungueltige Empfaenger E-Mail.' });
    }

    if (!file || !file.buffer?.length) {
      return res.status(400).json({ ok: false, error: 'USDZ-Datei fehlt.' });
    }

    const transporter = nodemailer.createTransport({
      host: smtpHost,
      port: smtpPort,
      secure: smtpPort === 465,
      auth: { user: smtpUser, pass: smtpPass },
    });

    await transporter.sendMail({
      from: fromEmail,
      to: targetEmail,
      subject,
      text: 'Im Anhang findest du deinen USDZ Export fuer iPad / AR Quick Look.',
      attachments: [
        {
          filename: file.originalname || 'mein_projekt.usdz',
          content: file.buffer,
          contentType: file.mimetype || 'model/vnd.usdz+zip',
        },
      ],
    });

    return res.json({ ok: true });
  } catch (error) {
    console.error('Mail Versand Fehler:', error);
    return res.status(500).json({ ok: false, error: 'E-Mail Versand fehlgeschlagen.' });
  }
});

app.listen(PORT, () => {
  console.log(`USDZ Mail Server laeuft auf Port ${PORT}`);
});
