/** POST /api/auth/verify: which Magic sign-ins become a session, and under which account id. */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const createCustomToken = vi.fn(async () => 'firebase-token');
const users = { getUserByEmail: vi.fn(), getUserByPhoneNumber: vi.fn(), createUser: vi.fn(), updateUser: vi.fn() };
const magic = { clientId: 'app' as string | null, token: { validate: vi.fn(), decode: vi.fn() }, users: { getMetadataByIssuer: vi.fn() } };
const init = vi.fn(async () => magic);

vi.mock('@magic-sdk/admin', () => ({ Magic: { init: () => init() } }));

vi.mock('@/lib/session', () => ({
  resolveRole: vi.fn(() => 'operator'),
  createSession: vi.fn(async () => 'session_1'),
  signSessionJWT: vi.fn(async () => 'jwt'),
  setSessionCookie: vi.fn(async () => {}),
}));
vi.mock('@/lib/firestore-admin', () => ({
  getOrganizationsByWalletAdmin: vi.fn(async () => []),
}));
vi.mock('@/lib/firebase-admin', () => ({
  adminAuth: () => ({ createCustomToken, ...users }),
}));
vi.mock('@/lib/org-cache', () => ({
  getCachedOrgs: vi.fn(() => null),
  cacheOrgs: vi.fn(),
}));
vi.mock('@/lib/rate-limit-firestore', () => ({
  checkRateLimit: vi.fn(async () => ({ allowed: true, resetTime: 0 })),
  getClientIp: vi.fn(() => '127.0.0.1'),
}));
vi.mock('@/lib/platform-analytics', () => ({ recordLogin: vi.fn(async () => {}) }));
vi.mock('@/lib/mods/runtime', () => ({ emitEvent: vi.fn(async () => {}) }));


const UID = 'Xk3pQ9vLm2RtY7wZb5NcA1sDf8Gh';
const now = () => Math.floor(Date.now() / 1000);
const notFound = Object.assign(new Error('none'), { code: 'auth/user-not-found' });
const account = (over = {}) => ({ uid: UID, disabled: false, emailVerified: true, ...over });
const byEmail = { email: 'A@b.co', phoneNumber: null, oauthProvider: null };

let POST: typeof import('../route').POST;
const post = (body: unknown = { didToken: 'did' }) =>
  POST(new Request('https://swarmprotocol.fun/api/auth/verify', { method: 'POST', body: JSON.stringify(body) }));

beforeEach(async () => {
  vi.resetAllMocks();
  vi.resetModules(); // the Magic client is cached per module
  vi.stubEnv('MAGIC_SECRET_KEY', 'sk_live_test');
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const session = await import('@/lib/session');
  vi.mocked(session.resolveRole).mockReturnValue('operator');
  vi.mocked((await import('@/lib/firestore-admin')).getOrganizationsByWalletAdmin).mockResolvedValue([]);
  const limiter = await import('@/lib/rate-limit-firestore');
  vi.mocked(limiter.checkRateLimit).mockResolvedValue({ allowed: true, resetTime: 0 } as never);
  vi.mocked((await import('@/lib/platform-analytics')).recordLogin).mockResolvedValue(undefined as never);
  vi.mocked((await import('@/lib/mods/runtime')).emitEvent).mockResolvedValue(undefined as never);
  createCustomToken.mockResolvedValue('firebase-token');
  init.mockResolvedValue(magic);
  magic.clientId = 'app';
  magic.token.decode.mockReturnValue(['proof', { iat: now(), iss: 'did:ethr:0x1' }]);
  magic.users.getMetadataByIssuer.mockResolvedValue(byEmail);
  users.getUserByEmail.mockResolvedValue(account());
  users.getUserByPhoneNumber.mockResolvedValue(account());
  users.createUser.mockResolvedValue(account({ uid: 'new' }));
  ({ POST } = await import('../route'));
});
afterEach(() => vi.unstubAllEnvs());

const signedInAs = async (uid: string) => {
  const res = await post();
  expect(res.status).toBe(200);
  expect(await res.json()).toMatchObject({ success: true, session: { address: uid }, firebaseToken: 'firebase-token' });
  expect(createCustomToken).toHaveBeenCalledWith(uid, { role: 'operator' });
};
const refused = async (status: number, body?: unknown) => {
  expect((await post(body)).status).toBe(status);
  expect(createCustomToken).not.toHaveBeenCalled();
};

describe('POST /api/auth/verify', () => {
  it.each([UID, '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU', '0x52908400098527886e0f7030069857d2e4169ee7'])(
    'signs an email in to the account that has it, case intact (%s)', async (uid) => {
      users.getUserByEmail.mockResolvedValue(account({ uid }));
      await signedInAs(uid);
      expect(users.getUserByEmail).toHaveBeenCalledWith('a@b.co');
      expect(users.createUser).not.toHaveBeenCalled();
    });

  it('signs in a phone number', async () => {
    magic.users.getMetadataByIssuer.mockResolvedValue({ email: null, phoneNumber: '+14155550123', oauthProvider: null });
    await signedInAs(UID);
    expect(users.getUserByPhoneNumber).toHaveBeenCalledWith('+14155550123');
  });

  it('creates an account on the first sign-in', async () => {
    users.getUserByEmail.mockRejectedValue(notFound);
    await signedInAs('new');
    expect(users.createUser).toHaveBeenCalledWith({ email: 'a@b.co', emailVerified: true });
  });

  it('uses the account a simultaneous first sign-in made', async () => {
    users.getUserByEmail.mockRejectedValueOnce(notFound);
    users.createUser.mockRejectedValue(Object.assign(new Error('taken'), { code: 'auth/email-already-exists' }));
    await signedInAs(UID);
  });

  it('does not reuse a Firebase user who never proved the email', async () => {
    users.getUserByEmail.mockResolvedValue(account({ uid: 'Squatter', emailVerified: false }));
    await signedInAs('new');
    expect(users.updateUser).toHaveBeenCalledWith('Squatter', { email: 'unverified-squatter@example.invalid' });
  });

  it('refuses a token Magic says is invalid', async () => {
    magic.token.validate.mockImplementation(() => { throw new Error('ERROR_AUDIENCE_MISMATCH'); });
    await refused(401);
  });
  it('refuses an old token, however long its lifespan', async () => {
    magic.token.decode.mockReturnValue(['proof', { iat: now() - 3600, iss: 'did:ethr:0x1' }]);
    await refused(401);
  });
  it.each([
    ['a social login', { ...byEmail, oauthProvider: 'google' }],
    ['a user with no email or phone', { ...byEmail, email: null }],
  ])('refuses %s', async (_name, metadata) => {
    magic.users.getMetadataByIssuer.mockResolvedValue(metadata);
    await refused(401);
  });
  it('refuses a disabled account', async () => {
    users.getUserByEmail.mockResolvedValue(account({ disabled: true }));
    await refused(401);
  });
  it('refuses to run without a client id, which would accept other apps\' tokens', async () => {
    magic.clientId = null;
    await refused(503);
  });
  it('recovers after Magic was unreachable', async () => {
    init.mockRejectedValueOnce(new Error('network'));
    expect((await post()).status).toBe(503);
    await signedInAs(UID);
  });
  it('refuses the old bodies', async () => {
    await refused(400, { idToken: 'firebase' });
    await refused(400, { payload: { address: '0x1' }, signature: 'sig' });
  });
});
