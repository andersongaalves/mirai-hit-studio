// Proposta criada pelo admin para um cliente cadastrado (pedidos por WhatsApp etc.).
// O preço mostrado vem do servidor, pelo mesmo cálculo da calculadora pública.
import { authFetch } from "../auth.js";
import { openAdminModal, closeAdminModal } from "../admin_modal.js";
import * as Notify from "../../utils/notifications.js";

// Mesmos parâmetros e limites da calculadora (backend/services/orcamento_preco_service.py).
const CAMPOS = {
    duracao: { label: "Duração estimada (s)", tipo: "number", min: 30, max: 7200, padrao: 180 },
    pessoas: { label: "Artistas", tipo: "number", min: 1, max: 50, padrao: 1 },
    canais_voz: { label: "Canais de voz", tipo: "number", min: 1, max: 500, padrao: 5 },
    melodias: { label: "Melodias", tipo: "number", min: 1, max: 500, padrao: 5 },
    inst_aberto: { label: "Instrumental aberto (stems)?", opcoes: [["nao", "Não"], ["sim", "Sim"]] },
    canais_inst: { label: "Canais do instrumental", tipo: "number", min: 1, max: 500, padrao: 1 },
    instrumentacao: {
        label: "Instrumentação",
        opcoes: [["eletronicos", "Eletrônicos"], ["hibridos", "Híbridos"], ["gravados", "100% gravados"]],
    },
    exclusividade: { label: "Exclusividade", opcoes: [["sim", "Sim"], ["nao", "Não (lease)"]] },
    revisoes: { label: "Revisões", opcoes: [["1", "1"], ["2", "2"], ["3", "3"]] },
    prazo: { label: "Prazo desejado", opcoes: [["normal", "Normal"], ["urgente", "Urgente"], ["express", "Express"]] },
};

const moeda = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });

async function request(path, options) {
    const response = await authFetch(path, options);
    const text = await response.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = null; }
    if (!response.ok) {
        const detail = typeof data?.detail === "string" ? data.detail : "Não foi possível concluir a operação.";
        const error = new Error(detail);
        error.status = response.status;
        throw error;
    }
    return data;
}

const postJson = (path, body) => request(path, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
});

let catalogo = new Map();
let requestId = null;
let enviando = false;
let precoRevisao = 0;
let precoTimer = null;
let iniciado = false;

function $(id) {
    return document.getElementById(id);
}

function nomesParametros(item) {
    const nomes = (item?.parametros || "").split(",").map(nome => nome.trim()).filter(nome => CAMPOS[nome]);
    const unicos = [...new Set(nomes)];
    if (unicos.includes("inst_aberto")) unicos.splice(unicos.indexOf("inst_aberto") + 1, 0, "canais_inst");
    return unicos;
}

function criarCampo(nome) {
    const def = CAMPOS[nome];
    const label = document.createElement("label");
    label.className = "admin-form-field";
    label.dataset.parametro = nome;
    label.append(def.label);
    let input;
    if (def.opcoes) {
        input = document.createElement("select");
        def.opcoes.forEach(([value, texto]) => input.add(new Option(texto, value)));
    } else {
        input = document.createElement("input");
        input.type = "number";
        input.min = String(def.min);
        input.max = String(def.max);
        input.step = "1";
        input.required = true;
        input.value = String(def.padrao);
    }
    input.name = `param_${nome}`;
    label.append(input);
    return label;
}

function atualizarCanaisInstrumental() {
    const aberto = $("nova-proposta-form")?.elements.param_inst_aberto;
    const canais = $("nova-proposta-parametros-campos")?.querySelector('[data-parametro="canais_inst"]');
    if (canais) canais.hidden = aberto?.value !== "sim";
}

function renderizarParametros() {
    const form = $("nova-proposta-form");
    const item = catalogo.get(form.elements.servico.value);
    const campos = $("nova-proposta-parametros-campos");
    campos.replaceChildren(...nomesParametros(item).map(criarCampo));
    $("nova-proposta-parametros").hidden = !campos.children.length;
    atualizarCanaisInstrumental();
}

function selecao() {
    const form = $("nova-proposta-form");
    const valor = form.elements.servico.value;
    if (!valor) return null;
    const parametros = {};
    $("nova-proposta-parametros-campos").querySelectorAll("[name^=param_]").forEach(campo => {
        const nome = campo.name.slice(6);
        if (nome === "canais_inst" && form.elements.param_inst_aberto?.value !== "sim") return;
        if (campo.value === "") return;
        parametros[nome] = CAMPOS[nome].opcoes ? campo.value : Number(campo.value);
    });
    return valor.startsWith("combo:")
        ? { combo_id: Number(valor.slice(6)), parametros }
        : { servico_id: Number(valor), parametros };
}

async function atualizarPreco() {
    const alvo = $("nova-proposta-preco");
    const atual = selecao();
    const revisao = ++precoRevisao;
    if (!atual) {
        alvo.textContent = "";
        return;
    }
    const campos = [...$("nova-proposta-parametros-campos").querySelectorAll("input")];
    if (campos.some(campo => !campo.closest("[hidden]") && !campo.checkValidity())) {
        alvo.textContent = "Ajuste os parâmetros para calcular o preço.";
        return;
    }
    alvo.textContent = "Calculando preço...";
    try {
        const data = await postJson("/propostas/cliente/preco", { selecao: atual });
        if (revisao !== precoRevisao) return;
        alvo.textContent = `Preço de catálogo: ${moeda.format(Number(data.valor_total))}. Você pode ajustar itens e descontos no editor da proposta.`;
    } catch (error) {
        if (revisao === precoRevisao) alvo.textContent = error.message;
    }
}

function agendarPreco() {
    clearTimeout(precoTimer);
    precoTimer = setTimeout(atualizarPreco, 250);
}

function preencherSelect(select, itens, rotulo, valor) {
    select.length = 1;
    itens.forEach(item => select.add(new Option(rotulo(item), item.id)));
    if (valor) select.value = String(valor);
}

function preencherCatalogo(select, servicos, combos) {
    select.length = 1;
    catalogo = new Map();
    const grupos = [
        ["Avulsos", servicos.filter(item => (item.categoria || "") !== "combo"), ""],
        ["Combos", combos.filter(item => item.ativo), "combo:"],
    ];
    for (const [rotulo, itens, prefixo] of grupos) {
        if (!itens.length) continue;
        const grupo = document.createElement("optgroup");
        grupo.label = rotulo;
        itens.forEach(item => {
            catalogo.set(`${prefixo}${item.id}`, item);
            grupo.append(new Option(item.nome, `${prefixo}${item.id}`));
        });
        select.append(grupo);
    }
}

function fechar() {
    if (enviando) return;
    clearTimeout(precoTimer);
    precoRevisao += 1;
    closeAdminModal("modal-nova-proposta");
}

async function aoCriar(resultado) {
    // Mostra a lista de orçamentos atualizada e abre o editor da proposta recém-criada.
    await window.mostrarSecao?.("section-orcamentos");
    try {
        const { carregarOrcamentos } = await import("../orcamentos/orcamentos.js");
        await carregarOrcamentos?.();
    } catch (error) {
        console.error(error);
    }
    const { abrirEditorProposta } = await import("./propostas.js");
    await abrirEditorProposta({ id: resultado.orcamento_id });
}

function registrar() {
    if (iniciado) return;
    const form = $("nova-proposta-form");
    if (!form) return;
    iniciado = true;
    $("nova-proposta-cancelar").onclick = fechar;
    form.elements.servico.addEventListener("change", () => {
        renderizarParametros();
        agendarPreco();
    });
    $("nova-proposta-parametros-campos").addEventListener("input", agendarPreco);
    $("nova-proposta-parametros-campos").addEventListener("change", () => {
        atualizarCanaisInstrumental();
        agendarPreco();
    });
    form.onsubmit = async event => {
        event.preventDefault();
        if (enviando || !form.reportValidity()) return;
        const dados = new FormData(form);
        const corpo = {
            request_id: requestId,
            cliente_id: Number(dados.get("cliente_id")),
            selecao: selecao(),
            descricao: String(dados.get("descricao") || ""),
            link_guia: String(dados.get("link_guia") || "").trim() || null,
            produtor_id: dados.get("produtor_id") ? Number(dados.get("produtor_id")) : null,
        };
        enviando = true;
        const botao = form.querySelector('[type="submit"]');
        botao.disabled = true;
        $("nova-proposta-erro").textContent = "";
        try {
            const resultado = await postJson("/propostas/cliente", corpo);
            enviando = false;
            fechar();
            Notify.success("Proposta criada. Revise e envie ao cliente.");
            await aoCriar(resultado);
        } catch (error) {
            $("nova-proposta-erro").textContent = error.message;
        } finally {
            enviando = false;
            botao.disabled = false;
        }
    };
}

export async function abrirNovaProposta({ clienteId = null, opener = null } = {}) {
    registrar();
    const form = $("nova-proposta-form");
    if (!form) return;
    try {
        const [clientes, servicos, combos, produtores] = await Promise.all([
            request("/clientes?ativo=true&ambiente=todos"),
            request("/servicos"),
            request("/catalogo/combos"),
            request("/usuarios/produtores"),
        ]);
        form.reset();
        preencherSelect(form.elements.cliente_id, clientes,
            item => `${item.nome}${item.email ? ` · ${item.email}` : " · sem e-mail"}${item.is_test ? " (teste)" : ""}`,
            clienteId);
        preencherCatalogo(form.elements.servico, servicos, combos);
        preencherSelect(form.elements.produtor_id, produtores, item => item.username);
        renderizarParametros();
        $("nova-proposta-preco").textContent = "";
        $("nova-proposta-erro").textContent = "";
        requestId = crypto.randomUUID();
        openAdminModal("modal-nova-proposta", { opener, onRequestClose: fechar });
    } catch (error) {
        Notify.error(error.message);
    }
}

export function initNovaProposta() {
    const opener = $("nova-proposta");
    if (!opener || opener.dataset.ready) return;
    opener.dataset.ready = "1";
    opener.addEventListener("click", async () => {
        if (opener.disabled) return;
        opener.disabled = true;
        try {
            await abrirNovaProposta({ opener });
        } finally {
            opener.disabled = false;
        }
    });
}
