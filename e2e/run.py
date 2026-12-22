"""Drives the real interface from an empty database. Usage: python e2e/run.py http://localhost:3000 SETUP_TOKEN [screenshot folder]"""
import re, sys, pathlib, tempfile
from playwright.sync_api import sync_playwright, expect

BASE, TOKEN = sys.argv[1], sys.argv[2]
SHOTS = pathlib.Path(sys.argv[3]) if len(sys.argv) > 3 else None
PW = 'Correct-Horse-42!'
problems = []

def watch(page):
    page.on('pageerror', lambda e: problems.append(f'{page.url}: {e}'))
    page.on('console', lambda m: problems.append(f'{page.url}: {m.text}') if m.type == 'error' and 'status of 4' not in m.text else None)
    page.on('response', lambda r: problems.append(f'{r.status} {r.url}') if r.status >= 500 else None)

def shot(page, name):
    if SHOTS:
        page.wait_for_load_state('networkidle')
        page.screenshot(path=SHOTS / f'{name}.png')

def go(page, path):
    page.goto(BASE + path)
    page.wait_for_load_state('networkidle')

def field(page, label):
    scope = page.locator('dialog[open]') if page.locator('dialog[open]').count() else page
    return scope.get_by_label(re.compile(rf'^{re.escape(label)}( \*)?$'))

def button(page, name):
    scope = page.locator('dialog[open]') if page.locator('dialog[open]').count() else page.locator('main')
    return scope.get_by_role('button', name=name, exact=True)

def pick(page, box, text):
    box.click(); box.fill(text); box.press('Enter')

def warehouse(page, name, code, city, state, pin):
    go(page, '/warehouses')
    button(page, 'Add warehouse').click()
    for k, v in {'Name': name, 'Code': code, 'Address': 'Plot 14, Industrial Area', 'City': city, 'State': state, 'PIN code': pin, 'Capacity (units)': '6000'}.items(): field(page, k).fill(v)
    button(page, 'Create warehouse').click()
    expect(page.get_by_role('heading', name=name)).to_be_visible()

def upload(page, tab, name, text):
    go(page, f'/inventory/import?tab={tab}')
    f = pathlib.Path(tempfile.mkdtemp()) / name
    f.write_text(text)
    page.locator('main input[type=file]').set_input_files(f)
    button(page, 'Check the file').click()

SKUS = '''product_name,category,hsn,gst_percent,sku_code,variant,type,tracking,has_expiry,barcode,mrp,selling_price,purchase_price,components
Oud Royale,Perfume,3303,18,OUD-50,50 ml,SIMPLE,BATCH,yes,890100000011,1499,1199,310,
Oud Royale,Perfume,3303,18,OUD-100,100 ml,SIMPLE,BATCH,yes,890100000028,2499,1999,520,
Rose Mist,Perfume,3303,18,ROSE-50,50 ml,SIMPLE,BATCH,yes,890100000035,1299,999,275,
Citrus Dawn,Perfume,3303,18,CITRUS-50,50 ml,SIMPLE,BATCH,yes,890100000042,1199,899,260,
Vanilla Musk,Body mist,3307,18,MUSK-150,150 ml,SIMPLE,BATCH,yes,890100000059,799,599,140,
Gift Box,Packaging,4819,18,BOX-GIFT,,SIMPLE,NONE,,890100000066,0,0,45,
Discovery Duo,Gift sets,3303,18,DUO-SET,,COMBO,,,890100000073,2799,1999,0,"OUD-50 x 1, ROSE-50 x 1, BOX-GIFT x 1"
'''
STOCK = '''warehouse_code,sku_code,qty,bin_code,batch_or_serial,exp_date
DEL,OUD-50,820,,OD2609,2028-08-31
DEL,OUD-50,140,,OD2511,2027-02-10
DEL,OUD-100,460,,OL2610,2028-09-30
DEL,ROSE-50,610,,RS2608,2028-07-31
DEL,BOX-GIFT,1300,,,
BOM,OUD-50,380,,OD2609,2028-08-31
BOM,ROSE-50,240,,RS2608,2028-07-31
BOM,CITRUS-50,515,,CT2607,2028-06-30
BLR,MUSK-150,730,,MK2609,2028-08-31
BLR,CITRUS-50,95,,CT2412,2026-11-30
BLR,BOX-GIFT,400,,,
'''

with sync_playwright() as p:
    b = p.chromium.launch()
    page = b.new_context(viewport={'width': 1440, 'height': 900}).new_page()
    page.set_default_timeout(12000)
    watch(page)

    go(page, '/')
    page.wait_for_url('**/setup')
    for k, v in {'Legal company name': 'Example Fragrances Pvt Ltd', 'Short code': 'EXF', 'Your name': 'Asha Rao', 'Your email': 'asha@example.com', 'Password': PW, 'Setup token': 'wrong-token-here'}.items(): field(page, k).fill(v)
    page.get_by_role('button', name='Create company').click()
    expect(page.get_by_text('setup token is not correct')).to_be_visible()
    field(page, 'Setup token').fill(TOKEN)
    page.get_by_role('button', name='Create company').click()
    expect(page.get_by_role('heading', name='Hello, Asha')).to_be_visible()
    shot(page, '01-first-run')

    warehouse(page, 'Delhi Warehouse', 'DEL', 'New Delhi', 'Delhi', '110020')
    button(page, 'Create many bins').click()
    field(page, 'Zone').select_option(label='MAIN · Main storage')
    for k in ('Racks', 'Shelves per rack', 'Bins per shelf'): field(page, k).fill('4')
    button(page, 'Create bins').click()
    expect(page.get_by_text('64 bins created')).to_be_visible()
    expect(page.get_by_text('1–50 of 65')).to_be_visible()
    shot(page, '02-bins')
    warehouse(page, 'Mumbai Warehouse', 'BOM', 'Mumbai', 'Maharashtra', '400072')
    warehouse(page, 'Bengaluru Warehouse', 'BLR', 'Bengaluru', 'Karnataka', '560066')

    upload(page, 'skus', 'skus.csv', SKUS + 'Bad,Perfume,33,18,BAD-1,,SIMPLE,,,,100,900,0,\n')
    expect(page.get_by_text('1 of 8 rows have a problem')).to_be_visible()
    shot(page, '03-import-error')
    for tab, name, text, done in (('skus', 'skus.csv', SKUS, '7 new and 0 updated SKUs saved'), ('stock', 'stock.csv', STOCK, '5,690 units saved')):
        upload(page, tab, name, text)
        button(page, 'Import now').click()
        expect(page.get_by_text(done)).to_be_visible()

    # Stock entry by barcode, the way a scanner types it: scanning twice adds two.
    go(page, '/inventory/entry')
    page.get_by_label('Warehouse').last.select_option(label='DEL · Delhi Warehouse')
    page.get_by_label('Reason').fill('Packaging received')
    page.get_by_label('Reference').fill('CH-1182')
    scan = page.get_by_placeholder('Scan a barcode or type a SKU')
    for _ in range(2):
        pick(page, scan, '890100000066')
        expect(page.get_by_label('Quantity of BOX-GIFT')).to_be_visible()
        page.wait_for_timeout(300)
    expect(page.get_by_label('Quantity of BOX-GIFT')).to_have_value('2')
    shot(page, '04-stock-entry')
    button(page, 'Post inward').click()
    expect(page.get_by_text('+2 units')).to_be_visible()

    # Asking for more than exists is refused in plain words.
    page.get_by_text('Outward', exact=True).click()
    page.get_by_label('Reason').fill('Sample')
    pick(page, scan, 'OUD-100')
    page.get_by_label('Quantity of OUD-100').fill('9999')
    button(page, 'Post outward').click()
    expect(page.get_by_text('OUD-100: 9999 needed, 460 available')).to_be_visible()

    go(page, '/inventory/batches')
    button(page, 'Move expired stock now').click()
    expect(page.get_by_text('Moved 95 units from 1 batch to Expired')).to_be_visible()

    go(page, '/inventory/reservations')
    button(page, 'Reserve stock').click()
    field(page, 'Warehouse').select_option(label='DEL · Delhi Warehouse')
    field(page, 'Reference').fill('B2B-PO-771')
    pick(page, page.locator('dialog').get_by_placeholder('Scan a barcode or type a SKU'), 'DUO-SET')
    page.get_by_label('Quantity of DUO-SET').fill('150')
    button(page, 'Reserve').click()
    expect(page.get_by_text('DUO-SET × 150')).to_be_visible()

    go(page, '/products?q=OUD-50')
    page.get_by_role('link', name='OUD-50').click()
    page.get_by_role('tab', name='Stock').click()
    page.get_by_role('row', name='DEL Delhi Warehouse').get_by_role('button', name='Edit').click()
    field(page, 'Minimum').fill('900'); field(page, 'Maximum').fill('2000')
    pick(page, field(page, 'Home bin'), 'MAIN-R01-S01-B01')
    button(page, 'Save').click()
    expect(page.get_by_role('cell', name='MAIN-R01-S01-B01')).to_be_visible()
    shot(page, '05-sku-stock')

    # Move some stock to Damaged.
    go(page, '/inventory?tab=bins&q=RS2608')
    page.get_by_role('row', name='DEL').filter(has_text='Available').get_by_role('button', name='Move').click()
    field(page, 'Quantity').fill('12'); field(page, 'Move to bucket').select_option('DAMAGED'); field(page, 'Reason').fill('Broken in handling')
    button(page, 'Move stock').click()
    expect(page.get_by_text('Stock moved')).to_be_visible()

    # A second person, limited to Delhi, raises a transfer. They cannot approve it.
    go(page, '/users')
    button(page, 'Add user').click()
    field(page, 'Name').fill('Ravi Kumar'); field(page, 'Email').fill('ravi@example.com'); field(page, 'Department').fill('Warehouse')
    button(page, 'Add a role').click()
    page.get_by_label('Role', exact=True).select_option(label='Warehouse Manager')
    page.locator('dialog').get_by_label('DEL').check()
    shot(page, '06-add-user')
    button(page, 'Create user').click()
    temp = page.locator('dialog .code').inner_text()
    button(page, 'Done').click()

    ravi = b.new_context(viewport={'width': 1440, 'height': 900}).new_page()
    ravi.set_default_timeout(12000)
    watch(ravi)
    go(ravi, '/login')
    field(ravi, 'Email').fill('ravi@example.com'); field(ravi, 'Password').fill(temp)
    ravi.get_by_role('button', name='Sign in').click()
    expect(ravi.get_by_role('heading', name='Choose a new password')).to_be_visible()
    field(ravi, 'Current password').fill(temp); field(ravi, 'New password').fill(PW)
    ravi.get_by_role('button', name='Change password').click()
    expect(ravi.get_by_role('heading', name='Hello, Ravi')).to_be_visible()
    expect(ravi.get_by_role('link', name='Users')).to_have_count(0)
    go(ravi, '/inventory')
    expect(ravi.get_by_role('cell', name='DEL', exact=True).first).to_be_visible()
    expect(ravi.get_by_role('cell', name='BOM', exact=True)).to_have_count(0)
    go(ravi, '/transfers/new')
    field(ravi, 'From').select_option(label='DEL · Delhi Warehouse'); field(ravi, 'To').select_option(label='BLR · Bengaluru Warehouse')
    pick(ravi, ravi.get_by_placeholder('Scan a barcode or type a SKU'), 'OUD-50')
    ravi.get_by_label('Quantity of OUD-50').fill('200')
    button(ravi, 'Send for approval').click()
    button(ravi, 'Approve').click()
    expect(ravi.get_by_text('Someone other than the creator must approve')).to_be_visible()
    url = ravi.url.replace(BASE, '')

    go(page, url)
    button(page, 'Approve').click()
    button(page, 'Dispatch').click()
    field(page, 'Vehicle number').fill('DL 01 LA 4471')
    page.locator('dialog').get_by_role('button', name='Dispatch').click()
    expect(page.get_by_role('button', name='Confirm receipt')).to_be_visible()
    page.get_by_label('damaged OUD-50').last.fill('3'); page.get_by_label('short OUD-50').last.fill('2')
    shot(page, '07-receive-transfer')
    button(page, 'Confirm receipt').click()
    expect(page.locator('h1').get_by_text('Received')).to_be_visible()

    # Blind count by Ravi, approved by Asha.
    go(ravi, '/counts')
    button(ravi, 'New count').click()
    field(ravi, 'Warehouse').select_option(label='DEL · Delhi Warehouse')
    button(ravi, 'Create count').click()
    boxes = ravi.get_by_role('spinbutton')
    expect(boxes.first).to_be_visible()
    expect(ravi.get_by_role('columnheader', name='Expected')).to_have_count(0)
    for i in range(boxes.count()): boxes.nth(i).fill('450')
    shot(ravi, '08-count')
    button(ravi, 'Submit').click()
    expect(ravi.locator('h1').get_by_text('Submitted')).to_be_visible()
    go(page, ravi.url.replace(BASE, ''))
    expect(page.get_by_role('columnheader', name='Difference')).to_be_visible()
    shot(page, '09-count-approval')
    button(page, 'Approve').click()
    page.locator('dialog').get_by_role('button', name='Approve').click()
    expect(page.locator('h1').get_by_text('Approved')).to_be_visible()

    go(page, '/audit?tab=check')
    expect(page.get_by_text('balances match the ledger')).to_be_visible()
    go(page, '/'); shot(page, '10-home')
    go(page, '/inventory/movements'); shot(page, '11-movements')
    with page.expect_download() as d:
        button(page, 'Export').click(); page.get_by_text('Excel (.xlsx)').click()
    assert d.value.suggested_filename.endswith('.xlsx')
    # A new warehouse filter in the top bar applies to every stock screen.
    page.get_by_label('Warehouse').first.select_option(label='BOM · Mumbai Warehouse')
    go(page, '/inventory')
    expect(page.get_by_role('cell', name='BOM', exact=True).first).to_be_visible()
    expect(page.get_by_role('cell', name='DEL', exact=True)).to_have_count(0)
    page.get_by_label('Warehouse').first.select_option(label='All warehouses')
    shot(page, '12-stock')
    page.keyboard.press('/'); page.keyboard.type('oud-100'); page.wait_for_timeout(500); page.keyboard.press('Enter')
    expect(page.locator('h1')).to_contain_text('OUD-100')
    shot(page, '13-sku')
    page.get_by_label('Use dark mode').click()
    go(page, '/roles')
    page.get_by_role('link', name='Warehouse Manager').click()
    expect(page.get_by_role('button', name='Save role')).to_be_visible()
    shot(page, '14-role-dark')
    page.get_by_label('Use light mode').click()

    # Every screen opens without errors, on a phone too, and never scrolls sideways.
    page.set_viewport_size({'width': 390, 'height': 844})
    for path in ['/', '/products', '/products?tab=products', '/products?tab=categories', '/inventory', '/inventory?tab=company', '/inventory?tab=bins', '/inventory?tab=kits', '/inventory/entry', '/inventory/movements', '/inventory/batches', '/inventory/reservations', '/inventory/levels', '/inventory/ageing', '/inventory/ageing?tab=idle', '/inventory/import', '/transfers', '/transfers/new', url, '/counts', '/warehouses', '/company', '/company?tab=addresses', '/company?tab=brands', '/company?tab=channels', '/company?tab=tax-rates', '/company?tab=numbering', '/users', '/roles', '/audit', '/audit?tab=logins', '/settings', '/settings?tab=companies', '/account']:
        go(page, path)
        expect(page.locator('h1')).to_be_visible()
        if page.evaluate('document.documentElement.scrollWidth > innerWidth + 1'): problems.append(f'{path} scrolls sideways on a phone')
        for t in page.locator('main [role=alert]').all_inner_texts(): problems.append(f'{path}: {t}')
    go(page, '/'); shot(page, '15-phone')
    b.close()

print('\n'.join(problems) or 'All browser checks passed')
sys.exit(bool(problems))
