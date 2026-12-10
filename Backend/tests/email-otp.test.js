import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import {
  apiRequest,
  registerCaptain,
  registerPassenger,
  resetTestDatabase,
  startTestServer,
  stopTestServer,
} from './testHelper.js';
import { getPgPool } from '../src/config/database.pg.js';
import { EmailOtpVerificationModel } from '../src/Models/EmailOtpVerification.model.js';
import { userModel } from '../src/Models/user.model.js';
import {
  getLastTestEmailForAddress,
  resetEmailTransportForTests,
  setEmailTransportForTests,
} from '../src/services/emailService.js';
import { createPendingVerificationToken } from '../src/services/otpService.js';

const isPg = () => (process.env.DB_CLIENT || 'postgres').trim().toLowerCase() === 'postgres';

async function getPendingRow(email) {
  if (isPg()) {
    const res = await getPgPool({ admin: false }).query(
      `SELECT otp_hash, pending_payload FROM email_otp_verifications WHERE email = $1`,
      [email]
    );
    return res.rows[0] || null;
  }
  return EmailOtpVerificationModel.findOne({ email }).lean();
}

async function countPendingRows(email) {
  if (isPg()) {
    const res = await getPgPool({ admin: false }).query(
      `SELECT count(*)::int AS c FROM email_otp_verifications WHERE email = $1`,
      [email]
    );
    return res.rows[0].c;
  }
  return EmailOtpVerificationModel.countDocuments({ email });
}

async function countUsersByEmail(email) {
  if (isPg()) {
    const res = await getPgPool({ admin: false }).query(
      `SELECT count(*)::int AS c FROM users WHERE email = $1`,
      [email]
    );
    return res.rows[0].c;
  }
  return userModel.countDocuments({ email });
}

async function updatePendingTiming(email, { lastSentMsAgo, expiresMsAgo, sendWindowCount } = {}) {
  if (isPg()) {
    const sets = [];
    const params = [email];
    if (typeof lastSentMsAgo === 'number') {
      params.push(Math.round(lastSentMsAgo / 1000));
      sets.push(`last_sent_at = NOW() - ($${params.length} * INTERVAL '1 second')`);
    }
    if (typeof expiresMsAgo === 'number') {
      params.push(Math.round(expiresMsAgo / 1000));
      sets.push(`expires_at = NOW() - ($${params.length} * INTERVAL '1 second')`);
    }
    if (typeof sendWindowCount === 'number') {
      params.push(sendWindowCount);
      sets.push(`send_window_count = $${params.length}`);
    }
    await getPgPool({ admin: false }).query(
      `UPDATE email_otp_verifications SET ${sets.join(', ')} WHERE email = $1`,
      params
    );
    return;
  }
  const update = {};
  if (typeof lastSentMsAgo === 'number') update.last_sent_at = new Date(Date.now() - lastSentMsAgo);
  if (typeof expiresMsAgo === 'number') update.expires_at = new Date(Date.now() - expiresMsAgo);
  if (typeof sendWindowCount === 'number') update.send_window_count = sendWindowCount;
  await EmailOtpVerificationModel.updateOne({ email }, { $set: update });
}

before(async () => {
  await startTestServer();
});

beforeEach(async () => {
  await resetTestDatabase();
  resetEmailTransportForTests();
});

after(async () => {
  resetEmailTransportForTests();
  await stopTestServer();
});

test('Passenger OTP flow: pending before verify, masked email, status recovery, activation & login', async () => {
  const email = 'Bhavesh.Rider@Gmail.com';
  const initRes = await apiRequest('/api/auth/register/passenger', {
    method: 'POST',
    body: {
      fullname: { firstname: 'Bhavesh', lastname: 'Patel' },
      email,
      phone: '+91 9876543210',
      password: 'password123',
      confirmPassword: 'password123',
    },
  });

  assert.equal(initRes.status, 202);
  assert.equal(initRes.body.status, 'otp_sent');
  assert.equal(initRes.body.maskedEmail, 'b********@gmail.com');
  assert.equal(initRes.body.accountType, 'user');
  assert.equal(initRes.body.token, undefined);
  assert.equal(initRes.body.otp, undefined);
  assert.ok(initRes.body.pendingToken);

  // Account must NOT exist or allow login before OTP verification
  const preLogin = await apiRequest('/api/users/login', {
    method: 'POST',
    body: { email, password: 'password123' },
  });
  assert.equal(preLogin.status, 401);

  const statusRes = await apiRequest('/api/auth/email-verification-status', {
    headers: { 'x-pending-token': initRes.body.pendingToken },
  });
  assert.equal(statusRes.status, 200);
  assert.equal(statusRes.body.pending, true);
  assert.equal(statusRes.body.verified, false);
  assert.equal(statusRes.body.maskedEmail, 'b********@gmail.com');

  const sent = getLastTestEmailForAddress('bhavesh.rider@gmail.com');
  assert.ok(sent);
  assert.match(sent.otp, /^\d{6}$/);
  assert.equal(sent.subject, 'RideMesh — Verify Your Email Address');

  // Ensure DB stores hashed OTP & passwordHash only (no raw OTP or plaintext password)
  const pgRow = await getPendingRow('bhavesh.rider@gmail.com');
  assert.ok(pgRow);
  assert.notEqual(pgRow.otp_hash, sent.otp);
  assert.equal(pgRow.pending_payload.password, undefined);
  assert.notEqual(pgRow.pending_payload.passwordHash, 'password123');

  const verifyRes = await apiRequest('/api/auth/verify-email-otp', {
    method: 'POST',
    body: {
      pendingToken: initRes.body.pendingToken,
      otp: sent.otp,
    },
  });
  assert.equal(verifyRes.status, 201);
  assert.equal(verifyRes.body.accountType, 'user');
  assert.ok(verifyRes.body.token);
  assert.equal(verifyRes.body.user.password, undefined);
  assert.equal(verifyRes.body.user.emailVerified, true);
  assert.equal(verifyRes.body.user.phone, '+91 9876543210');

  // Reuse of the same OTP is rejected cleanly
  const reuseRes = await apiRequest('/api/auth/verify-email-otp', {
    method: 'POST',
    body: {
      pendingToken: initRes.body.pendingToken,
      otp: sent.otp,
    },
  });
  assert.equal(reuseRes.status, 409);
  assert.equal(reuseRes.body.code, 'OTP_ALREADY_USED');

  // Existing login flow works once verified
  const loginRes = await apiRequest('/api/users/login', {
    method: 'POST',
    body: { email: 'bhavesh.rider@gmail.com', password: 'password123' },
  });
  assert.equal(loginRes.status, 200);
  assert.ok(loginRes.body.token);
});

test('Captain OTP flow preserves role separation & separates email verification from identity onboarding', async () => {
  const email = 'captain.otp@ridemesh.test';
  const initRes = await apiRequest('/api/auth/register/captain', {
    method: 'POST',
    body: {
      fullname: { firstname: 'Vikram', lastname: 'Patel' },
      email,
      phone: '+91 9123456789',
      password: 'password123',
      confirmPassword: 'password123',
      vehicle: {
        color: 'Yellow',
        plate: 'KA01OTP1',
        capacity: 1,
        vehicleType: 'bike',
      },
    },
  });

  assert.equal(initRes.status, 202);
  assert.equal(initRes.body.accountType, 'captain');
  assert.equal(initRes.body.token, undefined);

  // Tampered pendingToken claiming wrong role is rejected
  const passengerFakeToken = createPendingVerificationToken({ email, accountType: 'user' });
  const sent = getLastTestEmailForAddress(email);
  const mismatch = await apiRequest('/api/auth/verify-email-otp', {
    method: 'POST',
    body: { pendingToken: passengerFakeToken, otp: sent.otp },
  });
  assert.equal(mismatch.status, 403);
  assert.equal(mismatch.body.code, 'ROLE_MISMATCH');

  const verifyRes = await apiRequest('/api/auth/verify-email-otp', {
    method: 'POST',
    body: { pendingToken: initRes.body.pendingToken, otp: sent.otp },
  });
  assert.equal(verifyRes.status, 201);
  assert.equal(verifyRes.body.accountType, 'captain');
  assert.ok(verifyRes.body.token);
  assert.equal(verifyRes.body.captain.emailVerified, true);
  assert.equal(verifyRes.body.captain.identityVerificationStatus, 'pending');
  assert.equal(verifyRes.body.captain.password, undefined);

  // Role isolation preserved: Captain cannot access Passenger endpoints
  const crossRole = await apiRequest('/api/users/profile', { token: verifyRes.body.token });
  assert.equal(crossRole.status, 403);
});

test('Security controls: wrong OTP attempt limit (5), expired OTP, resend cooldown & invalidation, hourly limit', async () => {
  const email = 'sec.otp@ridemesh.test';
  const init = await apiRequest('/api/auth/register/passenger', {
    method: 'POST',
    body: {
      fullname: { firstname: 'Neha', lastname: 'Kulkarni' },
      email,
      password: 'password123',
      confirmPassword: 'password123',
    },
  });
  const firstOtp = getLastTestEmailForAddress(email).otp;
  const wrongOtp = firstOtp === '000000' ? '111111' : '000000';

  // 4 failed attempts return 401 with attemptsRemaining
  for (let i = 1; i <= 4; i += 1) {
    const res = await apiRequest('/api/auth/verify-email-otp', {
      method: 'POST',
      body: { pendingToken: init.body.pendingToken, otp: wrongOtp },
    });
    assert.equal(res.status, 401);
    assert.equal(res.body.code, 'INVALID_OTP');
    assert.equal(res.body.details.attemptsRemaining, 5 - i);
  }

  // 5th wrong attempt hits MAX_OTP_ATTEMPTS (429), locking even the real OTP
  const fifth = await apiRequest('/api/auth/verify-email-otp', {
    method: 'POST',
    body: { pendingToken: init.body.pendingToken, otp: wrongOtp },
  });
  assert.equal(fifth.status, 429);
  assert.equal(fifth.body.code, 'OTP_MAX_ATTEMPTS');

  const lockedCorrect = await apiRequest('/api/auth/verify-email-otp', {
    method: 'POST',
    body: { pendingToken: init.body.pendingToken, otp: firstOtp },
  });
  assert.equal(lockedCorrect.status, 429);

  // Resend cooldown (60s) must block immediate resend
  const immediateResend = await apiRequest('/api/auth/resend-email-otp', {
    method: 'POST',
    body: { pendingToken: init.body.pendingToken },
  });
  assert.equal(immediateResend.status, 429);
  assert.equal(immediateResend.body.code, 'OTP_COOLDOWN_ACTIVE');
  assert.ok(immediateResend.body.details.retryAfterSeconds > 0);

  // Advance last_sent_at beyond 60s -> resend succeeds and invalidates old OTP
  await updatePendingTiming(email, { lastSentMsAgo: 65_000 });

  const resendOk = await apiRequest('/api/auth/resend-email-otp', {
    method: 'POST',
    body: { pendingToken: init.body.pendingToken },
  });
  assert.equal(resendOk.status, 200);
  const secondOtp = getLastTestEmailForAddress(email).otp;

  // First OTP is invalidated if it differs from second OTP
  if (firstOtp !== secondOtp) {
    const staleOld = await apiRequest('/api/auth/verify-email-otp', {
      method: 'POST',
      body: { pendingToken: init.body.pendingToken, otp: firstOtp },
    });
    assert.equal(staleOld.status, 401);
  }

  // Simulate expired OTP -> must reject with 400 OTP_EXPIRED
  await updatePendingTiming(email, { expiresMsAgo: 10_000 });
  const expiredRes = await apiRequest('/api/auth/verify-email-otp', {
    method: 'POST',
    body: { pendingToken: init.body.pendingToken, otp: secondOtp },
  });
  assert.equal(expiredRes.status, 400);
  assert.equal(expiredRes.body.code, 'OTP_EXPIRED');

  // Simulate 5 sends already hit in current hour -> next resend blocked with 429
  await updatePendingTiming(email, { lastSentMsAgo: 65_000, sendWindowCount: 5 });
  const hourlyBlocked = await apiRequest('/api/auth/resend-email-otp', {
    method: 'POST',
    body: { pendingToken: init.body.pendingToken },
  });
  assert.equal(hourlyBlocked.status, 429);
  assert.equal(hourlyBlocked.body.code, 'OTP_RATE_LIMIT_EXCEEDED');
});

test('Concurrent OTP verification allows exactly 1 activation & blocks duplicate/existing emails cleanly', async () => {
  const pax = await registerPassenger('existing_check');
  assert.ok(pax.token);

  // Existing verified email rejected cleanly with 409
  const existingInit = await apiRequest('/api/auth/register/passenger', {
    method: 'POST',
    body: {
      fullname: { firstname: 'Duplicate', lastname: 'User' },
      email: pax.user.email,
      password: 'password123',
      confirmPassword: 'password123',
    },
  });
  assert.equal(existingInit.status, 409);

  // Concurrent verification of same pending OTP -> strictly 1 succeeds, others get 409 OTP_ALREADY_USED
  const raceEmail = 'race.verify@ridemesh.test';
  const initRace = await apiRequest('/api/auth/register/passenger', {
    method: 'POST',
    body: {
      fullname: { firstname: 'Race', lastname: 'Tester' },
      email: raceEmail,
      password: 'password123',
      confirmPassword: 'password123',
    },
  });
  const otp = getLastTestEmailForAddress(raceEmail).otp;

  const outcomes = await Promise.all(
    Array.from({ length: 5 }, () =>
      apiRequest('/api/auth/verify-email-otp', {
        method: 'POST',
        body: { pendingToken: initRace.body.pendingToken, otp },
      })
    )
  );

  const createdCount = outcomes.filter((r) => r.status === 201).length;
  const usedCount = outcomes.filter((r) => r.status === 409).length;
  assert.equal(createdCount, 1);
  assert.equal(usedCount, 4);

  const dbCount = await countUsersByEmail(raceEmail);
  assert.equal(dbCount, 1);
});

test('SMTP failure and database outage handle gracefully without false success or leaking secrets', async () => {
  const email = 'smtp.fail@ridemesh.test';
  setEmailTransportForTests({
    async sendMail() {
      const err = new Error('EAUTH 535-5.7.8 Username and Password not accepted');
      err.code = 'EAUTH';
      throw err;
    },
  });

  const failRes = await apiRequest('/api/auth/register/passenger', {
    method: 'POST',
    body: {
      fullname: { firstname: 'Fail', lastname: 'Tester' },
      email,
      password: 'password123',
      confirmPassword: 'password123',
    },
  });
  assert.equal(failRes.status, 502);
  assert.equal(failRes.body.code, 'EMAIL_DELIVERY_FAILED');
  assert.equal(failRes.body.pendingToken, undefined);
  assert.ok(!JSON.stringify(failRes.body).includes('EAUTH 535'));

  // No partial user or usable pending OTP left behind
  const pendingCount = await countPendingRows(email);
  assert.equal(pendingCount, 0);

  // Restore mock transport and verify existing captain OTP path still works seamlessly
  resetEmailTransportForTests();
  const cap = await registerCaptain('post_smtp_recovery', { active: false });
  assert.ok(cap.token);

  // Verify database unavailability fails safely with 500/503 and no credential leaks
  if (isPg()) {
    const appPool = getPgPool({ admin: false });
    const origQuery = appPool.query.bind(appPool);
    appPool.query = async () => {
      const err = new Error('Connection terminated ECONNREFUSED postgres://user:pass@localhost:5432');
      err.code = 'ECONNREFUSED';
      throw err;
    };
    try {
      const dbDownRes = await apiRequest('/api/auth/register/passenger', {
        method: 'POST',
        body: {
          fullname: { firstname: 'DbDown', lastname: 'Tester' },
          email: 'dbdown@ridemesh.test',
          password: 'password123',
          confirmPassword: 'password123',
        },
      });
      assert.ok(dbDownRes.status >= 500);
      assert.ok(!JSON.stringify(dbDownRes.body).includes('ECONNREFUSED'));
      assert.ok(!JSON.stringify(dbDownRes.body).includes('postgres://'));
    } finally {
      appPool.query = origQuery;
    }
  } else {
    const origFindOne = userModel.findOne.bind(userModel);
    userModel.findOne = () => {
      throw new Error('MongoNetworkError mongodb://secret:pass@host:27017');
    };
    try {
      const dbDownRes = await apiRequest('/api/auth/register/passenger', {
        method: 'POST',
        body: {
          fullname: { firstname: 'DbDown', lastname: 'Tester' },
          email: 'dbdown@ridemesh.test',
          password: 'password123',
          confirmPassword: 'password123',
        },
      });
      assert.ok(dbDownRes.status >= 500);
      assert.ok(!JSON.stringify(dbDownRes.body).includes('mongodb://'));
    } finally {
      userModel.findOne = origFindOne;
    }
  }
});

test('Validation errors & Express IP/email rate limiting reject invalid payloads cleanly', async () => {
  const mismatchPwd = await apiRequest('/api/auth/register/passenger', {
    method: 'POST',
    body: {
      fullname: { firstname: 'Valid', lastname: 'Name' },
      email: 'bad.confirm@ridemesh.test',
      phone: '+91 9876543210',
      password: 'password123',
      confirmPassword: 'differentPassword',
    },
  });
  assert.equal(mismatchPwd.status, 400);

  const badPhone = await apiRequest('/api/auth/register/passenger', {
    method: 'POST',
    body: {
      fullname: { firstname: 'Valid', lastname: 'Name' },
      email: 'bad.phone@ridemesh.test',
      phone: 'abc',
      password: 'password123',
      confirmPassword: 'password123',
    },
  });
  assert.equal(badPhone.status, 400);

  // Enforce IP+email rate limit (max 12 requests/hour per IP:email) when limiter enabled
  const prevDisable = process.env.DISABLE_RATE_LIMIT;
  process.env.DISABLE_RATE_LIMIT = 'false';
  try {
    const targetEmail = `ratelimit.${Date.now()}@ridemesh.test`;
    let blockedStatus = null;
    for (let i = 0; i < 14; i += 1) {
      const r = await apiRequest('/api/auth/register/passenger', {
        method: 'POST',
        body: {
          fullname: { firstname: 'Rate', lastname: 'Tester' },
          email: targetEmail,
          password: 'password123',
          confirmPassword: 'password123',
        },
      });
      if (r.status === 429 && r.body.code === 'RATE_LIMIT_EXCEEDED') {
        blockedStatus = r.status;
        break;
      }
    }
    assert.equal(blockedStatus, 429);
  } finally {
    process.env.DISABLE_RATE_LIMIT = prevDisable;
  }
});
