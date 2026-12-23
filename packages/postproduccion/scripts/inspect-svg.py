"""Check local SVG integrity, not artistic quality or decorative complexity."""
import json, re, sys, xml.etree.ElementTree as ET

def inspect(file):
    raw=open(file,encoding='utf-8').read()
    if re.search(r'<!DOCTYPE|<!ENTITY|<\?xml-stylesheet',raw,re.I):raise ValueError('External SVGs or SVGs with entities are not allowed')
    root=ET.fromstring(raw)
    if root.tag.split('}')[-1]!='svg':raise ValueError('The file is not an SVG')
    drawing=False
    for e in root.iter():
        tag=e.tag.split('}')[-1]
        if tag in ['script','foreignObject','iframe','animate','animateMotion','animateTransform','set']:raise ValueError('SVG must be static, without embedded code')
        if tag in ['feTile','feDisplacementMap','feOffset']:raise ValueError('SVG with canvas fragmentation or displacement is not allowed')
        for key,value in e.attrib.items():
            key=key.split('}')[-1].lower()
            if key.startswith('on') or (key=='href' and not value.startswith('#')):raise ValueError('SVG contains an external reference or event')
            if re.search(r'@import|javascript:|expression\s*\(',value,re.I):raise ValueError('Executable CSS is not allowed')
            for url in re.findall(r'url\((.*?)\)',value,re.I):
                if not url.strip(' \"\'').startswith('#'):raise ValueError('SVG contains an external asset')
        if tag=='style':
            css=e.text or ''
            if re.search(r'@import|javascript:|expression\s*\(',css,re.I):raise ValueError('External styles are not allowed')
            for url in re.findall(r'url\((.*?)\)',css,re.I|re.S):
                if not url.strip(' \t\r\n"\'').startswith('#'):raise ValueError('External styles are not allowed')
        if tag in ['path','rect','circle','ellipse','polygon','polyline','line','use','text']:drawing=True
    if not drawing:raise ValueError('SVG contains no drawing')
    return {'valid':True,'scope':'local-static-svg-integrity'}
if __name__=='__main__':
    try:print(json.dumps(inspect(sys.argv[1])))
    except Exception as e:print(str(e),file=sys.stderr);sys.exit(1)
