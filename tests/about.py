"""Verify keyboard, hover bridge, pin, outside click and a fully local HTML export."""
from bridgeqa import ROOT,APP,editor,portable
import argparse

def about(p,kind):
    p.set_default_timeout(9000)
    button=p.locator('#productAbout');card=p.locator('#productAboutCard')
    button.wait_for()
    p.evaluate('()=>document.fonts.ready')
    button.hover()
    p.wait_for_timeout(200)
    assert card.is_visible()
    assert card.locator('a').get_attribute('href')=='https://uiairat.ru'
    assert card.locator('a').get_attribute('target')=='_blank'
    assert all(t in card.inner_text() for t in (APP,'Айрат','Astra 6.2–6.3'))
    p.mouse.move(150,210)
    p.wait_for_timeout(95)
    assert button.get_attribute('aria-expanded')=='true'
    card.locator('a').hover()
    p.wait_for_timeout(320)
    assert button.get_attribute('aria-expanded')=='true'
    p.mouse.move(150,210)
    card.wait_for(state='hidden')
    button.click()
    p.mouse.move(110,380)
    p.wait_for_timeout(450)
    assert button.get_attribute('aria-expanded')=='true'
    out=ROOT/'build'/'about'
    out.mkdir(exist_ok=True,parents=True)
    p.screenshot(path=out/(kind+'.png'))
    p.keyboard.press('Escape')
    card.wait_for(state='hidden')
    button.click()
    p.mouse.click(10,110)
    card.wait_for(state='hidden')
    button.focus()
    p.keyboard.press('ArrowDown')
    assert card.locator('a').evaluate('e=>document.activeElement===e')
    p.keyboard.press('Escape')
    assert button.evaluate('e=>document.activeElement===e')
    for w in [850,580,390,320]:
        p.set_viewport_size(dict(width=w,height=780))
        button.hover()
        p.wait_for_timeout(220)
        bounds=card.bounding_box()
        assert 0<=bounds['x'] and bounds['x']+bounds['width']<=w+.5,bounds
        assert card.evaluate('e=>e.scrollWidth<=e.clientWidth+1')
        p.keyboard.press('Escape')
        p.mouse.move(3,350)
    p.set_viewport_size(dict(width=1366,height=768))
    print(APP,kind,'About OK')

def rename_offline(p):
    from PIL import Image
    from io import BytesIO
    if APP=='AirFrames':
        p.locator('[data-action=new]:visible').first.click()
        p.fill('#nameField','Коллекция');p.keyboard.press('Enter')
        b=BytesIO();Image.new('RGB',(480,324),'#7890b5').save(b,'JPEG')
        p.locator('#files').set_input_files(dict(name='Снимок.jpg',mimeType='image/jpeg',buffer=b.getvalue()))
        title=p.locator('.photo-card:not(.pending) .card-title .cut').first
        title.wait_for()
        p.locator('.card-image img').first.wait_for(state='attached')
        title.dblclick();p.fill('.air-name-edit','Зима');p.keyboard.press('Enter')
        assert title.inner_text()=='Зима'
        p.locator('[data-action=full-export]:visible').first.click()
        p.select_option('#dialog #outFormat','png')
        with p.expect_download(timeout=30000) as item:p.click('#dialog [data-action=single]')
        expected='Зима.png'
    else:
        p.click('#newBoard');p.fill('#boardName','План')
        p.locator('[name=template][value=tasks]').check(force=True)
        p.click('#modalForm button[type=submit]')
        frame=p.locator('#world [data-type=frame]').first
        frame.locator('.card-title').dblclick()
        p.fill('.air-name-edit','Зима');p.keyboard.press('Enter')
        assert p.locator('#layers .name').filter(has_text='Зима').count()==1
        frame.locator('[data-act=menu]').click()
        p.get_by_role('menuitem',name='Экспорт фрейма').click()
        with p.expect_download(timeout=30000) as item:p.click('#exportChoices [data-format=gif]')
        expected='Зима.gif'
    download=item.value
    assert download.suggested_filename==expected,download.suggested_filename
    im=Image.open(download.path())
    assert im.format==expected.split('.')[-1].upper()
    im.load()
    print(APP,'portable rename + download',expected,im.size,flush=True)

if __name__=='__main__':
    args=argparse.ArgumentParser()
    args.add_argument('--desktop',action='store_true')
    args.add_argument('--html')
    cfg=args.parse_args()
    if cfg.html:
        with portable(cfg.html) as p:about(p,'html');rename_offline(p)
    else:
        with editor(cfg.desktop) as p:about(p,'desktop' if cfg.desktop else 'web')

