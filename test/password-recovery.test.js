import assert from 'node:assert/strict';
import test from 'node:test';
import {
    getAdminSettings,
    hashAdminPassword,
    saveAdminProfile,
    verifyAdminPassword
} from '../lib/admin-profile.js';
import requestHandler from '../api/password-reset-request.js';
import resetHandler from '../api/password-reset.js';

test('email code resets the admin password once and expires', async () => {
    process.env.SESSION_SECRET = 'test-secret-for-local-flow';
    process.env.GITHUB_REPO = 'test/repo';
    process.env.GITHUB_TOKEN = 'test-token';
    process.env.RESEND_API_KEY = 'test-resend-key';
    process.env.EMAIL_FROM = 'Braz Fitness <admin@example.test>';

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
        if (url.hostname === 'api.resend.com') {
            const body = JSON.parse(init.body);
            sentCode = body.text.match(/: (\d{6})/)[1];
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
        email: 'admin@example.test',
        passwordHash: await hashAdminPassword('original-admin-password')
    });

    let response = makeResponse();
    await requestHandler(makeRequest({ email: 'admin@example.test' }, '192.0.2.1'), response);
    assert.equal(response.statusCode, 200);
    assert.match(sentCode, /^\d{6}$/);
    const invalidCode = sentCode === '000000' ? '000001' : '000000';

    response = makeResponse();
    await resetHandler(makeRequest({
        email: 'admin@example.test',
        code: invalidCode,
        newPassword: 'new-admin-password-12',
        confirmPassword: 'new-admin-password-12'
    }, '192.0.2.2'), response);
    assert.equal(response.statusCode, 400);

    response = makeResponse();
    await resetHandler(makeRequest({
        email: 'admin@example.test',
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
        email: 'admin@example.test',
        code: sentCode,
        newPassword: 'another-admin-password',
        confirmPassword: 'another-admin-password'
    }, '192.0.2.4'), response);
    assert.equal(response.statusCode, 400);

    response = makeResponse();
    await requestHandler(makeRequest({ email: 'admin@example.test' }, '192.0.2.5'), response);
    profile = await getAdminSettings();
    profile.resetCodeExpiresAt = Date.now() - 1;
    await saveAdminProfile(profile);

    response = makeResponse();
    await resetHandler(makeRequest({
        email: 'admin@example.test',
        code: sentCode,
        newPassword: 'another-admin-password',
        confirmPassword: 'another-admin-password'
    }, '192.0.2.6'), response);
    assert.equal(response.statusCode, 400);
});
