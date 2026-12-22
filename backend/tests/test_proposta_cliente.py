"""Proposta criada pelo admin para um cliente cadastrado, em banco descartavel."""
import unittest

import test_bootstrap_database as isolated


SETUP = '''
import asyncio
import types
import uuid
from unittest.mock import patch

import httpx
from fastapi import FastAPI
from sqlalchemy.orm import Session

from models import AuditLogModel, ClienteModel, ConfigModel, OrcamentoModel, PropostaModel, ServicoModel, UsuarioModel
from core.dependencies import get_current_user
from routers.propostas import router
from database import get_db

bootstrap(engine)
with Session(engine) as db:
    db.add(UsuarioModel(id=99, username='admin', password_hash='unused', role='admin', is_admin=True))
    db.add(UsuarioModel(id=5, username='produtor', password_hash='unused', role='produtor'))
    db.add(ClienteModel(id=1, nome='Cliente Zap', email='zap@example.com', telefone='11999990000'))
    db.add(ClienteModel(id=2, nome='Sem email', email=None))
    db.add(ClienteModel(id=3, nome='Inativo', email='off@example.com', ativo=False))
    db.add(ConfigModel(id=1, desconto=0, val_extra_duracao=0.10, val_extra_revisao=50))
    db.add(ServicoModel(id=1, nome='Mixagem', valor_base=200, parametros='duracao,revisoes,descricao,guia'))
    db.commit()

app = FastAPI()
app.include_router(router)
def session():
    with Session(engine) as db:
        yield db
app.dependency_overrides[get_db] = session
app.dependency_overrides[get_current_user] = lambda: types.SimpleNamespace(
    id=99, username='admin', role='admin', is_admin=True, ativo=True)
'''


class PropostaClienteTests(unittest.TestCase):
    def run_case(self, source):
        isolated.BootstrapTests().run_case(SETUP + source)

    def test_admin_creates_priced_draft_linked_to_client(self):
        self.run_case('''
async def check():
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://test') as client:
        selecao = {'servico_id': 1, 'parametros': {'duracao': 240, 'revisoes': '2'}}
        preco = await client.post('/propostas/cliente/preco', json={'selecao': selecao})
        assert preco.status_code == 200, preco.text
        assert preco.json()['servico'] == 'Mixagem'
        assert float(preco.json()['valor_total']) == 256.0, preco.json()
        assert preco.json()['parametros'] == ['duracao', 'revisoes']
        assert preco.json()['resumo'] == ['Duração: 240s', 'Revisões: 2']

        body = {'request_id': str(uuid.uuid4()), 'cliente_id': 1, 'selecao': selecao,
                'descricao': 'Mix de um single pedido pelo WhatsApp', 'link_guia': 'https://example.com/guia',
                'produtor_id': 5, 'valor_total': 1}
        assert (await client.post('/propostas/cliente', json=body)).status_code == 422
        del body['valor_total']
        criada = await client.post('/propostas/cliente', json=body)
        assert criada.status_code == 201, criada.text
        data = criada.json()
        proposta = data['proposta']
        assert proposta['status'] == 'rascunho'
        assert float(proposta['totais']['total']) == 256.0
        assert proposta['produtor_id'] == 5
        repetida = await client.post('/propostas/cliente', json=body)
        assert repetida.status_code == 201 and repetida.json()['proposta']['id'] == proposta['id']
        outra = await client.post('/propostas/cliente', json={**body, 'descricao': 'outra coisa'})
        assert outra.status_code == 409, outra.text

        with Session(engine) as db:
            orcamento = db.get(OrcamentoModel, data['orcamento_id'])
            assert orcamento.cliente_id == 1 and orcamento.email == 'zap@example.com'
            assert orcamento.whatsapp == '11999990000' and orcamento.status == 'em_analise'
            assert orcamento.valor_total == 256.0 and orcamento.link_guia == 'https://example.com/guia'
            assert 'Mix de um single pedido pelo WhatsApp' in orcamento.detalhes
            assert '- Duração: 240s' in orcamento.detalhes and '- Revisões: 2' in orcamento.detalhes
            assert db.query(PropostaModel).count() == 1 and db.query(OrcamentoModel).count() == 1
            log = db.query(AuditLogModel).filter_by(action='proposal.created_for_client').one()
            assert log.metadata_json == {'client_id': 1}
asyncio.run(check())
''')

    def test_rejects_invalid_client_selection_and_producer(self):
        self.run_case('''
async def check():
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://test') as client:
        base = {'cliente_id': 1, 'selecao': {'servico_id': 1, 'parametros': {}}}
        casos = [
            ({'cliente_id': 2}, 'e-mail'), ({'cliente_id': 3}, 'Cliente'), ({'cliente_id': 404}, 'Cliente'),
            ({'produtor_id': 99}, 'Produtor'),
            ({'selecao': {'servico_id': 404, 'parametros': {}}}, 'Servico'),
            ({'selecao': {'servico_id': 1, 'parametros': {'duracao': 1}}}, 'Parametros'),
            ({'selecao': {'servico_id': 1, 'parametros': {'inventado': 1}}}, 'Parametros'),
            ({'link_guia': 'javascript:alert(1)'}, None),
        ]
        for extra, trecho in casos:
            body = {**base, **extra, 'request_id': str(uuid.uuid4())}
            response = await client.post('/propostas/cliente', json=body)
            assert response.status_code == 422, (extra, response.text)
            if trecho:
                assert trecho in response.json()['detail'], (extra, response.text)
        with Session(engine) as db:
            assert db.query(OrcamentoModel).count() == 0 and db.query(PropostaModel).count() == 0
asyncio.run(check())
''')


if __name__ == "__main__":
    unittest.main()
