import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const source = await readFile(new URL('../functions/api/[[path]].js', import.meta.url), 'utf8');
const backend = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);

test('los CSV generados coinciden con los respaldos actuales del repositorio', async () => {
    const registros = JSON.parse(await readFile(new URL('../datos/datos.json', import.meta.url), 'utf8'));
    const [csvViajes, csvDinero] = await Promise.all([
        readFile(new URL('../datos/viajes.csv', import.meta.url), 'utf8'),
        readFile(new URL('../datos/dinero.csv', import.meta.url), 'utf8')
    ]);
    assert.equal(backend.generarCsvViajes(registros), csvViajes.replace(/\r\n/g, '\n'));
    assert.equal(backend.generarCsvDinero(registros), csvDinero.replace(/\r\n/g, '\n'));
});

test('CSV de viajes mantiene los balances base y los registros', () => {
    const csv = backend.generarCsvViajes([
        {
            fecha: '2026-11-30',
            conductor: 'Iosu',
            pasajeros: ['Lide'],
            valorViaje: 1
        }
    ]);
    assert.match(csv, /Persona,Balance\n/);
    assert.match(csv, /2026-11-30,Iosu,"Lide",1,1\.00/);
});

test('CSV de dinero incluye pagos mínimos', () => {
    const csv = backend.generarCsvDinero([
        { fecha: '2026-11-30', conductor: 'Iosu', pasajeros: ['Lide'], dinero: 10 }
    ]);
    assert.match(csv, /Pagos mínimos para saldar deudas/);
    assert.match(csv, /Iosu,Lide,5\.00|Lide,Iosu,5\.00/);
});

test('cálculo de pagos mínimos equilibra deudores y acreedores', () => {
    assert.deepEqual(
        backend.calcularPagosMinimos({ Iosu: -5, Lide: 5 }),
        [{ de: 'Iosu', para: 'Lide', cantidad: 5 }]
    );
});

test('los participantes nuevos se calculan en los CSV sin listas fijas', () => {
    const csvViajes = backend.generarCsvViajes([
        { fecha: '2026-11-30', conductor: 'Ane', pasajeros: ['Iosu'], valorViaje: 1 }
    ]);
    assert.match(csvViajes, /Ane,0\.500/);
    assert.match(csvViajes, /Iosu,-0\.640/);

    const csvDinero = backend.generarCsvDinero([
        { fecha: '2026-11-30', conductor: 'Ane', pasajeros: ['Iosu', 'Lide'], dinero: 9 }
    ]);
    assert.match(csvDinero, /Ane,-6\.00/);
    assert.match(csvDinero, /Iosu,3\.00/);
});

test('config rechaza claves incorrectas sin llamar a GitHub', async () => {
    const originalFetch = globalThis.fetch;
    let llamado = false;
    globalThis.fetch = async () => {
        llamado = true;
        throw new Error('No debería contactar GitHub');
    };
    try {
        const response = await backend.onRequest({
            request: new Request('https://kotxea.example/api/config', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ config: { participantes: [{ nombre: 'Ane' }] }, token: 'incorrecta' })
            }),
            env: { USR_TOKEN: 'correcta', GITHUB_TOKEN: 'no-usado' },
            params: { path: ['config'] }
        });
        assert.equal(response.status, 401);
        assert.deepEqual(await response.json(), { error: 'Authentication failed' });
        assert.equal(llamado, false);
    } finally {
        globalThis.fetch = originalFetch;
    }
});

test('verify-token comprueba la clave configurada en Cloudflare', async () => {
    const response = await backend.onRequest({
        request: new Request('https://kotxea.example/api/verify-token', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ token: 'clave-secreta' })
        }),
        env: { USR_TOKEN: 'clave-secreta' },
        params: { path: ['verify-token'] }
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { valid: true });
});

test('escrituras rechazan claves incorrectas sin llamar a GitHub', async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => {
        throw new Error('No debería contactar GitHub');
    };
    try {
        const response = await backend.onRequest({
            request: new Request('https://kotxea.example/api/add', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ registro: { id: 1 }, token: 'incorrecta' })
            }),
            env: { USR_TOKEN: 'correcta', GITHUB_TOKEN: 'no-usado' },
            params: { path: ['add'] }
        });
        assert.equal(response.status, 401);
        assert.deepEqual(await response.json(), { error: 'Authentication failed' });
    } finally {
        globalThis.fetch = originalFetch;
    }
});

test('una operación crea un commit con JSON y los dos CSV en la rama configurada', async () => {
    const originalFetch = globalThis.fetch;
    const calls = [];
    globalThis.fetch = async (input, options = {}) => {
        const url = new URL(input);
        calls.push({ url, options });
        if (url.pathname.endsWith('/git/refs/heads/staging') && options.method === 'PATCH') {
            return Response.json({ object: { sha: 'new-commit' } });
        }
        if (url.pathname.endsWith('/git/ref/heads/staging')) {
            return Response.json({ object: { sha: 'parent-sha' } });
        }
        if (url.pathname.endsWith('/git/commits/parent-sha')) {
            return Response.json({ tree: { sha: 'parent-tree' } });
        }
        if (url.pathname.endsWith('/contents/datos/datos.json')) {
            const content = Buffer.from('[]', 'utf8').toString('base64');
            return Response.json({ encoding: 'base64', content });
        }
        if (url.pathname.endsWith('/git/trees')) {
            return Response.json({ sha: 'new-tree' });
        }
        if (url.pathname.endsWith('/git/commits')) {
            return Response.json({ sha: 'new-commit' });
        }
        throw new Error(`GitHub mock no reconoce ${options.method || 'GET'} ${url}`);
    };
    try {
        const response = await backend.onRequest({
            request: new Request('https://kotxea.example/api/add', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    registro: {
                        id: 1,
                        fecha: '2026-11-30',
                        conductor: 'Iosu',
                        pasajeros: ['Lide'],
                        dinero: 0,
                        valorViaje: 1
                    },
                    token: 'clave-secreta'
                })
            }),
            env: {
                USR_TOKEN: 'clave-secreta',
                GITHUB_TOKEN: 'token-de-prueba',
                GITHUB_BRANCH: 'staging'
            },
            params: { path: ['add'] }
        });
        assert.equal(response.status, 200);
        const treeCall = calls.find(call => call.url.pathname.endsWith('/git/trees'));
        const treePayload = JSON.parse(treeCall.options.body);
        assert.deepEqual(treePayload.tree.map(file => file.path), [
            'datos/datos.json',
            'datos/viajes.csv',
            'datos/dinero.csv'
        ]);
        assert.ok(calls.some(call => call.url.pathname.endsWith('/git/refs/heads/staging')));
    } finally {
        globalThis.fetch = originalFetch;
    }
});
