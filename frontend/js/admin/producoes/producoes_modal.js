import { $ } from "../../utils/dom.js";
import { createButtonElement } from "./producoes_dom.js";
import { closeAdminModal, openAdminModal } from "../admin_modal.js";
import { confirmarAcao } from "../../modules/confirm_dialog.js";
import { carregarOperacao, limparOperacao } from "./producoes_operacao.js";
import { atualizarProdutor, buscarProdutoresAtivos } from "./producoes_api.js";
import * as Notify from "../../utils/notifications.js";
import {
    STATUS_PRODUCAO,
    classificarPrazo,
    formatarData,
    formatarPrazo,
    obterPrazoVariant,
    parseEtapas,
    paraDatetimeLocal,
} from "./producoes_utils.js";

let producaoAtual = null;
let handlersAtuais = {};
let produtoresDisponiveis = null;
let produtoresErro = false;

function setText(id, value, fallback = "Não informado") {
    const element = $(id);
    if (element) element.textContent = value || fallback;
}

async function executar(button, action) {
    if (!button || button.disabled) return null;
    button.disabled = true;
    try {
        return await action();
    } finally {
        button.disabled = false;
    }
}

function renderizarStatus() {
    const select = $("prod_status");
    if (!select) return;
    select.replaceChildren();

    const options = STATUS_PRODUCAO.some(
        (item) => item.value === producaoAtual.status,
    )
        ? STATUS_PRODUCAO
        : [
            {
                value: producaoAtual.status,
                label: `Status desconhecido: ${producaoAtual.status}`,
            },
            ...STATUS_PRODUCAO,
        ];

    options.forEach((item) => {
        const option = document.createElement("option");
        option.value = item.value;
        option.textContent = item.label;
        option.selected = item.value === producaoAtual.status;
        select.appendChild(option);
    });

    select.onchange = async () => {
        const anterior = producaoAtual.status;
        const atualizado = await executar(
            select,
            () => handlersAtuais.onAlterarStatus?.(producaoAtual.id, select.value),
        );
        if (!atualizado) select.value = anterior;
    };
}

function renderizarEtapas() {
    const container = $("prod_etapas");
    if (!container) return;
    container.replaceChildren();

    const etapas = parseEtapas(producaoAtual.etapas);
    if (!etapas.length) {
        container.appendChild(
            Object.assign(document.createElement("p"), {
                textContent: "Nenhuma etapa definida.",
                className: "admin-empty",
            }),
        );
        return;
    }

    etapas.forEach((etapa, index) => {
        const row = document.createElement("div");
        row.className = "producao-etapa-row";

        const label = document.createElement("label");
        const checkbox = document.createElement("input");
        checkbox.type = "checkbox";
        checkbox.checked = etapa.feito;
        const nome = document.createElement("span");
        nome.textContent = etapa.nome;
        label.append(checkbox, nome);

        checkbox.onchange = async () => {
            const novasEtapas = etapas.map((item, itemIndex) => (
                itemIndex === index
                    ? { ...item, feito: checkbox.checked }
                    : item
            ));
            checkbox.disabled = true;
            const atualizado = await handlersAtuais.onSalvarEtapas?.(
                producaoAtual.id,
                novasEtapas,
            );
            if (!atualizado) checkbox.checked = !checkbox.checked;
            checkbox.disabled = false;
        };

        const remover = createButtonElement("Remover", "btn-small btn-danger");
        remover.setAttribute("aria-label", `Remover etapa ${etapa.nome}`);
        remover.onclick = () => executar(remover, () => (
            handlersAtuais.onSalvarEtapas?.(
                producaoAtual.id,
                etapas.filter((_, itemIndex) => itemIndex !== index),
            )
        ));

        row.append(label, remover);
        container.appendChild(row);
    });
}

function renderizarSeletorProdutor() {
    const select = $("prod_produtor_select");
    const salvar = $("btn-save-produtor");
    if (!select) return;
    select.replaceChildren();

    const adicionar = (value, label, disabled = false) => {
        const option = document.createElement("option");
        option.value = value;
        option.textContent = label;
        option.disabled = disabled;
        select.appendChild(option);
    };

    if (!produtoresDisponiveis) {
        adicionar("", produtoresErro ? "Erro ao carregar produtores" : "Carregando produtores...", true);
        select.disabled = true;
        if (salvar) salvar.disabled = true;
        return;
    }

    const bloqueado = producaoAtual.status === "entregue";
    const atualId = producaoAtual.produtor_id;
    if (!atualId) adicionar("", "Selecione um produtor", true);
    if (atualId && !produtoresDisponiveis.some((item) => item.id === atualId)) {
        adicionar(
            String(atualId),
            `${producaoAtual.produtor_nome || `Usuário #${atualId}`} (indisponível)`,
            true,
        );
    }
    produtoresDisponiveis.forEach((item) => adicionar(String(item.id), item.username));
    select.value = atualId ? String(atualId) : "";
    select.disabled = bloqueado;
    if (salvar) {
        salvar.disabled = bloqueado;
        salvar.title = bloqueado ? "Produção entregue: o responsável não pode ser alterado." : "";
    }
}

async function alterarProdutorAtual(produtorId) {
    if (handlersAtuais.onAlterarProdutor) {
        return handlersAtuais.onAlterarProdutor(producaoAtual.id, produtorId);
    }
    try {
        const atualizado = await atualizarProdutor(producaoAtual.id, produtorId);
        atualizarModalProducao(atualizado);
        Notify.success("Responsável atualizado.");
        return atualizado;
    } catch (error) {
        Notify.error(error.message || "Erro ao alterar responsável.");
        return null;
    }
}

async function carregarProdutoresModal() {
    if (produtoresDisponiveis) return;
    produtoresErro = false;
    try {
        // Direct API call: the modal must not depend on producoes.js being the same release
        // (a cached older producoes.js left this select stuck on "Carregando produtores...").
        const lista = await (handlersAtuais.onCarregarProdutores?.() ?? buscarProdutoresAtivos());
        produtoresDisponiveis = Array.isArray(lista) ? lista : [];
    } catch (error) {
        console.error(error);
        produtoresErro = true;
    }
    if (producaoAtual) renderizarSeletorProdutor();
}

function linkEntity(id, entityId, open) {
    const button = document.getElementById(id);
    if (!button) return;
    button.classList.toggle("hidden", !Number.isInteger(entityId));
    button.onclick = Number.isInteger(entityId) ? () => { open().catch(() => {}); } : null;
}

function renderizarResumo() {
    setText("prod_id", producaoAtual.id ? `Produção #${producaoAtual.id}` : "");
    setText("prod_titulo", producaoAtual.titulo);
    setText("prod_cliente", producaoAtual.cliente);
    setText("prod_email", producaoAtual.cliente_email);
    setText("prod_servico", producaoAtual.servico);
    setText("prod_data", formatarData(producaoAtual.created_at));
    setText(
        "prod_produtor",
        producaoAtual.produtor_nome
            || (producaoAtual.produtor_id ? `Usuário #${producaoAtual.produtor_id}` : ""),
    );
    // AUD6-S09-002: client and producer open their own pages.
    const { cliente_id: clienteId, produtor_id: produtorId } = producaoAtual;
    linkEntity("prod_cliente_abrir", clienteId, async () => {
        fecharModalProducao();
        await window.mostrarSecao?.("section-clientes");
        const { abrirCliente } = await import("../clientes/clientes.js");
        await abrirCliente(clienteId);
    });
    linkEntity("prod_produtor_abrir", produtorId, async () => {
        const { openProdutorResumo } = await import("../produtor_resumo.js");
        await openProdutorResumo(produtorId);
    });
    setText(
        "prod_orcamento",
        producaoAtual.orcamento_id ? `Orçamento #${producaoAtual.orcamento_id}` : "",
    );
    setText(
        "prod_proposta",
        producaoAtual.proposta_numero
            ? `${producaoAtual.proposta_numero} (#${producaoAtual.proposta_id})`
            : "",
    );
    setText(
        "prod_prazo_status",
        formatarPrazo(producaoAtual.prazo_entrega, producaoAtual.status),
    );

    const prazoStatus = $("prod_prazo_status");
    if (prazoStatus) {
        const prazoTipo = classificarPrazo(
            producaoAtual.prazo_entrega,
            producaoAtual.status,
        ).tipo;
        prazoStatus.className = `badge badge-${obterPrazoVariant(prazoTipo)}`;
    }

    const observacoes = $("prod_observacoes");
    if (observacoes) observacoes.value = producaoAtual.observacoes || "";

    const prazo = $("prod_prazo");
    if (prazo) prazo.value = paraDatetimeLocal(producaoAtual.prazo_entrega);

    renderizarStatus();
    renderizarSeletorProdutor();
    renderizarEtapas();
}

function registrarAcoes() {
    const produtorSelect = $("prod_produtor_select");
    const salvarProdutor = $("btn-save-produtor");
    if (salvarProdutor) {
        salvarProdutor.onclick = () => executar(salvarProdutor, async () => {
            const produtorId = Number(produtorSelect?.value);
            if (!produtorId || produtorId === producaoAtual.produtor_id) return null;
            const nome = produtorSelect.selectedOptions[0]?.textContent || "o produtor selecionado";
            const confirmado = await confirmarAcao({
                titulo: `Transferir esta produção para ${nome}?`,
                mensagem: "O novo produtor passa a ver a produção no portal e recebe um aviso.",
                consequencias: [
                    "Etapas em aberto do responsável atual passam para o novo produtor.",
                    "Etapas concluídas e repasses por etapa continuam com quem executou.",
                ],
                palavra: null,
                botao: "Transferir",
                tom: "aviso",
            });
            if (!confirmado) return null;
            const atualizado = await alterarProdutorAtual(produtorId);
            if (atualizado && producaoAtual) carregarOperacao(producaoAtual.id);
            return atualizado;
        });
    }

    const prazo = $("prod_prazo");
    const salvarPrazo = $("btn-save-prazo");
    if (salvarPrazo) {
        salvarPrazo.onclick = () => executar(salvarPrazo, () => {
            const iso = prazo?.value ? new Date(prazo.value).toISOString() : null;
            return handlersAtuais.onSalvarPrazo?.(producaoAtual.id, iso);
        });
    }

    const observacoes = $("prod_observacoes");
    const salvarObservacoes = $("btn-save-observacoes");
    if (salvarObservacoes) {
        salvarObservacoes.onclick = () => executar(
            salvarObservacoes,
            () => handlersAtuais.onSalvarObservacoes?.(
                producaoAtual.id,
                observacoes?.value || "",
            ),
        );
    }

    const novaEtapa = $("prod_nova_etapa");
    const adicionarEtapa = $("btn-add-etapa");
    if (adicionarEtapa) {
        adicionarEtapa.onclick = () => executar(adicionarEtapa, async () => {
            const nome = novaEtapa?.value.trim();
            if (!nome) {
                novaEtapa?.focus();
                return null;
            }
            const atualizado = await handlersAtuais.onSalvarEtapas?.(
                producaoAtual.id,
                [...parseEtapas(producaoAtual.etapas), { nome, feito: false }],
            );
            if (atualizado && novaEtapa) novaEtapa.value = "";
            return atualizado;
        });
    }
}

export function abrirModalProducao(producao, handlers = {}) {
    if (!producao) return;
    producaoAtual = { ...producao };
    handlersAtuais = handlers;
    renderizarResumo();
    registrarAcoes();
    document.getElementById("prod-overview-tab")?.click();
    document.querySelectorAll("#modal-producao .admin-disclosure[open]").forEach(details => {
        details.open = false;
    });
    openAdminModal("modal-producao", {
        onRequestClose: fecharModalProducao,
        initialFocus: ".producao-modal-header button",
    });
    carregarOperacao(producaoAtual.id);
    carregarProdutoresModal();
}

export function atualizarModalProducao(producao) {
    if (!producaoAtual || producaoAtual.id !== producao?.id) return;
    producaoAtual = { ...producaoAtual, ...producao };
    renderizarResumo();
    registrarAcoes();
}

export function fecharModalProducao() {
    limparOperacao();
    producaoAtual = null;
    handlersAtuais = {};
    closeAdminModal("modal-producao");
}
