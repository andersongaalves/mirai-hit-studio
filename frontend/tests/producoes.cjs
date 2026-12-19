const { chromium } = require('playwright');
const { armConfirm } = require('./support/confirm.cjs');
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
            contentType: {
                '.js': 'text/javascript',
                '.css': 'text/css',
            }[path.extname(file)] || 'application/octet-stream',
        });
    } catch {
        return route.fulfill({ status: 404, body: '' });
    }
}

const pageHtml = `<!doctype html><html><head><link rel="stylesheet" href="/css/main.css"><link rel="stylesheet" href="/css/pages/admin.css"></head><body>
<input id="producoes-search"><select id="producoes-status-filter"><option value="todos">Todos</option><option value="aguardando_inicio">Aguardando</option><option value="em_producao">Produção</option><option value="revisao">Revisão</option><option value="finalizado">Finalizado</option><option value="entregue">Entregue</option></select><select id="producoes-prazo-filter"><option value="todos">Todos</option><option value="atrasado">Atrasado</option><option value="proximo">Próximo</option><option value="sem_prazo">Sem prazo</option></select><button id="producoes-clear-filters" class="hidden">Limpar filtros</button>
<p id="producoes-summary"></p>
<div id="producoes-list"></div>
<div id="modal-producao" class="hidden" aria-labelledby="prod_titulo"><div class="modal-content producao-modal-content"><div class="producao-modal-header"><div><span id="prod_id"></span><h2 id="prod_titulo"></h2></div><button aria-label="Fechar detalhes">Fechar</button></div><span id="prod_cliente"></span><span id="prod_email"></span><span id="prod_servico"></span><span id="prod_data"></span><select id="prod_status"></select><span id="prod_produtor"></span><select id="prod_produtor_select"></select><button id="btn-save-produtor">Salvar responsável</button><input id="prod_prazo" type="datetime-local"><span id="prod_prazo_status"></span><span id="prod_orcamento"></span><span id="prod_proposta"></span><div id="prod_etapas"></div><div class="producao-add-etapa"><input id="prod_nova_etapa"><button id="btn-add-etapa">Adicionar etapa</button></div><div id="prod_cotas"></div><div id="prod_politicas"></div><div id="prod_antes_depois" hidden></div><div id="prod_arquivos"></div><form id="prod_arquivo_form"><select id="prod_arquivo_tipo"><option value="material">Material</option></select><input id="prod_arquivo_input" type="file"><select id="prod_arquivo_substitui"></select><input id="prod_arquivo_produtor" type="checkbox"><input id="prod_arquivo_cliente" type="checkbox"><button id="prod_arquivo_enviar">Enviar arquivo</button></form><div id="prod_repasse_resumo"></div><input id="prod_repasse_valor" type="number"><input id="prod_repasse_referencia"><select id="prod_repasse_comprovante"></select><button id="prod_repasse_salvar">Definir repasse</button><button id="prod_repasse_liberar" class="hidden">Liberar repasse</button><button id="prod_repasse_pagar" class="hidden">Registrar pagamento</button><textarea id="prod_observacoes"></textarea><button id="btn-save-observacoes">Salvar observações</button><button id="btn-save-prazo">Salvar prazo</button></div></div>
<script type="module">localStorage.setItem('mirai.auth.admin.access_token','test-token'); const module = await import('/js/admin/producoes/producoes.js'); window.productionModule = module; await module.initProducoes();</script>
</body></html>`;

(async () => {
    const browser = await chromium.launch({
        headless: true,
        channel: process.env.BROWSER_CHANNEL || 'msedge',
    });
    const errors = [];
    const calls = [];
    let failList = false;
    let quotas = [{ tipo: 'previa', max_arquivos: 2, max_versoes: null, max_tamanho_mb: null, max_total_mb: null, formatos: null, origem: 'contrato', arquivos_usados: 2, total_usado_bytes: 2048 }];
    const quotaPuts = [];
    const contract = { publicacao_previa: 'aprovacao_admin', revisoes_excedentes: 'exigir_admin', cliente_ve_etapas: true, cliente_ve_prazos_etapas: true, financeiro_cliente: 'completo', entrega_final: 'apos_quitacao', produtor_ve_contato_cliente: true };
    let policies = { producao_id: 1, vigentes: contract, contrato: contract, excecao: null, motivo: null, atualizado_em: null,
        origens: Object.fromEntries(Object.keys(contract).map(key => [key, 'contrato'])) };
    const policyCalls = [];
    let failStatus = false;
    let holdFiles = false;
    const now = Date.now();
    const productions = [
        { id: 1, titulo: '<img src=x onerror=alert(1)>', cliente: '<script>cliente</script>', cliente_email: 'cliente@example.com', servico: 'Mixagem', status: 'aguardando_inicio', produtor_id: 1, produtor_nome: 'Ana', orcamento_id: 10, proposta_id: 20, proposta_numero: 'PROP-20', observacoes: '<b>nota</b>', etapas: '[]', prazo_entrega: new Date(now - 2 * 86400000).toISOString(), created_at: new Date(now - 10 * 86400000).toISOString(), updated_at: new Date().toISOString() },
        { id: 2, titulo: 'Trilha', cliente: 'Creator', cliente_email: null, servico: 'Tema', status: 'em_producao', produtor_id: null, produtor_nome: null, orcamento_id: 11, proposta_id: null, proposta_numero: null, observacoes: '', etapas: JSON.stringify([{ nome: 'Briefing', feito: true }, { nome: 'Produção', feito: false }]), prazo_entrega: new Date(now + 2 * 86400000).toISOString(), created_at: new Date().toISOString(), updated_at: new Date().toISOString() },
        { id: 3, titulo: 'Finalizada', cliente: 'Artista', cliente_email: null, servico: 'Master', status: 'finalizado', produtor_id: 1, produtor_nome: 'Ana', orcamento_id: 12, proposta_id: null, proposta_numero: null, observacoes: '', etapas: '[]', prazo_entrega: new Date(now - 20 * 86400000).toISOString(), created_at: new Date().toISOString(), updated_at: new Date().toISOString() },
    ];
    let payout = null;
    const releaseBodies = [];
    const contentRequests = [];
    const regenerated = [];
    const comparisonPuts = [];
    let comparisonState = { origem: 'automatica', antes_arquivo_id: null, depois_arquivo_id: null, lufs_antes: -12.5, lufs_depois: -9, ganho_antes_db: 3.5 };
    // Production 3: a Rough Mix preview (tag processed) and the final delivery.
    const finishedFiles = [
        { id: 30, producao_id: 3, tipo: 'previa', nome_exibicao: 'Rough Mix v1.mp3', mime_type: 'audio/mpeg', tamanho_bytes: 2048, versao: 1,
            visivel_produtor: true, visivel_cliente: true, processamento_tag: 'pronto', etapa_id: null, created_at: new Date(now - 5 * 86400000).toISOString() },
        { id: 31, producao_id: 3, tipo: 'entrega', nome_exibicao: 'Master final.wav', mime_type: 'audio/wav', tamanho_bytes: 4096, versao: 1,
            visivel_produtor: true, visivel_cliente: true, processamento_tag: null, etapa_id: null, created_at: new Date(now).toISOString() },
    ];
    const files = [{ id: 8, producao_id: 1, tipo: 'material', nome_exibicao: '<b>material</b>.pdf', tamanho_bytes: 800, versao: 1, visivel_produtor: true, visivel_cliente: false }];

    const producerBodies = [];
    const context = await browser.newContext();
    const page = await context.newPage();
    page.on('pageerror', (error) => errors.push(error.message));
    await context.route('**/*', async (route) => {
        const url = new URL(route.request().url());
        if (url.pathname === '/production-test.html') {
            return route.fulfill({ contentType: 'text/html', body: pageHtml });
        }
        if (url.origin === 'http://localhost:4173') return staticResponse(route);
        if (url.origin !== 'http://localhost:8000') return route.fulfill({ status: 404 });

        calls.push(`${route.request().method()} ${url.pathname}`);
        if (url.pathname === '/clientes') return route.fulfill({ json: [{ id: 9, nome: 'Cliente direto', email: 'direto@example.invalid' }] });
        if (url.pathname === '/servicos') return route.fulfill({ json: [{ id: 5, nome: 'Mixagem' }] });
        if (url.pathname === '/catalogo/combos') return route.fulfill({ json: [{ id: 5, nome: 'Mix + Master', ativo: true }, { id: 6, nome: 'Inativo', ativo: false }] });
        if (url.pathname === '/usuarios/produtores') return route.fulfill({ json: [{ id: 1, username: 'Produtor atual' }, { id: 3, username: 'Produtor direto' }] });
        if (url.pathname === '/producoes/direta') {
            const payload = route.request().postDataJSON();
            assert.equal(payload.cliente_id, 9);
            if (payload.combo_id) {
                assert.equal(payload.combo_id, 5);
                assert.equal(payload.servico_id, undefined);
            } else {
                assert.equal(payload.servico_id, 5);
            }
            assert.equal(payload.produtor_id, 3);
            assert.equal(payload.titulo, 'Single direto');
            assert.match(payload.request_id, /^[0-9a-f-]{36}$/);
            return route.fulfill({ status: 201, json: { ...productions[0], id: 15 } });
        }
        if (url.pathname === '/producoes' && route.request().method() === 'GET') {
            return route.fulfill(failList
                ? { status: 500, json: { detail: 'Falha sintética' } }
                : { json: productions });
        }
        // 5.10: policies in force and the admin exception.
        if (url.pathname === '/producoes/1/politicas') {
            const method = route.request().method();
            if (method === 'PUT') {
                policyCalls.push(route.request().postDataJSON());
                const body = route.request().postDataJSON();
                policies = { ...policies, excecao: body.politicas, motivo: body.motivo,
                    vigentes: { ...policies.contrato, ...body.politicas },
                    origens: Object.fromEntries(Object.keys(policies.contrato).map(key => [key, key in body.politicas ? 'excecao' : 'contrato'])) };
            }
            if (method === 'DELETE') {
                policyCalls.push('DELETE');
                policies = { ...policies, excecao: null, motivo: null, vigentes: policies.contrato,
                    origens: Object.fromEntries(Object.keys(policies.contrato).map(key => [key, 'contrato'])) };
            }
            return route.fulfill({ json: policies });
        }
        // 5.09: contractual quotas and the admin exception.
        if (url.pathname === '/producoes/1/cotas-arquivos') {
            if (route.request().method() === 'PUT') {
                quotaPuts.push(route.request().postDataJSON());
                quotas = route.request().postDataJSON().cotas.map(cota => ({ ...cota, origem: 'admin', arquivos_usados: 0, total_usado_bytes: 0 }));
            }
            return route.fulfill({ json: { producao_id: 1, cotas: quotas, formatos_disponiveis: ['audio/mpeg', 'audio/wav'] } });
        }
        const filesMatch = url.pathname.match(/^\/producoes\/(\d+)\/arquivos$/);
        if (filesMatch && route.request().method() === 'GET') {
            while (holdFiles && filesMatch[1] === '2') await new Promise(resolve => setTimeout(resolve, 10));
            return route.fulfill({ json: filesMatch[1] === '3' ? finishedFiles : files });
        }
        const regenerate = url.pathname.match(/^\/admin\/audio-tag\/previas\/(\d+)\/regenerar$/);
        if (regenerate && route.request().method() === 'POST') {
            regenerated.push(Number(regenerate[1]));
            return route.fulfill({ json: { estado: 'pendente' } });
        }
        if (url.pathname === '/producoes/3/comparativo') {
            if (route.request().method() === 'PUT') {
                comparisonPuts.push(route.request().postDataJSON());
                const body = route.request().postDataJSON();
                comparisonState = body.antes_arquivo_id
                    ? { origem: 'manual', antes_arquivo_id: body.antes_arquivo_id, depois_arquivo_id: body.depois_arquivo_id, lufs_antes: -20, lufs_depois: -9, ganho_antes_db: 11 }
                    : { origem: 'automatica', antes_arquivo_id: null, depois_arquivo_id: null, lufs_antes: -12.5, lufs_depois: -9, ganho_antes_db: 3.5 };
            }
            return route.fulfill({ json: comparisonState });
        }
        if (/^\/producoes\/\d+\/arquivos\/\d+\/conteudo$/.test(url.pathname)) {
            contentRequests.push(url.pathname + url.search);
            return route.fulfill({ body: 'synthetic-audio', contentType: 'audio/mpeg', headers: { 'content-disposition': "attachment; filename*=UTF-8''audio.mp3" } });
        }
        const stagePayoutMatch = url.pathname.match(/^\/producoes\/(\d+)\/repasses-etapas$/);
        if (stagePayoutMatch) return route.fulfill({ json: [{ id: null, etapa_id: 89,
            etapa_nome: `Mix ${stagePayoutMatch[1]}`, bruto_centavos: 50000, produtor_centavos: 40000,
            mirai_centavos: 10000, estado: 'a_receber', bloqueio: null }] });
        const payoutMatch = url.pathname.match(/^\/producoes\/(\d+)\/repasse$/);
        if (payoutMatch && route.request().method() === 'GET') return route.fulfill({ json: payout });
        if (payoutMatch && route.request().method() === 'PUT') {
            payout = { id: 4, producao_id: 1, produtor_id: 1, valor_combinado: route.request().postDataJSON().valor_combinado, moeda: 'BRL', status: 'definido', liberado_em: null, pago_em: null, referencia_pagamento: null, comprovante_arquivo_id: null,
                situacao_cliente: { cobranca_id: 20, cobranca_status: 'parcialmente_paga', valor_total: '500.00', valor_pago: '250.00', producao_status: 'em_andamento',
                    pendencias: ['Cobrança do cliente parcialmente paga.', 'Produção ainda não finalizada.'] } };
            return route.fulfill({ json: payout });
        }
        if (url.pathname === '/producoes/1/repasse/liberar' && route.request().method() === 'POST') {
            releaseBodies.push(route.request().postDataJSON());
            payout = { ...payout, status: 'liberado', liberado_em: new Date().toISOString() };
            return route.fulfill({ json: payout });
        }
        if (url.pathname === '/producoes/1/repasse/pagar' && route.request().method() === 'POST') {
            payout = { ...payout, ...route.request().postDataJSON(), status: 'pago', pago_em: new Date().toISOString() };
            return route.fulfill({ json: payout });
        }
        if (url.pathname === '/producoes/1/repasse/correcao' && route.request().method() === 'PATCH') {
            payout = { ...payout, ...route.request().postDataJSON() };
            return route.fulfill({ json: payout });
        }
        const match = url.pathname.match(/^\/producoes\/(\d+)(?:\/(status|etapas|prazo|observacoes|produtor))?$/);
        if (!match) return route.fulfill({ status: 404, json: { detail: 'Não encontrado' } });
        const item = productions.find((entry) => entry.id === Number(match[1]));
        if (!item) return route.fulfill({ status: 404, json: { detail: 'Produção não encontrada' } });
        if (route.request().method() === 'GET') return route.fulfill({ json: item });
        const payload = route.request().postDataJSON();
        if (match[2] === 'status' && failStatus) {
            failStatus = false;
            return route.fulfill({ status: 422, json: { detail: 'Status inválido' } });
        }
        if (match[2] === 'status') item.status = payload.status;
        if (match[2] === 'etapas') item.etapas = payload.etapas;
        if (match[2] === 'prazo') item.prazo_entrega = payload.prazo_entrega;
        if (match[2] === 'observacoes') item.observacoes = payload.observacoes;
        if (match[2] === 'produtor') {
            producerBodies.push(payload);
            item.produtor_id = payload.produtor_id;
            item.produtor_nome = payload.produtor_id === 3 ? 'Produtor direto' : 'Produtor atual';
            if (payout) payout = { ...payout, produtor_id: payload.produtor_id };
        }
        return route.fulfill({ json: item });
    });

    try {
        await page.goto('http://localhost:4173/production-test.html');
        await page.waitForSelector('.producoes-table tbody tr');
        assert.equal(await page.locator('#producoes-list img').count(), 0);
        assert.equal(await page.locator('.producoes-table tbody tr').count(), 3);
        assert.equal(await page.locator('.producao-card').count(), 3);
        assert.equal(await page.locator('#producoes-summary').textContent(), '3 produções');
        assert.match(await page.locator('.producoes-table tbody tr').first().textContent(), /<script>cliente/);
        assert.match(await page.locator('.producao-card').first().textContent(), /<script>cliente/);
        assert.equal(await page.locator('.producao-card').first().getAttribute('data-prazo'), 'atrasado');
        assert.match(await page.locator('.producao-card').nth(1).textContent(), /1\/2 etapas \(50%\)/);
        assert.ok((await page.locator('.producoes-table tbody tr').first().locator('.badge-danger').textContent()).includes('Atrasada'));
        assert.ok((await page.locator('.producoes-table tbody tr').nth(2).locator('.badge-success').allTextContents()).some((text) => text.includes('Finalizado')));

        for (const width of [320, 375, 390, 414, 768, 1024, 1440]) {
            await page.setViewportSize({ width, height: 900 });
            const mobile = width <= 768;
            assert.equal(await page.locator('.producoes-mobile-view').isVisible(), mobile, `cards em ${width}px`);
            assert.equal(await page.locator('.producoes-table-view').isVisible(), !mobile, `tabela em ${width}px`);
            assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, `overflow em ${width}px`);
        }
        await page.setViewportSize({ width: 1024, height: 900 });

        await page.locator('#producoes-prazo-filter').selectOption('atrasado');
        assert.equal(await page.locator('.producao-card').count(), 1);
        assert.equal(await page.locator('#producoes-summary').textContent(), '1 de 3 produções');
        assert.equal(await page.locator('#producoes-clear-filters').isVisible(), true);
        const listCallsBeforeClear = calls.filter((call) => call === 'GET /producoes').length;
        await page.locator('#producoes-clear-filters').click();
        assert.equal(await page.locator('#producoes-prazo-filter').inputValue(), 'todos');
        assert.equal(await page.locator('#producoes-summary').textContent(), '3 produções');
        assert.equal(calls.filter((call) => call === 'GET /producoes').length, listCallsBeforeClear);
        await page.locator('#producoes-search').fill('PROP-20');
        assert.equal(await page.locator('.producao-card').count(), 1);
        await page.locator('#producoes-search').fill('sem resultado');
        assert.equal(await page.locator('.admin-empty').textContent(), 'Nenhuma produção corresponde aos filtros.');
        await page.locator('#producoes-clear-filters').click();

        const desktopOpener = page.locator('.producoes-table tbody tr').first().getByRole('button', { name: 'Ver detalhes' });
        await desktopOpener.click();
        await page.waitForFunction(() => !document.getElementById('modal-producao').classList.contains('hidden'));
        assert.equal(await page.locator('#modal-producao').evaluate((element) => getComputedStyle(element).position), 'fixed');
        assert.equal(await page.locator('#modal-producao').getAttribute('role'), 'dialog');
        assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('aria-label')), 'Fechar detalhes');
        assert.equal(await page.locator('#modal-producao img').count(), 0);
        assert.equal(await page.locator('#prod_cliente').textContent(), '<script>cliente</script>');
        assert.equal(await page.locator('#prod_proposta').textContent(), 'PROP-20 (#20)');
        await page.waitForFunction(() => document.getElementById('prod_arquivos').textContent.includes('<b>material</b>'));
        assert.equal(await page.locator('#prod_arquivos b, #prod_arquivos script').count(), 0);
        await page.locator('#prod_repasse_valor').fill('250.00');
        await page.locator('#prod_repasse_salvar').click();
        await page.waitForFunction(() => document.getElementById('prod_repasse_resumo').textContent.includes('250,00'));
        assert.equal(payout.produtor_id, 1);
        // AUD6-S10-002: the client situation is shown and releasing asks for a reason.
        assert.match(await page.locator('#prod_repasse_resumo').textContent(), /Cliente pagou R\$\s?250,00 de R\$\s?500,00/);
        assert.match(await page.locator('#prod_repasse_resumo').textContent(), /parcialmente paga/);
        await armConfirm(page, { accept: false });
        await page.locator('#prod_repasse_liberar').click();
        await page.waitForTimeout(100);
        assert.equal(releaseBodies.length, 0);
        await armConfirm(page, { motivo: 'Acordo com o produtor' });
        await page.locator('#prod_repasse_liberar').click();
        await page.waitForFunction(() => document.getElementById('prod_repasse_resumo').textContent.includes('· liberado ·'));
        assert.deepEqual(releaseBodies, [{ motivo_confirmacao: 'Acordo com o produtor' }]);
        await page.locator('#prod_repasse_referencia').fill('PIX-SYNTHETIC');
        await armConfirm(page, { motivo: 'Acordo com o produtor' });
        await page.locator('#prod_repasse_pagar').click();
        await page.waitForFunction(() => document.getElementById('prod_repasse_resumo').textContent.includes('· pago ·'));
        await page.locator('#prod_repasse_valor').fill('275.00');
        await page.locator('#prod_repasse_salvar').click();
        await page.waitForFunction(() => document.getElementById('prod_repasse_resumo').textContent.includes('275,00'));
        assert.equal(payout.referencia_pagamento, 'PIX-SYNTHETIC');
        assert.equal(payout.motivo_confirmacao, 'Acordo com o produtor');
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => document.getElementById('modal-producao').classList.contains('hidden'));
        assert.equal(await desktopOpener.evaluate((element) => element === document.activeElement), true);

        await desktopOpener.click();
        await page.waitForFunction(() => !document.getElementById('modal-producao').classList.contains('hidden'));
        // The responsible producer can be transferred after a confirmation.
        await page.waitForFunction(() => document.getElementById('prod_produtor_select').options.length === 2);
        assert.equal(await page.locator('#prod_produtor_select').inputValue(), '1');
        await page.locator('#prod_produtor_select').selectOption('3');
        await armConfirm(page, { accept: false });
        await page.locator('#btn-save-produtor').click();
        await page.waitForTimeout(100);
        assert.equal(producerBodies.length, 0);
        await armConfirm(page, {});
        await page.locator('#btn-save-produtor').click();
        await page.waitForFunction(() => document.getElementById('prod_produtor').textContent === 'Produtor direto');
        assert.deepEqual(producerBodies, [{ produtor_id: 3 }]);
        assert.equal(await page.locator('#prod_produtor_select').inputValue(), '3');
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => document.getElementById('modal-producao').classList.contains('hidden'));

        await page.setViewportSize({ width: 320, height: 700 });
        const mobileOpener = page.locator('.producao-card').first().getByRole('button', { name: 'Ver detalhes' });
        await mobileOpener.click();
        await page.waitForFunction(() => !document.getElementById('modal-producao').classList.contains('hidden'));
        const modalBounds = await page.locator('.producao-modal-content').boundingBox();
        assert.ok(modalBounds.x >= 0 && modalBounds.x + modalBounds.width <= 320);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);

        await page.locator('#prod_nova_etapa').fill('<b>Briefing</b>');
        await page.locator('#btn-add-etapa').click();
        await page.waitForFunction(() => document.querySelector('#prod_etapas')?.textContent.includes('<b>Briefing</b>'));
        assert.equal(await page.locator('#prod_etapas b').count(), 0);
        await page.locator('#prod_etapas input[type="checkbox"]').check();
        await page.waitForFunction(() => {
            const checkbox = document.querySelector('#prod_etapas input[type="checkbox"]');
            return checkbox?.checked && !checkbox.disabled;
        });
        assert.equal(JSON.parse(productions[0].etapas)[0].feito, true);
        await page.getByRole('button', { name: 'Remover etapa <b>Briefing</b>' }).click();
        await page.waitForFunction(() => document.querySelector('#prod_etapas')?.textContent.includes('Nenhuma etapa definida.'));
        assert.deepEqual(JSON.parse(productions[0].etapas), []);

        await page.waitForFunction(() => document.getElementById('prod_cotas').textContent.includes('2 de 2 arquivo(s)'));
        assert.match(await page.locator('#prod_cotas').textContent(), /Prévias: 2 de 2 arquivo\(s\) \(contrato\)/);
        await page.locator('#prod_cotas').getByRole('button', { name: 'Editar exceção' }).click();
        await page.getByLabel('Arquivos — Prévias').fill('4');
        await page.locator('#prod_cotas').getByRole('button', { name: 'Salvar exceção' }).click();
        await page.waitForFunction(() => document.getElementById('prod_cotas').textContent.includes('(exceção do Admin)'));
        assert.deepEqual(quotaPuts.at(-1).cotas.map(cota => [cota.tipo, cota.max_arquivos]), [['previa', 4]]);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);

        await page.waitForFunction(() => document.getElementById('prod_politicas').textContent.includes('Só após aprovação do Admin'));
        await page.locator('#prod_politicas').getByRole('button', { name: 'Abrir exceção' }).click();
        await page.locator('#prod_politicas').getByLabel('Revisões além das incluídas').selectOption('permitir');
        await page.locator('#prod_politicas').getByRole('button', { name: 'Salvar exceção' }).click();
        assert.equal(policyCalls.length, 0);  // A reason is mandatory.
        await page.locator('#prod_politicas').getByLabel('Motivo da exceção (obrigatório)').fill('Cliente antigo');
        await page.locator('#prod_politicas').getByRole('button', { name: 'Salvar exceção' }).click();
        await page.waitForFunction(() => document.getElementById('prod_politicas').textContent.includes('Motivo da exceção: Cliente antigo'));
        assert.deepEqual(policyCalls.at(-1), { politicas: { revisoes_excedentes: 'permitir' }, motivo: 'Cliente antigo' });
        assert.match(await page.locator('#prod_politicas').textContent(), /Revisões além das incluídas: Permitir \(contadas como extra\) \(exceção do Admin\)/);
        await page.locator('#prod_politicas').getByRole('button', { name: 'Remover exceção' }).click();
        await page.waitForFunction(() => !document.getElementById('prod_politicas').textContent.includes('exceção do Admin'));
        assert.equal(policyCalls.at(-1), 'DELETE');
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);

        await page.locator('#prod_observacoes').fill('<img src=x onerror=alert(1)>');
        await page.locator('#btn-save-observacoes').click();
        await page.waitForFunction(() => document.getElementById('prod_observacoes').value.includes('onerror'));
        assert.equal(productions[0].observacoes, '<img src=x onerror=alert(1)>');

        failStatus = true;
        await page.locator('#prod_status').selectOption('revisao');
        await page.waitForFunction(() => document.getElementById('prod_status').value === 'aguardando_inicio');
        assert.equal(await page.locator('#prod_status').inputValue(), 'aguardando_inicio');
        assert.equal(productions[0].status, 'aguardando_inicio');

        const deadline = await page.evaluate(async () => {
            const utils = await import('/js/admin/producoes/producoes_utils.js');
            const base = new Date('2030-01-10T12:00:00Z');
            return {
                late: utils.classificarPrazo('2030-01-09T12:00:00Z', 'em_producao', base).tipo,
                lateHour: utils.classificarPrazo('2030-01-10T11:00:00Z', 'em_producao', base).tipo,
                near: utils.classificarPrazo('2030-01-12T12:00:00Z', 'em_producao', base).tipo,
                done: utils.classificarPrazo('2030-01-01T12:00:00Z', 'entregue', base).tipo,
            };
        });
        assert.deepEqual(deadline, { late: 'atrasado', lateHour: 'atrasado', near: 'proximo', done: 'finalizado' });

        // A detached financial form must never mutate the production that was just left.
        await page.evaluate(async () => {
            const slot = document.createElement('div');
            slot.id = 'prod_repasses_etapas';
            document.querySelector('.producao-modal-content').append(slot);
            window.operationModule = await import('/js/admin/producoes/producoes_operacao.js');
            await operationModule.carregarOperacao(1);
        });
        await page.locator('#prod_repasses_etapas').getByText('Mix 1', { exact: true }).waitFor();
        await page.evaluate(() => { window.oldIssue = document.querySelector('#prod_repasses_etapas button'); });
        holdFiles = true;
        await page.evaluate(() => { window.switchOperation = operationModule.carregarOperacao(2); });
        assert.equal(await page.locator('#prod_repasses_etapas button').count(), 0);
        await page.evaluate(() => oldIssue.click());
        await page.waitForFunction(() => !oldIssue.disabled);
        assert.equal(calls.filter(call => call === 'POST /producoes/1/repasses-etapas').length, 0);
        holdFiles = false;
        await page.evaluate(() => switchOperation);
        await page.locator('#prod_repasses_etapas').getByText('Mix 2', { exact: true }).waitFor();

        // Before and after: hidden without a rough; Rough Mix vs final, both untagged, for the Admin.
        assert.equal(await page.locator('#prod_antes_depois').isVisible(), false);
        await page.evaluate(() => operationModule.carregarOperacao(3));
        const comparison = page.locator('#prod_antes_depois .before-after');
        await comparison.waitFor();
        assert.match(await comparison.textContent(), /Antes e depois/);
        assert.match(await comparison.textContent(), /Master final\.wav/);
        await comparison.getByRole('button', { name: /^Reproduzir / }).click();
        await page.waitForFunction(() => document.querySelector('#prod_antes_depois audio')?.src.startsWith('blob:'));
        assert.ok(contentRequests.includes('/producoes/3/arquivos/31/conteudo?ouvir=true'), JSON.stringify(contentRequests));
        await comparison.getByRole('button', { name: 'Antes · Rough Mix' }).click();
        await page.waitForFunction(() => document.querySelector('#prod_antes_depois [aria-pressed="true"]')?.textContent.includes('Antes'));
        await page.waitForTimeout(300);
        assert.ok(contentRequests.includes('/producoes/3/arquivos/30/conteudo?versao=original&ouvir=true'), JSON.stringify(contentRequests));
        // The tagged preview can be generated again (fixes the tag level); only previews with a tag offer it.
        assert.equal(await page.getByRole('button', { name: /^Gerar prévia com tag de novo/ }).count(), 1);
        await page.getByRole('button', { name: 'Gerar prévia com tag de novo: Rough Mix v1.mp3' }).click();
        await page.waitForFunction(() => document.body.textContent.includes('substitui a anterior'));
        assert.deepEqual(regenerated, [30]);
        // Loudness match: the rough plays at the final's integrated loudness.
        assert.match(await comparison.textContent(), /Volumes igualados pela versão final \(-9,0 LUFS integrados\): a Rough Mix toca com \+3,5 dB/);
        assert.deepEqual(JSON.parse(await comparison.locator('.file-player').getAttribute('data-ganhos')), { antes: 3.5, depois: 0 });
        // The Admin chooses the pair: both selects, then back to automatic.
        await comparison.locator('summary').click();
        await comparison.getByLabel('Antes (Rough Mix)').selectOption('31');
        await comparison.getByLabel('Depois (versão final)').selectOption('30');
        await comparison.getByRole('button', { name: 'Salvar comparativo' }).click();
        await page.waitForFunction(() => document.querySelector('#prod_antes_depois .file-player__title')?.textContent === 'Rough Mix v1.mp3');
        assert.deepEqual(comparisonPuts, [{ antes_arquivo_id: 31, depois_arquivo_id: 30 }]);
        assert.match(await page.locator('#prod_antes_depois').textContent(), /\+11,0 dB/);
        await page.locator('#prod_antes_depois summary').click();
        await page.locator('#prod_antes_depois').getByRole('button', { name: 'Voltar ao automático' }).click();
        await page.waitForFunction(() => document.querySelector('#prod_antes_depois .file-player__title')?.textContent === 'Master final.wav');
        assert.deepEqual(comparisonPuts.at(-1), { antes_arquivo_id: null, depois_arquivo_id: null });

        failList = true;
        await page.evaluate(() => window.productionModule.carregarProducoes());
        await page.waitForSelector('.admin-error');
        assert.equal(await page.locator('.admin-error').textContent(), 'Não foi possível carregar as produções.');
        assert.equal(errors.length, 0, errors.join('\n'));
        assert.ok(calls.includes('GET /producoes/1'));
        assert.ok(calls.includes('PATCH /producoes/1/etapas'));
        assert.ok(calls.includes('PATCH /producoes/1/observacoes'));
        await page.evaluate(async (html) => {
            const modal = await import('/js/admin/admin_modal.js');
            modal.closeAdminModal('modal-producao');
            const source = new DOMParser().parseFromString(html, 'text/html');
            document.body.append(source.getElementById('nova-producao'), source.getElementById('modal-nova-producao'));
            const { initCriarProducao } = await import('/js/admin/producoes/producoes_create.js');
            initCriarProducao(() => { window.creationDone = true; });
        }, await fs.readFile(path.join(root, 'admin.html'), 'utf8'));
        await page.getByRole('button', { name: 'Nova produção', exact: true }).click();
        const creation = page.getByRole('dialog', { name: 'Nova produção' });
        await creation.getByLabel('Cliente', { exact: true }).selectOption('9');
        await creation.getByLabel('Título', { exact: true }).fill('Single direto');
        await creation.getByLabel('Serviço', { exact: true }).selectOption('5');
        await creation.getByLabel('Produtor', { exact: true }).selectOption('3');
        await creation.getByRole('button', { name: 'Criar produção' }).click();
        await page.waitForFunction(() => window.creationDone === true);
        assert.equal(await creation.isVisible(), false);
        await page.getByRole('button', { name: 'Nova produção', exact: true }).click();
        await creation.getByLabel('Cliente', { exact: true }).selectOption('9');
        await creation.getByLabel('Título', { exact: true }).fill('Single direto');
        assert.equal(await creation.locator('optgroup[label="Combos"] option').count(), 1);
        await creation.getByLabel('Serviço', { exact: true }).selectOption('combo:5');
        await creation.getByLabel('Produtor', { exact: true }).selectOption('3');
        await creation.getByRole('button', { name: 'Criar produção' }).click();
        await creation.waitFor({ state: 'hidden' });
        assert.equal(calls.filter(call => call === 'POST /producoes/direta').length, 2);
        assert.equal(errors.length, 0, errors.join('\n'));
        console.log('PASS: production rendering, urgency, filters, detail, updates, errors and XSS safety.');
    } finally {
        await browser.close();
    }
})().catch((error) => {
    console.error(error);
    process.exitCode = 1;
});
