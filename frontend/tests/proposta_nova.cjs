const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');

const root = path.resolve(__dirname, '..');

async function staticResponse(route) {
    const url = new URL(route.request().url());
    const file = path.resolve(root, '.' + decodeURIComponent(url.pathname));
    assert.ok(file.startsWith(root + path.sep));
    try {
        return route.fulfill({
            body: await fs.readFile(file),
            contentType: { '.js': 'text/javascript', '.css': 'text/css' }[path.extname(file)] || 'application/octet-stream',
        });
    } catch {
        return route.fulfill({ status: 404, body: '' });
    }
}

// Editor and budget list are stubbed: this suite covers only the creation form.
const editorStub = 'export async function abrirEditorProposta(orcamento) { window.editorAberto = orcamento; }';
const budgetsStub = 'export async function carregarOrcamentos() { window.orcamentosRecarregados = true; }';

const pageHtml = `<!doctype html><html><head><link rel="stylesheet" href="/css/main.css"><link rel="stylesheet" href="/css/pages/admin.css"></head><body>
<div id="host"></div>
<script type="module">localStorage.setItem('mirai.auth.admin.access_token','test-token'); window.mostrarSecao = async (id) => { window.secao = id; };</script>
</body></html>`;

(async () => {
    const browser = await chromium.launch({ headless: true, channel: process.env.BROWSER_CHANNEL || 'msedge' });
    const errors = [];
    const priceBodies = [];
    const createBodies = [];
    let failCreate = true;
    const context = await browser.newContext();
    const page = await context.newPage();
    page.on('pageerror', (error) => errors.push(error.message));
    await context.route('**/*', async (route) => {
        const url = new URL(route.request().url());
        if (url.pathname === '/proposta-nova-test.html') return route.fulfill({ contentType: 'text/html', body: pageHtml });
        if (url.pathname === '/js/admin/propostas/propostas.js') return route.fulfill({ contentType: 'text/javascript', body: editorStub });
        if (url.pathname === '/js/admin/orcamentos/orcamentos.js') return route.fulfill({ contentType: 'text/javascript', body: budgetsStub });
        if (url.origin === 'http://localhost:4173') return staticResponse(route);
        if (url.origin !== 'http://localhost:8000') return route.fulfill({ status: 404 });
        if (url.pathname === '/clientes') return route.fulfill({ json: [
            { id: 7, nome: 'Cliente Zap', email: 'zap@example.com', is_test: false },
            { id: 8, nome: '<b>Sem email</b>', email: null, is_test: false },
        ] });
        if (url.pathname === '/servicos') return route.fulfill({ json: [
            { id: 1, nome: 'Mixagem', categoria: 'mix', parametros: 'duracao,inst_aberto,revisoes,descricao' },
            { id: 2, nome: 'Combo legado', categoria: 'combo', parametros: '' },
        ] });
        if (url.pathname === '/catalogo/combos') return route.fulfill({ json: [
            { id: 4, nome: 'Mix + Master', ativo: true, parametros: 'prazo' },
            { id: 5, nome: 'Inativo', ativo: false, parametros: '' },
        ] });
        if (url.pathname === '/usuarios/produtores') return route.fulfill({ json: [{ id: 3, username: 'Produtor A' }] });
        if (url.pathname === '/propostas/cliente/preco') {
            const body = route.request().postDataJSON();
            priceBodies.push(body);
            const extra = (body.selecao.parametros.duracao || 180) - 180;
            return route.fulfill({ json: { servico: 'Mixagem', valor_total: (200 + extra * 0.1).toFixed(2), parametros: [], resumo: [] } });
        }
        if (url.pathname === '/propostas/cliente') {
            createBodies.push(route.request().postDataJSON());
            if (failCreate) {
                failCreate = false;
                return route.fulfill({ status: 422, json: { detail: 'Cadastre o e-mail do cliente antes de criar a proposta.' } });
            }
            return route.fulfill({ status: 201, json: { orcamento_id: 42, proposta: { id: 9, status: 'rascunho' } } });
        }
        return route.fulfill({ status: 404, json: { detail: 'Não encontrado' } });
    });

    try {
        await page.goto('http://localhost:4173/proposta-nova-test.html');
        await page.evaluate(async (html) => {
            const source = new DOMParser().parseFromString(html, 'text/html');
            document.body.append(source.getElementById('nova-proposta'), source.getElementById('modal-nova-proposta'));
            const { initNovaProposta } = await import('/js/admin/propostas/proposta_nova.js');
            initNovaProposta();
        }, await fs.readFile(path.join(root, 'admin.html'), 'utf8'));

        await page.getByRole('button', { name: 'Nova proposta', exact: true }).click();
        const dialog = page.getByRole('dialog', { name: 'Nova proposta' });
        await dialog.waitFor();
        const serviceOptions = await dialog.getByLabel('Serviço', { exact: true }).locator('option').allTextContents();
        assert.deepEqual(serviceOptions, ['Selecione', 'Mixagem', 'Mix + Master']);
        assert.match(await dialog.getByLabel('Cliente', { exact: true }).textContent(), /<b>Sem email<\/b> · sem e-mail/);
        assert.equal(await page.locator('#modal-nova-proposta b').count(), 0);
        assert.equal(await page.locator('#nova-proposta-parametros').isHidden(), true);

        await dialog.getByLabel('Cliente', { exact: true }).selectOption('7');
        await dialog.getByLabel('Serviço', { exact: true }).selectOption('1');
        assert.equal(await page.locator('#nova-proposta-parametros').isVisible(), true);
        assert.equal(await dialog.getByLabel('Duração estimada (s)').inputValue(), '180');
        assert.equal(await dialog.getByLabel('Canais do instrumental').isHidden(), true);
        await page.waitForFunction(() => document.getElementById('nova-proposta-preco').textContent.includes('200,00'));

        await dialog.getByLabel('Duração estimada (s)').fill('240');
        await dialog.getByLabel('Instrumental aberto (stems)?').selectOption('sim');
        assert.equal(await dialog.getByLabel('Canais do instrumental').isVisible(), true);
        await dialog.getByLabel('Canais do instrumental').fill('4');
        await dialog.getByLabel('Revisões').selectOption('2');
        await page.waitForFunction(() => document.getElementById('nova-proposta-preco').textContent.includes('206,00'));
        assert.deepEqual(priceBodies.at(-1), {
            selecao: { servico_id: 1, parametros: { duracao: 240, inst_aberto: 'sim', canais_inst: 4, revisoes: '2' } },
        });

        await dialog.getByLabel('Descrição do pedido').fill('Mix do single pedido no WhatsApp');
        await dialog.getByLabel('Link de referência').fill('https://example.com/ref');
        await dialog.getByLabel('Produtor', { exact: true }).selectOption('3');
        await dialog.getByRole('button', { name: 'Criar e abrir proposta' }).click();
        await page.waitForFunction(() => document.getElementById('nova-proposta-erro').textContent.includes('e-mail'));
        assert.equal(await dialog.isVisible(), true);

        await dialog.getByRole('button', { name: 'Criar e abrir proposta' }).click();
        await page.waitForFunction(() => window.editorAberto?.id === 42);
        assert.equal(createBodies.length, 2);
        assert.equal(createBodies[0].request_id, createBodies[1].request_id, 'retry keeps the idempotency key');
        const { request_id: requestId, ...body } = createBodies[1];
        assert.match(requestId, /^[0-9a-f-]{36}$/);
        assert.deepEqual(body, {
            cliente_id: 7,
            selecao: { servico_id: 1, parametros: { duracao: 240, inst_aberto: 'sim', canais_inst: 4, revisoes: '2' } },
            descricao: 'Mix do single pedido no WhatsApp',
            link_guia: 'https://example.com/ref',
            produtor_id: 3,
        });
        assert.equal(await page.evaluate(() => window.secao), 'section-orcamentos');
        assert.equal(await page.evaluate(() => window.orcamentosRecarregados), true);
        await page.waitForFunction(() => document.getElementById('modal-nova-proposta').classList.contains('hidden'));

        // A combo uses its own parameters; reopening starts a new request and can preselect a client.
        await page.evaluate(async () => {
            const { abrirNovaProposta } = await import('/js/admin/propostas/proposta_nova.js');
            await abrirNovaProposta({ clienteId: 8 });
        });
        await dialog.waitFor();
        assert.equal(await dialog.getByLabel('Cliente', { exact: true }).inputValue(), '8');
        await dialog.getByLabel('Serviço', { exact: true }).selectOption('combo:4');
        assert.equal(await dialog.getByLabel('Prazo desejado').isVisible(), true);
        assert.equal(await dialog.getByLabel('Duração estimada (s)').count(), 0);
        await dialog.getByLabel('Prazo desejado').selectOption('urgente');
        await page.waitForFunction(() => document.getElementById('nova-proposta-preco').textContent.includes('Preço de catálogo'));
        assert.deepEqual(priceBodies.at(-1), { selecao: { combo_id: 4, parametros: { prazo: 'urgente' } } });
        await dialog.getByRole('button', { name: 'Cancelar' }).click();
        await page.waitForFunction(() => document.getElementById('modal-nova-proposta').classList.contains('hidden'));

        assert.equal(errors.length, 0, errors.join('\n'));
        console.log('PASS: admin proposal for a registered client: catalog, parameters, server price, retry and editor handoff.');
    } finally {
        await browser.close();
    }
})().catch((error) => {
    console.error(error);
    process.exit(1);
});
