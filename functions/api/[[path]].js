const GITHUB_API = 'https://api.github.com';
const DEFAULT_REPOSITORY = 'iosugomez/kotxea-backend';
const DATA_PATH = 'datos/datos.json';
const CONFIG_PATH = 'datos/config.json';
const CSV_VIAJES_PATH = 'datos/viajes.csv';
const CSV_DINERO_PATH = 'datos/dinero.csv';
const BALANCES_BASE = { Iosu: -0.14, Asier: 0.34, Itziar: -0.27, Lide: 0.07 };
const PARTICIPANTES_POR_DEFECTO = [
    { nombre: 'Iosu', activo: true, color: '#667eea' },
    { nombre: 'Lide', activo: true, color: '#e84393' },
    { nombre: 'Asier', activo: true, color: '#00b894' },
    { nombre: 'Itziar', activo: true, color: '#e17055' }
];

function configPorDefecto() {
    return { participantes: PARTICIPANTES_POR_DEFECTO.map(p => ({ ...p })) };
}

function validarConfig(config) {
    if (!config || typeof config !== 'object' || !Array.isArray(config.participantes)) return false;
    const vistos = new Set();
    for (const p of config.participantes) {
        if (!p || typeof p !== 'object') return false;
        if (typeof p.nombre !== 'string' || !p.nombre.trim() || p.nombre !== p.nombre.trim()) return false;
        const clave = p.nombre.toLowerCase();
        if (vistos.has(clave)) return false;
        vistos.add(clave);
        if (Object.hasOwn(p, 'activo') && typeof p.activo !== 'boolean') return false;
        if (p.color !== undefined && (typeof p.color !== 'string' || !p.color)) return false;
    }
    return vistos.size > 0;
}

class GitHubError extends Error {
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}

function jsonResponse(data, status = 200) {
    return new Response(JSON.stringify(data), {
        status,
        headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store'
        }
    });
}

function csvResponse(data) {
    return new Response(data, {
        headers: {
            'Content-Type': 'text/csv; charset=utf-8',
            'Cache-Control': 'no-store'
        }
    });
}

function githubRepository(env) {
    const repository = env.GITHUB_REPOSITORY || DEFAULT_REPOSITORY;
    const parts = repository.split('/');
    if (parts.length !== 2 || !parts[0] || !parts[1]) {
        throw new Error('GITHUB_REPOSITORY debe tener el formato usuario/repositorio.');
    }
    return parts.map(encodeURIComponent).join('/');
}

async function githubRequest(env, path, options = {}) {
    if (!env.GITHUB_TOKEN) {
        throw new Error('Falta configurar el secreto GITHUB_TOKEN en Cloudflare.');
    }

    const response = await fetch(`${GITHUB_API}/repos/${githubRepository(env)}${path}`, {
        ...options,
        headers: {
            Accept: 'application/vnd.github+json',
            Authorization: `Bearer ${env.GITHUB_TOKEN}`,
            'X-GitHub-Api-Version': '2022-11-28',
            'User-Agent': 'Kotxea-Cloudflare-Worker',
            ...(options.body ? { 'Content-Type': 'application/json' } : {}),
            ...options.headers
        }
    });
    const text = await response.text();
    let result = null;
    if (text) {
        try {
            result = JSON.parse(text);
        } catch {
            result = { message: text };
        }
    }

    if (!response.ok) {
        throw new GitHubError(response.status, result?.message || `GitHub respondió ${response.status}.`);
    }
    return result;
}

function decodeGitHubContent(content) {
    const binary = atob(content.replace(/\s/g, ''));
    const bytes = Uint8Array.from(binary, character => character.charCodeAt(0));
    return new TextDecoder().decode(bytes);
}

async function getFileAtCommit(env, path, commitSha) {
    const encodedPath = path.split('/').map(encodeURIComponent).join('/');
    const query = `?ref=${encodeURIComponent(commitSha)}`;
    try {
        const file = await githubRequest(env, `/contents/${encodedPath}${query}`);
        if (!file?.content || file.encoding !== 'base64') return null;
        return decodeGitHubContent(file.content);
    } catch (error) {
        if (error instanceof GitHubError && error.status === 404) return null;
        throw error;
    }
}

async function currentBranch(env) {
    const branch = env.GITHUB_BRANCH || 'main';
    return {
        branch,
        getRefPath: `/git/ref/heads/${encodeURIComponent(branch)}`,
        updateRefPath: `/git/refs/heads/${encodeURIComponent(branch)}`
    };
}

async function readRecordsAtHead(env, headSha) {
    const content = await getFileAtCommit(env, DATA_PATH, headSha);
    if (!content) return [];
    const data = JSON.parse(content);
    if (!Array.isArray(data)) throw new Error('datos/datos.json no contiene una lista.');
    return data;
}

async function readRecords(env) {
    const { getRefPath } = await currentBranch(env);
    const ref = await githubRequest(env, getRefPath);
    return readRecordsAtHead(env, ref.object.sha);
}

async function readConfig(env) {
    const { getRefPath } = await currentBranch(env);
    const ref = await githubRequest(env, getRefPath);
    const content = await getFileAtCommit(env, CONFIG_PATH, ref.object.sha);
    if (!content) return configPorDefecto();
    try {
        const data = JSON.parse(content);
        return data && Array.isArray(data.participantes) ? data : configPorDefecto();
    } catch {
        return configPorDefecto();
    }
}

async function commitConfig(env, config, commitMessage) {
    const { branch, getRefPath, updateRefPath } = await currentBranch(env);
    for (let attempt = 0; attempt < 4; attempt += 1) {
        const ref = await githubRequest(env, getRefPath);
        const parentSha = ref.object.sha;
        const parent = await githubRequest(env, `/git/commits/${encodeURIComponent(parentSha)}`);
        const tree = await githubRequest(env, '/git/trees', {
            method: 'POST',
            body: JSON.stringify({
                base_tree: parent.tree.sha,
                tree: [
                    {
                        path: CONFIG_PATH,
                        mode: '100644',
                        type: 'blob',
                        content: JSON.stringify(config, null, 2)
                    }
                ]
            })
        });
        const commit = await githubRequest(env, '/git/commits', {
            method: 'POST',
            body: JSON.stringify({
                message: commitMessage,
                tree: tree.sha,
                parents: [parentSha]
            })
        });
        try {
            await githubRequest(env, updateRefPath, {
                method: 'PATCH',
                body: JSON.stringify({ sha: commit.sha, force: false })
            });
            return config;
        } catch (error) {
            if ((error.status === 409 || error.status === 422) && attempt < 3) continue;
            throw error;
        }
    }
    throw new Error(`No se pudo actualizar la rama ${branch} tras varios intentos concurrentes.`);
}

function csvPassengers(registro) {
    return Array.isArray(registro.pasajeros) ? registro.pasajeros : [];
}

export function generarCsvViajes(registros) {
    const saldos = { ...BALANCES_BASE };
    const asegurar = persona => {
        if (typeof persona === 'string' && persona && !Object.hasOwn(saldos, persona)) saldos[persona] = 0;
    };
    for (const registro of registros) {
        if (registro.tipo === 'liquidacion') continue;
        const pasajeros = csvPassengers(registro);
        const conductor = registro.conductor;
        asegurar(conductor);
        for (const pasajero of pasajeros) asegurar(pasajero);
        if (!conductor) continue;
        const valorViaje = Number(registro.valorViaje ?? 1);
        const parte = valorViaje / (pasajeros.length + 1);
        saldos[conductor] += valorViaje - parte;
        for (const pasajero of pasajeros) {
            if (!pasajero) continue;
            saldos[pasajero] -= parte;
        }
    }

    let csv = 'Persona,Balance\n';
    for (const [persona, saldo] of Object.entries(saldos).sort((a, b) => a[1] - b[1])) {
        csv += `${persona},${saldo.toFixed(3)}\n`;
    }
    csv += '\nFecha,Conductor,Pasajeros,Número de Pasajeros,Valor del Viaje\n';
    for (const registro of registros) {
        if (registro.tipo === 'liquidacion') continue;
        const pasajeros = csvPassengers(registro);
        const valorViaje = Number(registro.valorViaje ?? 1);
        csv += `${registro.fecha},${registro.conductor},"${pasajeros.join('|')}",${pasajeros.length},${valorViaje.toFixed(2)}\n`;
    }
    return csv;
}

export function generarCsvDinero(registros) {
    const saldos = Object.fromEntries(PARTICIPANTES_POR_DEFECTO.map(p => [p.nombre, 0]));
    const asegurar = persona => {
        if (typeof persona === 'string' && persona && !Object.hasOwn(saldos, persona)) saldos[persona] = 0;
    };
    for (const registro of registros) {
        const pasajeros = csvPassengers(registro);
        if (registro.tipo === 'liquidacion') {
            if (registro.subtipo === 'total') {
                for (const [persona, ajuste] of Object.entries(registro.ajustes || {})) {
                    asegurar(persona);
                    if (Object.hasOwn(saldos, persona)) saldos[persona] += Number(ajuste);
                }
            } else if (registro.subtipo === 'parcial') {
                const cantidad = Number(registro.cantidad || 0);
                asegurar(registro.de);
                asegurar(registro.para);
                if (Object.hasOwn(saldos, registro.de)) saldos[registro.de] += cantidad;
                if (Object.hasOwn(saldos, registro.para)) saldos[registro.para] -= cantidad;
            }
            continue;
        }

        const dinero = Number(registro.dinero || 0);
        if (dinero > 0 && pasajeros.length > 0) {
            asegurar(registro.conductor);
            for (const pasajero of pasajeros) asegurar(pasajero);
            const deuda = dinero / (pasajeros.length + 1);
            if (Object.hasOwn(saldos, registro.conductor)) {
                saldos[registro.conductor] -= deuda * pasajeros.length;
            }
            for (const pasajero of pasajeros) {
                if (Object.hasOwn(saldos, pasajero)) saldos[pasajero] += deuda;
            }
        }
    }

    let csv = 'Persona,Saldo (€)\n';
    for (const [persona, saldo] of Object.entries(saldos)) {
        csv += `${persona},${saldo.toFixed(2)}\n`;
    }

    const deudores = [];
    const acreedores = [];
    for (const [persona, saldo] of Object.entries(saldos)) {
        if (Number(saldo.toFixed(2)) < 0) deudores.push([persona, Number((-saldo).toFixed(2))]);
        else if (Number(saldo.toFixed(2)) > 0) acreedores.push([persona, Number(saldo.toFixed(2))]);
    }
    const pagos = [];
    let i = 0;
    let j = 0;
    while (i < deudores.length && j < acreedores.length) {
        const [deudor, debe] = deudores[i];
        const [acreedor, cobra] = acreedores[j];
        const pago = Math.min(debe, cobra);
        pagos.push([deudor, acreedor, pago]);
        deudores[i][1] -= pago;
        acreedores[j][1] -= pago;
        if (Math.abs(deudores[i][1]) < 0.01) i += 1;
        if (Math.abs(acreedores[j][1]) < 0.01) j += 1;
    }
    if (pagos.length) {
        csv += '\nPagos mínimos para saldar deudas:\nDeudor,Acreedor,Cantidad (€)\n';
        for (const [deudor, acreedor, cantidad] of pagos) {
            csv += `${deudor},${acreedor},${cantidad.toFixed(2)}\n`;
        }
    }

    csv += '\nFecha,Conductor,Pasajeros,Dinero Total,Dinero por Persona\n';
    for (const registro of registros) {
        const pasajeros = csvPassengers(registro);
        if (registro.tipo === 'liquidacion') {
            if (registro.subtipo === 'parcial') {
                csv += `${registro.fecha},Liquidacion Parcial,"${registro.de || ''}→${registro.para || ''}",${Number(registro.cantidad || 0).toFixed(2)},\n`;
            } else if (registro.subtipo === 'total') {
                csv += `${registro.fecha},Liquidacion Total,,0.00,\n`;
            }
            continue;
        }
        const dinero = Number(registro.dinero || 0);
        if (dinero > 0 && pasajeros.length > 0) {
            const deuda = dinero / (pasajeros.length + 1);
            csv += `${registro.fecha},${registro.conductor},"${pasajeros.join('|')}",${dinero.toFixed(2)},${deuda.toFixed(2)}\n`;
        }
    }
    return csv;
}

export function calcularPagosMinimos(saldos) {
    const deudores = [];
    const acreedores = [];
    for (const [persona, saldo] of Object.entries(saldos)) {
        const redondeado = Number(Number(saldo).toFixed(2));
        if (redondeado < 0) deudores.push([persona, -redondeado]);
        else if (redondeado > 0) acreedores.push([persona, redondeado]);
    }

    const pagos = [];
    let i = 0;
    let j = 0;
    while (i < deudores.length && j < acreedores.length) {
        const [deudor, debe] = deudores[i];
        const [acreedor, cobra] = acreedores[j];
        const cantidad = Math.min(debe, cobra);
        pagos.push({ de: deudor, para: acreedor, cantidad: Number(cantidad.toFixed(2)) });
        deudores[i][1] -= cantidad;
        acreedores[j][1] -= cantidad;
        if (Math.abs(deudores[i][1]) < 0.01) i += 1;
        if (Math.abs(acreedores[j][1]) < 0.01) j += 1;
    }
    return pagos;
}

export async function commitRecords(env, operation, commitMessage) {
    const { branch, getRefPath, updateRefPath } = await currentBranch(env);

    // Use the branch ref as a compare-and-swap: simultaneous operations retry
    // from the latest snapshot instead of overwriting each other's records.
    for (let attempt = 0; attempt < 4; attempt += 1) {
        const ref = await githubRequest(env, getRefPath);
        const parentSha = ref.object.sha;
        const parent = await githubRequest(env, `/git/commits/${encodeURIComponent(parentSha)}`);
        const registros = await readRecordsAtHead(env, parentSha);
        const updated = operation(registros);
        if (!Array.isArray(updated)) throw new Error('La operación no produjo una lista de registros.');
        if (JSON.stringify(updated) === JSON.stringify(registros)) return updated;

        const tree = await githubRequest(env, '/git/trees', {
            method: 'POST',
            body: JSON.stringify({
                base_tree: parent.tree.sha,
                tree: [
                    {
                        path: DATA_PATH,
                        mode: '100644',
                        type: 'blob',
                        content: JSON.stringify(updated, null, 2)
                    },
                    {
                        path: CSV_VIAJES_PATH,
                        mode: '100644',
                        type: 'blob',
                        content: generarCsvViajes(updated)
                    },
                    {
                        path: CSV_DINERO_PATH,
                        mode: '100644',
                        type: 'blob',
                        content: generarCsvDinero(updated)
                    }
                ]
            })
        });
        const commit = await githubRequest(env, '/git/commits', {
            method: 'POST',
            body: JSON.stringify({
                message: commitMessage,
                tree: tree.sha,
                parents: [parentSha]
            })
        });

        try {
            await githubRequest(env, updateRefPath, {
                method: 'PATCH',
                body: JSON.stringify({ sha: commit.sha, force: false })
            });
            return updated;
        } catch (error) {
            if ((error.status === 409 || error.status === 422) && attempt < 3) continue;
            throw error;
        }
    }
    throw new Error(`No se pudo actualizar la rama ${branch} tras varios intentos concurrentes.`);
}

function validToken(requestBody, env) {
    return Boolean(env.USR_TOKEN) && requestBody?.token === env.USR_TOKEN;
}

async function requestJson(request) {
    try {
        return await request.json();
    } catch {
        return null;
    }
}

function timestamp() {
    return new Date().toISOString();
}

function errorResponse(error) {
    const status = error instanceof GitHubError && error.status === 404 ? 404 : 500;
    return jsonResponse({ error: error.message || 'Error interno del backend.' }, status);
}

export async function onRequest(context) {
    const { request, env, params } = context;
    const pathParts = Array.isArray(params?.path) ? params.path : params?.path ? [params.path] : [];
    const endpoint = pathParts.join('/');
    const method = request.method.toUpperCase();

    try {
        if (method === 'GET' && endpoint === 'datos') {
            return jsonResponse(await readRecords(env));
        }
        if (method === 'GET' && endpoint === 'csv/viajes') {
            const registros = await readRecords(env);
            return csvResponse(generarCsvViajes(registros));
        }
        if (method === 'GET' && endpoint === 'csv/dinero') {
            const registros = await readRecords(env);
            return csvResponse(generarCsvDinero(registros));
        }
        if (method === 'POST' && endpoint === 'verify-token') {
            const body = await requestJson(request);
            return jsonResponse({ valid: Boolean(env.USR_TOKEN) && body?.token === env.USR_TOKEN }, body ? 200 : 400);
        }
        if (method === 'GET' && endpoint === 'config') {
            return jsonResponse(await readConfig(env));
        }
        if (method === 'POST' && endpoint === 'config') {
            const body = await requestJson(request);
            if (!body || !validToken(body, env)) {
                return jsonResponse({ error: body?.token ? 'Authentication failed' : 'No data or token provided' }, body?.token ? 401 : 400);
            }
            if (!validarConfig(body.config)) {
                return jsonResponse({ error: 'Invalid config' }, 400);
            }
            const config = await commitConfig(env, body.config, `Update config.json ${timestamp()}`);
            return jsonResponse({ status: 'ok', config });
        }
        if (method === 'POST' && endpoint === 'pagos-minimos') {
            const registros = await requestJson(request);
            if (!Array.isArray(registros)) return jsonResponse({ error: 'No data provided' }, 400);
            const saldos = Object.fromEntries(PARTICIPANTES_POR_DEFECTO.map(p => [p.nombre, 0]));
            const asegurar = persona => {
                if (typeof persona === 'string' && persona && !Object.hasOwn(saldos, persona)) saldos[persona] = 0;
            };
            for (const registro of registros) {
                const pasajeros = csvPassengers(registro);
                const dinero = Number(registro.dinero || 0);
                if (dinero > 0 && pasajeros.length > 0) {
                    asegurar(registro.conductor);
                    for (const pasajero of pasajeros) asegurar(pasajero);
                    const deuda = dinero / (pasajeros.length + 1);
                    if (Object.hasOwn(saldos, registro.conductor)) {
                        saldos[registro.conductor] -= deuda * pasajeros.length;
                    }
                    for (const pasajero of pasajeros) {
                        if (Object.hasOwn(saldos, pasajero)) saldos[pasajero] += deuda;
                    }
                }
            }
            return jsonResponse({ pagos: calcularPagosMinimos(saldos), saldos });
        }

        if (['save', 'add', 'delete', 'edit'].includes(endpoint) && method === 'POST') {
            const body = await requestJson(request);
            if (!body || !validToken(body, env)) {
                return jsonResponse({ error: body?.token ? 'Authentication failed' : 'No data or token provided' }, body?.token ? 401 : 400);
            }

            let registros;
            let message;
            if (endpoint === 'save') {
                if (!Array.isArray(body.data)) return jsonResponse({ error: 'No data or token provided' }, 400);
                registros = await commitRecords(env, () => body.data, `Update datos.json ${timestamp()}`);
                return jsonResponse({ status: 'ok' });
            }
            if (endpoint === 'add') {
                if (!body.registro || typeof body.registro !== 'object') {
                    return jsonResponse({ error: 'No data or token provided' }, 400);
                }
                message = `Add registro ${timestamp()}`;
                registros = await commitRecords(env, current => (
                    current.some(registro => registro.id === body.registro.id)
                        ? current
                        : [...current, body.registro]
                ), message);
            } else if (endpoint === 'delete') {
                if (!Object.hasOwn(body, 'id')) return jsonResponse({ error: 'No data or token provided' }, 400);
                message = `Delete registro ${body.id} ${timestamp()}`;
                registros = await commitRecords(env, current => current.filter(registro => registro.id !== body.id), message);
            } else {
                if (!body.registro || typeof body.registro !== 'object' || !Object.hasOwn(body.registro, 'id')) {
                    return jsonResponse({ error: 'No data or token provided' }, 400);
                }
                message = `Edit registro ${body.registro.id} ${timestamp()}`;
                registros = await commitRecords(env, current => {
                    const index = current.findIndex(registro => registro.id === body.registro.id);
                    if (index < 0) return [...current, body.registro];
                    return current.map((registro, position) => position === index ? body.registro : registro);
                }, message);
            }
            return jsonResponse({ status: 'ok', data: registros });
        }

        if (!['GET', 'POST'].includes(method)) {
            return new Response('Method not allowed', {
                status: 405,
                headers: { Allow: 'GET, POST' }
            });
        }
        return jsonResponse({ error: 'Not found' }, 404);
    } catch (error) {
        return errorResponse(error);
    }
}
