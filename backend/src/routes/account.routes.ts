import { Router, type Request, type Response } from 'express';
import crypto from 'node:crypto';
import { neon } from '@neondatabase/serverless';
import { logger } from '../core/logger';

const router = Router();

const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const TOKEN_TTL_MS = 30 * 60 * 1000;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const USERNAME_REGEX = /^[a-z0-9_]{3,24}$/;

let schemaReadyPromise: Promise<void> | null = null;

function getSql() {
    const dbUrl = String(process.env.DATABASE_URL || '').trim();
    if (!dbUrl) return null;
    return neon(dbUrl);
}

async function ensureSchema() {
    const sql = getSql();
    if (!sql) return null;
    if (!schemaReadyPromise) {
        schemaReadyPromise = (async () => {
            await sql`
                CREATE TABLE IF NOT EXISTS yorumi_accounts (
                    id TEXT PRIMARY KEY,
                    email TEXT UNIQUE NOT NULL,
                    email_verified BOOLEAN NOT NULL DEFAULT FALSE,
                    password_hash TEXT NOT NULL,
                    username TEXT UNIQUE NOT NULL,
                    display_name TEXT NOT NULL,
                    avatar_url TEXT,
                    banner_url TEXT,
                    bio TEXT DEFAULT '',
                    accent_color TEXT,
                    discord_id TEXT UNIQUE,
                    discord_username TEXT,
                    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
                )
            `;
            await sql`
                CREATE TABLE IF NOT EXISTS yorumi_sessions (
                    token_hash TEXT PRIMARY KEY,
                    account_id TEXT NOT NULL REFERENCES yorumi_accounts(id) ON DELETE CASCADE,
                    expires_at TIMESTAMPTZ NOT NULL,
                    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
                )
            `;
            await sql`
                CREATE TABLE IF NOT EXISTS yorumi_account_tokens (
                    token_hash TEXT PRIMARY KEY,
                    account_id TEXT NOT NULL REFERENCES yorumi_accounts(id) ON DELETE CASCADE,
                    kind TEXT NOT NULL,
                    expires_at TIMESTAMPTZ NOT NULL,
                    used_at TIMESTAMPTZ,
                    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
                )
            `;
            await sql`
                CREATE TABLE IF NOT EXISTS yorumi_account_sync (
                    account_id TEXT PRIMARY KEY REFERENCES yorumi_accounts(id) ON DELETE CASCADE,
                    payload JSONB NOT NULL DEFAULT '{}'::jsonb,
                    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
                )
            `;
        })().catch((err) => {
            schemaReadyPromise = null;
            throw err;
        });
    }
    await schemaReadyPromise;
    return sql;
}

function hashPassword(password: string): string {
    const salt = crypto.randomBytes(16).toString('hex');
    const derived = crypto.scryptSync(password, salt, 64).toString('hex');
    return `scrypt:${salt}:${derived}`;
}

function verifyPassword(password: string, stored: string): boolean {
    const parts = stored.split(':');
    if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
    const [, salt, expectedHex] = parts;
    const actual = crypto.scryptSync(password, salt, 64);
    const expected = Buffer.from(expectedHex, 'hex');
    if (actual.length !== expected.length) return false;
    return crypto.timingSafeEqual(actual, expected);
}

function hashToken(raw: string): string {
    return crypto.createHash('sha256').update(raw).digest('hex');
}

function formatPublicAccount(row: Record<string, unknown>) {
    return {
        id: String(row.id),
        email: String(row.email),
        emailVerified: Boolean(row.email_verified),
        username: String(row.username),
        displayName: String(row.display_name),
        avatarUrl: row.avatar_url ? String(row.avatar_url) : null,
        bannerUrl: row.banner_url ? String(row.banner_url) : null,
        bio: row.bio ? String(row.bio) : '',
        accentColor: row.accent_color ? String(row.accent_color) : null,
        discordId: row.discord_id ? String(row.discord_id) : null,
        discordUsername: row.discord_username ? String(row.discord_username) : null,
        createdAt: row.created_at ? String(row.created_at) : undefined,
    };
}

async function sendAuthEmail(to: string, subject: string, html: string): Promise<boolean> {
    const apiKey = String(process.env.RESEND_API_KEY || '').trim();
    const from = String(process.env.EMAIL_FROM || 'Yorumi <noreply@yorumi.cloud>').trim();
    if (!apiKey) return false;
    try {
        const res = await fetch('https://api.resend.com/emails', {
            method: 'POST',
            headers: {
                Authorization: `Bearer ${apiKey}`,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({ from, to: [to], subject, html }),
        });
        return res.ok;
    } catch (err) {
        logger.warn('Failed to send auth email via Resend:', err);
        return false;
    }
}

async function requireSession(req: Request, res: Response) {
    const sql = await ensureSchema();
    if (!sql) {
        res.status(503).json({
            success: false,
            error: 'Account backend requires DATABASE_URL configuration.',
        });
        return null;
    }
    const authHeader = String(req.headers.authorization || '');
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!token) {
        res.status(401).json({ success: false, error: 'Authentication required' });
        return null;
    }
    const tokenHash = hashToken(token);
    const rows = await sql`
        SELECT a.*
        FROM yorumi_sessions s
        JOIN yorumi_accounts a ON a.id = s.account_id
        WHERE s.token_hash = ${tokenHash}
          AND s.expires_at > NOW()
        LIMIT 1
    `;
    if (!rows.length) {
        res.status(401).json({ success: false, error: 'Session expired or invalid' });
        return null;
    }
    return { sql, account: rows[0] as Record<string, unknown>, tokenHash };
}

router.post('/register', async (req, res) => {
    try {
        const sql = await ensureSchema();
        if (!sql) {
            return res.status(503).json({ success: false, error: 'Account service is not configured (DATABASE_URL missing).' });
        }

        const email = String(req.body?.email || '').trim().toLowerCase();
        const password = String(req.body?.password || '');
        const rawUsername = String(req.body?.username || '').trim().toLowerCase().replace(/^@+/, '');
        const displayName = String(req.body?.displayName || rawUsername || 'Yorumi User').trim().slice(0, 48);

        if (!EMAIL_REGEX.test(email)) {
            return res.status(400).json({ success: false, error: 'Enter a valid email address.' });
        }
        if (password.length < 8 || password.length > 128) {
            return res.status(400).json({ success: false, error: 'Password must be between 8 and 128 characters.' });
        }
        if (!USERNAME_REGEX.test(rawUsername)) {
            return res.status(400).json({
                success: false,
                error: 'Username must be 3–24 lowercase letters, numbers, or underscores.',
            });
        }

        const existing = await sql`
            SELECT email, username FROM yorumi_accounts
            WHERE email = ${email} OR username = ${rawUsername}
            LIMIT 1
        `;
        if (existing.length > 0) {
            const conflict = existing[0] as Record<string, unknown>;
            const msg = conflict.email === email
                ? 'An account with this email already exists.'
                : 'That username is already taken.';
            return res.status(409).json({ success: false, error: msg });
        }

        const accountId = crypto.randomUUID();
        const passwordHash = hashPassword(password);
        const inserted = await sql`
            INSERT INTO yorumi_accounts (id, email, password_hash, username, display_name)
            VALUES (${accountId}, ${email}, ${passwordHash}, ${rawUsername}, ${displayName})
            RETURNING *
        `;

        const sessionToken = crypto.randomBytes(32).toString('hex');
        const expiresAt = new Date(Date.now() + SESSION_TTL_MS).toISOString();
        await sql`
            INSERT INTO yorumi_sessions (token_hash, account_id, expires_at)
            VALUES (${hashToken(sessionToken)}, ${accountId}, ${expiresAt})
        `;

        const verifyCode = crypto.randomBytes(4).toString('hex').toUpperCase();
        const verifyExpires = new Date(Date.now() + TOKEN_TTL_MS).toISOString();
        await sql`
            INSERT INTO yorumi_account_tokens (token_hash, account_id, kind, expires_at)
            VALUES (${hashToken(verifyCode)}, ${accountId}, 'verify_email', ${verifyExpires})
        `;

        const emailSent = await sendAuthEmail(
            email,
            'Verify your Yorumi account',
            `<p>Welcome to Yorumi, <strong>${displayName}</strong>!</p><p>Your verification code is: <strong>${verifyCode}</strong> (expires in 30 minutes).</p>`
        );

        return res.status(201).json({
            success: true,
            data: {
                token: sessionToken,
                account: formatPublicAccount(inserted[0] as Record<string, unknown>),
                emailSent,
            },
        });
    } catch (err) {
        logger.error('Account register failed:', err);
        return res.status(500).json({ success: false, error: 'Failed to create account.' });
    }
});

router.post('/login', async (req, res) => {
    try {
        const sql = await ensureSchema();
        if (!sql) {
            return res.status(503).json({ success: false, error: 'Account service is not configured (DATABASE_URL missing).' });
        }
        const identifier = String(req.body?.identifier || req.body?.email || '').trim().toLowerCase().replace(/^@+/, '');
        const password = String(req.body?.password || '');
        if (!identifier || !password) {
            return res.status(400).json({ success: false, error: 'Email/username and password are required.' });
        }

        const rows = await sql`
            SELECT * FROM yorumi_accounts
            WHERE email = ${identifier} OR username = ${identifier}
            LIMIT 1
        `;
        if (!rows.length) {
            return res.status(401).json({ success: false, error: 'Invalid credentials.' });
        }
        const account = rows[0] as Record<string, unknown>;
        if (!verifyPassword(password, String(account.password_hash || ''))) {
            return res.status(401).json({ success: false, error: 'Invalid credentials.' });
        }

        const sessionToken = crypto.randomBytes(32).toString('hex');
        const expiresAt = new Date(Date.now() + SESSION_TTL_MS).toISOString();
        await sql`
            INSERT INTO yorumi_sessions (token_hash, account_id, expires_at)
            VALUES (${hashToken(sessionToken)}, ${String(account.id)}, ${expiresAt})
        `;

        return res.json({
            success: true,
            data: {
                token: sessionToken,
                account: formatPublicAccount(account),
            },
        });
    } catch (err) {
        logger.error('Account login failed:', err);
        return res.status(500).json({ success: false, error: 'Failed to sign in.' });
    }
});

router.post('/logout', async (req, res) => {
    try {
        const ctx = await requireSession(req, res);
        if (!ctx) return;
        await ctx.sql`DELETE FROM yorumi_sessions WHERE token_hash = ${ctx.tokenHash}`;
        return res.json({ success: true });
    } catch (err) {
        logger.error('Account logout failed:', err);
        return res.status(500).json({ success: false, error: 'Failed to sign out.' });
    }
});

router.get('/me', async (req, res) => {
    try {
        const ctx = await requireSession(req, res);
        if (!ctx) return;
        return res.json({ success: true, data: { account: formatPublicAccount(ctx.account) } });
    } catch (err) {
        logger.error('Account /me failed:', err);
        return res.status(500).json({ success: false, error: 'Failed to fetch account.' });
    }
});

router.patch('/profile', async (req, res) => {
    try {
        const ctx = await requireSession(req, res);
        if (!ctx) return;
        const accountId = String(ctx.account.id);

        const displayName = req.body?.displayName !== undefined
            ? String(req.body.displayName).trim().slice(0, 48)
            : String(ctx.account.display_name);
        const rawUsername = req.body?.username !== undefined
            ? String(req.body.username).trim().toLowerCase().replace(/^@+/, '')
            : String(ctx.account.username);
        const bio = req.body?.bio !== undefined
            ? String(req.body.bio).trim().slice(0, 240)
            : String(ctx.account.bio || '');
        const avatarUrl = req.body?.avatarUrl !== undefined
            ? (req.body.avatarUrl ? String(req.body.avatarUrl).trim().slice(0, 512) : null)
            : (ctx.account.avatar_url ? String(ctx.account.avatar_url) : null);
        const bannerUrl = req.body?.bannerUrl !== undefined
            ? (req.body.bannerUrl ? String(req.body.bannerUrl).trim().slice(0, 512) : null)
            : (ctx.account.banner_url ? String(ctx.account.banner_url) : null);
        const accentColor = req.body?.accentColor !== undefined
            ? (req.body.accentColor && /^#[0-9a-fA-F]{6}$/.test(String(req.body.accentColor)) ? String(req.body.accentColor) : null)
            : (ctx.account.accent_color ? String(ctx.account.accent_color) : null);

        if (!USERNAME_REGEX.test(rawUsername)) {
            return res.status(400).json({ success: false, error: 'Username must be 3–24 lowercase letters, numbers, or underscores.' });
        }

        if (rawUsername !== String(ctx.account.username)) {
            const conflict = await ctx.sql`
                SELECT id FROM yorumi_accounts WHERE username = ${rawUsername} AND id <> ${accountId} LIMIT 1
            `;
            if (conflict.length > 0) {
                return res.status(409).json({ success: false, error: 'That username is already taken.' });
            }
        }

        const updated = await ctx.sql`
            UPDATE yorumi_accounts
            SET display_name = ${displayName || rawUsername},
                username = ${rawUsername},
                bio = ${bio},
                avatar_url = ${avatarUrl},
                banner_url = ${bannerUrl},
                accent_color = ${accentColor},
                updated_at = NOW()
            WHERE id = ${accountId}
            RETURNING *
        `;
        return res.json({ success: true, data: { account: formatPublicAccount(updated[0] as Record<string, unknown>) } });
    } catch (err) {
        logger.error('Account profile update failed:', err);
        return res.status(500).json({ success: false, error: 'Failed to update profile.' });
    }
});

router.post('/verify-email', async (req, res) => {
    try {
        const ctx = await requireSession(req, res);
        if (!ctx) return;
        const code = String(req.body?.code || '').trim().toUpperCase();
        if (!code) return res.status(400).json({ success: false, error: 'Verification code is required.' });

        const tokenHash = hashToken(code);
        const accountId = String(ctx.account.id);
        const tokens = await ctx.sql`
            SELECT token_hash FROM yorumi_account_tokens
            WHERE token_hash = ${tokenHash}
              AND account_id = ${accountId}
              AND kind = 'verify_email'
              AND used_at IS NULL
              AND expires_at > NOW()
            LIMIT 1
        `;
        if (!tokens.length) {
            return res.status(400).json({ success: false, error: 'Invalid or expired verification code.' });
        }

        await ctx.sql`UPDATE yorumi_account_tokens SET used_at = NOW() WHERE token_hash = ${tokenHash}`;
        const updated = await ctx.sql`
            UPDATE yorumi_accounts SET email_verified = TRUE, updated_at = NOW()
            WHERE id = ${accountId} RETURNING *
        `;
        return res.json({ success: true, data: { account: formatPublicAccount(updated[0] as Record<string, unknown>) } });
    } catch (err) {
        logger.error('Email verification failed:', err);
        return res.status(500).json({ success: false, error: 'Failed to verify email.' });
    }
});

router.post('/forgot-password', async (req, res) => {
    try {
        const sql = await ensureSchema();
        if (!sql) {
            return res.status(503).json({ success: false, error: 'Account service is not configured (DATABASE_URL missing).' });
        }
        const email = String(req.body?.email || '').trim().toLowerCase();
        if (!EMAIL_REGEX.test(email)) {
            return res.status(400).json({ success: false, error: 'Enter a valid email address.' });
        }

        const rows = await sql`SELECT id, display_name FROM yorumi_accounts WHERE email = ${email} LIMIT 1`;
        if (rows.length > 0) {
            const accountId = String((rows[0] as Record<string, unknown>).id);
            const resetCode = crypto.randomBytes(4).toString('hex').toUpperCase();
            const expiresAt = new Date(Date.now() + TOKEN_TTL_MS).toISOString();
            await sql`
                INSERT INTO yorumi_account_tokens (token_hash, account_id, kind, expires_at)
                VALUES (${hashToken(resetCode)}, ${accountId}, 'reset_password', ${expiresAt})
            `;
            await sendAuthEmail(
                email,
                'Reset your Yorumi password',
                `<p>Your Yorumi password reset code is: <strong>${resetCode}</strong> (expires in 30 minutes).</p>`
            );
        }

        // Always return generic success to avoid email enumeration
        return res.json({
            success: true,
            data: { message: 'If an account matches that email, a reset code has been sent.' },
        });
    } catch (err) {
        logger.error('Forgot password failed:', err);
        return res.status(500).json({ success: false, error: 'Failed to start password reset.' });
    }
});

router.post('/reset-password', async (req, res) => {
    try {
        const sql = await ensureSchema();
        if (!sql) {
            return res.status(503).json({ success: false, error: 'Account service is not configured (DATABASE_URL missing).' });
        }
        const email = String(req.body?.email || '').trim().toLowerCase();
        const code = String(req.body?.code || '').trim().toUpperCase();
        const newPassword = String(req.body?.newPassword || '');
        if (!EMAIL_REGEX.test(email) || !code || newPassword.length < 8) {
            return res.status(400).json({ success: false, error: 'Valid email, reset code, and 8+ character password are required.' });
        }

        const tokenHash = hashToken(code);
        const rows = await sql`
            SELECT t.account_id
            FROM yorumi_account_tokens t
            JOIN yorumi_accounts a ON a.id = t.account_id
            WHERE t.token_hash = ${tokenHash}
              AND a.email = ${email}
              AND t.kind = 'reset_password'
              AND t.used_at IS NULL
              AND t.expires_at > NOW()
            LIMIT 1
        `;
        if (!rows.length) {
            return res.status(400).json({ success: false, error: 'Invalid or expired reset code.' });
        }
        const accountId = String((rows[0] as Record<string, unknown>).account_id);
        await sql`UPDATE yorumi_account_tokens SET used_at = NOW() WHERE token_hash = ${tokenHash}`;
        await sql`
            UPDATE yorumi_accounts
            SET password_hash = ${hashPassword(newPassword)}, updated_at = NOW()
            WHERE id = ${accountId}
        `;
        // Revoke existing sessions on password reset
        await sql`DELETE FROM yorumi_sessions WHERE account_id = ${accountId}`;
        return res.json({ success: true, data: { message: 'Password updated. Please sign in.' } });
    } catch (err) {
        logger.error('Reset password failed:', err);
        return res.status(500).json({ success: false, error: 'Failed to reset password.' });
    }
});

router.post('/link-discord', async (req, res) => {
    try {
        const ctx = await requireSession(req, res);
        if (!ctx) return;
        const accountId = String(ctx.account.id);
        const discordId = String(req.body?.discordId || '').trim();
        const discordUsername = String(req.body?.discordUsername || '').trim().slice(0, 64);
        if (!discordId || !discordUsername) {
            return res.status(400).json({ success: false, error: 'Discord account details are required.' });
        }

        // Prevent duplicate/hijacked links to an unrelated account
        const conflict = await ctx.sql`
            SELECT id FROM yorumi_accounts WHERE discord_id = ${discordId} AND id <> ${accountId} LIMIT 1
        `;
        if (conflict.length > 0) {
            return res.status(409).json({
                success: false,
                error: 'This Discord account is already linked to another Yorumi account.',
            });
        }

        const updated = await ctx.sql`
            UPDATE yorumi_accounts
            SET discord_id = ${discordId}, discord_username = ${discordUsername}, updated_at = NOW()
            WHERE id = ${accountId}
            RETURNING *
        `;
        return res.json({ success: true, data: { account: formatPublicAccount(updated[0] as Record<string, unknown>) } });
    } catch (err) {
        logger.error('Link Discord failed:', err);
        return res.status(500).json({ success: false, error: 'Failed to link Discord account.' });
    }
});

router.delete('/link-discord', async (req, res) => {
    try {
        const ctx = await requireSession(req, res);
        if (!ctx) return;
        const accountId = String(ctx.account.id);
        const updated = await ctx.sql`
            UPDATE yorumi_accounts
            SET discord_id = NULL, discord_username = NULL, updated_at = NOW()
            WHERE id = ${accountId}
            RETURNING *
        `;
        return res.json({ success: true, data: { account: formatPublicAccount(updated[0] as Record<string, unknown>) } });
    } catch (err) {
        logger.error('Unlink Discord failed:', err);
        return res.status(500).json({ success: false, error: 'Failed to unlink Discord account.' });
    }
});

router.get('/sync', async (req, res) => {
    try {
        const ctx = await requireSession(req, res);
        if (!ctx) return;
        const rows = await ctx.sql`
            SELECT payload, updated_at FROM yorumi_account_sync WHERE account_id = ${String(ctx.account.id)} LIMIT 1
        `;
        return res.json({
            success: true,
            data: rows.length ? rows[0] : { payload: {}, updated_at: null },
        });
    } catch (err) {
        logger.error('Account sync read failed:', err);
        return res.status(500).json({ success: false, error: 'Failed to load synced library.' });
    }
});

router.put('/sync', async (req, res) => {
    try {
        const ctx = await requireSession(req, res);
        if (!ctx) return;
        const payload = req.body?.payload && typeof req.body.payload === 'object' ? req.body.payload : {};
        await ctx.sql`
            INSERT INTO yorumi_account_sync (account_id, payload, updated_at)
            VALUES (${String(ctx.account.id)}, ${JSON.stringify(payload)}::jsonb, NOW())
            ON CONFLICT (account_id)
            DO UPDATE SET payload = EXCLUDED.payload, updated_at = NOW()
        `;
        return res.json({ success: true });
    } catch (err) {
        logger.error('Account sync write failed:', err);
        return res.status(500).json({ success: false, error: 'Failed to save synced library.' });
    }
});

export default router;
