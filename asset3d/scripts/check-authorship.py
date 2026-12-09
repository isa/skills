"""Reproduce model-authored geometry from the stored programs, without a model service."""
import argparse
import json
import subprocess
from pathlib import Path
from author_geometry import combine, compile_group, fingerprint

FIELDS=('parts','tracks','drives','period','stages','checks','instruments','playback')


def replay(scene):
    record=scene.get('authorship',{})
    if record.get('mode')!='model-programs':
        raise ValueError('This model uses supplied geometry or predates geometry authorship records')
    construction=scene['construction']
    if construction['version'] not in (1,2):raise ValueError('Unsupported construction API')
    layout=construction['layout']
    calculation=layout.get('calculationProgram')
    bindings=layout.get('calculationInputs')
    if bindings is not None:
        result=subprocess.run(['node',str(Path(__file__).with_name('compile-layout.cjs')),'--inspect-draft'],
                              input=json.dumps({'code':calculation,'inputs':bindings}),capture_output=True,text=True,timeout=35)
        original={k:v for k,v in layout.items() if k not in ('calculationProgram','calculationInputs')}
        if result.returncode or fingerprint(json.loads(result.stdout))!=fingerprint(original):
            raise ValueError('The stored layout differs from the calculated source landmarks, hierarchy or poses')
    groups={}
    for group in layout['groups']:
        name=group['id']
        program=construction['programs'][name]
        if record['groups'][name]!=program['receipt']:raise ValueError('Group receipt mismatch for '+name)
        groups[name]=compile_group(layout,name,program['code'],construction_version=construction['version'])
    rebuilt=combine(layout,groups)
    expected=record['geometrySHA256']
    if any(fingerprint({k:v.get(k) for k in FIELDS})!=expected for v in (scene,rebuilt)):
        raise ValueError('The published geometry or motion differs from the authored programs')
    return {'provider':record['provider'],'model':record['model'],'groups':len(groups),'parts':len(scene['parts']),'layoutReplayed':bindings is not None,'geometrySHA256':expected}


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('scene',type=Path)
    args=parser.parse_args()
    try:print(json.dumps(replay(json.loads(args.scene.read_text(encoding='utf-8'))),indent=2))
    except (ValueError,KeyError,OSError) as error:parser.exit(1,str(error)+'\n')
