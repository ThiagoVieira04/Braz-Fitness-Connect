import { getSession } from '../lib/session.js';

const FILE_PATH = 'data/site-config.json';

const DEFAULT_CONFIG = {
    pixKey: '21959019427',
    pixBank: 'Nubank',
    whatsappPhone: '5521987220665',
    instagramUrl: 'https://www.instagram.com/academiabrazfitness?dmpr=MTMzMW5pNTg3NGNo&utm_source=qr',
    facebookUrl: 'https://www.facebook.com/sidlaine.thomaz',
    googleReviewUrl: 'https://g.page/r/CaYM7P8yGrWjEBE/review'
};

const URL_FIELDS = ['instagramUrl', 'facebookUrl', 'googleReviewUrl'];

function githubHeaders() {
    return {
        Authorization: `Bearer ${process.env.GITHUB_TOKEN}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'braz-fitness-admin'
    };
}

function repoUrl() {
    return `https://api.github.com/repos/${process.env.GITHUB_REPO}/contents/${FILE_PATH}`;
}

function githubError(status, context) {
    if (status === 401 || status === 403) {
        return {
            status: 502,
            error: 'Token do GitHub inválido ou sem permissão de Contents (Read and write).'
        };
    }
    if (status === 409) {
        return {
            status: 409,
            error: 'Conflito ao salvar: o arquivo foi alterado. Recarregue a página e tente novamente.'
        };
    }
    if (status === 422) {
        return {
            status: 502,
            error: 'O GitHub rejeitou a atualização (verifique o branch e o token).'
        };
    }
    return {
        status: 502,
        error: `Erro ao acessar o GitHub (${context}: ${status}).`
    };
}

function normalizeHttpUrl(value) {
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    if (!trimmed) return '';
    if (trimmed.length > 500) return null;
    try {
        const url = new URL(trimmed);
        if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
        return trimmed;
    } catch {
        return null;
    }
}

function validateConfig(config) {
    if (!config || typeof config !== 'object' || Array.isArray(config)) return null;

    const pixKey = typeof config.pixKey === 'string' ? config.pixKey.trim() : '';
    if (!pixKey || pixKey.length > 120) return null;

    const pixBank = typeof config.pixBank === 'string' ? config.pixBank.trim() : '';
    if (!pixBank || pixBank.length > 60) return null;

    const whatsappPhone = typeof config.whatsappPhone === 'string' ? config.whatsappPhone.trim() : '';
    if (!/^\d{10,15}$/.test(whatsappPhone)) return null;

    const normalized = { pixKey, pixBank, whatsappPhone };
    for (const field of URL_FIELDS) {
        const value = normalizeHttpUrl(config[field]);
        if (value === null) return null;
        normalized[field] = value;
    }

    return normalized;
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

async function fetchCurrentFile(branch) {
    const url = `${repoUrl()}?ref=${encodeURIComponent(branch)}`;
    const response = await fetch(url, { headers: githubHeaders() });
    if (response.status === 404) return { sha: undefined };
    if (!response.ok) return { error: githubError(response.status, 'GET') };
    const data = await response.json();
    return { sha: data.sha };
}

export default async function handler(req, res) {
    if (!process.env.GITHUB_REPO || !process.env.GITHUB_TOKEN) {
        return res.status(500).json({ error: 'Integração com o GitHub não configurada (GITHUB_REPO/GITHUB_TOKEN).' });
    }

    if (req.method !== 'GET' && req.method !== 'PUT') {
        res.setHeader('Allow', 'GET, PUT');
        return res.status(405).json({ error: 'Método não permitido.' });
    }

    const session = getSession(req);
    if (!session) {
        return res.status(401).json({ error: 'Não autorizado.' });
    }

    if (req.method === 'PUT' && !isSameOrigin(req)) {
        return res.status(403).json({ error: 'Origem inválida.' });
    }

    const branch = process.env.GITHUB_BRANCH || 'main';

    try {
        if (req.method === 'GET') {
            const response = await fetch(`${repoUrl()}?ref=${encodeURIComponent(branch)}`, {
                headers: githubHeaders()
            });
            if (response.status === 404) {
                return res.status(200).json({ config: DEFAULT_CONFIG });
            }
            if (!response.ok) {
                const mapped = githubError(response.status, 'GET');
                console.error('GitHub GET de configurações falhou', response.status);
                return res.status(mapped.status).json({ error: mapped.error });
            }
            const data = await response.json();
            const content = Buffer.from(data.content || '', 'base64').toString('utf8');
            let parsed;
            try {
                parsed = content ? JSON.parse(content) : DEFAULT_CONFIG;
            } catch {
                return res.status(502).json({ error: 'O arquivo de configurações contém dados inválidos.' });
            }
            const normalized = validateConfig(parsed);
            if (!normalized) {
                return res.status(502).json({ error: 'O arquivo de configurações contém dados inválidos.' });
            }
            return res.status(200).json({ config: normalized });
        }

        let body;
        try {
            body = req.body;
            if (Buffer.isBuffer(body)) {
                body = JSON.parse(body.toString('utf8'));
            } else if (typeof body === 'string') {
                body = JSON.parse(body);
            }
        } catch {
            body = null;
        }

        const normalized = validateConfig(body && body.config);
        if (!normalized) {
            return res.status(400).json({ error: 'Dados de Pix e redes sociais inválidos.' });
        }

        const current = await fetchCurrentFile(branch);
        if (current.error) {
            console.error('GitHub GET (PUT configurações) falhou', current.error);
            return res.status(current.error.status).json({ error: current.error.error });
        }

        const content = Buffer.from(`${JSON.stringify(normalized, null, 2)}\n`, 'utf8').toString('base64');
        const putResponse = await fetch(repoUrl(), {
            method: 'PUT',
            headers: githubHeaders(),
            body: JSON.stringify({
                message: `chore: atualiza Pix e redes sociais (${session.sub})`,
                content,
                branch,
                ...(current.sha ? { sha: current.sha } : {})
            })
        });

        if (!putResponse.ok) {
            const details = await putResponse.text();
            console.error('GitHub PUT de configurações falhou', putResponse.status, details);
            const mapped = githubError(putResponse.status, 'PUT');
            return res.status(mapped.status).json({ error: mapped.error });
        }

        return res.status(200).json({ ok: true, config: normalized });
    } catch (error) {
        console.error('Erro em /api/site-config', error);
        return res.status(502).json({ error: 'Erro ao acessar o GitHub.' });
    }
}
