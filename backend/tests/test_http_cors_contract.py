"""Cross-origin contract between Cloudflare Pages and the Render API (AUD-S12-002)."""

import textwrap
import unittest

import test_bootstrap_database as isolated


class CrossOriginDownloadContractTests(unittest.TestCase):
    def test_browser_can_read_download_filename_and_request_id(self):
        isolated.BootstrapTests().run_case(textwrap.dedent("""
        bootstrap(engine)
        import main
        from fastapi.testclient import TestClient
        client = TestClient(main.app)
        response = client.get('/health', headers={'Origin': 'http://localhost'})
        assert response.status_code == 200, response.text
        assert response.headers['access-control-allow-origin'] == 'http://localhost'
        exposed = {
            item.strip().lower()
            for item in response.headers['access-control-expose-headers'].split(',')
        }
        # Portals read Content-Disposition to save files with their real names.
        assert {'content-disposition', 'x-request-id'} <= exposed, exposed
        """))

    def test_direct_render_address_only_takes_uploads(self):
        isolated.BootstrapTests().run_case(textwrap.dedent("""
        bootstrap(engine)
        import main
        from fastapi.testclient import TestClient
        # Reaching a route is what matters here; its own errors (fake settings) are not.
        direct = TestClient(main.app, base_url='https://mirai-hit-studio.onrender.com', raise_server_exceptions=False)
        api = TestClient(main.app, base_url='https://api.miraihitstudio.com.br')
        # Through Cloudflare (API subdomain) everything is served as before.
        assert api.get('/servicos').status_code == 200
        # The direct address refuses regular calls with a pointer to the API subdomain...
        refused = direct.get('/servicos')
        assert refused.status_code == 421 and 'api.miraihitstudio.com.br' in refused.json()['detail'], refused.text
        assert direct.post('/auth/login', json={'username': 'x', 'password': 'y'}).status_code == 421
        assert direct.get('/portal/produtor/producoes').status_code == 421
        # ...but keeps health, signed webhooks, unsubscribe links and every form (upload) route.
        assert direct.get('/health').status_code == 200
        webhook = direct.post('/webhooks/mercado-pago', json={}).status_code
        assert webhook != 421, webhook
        unsubscribe = direct.get('/newsletter/unsubscribe', params={'token': 'x' * 32}).status_code
        assert unsubscribe != 421, unsubscribe
        for method, path in (('POST', '/portal/produtor/beats'), ('PUT', '/portal/produtor/beats/1'),
                             ('POST', '/portal/produtor/producoes/1/entregas-finais'),
                             ('PUT', '/portal/produtor/entregas-finais/1'),
                             ('POST', '/portal/produtor/producoes/1/arquivos')):
            status = direct.request(method, path, files={'x': ('a.bin', b'a')}).status_code
            assert status != 421, (method, path, status)
        # Only multipart bodies to write methods pass: not reads, deletes, JSON, nor sign-in.
        removed = direct.delete('/portal/produtor/beats/1').status_code
        assert removed == 421, removed
        as_json = direct.post('/portal/produtor/beats', json={'titulo': 'x'}).status_code
        assert as_json == 421, as_json
        login_form = direct.post('/auth/login', files={'x': ('a.bin', b'a')}).status_code
        assert login_form == 421, login_form
        # Pages of the site itself (an older copy cached in a browser) still work there.
        from core.config import settings
        site = settings.ALLOWED_ORIGINS.split(',')[0].strip()
        cached_page = direct.get('/servicos', headers={'Origin': site}).status_code
        assert cached_page == 200, cached_page
        other_site = direct.get('/servicos', headers={'Origin': 'https://example.com'}).status_code
        assert other_site == 421, other_site
        preflight = direct.options('/portal/produtor/beats', headers={
            'Origin': 'http://localhost', 'Access-Control-Request-Method': 'POST'})
        assert preflight.status_code != 421, (preflight.status_code, preflight.text)
        """))


if __name__ == "__main__":
    unittest.main()
