import crypto from 'node:crypto';

export function createRecoveryCode() {
    return crypto.randomInt(100000, 1000000).toString();
}

export function hashRecoveryCode(code) {
    const secret = process.env.SESSION_SECRET;
    if (!secret) throw new Error('SESSION_SECRET não configurado no servidor.');
    return crypto.createHmac('sha256', secret).update(code).digest('hex');
}

export function recoveryCodeMatches(code, expectedHash) {
    if (typeof code !== 'string' || typeof expectedHash !== 'string') return false;
    const actual = Buffer.from(hashRecoveryCode(code), 'hex');
    const expected = Buffer.from(expectedHash, 'hex');
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

export async function sendRecoveryCode(email, code) {
    const apiKey = process.env.RESEND_API_KEY;
    const from = process.env.EMAIL_FROM;
    if (!apiKey || !from) {
        throw new Error('Envio de e-mail não configurado.');
    }

    const response = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
            Authorization: `Bearer ${apiKey}`,
            'Content-Type': 'application/json'
        },
        body: JSON.stringify({
            from,
            to: [email],
            subject: 'Código para redefinir sua senha',
            text: `Seu código para redefinir a senha do painel Braz Fitness é: ${code}\n\nEle expira em 10 minutos. Se você não solicitou esta alteração, ignore este e-mail.`
        })
    });

    if (!response.ok) {
        throw new Error(`O serviço de e-mail respondeu com status ${response.status}.`);
    }
}
