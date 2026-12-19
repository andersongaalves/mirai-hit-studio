"""Troca do produtor responsavel (coordenador) de uma producao em andamento.

Regras:
- so produtores ativos podem assumir; producao entregue nao troca de responsavel;
- repasse unico ja liberado ou pago bloqueia a troca (o dinheiro ja e do produtor atual);
  repasse apenas definido acompanha o novo produtor;
- etapas contratuais nao concluidas que estavam com o produtor antigo passam para o novo,
  com historico de atribuicao; etapas concluidas e repasses por etapa preservam quem executou.
"""
from sqlalchemy import select
from sqlalchemy.orm import Session

from models.orcamento import OrcamentoModel
from models.portal_produtor import RepasseProdutorModel
from models.producao import ProducaoModel
from models.producao_etapa import ProducaoEtapaAtribuicaoModel, ProducaoEtapaModel
from models.usuario import UsuarioModel
from services import audit_service, portal_notificacao_service

MOTIVO_ETAPA = "Troca do produtor responsavel pela producao"


class ProdutorTrocaNaoEncontrada(Exception):
    pass


class ProdutorTrocaInvalida(Exception):
    pass


class ProdutorTrocaConflito(Exception):
    pass


def alterar(db: Session, producao_id: int, produtor_id: int, *, actor, request_id=None):
    try:
        producao = db.scalar(
            select(ProducaoModel).where(ProducaoModel.id == producao_id).with_for_update()
            .execution_options(populate_existing=True)
        )
        if producao is None:
            raise ProdutorTrocaNaoEncontrada("Produção não encontrada")

        produtor = db.get(UsuarioModel, produtor_id)
        if produtor is None or produtor.role != "produtor" or not produtor.ativo:
            raise ProdutorTrocaInvalida("Escolha um produtor ativo.")

        antigo_id = producao.produtor_id
        if antigo_id == produtor.id:
            return producao

        if producao.status == "entregue":
            raise ProdutorTrocaConflito("Produção já entregue; o responsável não pode ser alterado.")

        repasse = db.scalar(
            select(RepasseProdutorModel).where(RepasseProdutorModel.producao_id == producao.id)
            .with_for_update()
        )
        if repasse is not None:
            if repasse.status != "definido":
                raise ProdutorTrocaConflito(
                    "O repasse desta produção já foi liberado ou pago ao produtor atual; "
                    "corrija o repasse antes de trocar o responsável."
                )
            repasse.produtor_id = produtor.id

        producao.produtor_id = produtor.id
        if producao.orcamento_id:
            orcamento = db.get(OrcamentoModel, producao.orcamento_id)
            if orcamento is not None:
                orcamento.produtor_id = produtor.id

        etapas_movidas = 0
        if antigo_id is not None:
            etapas = db.scalars(
                select(ProducaoEtapaModel).where(
                    ProducaoEtapaModel.producao_id == producao.id,
                    ProducaoEtapaModel.responsavel_usuario_id == antigo_id,
                    ProducaoEtapaModel.status != "concluida",
                ).order_by(ProducaoEtapaModel.ordem).with_for_update()
            ).all()
            for etapa in etapas:
                etapa.responsavel_usuario_id = produtor.id
                db.add(ProducaoEtapaAtribuicaoModel(
                    etapa_id=etapa.id, producao_id=producao.id, anterior_usuario_id=antigo_id,
                    novo_usuario_id=produtor.id, atribuido_por_usuario_id=getattr(actor, "id", None),
                    motivo=MOTIVO_ETAPA,
                ))
                etapas_movidas += 1

        db.flush()
        registro = audit_service.record(
            db,
            actor=actor,
            action="production.producer_changed",
            entity_type="production",
            entity_id=producao.id,
            metadata={
                "old_producer_id": antigo_id,
                "new_producer_id": produtor.id,
                "stages_reassigned": etapas_movidas,
            },
            request_id=request_id,
        )
        portal_notificacao_service._inserir(
            db, [produtor], "producao_atribuida", f"producao_atribuida:{registro.id}",
            producao_id=producao.id, actor_id=getattr(actor, "id", None),
        )
        db.commit()
        db.refresh(producao)
        return producao
    except Exception:
        db.rollback()
        raise
