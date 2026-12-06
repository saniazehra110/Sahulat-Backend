import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import { runInTransaction } from '../config/db.js';
import { env } from '../config/env.js';
import { sanitizeProviderProfileForViewer } from '../middleware/auth.js';
import { ProviderAvailability } from '../models/ProviderAvailability.js';
import { ProviderProfile } from '../models/ProviderProfile.js';
import { RefreshSession } from '../models/RefreshSession.js';
import { User } from '../models/User.js';
import { Wallet } from '../models/Wallet.js';
import { clearRefreshCookie, setRefreshCookie } from '../utils/cookies.js';
import {
  ConflictError,
  ForbiddenError,
  UnauthorizedError,
} from '../utils/errors.js';
import {
  hashToken,
  parseDurationMs,
  signAccessToken,
  signRefreshToken,
  timingSafeEqualStrings,
  verifyRefreshToken,
} from '../utils/jwt.js';
import {
  validateAdminSignupInput,
  validateLoginInput,
  validateSignupInput,
} from '../utils/sanitize.js';

const BCRYPT_SALT_ROUNDS = 12;

export function sanitizeUser(user) {
  if (!user) return null;
  const plain = typeof user.toObject === 'function' ? user.toObject() : { ...user };
  delete plain.passwordHash;
  return plain;
}

const defaultStore = {
  runTx: (work) => runInTransaction(work),
  findUserByEmail: (email, includePassword = false) => {
    const query = User.findOne({ email });
    return includePassword ? query.select('+passwordHash') : query;
  },
  findUserById: (id) => User.findById(id).select('-passwordHash'),
  createUser: (data, session) => User.create([data], { session }).then(([doc]) => doc),
  createWallet: (data, session) => Wallet.create([data], { session }).then(([doc]) => doc),
  createProviderProfile: (data, session) =>
    ProviderProfile.create([data], { session }).then(([doc]) => doc),
  createProviderAvailability: (data, session) =>
    ProviderAvailability.create([data], { session }).then(([doc]) => doc),
  findProviderProfileByUserId: (userId) => ProviderProfile.findOne({ userId }),
  createRefreshSession: (data, session) =>
    session
      ? RefreshSession.create([data], { session }).then(([doc]) => doc)
      : RefreshSession.create(data),
  findRefreshSessionByHash: (tokenHash) => RefreshSession.findOne({ tokenHash }),
  revokeRefreshSessionIfActive: (sessionId, replacedByHash, session) =>
    RefreshSession.findOneAndUpdate(
      { _id: sessionId, revokedAt: null },
      { $set: { revokedAt: new Date(), replacedByHash } },
      { new: true, session }
    ),
  revokeRefreshSessionByHash: (tokenHash) =>
    RefreshSession.findOneAndUpdate(
      { tokenHash, revokedAt: null },
      { $set: { revokedAt: new Date() } }
    ),
  revokeRefreshFamily: (familyId) =>
    RefreshSession.updateMany(
      { familyId, revokedAt: null },
      { $set: { revokedAt: new Date() } }
    ),
  revokeAllUserSessions: (userId) =>
    RefreshSession.updateMany(
      { userId, revokedAt: null },
      { $set: { revokedAt: new Date() } }
    ),
};

export function createAuthController(store = defaultStore) {
  async function issueSessionTokens(user, req, res, session = null, existingFamilyId = null) {
    const familyId = existingFamilyId || crypto.randomUUID();
    const jti = crypto.randomUUID();
    const accessToken = signAccessToken(user);
    const rawRefreshToken = signRefreshToken({ userId: user._id, familyId, jti });
    const tokenHash = hashToken(rawRefreshToken);
    const expiresAt = new Date(Date.now() + parseDurationMs(env.jwtRefreshExpires));

    await store.createRefreshSession(
      {
        userId: user._id,
        tokenHash,
        familyId,
        expiresAt,
        userAgent: String(req.get('user-agent') || '').slice(0, 300),
      },
      session
    );

    setRefreshCookie(res, req, rawRefreshToken);
    return { accessToken };
  }

  return {
    async signup(req, res, next) {
      try {
        const { fullName, email, password, role, phone, city } = validateSignupInput(req.body);
        const existing = await store.findUserByEmail(email, false);
        if (existing) {
          throw new ConflictError('An account with this email already exists');
        }

        const passwordHash = await bcrypt.hash(password, BCRYPT_SALT_ROUNDS);

        const result = await store.runTx(async (session) => {
          const user = await store.createUser(
            { fullName, email, phone, passwordHash, role, city },
            session
          );

          await store.createWallet({ userId: user._id, role: user.role }, session);

          if (role === 'provider') {
            await store.createProviderProfile(
              {
                userId: user._id,
                serviceCities: [city],
                verificationStatus: 'pending',
              },
              session
            );
            await store.createProviderAvailability({ providerId: user._id }, session);
          }

          const { accessToken } = await issueSessionTokens(user, req, res, session);
          return { accessToken, user: sanitizeUser(user) };
        });

        return res.status(201).json(result);
      } catch (err) {
        return next(err);
      }
    },

    async adminSignup(req, res, next) {
      try {
        const { fullName, email, password, phone, city, adminInviteCode } =
          validateAdminSignupInput(req.body);

        if (!env.adminInviteCode || !timingSafeEqualStrings(adminInviteCode, env.adminInviteCode)) {
          throw new ForbiddenError('Invalid or missing admin invitation code');
        }

        const existing = await store.findUserByEmail(email, false);
        if (existing) {
          throw new ConflictError('An account with this email already exists');
        }

        const passwordHash = await bcrypt.hash(password, BCRYPT_SALT_ROUNDS);

        const result = await store.runTx(async (session) => {
          const user = await store.createUser(
            { fullName, email, phone, passwordHash, role: 'admin', city },
            session
          );
          await store.createWallet({ userId: user._id, role: 'admin' }, session);
          const { accessToken } = await issueSessionTokens(user, req, res, session);
          return { accessToken, user: sanitizeUser(user) };
        });

        return res.status(201).json(result);
      } catch (err) {
        return next(err);
      }
    },

    async login(req, res, next) {
      try {
        const { email, password } = validateLoginInput(req.body);
        const user = await store.findUserByEmail(email, true);
        if (!user) {
          throw new UnauthorizedError('Invalid email or password');
        }

        const passwordMatch = await bcrypt.compare(password, user.passwordHash);
        if (!passwordMatch) {
          throw new UnauthorizedError('Invalid email or password');
        }

        if (!user.isActive) {
          throw new ForbiddenError('Account has been deactivated');
        }

        const { accessToken } = await issueSessionTokens(user, req, res);
        return res.status(200).json({
          accessToken,
          user: sanitizeUser(user),
        });
      } catch (err) {
        return next(err);
      }
    },

    async session(req, res) {
      res.set('Cache-Control', 'no-store');
      return res.status(200).json({
        hasSession: Boolean(req.cookies?.sahulat_refresh),
      });
    },

    async refresh(req, res, next) {
      try {
        const rawRefreshToken = req.cookies?.sahulat_refresh;
        if (!rawRefreshToken) {
          clearRefreshCookie(res, req);
          throw new UnauthorizedError('Refresh session cookie is missing');
        }

        let payload;
        try {
          payload = verifyRefreshToken(rawRefreshToken);
        } catch (err) {
          clearRefreshCookie(res, req);
          throw err;
        }

        const tokenHash = hashToken(rawRefreshToken);
        const existingSession = await store.findRefreshSessionByHash(tokenHash);

        if (!existingSession) {
          clearRefreshCookie(res, req);
          throw new UnauthorizedError('Refresh session is not recognized');
        }

        // Token-family reuse detection: revoked refresh token presented again
        if (existingSession.revokedAt !== null) {
          await store.revokeRefreshFamily(existingSession.familyId);
          clearRefreshCookie(res, req);
          const reuseErr = new UnauthorizedError(
            'Refresh token reuse detected; session family revoked'
          );
          reuseErr.code = 'REFRESH_TOKEN_REUSE_DETECTED';
          throw reuseErr;
        }

        if (new Date(existingSession.expiresAt).getTime() <= Date.now()) {
          clearRefreshCookie(res, req);
          throw new UnauthorizedError('Refresh session has expired');
        }

        const user = await store.findUserById(payload.sub);
        if (!user || !user.isActive) {
          await store.revokeRefreshFamily(existingSession.familyId);
          clearRefreshCookie(res, req);
          throw new UnauthorizedError('Account is unavailable or inactive');
        }

        const jti = crypto.randomUUID();
        const newRefreshToken = signRefreshToken({
          userId: user._id,
          familyId: existingSession.familyId,
          jti,
        });
        const newTokenHash = hashToken(newRefreshToken);
        const newExpiresAt = new Date(Date.now() + parseDurationMs(env.jwtRefreshExpires));

        const rotated = await store.runTx(async (session) => {
          const revokedOld = await store.revokeRefreshSessionIfActive(
            existingSession._id,
            newTokenHash,
            session
          );
          if (!revokedOld) {
            return null;
          }

          await store.createRefreshSession(
            {
              userId: user._id,
              tokenHash: newTokenHash,
              familyId: existingSession.familyId,
              expiresAt: newExpiresAt,
              userAgent: String(req.get('user-agent') || '').slice(0, 300),
            },
            session
          );

          return true;
        });

        if (!rotated) {
          await store.revokeRefreshFamily(existingSession.familyId);
          clearRefreshCookie(res, req);
          const raceErr = new UnauthorizedError(
            'Concurrent refresh token reuse detected; session family revoked'
          );
          raceErr.code = 'REFRESH_TOKEN_REUSE_DETECTED';
          throw raceErr;
        }

        setRefreshCookie(res, req, newRefreshToken);
        const accessToken = signAccessToken(user);

        return res.status(200).json({
          accessToken,
          user: sanitizeUser(user),
        });
      } catch (err) {
        return next(err);
      }
    },

    async logout(req, res, next) {
      try {
        const rawRefreshToken = req.cookies?.sahulat_refresh;
        if (rawRefreshToken) {
          await store.revokeRefreshSessionByHash(hashToken(rawRefreshToken));
        }
        clearRefreshCookie(res, req);
        return res.status(200).json({ message: 'Logged out successfully' });
      } catch (err) {
        return next(err);
      }
    },

    async logoutAll(req, res, next) {
      try {
        await store.revokeAllUserSessions(req.user._id);
        clearRefreshCookie(res, req);
        return res.status(200).json({ message: 'All active sessions revoked' });
      } catch (err) {
        return next(err);
      }
    },

    async me(req, res, next) {
      try {
        const user = sanitizeUser(req.user);
        let providerProfile = null;
        if (user.role === 'provider') {
          const rawProfile = await store.findProviderProfileByUserId(user._id);
          providerProfile = sanitizeProviderProfileForViewer(rawProfile, user.role);
        }
        return res.status(200).json({ user, providerProfile });
      } catch (err) {
        return next(err);
      }
    },
  };
}

export const authController = createAuthController();
