import logging
from typing import Annotated

from core.dependencies import require_admin
from database import get_db
from fastapi import APIRouter, Body, Depends, HTTPException, Path, Request
from fastapi.responses import HTMLResponse, Response
from schemas.proposta import (
    PropostaClassificacaoResponse,
    PropostaClassificacaoUpdate,
    PropostaClienteCreate,
    PropostaClientePrecoRequest,
    PropostaClientePrecoResponse,
    PropostaClienteResponse,
    PropostaCreate,
    PropostaResponse,
    PropostaUpdate,
)
from services import classificacao_service
from services import proposta_cliente_service as cliente_service
from services import proposta_comercial_service as comercial
from services import proposta_documento_service as documentos
from services import proposta_service as service
from services.documento_storage import DocumentoIndisponivel
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

router = APIRouter(tags=["Propostas"], dependencies=[Depends(require_admin)])
logger = logging.getLogger(__name__)
IdPath = Annotated[int, Path(gt=0)]
Db = Annotated[Session, Depends(get_db)]


def _responder(operacao, *args):
    try:
        return operacao(*args)
    except service.PropostaNaoEncontrada as error:
        raise HTTPException(status_code=404, detail=str(error)) from None
    except service.PropostaInvalida as error:
        raise HTTPException(status_code=422, detail=str(error)) from None
    except service.PropostaConflito as error:
        raise HTTPException(status_code=409, detail=str(error)) from None
    except (DocumentoIndisponivel, comercial.EnvioIndisponivel) as error:
        raise HTTPException(status_code=503, detail=str(error)) from None
    except SQLAlchemyError:
        logger.error("proposta_database_failed")
        raise HTTPException(status_code=503, detail="Persistencia de propostas indisponivel.") from None


def _responder_cliente(operacao, *args):
    try:
        return _responder(operacao, *args)
    except cliente_service.PropostaClienteInvalida as error:
        raise HTTPException(status_code=422, detail=str(error)) from None
    except cliente_service.PropostaClienteConflito as error:
        raise HTTPException(status_code=409, detail=str(error)) from None


@router.post("/propostas/cliente/preco", response_model=PropostaClientePrecoResponse)
def preco_proposta_cliente(db: Db, dados: PropostaClientePrecoRequest):
    return _responder_cliente(cliente_service.preco, db, dados.selecao)


@router.post("/propostas/cliente", response_model=PropostaClienteResponse, status_code=201)
def criar_proposta_cliente(db: Db, dados: PropostaClienteCreate, user=Depends(require_admin)):
    return _responder_cliente(cliente_service.criar, db, dados, user)


@router.post("/orcamentos/{orcamento_id}/proposta", response_model=PropostaResponse)
def criar(orcamento_id: IdPath, db: Db, dados: PropostaCreate = Body(default=PropostaCreate())):
    return _responder(service.criar_por_orcamento, db, orcamento_id)


@router.get("/propostas/orcamento/{orcamento_id}", response_model=PropostaResponse)
def buscar_por_orcamento(orcamento_id: IdPath, db: Db):
    return _responder(service.buscar_por_orcamento, db, orcamento_id)


@router.get("/propostas/{proposta_id}", response_model=PropostaResponse)
def buscar(proposta_id: IdPath, db: Db):
    return _responder(service.buscar, db, proposta_id)


@router.get("/propostas/{proposta_id}/classificacao", response_model=PropostaClassificacaoResponse)
def consultar_classificacao(proposta_id: IdPath, db: Db):
    return _responder(classificacao_service.consultar, db, proposta_id)


@router.patch("/propostas/{proposta_id}/classificacao", response_model=PropostaClassificacaoResponse)
def classificar(proposta_id: IdPath, dados: PropostaClassificacaoUpdate, request: Request,
                db: Db, user=Depends(require_admin)):
    return _responder(classificacao_service.alterar, db, proposta_id, dados, user,
                      getattr(request.state, "request_id", None))


@router.patch("/propostas/{proposta_id}", response_model=PropostaResponse)
def atualizar(proposta_id: IdPath, dados: PropostaUpdate, db: Db):
    return _responder(service.atualizar, db, proposta_id, dados)


@router.get("/propostas/{proposta_id}/preview", response_class=HTMLResponse)
def preview(proposta_id: IdPath, db: Db):
    return HTMLResponse(_responder(documentos.preview, db, proposta_id), headers={"Cache-Control": "no-store"})


@router.post("/propostas/{proposta_id}/gerar-documento", response_model=PropostaResponse)
def gerar_documento(proposta_id: IdPath, db: Db):
    return _responder(documentos.gerar_documento, db, proposta_id)


@router.get("/propostas/{proposta_id}/documento")
def documento(proposta_id: IdPath, db: Db):
    data, filename = _responder(documentos.obter_documento, db, proposta_id)
    return Response(data, media_type="application/pdf", headers={
        "Content-Disposition": f'inline; filename="{filename}"', "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff"})


@router.post("/propostas/{proposta_id}/enviar", response_model=PropostaResponse)
def enviar(proposta_id: IdPath, request: Request, db: Db, user=Depends(require_admin)):
    return _responder(
        comercial.enviar,
        db,
        proposta_id,
        user,
        getattr(request.state, "request_id", None),
    )


@router.post("/propostas/{proposta_id}/reabrir", response_model=PropostaResponse)
def reabrir(proposta_id: IdPath, request: Request, db: Db, user=Depends(require_admin)):
    # AUD6-S05-001: an expired proposal returns to draft to be updated and sent again.
    return _responder(
        comercial.reabrir_expirada,
        db,
        proposta_id,
        user,
        getattr(request.state, "request_id", None),
    )


@router.post("/propostas/{proposta_id}/aprovar", response_model=PropostaResponse)
def aprovar(proposta_id: IdPath, request: Request, db: Db, user=Depends(require_admin)):
    return _responder(
        comercial.aprovar,
        db,
        proposta_id,
        user,
        getattr(request.state, "request_id", None),
    )
