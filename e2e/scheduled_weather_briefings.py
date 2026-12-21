"""Exercise scheduler controls against a local dev/build server and stubbed APIs only.
Usage: python3 e2e/scheduled_weather_briefings.py [base_url]
"""
import copy
import base64
import json
import os
import subprocess
import sys
from datetime import datetime
from urllib.parse import urlsplit, parse_qs
from playwright.sync_api import expect, sync_playwright

BASE = sys.argv[1] if len(sys.argv) > 1 else 'http://127.0.0.1:5173'
NOW = 1797771600000
NEXT = int(datetime.fromisoformat('2026-12-23T07:25:00-05:00').timestamp() * 1000)
NEXT_WEEKLY = int(datetime.fromisoformat('2026-12-21T19:25:00-05:00').timestamp() * 1000)
IMAGE = base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jxekAAAAASUVORK5CYII=')
FIELDS = ['plan', 'mode', 'fromZ', 'untilZ', 'aar', 'dep', 'arrRwy', 'depRwy', 'wind', 'mrs', 'intervalSec', 'dpd', 'primary', 'secondary']
CPT_ROW = {**dict.fromkeys(FIELDS, ''), 'plan': 'Plan A', 'mode': 'Mixed', 'fromZ': '1200', 'untilZ': '2400', 'aar': '32', 'dep': '36', 'arrRwy': '24L', 'depRwy': '24R'}
feeds = json.loads(subprocess.check_output(['node', '--import', 'tsx', 'e2e/feed_fixture.ts', 'CYUL,CYYZ,CYYC,CYVR'], text=True))
briefing = {
    'version': 1, 'title': 'NOC planning briefing', 'generatedAt': '2026-12-20T13:00:00Z', 'forecastDate': '2026-12-20', 'language': 'en',
    'text': 'NOC PLANNING BRIEFING · TEST DATA\n\nSNOW / LOW CEILINGS\nCYUL — Startup 05:00–06:00 local: MVFR. TEMPO snow during the morning.\nCYYZ — Gusty westerly winds.\nCYYC — VFR through the daytime.\nCYVR — Forecast startup; observation not yet available.\n\n' + '\n\n'.join(airport + ' · OPERATIONS\nRunway and taxiway closures: source unavailable; verify the current NOTAMs. Tower and terminal staffing: no reviewed input for this period. Current operating configuration is not confirmed. No change of runway is asserted from wind direction alone. Capacity requires the current unit plan. Weather and operational inputs retain their original observation or issue times. Conditional forecasts remain conditional, and missing periods remain explicit gaps.' for airport in ['CYUL', 'CYYZ', 'CYYC', 'CYVR']) + '\n\nYYZ CPT\nReviewed Plan A: AAR 32, DEP 36. Verify the effective UTC period and configuration with the unit.\n\nNEXT-DAY LIMITS\nA current observation is context for tomorrow, not a forecast. Forecast coverage beyond the TAF validity remains unavailable.',
    'warnings': ['CYVR startup observation not yet due.'], 'airports': [],
    'sources': [{'icao': 'CYUL', 'kind': 'METAR', 'provider': 'NOAA AWC', 'time': '2026-12-20T12:00:00Z',
                 'fetchedAt': '2026-12-20T13:00:00Z', 'raw': 'METAR CYUL 201200Z 09007KT 15SM BKN032 M04/M07 A2993',
                 'url': 'https://aviationweather.gov/api/data/metar?ids=CYUL', 'stale': True}],
    'operationalSources': [{'icao': 'CYYZ', 'kind': 'CPT', 'provider': 'Reviewed CPT screenshot', 'time': '2026-12-20T12:30:00Z', 'raw': 'Plan A · AAR 32 · DEP 36', 'stale': False}],
}


def run(browser, width, height, fr=False, mode='ready'):
    context = browser.new_context(viewport={'width': width, 'height': height}, has_touch=width < 1200,
                                  is_mobile=width < 1200, permissions=['clipboard-read', 'clipboard-write'])
    page = context.new_page()
    page.clock.set_fixed_time('2026-12-20T13:00:00Z')
    page.set_default_timeout(8000)
    errors, calls = [], []
    page.on('pageerror', lambda error: (errors.append(str(error)), print('PAGE ERROR', str(error), flush=True)))
    state = {'available': mode != 'unavailable', 'timingWindowMinutes': 15, 'schedules': [], 'runs': [],
             'reviewedInputs': {'version': 1, 'staffing': [], 'cpt': []}, 'inputsRevision': 0}
    conflict_once = [False]
    inputs_conflict = [False]

    def route(r):
        url = urlsplit(r.request.url)
        query = parse_qs(url.query)
        if url.netloc != urlsplit(BASE).netloc:
            r.abort()
            return
        if not url.path.startswith('/api/'):
            r.continue_()
            return
        if url.path == '/api/wx' and query.get('what') == ['briefings']:
            calls.append(r.request.method)
            if mode == 'locked':
                r.fulfill(status=401, json={'error': 'authentication required', 'auth': True})
                return
            if r.request.method == 'POST':
                assert r.request.headers.get('x-vigie-briefing') == '1'
                body = r.request.post_data_json
                action = body['action']
                if action == 'save':
                    s = body['schedule']
                    old = next((item for item in state['schedules'] if item['id'] == s.get('id')), None)
                    if old:
                        assert body['expectedRevision'] == old['revision']
                        if conflict_once[0]:
                            conflict_once[0] = False
                            old['revision'] += 1
                            r.fulfill(status=409, json={'error': 'This schedule changed', 'code': 'revision_conflict'})
                            return
                    saved = {**s, 'id': s.get('id', 'schedule-1'), 'revision': old['revision'] + 1 if old else 1,
                             'createdAt': NOW, 'updatedAt': NOW, 'nextRunAt': (NEXT_WEEKLY if s['repeat'] == 'weekly' else NEXT) if s['enabled'] else None}
                    state['schedules'] = [item for item in state['schedules'] if item['id'] != saved['id']] + [saved]
                elif action == 'pause':
                    item = next(item for item in state['schedules'] if item['id'] == body['id'])
                    assert body['expectedRevision'] == item['revision']
                    item.update(enabled=body['enabled'], revision=item['revision'] + 1, nextRunAt=(NEXT_WEEKLY if item['repeat'] == 'weekly' else NEXT) if body['enabled'] else None)
                elif action == 'run':
                    result = copy.deepcopy(briefing)
                    result['language'] = body.get('language', 'fr' if fr else 'en')
                    result['forecastDate'] = '2026-12-21' if body.get('planningDay') == 'tomorrow' else '2026-12-20'
                    state['runs'].insert(0, {'id': 'run-' + str(len(state['runs']) + 1), 'scheduleId': body.get('id'), 'name': 'NOC planning briefing', 'planningDay': body.get('planningDay', 'today'),
                                             'scheduledFor': NOW, 'startedAt': NOW, 'completedAt': NOW + 1000, 'status': 'completed', 'briefing': result})
                elif action == 'saveInputs':
                    assert body['confirmed'] is True
                    assert body['expectedRevision'] == state['inputsRevision']
                    if inputs_conflict[0]:
                        inputs_conflict[0] = False
                        state['inputsRevision'] += 1
                        r.fulfill(status=409, json={'error': 'Inputs changed', 'code': 'revision_conflict'})
                        return
                    state['reviewedInputs'] = body['inputs']
                    for group in ['staffing', 'cpt']:
                        for item in state['reviewedInputs'][group]:
                            item['reviewedAt'] = NOW
                    state['inputsRevision'] += 1
                elif action == 'delete':
                    item = next(item for item in state['schedules'] if item['id'] == body['id'])
                    assert body['expectedRevision'] == item['revision']
                    state['schedules'].remove(item)
                else:
                    raise AssertionError(body)
            r.fulfill(json=state)
        elif url.path == '/api/ocr':
            if query.get('what') == ['staffing']:
                r.fulfill(json={'rows': [{'icao': 'CYVR', 'unit': 'terminal', 'date': '2026-12-23', 'from': '0500', 'until': '1300', 'timeBasis': 'local', 'available': '4', 'required': '5', 'status': 'limited', 'aarLimit': '', 'notes': 'Synthetic staffing example'}]})
            else:
                r.fulfill(json={'airport': 'CYYZ', 'date': '2026-12-23', 'timeBasis': 'UTC', 'rows': [CPT_ROW]})
        elif url.path.split('/')[-1] in feeds and not query.get('what'):
            r.fulfill(json=feeds[url.path.split('/')[-1]])
        elif url.path == '/api/health':
            r.fulfill(json={'version': '4.0.0', 'auth': True, 'sources': []})
        else:
            r.fulfill(json={})

    page.route('**/*', route)
    prefs = {'lang': 'fr' if fr else 'en', 'theme': 'dark' if fr else 'light', 'view': 'shift',
             'demo': mode == 'demo', 'airports': ['CYUL', 'CYYZ', 'CYYC', 'CYVR'], 'selected': 'CYUL', 'refreshSec': 0}
    seed = json.dumps({'state': {'prefs': prefs}, 'version': 2})
    page.add_init_script('if (!localStorage.getItem("vigie.v1")) localStorage.setItem("vigie.v1",' + json.dumps(seed) + ')')
    page.goto(BASE + '/?view=shift&tab=planning')
    click = lambda el: el.tap() if width < 1200 else el.click()
    open_tab = lambda: click(page.locator('.sd-tabs').get_by_role('button', name='Briefings de planification' if fr else 'Planning briefings', exact=True))
    open_tab()
    main = page.locator('[data-planning-briefings]')
    expect(main).to_be_visible()
    new = main.get_by_role('button', name='Nouvel horaire' if fr else 'New schedule', exact=True)
    if mode != 'ready':
        expect(new).to_be_disabled()
        if mode == 'demo':
            assert not calls
            expect(main).to_contain_text('Quittez le mode démo' if fr else 'Leave demo mode')
        elif mode == 'unavailable':
            expect(main).to_contain_text('n’est pas disponible' if fr else 'not available')
        else:
            expect(page.locator('.auth-card')).to_be_visible()
        assert not errors, errors
        print('PASS', mode, width, 'blocked controls, no fabricated readiness')
        context.close()
        return
    expect(new).to_be_enabled()
    click(new)
    form = page.locator('.wb-form')
    expect(form).to_be_visible()
    form.get_by_label('Nom' if fr else 'Name', exact=True).fill('Morning NOC')
    form.get_by_label('Date', exact=True).fill('2026-12-23')
    expect(form.get_by_label('Heure de préparation' if fr else 'Scheduled preparation time')).to_have_value('07:25')
    click(form.get_by_role('button', name='Enregistrer l’horaire' if fr else 'Save schedule', exact=True))
    row = page.locator('.wb-schedule')
    expect(row).to_have_count(1)
    expect(row).to_contain_text('Morning NOC')
    expect(row).to_contain_text('07:25')
    assert state['schedules'][0]['date'] == '2026-12-23'
    assert state['schedules'][0]['timezone'] == 'America/Toronto'
    click(row.get_by_role('button', name='Modifier' if fr else 'Edit', exact=True))
    try:
        expect(form).to_be_visible()
    except Exception:
        page.screenshot(path='/tmp/vigie-weather-edit-error.png', full_page=True)
        print(page.locator('body').inner_text()[-8000:], flush=True)
        raise
    form.get_by_label('Répéter' if fr else 'Repeat', exact=True).select_option('weekly')
    click(form.get_by_role('button', name='19:45 Lendemain' if fr else '19:45 Next day', exact=True))
    expect(form.get_by_label('Journée visée' if fr else 'Planning day', exact=True)).to_have_value('tomorrow')
    for label in ['Monday', 'Wednesday', 'Friday'] if not fr else ['Lundi', 'Mercredi', 'Vendredi']:
        form.get_by_label(label, exact=True).check()
    click(form.get_by_role('button', name='Enregistrer les modifications' if fr else 'Save changes', exact=True))
    assert state['schedules'][0]['repeat'] == 'weekly'
    assert state['schedules'][0]['planningDay'] == 'tomorrow'
    assert state['schedules'][0]['time'] == '19:25'
    assert '19:45' in state['schedules'][0]['name']
    assert set(state['schedules'][0]['days']) >= {1, 3, 5}
    page.reload()
    open_tab()
    expect(row).to_have_count(1)
    expect(row).to_contain_text('Morning NOC')
    click(row.get_by_role('button', name='Suspendre' if fr else 'Pause', exact=True))
    expect(row).to_contain_text('Suspendu' if fr else 'Paused')
    click(row.get_by_role('button', name='Réactiver' if fr else 'Resume', exact=True))
    expect(row).to_contain_text('Actif' if fr else 'Active')
    inputs = page.locator('#planning-briefing-inputs')
    click(inputs.get_by_role('button', name='Vérifier les données' if fr else 'Review inputs', exact=True))
    save_inputs = inputs.get_by_role('button', name='Enregistrer pour les briefings' if fr else 'Save for briefings', exact=True)
    expect(save_inputs).to_be_disabled()
    inputs.get_by_label('Fichier de capture des effectifs' if fr else 'Staffing screenshot file', exact=True).set_input_files({'name': 'staffing.png', 'mimeType': 'image/png', 'buffer': IMAGE})
    click(inputs.get_by_role('button', name='Lire la capture' if fr else 'Read screenshot', exact=True))
    click(inputs.get_by_role('button', name='Utiliser comme brouillon' if fr else 'Use as draft', exact=True))
    assert state['inputsRevision'] == 0
    expect(inputs.get_by_label('Fuseau des effectifs 1' if fr else 'Staffing time zone 1', exact=True)).to_have_value('local')
    inputs.get_by_label('Source des effectifs 1' if fr else 'Staffing source 1', exact=True).fill('Staffing screenshot 23 Dec')
    assert not page.evaluate('document.documentElement.scrollWidth > window.innerWidth + 1'), (width, 'staffing form overflow')
    if os.getenv('SHOTS'):
        os.makedirs(os.environ['SHOTS'], exist_ok=True)
        inputs.screenshot(path=os.path.join(os.environ['SHOTS'], 'staffing-inputs-' + str(width) + '.png'))
    click(inputs.locator('.wb-input-tabs').get_by_role('button', name='YYZ CPT', exact=True))
    inputs.get_by_label('Fichier de capture' if fr else 'Screenshot file', exact=True).set_input_files({'name': 'cpt.png', 'mimeType': 'image/png', 'buffer': IMAGE})
    click(inputs.get_by_role('button', name='Lire la capture' if fr else 'Read screenshot', exact=True))
    click(inputs.get_by_role('button', name='Utiliser comme brouillon' if fr else 'Use as draft', exact=True))
    inputs.get_by_label('Source CPT' if fr else 'CPT source', exact=True).fill('YYZ CPT screenshot 23 Dec')
    expect(save_inputs).to_be_disabled()
    inputs.locator('.wb-review-check input').check()
    expect(save_inputs).to_be_enabled()
    inputs.get_by_label('AAR 1', exact=True).fill('30')
    expect(save_inputs).to_be_disabled()
    inputs.locator('.wb-review-check input').check()
    assert not page.evaluate('document.documentElement.scrollWidth > window.innerWidth + 1'), (width, 'CPT form overflow')
    if os.getenv('SHOTS'):
        inputs.screenshot(path=os.path.join(os.environ['SHOTS'], 'cpt-inputs-' + str(width) + '.png'))
    click(save_inputs)
    expect(inputs.get_by_role('button', name='Vérifier les données' if fr else 'Review inputs', exact=True)).to_be_visible()
    assert state['inputsRevision'] == 1
    assert state['reviewedInputs']['staffing'][0]['from'] == '2026-12-23T12:00:00.000Z'
    assert state['reviewedInputs']['staffing'][0]['aarLimit'] is None
    assert state['reviewedInputs']['cpt'][0]['rows'][0]['aar'] == '30'
    assert not page.evaluate('document.documentElement.scrollWidth > window.innerWidth + 1'), (width, 'input form overflow')
    if width == 1440:
        click(inputs.get_by_role('button', name='Review inputs', exact=True))
        inputs.get_by_label('CPT source', exact=True).fill('Concurrent edit')
        inputs.locator('.wb-review-check input').check()
        inputs_conflict[0] = True
        click(save_inputs)
        expect(inputs).to_contain_text('The save could not be confirmed')
        click(main.get_by_role('button', name='Refresh', exact=True))
        expect(inputs.get_by_role('button', name='Reload saved inputs', exact=True)).to_be_visible()
        expect(save_inputs).to_be_disabled()
        click(inputs.get_by_role('button', name='Reload saved inputs', exact=True))
        expect(inputs.get_by_label('CPT source', exact=True)).to_have_value('YYZ CPT screenshot 23 Dec')
        click(inputs.get_by_role('button', name='Cancel', exact=True))
    toolbar = page.locator('.wb-schedules > .panel-b > .wb-actions')
    toolbar.get_by_label('Préparer pour' if fr else 'Generate for', exact=True).select_option('tomorrow')
    click(toolbar.get_by_role('button', name='Préparer maintenant' if fr else 'Generate now', exact=True))
    expect(page.locator('.wb-text')).to_contain_text('NOC PLANNING BRIEFING · TEST DATA')
    assert state['runs'][0]['planningDay'] == 'tomorrow'
    weather_sources = page.locator('.wb-source-details').filter(has_text='Messages officiels et heures des sources' if fr else 'Official reports and source times')
    click(page.locator('.wb-background > summary'))
    weather_sources = weather_sources.last  # the outer block holds this one
    click(weather_sources.locator('summary'))
    expect(weather_sources).to_contain_text('METAR CYUL 201200Z')
    expect(weather_sources).to_contain_text('Périmé' if fr else 'Stale')
    ops_sources = page.locator('.wb-source-details').filter(has_text='Sources opérationnelles et heures de vérification' if fr else 'Operational sources and review times')
    ops_sources = ops_sources.last
    click(ops_sources.locator('summary'))
    expect(ops_sources).to_contain_text('Plan A · AAR 32 · DEP 36')
    click(page.get_by_role('button', name='Copier le briefing' if fr else 'Copy briefing', exact=True))
    expect(page.get_by_role('button', name='Copié' if fr else 'Copied', exact=True)).to_be_visible()
    assert not page.evaluate('document.documentElement.scrollWidth > window.innerWidth + 1'), (width, 'page overflow')
    assert page.locator('.wb-workspace').evaluate('e => e.scrollWidth <= e.clientWidth + 1'), (width, 'workspace overflow')
    if os.getenv('SHOTS'):
        os.makedirs(os.environ['SHOTS'], exist_ok=True)
        page.screenshot(path=os.path.join(os.environ['SHOTS'], 'weather-briefing-' + str(width) + '.png'), full_page=True)
    click(row.get_by_role('button', name='Supprimer' if fr else 'Delete', exact=True))
    expect(row.locator('.wb-delete-confirm')).to_be_visible()
    assert state['schedules']
    click(row.get_by_role('button', name='Supprimer l’horaire' if fr else 'Delete schedule', exact=True))
    expect(row).to_have_count(0)
    expect(page.locator('.wb-text')).to_contain_text('NOC PLANNING BRIEFING')
    assert state['runs']
    assert not errors, errors
    print('PASS', width, height, 'fr' if fr else 'en', 'planning presets/schedule controls/staffing+CPT OCR draft/review gate/shared save/conflict/manual next-day/large body/no overflow')
    context.close()


with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path=os.getenv('CHROME_BIN', '/usr/bin/chromium'), args=['--no-sandbox'])
    for args in [(1440, 960), (820, 1180, True), (390, 844), (820, 1180, True, 'demo'), (1440, 960, False, 'unavailable')]:
        run(browser, *args)
    browser.close()
