import { useState, useSyncExternalStore } from 'react';
import { Check, ExternalLink, Link2, LogOut, Mail, Pencil, RefreshCw, ShieldCheck, Unlink, User } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { accountService } from '../../services/accountService';
import { discordAuthService, openDiscordAuthUrl } from '../../services/discordAuthService';
import { cloudSyncService } from '../../services/cloudSyncService';
import { DiscordBrandIcon } from '../shared/DiscordInviteModal';

const ACCENT_PRESETS = ['#38bdf8', '#f472b6', '#a78bfa', '#34d399', '#fbbf24', '#fb7185'];

type AuthFormMode = 'none' | 'login' | 'register' | 'forgot' | 'reset' | 'verify';

export default function AccountSettingsSection() {
    const { accountSession, avatar, banner, logout, updateProfileDetails, updateAvatar, updateBanner } = useAuth();
    const discordAuth = useSyncExternalStore(
        discordAuthService.subscribe,
        discordAuthService.getSnapshot,
        discordAuthService.getSnapshot,
    );
    const discordSession = discordAuth.session;
    const isDiscordBusy = discordAuth.phase === 'waking' || discordAuth.phase === 'waiting';

    const [formMode, setFormMode] = useState<AuthFormMode>('none');
    const [busy, setBusy] = useState(false);
    const [syncingNow, setSyncingNow] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [notice, setNotice] = useState<string | null>(null);

    const [email, setEmail] = useState('');
    const [password, setPassword] = useState('');
    const [usernameInput, setUsernameInput] = useState('');
    const [displayNameInput, setDisplayNameInput] = useState('');
    const [codeInput, setCodeInput] = useState('');

    // Profile customization state (shown ONLY when signed into a Yorumi account)
    const [editingProfile, setEditingProfile] = useState(false);
    const [profName, setProfName] = useState('');
    const [profUsername, setProfUsername] = useState('');
    const [profBio, setProfBio] = useState('');
    const [profAvatar, setProfAvatar] = useState('');
    const [profBanner, setProfBanner] = useState('');
    const [profAccent, setProfAccent] = useState<string | null>(null);

    const flash = (msg: string) => {
        setNotice(msg);
        window.setTimeout(() => setNotice(null), 4000);
    };

    const startEditProfile = () => {
        if (!accountSession) return;
        const acc = accountSession.account;
        setProfName(acc.displayName || '');
        setProfUsername(acc.username || '');
        setProfBio(acc.bio || '');
        setProfAvatar(acc.avatarUrl || avatar || '');
        setProfBanner(acc.bannerUrl || banner || '');
        setProfAccent(acc.accentColor || null);
        setEditingProfile(true);
        setError(null);
    };

    const handleSaveProfile = async () => {
        if (!accountSession) return;
        setBusy(true);
        setError(null);
        try {
            await updateProfileDetails({
                displayName: profName.trim() || accountSession.account.displayName,
                username: profUsername.trim().toLowerCase().replace(/^@+/, '') || undefined,
                bio: profBio.trim(),
                accentColor: profAccent,
            });
            if (profAvatar.trim() && profAvatar.trim() !== accountSession.account.avatarUrl) {
                await updateAvatar(profAvatar.trim());
            }
            if (profBanner.trim() && profBanner.trim() !== accountSession.account.bannerUrl) {
                await updateBanner(profBanner.trim());
            }
            setEditingProfile(false);
            flash('Profile updated.');
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Failed to update profile.');
        } finally {
            setBusy(false);
        }
    };

    const handleSyncNow = async () => {
        setSyncingNow(true);
        setError(null);
        try {
            await cloudSyncService.pullAndMerge();
            await cloudSyncService.pushNow();
            flash('Library synced.');
        } catch {
            setError('Sync failed — check your internet connection.');
        } finally {
            setSyncingNow(false);
        }
    };

    const handleLogin = async () => {
        setBusy(true);
        setError(null);
        try {
            await accountService.login(email.trim(), password);
            setFormMode('none');
            setPassword('');
            flash('Signed in to your Yorumi account.');
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Sign in failed.');
        } finally {
            setBusy(false);
        }
    };

    const handleRegister = async () => {
        setBusy(true);
        setError(null);
        try {
            const { emailSent } = await accountService.register({
                email: email.trim(),
                password,
                username: usernameInput.trim(),
                displayName: displayNameInput.trim() || usernameInput.trim(),
            });
            setPassword('');
            setFormMode(emailSent ? 'verify' : 'none');
            flash(
                emailSent
                    ? 'Account created! Enter the verification code sent to your email.'
                    : 'Account created and signed in.'
            );
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Registration failed.');
        } finally {
            setBusy(false);
        }
    };

    const handleForgot = async () => {
        setBusy(true);
        setError(null);
        try {
            const msg = await accountService.forgotPassword(email.trim());
            setFormMode('reset');
            flash(msg);
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Could not send reset code.');
        } finally {
            setBusy(false);
        }
    };

    const handleReset = async () => {
        setBusy(true);
        setError(null);
        try {
            const msg = await accountService.resetPassword(email.trim(), codeInput.trim(), password);
            setFormMode('login');
            setPassword('');
            setCodeInput('');
            flash(msg);
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Password reset failed.');
        } finally {
            setBusy(false);
        }
    };

    const handleVerifyEmail = async () => {
        setBusy(true);
        setError(null);
        try {
            await accountService.verifyEmail(codeInput.trim());
            setFormMode('none');
            setCodeInput('');
            flash('Email verified!');
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Verification failed.');
        } finally {
            setBusy(false);
        }
    };

    const handleLinkDiscord = async () => {
        if (!discordSession) {
            await discordAuthService.startSignIn();
            return;
        }
        setBusy(true);
        setError(null);
        try {
            await accountService.linkDiscord(discordSession.user.id, discordSession.user.username);
            flash(`Linked Discord (@${discordSession.user.username}).`);
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Failed to link Discord.');
        } finally {
            setBusy(false);
        }
    };

    const handleUnlinkDiscord = async () => {
        setBusy(true);
        setError(null);
        try {
            await accountService.unlinkDiscord();
            flash('Unlinked Discord account.');
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Failed to unlink Discord.');
        } finally {
            setBusy(false);
        }
    };

    const handleSignOutAll = async () => {
        setBusy(true);
        setError(null);
        try {
            if (accountSession) await logout();
            if (discordSession) discordAuthService.signOut();
            flash('Signed out.');
        } finally {
            setBusy(false);
        }
    };

    const isSignedIn = Boolean(discordSession || accountSession);
    const activeName = accountSession?.account.displayName || discordSession?.user.username || '';
    const activeAvatar = accountSession?.account.avatarUrl || discordSession?.user.avatar || null;
    const activeSubtitle = accountSession && discordSession
        ? `@${accountSession.account.username} · Discord (@${discordSession.user.username})`
        : accountSession
            ? `@${accountSession.account.username} · ${accountSession.account.email}`
            : discordSession
                ? `Discord Cloud Sync${discordSession.user.handle ? ` · @${discordSession.user.handle}` : ''}`
                : '';

    return (
        <div className="rounded-2xl border border-white/[0.08] bg-[#141414] p-4 space-y-3.5">
            {isSignedIn ? (
                <>
                    <div className="flex items-center gap-3">
                        <div className="h-11 w-11 shrink-0 overflow-hidden rounded-full bg-white/10 flex items-center justify-center">
                            {activeAvatar ? (
                                <img
                                    src={activeAvatar}
                                    alt={activeName}
                                    decoding="async"
                                    referrerPolicy="no-referrer"
                                    className="h-full w-full object-cover"
                                />
                            ) : (
                                <User className="h-5 w-5 text-zinc-400" />
                            )}
                        </div>
                        <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5">
                                <p className="truncate text-sm font-bold text-white">{activeName}</p>
                                {accountSession?.account.emailVerified && (
                                    <ShieldCheck className="h-3.5 w-3.5 text-emerald-400 shrink-0" />
                                )}
                            </div>
                            <p className="truncate text-xs text-zinc-400">{activeSubtitle}</p>
                        </div>
                        {accountSession && (
                            <button
                                type="button"
                                onClick={editingProfile ? () => setEditingProfile(false) : startEditProfile}
                                className="inline-flex items-center gap-1 rounded-xl bg-white/[0.08] px-3 py-1.5 text-xs font-semibold text-white hover:bg-white/15 transition-colors cursor-pointer shrink-0"
                            >
                                <Pencil className="h-3 w-3" />
                                <span>{editingProfile ? 'Cancel' : 'Edit'}</span>
                            </button>
                        )}
                    </div>

                    {accountSession?.account.bio && !editingProfile && (
                        <p className="text-xs leading-relaxed text-zinc-300">{accountSession.account.bio}</p>
                    )}

                    {accountSession && editingProfile && (
                        <div className="space-y-2.5 pt-2 border-t border-white/[0.08]">
                            <input
                                type="text"
                                value={profName}
                                onChange={(e) => setProfName(e.target.value)}
                                placeholder="Display name"
                                className="w-full rounded-xl border border-white/10 bg-black/40 px-3 py-2 text-xs text-white placeholder-zinc-500 outline-none focus:border-yorumi-accent"
                            />
                            <input
                                type="text"
                                value={profUsername}
                                onChange={(e) => setProfUsername(e.target.value)}
                                placeholder="Unique username"
                                className="w-full rounded-xl border border-white/10 bg-black/40 px-3 py-2 text-xs text-white placeholder-zinc-500 outline-none focus:border-yorumi-accent"
                            />
                            <textarea
                                rows={2}
                                value={profBio}
                                onChange={(e) => setProfBio(e.target.value)}
                                placeholder="Short bio…"
                                className="w-full resize-none rounded-xl border border-white/10 bg-black/40 px-3 py-2 text-xs text-white placeholder-zinc-500 outline-none focus:border-yorumi-accent"
                            />
                            <input
                                type="url"
                                value={profAvatar}
                                onChange={(e) => setProfAvatar(e.target.value)}
                                placeholder="Profile picture URL"
                                className="w-full rounded-xl border border-white/10 bg-black/40 px-3 py-2 text-xs text-white placeholder-zinc-500 outline-none focus:border-yorumi-accent"
                            />
                            <input
                                type="url"
                                value={profBanner}
                                onChange={(e) => setProfBanner(e.target.value)}
                                placeholder="Profile banner URL"
                                className="w-full rounded-xl border border-white/10 bg-black/40 px-3 py-2 text-xs text-white placeholder-zinc-500 outline-none focus:border-yorumi-accent"
                            />
                            <div>
                                <p className="text-[11px] font-semibold text-zinc-400 mb-1.5">Accent color</p>
                                <div className="flex items-center gap-2">
                                    {ACCENT_PRESETS.map((hex) => (
                                        <button
                                            key={hex}
                                            type="button"
                                            onClick={() => setProfAccent(profAccent === hex ? null : hex)}
                                            className={`h-6 w-6 rounded-full border-2 transition-transform cursor-pointer ${
                                                profAccent === hex ? 'border-white scale-110' : 'border-transparent'
                                            }`}
                                            style={{ backgroundColor: hex }}
                                            aria-label={`Accent ${hex}`}
                                        />
                                    ))}
                                </div>
                            </div>
                            <button
                                type="button"
                                disabled={busy}
                                onClick={() => void handleSaveProfile()}
                                className="w-full inline-flex items-center justify-center gap-1.5 rounded-xl bg-yorumi-accent py-2.5 text-xs font-bold text-black hover:opacity-90 disabled:opacity-50 cursor-pointer"
                            >
                                <Check className="h-3.5 w-3.5" />
                                <span>{busy ? 'Saving…' : 'Save profile'}</span>
                            </button>
                        </div>
                    )}

                    {notice && (
                        <div className="rounded-xl bg-emerald-500/15 px-3 py-2 text-xs font-semibold text-emerald-300">
                            {notice}
                        </div>
                    )}
                    {(error || discordAuth.error) && (
                        <div className="rounded-xl bg-red-500/15 px-3 py-2 text-xs font-semibold text-red-300">
                            {error || discordAuth.error}
                        </div>
                    )}

                    {accountSession && !accountSession.account.emailVerified && formMode !== 'verify' && (
                        <button
                            type="button"
                            onClick={() => { setFormMode('verify'); setError(null); }}
                            className="flex w-full items-center justify-center gap-1.5 rounded-xl bg-amber-500/15 py-2 text-xs font-semibold text-amber-300 hover:bg-amber-500/20 cursor-pointer"
                        >
                            <Mail className="h-3.5 w-3.5" />
                            <span>Verify email address</span>
                        </button>
                    )}

                    <div className="flex items-center gap-2 pt-1 border-t border-white/[0.06]">
                        {discordSession && (
                            <button
                                type="button"
                                disabled={syncingNow}
                                onClick={() => void handleSyncNow()}
                                className="flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-yorumi-accent py-2.5 text-xs font-semibold text-black active:opacity-85 disabled:opacity-60 cursor-pointer"
                            >
                                <RefreshCw className={`h-3.5 w-3.5 ${syncingNow ? 'animate-spin' : ''}`} />
                                <span>{syncingNow ? 'Syncing…' : 'Sync now'}</span>
                            </button>
                        )}
                        {accountSession && !accountSession.account.discordId && (
                            <button
                                type="button"
                                disabled={busy}
                                onClick={() => void handleLinkDiscord()}
                                className="flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-[#5865F2] py-2.5 text-xs font-semibold text-white active:opacity-90 cursor-pointer"
                            >
                                <Link2 className="h-3.5 w-3.5" />
                                <span>Link Discord</span>
                            </button>
                        )}
                        {accountSession?.account.discordId && (
                            <button
                                type="button"
                                disabled={busy}
                                onClick={() => void handleUnlinkDiscord()}
                                className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-white/[0.08] px-3 py-2.5 text-xs font-semibold text-zinc-200 hover:bg-white/15 cursor-pointer"
                            >
                                <Unlink className="h-3.5 w-3.5" />
                                <span>Unlink</span>
                            </button>
                        )}
                        <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleSignOutAll()}
                            className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-white/10 px-3.5 py-2.5 text-xs font-semibold text-zinc-200 hover:bg-red-500/20 hover:text-red-300 transition-colors cursor-pointer"
                        >
                            <LogOut className="h-3.5 w-3.5" />
                            <span>Sign out</span>
                        </button>
                    </div>
                </>
            ) : (
                <>
                    <div>
                        <p className="text-sm font-semibold text-white">Account & Cloud Sync</p>
                        <p className="mt-0.5 text-xs leading-relaxed text-zinc-400">
                            Sign in to sync your library, watch & read progress, favorites, and categories across PC and Android.
                        </p>
                    </div>

                    {notice && (
                        <div className="rounded-xl bg-emerald-500/15 px-3 py-2 text-xs font-semibold text-emerald-300">
                            {notice}
                        </div>
                    )}
                    {(error || discordAuth.error) && (
                        <div className="rounded-xl bg-red-500/15 px-3 py-2 text-xs font-semibold text-red-300">
                            {error || discordAuth.error}
                        </div>
                    )}

                    {/* Primary Discord Sign-In */}
                    <button
                        type="button"
                        onClick={() => {
                            setError(null);
                            void discordAuthService.startSignIn();
                        }}
                        className="flex w-full items-center justify-center gap-2 rounded-xl bg-[#5865F2] py-2.5 text-xs font-semibold text-white active:opacity-90 cursor-pointer"
                    >
                        <DiscordBrandIcon className="h-4 w-4" />
                        <span>
                            {discordAuth.phase === 'waking'
                                ? 'Connecting to Discord…'
                                : discordAuth.phase === 'waiting'
                                    ? 'Waiting for Discord… (Tap to cancel)'
                                    : 'Log in with Discord'}
                        </span>
                    </button>

                    {isDiscordBusy && discordAuth.authUrl && (
                        <button
                            type="button"
                            onClick={() => void openDiscordAuthUrl(discordAuth.authUrl!)}
                            className="flex w-full items-center justify-center gap-1.5 rounded-xl bg-white/[0.06] py-2 text-[11px] font-semibold text-zinc-300 hover:bg-white/10 cursor-pointer"
                        >
                            <ExternalLink className="h-3.5 w-3.5" />
                            <span>Browser didn&apos;t open? Tap to open Discord</span>
                        </button>
                    )}

                    {/* Yorumi Account Sign In / Create Account */}
                    {formMode === 'none' && (
                        <>
                            <div className="flex items-center gap-3 py-0.5">
                                <div className="h-px flex-1 bg-white/[0.08]" />
                                <span className="text-[11px] font-medium text-zinc-500">or Yorumi account</span>
                                <div className="h-px flex-1 bg-white/[0.08]" />
                            </div>
                            <div className="grid grid-cols-2 gap-2">
                                <button
                                    type="button"
                                    onClick={() => { setFormMode('login'); setError(null); }}
                                    className="rounded-xl bg-white/[0.08] py-2.5 text-xs font-semibold text-white hover:bg-white/15 cursor-pointer"
                                >
                                    Sign in
                                </button>
                                <button
                                    type="button"
                                    onClick={() => { setFormMode('register'); setError(null); }}
                                    className="rounded-xl bg-white/[0.08] py-2.5 text-xs font-semibold text-white hover:bg-white/15 cursor-pointer"
                                >
                                    Create account
                                </button>
                            </div>
                        </>
                    )}
                </>
            )}

            {/* Yorumi Email/Password Auth Forms */}
            {formMode === 'login' && (
                <div className="space-y-2.5 pt-2 border-t border-white/[0.08]">
                    <input
                        type="text"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        placeholder="Email or username"
                        className="w-full rounded-xl border border-white/10 bg-black/40 px-3 py-2 text-xs text-white placeholder-zinc-500 outline-none focus:border-yorumi-accent"
                    />
                    <input
                        type="password"
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        placeholder="Password"
                        className="w-full rounded-xl border border-white/10 bg-black/40 px-3 py-2 text-xs text-white placeholder-zinc-500 outline-none focus:border-yorumi-accent"
                    />
                    <div className="flex items-center justify-between text-[11px]">
                        <button type="button" onClick={() => setFormMode('forgot')} className="text-yorumi-accent hover:underline cursor-pointer">
                            Forgot password?
                        </button>
                        <button type="button" onClick={() => { setFormMode('none'); setError(null); }} className="text-zinc-400 hover:text-white cursor-pointer">
                            Cancel
                        </button>
                    </div>
                    <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleLogin()}
                        className="w-full rounded-xl bg-yorumi-accent py-2.5 text-xs font-bold text-black disabled:opacity-50 cursor-pointer"
                    >
                        {busy ? 'Signing in…' : 'Sign in'}
                    </button>
                </div>
            )}

            {formMode === 'register' && (
                <div className="space-y-2.5 pt-2 border-t border-white/[0.08]">
                    <input
                        type="email"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        placeholder="Email address"
                        className="w-full rounded-xl border border-white/10 bg-black/40 px-3 py-2 text-xs text-white placeholder-zinc-500 outline-none focus:border-yorumi-accent"
                    />
                    <input
                        type="text"
                        value={usernameInput}
                        onChange={(e) => setUsernameInput(e.target.value)}
                        placeholder="Unique username (3–24 chars)"
                        className="w-full rounded-xl border border-white/10 bg-black/40 px-3 py-2 text-xs text-white placeholder-zinc-500 outline-none focus:border-yorumi-accent"
                    />
                    <input
                        type="text"
                        value={displayNameInput}
                        onChange={(e) => setDisplayNameInput(e.target.value)}
                        placeholder="Display name"
                        className="w-full rounded-xl border border-white/10 bg-black/40 px-3 py-2 text-xs text-white placeholder-zinc-500 outline-none focus:border-yorumi-accent"
                    />
                    <input
                        type="password"
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        placeholder="Password (8+ characters)"
                        className="w-full rounded-xl border border-white/10 bg-black/40 px-3 py-2 text-xs text-white placeholder-zinc-500 outline-none focus:border-yorumi-accent"
                    />
                    <div className="flex justify-end text-[11px]">
                        <button type="button" onClick={() => { setFormMode('none'); setError(null); }} className="text-zinc-400 hover:text-white cursor-pointer">
                            Cancel
                        </button>
                    </div>
                    <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleRegister()}
                        className="w-full rounded-xl bg-yorumi-accent py-2.5 text-xs font-bold text-black disabled:opacity-50 cursor-pointer"
                    >
                        {busy ? 'Creating account…' : 'Create account'}
                    </button>
                </div>
            )}

            {formMode === 'forgot' && (
                <div className="space-y-2.5 pt-2 border-t border-white/[0.08]">
                    <input
                        type="email"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        placeholder="Account email address"
                        className="w-full rounded-xl border border-white/10 bg-black/40 px-3 py-2 text-xs text-white placeholder-zinc-500 outline-none focus:border-yorumi-accent"
                    />
                    <div className="grid grid-cols-2 gap-2">
                        <button type="button" onClick={() => setFormMode('login')} className="rounded-xl bg-white/10 py-2 text-xs font-semibold text-white cursor-pointer">
                            Back
                        </button>
                        <button type="button" disabled={busy} onClick={() => void handleForgot()} className="rounded-xl bg-yorumi-accent py-2 text-xs font-bold text-black disabled:opacity-50 cursor-pointer">
                            {busy ? 'Sending…' : 'Send reset code'}
                        </button>
                    </div>
                </div>
            )}

            {formMode === 'reset' && (
                <div className="space-y-2.5 pt-2 border-t border-white/[0.08]">
                    <input
                        type="text"
                        value={codeInput}
                        onChange={(e) => setCodeInput(e.target.value)}
                        placeholder="Reset code from email"
                        className="w-full rounded-xl border border-white/10 bg-black/40 px-3 py-2 text-xs text-white placeholder-zinc-500 outline-none focus:border-yorumi-accent"
                    />
                    <input
                        type="password"
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        placeholder="New password (8+ characters)"
                        className="w-full rounded-xl border border-white/10 bg-black/40 px-3 py-2 text-xs text-white placeholder-zinc-500 outline-none focus:border-yorumi-accent"
                    />
                    <button type="button" disabled={busy} onClick={() => void handleReset()} className="w-full rounded-xl bg-yorumi-accent py-2.5 text-xs font-bold text-black disabled:opacity-50 cursor-pointer">
                        {busy ? 'Updating…' : 'Reset password'}
                    </button>
                </div>
            )}

            {formMode === 'verify' && (
                <div className="space-y-2.5 pt-2 border-t border-white/[0.08]">
                    <input
                        type="text"
                        value={codeInput}
                        onChange={(e) => setCodeInput(e.target.value)}
                        placeholder="Email verification code"
                        className="w-full rounded-xl border border-white/10 bg-black/40 px-3 py-2 text-xs text-white placeholder-zinc-500 outline-none focus:border-yorumi-accent"
                    />
                    <button type="button" disabled={busy} onClick={() => void handleVerifyEmail()} className="w-full rounded-xl bg-yorumi-accent py-2.5 text-xs font-bold text-black disabled:opacity-50 cursor-pointer">
                        {busy ? 'Verifying…' : 'Verify email'}
                    </button>
                </div>
            )}
        </div>
    );
}
