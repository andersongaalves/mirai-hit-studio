"""Proposta criada pelo admin para um cliente ja cadastrado (atendimento por WhatsApp etc.).

O admin escolhe o cliente, o servico ou combo e os mesmos parametros da calculadora publica.
O preco sai do catalogo, pelo mesmo calculo do formulario publico; nada vem do navegador.
O resultado e um orcamento ja vinculado a conta do cliente e o rascunho da proposta, que
segue o fluxo normal: editar, enviar, o cliente aceita e paga pelo portal.
"""
import hashlib

from models.cliente import ClienteModel
from models.combo import ComboModel
from core.enums import OrcamentoStatus
from models.orcamento import OrcamentoModel
from models.servico import ServicoModel
from models.usuario import UsuarioModel
from services import audit_service, orcamento_preco_service, proposta_service
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

ROTULOS = {
    "duracao": ("Duração", lambda v, _: f"{v}s"),
    "pessoas": ("Artistas", lambda v, _: str(v)),
    "canais_voz": ("Canais de voz", lambda v, _: str(v)),
    "melodias": ("Melodias", lambda v, _: str(v)),
    "inst_aberto": ("Instrumental aberto", lambda v, p: f"Sim ({p.get('canais_inst', 1)} canais)" if v == "sim" else "Não"),
    "instrumentacao": ("Instrumentação", lambda v, _: {"eletronicos": "Eletrônicos", "hibridos": "Híbridos",
                                                       "gravados": "100% gravados"}.get(v, v)),
    "exclusividade": ("Exclusividade", lambda v, _: "Sim" if v == "sim" else "Não (lease)"),
    "revisoes": ("Revisões", lambda v, _: str(v)),
    "prazo": ("Prazo", lambda v, _: {"normal": "Normal", "urgente": "Urgente", "express": "Express"}.get(v, v)),
}
PADROES = {"duracao": 180, "pessoas": 1, "canais_voz": 5, "melodias": 5, "inst_aberto": "nao",
           "canais_inst": 1, "instrumentacao": "eletronicos", "exclusividade": "sim", "revisoes": "1",
           "prazo": "normal"}


class PropostaClienteInvalida(Exception):
    pass


class PropostaClienteConflito(Exception):
    pass


def _parametros_do_item(db: Session, selecao) -> list[str]:
    if selecao.combo_id is not None:
        model = db.get(ComboModel, selecao.combo_id)
        if model is None or not model.ativo:
            raise PropostaClienteInvalida("Combo ativo nao encontrado.")
        from services import combo_service

        texto = combo_service.serializar(model)["parametros"]
    else:
        model = db.get(ServicoModel, selecao.servico_id)
        if model is None or (model.categoria or "") == "combo":
            raise PropostaClienteInvalida("Servico nao encontrado.")
        texto = model.parametros or ""
    return [nome.strip() for nome in dict.fromkeys(texto.split(",")) if nome.strip() in ROTULOS]


def _calcular(db: Session, selecao):
    nomes = _parametros_do_item(db, selecao)
    try:
        servico, preco = orcamento_preco_service.calcular(db, selecao)
    except orcamento_preco_service.SelecaoInvalida:
        raise PropostaClienteInvalida("Parametros invalidos para o servico escolhido.") from None
    return nomes, servico, preco


def _resumo(nomes, parametros) -> list[str]:
    valores = {**PADROES, **parametros}
    linhas = []
    for nome in nomes:
        rotulo, formatar = ROTULOS[nome]
        linhas.append(f"{rotulo}: {formatar(str(valores[nome]), valores)}")
    return linhas


def preco(db: Session, selecao):
    nomes, servico, valor = _calcular(db, selecao)
    return {"servico": servico, "valor_total": valor, "parametros": nomes,
            "resumo": _resumo(nomes, selecao.parametros)}


def _resultado(db: Session, orcamento):
    proposta = proposta_service.criar_por_orcamento(db, orcamento.id)
    return {"orcamento_id": orcamento.id, "proposta": proposta}


def criar(db: Session, dados, actor):
    key = str(dados.request_id)
    fingerprint = hashlib.sha256(dados.model_dump_json().encode()).hexdigest()

    def existente():
        orcamento = db.query(OrcamentoModel).filter_by(idempotency_key=key).first()
        if orcamento is None:
            return None
        if orcamento.request_hash != fingerprint:
            raise PropostaClienteConflito("Solicitacao ja utilizada com outros dados.")
        return orcamento

    anterior = existente()
    if anterior is not None:
        return _resultado(db, anterior)

    cliente = db.get(ClienteModel, dados.cliente_id)
    if cliente is None or not cliente.ativo:
        raise PropostaClienteInvalida("Cliente ativo nao encontrado.")
    if not cliente.email:
        raise PropostaClienteInvalida(
            "Cadastre o e-mail do cliente antes de criar a proposta: e por ele que o cliente acessa o portal."
        )
    if dados.produtor_id is not None:
        produtor = db.get(UsuarioModel, dados.produtor_id)
        if produtor is None or not produtor.ativo or produtor.role != "produtor":
            raise PropostaClienteInvalida("Produtor ativo nao encontrado.")

    nomes, servico, valor = _calcular(db, dados.selecao)
    partes = []
    if dados.descricao.strip():
        partes.append(dados.descricao.strip())
    resumo = _resumo(nomes, dados.selecao.parametros)
    if resumo:
        partes.append("Parâmetros:\n" + "\n".join(f"- {linha}" for linha in resumo))
    partes.append("Proposta criada pelo administrador para o cliente.")

    try:
        orcamento = OrcamentoModel(
            nome_cliente=cliente.nome[:120], email=cliente.email, whatsapp=cliente.telefone,
            cliente_id=cliente.id, servico=servico[:100], valor_total=float(valor),
            link_guia=dados.link_guia, detalhes="\n\n".join(partes),
            status=OrcamentoStatus.EM_ANALISE.value, produtor_id=dados.produtor_id,
            is_test=cliente.is_test, idempotency_key=key, request_hash=fingerprint,
        )
        db.add(orcamento)
        db.flush()
        audit_service.record(
            db, actor=actor, action="proposal.created_for_client", entity_type="proposal",
            entity_id=orcamento.id, metadata={"client_id": cliente.id},
        )
        db.commit()
    except IntegrityError:
        db.rollback()
        anterior = existente()
        if anterior is not None:
            return _resultado(db, anterior)
        raise PropostaClienteConflito("Nao foi possivel criar a proposta. Tente novamente.") from None
    except Exception:
        db.rollback()
        raise
    return _resultado(db, orcamento)
