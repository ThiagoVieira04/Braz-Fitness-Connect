import {
    getAdminSettings,
    hashAdminPassword,
    saveAdminProfile,
    AdminProfileError
} from '../lib/admin-profile.js';
import { normalizeWhatsAppPhone, recoveryCodeMatches } from '../lib/password-recovery.js';

const MAX_CODE_ATTEMPTS = 5;

function parseBody(body) {
    if (typeof body === 'string') {
        try {
            return JSON.parse(body);
        } catch {
            return null;
        }
    }
    return body;
}

function isSameOrigin(req) {
    const origin = req.headers.origin;
    if (!origin) return true;
    try {
        return new URL(origin).host === req.headers.host;
    } catch {
        return false;
    }
}

function clearRecoveryFields(profile) {
    delete profile.resetCodeHash;
    delete profile.resetCodeExpiresAt;
    delete profile.resetCodeAttempts;
    delete profile.resetCodeSentAt;
}

export default async function handler(req, res) {
    if (req.method !== 'POST') {
        res.setHeader('Allow', 'POST');
        return res.status(405).json({ error: 'Método não permitido.' });
    }
    if (!isSameOrigin(req)) return res.status(403).json({ error: 'Origem inválida.' });
    if (!process.env.SESSION_SECRET) {
        return res.status(503).json({ error: 'A recuperação de senha não está disponível no momento.' });
    }

    const body = parseBody(req.body);
    const phone = normalizeWhatsAppPhone(body && body.phone);
    const code = body && body.code;
    const newPassword = body && body.newPassword;
    const confirmPassword = body && body.confirmPassword;
    if (typeof code !== 'string' || !/^\d{6}$/.test(code)) {
        return res.status(400).json({ error: 'Código inválido ou expirado.' });
    }
    if (typeof newPassword !== 'string' || typeof confirmPassword !== 'string'
        || newPassword !== confirmPassword) {
        return res.status(400).json({ error: 'A nova senha e a confirmação devem ser iguais.' });
    }
    if (newPassword.length < 12 || newPassword.length > 128) {
        return res.status(400).json({ error: 'A nova senha deve ter entre 12 e 128 caracteres.' });
    }

    try {
        const profile = await getAdminSettings();
        if (!phone || !profile.recoveryPhone
            || normalizeWhatsAppPhone(profile.recoveryPhone) !== phone
            || !profile.resetCodeHash || !Number(profile.resetCodeExpiresAt)) {
            return res.status(400).json({ error: 'Código inválido ou expirado.' });
        }

        if (Number(profile.resetCodeExpiresAt) < Date.now()) {
            clearRecoveryFields(profile);
            await saveAdminProfile(profile);
            return res.status(400).json({ error: 'Código inválido ou expirado.' });
        }

        if (Number(profile.resetCodeAttempts) >= MAX_CODE_ATTEMPTS) {
            clearRecoveryFields(profile);
            await saveAdminProfile(profile);
            return res.status(400).json({ error: 'Código inválido ou expirado.' });
        }

        if (!recoveryCodeMatches(code, profile.resetCodeHash)) {
            profile.resetCodeAttempts = Number(profile.resetCodeAttempts || 0) + 1;
            if (profile.resetCodeAttempts >= MAX_CODE_ATTEMPTS) clearRecoveryFields(profile);
            await saveAdminProfile(profile);
            return res.status(400).json({ error: 'Código inválido ou expirado.' });
        }

        profile.passwordHash = await hashAdminPassword(newPassword);
        clearRecoveryFields(profile);
        await saveAdminProfile(profile);
        return res.status(200).json({ ok: true });
    } catch (error) {
        const status = error instanceof AdminProfileError ? error.status : 502;
        console.error('Erro ao redefinir senha do administrador', error);
        return res.status(status).json({
            error: error instanceof AdminProfileError
                ? error.message
                : 'Não foi possível redefinir a senha.'
        });
    }
}
