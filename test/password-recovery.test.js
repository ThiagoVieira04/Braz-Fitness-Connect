import assert from 'node:assert/strict';
import test from 'node:test';
import {
    getAdminSettings,
    hashAdminPassword,
    saveAdminProfile,
    verifyAdminPassword
} from '../lib/admin-profile.js';
import { normalizeWhatsAppPhone } from '../lib/password-recovery.js';
import requestHandler from '../api/password-reset-request.js';
import resetHandler from '../api/password-reset.js';

test('WhatsApp recovery number requires international format and normalizes separators', () => {
    assert.equal(normalizeWhatsAppPhone('+55 (11) 98765-4321'), '+5511987654321');
    assert.equal(normalizeWhatsAppPhone('11 98765-4321'), null);
    assert.equal(normalizeWhatsAppPhone('+0 11 98765-4321'), null);
});

test('WhatsApp code resets the admin password once and expires', async () => {
    process.env.SESSION_SECRET = 'test-secret-for-local-flow';
    process.env.GITHUB_REPO = 'test/repo';
    process.env.GITHUB_TOKEN = 'test-token';
    process.env.WHATSAPP_ACCESS_TOKEN = 'test-whatsapp-token';
    process.env.WHATSAPP_PHONE_NUMBER_ID = '123456789';
    process.env.WHATSAPP_TEMPLATE_NAME = 'admin_password_reset';
    process.env.WHATSAPP_TEMPLATE_LANGUAGE = 'pt_BR';

    let storedContent;
    let storedSha = 'test-sha';
    let sentCode;
    globalThis.fetch = async (input, init = {}) => {
        const url = new URL(input);
        if (url.hostname === 'api.github.com') {
            if (init.method === 'PUT') {
                storedContent = JSON.parse(init.body).content;
                storedSha = `sha-${Date.now()}-${Math.random()}`;
                return new Response('{}', { status: 201 });
            }
            if (!storedContent) return new Response('', { status: 404 });
            return new Response(JSON.stringify({ content: storedContent, sha: storedSha }), { status: 200 });
        }
        if (url.hostname === 'graph.facebook.com') {
            const body = JSON.parse(init.body);
            assert.equal(body.messaging_product, 'whatsapp');
            assert.equal(body.to, '5511987654321');
            assert.equal(body.template.name, 'admin_password_reset');
            assert.equal(body.template.language.code, 'pt_BR');
            sentCode = body.template.components[0].parameters[0].text;
            assert.equal(body.template.components[1].parameters[0].text, sentCode);
            return new Response('{}', { status: 200 });
        }
        throw new Error(`Unexpected fetch target: ${url}`);
    };

    const makeResponse = () => ({
        statusCode: 200,
        setHeader() {},
        status(statusCode) {
            this.statusCode = statusCode;
            return this;
        },
        json(data) {
            this.data = data;
            return this;
        }
    });
    const makeRequest = (body, ip) => ({
        method: 'POST',
        headers: {
            origin: 'https://site.test',
            host: 'site.test',
            'x-forwarded-for': ip
        },
        body
    });

    await saveAdminProfile({
        name: 'Admin',
        username: 'admin',
        recoveryPhone: '+5511987654321',
        passwordHash: await hashAdminPassword('original-admin-password')
    });

    let response = makeResponse();
    await requestHandler(makeRequest({ phone: '+5521999999999' }, '192.0.2.0'), response);
    assert.equal(response.statusCode, 200);
    assert.equal(sentCode, undefined);

    response = makeResponse();
    await requestHandler(makeRequest({ phone: '+55 (11) 98765-4321' }, '192.0.2.1'), response);
    assert.equal(response.statusCode, 200);
    assert.match(sentCode, /^\d{6}$/);
    const invalidCode = sentCode === '000000' ? '000001' : '000000';

    response = makeResponse();
    await resetHandler(makeRequest({
        phone: '+55 11 98765-4321',
        code: invalidCode,
        newPassword: 'new-admin-password-12',
        confirmPassword: 'new-admin-password-12'
    }, '192.0.2.2'), response);
    assert.equal(response.statusCode, 400);

    response = makeResponse();
    await resetHandler(makeRequest({
        phone: '+5511987654321',
        code: sentCode,
        newPassword: 'new-admin-password-12',
        confirmPassword: 'new-admin-password-12'
    }, '192.0.2.3'), response);
    assert.equal(response.statusCode, 200);

    let profile = await getAdminSettings();
    assert.equal(await verifyAdminPassword('new-admin-password-12', profile), true);
    assert.equal(profile.resetCodeHash, undefined);

    response = makeResponse();
    await resetHandler(makeRequest({
        phone: '+5511987654321',
        code: sentCode,
        newPassword: 'another-admin-password',
        confirmPassword: 'another-admin-password'
    }, '192.0.2.4'), response);
    assert.equal(response.statusCode, 400);

    response = makeResponse();
    await requestHandler(makeRequest({ phone: '+5511987654321' }, '192.0.2.5'), response);
    profile = await getAdminSettings();
    profile.resetCodeExpiresAt = Date.now() - 1;
    await saveAdminProfile(profile);

    response = makeResponse();
    await resetHandler(makeRequest({
        phone: '+5511987654321',
        code: sentCode,
        newPassword: 'another-admin-password',
        confirmPassword: 'another-admin-password'
    }, '192.0.2.6'), response);
    assert.equal(response.statusCode, 400);
});
