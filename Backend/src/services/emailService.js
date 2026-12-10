import nodemailer from 'nodemailer';
import { incrementMetric } from './metrics.service.js';
import { AppError } from '../utils/AppError.js';
import { logger } from '../utils/logger.js';

let customTestTransport = null;
const testOutbox = [];
const MAX_TEST_OUTBOX = 50;

export const getEmailConfigSummary = () => {
  const host = process.env.EMAIL_HOST || 'smtp.gmail.com';
  const port = Number(process.env.EMAIL_PORT || 587);
  const secure = String(process.env.EMAIL_SECURE || 'false').toLowerCase() === 'true';
  const user = process.env.EMAIL_USER || '';
  const pass = process.env.EMAIL_PASS || '';
  const from = process.env.EMAIL_FROM || user;

  return {
    configured: Boolean(user && pass),
    host,
    port,
    secure,
    hasUser: Boolean(user),
    hasPass: Boolean(pass),
    hasFrom: Boolean(from),
  };
};

const createSmtpTransporter = () => {
  const host = process.env.EMAIL_HOST || 'smtp.gmail.com';
  const port = Number(process.env.EMAIL_PORT || 587);
  const secure = String(process.env.EMAIL_SECURE || 'false').toLowerCase() === 'true';
  const user = process.env.EMAIL_USER;
  const pass = process.env.EMAIL_PASS;

  if (!user || !pass) {
    throw new AppError(
      503,
      'Email verification service is not configured on this server.',
      'SMTP_NOT_CONFIGURED'
    );
  }

  return nodemailer.createTransport({
    host,
    port,
    secure,
    auth: { user, pass },
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 15_000,
  });
};

const escapeHtml = (str) =>
  String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

export const buildOtpEmailHtml = ({ recipientName, otp, expiryMinutes = 5, accountType = 'user' }) => {
  const safeName = escapeHtml(recipientName || 'Rider');
  const safeOtp = escapeHtml(otp);
  const roleLabel = accountType === 'captain' ? 'Captain' : 'Passenger';

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>RideMesh — Verify Your Email Address</title>
</head>
<body style="margin:0;padding:0;background-color:#F5F6F8;font-family:Inter,-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#17243A;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="padding:24px 12px;background-color:#F5F6F8;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:520px;background-color:#FFFFFF;border-radius:16px;overflow:hidden;border:1px solid #E2E6ED;">
          <tr>
            <td style="background-color:#17243A;padding:20px 24px;border-bottom:4px solid #FFC928;">
              <span style="display:inline-block;background-color:#FFC928;color:#17243A;font-weight:800;font-size:15px;padding:4px 10px;border-radius:8px;letter-spacing:0.02em;">RideMesh</span>
              <span style="margin-left:10px;color:#FFFFFF;font-size:13px;font-weight:600;opacity:0.9;">${roleLabel} Email Verification</span>
            </td>
          </tr>
          <tr>
            <td style="padding:28px 24px;">
              <h1 style="margin:0 0 12px;font-size:20px;font-weight:800;color:#17243A;">Verify your email address</h1>
              <p style="margin:0 0 16px;font-size:15px;line-height:1.5;color:#17243A;">
                Hi ${safeName},
              </p>
              <p style="margin:0 0 20px;font-size:14px;line-height:1.6;color:#475467;">
                Use the six-digit verification code below to complete your RideMesh ${roleLabel.toLowerCase()} registration:
              </p>
              <div style="margin:0 0 20px;padding:18px 16px;background-color:#F5F6F8;border:1px solid #E2E6ED;border-radius:12px;text-align:center;">
                <span style="font-family:'Courier New',Courier,monospace;font-size:32px;font-weight:800;letter-spacing:0.28em;color:#17243A;">${safeOtp}</span>
              </div>
              <p style="margin:0 0 14px;font-size:13px;line-height:1.5;color:#17243A;font-weight:600;">
                This code expires in ${Number(expiryMinutes)} minutes and can only be used once.
              </p>
              <div style="margin:0 0 18px;padding:12px 14px;background-color:#FFF8E1;border-left:4px solid #FFC928;border-radius:6px;">
                <p style="margin:0;font-size:12px;line-height:1.5;color:#17243A;">
                  <strong>Security notice:</strong> Never share this verification code with anyone, including RideMesh drivers or support staff. RideMesh will never ask for your OTP over chat or phone.
                </p>
              </div>
              <p style="margin:0;font-size:12px;line-height:1.5;color:#687386;">
                Did not request this email? You can safely ignore this message—no RideMesh account will be created without entering this code.
              </p>
            </td>
          </tr>
          <tr>
            <td style="padding:16px 24px;background-color:#F5F6F8;border-top:1px solid #E2E6ED;text-align:center;">
              <p style="margin:0;font-size:11px;color:#687386;">RideMesh Mobility Platform &bull; Automated Verification Security Notice</p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
};

export const buildOtpEmailText = ({ recipientName, otp, expiryMinutes = 5, accountType = 'user' }) => {
  const safeName = recipientName || 'Rider';
  const roleLabel = accountType === 'captain' ? 'Captain' : 'Passenger';
  return [
    `Hi ${safeName},`,
    '',
    `Your RideMesh ${roleLabel} email verification OTP is: ${otp}`,
    '',
    `This code expires in ${Number(expiryMinutes)} minutes and can only be used once.`,
    'Security notice: Never share this code with anyone.',
    'If you did not request this verification email, you can safely ignore it and no account will be created.',
  ].join('\n');
};

export const validateSmtpConfiguration = async ({ verifyRemote = false } = {}) => {
  const summary = getEmailConfigSummary();
  if (!summary.configured) {
    return { ...summary, verified: false, reason: 'SMTP_NOT_CONFIGURED' };
  }
  if (!verifyRemote || process.env.NODE_ENV === 'test') {
    return { ...summary, verified: null };
  }
  try {
    const transport = customTestTransport || createSmtpTransporter();
    await transport.verify();
    return { ...summary, verified: true };
  } catch (err) {
    logger.warn('SMTP verification failed during health check', { code: err?.code || 'SMTP_ERROR' });
    return { ...summary, verified: false, reason: err?.code || 'SMTP_VERIFY_FAILED' };
  }
};

const dispatchEmail = async ({ mailOptions, otp = null, accountType = 'user', purpose = 'registration' }) => {
  if (customTestTransport) {
    try {
      await customTestTransport.sendMail(mailOptions);
      testOutbox.unshift({
        to: mailOptions.to,
        subject: mailOptions.subject,
        otp,
        accountType,
        purpose,
        sentAt: Date.now(),
      });
      if (testOutbox.length > MAX_TEST_OUTBOX) testOutbox.pop();
      incrementMetric('otp_deliveries').catch(() => {});
      return { delivered: true, transport: 'mock' };
    } catch (error) {
      incrementMetric('otp_failures').catch(() => {});
      logger.warn('Mocked SMTP email delivery failed', { code: error?.code || error?.message, purpose });
      throw new AppError(
        502,
        'Unable to deliver email right now. Please verify your email address and try again.',
        'EMAIL_DELIVERY_FAILED'
      );
    }
  }

  // Never dispatch live external emails during automated tests unless explicitly enabled
  if (process.env.NODE_ENV === 'test' && process.env.ALLOW_REAL_TEST_EMAIL !== 'true') {
    testOutbox.unshift({
      to: mailOptions.to,
      subject: mailOptions.subject,
      otp,
      accountType,
      purpose,
      sentAt: Date.now(),
    });
    if (testOutbox.length > MAX_TEST_OUTBOX) testOutbox.pop();
    incrementMetric('otp_deliveries').catch(() => {});
    return { delivered: true, transport: 'test-capture' };
  }

  try {
    const transporter = createSmtpTransporter();
    await transporter.sendMail(mailOptions);
    incrementMetric('otp_deliveries').catch(() => {});
    return { delivered: true, transport: 'smtp' };
  } catch (error) {
    incrementMetric('otp_failures').catch(() => {});
    if (error instanceof AppError) throw error;
    logger.error('SMTP email delivery failed', {
      code: error?.code || 'SMTP_SEND_ERROR',
      responseCode: error?.responseCode || null,
      purpose,
    });
    throw new AppError(
      502,
      'Unable to send verification email right now. Please try again shortly.',
      'EMAIL_DELIVERY_FAILED'
    );
  }
};

export const sendVerificationOtpEmail = async ({
  toEmail,
  recipientName,
  otp,
  expiryMinutes = 5,
  accountType = 'user',
}) => {
  const subject = 'RideMesh — Verify Your Email Address';
  const html = buildOtpEmailHtml({ recipientName, otp, expiryMinutes, accountType });
  const text = buildOtpEmailText({ recipientName, otp, expiryMinutes, accountType });

  return dispatchEmail({
    mailOptions: {
      from: `"RideMesh" <${process.env.EMAIL_FROM || process.env.EMAIL_USER || 'no-reply@ridemesh.local'}>`,
      to: toEmail,
      subject,
      text,
      html,
    },
    otp,
    accountType,
    purpose: 'registration',
  });
};

export const sendPasswordResetOtpEmail = async ({
  toEmail,
  recipientName,
  otp,
  expiryMinutes = 5,
  accountType = 'user',
}) => {
  const safeName = escapeHtml(recipientName || 'Rider');
  const safeOtp = escapeHtml(otp);
  const roleLabel = accountType === 'captain' ? 'Captain' : 'Passenger';
  const subject = 'RideMesh — Password Reset Verification Code';
  const html = `<!DOCTYPE html><html lang="en"><body style="font-family:Inter,Arial,sans-serif;background:#F5F6F8;padding:24px;color:#17243A;"><div style="max-width:520px;margin:auto;background:#FFFFFF;border-radius:16px;border:1px solid #E2E6ED;overflow:hidden;"><div style="background:#17243A;padding:18px 24px;border-bottom:4px solid #FFC928;"><span style="background:#FFC928;color:#17243A;font-weight:800;padding:4px 10px;border-radius:8px;">RideMesh</span> <span style="color:#FFF;font-size:13px;margin-left:8px;">${roleLabel} Password Reset</span></div><div style="padding:24px;"><h2 style="margin:0 0 12px;">Reset your password</h2><p>Hi ${safeName},</p><p>Use the 6-digit security code below to authorize a password reset for your RideMesh ${roleLabel.toLowerCase()} account:</p><div style="margin:18px 0;padding:16px;background:#F5F6F8;border:1px solid #E2E6ED;border-radius:12px;text-align:center;"><span style="font-family:'Courier New',monospace;font-size:30px;font-weight:800;letter-spacing:0.26em;color:#17243A;">${safeOtp}</span></div><p style="font-size:13px;color:#475467;">This code expires in ${expiryMinutes} minutes. Never share this code with anyone. If you did not request a password reset, you can safely ignore this email.</p></div></div></body></html>`;
  const text = `Hi ${recipientName || 'Rider'},\n\nYour RideMesh ${roleLabel} password reset code is: ${otp}\nThis code expires in ${expiryMinutes} minutes.\nIf you did not request a password reset, ignore this email.\n`;

  return dispatchEmail({
    mailOptions: {
      from: `"RideMesh" <${process.env.EMAIL_FROM || process.env.EMAIL_USER || 'no-reply@ridemesh.local'}>`,
      to: toEmail,
      subject,
      text,
      html,
    },
    otp,
    accountType,
    purpose: 'password_reset',
  });
};

export const sendPasswordChangedNotificationEmail = async ({
  toEmail,
  recipientName,
  accountType = 'user',
}) => {
  const safeName = escapeHtml(recipientName || 'Rider');
  const roleLabel = accountType === 'captain' ? 'Captain' : 'Passenger';
  const subject = 'RideMesh — Security Alert: Password Changed';
  const html = `<!DOCTYPE html><html lang="en"><body style="font-family:Inter,Arial,sans-serif;background:#F5F6F8;padding:24px;color:#17243A;"><div style="max-width:520px;margin:auto;background:#FFFFFF;border-radius:16px;border:1px solid #E2E6ED;overflow:hidden;"><div style="background:#17243A;padding:18px 24px;border-bottom:4px solid #FFC928;"><span style="background:#FFC928;color:#17243A;font-weight:800;padding:4px 10px;border-radius:8px;">RideMesh</span> <span style="color:#FFF;font-size:13px;margin-left:8px;">Security Notification</span></div><div style="padding:24px;"><h2 style="margin:0 0 12px;">Your password was updated</h2><p>Hi ${safeName},</p><p>The password for your RideMesh ${roleLabel.toLowerCase()} account was recently changed and prior sessions have been signed out.</p><p style="font-size:13px;color:#475467;">If this was not you, contact RideMesh support immediately and reset your password.</p></div></div></body></html>`;
  const text = `Hi ${recipientName || 'Rider'},\n\nThe password for your RideMesh ${roleLabel} account was changed and previous sessions were signed out.\n`;

  return dispatchEmail({
    mailOptions: {
      from: `"RideMesh" <${process.env.EMAIL_FROM || process.env.EMAIL_USER || 'no-reply@ridemesh.local'}>`,
      to: toEmail,
      subject,
      text,
      html,
    },
    otp: null,
    accountType,
    purpose: 'password_changed',
  });
};

export const setEmailTransportForTests = (transport) => {
  customTestTransport = transport;
};

export const resetEmailTransportForTests = () => {
  customTestTransport = null;
  testOutbox.length = 0;
};

export const getLastTestEmailForAddress = (email, { purpose = null } = {}) => {
  const clean = String(email || '').trim().toLowerCase();
  return (
    testOutbox.find(
      (entry) =>
        String(entry.to || '').trim().toLowerCase() === clean &&
        (!purpose || entry.purpose === purpose)
    ) || null
  );
};
