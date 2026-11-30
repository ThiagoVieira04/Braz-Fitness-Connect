import {
    getAdminSettings,
    saveAdminProfile,
    AdminProfileError
} from '../lib/admin-profile.js';
import {
    createRecoveryCode,
    hashRecoveryCode,
    normalizeWhatsAppPhone,
    sendRecoveryCode
} from '../lib/password-recovery.js';

const WINDOW_MS = 15 * 60 * 1000;
const MAX_ATTEMPTS = 5;
const SEND_COOLDOWN_MS = 60 * 1000;
const attempts = new Map();
const GENERIC_MESSAGE = 'Se o número estiver cadastrado, você receberá um código pelo WhatsApp em alguns instantes.';

function getClientIp(req) {
    const forwarded = req.headers['x-forwarded-for'];
    if (typeof forwarded === 'string' && forwarded) return forwarded.split(',')[0].trim();
    return (req.socket && req.socket.remoteAddress) || 'unknown';
}

function isRateLimited(ip) {
    const now = Date.now();
    const entry = attempts.get(ip);
    if (!entry || now - entry.start > WINDOW_MS) {
        attempts.set(ip, { start: now, count: 1 });
        return false;
    }
    entry.count += 1;
    return entry.count > MAX_ATTEMPTS;
}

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
    if (isRateLimited(getClientIp(req))) {
        return res.status(429).json({ error: 'Muitas solicitações. Tente novamente em alguns minutos.' });
    }
    if (!process.env.SESSION_SECRET
        || !process.env.WHATSAPP_ACCESS_TOKEN
        || !process.env.WHATSAPP_PHONE_NUMBER_ID
        || !process.env.WHATSAPP_TEMPLATE_NAME) {
        return res.status(503).json({ error: 'A recuperação de senha não está disponível no momento.' });
    }

    const body = parseBody(req.body);
    const phone = normalizeWhatsAppPhone(body && body.phone);
    if (!phone) {
        return res.status(400).json({ error: 'Informe um WhatsApp válido no formato internacional, como +5521999999999.' });
    }

    try {
        const profile = await getAdminSettings();
        if (!profile.recoveryPhone
            || normalizeWhatsAppPhone(profile.recoveryPhone) !== phone) {
            return res.status(200).json({ ok: true, message: GENERIC_MESSAGE });
        }

        const now = Date.now();
        if (Number(profile.resetCodeSentAt) && now - Number(profile.resetCodeSentAt) < SEND_COOLDOWN_MS) {
            return res.status(200).json({ ok: true, message: GENERIC_MESSAGE });
        }

        const code = createRecoveryCode();
        profile.resetCodeHash = hashRecoveryCode(code);
        profile.resetCodeExpiresAt = now + 10 * 60 * 1000;
        profile.resetCodeAttempts = 0;
        profile.resetCodeSentAt = now;
        await saveAdminProfile(profile);

        try {
            await sendRecoveryCode(phone, code);
        } catch (error) {
            clearRecoveryFields(profile);
            await saveAdminProfile(profile);
            console.error('Falha ao enviar código de recuperação pelo WhatsApp', error);
            return res.status(502).json({ error: 'Não foi possível enviar o código pelo WhatsApp. Verifique a configuração e tente novamente.' });
        }

        return res.status(200).json({ ok: true, message: GENERIC_MESSAGE });
    } catch (error) {
        const status = error instanceof AdminProfileError ? error.status : 502;
        console.error('Erro ao solicitar redefinição de senha', error);
        return res.status(status).json({
            error: error instanceof AdminProfileError
                ? error.message
                : 'Não foi possível processar a solicitação.'
        });
    }
}
