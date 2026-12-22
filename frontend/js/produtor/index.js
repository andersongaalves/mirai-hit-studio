import { exigirSessao, getCurrentUser, logout } from "../admin/auth.js";
import * as api from "./api.js";
import { loadProfileCpf } from "./perfil.js";
import { loadProfilePage } from "./pagina_perfil.js";
import { bindImageCrop } from "../modules/image_crop.js";
import { applyBeatUploadLimits, validateBeatUpload } from "../modules/beat_upload_validation.js";
import { messagesPanel } from "../modules/production_messages.js";
import { stagesPanel } from "../modules/production_stages.js";
import { syncUploadHints } from "../modules/file_quotas.js";
import { startPortalNotifications } from "../modules/portal_notifications.js";
import { startPortalPopups } from "../modules/portal_popup.js";
import { startAccountPassword } from "../modules/account_password.js";
import { loadPortfolioSubmissions } from "../modules/portfolio_submissions.js";
import { loadAudioTag } from "../modules/audio_tags.js";
import { enqueueUpload } from "../modules/upload_tasks.js";
import { beatPreview, pausePreviews } from "../modules/beat_preview.js";
import { beatCard, beatPage } from "../modules/beat_catalog.js";
import { mountBeatFilters } from "../modules/beat_filters.js";
import { watchFilePickers } from "../modules/file_picker.js";
import { selectStage, setStages } from "../modules/stage_files.js";
import { applySettings, renderDashboard, renderDetail, renderList, renderPayouts, setAlert, setCurrentUserId, showView } from "./ui.js";
import { confirmarAcao } from "../modules/confirm_dialog.js";

let productions = [];
let beatUploadConfig = null;
let editingBeat = null;
const BEAT_STATUS = { revisao: "Em revisão", aprovado: "Publicado", rejeitado: "Recusado", vendido: "Vendido" };

// Beat edit: the upload form switches to edit mode, prefilled; files become optional.
function beatFormMode(beat = null) {
    const form = document.getElementById("producer-beat-form");
    editingBeat = beat;
    form.classList.toggle("beat-form--editing", Boolean(beat));
    let banner = form.querySelector(".beat-form__editing");
    if (!beat) {
        banner?.remove();
        form.reset();
        form.elements.capa.required = true;
        form.elements.mp3.required = true;
        form.querySelector("button[type=submit]").textContent = "Enviar para revisão";
        if (beatUploadConfig) applyBeatUploadLimits(form, beatUploadConfig.limits);
        return;
    }
    if (!banner) {
        banner = document.createElement("div");
        banner.className = "beat-form__editing";
        banner.setAttribute("role", "status");
        form.prepend(banner);
    }
    const title = document.createElement("strong");
    title.textContent = `Editando "${beat.titulo}"`;
    const help = document.createElement("p");
    help.textContent = beat.status === "aprovado"
        ? "BPM, key, gêneros e moods mudam na hora. Título, descrição, preços ou arquivos novos tiram o beat do catálogo até a Mirai revisar de novo."
        : "Envie arquivos só se quiser substituí-los. Ao salvar, o beat vai (de novo) para revisão.";
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.className = "btn-outline";
    cancel.textContent = "Cancelar edição";
    cancel.addEventListener("click", () => beatFormMode(null));
    banner.replaceChildren(title, help, cancel);
    form.reset();
    for (const [name, value] of Object.entries({
        titulo: beat.titulo, bpm: beat.bpm, tonalidade: beat.tonalidade, generos: beat.generos, moods: beat.moods,
        descricao: beat.descricao, preco_lease: beat.preco_lease_base, preco_wav: beat.preco_wav_base,
        preco_multitrack: beat.preco_multitrack_base, preco_multitrack_link: beat.preco_multitrack_base,
        preco_exclusivo: beat.preco_exclusivo_base,
    })) {
        if (form.elements[name]) form.elements[name].value = value ?? "";
    }
    form.elements.capa.required = false;
    form.elements.mp3.required = false;
    form.querySelector("button[type=submit]").textContent = "Salvar alterações";
    if (beatUploadConfig) applyBeatUploadLimits(form, beatUploadConfig.limits);
    form.scrollIntoView({ behavior: "smooth", block: "start" });
    form.elements.titulo.focus({ preventScroll: true });
}
bindImageCrop(document.querySelector('#producer-beat-form [name="capa"]'), { ratio: 1, width: 1024 });
watchFilePickers(document.getElementById("producer-content"));
let payouts = [];
const filters = { status: "todos", order: "prazo" };
let filtersInitialized = false;

function route() {
    const match = location.pathname.match(/^\/produtor\/producoes\/(\d+)\/?$/);
    if (match) return { view: "detail", id: Number(match[1]) };
    if (/^\/produtor\/producoes\/?$/.test(location.pathname)) return { view: "productions" };
    if (/^\/produtor\/financeiro\/?$/.test(location.pathname)) return { view: "financeiro" };
    if (/^\/produtor\/portfolio\/?$/.test(location.pathname)) return { view: "portfolio" };
    if (/^\/produtor\/perfil\/?$/.test(location.pathname)) return { view: "perfil" };
    if (/^\/produtor\/catalogo\/?$/.test(location.pathname)) return { view: "catalog" };
    const beat = location.pathname.match(/^\/produtor\/catalogo\/(\d+)\/?$/);
    if (beat) return { view: "catalog-beat", id: Number(beat[1]) };
    if (/^\/produtor\/beats\/?$/.test(location.pathname)) return { view: "beats" };
    return { view: "dashboard" };
}

function navigate(path, state = {}) {
    setAlert();
    pausePreviews();
    history.pushState(state, "", path);
    renderRoute();
}

// Roadmap 5.06: contract stages replace the legacy checklist when the contract has them.
// Loaded after the detail, so a failure keeps the legacy view instead of blocking it.
async function loadStages(production) {
    let data = null;
    try {
        data = await api.listarEtapas(production.id);
    } catch {
        return;
    }
    if (route().view !== "detail" || route().id !== production.id || !data?.etapas?.length) return;
    const panel = document.getElementById("production-stages-panel");
    if (!panel) return;
    panel.replaceChildren(stagesPanel({
        role: "produtor",
        data,
        onChange: async (stage, destino) => {
            await api.atualizarEtapa(production.id, stage.id, { status: destino, status_atual: stage.status });
            await loadStages(production);
        },
        onSelect: stage => {
            selectStage(stage.id);
            document.querySelector(".producer-files")?.scrollIntoView({ behavior: "smooth", block: "start" });
        },
    }));
    setStages(production.id, data.etapas);
}

// Roadmap 5.09: quota hints load after the detail; the server enforces them anyway.
async function loadQuotas(production) {
    let data = null;
    try {
        data = await api.listarCotas(production.id);
    } catch {
        return;
    }
    if (route().view !== "detail" || route().id !== production.id) return;
    syncUploadHints(document, data?.cotas || []);
}

// Roadmap 5.03: the thread loads after the detail so its failure never blocks the production.
async function loadMessages(production, files) {
    const slot = document.getElementById("production-messages-slot");
    if (!slot) return;
    let messages = [];
    let error = "";
    try {
        messages = await api.listarMensagens(production.id);
    } catch {
        error = "Não foi possível carregar as mensagens agora.";
    }
    if (route().view !== "detail" || route().id !== production.id) return;
    slot.replaceChildren(messagesPanel({
        role: "produtor",
        messages,
        files,
        error,
        onSend: async payload => {
            await api.enviarMensagem(production.id, payload);
            await loadMessages(production, files);
        },
    }));
}

async function openDetail(id) {
    setAlert();
    try {
        const [production, files, deliveries] = await Promise.all([
            api.obterProducao(id),
            api.listarArquivos(id),
            api.listarEntregasFinais(id),
        ]);
        productions = productions.map(item => item.id === production.id ? { ...item, ...production } : item);
        renderDetail(production, files, deliveries, {
            onStatus: updateStatus,
            onUpload: uploadFile,
            onDelivery: uploadFinalDelivery,
            onDeliveryLink: openDeliveryLink,
            onDownload: downloadFile,
            onListen: listenFile,
            onEditFile: editFile,
            onEditDelivery: editDelivery,
            onLoadDeliveryLink: loadDeliveryLink,
            onDeleteDelivery: deleteDelivery,
            onDelete: deletePreview,
        });
        showView("detail");
        loadMessages(production, files);
        loadStages(production);
        loadQuotas(production);
    } catch (error) {
        setAlert(error.message, true);
        navigate("/produtor/producoes");
    }
}

function renderRoute() {
    const current = route();
    if (current.view === "beats") {
        loadBeats();
        return;
    }
    if (current.view === "catalog") {
        loadBeatCatalog();
        return;
    }
    if (current.view === "catalog-beat") {
        openCatalogBeat(current.id);
        return;
    }
    if (current.view === "perfil") {
        showView("perfil");
        loadProfilePage(document.getElementById("producer-page-editor"));
        loadProfileCpf(document.getElementById("producer-cpf"));
        loadAudioTag(document.getElementById("producer-audio-tag"));
        return;
    }
    if (current.view === "portfolio") {
        showView("portfolio");
        loadPortfolioSubmissions(document.getElementById("producer-portfolio-content"), { productions });
        return;
    }
    if (current.view === "detail") {
        openDetail(current.id);
        return;
    }
    if (current.view === "productions") {
        renderList(productions, filters, id => navigate(`/produtor/producoes/${id}`));
        showView("productions");
        return;
    }
    if (current.view === "financeiro") {
        renderPayouts(payouts, downloadReceipt);
        showView("financeiro");
        return;
    }
    renderDashboard(productions, payouts);
    showView("dashboard");
}

// AUD6-S08-001: the tag lives in "Meu perfil"; the dashboard only points there when missing.
async function loadTagNotice() {
    const notice = document.getElementById("producer-tag-notice");
    if (!notice) return;
    let tag = null;
    try {
        tag = await api.obterTag();
    } catch {
        notice.classList.add("hidden");
        return;
    }
    if (tag?.tag_id) {
        notice.classList.add("hidden");
        return;
    }
    const text = document.createElement("p");
    text.textContent = tag?.padrao_disponivel
        ? "Você ainda não cadastrou sua tag. Suas prévias usam a tag padrão da Mirai."
        : "Você ainda não cadastrou sua tag. Sem ela, suas prévias não recebem tag.";
    const link = document.createElement("a");
    link.href = "/produtor/perfil";
    link.className = "btn-outline";
    link.textContent = "Cadastrar minha tag";
    link.addEventListener("click", event => {
        event.preventDefault();
        navigate("/produtor/perfil");
    });
    notice.replaceChildren(text, link);
    notice.classList.remove("hidden");
}

async function loadBeats() {
    showView("beats");
    const list = document.getElementById("producer-beats-list");
    list.textContent = "Carregando beats...";
    try {
        const [beats, config] = await Promise.all([api.listarBeats(), api.obterConfiguracaoBeats()]);
        beatUploadConfig = config;
        applyBeatUploadLimits(document.getElementById("producer-beat-form"), config.limits);
        const uploadStatus = document.getElementById("producer-beat-upload-status");
        if (uploadStatus) uploadStatus.textContent = config.ready ? "" : config.message;
        list.replaceChildren(...beats.map(beat => {
            const card = document.createElement("article");
            card.className = "producer-card beat-card producer-beat-card";
            const content = document.createElement("div");
            content.className = "producer-beat-card__content";
            const title = document.createElement("h3"); title.textContent = beat.titulo;
            let cover = null;
            if (beat.capa_url) { cover = document.createElement("img"); cover.className = "beat-cover"; cover.src = beat.capa_url; cover.alt = `Capa de ${beat.titulo}`; }
            const meta = document.createElement("p"); meta.textContent = `${BEAT_STATUS[beat.status] || beat.status} · ${beat.bpm ? `${beat.bpm} BPM · ` : ""}${beat.tonalidade ? `${beat.tonalidade} · ` : ""}${beat.generos || "Sem gênero"}${beat.moods ? ` · ${beat.moods}` : ""}`;
            const prices = document.createElement("p"); prices.className = "beat-card__prices"; prices.textContent = [["MP3", beat.preco_lease], ["WAV", beat.preco_wav], ["Multitrack", beat.preco_multitrack], ["Exclusivo", beat.preco_exclusivo]].filter(([, value]) => value).map(([label, value]) => `${label}: R$ ${Number(value).toFixed(2)}`).join(" · ");
            const audio = beatPreview(() => api.ouvirBeat(beat.id));
            content.append(title, meta, prices, audio);
            if (beat.motivo_rejeicao) { const reason = document.createElement("p"); reason.textContent = beat.motivo_rejeicao; content.append(reason); }
            if (beat.status !== "vendido") {
                const edit = document.createElement("button"); edit.type = "button"; edit.className = "btn-outline beat-card__edit";
                edit.textContent = "Editar"; edit.setAttribute("aria-label", `Editar ${beat.titulo}`);
                edit.addEventListener("click", () => beatFormMode(beat));
                const remove = document.createElement("button"); remove.type = "button"; remove.className = "btn-outline beat-card__delete";
                remove.textContent = "Excluir"; remove.setAttribute("aria-label", `Excluir ${beat.titulo}`);
                remove.addEventListener("click", () => deleteBeat(beat, remove));
                // Over the cover: the square card keeps its content height.
                const tools = document.createElement("div"); tools.className = "beat-card__tools";
                tools.append(edit, remove);
                card.append(tools);
            }
            if (cover) card.append(cover);
            else { const placeholder = document.createElement("div"); placeholder.className = "beat-cover beat-cover--placeholder"; placeholder.setAttribute("aria-hidden", "true"); card.append(placeholder); }
            card.append(content);
            return card;
        }));
        if (!beats.length) list.textContent = "Nenhum beat enviado.";
    } catch (error) { setAlert(error.message, true); list.textContent = ""; }
}

// The catalog stays rendered while a beat page is open, keeping the previews, the
// filters and the scroll position; it is reloaded after a couple of minutes.
const CATALOG_TTL = 120000;
let catalog = null;
let licenseTerms = null;

async function loadBeatCatalog() {
    showView("catalog");
    const list = document.getElementById("producer-catalog-list");
    if (catalog && Date.now() - catalog.at < CATALOG_TTL && catalog.entries.length && list.contains(catalog.entries[0].card)) {
        mountBeatFilters(list, catalog.entries, { idPrefix: "producer-beat-filter" });
        if (catalog.scroll !== null) { window.scrollTo(0, catalog.scroll); catalog.scroll = null; }
        return;
    }
    list.textContent = "Carregando catálogo...";
    try {
        const beats = await api.listarCatalogoBeats();
        const cards = beats.map(beat => beatCard(beat, {
            href: `/produtor/catalogo/${beat.id}`,
            onOpen: () => {
                if (catalog) catalog.scroll = window.scrollY;
                navigate(`/produtor/catalogo/${beat.id}`, { fromCatalog: true });
            },
            loadPreview: () => api.ouvirBeat(beat.id),
        }));
        list.replaceChildren(...cards);
        const entries = beats.map((beat, index) => ({ beat, card: cards[index] }));
        mountBeatFilters(list, entries, { idPrefix: "producer-beat-filter" });
        if (!beats.length) list.textContent = "Nenhum beat disponível no momento.";
        catalog = { at: Date.now(), beats, entries, scroll: null };
    } catch (error) { catalog = null; setAlert(error.message, true); list.textContent = ""; }
}

function backToCatalog() {
    if (history.state?.fromCatalog) history.back();
    else navigate("/produtor/catalogo");
}

let beatRequest = 0;
async function openCatalogBeat(id) {
    const request = ++beatRequest;
    showView("catalog-beat");
    const host = document.getElementById("producer-catalog-beat-content");
    host.textContent = "Carregando beat...";
    window.scrollTo(0, 0);
    const back = () => {
        const button = document.createElement("button"); button.type = "button"; button.className = "btn-outline beat-page__back";
        button.textContent = "Voltar ao catálogo"; button.addEventListener("click", backToCatalog);
        return button;
    };
    try {
        const fresh = catalog && Date.now() - catalog.at < CATALOG_TTL;
        let termsError = false;
        const [beats, terms] = await Promise.all([
            fresh ? catalog.beats : api.listarCatalogoBeats(),
            licenseTerms || api.termosLicencas().then(items => (licenseTerms = items)).catch(() => { termsError = true; return []; }),
        ]);
        if (request !== beatRequest || route().view !== "catalog-beat") return;
        const beat = beats.find(item => item.id === id);
        if (!beat) {
            const missing = document.createElement("p"); missing.className = "beat-page__lead";
            missing.textContent = "Este beat não está mais disponível no catálogo.";
            host.replaceChildren(back(), missing);
            return;
        }
        host.replaceChildren(beatPage(beat, {
            terms,
            termsError,
            loadPreview: () => api.ouvirBeat(beat.id),
            onBack: backToCatalog,
            viewOnlyNote: "Compras são feitas por contas de cliente.",
        }));
    } catch (error) {
        if (request !== beatRequest) return;
        setAlert(error.message, true);
        host.replaceChildren(back());
    }
}

async function updateStatus(id, status, button) {
    button.disabled = true;
    setAlert();
    try {
        const updated = await api.atualizarStatus(id, status);
        productions = productions.map(item => item.id === updated.id ? updated : item);
        // The status is already saved; a file-list failure must not report it as an error.
        const [files, deliveries] = await Promise.all([
            api.listarArquivos(id).catch(() => null),
            api.listarEntregasFinais(id).catch(() => null),
        ]);
        if (files && deliveries) {
            renderDetail(updated, files, deliveries, {
                onStatus: updateStatus,
                onUpload: uploadFile,
                onDelivery: uploadFinalDelivery,
                onDeliveryLink: openDeliveryLink,
                onDownload: downloadFile,
                onListen: listenFile,
                onEditFile: editFile,
            onEditDelivery: editDelivery,
            onLoadDeliveryLink: loadDeliveryLink,
            onDeleteDelivery: deleteDelivery,
                onDelete: deletePreview,
            });
            loadMessages(updated, files);
            loadStages(updated);
            setAlert("Andamento atualizado.");
        } else {
            button.disabled = false;
            setAlert("Andamento atualizado, mas a lista de arquivos não pôde ser recarregada.", true);
        }
    } catch (error) {
        setAlert(error.message, true);
        button.disabled = false;
    }
}

function saveBlob({ blob, filename }) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    link.click();
    // Revoking synchronously can cancel the download in some browsers.
    setTimeout(() => URL.revokeObjectURL(url), 30000);
}

// Listen in the page: the tagged preview or the original upload.
async function listenFile(file, versao) {
    const { blob } = await api.baixarArquivo(file.id, { versao, ouvir: true });
    return blob;
}

async function downloadFile(id, button) {
    button.disabled = true;
    try {
        saveBlob(await api.baixarArquivo(id));
    } catch (error) {
        setAlert(error.message, true);
    } finally {
        button.disabled = false;
    }
}

// Corrections to what the producer sent; the detail reloads so stages and lists stay in sync.
async function editFile(file, changes) {
    await api.editarArquivo(file.id, changes);
    await openDetail(file.producao_id);
    setAlert("Arquivo atualizado.");
}

// New files go through the upload queue (big files, progress); text-only edits save at once.
async function editDelivery(delivery, data) {
    const withFiles = ["arquivo_principal", "wav", "multitrack", "licenca"].some(name => data.get(name)?.size);
    if (withFiles) {
        await enqueueUpload(`/portal/produtor/entregas-finais/${delivery.id}`, data, {
            label: `Edição da entrega · ${data.get("titulo")}`,
            meta: { kind: "producer-production", productionId: delivery.producao_id },
            method: "PUT",
        });
        setAlert("Alterações adicionadas aos envios. A entrega é atualizada quando o envio terminar.");
        return;
    }
    await api.salvarEntregaFinal(delivery.id, data);
    await openDetail(delivery.producao_id);
    setAlert("Entrega atualizada.");
}

async function loadDeliveryLink(delivery) {
    return (await api.obterLinkMultitrack(delivery.id))?.url || "";
}

async function deleteDelivery(delivery, button) {
    if (!await confirmarAcao({ titulo: `Excluir a entrega "${delivery.titulo}"?`, consequencias: ["Todos os arquivos dela são apagados.", "Esta ação não pode ser desfeita."], botao: "Excluir entrega" })) return;
    button.disabled = true;
    setAlert();
    try {
        await api.excluirEntregaFinal(delivery.id);
        await openDetail(delivery.producao_id);
        setAlert("Entrega excluída.");
    } catch (error) {
        setAlert(error.message, true);
        button.disabled = false;
    }
}

async function deleteBeat(beat, button) {
    if (!await confirmarAcao({ titulo: `Excluir o beat "${beat.titulo}"?`, consequencias: ["O beat sai do catálogo e os arquivos dele são apagados.", "Esta ação não pode ser desfeita."], botao: "Excluir beat" })) return;
    button.disabled = true;
    setAlert();
    try {
        await api.excluirBeat(beat.id);
        if (editingBeat?.id === beat.id) beatFormMode(null);
        await loadBeats();
        setAlert("Beat excluído.");
    } catch (error) {
        setAlert(error.message, true);
        button.disabled = false;
    }
}

async function deletePreview(file, button) {
    const kind = file.tipo === "previa" ? "a prévia" : "o arquivo";
    if (!await confirmarAcao({ titulo: `Excluir ${kind} "${file.nome_exibicao}"?`, consequencias: [file.tipo === "previa" ? "A versão com tag sai junto." : "", "Esta ação não pode ser desfeita."], botao: "Excluir" })) return;
    button.disabled = true;
    setAlert();
    try {
        await api.excluirPrevia(file.id);
        setAlert(file.tipo === "previa" ? "Prévia excluída." : "Arquivo excluído.");
        await openDetail(file.producao_id);
    } catch (error) {
        setAlert(error.message, true);
        button.disabled = false;
    }
}

async function downloadReceipt(id, button, byStage = false) {
    button.disabled = true;
    try {
        saveBlob(await (byStage ? api.baixarComprovanteEtapa(id) : api.baixarComprovante(id)));
    } catch (error) {
        setAlert(error.message, true);
    } finally {
        button.disabled = false;
    }
}

async function uploadFile(production, file, type, replacesId, button, note = "", stageId = "") {
    if (button.disabled) return;
    button.disabled = true;
    setAlert();
    try {
        const form = new FormData();
        form.append("arquivo", file);
        form.append("tipo", type);
        if (replacesId) form.append("substitui_arquivo_id", String(replacesId));
        if (note.trim()) form.append("observacao", note.trim());
        if (stageId) form.append("etapa_id", String(stageId));
        await enqueueUpload(`/portal/produtor/producoes/${production.id}/arquivos`, form, {
            label: `${file.name} · ${production.titulo}`,
            meta: { kind: "producer-production", productionId: production.id },
        });
        setAlert("Envio iniciado. Você pode continuar usando o portal e acompanhar em Envios.");
    } catch (error) {
        setAlert(error.message, true);
    } finally {
        button.disabled = false;
    }
}

async function uploadFinalDelivery(production, formData, button, form, disclosure) {
    if (button.disabled) return;
    button.disabled = true;
    setAlert();
    try {
        await enqueueUpload(`/portal/produtor/producoes/${production.id}/entregas-finais`, formData, {
            label: `Entrega final · ${formData.get("titulo")}`,
            meta: { kind: "producer-production", productionId: production.id },
        });
        form.reset();
        form.querySelector('[name="categoria"]').dispatchEvent(new Event("change"));
        disclosure.open = false;
        setAlert("Entrega final adicionada aos envios. Você pode continuar usando o portal.");
    } catch (error) {
        setAlert(error.message, true);
    } finally {
        button.disabled = false;
    }
}

async function openDeliveryLink(delivery, button) {
    button.disabled = true;
    try {
        const result = await api.obterLinkMultitrack(delivery.id);
        window.open(result.url, "_blank", "noopener,noreferrer");
    } catch (error) {
        setAlert(error.message, true);
    } finally {
        button.disabled = false;
    }
}

function denyWrongRole() {
    logout();
    const error = document.getElementById("login-error");
    error.textContent = "Esta área é exclusiva para contas de produtor.";
    error.classList.remove("hidden");
}

async function enterPortal() {
    const user = getCurrentUser();
    if (!user || user.role !== "produtor" || user.is_admin === true) {
        denyWrongRole();
        return;
    }
    setCurrentUserId(user.id);
    // AUD6-S08-001: one "Beats" entry; producers with the beats panel land on their own beats.
    document.getElementById("producer-beats-link").setAttribute("href", user.painel_beats ? "/produtor/beats" : "/produtor/catalogo");
    document.querySelectorAll("[data-beats-panel]").forEach(tab => tab.classList.toggle("hidden", !user.painel_beats));
    if (!user.painel_beats && route().view === "beats") history.replaceState({}, "", "/produtor/catalogo");
    // AUD6-S02-011: people are greeted by their display name, not their login.
    const shownName = user.nome_exibicao?.trim() || user.username;
    document.getElementById("producer-username").textContent = shownName;
    startPortalNotifications(user);
    startPortalPopups();
    startAccountPassword(user);
    document.getElementById("producer-greeting").textContent = shownName;
    document.getElementById("producer-loading").classList.remove("hidden");
    document.querySelectorAll(".producer-view").forEach(item => item.classList.add("hidden"));
    try {
        // Payouts are secondary: a failure there must not block production work.
        const [loadedProductions, payoutResult, loadedSettings, stageResult] = await Promise.all([
            api.listarProducoes(),
            api.listarRepasses().then(value => ({ ok: true, value }), () => ({ ok: false, value: [] })),
            // Settings are secondary: built-in defaults apply when they cannot be loaded.
            api.obterConfiguracao().then(data => data?.config || null).catch(() => null),
            api.listarRepassesEtapas().then(value => ({ ok: true, value }), () => ({ ok: false, value: [] })),
        ]);
        productions = loadedProductions;
        payouts = [...payoutResult.value, ...stageResult.value.filter(row => row.bruto_centavos > 0).map(row => ({
            ...row, valor_combinado: row.produtor_centavos / 100, status: row.estado, por_etapa: true,
        }))];
        applySettings(loadedSettings);
        if (loadedSettings?.filtros && !filtersInitialized) {
            filters.status = loadedSettings.filtros.status_padrao;
            filters.order = loadedSettings.filtros.ordenacao_padrao;
            document.getElementById("producer-status-filter").value = filters.status;
            document.getElementById("producer-order").value = filters.order;
        }
        filtersInitialized = true;
        renderRoute();
        loadTagNotice();
        if (!payoutResult.ok || !stageResult.ok) {
            setAlert("Não foi possível carregar os repasses agora. As produções continuam disponíveis.", true);
        }
    } catch (error) {
        setAlert(error.message, true);
    } finally {
        document.getElementById("producer-loading").classList.add("hidden");
    }
}


document.getElementById("producer-logout").addEventListener("click", logout);
document.getElementById("producer-beat-form").addEventListener("submit", async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const button = form.querySelector("button[type=submit]");
    if (button.disabled) return;
    const status = document.getElementById("producer-beat-upload-status");
    const beat = editingBeat;
    const validation = validateBeatUpload(form, beatUploadConfig, beat
        ? { requireFiles: false, existing: { tem_wav: beat.tem_wav, tem_multitrack: beat.tem_multitrack } }
        : undefined);
    if (!validation.valid) {
        if (status) textStatus(status, validation.message, true);
        return;
    }
    button.disabled = true;
    if (status) textStatus(status, "Adicionando à fila de envios...", false);
    try {
        const body = new FormData(form);
        if (beatUploadConfig.limits.multitrack_mode === "link") {
            body.set("preco_multitrack", body.get("preco_multitrack_link") || "");
            body.delete("preco_multitrack_link");
            body.delete("multitrack");
        } else {
            body.delete("multitrack_url");
            body.delete("preco_multitrack_link");
        }
        for (const name of beat ? ["capa", "mp3", "wav", "multitrack"] : ["wav", "multitrack"]) {
            if (!body.get(name)?.size) body.delete(name);
        }
        if (beat && !body.get("multitrack_url")) body.delete("multitrack_url");
        await enqueueUpload(beat ? `/portal/produtor/beats/${beat.id}` : "/portal/produtor/beats", body, {
            label: `${beat ? "Edição do beat" : "Beat"} · ${body.get("titulo")}`,
            meta: { kind: "producer-beat" },
            method: beat ? "PUT" : "POST",
        });
        if (beat) {
            beatFormMode(null);
            setAlert("Alterações enviadas. Acompanhe em Envios.");
            if (status) textStatus(status, "Edição enviada. Acompanhe em Envios.", false);
        } else {
            form.reset();
            applyBeatUploadLimits(form, beatUploadConfig.limits);
            setAlert("Beat adicionado aos envios. Você pode sair desta tela.");
            if (status) textStatus(status, "Envio iniciado. Acompanhe em Envios.", false);
        }
    }
    catch (error) { setAlert(error.message, true); if (status) textStatus(status, error.message, true); }
    finally { button.disabled = false; }
});

document.addEventListener("mirai:upload-task", event => {
    const task = event.detail;
    if (task.status !== "completed") return;
    if (task.meta?.kind === "producer-beat") loadBeats();
    if (task.meta?.kind === "producer-production" && route().view === "detail" && route().id === task.meta.productionId) {
        openDetail(task.meta.productionId);
    }
});


function textStatus(node, message, error) {
    node.textContent = message;
    node.dataset.state = error ? "error" : "info";
}
document.getElementById("producer-detail-back").addEventListener("click", () => navigate("/produtor/producoes"));
document.getElementById("producer-status-filter").addEventListener("change", event => {
    filters.status = event.target.value;
    renderRoute();
});
document.getElementById("producer-order").addEventListener("change", event => {
    filters.order = event.target.value;
    renderRoute();
});

document.querySelectorAll("a[data-route], a[data-route-tab]").forEach(link => link.addEventListener("click", event => {
    event.preventDefault();
    navigate(link.getAttribute("href"));
}));

window.addEventListener("producer:open", event => navigate(`/produtor/producoes/${event.detail}`));
window.addEventListener("popstate", () => { pausePreviews(); renderRoute(); });
document.addEventListener("admin:logout", () => {
    productions = [];
    payouts = [];
    filtersInitialized = false;
    catalog = null;
    licenseTerms = null;
    applySettings(null);
    setAlert();
});

if (await exigirSessao()) await enterPortal();
