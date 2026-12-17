"""Independent XML, DOM, histogram and display-bitmap verification on a color file."""
from session import *
import base64,hashlib,io,sys
from xml.etree import ElementTree as ET
from PIL import Image
import numpy as np

crs='{http://ns.adobe.com/camera-raw-settings/1.0/}'
rdf='{http://www.w3.org/1999/02/22-rdf-syntax-ns#}'
def xml(file):
    desc=ET.parse(file).find('.//'+rdf+'Description')
    result={k[len(crs):]:v for k,v in desc.attrib.items() if k.startswith(crs)}
    for child in list(desc):
        if child.tag.startswith(crs):
            k=child.tag[len(crs):]
            values=[(n.text or '') for n in child.findall('.//'+rdf+'li')]
            result[k]=values if k.startswith('ToneCurvePV2012') else values[0].strip()
    return result
nonControls=set('PresetType Cluster UUID SupportsAmount SupportsColor SupportsMonochrome SupportsHighDynamicRange SupportsNormalDynamicRange SupportsSceneReferred SupportsOutputReferred RequiresRGBTables CameraModelRestriction Copyright ContactInfo Version ProcessVersion WhiteBalance IncrementalTemperature IncrementalTint AutoLateralCA LensProfileEnable LensManualDistortionAmount PerspectiveUpright PerspectiveVertical PerspectiveHorizontal PerspectiveRotate PerspectiveAspect PerspectiveScale PerspectiveX PerspectiveY OverrideLookVignette ToneCurveName2012 CameraProfile HasSettings CropConstrainToWarp Name ShortName SortName Group Description'.split())

def displayed(p):
    b64=p.eval_on_selector('.live-frame',"node=>node.toDataURL('image/png').split(',')[1]")
    return np.array(Image.open(io.BytesIO(base64.b64decode(b64))).convert('RGB')).astype('int16')
def digest(arr):
    return hashlib.sha256(arr.astype('uint8').tobytes()).hexdigest()
def save_display(index,image):
    directory=Path('screens')/'presets'
    directory.mkdir(parents=True,exist_ok=True)
    output=directory/f'v{index}.png'
    Image.fromarray(image.astype('uint8')).save(output)
    assert digest(np.asarray(Image.open(output)))==digest(image)
def histogram(p):
    hist=np.array(p.evaluate("Array.from(af.inspector.hist)")).reshape((4,256))
    assert all(hist.sum(1)==hist[0].sum()) and hist[0].sum()>0
    return hist
def controls(p):
    # Inspect DOM range values, numeric fields, actual SVG control points and toggle.
    return p.evaluate("""()=>{
       let values={},fields={};
       for(let i=0;i<4;i++) {
         document.querySelector('[data-zone="'+i+'"]').click()
         for(const x of document.querySelectorAll('#inspector input[data-param]'))values[x.dataset.param]=+x.value
         for(const x of document.querySelectorAll('#inspector input[data-value]'))fields[x.dataset.value]=+x.value
         document.querySelector('[data-channel="'+i+'"]').click()
         let svg=document.querySelector('.curve-graph');
         values[svg.dataset.curve]=Array.from(svg.querySelectorAll('ellipse'),el=>[+el.getAttribute('cx'),255-el.getAttribute('cy')])
       }
       values.ConvertToGrayscale=document.querySelector('[data-action=i-mono]').getAttribute('aria-pressed')==='true'
       values.PostCropVignetteStyle=+document.querySelector('#vignetteStyle').value
       return {values,fields,state:af.active.state,kelvin:af.active.meta.kelvin}
    }""")
def check_preset(p,index,path,baseline,original):
    parsed=xml(path)
    assert p.evaluate('i=>af.presets[i].tags',index)==parsed,'XML and parsed fields differ'
    p.locator('.thumb-style').nth(index).click()
    wait_render(p)
    assert p.evaluate('af.inspector.activeStyle')==parsed['UUID']
    actual=controls(p)
    values=actual['values']
    expected={'Temperature':actual['kelvin'],'Tint':0}
    assert parsed['WhiteBalance']=='As Shot' and not float(parsed['IncrementalTemperature']) and not float(parsed['IncrementalTint'])
    for k,v in parsed.items():
        if k in nonControls:continue
        expected[k]=[list(map(int,n.split(','))) for n in v] if isinstance(v,list) else v=='True' if k=='ConvertToGrayscale' else float(v)
    for k,val in expected.items():
        assert values.get(k)==val,(path,k,val,values.get(k))
        assert actual['state'].get(k)==val,(path,k,val,actual['state'].get(k))
        if k in actual['fields']:
            assert actual['fields'][k]==val,(path,k,val,actual['fields'][k])
    image=displayed(p)
    save_display(index+1,image)
    hist=histogram(p)
    gray=int(np.abs(image.max(2)-image.min(2)).max())
    assert gray==0,(index,gray)
    assert (hist[0]==hist[1]).all() and (hist[0]==hist[2]).all()
    assert not (hist==baseline).all()
    assert digest(image)!=digest(original)
    assert image.std()>3
    # Set a manual exposure with the actual keyboard control after each preset.
    inp=p.locator('#inspector [data-value="Exposure2012"]')
    ev=round(float(parsed['Exposure2012'])-.7,2)
    inp.fill(str(ev).replace('.',','))
    inp.press('Enter')
    wait_render(p)
    assert p.evaluate('af.active.state.Exposure2012')==ev
    manual=displayed(p)
    assert manual.mean()<image.mean() and digest(image)!=digest(manual)
    assert np.count_nonzero(histogram(p)!=hist)>10
    return {'name':Path(path).stem,'tags':len(parsed),'verifiedControls':len(expected),'curves':{k:values[k] for k in values if k.startswith('ToneCurvePV2012')},
       'peakRGBDifference':gray,'histogramL1':int(np.abs(hist-baseline).sum()),'changedBins':int(np.count_nonzero(hist-baseline)),
       'pixelMean':float(image.mean()),'pixelMeanMinus0.7':float(manual.mean()),'presetBitmap':digest(image),'manualBitmap':digest(manual)}
def run(src,docs):
    result={'data':[],'source':Path(src).name}
    with browser() as (p,errors):
        result['environment']=ready(p)
        import_files(p,[src])
        p.locator('.photo-card').first.click()
        wait_render(p,True)
        original=displayed(p)
        save_display(0,original)
        result['original']=digest(original)
        baseline=histogram(p)
        assert np.max(np.ptp(original,axis=2))>=20
        assert p.locator('.thumb-style img').count()==10
        assert p.evaluate("new Set([...document.querySelectorAll('.thumb-style img')].map(n=>n.src)).size") == 10
        for i,path in enumerate(docs):
            row=check_preset(p,i,path,baseline,original)
            print(row['name'],row['tags'],row['verifiedControls'],row['changedBins'],round(row['pixelMean'],3),'->',round(row['pixelMeanMinus0.7'],3),flush=True)
            result['data'].append(row)
        assert len(result['data'])==10
        result['distinctPresets']=len(set(r['presetBitmap'] for r in result['data']))
        assert result['distinctPresets']==10
        saved(p)
        clean(p,errors)
        result['errors']=errors
        write_measurement('presets-'+Path(src).stem,result)
        print('PASS presets',flush=True)

if __name__=='__main__':
    if len(sys.argv)>2:files=sorted(sys.argv[2:],key=lambda f:int(Path(f).stem.rpartition('V')[2]))
    else:files=[Path(__file__).resolve().parents[1]/'src'/'xmp'/'presets'/('Mono Magic V%d.xmp'%i) for i in range(1,11)]
    run(sys.argv[1],files)

