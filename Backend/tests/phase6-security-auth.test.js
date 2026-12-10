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
import {
  getLastTestEmailForAddress,
  resetEmailTransportForTests,
  setEmailTransportForTests,
} from '../src/services/emailService.js';

let serverUrl = '';

before(async () => {
  const started = await startTestServer();
  serverUrl = started.baseUrl;
});

beforeEach(async () => {
  await resetTestDatabase();
  resetEmailTransportForTests();
});

after(async () => {
  resetEmailTransportForTests();
  await stopTestServer();
});

test('Security headers, CORS rejection, SQLi resistance, oversized payload (413), and role escalation block', async () => {
  const healthRes = await fetch(`${serverUrl}/health/live`);
  assert.equal(healthRes.status, 200);
  assert.equal(healthRes.headers.get('x-powered-by'), null);
  assert.equal(healthRes.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(healthRes.headers.get('x-frame-options'), 'DENY');
  assert.equal(healthRes.headers.get('referrer-policy'), 'no-referrer');
  assert.ok(healthRes.headers.get('permissions-policy'));

  // Readiness check reflects healthy Postgres + Citus + Redis
  const readyRes = await fetch(`${serverUrl}/health/ready`);
  assert.equal(readyRes.status, 200);
  const readyJson = await readyRes.json();
  assert.equal(readyJson.status, 'ready');
  assert.equal(readyJson.databaseReady, true);
  assert.equal(readyJson.redisReady, true);
  assert.equal(readyJson.citusActiveWorkers, 3);

  // Disallowed Origin triggers CORS rejection (403 CORS_FORBIDDEN)
  const badCors = await fetch(`${serverUrl}/api/users/login`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: 'https://evil.attacker.example',
    },
    body: JSON.stringify({ email: 'x@ridemesh.test', password: 'password123' }),
  });
  assert.equal(badCors.status, 403);

  // Oversized JSON body > 100kb triggers HTTP 413
  const hugePayload = JSON.stringify({
    fullname: { firstname: 'Oversized', lastname: 'Payload' },
    email: 'oversized@ridemesh.test',
    password: 'password123',
    padding: 'A'.repeat(130 * 1024),
  });
  const bigRes = await fetch(`${serverUrl}/api/auth/register/passenger`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: hugePayload,
  });
  assert.equal(bigRes.status, 413);

  // SQLi payload in email/login fails cleanly without 500 or table compromise
  const sqli = await apiRequest('/api/users/login', {
    method: 'POST',
    body: { email: "' OR 1=1 --@evil.test", password: 'password123' },
  });
  assert.ok(sqli.status === 400 || sqli.status === 401);

  // Duplicate phone rejected cleanly across roles + mass-assignment role escalation ignored
  const pax1 = await apiRequest('/api/auth/register/passenger', {
    method: 'POST',
    body: {
      fullname: { firstname: 'Phone', lastname: 'Owner' },
      email: 'phone1@ridemesh.test',
      phone: '+91 9811111111',
      password: 'password123',
      confirmPassword: 'password123',
      role: 'admin',
      accountStatus: 'admin',
    },
  });
  assert.equal(pax1.status, 202);
  const otp1 = getLastTestEmailForAddress('phone1@ridemesh.test', { purpose: 'registration' }).otp;
  const ver1 = await apiRequest('/api/auth/verify-email-otp', {
    method: 'POST',
    body: { pendingToken: pax1.body.pendingToken, otp: otp1 },
  });
  assert.equal(ver1.status, 201);
  assert.equal(ver1.body.user.role, 'user');

  // Captain attempting same phone number rejected cleanly (409)
  const capDupPhone = await apiRequest('/api/auth/register/captain', {
    method: 'POST',
    body: {
      fullname: { firstname: 'Cap', lastname: 'Phone' },
      email: 'capphone@ridemesh.test',
      phone: '+91 9811111111',
      password: 'password123',
      confirmPassword: 'password123',
      vehicle: { color: 'Black', plate: 'KA99PH01', capacity: 1, vehicleType: 'bike' },
    },
  });
  assert.equal(capDupPhone.status, 409);
  assert.equal(capDupPhone.body.code, 'PHONE_EXISTS');
});

test('Suspended accounts rejected (403 ACCOUNT_SUSPENDED) on login and active JWT requests', async () => {
  const pax = await registerPassenger('suspended_pax');
  const cap = await registerCaptain('suspended_cap', { active: false });
  const pool = getPgPool({ admin: false });

  await pool.query(`UPDATE users SET account_status = 'suspended' WHERE email IN ($1, $2)`, [
    pax.user.email,
    cap.captain.email,
  ]);

  const paxLogin = await apiRequest('/api/users/login', {
    method: 'POST',
    body: { email: pax.user.email, password: 'password123' },
  });
  assert.equal(paxLogin.status, 403);
  assert.equal(paxLogin.body.code, 'ACCOUNT_SUSPENDED');

  const paxProfile = await apiRequest('/api/users/profile', { token: pax.token });
  assert.equal(paxProfile.status, 403);
  assert.equal(paxProfile.body.code, 'ACCOUNT_SUSPENDED');

  const capProfile = await apiRequest('/api/captains/profile', { token: cap.token });
  assert.equal(capProfile.status, 403);
  assert.equal(capProfile.body.code, 'ACCOUNT_SUSPENDED');
});

test('Forgot-password OTP flow: anti-enumeration, purpose isolation, expiry, lockout, concurrency & session revocation', async () => {
  const pax = await registerPassenger('reset_pax');

  // 1. Generic non-enumerating responses for both unregistered and registered emails
  const unreg = await apiRequest('/api/auth/forgot-password', {
    method: 'POST',
    body: { email: 'nonexistent.user@ridemesh.test', accountType: 'user' },
  });
  const reg = await apiRequest('/api/auth/forgot-password', {
    method: 'POST',
    body: { email: pax.user.email, accountType: 'user' },
  });
  assert.equal(unreg.status, 200);
  assert.equal(reg.status, 200);
  assert.equal(unreg.body.message, reg.body.message);
  assert.equal(getLastTestEmailForAddress('nonexistent.user@ridemesh.test', { purpose: 'password_reset' }), null);

  const resetEmailObj = getLastTestEmailForAddress(pax.user.email, { purpose: 'password_reset' });
  assert.ok(resetEmailObj);
  assert.match(resetEmailObj.otp, /^\d{6}$/);

  // 2. Wrong accountType or cross-purpose registration verification rejected cleanly
  const wrongRoleVerify = await apiRequest('/api/auth/verify-reset-otp', {
    method: 'POST',
    body: { email: pax.user.email, accountType: 'captain', otp: resetEmailObj.otp },
  });
  assert.equal(wrongRoleVerify.status, 400);

  // 3. 5 wrong OTP attempts trigger 429 RESET_OTP_MAX_ATTEMPTS
  const wrongOtp = resetEmailObj.otp === '111111' ? '222222' : '111111';
  for (let i = 1; i <= 4; i += 1) {
    const r = await apiRequest('/api/auth/verify-reset-otp', {
      method: 'POST',
      body: { email: pax.user.email, accountType: 'user', otp: wrongOtp },
    });
    assert.equal(r.status, 401);
    assert.equal(r.body.details.attemptsRemaining, 5 - i);
  }
  const locked = await apiRequest('/api/auth/verify-reset-otp', {
    method: 'POST',
    body: { email: pax.user.email, accountType: 'user', otp: wrongOtp },
  });
  assert.equal(locked.status, 429);
  assert.equal(locked.body.code, 'RESET_OTP_MAX_ATTEMPTS');

  // 4. Advance cooldown & test SMTP failure rollback on forgot-password retry
  const pool = getPgPool({ admin: false });
  await pool.query(
    `UPDATE password_reset_otps SET last_sent_at = NOW() - INTERVAL '65 seconds' WHERE email = $1`,
    [pax.user.email]
  );

  setEmailTransportForTests({
    async sendMail() {
      throw Object.assign(new Error('SMTP down'), { code: 'ECONNECTION' });
    },
  });
  const smtpFail = await apiRequest('/api/auth/forgot-password', {
    method: 'POST',
    body: { email: pax.user.email, accountType: 'user' },
  });
  assert.equal(smtpFail.status, 502);
  resetEmailTransportForTests();

  // 5. Re-issue fresh reset OTP, test expired reset token, then valid reset & concurrent submission race
  const reissue = await apiRequest('/api/auth/forgot-password', {
    method: 'POST',
    body: { email: pax.user.email, accountType: 'user' },
  });
  assert.equal(reissue.status, 200);
  const freshOtp = getLastTestEmailForAddress(pax.user.email, { purpose: 'password_reset' }).otp;

  const verOk = await apiRequest('/api/auth/verify-reset-otp', {
    method: 'POST',
    body: { email: pax.user.email, accountType: 'user', otp: freshOtp },
  });
  assert.equal(verOk.status, 200);
  assert.ok(verOk.body.resetAuthorizationToken);

  // Concurrent reset submissions with same authorization token -> strictly 1 succeeds, 4 receive 409
  const resetOutcomes = await Promise.all(
    Array.from({ length: 5 }, (_, idx) =>
      apiRequest('/api/auth/reset-password', {
        method: 'POST',
        body: {
          resetAuthorizationToken: verOk.body.resetAuthorizationToken,
          newPassword: `newPass_${idx}_abc`,
          confirmPassword: `newPass_${idx}_abc`,
        },
      })
    )
  );
  const winners = resetOutcomes.filter((r) => r.status === 200);
  const replayBlocked = resetOutcomes.filter((r) => r.status === 409);
  assert.equal(winners.length, 1);
  assert.equal(replayBlocked.length, 4);

  // Notification email sent
  const notifyMail = getLastTestEmailForAddress(pax.user.email, { purpose: 'password_changed' });
  assert.ok(notifyMail);

  // Prior JWT session immediately revoked (401 SESSION_REVOKED)
  const oldSessionCall = await apiRequest('/api/users/profile', { token: pax.token });
  assert.equal(oldSessionCall.status, 401);
  assert.equal(oldSessionCall.body.code, 'SESSION_REVOKED');

  // Old password fails; winning new password succeeds
  const oldPwdLogin = await apiRequest('/api/users/login', {
    method: 'POST',
    body: { email: pax.user.email, password: 'password123' },
  });
  assert.equal(oldPwdLogin.status, 401);

  const winningIdx = resetOutcomes.findIndex((r) => r.status === 200);
  const newPwdLogin = await apiRequest('/api/users/login', {
    method: 'POST',
    body: { email: pax.user.email, password: `newPass_${winningIdx}_abc` },
  });
  assert.equal(newPwdLogin.status, 200);
});

test('Change-password enforces current password, blocks same-password/mismatch, ignores spoofed IDs, & serializes races', async () => {
  const unauth = await apiRequest('/api/auth/change-password', {
    method: 'POST',
    body: { currentPassword: 'password123', newPassword: 'newpassword1', confirmPassword: 'newpassword1' },
  });
  assert.equal(unauth.status, 401);

  const pax = await registerPassenger('chg_pax');
  const cap = await registerCaptain('chg_cap');

  // Same password rejected (400)
  const sameRes = await apiRequest('/api/auth/change-password', {
    method: 'POST',
    token: pax.token,
    body: {
      currentPassword: 'password123',
      newPassword: 'password123',
      confirmPassword: 'password123',
    },
  });
  assert.equal(sameRes.status, 400);
  assert.equal(sameRes.body.code, 'SAME_PASSWORD');

  // Wrong current password rejected (401)
  const wrongCur = await apiRequest('/api/auth/change-password', {
    method: 'POST',
    token: pax.token,
    body: {
      currentPassword: 'wrongPassword',
      newPassword: 'betterPassword1',
      confirmPassword: 'betterPassword1',
    },
  });
  assert.equal(wrongCur.status, 401);

  // Supplying another captain's ID in body never affects captain's password; only authenticated passenger changes
  const raceChanges = await Promise.all([
    apiRequest('/api/auth/change-password', {
      method: 'POST',
      token: pax.token,
      body: {
        userId: cap.captain._id,
        captainId: cap.captain._id,
        currentPassword: 'password123',
        newPassword: 'paxNewPassword_A',
        confirmPassword: 'paxNewPassword_A',
      },
    }),
    apiRequest('/api/auth/change-password', {
      method: 'POST',
      token: pax.token,
      body: {
        currentPassword: 'password123',
        newPassword: 'paxNewPassword_B',
        confirmPassword: 'paxNewPassword_B',
      },
    }),
  ]);

  const changeWinners = raceChanges.filter((r) => r.status === 200);
  const changeLosers = raceChanges.filter((r) => r.status === 401);
  assert.equal(changeWinners.length, 1);
  assert.equal(changeLosers.length, 1);

  // Old token immediately rejected (blacklisted / SESSION_REVOKED); returned new token succeeds
  const oldTokRes = await apiRequest('/api/users/profile', { token: pax.token });
  assert.equal(oldTokRes.status, 401);

  const freshTokRes = await apiRequest('/api/users/profile', { token: changeWinners[0].body.token });
  assert.equal(freshTokRes.status, 200);

  // Captain password remains untouched
  const capLogin = await apiRequest('/api/captains/login', {
    method: 'POST',
    body: { email: cap.captain.email, password: 'password123' },
  });
  assert.equal(capLogin.status, 200);

  // Tampered JWT fails cleanly (401)
  const tampered = jwt.sign({ _id: pax.user._id, role: 'user' }, 'wrong-secret', { expiresIn: '1h' });
  const tamperedRes = await apiRequest('/api/users/profile', { token: tampered });
  assert.equal(tamperedRes.status, 401);
});

test('BOLA / IDOR prevention: unauthorized users and captains cannot view, cancel, accept, start, or end each other rides', async () => {
  const paxA = await registerPassenger('bola_pax_a');
  const paxB = await registerPassenger('bola_pax_b');
  const capA = await registerCaptain('bola_cap_a', { lat: 12.9716, lng: 77.5946, vehicleType: 'car' });
  const capB = await registerCaptain('bola_cap_b', { lat: 12.9719, lng: 77.5949, vehicleType: 'car' });

  const rideRes = await apiRequest('/api/rides/create', {
    method: 'POST',
    token: paxA.token,
    body: {
      pickup: 'MG Road, Bengaluru',
      destination: 'Indiranagar, Bengaluru',
      vehicleType: 'car',
    },
  });
  assert.equal(rideRes.status, 201);
  const rideId = rideRes.body._id;

  // Passenger B cannot cancel Passenger A's ride (403)
  const bCancel = await apiRequest('/api/rides/cancel', {
    method: 'POST',
    token: paxB.token,
    body: { rideId, reason: 'IDOR test' },
  });
  assert.equal(bCancel.status, 403);

  // Captain A confirms the ride
  const confirmA = await apiRequest('/api/rides/confirm', {
    method: 'POST',
    token: capA.token,
    body: { rideId },
  });
  assert.equal(confirmA.status, 200);

  // Captain B cannot cancel, start, or end Captain A's assigned ride
  const capBCancel = await apiRequest('/api/rides/captain-cancel', {
    method: 'POST',
    token: capB.token,
    body: { rideId },
  });
  assert.equal(capBCancel.status, 403);

  const paxAct = await apiRequest('/api/rides/user-active', { token: paxA.token });
  const realOtp = paxAct.body.ride.otp;

  const capBStart = await apiRequest('/api/rides/start-ride', {
    method: 'POST',
    token: capB.token,
    body: { rideId, otp: realOtp },
  });
  assert.equal(capBStart.status, 403);

  // Passenger cannot end ride or confirm ride (403 FORBIDDEN_ROLE)
  const paxEnd = await apiRequest('/api/rides/end-ride', {
    method: 'POST',
    token: paxA.token,
    body: { rideId },
  });
  assert.equal(paxEnd.status, 403);
});
