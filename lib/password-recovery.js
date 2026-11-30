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

export function normalizeWhatsAppPhone(phone) {
    if (typeof phone !== 'string' || phone.length > 32) return null;
    const normalized = phone.trim().replace(/[\s().-]/g, '');
    if (!/^\+[1-9]\d{7,14}$/.test(normalized)) return null;
    return normalized;
}

export async function sendRecoveryCode(phone, code) {
    const accessToken = process.env.WHATSAPP_ACCESS_TOKEN;
    const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID;
    const templateName = process.env.WHATSAPP_TEMPLATE_NAME;
    const language = process.env.WHATSAPP_TEMPLATE_LANGUAGE || 'pt_BR';
    const apiVersion = process.env.WHATSAPP_API_VERSION || 'v27.0';
    if (!accessToken || !phoneNumberId || !templateName) {
        throw new Error('WhatsApp Business Cloud API não configurada.');
    }
    if (!/^\d+$/.test(phoneNumberId) || !/^v\d+\.\d+$/.test(apiVersion)) {
        throw new Error('Configuração da WhatsApp Business Cloud API inválida.');
    }

    const response = await fetch(`https://graph.facebook.com/${apiVersion}/${phoneNumberId}/messages`, {
        method: 'POST',
        headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json'
        },
        body: JSON.stringify({
            messaging_product: 'whatsapp',
            recipient_type: 'individual',
            to: phone.replace(/\D/g, ''),
            type: 'template',
            template: {
                name: templateName,
                language: { code: language },
                components: [
                    {
                        type: 'body',
                        parameters: [{ type: 'text', text: code }]
                    },
                    {
                        type: 'button',
                        sub_type: 'url',
                        index: '0',
                        parameters: [{ type: 'text', text: code }]
                    }
                ]
            }
        })
    });

    if (!response.ok) {
        throw new Error(`A API do WhatsApp respondeu com status ${response.status}.`);
    }
}
