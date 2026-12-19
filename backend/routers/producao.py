from typing import Literal
from fastapi import APIRouter, Depends, HTTPException, Request

from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from database import get_db

from core.dependencies import require_admin

from schemas.producao import (
    ProducaoCreate,
    ProducaoDiretaCreate,
    ProducaoResponse,
    ProducaoStatusUpdate,
    ProducaoEtapasUpdate,
    ProducaoPrazoUpdate,
    ProducaoObservacoesUpdate,
    ProducaoProdutorUpdate,
)

from crud import crud_producao
from models.orcamento import OrcamentoModel
from models.producao import ProducaoModel
from models.proposta import PropostaModel
from models.usuario import UsuarioModel
from services import audit_service, producao_direta_service, producao_produtor_service

router = APIRouter(prefix="/producoes", tags=["Produções"])


@router.post("/direta", response_model=ProducaoResponse, status_code=201)
def criar_producao_direta(
    dados: ProducaoDiretaCreate, db: Session = Depends(get_db), user=Depends(require_admin)
):
    return producao_direta_service.criar(db, dados, user)


# ===========================
# CRIAR
# ===========================


@router.post("", response_model=ProducaoResponse)
def criar_producao(
    dados: ProducaoCreate, db: Session = Depends(get_db), user=Depends(require_admin)
):
    if dados.produtor_id and not db.get(UsuarioModel, dados.produtor_id):
        raise HTTPException(status_code=422, detail="Produtor não encontrado")
    if dados.orcamento_id and not db.get(OrcamentoModel, dados.orcamento_id):
        raise HTTPException(status_code=422, detail="Orçamento não encontrado")
    if dados.orcamento_id:
        proposta = db.query(PropostaModel).filter(PropostaModel.orcamento_id == dados.orcamento_id).first()
        if proposta is not None and proposta.finalidade == "creditos":
            raise HTTPException(409, "A compra de creditos nao e uma producao. Utilize a alocacao de creditos.")
    if dados.orcamento_id and crud_producao.buscar_por_orcamento(
        db, dados.orcamento_id
    ):
        raise HTTPException(
            status_code=409,
            detail="Já existe produção para este orçamento",
        )
    try:
        producao = crud_producao.criar(db, dados.model_dump())
    except IntegrityError:
        db.rollback()
        raise HTTPException(
            status_code=409,
            detail="Produção já vinculada; atualize a listagem",
        ) from None
    return crud_producao.buscar(db, producao.id)


# ===========================
# LISTAR
# ===========================


@router.get("", response_model=list[ProducaoResponse])
def listar_producoes(
    ambiente: Literal["real", "teste", "todos"] = "real",
    db: Session = Depends(get_db),
    user=Depends(require_admin),
):
    return crud_producao.listar(db, ambiente=ambiente)


@router.get("/{producao_id}", response_model=ProducaoResponse)
def obter_producao(
    producao_id: int,
    db: Session = Depends(get_db),
    user=Depends(require_admin),
):
    producao = crud_producao.buscar(db, producao_id)
    if not producao:
        raise HTTPException(status_code=404, detail="Produção não encontrada")
    return producao


# ===========================
# STATUS
# ===========================


@router.patch("/{producao_id}/status", response_model=ProducaoResponse)
def atualizar_status(
    producao_id: int,
    dados: ProducaoStatusUpdate,
    request: Request,
    db: Session = Depends(get_db),
    user=Depends(require_admin),
):

    atual = db.get(ProducaoModel, producao_id)
    old_status = atual.status if atual else None
    producao = crud_producao.atualizar_status_sem_commit(db, producao_id, dados.status)

    if not producao:

        raise HTTPException(status_code=404, detail="Produção não encontrada")

    if old_status != producao.status:
        audit_service.record(
            db,
            actor=user,
            action="production.status_changed",
            entity_type="production",
            entity_id=producao.id,
            metadata={"old_status": old_status, "new_status": producao.status},
            request_id=getattr(request.state, "request_id", None),
        )
    db.commit()

    return crud_producao.buscar(db, producao_id)


@router.patch("/{producao_id}/etapas", response_model=ProducaoResponse)
def atualizar_etapas(
    producao_id: int,
    dados: ProducaoEtapasUpdate,
    db: Session = Depends(get_db),
    user=Depends(require_admin),
):

    producao = crud_producao.atualizar_etapas(db, producao_id, dados.etapas)

    if not producao:

        raise HTTPException(status_code=404, detail="Produção não encontrada")

    return crud_producao.buscar(db, producao_id)


@router.patch("/{producao_id}/prazo", response_model=ProducaoResponse)
def alterar_prazo(
    producao_id: int,
    dados: ProducaoPrazoUpdate,
    db: Session = Depends(get_db),
    user=Depends(require_admin),
):

    producao = crud_producao.atualizar_prazo(db, producao_id, dados.prazo_entrega)

    if not producao:

        raise HTTPException(404, "Produção não encontrada")

    return crud_producao.buscar(db, producao_id)


@router.patch("/{producao_id}/observacoes", response_model=ProducaoResponse)
def atualizar_observacoes(
    producao_id: int,
    dados: ProducaoObservacoesUpdate,
    db: Session = Depends(get_db),
    user=Depends(require_admin),
):
    producao = crud_producao.atualizar_observacoes(
        db, producao_id, dados.observacoes
    )
    if not producao:
        raise HTTPException(status_code=404, detail="Produção não encontrada")
    return crud_producao.buscar(db, producao_id)


@router.patch("/{producao_id}/produtor", response_model=ProducaoResponse)
def alterar_produtor(
    producao_id: int,
    dados: ProducaoProdutorUpdate,
    request: Request,
    db: Session = Depends(get_db),
    user=Depends(require_admin),
):
    try:
        producao_produtor_service.alterar(
            db, producao_id, dados.produtor_id,
            actor=user, request_id=getattr(request.state, "request_id", None),
        )
    except producao_produtor_service.ProdutorTrocaNaoEncontrada as error:
        raise HTTPException(status_code=404, detail=str(error)) from None
    except producao_produtor_service.ProdutorTrocaInvalida as error:
        raise HTTPException(status_code=422, detail=str(error)) from None
    except producao_produtor_service.ProdutorTrocaConflito as error:
        raise HTTPException(status_code=409, detail=str(error)) from None
    return crud_producao.buscar(db, producao_id)
