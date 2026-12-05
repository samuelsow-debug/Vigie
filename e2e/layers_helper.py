"""Map layer panel helpers for the browser tests: layers sit in collapsible groups (1.35)."""
import time

GRP = {'radar': 'wx', 'radarSnow': 'wx', 'model': 'wx', 'pressure': 'wx', 'fronts': 'wx',
       'airports': 'ops', 'runways': 'ops', 'procs': 'ops', 'bedposts': 'ops',
       'traffic': 'live', 'nat': 'live', 'artcc': 'charts', 'firFaa': 'charts', 'nav': 'charts', 'sectors': 'charts', 'adm': 'ops', 'ifrHigh': 'charts', 'ifrLow': 'charts'}

def open_group(page, grp):
    if page.locator('.layerpanel').count() == 0:
        page.locator('[data-layers-btn]').click(); time.sleep(.2)
    g = page.locator(f'[data-grp={grp}] .lp-gh')
    if g.get_attribute('aria-expanded') == 'false':
        g.click(); time.sleep(.2)

def layer_box(page, key):
    """The layer's checkbox, its group opened first."""
    open_group(page, GRP[key])
    return page.locator(f'[data-layer={key}] input[type=checkbox]').first

def layer_row(page, key):
    open_group(page, GRP[key])
    return page.locator(f'[data-layer={key}]').first
