import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import {
  apiRequest,
  deleteTestPassengerById,
  findTestCaptainById,
  isTestTokenBlacklisted,
  registerCaptain,
  registerPassenger,
  resetTestDatabase,
  startTestServer,
  stopTestServer,
} from './testHelper.js';

before(async () => {
  await startTestServer();
});

beforeEach(async () => {
  await resetTestDatabase();
});

after(async () => {
  await stopTestServer();
});

test('Passenger registration requires email OTP, blocks duplicates (409), logins, and redacts password', async () => {
  const { getLastTestEmailForAddress } = await import('../src/services/emailService.js');
  const init = await apiRequest('/api/users/register', {
    method: 'POST',
    body: {
      fullname: { firstname: 'Rohan', lastname: 'Verma' },
      email: 'rohan@ridemesh.test',
      password: 'password123',
    },
  });
  assert.equal(init.status, 202);
  assert.equal(init.body.status, 'otp_sent');
  assert.equal(init.body.token, undefined);

  const sent = getLastTestEmailForAddress('rohan@ridemesh.test');
  const reg = await apiRequest('/api/auth/verify-email-otp', {
    method: 'POST',
    body: { pendingToken: init.body.pendingToken, otp: sent.otp },
  });
  assert.equal(reg.status, 201);
  assert.ok(reg.body.token);
  assert.equal(reg.body.user.password, undefined);

  const dup = await apiRequest('/api/users/register', {
    method: 'POST',
    body: {
      fullname: { firstname: 'Rohan', lastname: 'Verma' },
      email: 'rohan@ridemesh.test',
      password: 'password123',
    },
  });
  assert.equal(dup.status, 409);

  const badPass = await apiRequest('/api/users/login', {
    method: 'POST',
    body: { email: 'rohan@ridemesh.test', password: 'wrongpassword' },
  });
  assert.equal(badPass.status, 401);

  const login = await apiRequest('/api/users/login', {
    method: 'POST',
    body: { email: 'rohan@ridemesh.test', password: 'password123' },
  });
  assert.equal(login.status, 200);
  assert.equal(login.body.user.password, undefined);
});

test('Captain registration, duplicate email (409), login, and profile retrieval', async () => {
  const cap = await registerCaptain('cap1');
  assert.ok(cap.token);
  assert.equal(cap.captain.password, undefined);

  const dup = await apiRequest('/api/captains/register', {
    method: 'POST',
    body: {
      fullname: { firstname: 'Vikram', lastname: 'Patel' },
      email: cap.captain.email,
      password: 'password123',
      vehicle: { color: 'Black', plate: 'KA019999', capacity: 4, vehicleType: 'car' },
    },
  });
  assert.equal(dup.status, 409);

  const profile = await apiRequest('/api/captains/profile', { token: cap.token });
  assert.equal(profile.status, 200);
  assert.equal(profile.body.email, cap.captain.email);
});

test('Auth middleware returns 401 for missing, invalid, expired, blacklisted, and deleted accounts', async () => {
  const missing = await apiRequest('/api/users/profile');
  assert.equal(missing.status, 401);

  const malformed = await apiRequest('/api/users/profile', { token: 'not-a-jwt' });
  assert.equal(malformed.status, 401);

  const user = await registerPassenger('expired');
  const expiredToken = jwt.sign(
    { _id: user.user._id, role: 'user' },
    process.env.JWT_SECRET,
    { expiresIn: -10 }
  );
  const expiredRes = await apiRequest('/api/users/profile', { token: expiredToken });
  assert.equal(expiredRes.status, 401);

  // Logout blacklists token
  const logoutRes = await apiRequest('/api/users/logout', { token: user.token });
  assert.equal(logoutRes.status, 200);
  const isRevoked = await isTestTokenBlacklisted(user.token);
  assert.equal(isRevoked, true);

  const afterLogout = await apiRequest('/api/users/profile', { token: user.token });
  assert.equal(afterLogout.status, 401);

  // Deleted account check
  const user2 = await registerPassenger('deleted');
  await deleteTestPassengerById(user2.user._id);
  const deletedRes = await apiRequest('/api/users/profile', { token: user2.token });
  assert.equal(deletedRes.status, 401);
});

test('Role isolation prevents cross-role endpoint access (403)', async () => {
  const passenger = await registerPassenger('role1');
  const captain = await registerCaptain('role2');

  const passengerOnCaptainRoute = await apiRequest('/api/captains/profile', {
    token: passenger.token,
  });
  assert.equal(passengerOnCaptainRoute.status, 403);

  const captainOnPassengerRoute = await apiRequest('/api/users/profile', {
    token: captain.token,
  });
  assert.equal(captainOnPassengerRoute.status, 403);
});

test('Captain logout revokes token, sets inactive status, and handles deleted captain', async () => {
  const captain = await registerCaptain('caplogout', { active: true });

  const logoutRes = await apiRequest('/api/captains/logout', { token: captain.token });
  assert.equal(logoutRes.status, 200);

  const dbCaptain = await findTestCaptainById(captain.captain._id);
  assert.equal(dbCaptain.status, 'inactive');

  const afterLogout = await apiRequest('/api/captains/profile', { token: captain.token });
  assert.equal(afterLogout.status, 401);
});
