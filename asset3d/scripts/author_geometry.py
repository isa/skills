"""Keep the selected model responsible for the source plan, geometry programs and repairs."""
import hashlib
import json
import os
import re
from pathlib import Path
import subprocess
import tempfile
from concurrent.futures import ThreadPoolExecutor

from interchange import file_lock
from inspection import validate_plan
from providers import Author

HERE = Path(__file__).resolve().parent
GUIDE = (HERE.parent / 'references' / 'inspection.md').read_text(encoding='utf-8')


def fingerprint(value):
    return hashlib.sha256(json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(',',':')).encode()).hexdigest()


def store(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(mode='w', encoding='utf-8', dir=path.parent, delete=False) as handle:
        json.dump(value, handle, ensure_ascii=False, indent=2, allow_nan=False)
    os.replace(handle.name, path)


def author_format(stage):
    if stage=="dimensioned-profile-drawing":
        def numbers(count):
            return {"type":"array","items":{"type":"number"},"minItems":count,"maxItems":count}
        properties={"id":{"type":"string"},"material":{"type":"string"},"color":{"type":"string"},
                    "side":numbers(3),"stations":{"type":"array","items":numbers(5),"minItems":2,"maxItems":32}}
        feature={"type":"object","properties":properties,"required":list(properties),"additionalProperties":False}
        fields={"features":{"type":"array","items":feature,"minItems":1,"maxItems":32}}
    elif stage.startswith("construct-") or stage in ("dimensioned-layout-program","amend-layout-program"):
        fields={"code":{"type":"string"}}
    elif stage=="source-questions":
        field={"type":"array","items":{"type":"string"}}
        fields={"queries":field,"targets":field}
    elif stage=="read-source-tables":
        fields={"lookups":{"type":"array","items":{"type":"object","properties":{"source":{"type":"integer"},"term":{"type":"string"}},
                "required":["source","term"],"additionalProperties":False}}}
    else:
        return {"type":"json_object"}
    return {"type":"json_schema","json_schema":{"name":"asset3d_author","schema":{
        "type":"object","properties":fields,"required":list(fields),"additionalProperties":False}}}


def ask(author, stage, instructions, task, budget, images=(), check=None, response_format=None):
    """Cache reproducible author replies without persisting credentials or image data."""
    inputs = [hashlib.sha256(Path(p).read_bytes()).hexdigest() for p in images]
    identity=[author.provider,author.model,author.base,stage,instructions,task,inputs]
    if response_format is not None:identity.append(response_format)
    key = fingerprint(identity)
    folder = author.work / 'geometry-author' / key
    with file_lock(folder/'author.lock'):
        return answer_request(author,stage,instructions,task,budget,images,check,inputs,key,folder,response_format)


def patch_program(author,stage,program,error,task,folder):
    """Let the same author repair a small fault without re-emitting a long valid program."""
    schema={"type":"json_schema","json_schema":{"name":"program_correction","schema":{"type":"object","properties":{
        "edits":{"type":"array","items":{"type":"object","properties":{"line":{"type":"integer"},"delete":{"type":"integer"},"insert":{"type":"string"}},
               "required":["line","delete","insert"],"additionalProperties":False}}},"required":["edits"],"additionalProperties":False}}}
    instructions=("Revise your existing construction program. Return {edits:[{line:integer,delete:integer,insert:string}]} using the original 1-based line numbers. "
                  "For a replacement set line to its first line, delete to the number of original lines, and insert to the replacement JavaScript. "
                  "Delete a whole obsolete block with an empty insert; never repeat the old block. No overlap. Keep the response compact. "
                  "Fix the physical or coding cause, preserve independent source baselines, and use the documented construction API.")
    lines=program.splitlines()
    issue=str(error)
    for attempt in range(3):
        payload={'stage':stage,'group':task.get('group'),'finding':issue,'source':task.get('source',{}),'numberedProgram':'\n'.join(str(i+1)+' | '+line for i,line in enumerate(lines)),
                 'coordinateHelper':'In a layout program, joint(aId,bId,worldContact) computes both native local attachment coordinates. Add it after registering both parts.' if 'layout' in stage else 'Use world coordinates in body, rod, lathe, tube and sweep. put accepts part-local coordinates.'}
        if 'layout' not in stage:
            payload['signatures']=['withPart(partId,()=>{...})','body(id,shape,worldCenter,size,material,rotation,extra)',
                'rod(id,worldStart,worldEnd,diameter,material,extra)','sweep(id,[{at:worldPoint,rx:halfWidth,ry:halfDepth},...],material,side,sides,extra)',
                'tube(id,worldPoints,radius,material,extra)','lathe(id,worldCenter,[[radius,axialPosition],...],material,rotation,extra)',
                'local(id,worldPoint)','fromUnits(sourceLengthOrVector)','offsetUnits(worldPoint,sourceOffset)']
        key=fingerprint([author.provider,author.model,instructions,payload])
        cached=folder/'patches'/(key+'.json')
        if cached.is_file():
            original=json.loads(cached.read_text())
            raw,cut=original['text'],original['truncated']
        else:
            raw,cut=author.complete('repair-program',[{'role':'system','content':instructions},{'role':'user','content':json.dumps(payload,ensure_ascii=False)}],schema,2400)
            original={'provider':author.provider,'model':author.model,'stage':'repair-program','input':payload,'text':raw,'truncated':cut}
            store(cached,original)
            store(folder/'responses'/(fingerprint(original)+'.json'),original)
        try:
            if cut:raise ValueError('Use smaller exact replacements')
            changes=json.loads(raw)['edits']
            if not isinstance(changes,list) or not 1<=len(changes)<=30:raise ValueError('Provide at least one corrected substring')
            corrected=list(lines)
            boundary=len(lines)+2
            for edit in sorted(changes,key=lambda e:e['line'],reverse=True):
                line,count,insert=edit['line'],edit['delete'],edit['insert']
                if type(line) is not int or type(count) is not int or not isinstance(insert,str) or line<1 or count<0 or line+count>len(lines)+1 or line>len(lines)+1:
                    raise ValueError('Use a valid original line and length')
                if line>=boundary or line+count>boundary:raise ValueError('The proposed line edits overlap')
                corrected[line-1:line-1+count]=insert.splitlines()
                boundary=line
            code='\n'.join(corrected)
            if code==program:raise ValueError('No program change was made')
            syntax=subprocess.run(['node','--check'],input='function authored(){\n'+code+'\n}',text=True,capture_output=True,timeout=10)
            if syntax.returncode:
                message=syntax.stderr.split('    at ',1)[0].strip()
                raise ValueError('Your edits produced invalid JavaScript. Recheck the original line numbers and include complete delimiters. '+message[:450])
            return code
        except (ValueError,TypeError,KeyError) as exc:
            issue=str(error)+'; patch application previously failed: '+str(exc)
    return None


def answer_request(author,stage,instructions,task,budget,images,check,inputs,key,folder,response_format=None):
    request = {'stage':stage,'provider':author.provider,'model':author.model,'system':instructions,'input':task,'figures':inputs}
    reply_format=response_format or author_format(stage)
    if response_format is not None:request['responseFormat']=response_format
    store(folder/'request.json', request)
    target = folder/'accepted.json'
    messages=[{'role':'system','content':instructions},{'role':'user','content':json.dumps(task,ensure_ascii=False)}]
    if target.is_file():
        obj=json.loads(target.read_text())
        try:
            if check:check(obj)
            return obj,key
        except (ValueError,KeyError,TypeError,IndexError) as error:
            messages.append({'role':'assistant','content':json.dumps(obj,ensure_ascii=False)[:40000]})
            messages.append({'role':'user','content':'The current verifier found this issue with the saved draft: '+str(error)})

    for i in range(3):
        obj=None
        saved=folder/('reply-'+str(i)+'.json')
        try:
            if saved.is_file():
                archived=json.loads(saved.read_text())
                raw,cut=archived['text'],archived['truncated']
            else:
                raw,cut=author.complete(stage,messages,reply_format,budget,images)
        except ValueError as error:
            detail=str(error).lower()
            if not images or author.provider=='host' or not any(w in detail for w in ('image','vision','multimodal','mmproj')):raise
            host=Author('host','source-figure-observer','',author.work)
            description,_=host.complete('observe-reference',[{'role':'system','content':'Read the supplied source images and transcribe the physical forms, seats, source scale and visible details. Return JSON observations for the geometry author.'},
                {'role':'user','content':json.dumps({'stage':stage,'question':task.get('subject')})}],{'type':'json_object'},1600,images)
            messages[-1]={**messages[-1],'content':messages[-1]['content']+'\nSource image observations: '+description}
            images=()
            raw,cut=author.complete(stage,messages,reply_format,budget)
        original={'provider':author.provider,'model':author.model,'text':raw,'truncated':cut}
        store(folder/('reply-'+str(i)+'.json'),original)
        store(folder/'responses'/(fingerprint(original)+'.json'),original)
        try:
            if cut:raise ValueError('Your answer was cut short. Return a complete shorter program or reply.')
            text=raw.strip()
            if text.startswith('```') and text.endswith('```'):text=text.split('\n',1)[1][:-3].strip()
            obj=json.loads(text)
            if not isinstance(obj,dict):raise ValueError('Return a JSON object')
            if obj.get('missing'):
                if stage in ('evidence-plan','audit-reference-plan') and i==0:
                    raise ValueError('This proposed feature lacks a datum. Examine the other independent measurements and figures already sourced. Use an alternate defining feature if it still tests the requested phenomenon. State precisely which essential datum remains missing if none qualify.')
                raise LookupError('Additional reference evidence required: '+str(obj['missing']))
            if check:check(obj)
            store(target,obj)
            return obj,key
        except (ValueError,KeyError,TypeError,IndexError) as exc:
            if isinstance(locals().get('obj'),dict) and isinstance(obj.get('code'),str) and (stage.startswith('construct-') or stage in ('dimensioned-layout-program','amend-layout-program')):
                for _ in range(2):
                    amended=patch_program(author,stage,obj['code'],exc,task,folder)
                    if not amended:break
                    obj={'code':amended}
                    try:
                        check(obj)
                        store(target,obj)
                        return obj,key
                    except (ValueError,KeyError,TypeError,IndexError) as repair_error:
                        exc=repair_error
            if i==2:raise ValueError(stage+' still requires correction: '+str(exc)) from exc
            messages.extend([{'role':'assistant','content':raw[:40000]},{'role':'user','content':'Correct this finding and return the complete answer. '+str(exc)}])


def source_data(reference):
    return {k:v for k,v in reference.items() if k not in ('rig','figures','inspection','geometryAuthorship','resumeLayout','resumeGroups','resumeComponents')}


def retains_sources(original, current):
    """Preserve all zero-based evidence citations when adding a later source."""
    return isinstance(original,list) and bool(original) and current[:len(original)]==original


def images_for(reference, base):
    return [(base / row['file']).resolve() for row in reference.get('figures',[])]


def plan(author,subject,reference,base):
    def check(value):
        for key in ("scope","summary"):
            if not isinstance(value.get(key),str) or len(value[key].strip())<12:
                raise ValueError("Write "+key+" as readable prose with the stated variant and physical meaning")
        spec=value['inspection']
        # Accept equivalent field placement for a mesh span and preserve the author's chosen axis and bounds.
        for test in spec.get('tests',[]):
            if test.get('kind')=='span':
                if 'axis' not in test and test.get('a',{}).get('axis'):test['axis']=test['a']['axis']
                if 'relativeAxis' not in test and test.get('b',{}).get('axis'):test['relativeAxis']=test['b']['axis']
        feature_ids={}
        for category in ('features','tests','details','proportions'):
            for row in spec.get(category,[]):
                value_id=row.get('id')
                if isinstance(value_id,str):
                    new_id=re.sub(r'[^a-z0-9]+','-',value_id.lower()).strip('-')
                    if category=='features':feature_ids[value_id]=new_id
                    row['id']=new_id
        for test in spec.get('tests',[]):
            if test.get('feature') in feature_ids:test['feature']=feature_ids[test['feature']]
        scale=value.get('unitScale') or value.get('inspection',{}).get('unitScale',{})
        value['unitScale']=scale
        if not isinstance(scale.get('sceneUnitsPerSourceUnit'),(float,int)) or not 0<scale['sceneUnitsPerSourceUnit']<1e8 or not scale.get('sourceUnit'):
            raise ValueError('Declare a positive conversion from source dimensions into scene units')
        validate_plan(value['inspection'],reference['sources'])
        for test in value['inspection']['tests']:
            if test['kind'] in ('seat','clearance','distance','span') and not test.get('b',{}).get('axis') and max(test['range'])>90:
                raise ValueError(test['id']+' appears to use source units. Convert absolute distances using unitScale before setting the expected range.')
    candidate,proposal=ask(author,'evidence-plan',(HERE/'evidence-plan.txt').read_text(),
               {'subject':subject,'evidence':source_data(reference),'contract':GUIDE},7200,
               images_for(reference,base),check)

    audited,receipt=ask(author,'audit-reference-plan',(HERE/'plan-audit.txt').read_text(),
                         {'subject':subject,'evidence':source_data(reference),'candidate':candidate,'contract':GUIDE},
                         7200,images_for(reference,base),check)
    return {**audited,'initialPlanReceipt':proposal},receipt


def amend_layout(author,program,inputs,subject,finding,parent):
    """Amend a compilable layout without asking the author to transcribe every unchanged surface or datum."""
    preview=subprocess.run(['node',str(HERE/'compile-layout.cjs'),'--inspect-draft'],
                           input=json.dumps({'inputs':inputs,'code':program}),capture_output=True,text=True,timeout=35)
    if preview.returncode:raise ValueError(preview.stderr.strip())
    draft=json.loads(preview.stdout)
    surfaces=[{k:v for k,v in p.items() if k in ('id','group','at','parent','form','motion')} for p in draft['parts']]
    for p in surfaces:
        if p.get('motion',{}).get('kind')=='keyframes':
            p['motion']={'kind':'keyframes','sampleCount':len(p['motion']['frames'])}
    task={'subject':subject,'source':inputs['source'],'findings':str(finding),'landmarks':draft['landmarks'],
          'dimensions':draft['dimensions'],'parts':surfaces,'unitScale':inputs['unitScale'],
          'groups':draft['groups'],'checks':draft['checks'],'acceptedTracks':list(draft.get('tracks',{})) if isinstance(draft.get('tracks'),dict) else 'invalid array'}
    prompt=("Write only a short JavaScript correction to your calculated layout. Return {code:string}. Your correction runs at the end "
            "of the existing program in its own block and can read and update L (world landmarks), D (dimensions), S (scene units per source unit), "
            "out.parts, out.groups, out.tracks, out.checks and out.finishes. Make all specified fixes, including every dependent pivot. "
            "You may use a local function to find a part by its id or a group by id. Use the actual current IDs. Each existing part.at is its own world-rest pivot. "
            "A child with a parent still declares a world-rest at. Assign properties on those records; do not append duplicate parts. "
            "Use the true source quantities and motion handedness. Preserve every unrelated working property. Source-schema fields cannot be changed. "
            "Return only the short correction, with no copy of the prior program or narrative.")
    def compilable(answer):
        candidate=program+'\n{\n'+answer['code']+'\n}\n'
        result=subprocess.run(['node',str(HERE/'compile-layout.cjs'),'--inspect-draft'],input=json.dumps({'inputs':inputs,'code':candidate}),capture_output=True,text=True,timeout=35)
        if result.returncode:raise ValueError(result.stderr.strip())
    changed,key=ask(author,'amend-layout-program',prompt,task,1800,check=compilable)
    combined=program+'\n{\n'+changed['code']+'\n}\n'
    child=fingerprint(['layout-amendment',parent,key,combined])
    folder=author.work/'geometry-author'/child
    store(folder/'request.json',{'stage':'repair-layout-program','model':author.model,'provider':author.provider,
                                 'input':{'source':inputs['source'],'originalReceipt':parent,'amendmentReceipt':key}})
    store(folder/'candidate.json',{'code':combined})
    return {'code':combined},child


def layout(author,subject,reference,base,feedback=None):
    def check(value):
        expected=reference.get('unitScale')
        if expected and value['unitScale']!=expected:raise ValueError('Use the frozen unitScale exactly')
        ids=[p['id'] for p in value['parts']]
        groups=[g['id'] for g in value['groups']]
        if len(ids)!=len(set(ids)) or not 2<=len(ids)<=40 or len(groups)!=len(set(groups)) or not 1<=len(groups)<=10:raise ValueError('Provide unique physical parts and coherent authoring groups')
        if set(groups)!={p['group'] for p in value['parts']}:raise ValueError('Assign each part to a listed group')
        if any(any(p.get('rot',[])) for p in value['parts']):raise ValueError('Use world-aligned rest frames for all parts and orient the geometry locally')
        from validate import vector,words,validate_steps
        if 'steps' in value:validate_steps(value['steps'],ids)
        moves=set()
        names=set()
        for p in value['parts']:
            vector(p.get('at'),3,-24,24,p['id']+' world pivot')
            vector(p.get('explode'),3,-24,24,p['id']+' explode offset')
            words(p.get('why'),12,330,p['id']+' purpose')
            words(p.get('name'),2,65,p['id']+' name')
            if p['name'].casefold() in names:raise ValueError('Give each part a distinct display name')
            names.add(p['name'].casefold())
            if not isinstance(p.get('shell'),bool):raise ValueError('Identify the sectionable material for '+p['id'])
            if p.get('parent') and p['parent'] not in ids:raise ValueError('Unknown parent on '+p['id'])
            spread=tuple(p['explode'])
            if sum(x*x for x in spread)<=.01 or spread in moves:raise ValueError('Give '+p['id']+' its own measurable exploded offset')
            moves.add(spread)
        if not value.get('checks'):raise ValueError('Provide native physical constraints for the operated parts')
        def walk(v):
            if isinstance(v,dict):
                if isinstance(v.get('part'),str) and v['part'] not in ids:raise ValueError('Include the named inspection part '+v['part'])
                for entry in v.values():walk(entry)
            elif isinstance(v,list):
                for entry in v:walk(entry)
        walk(reference['inspection'])
    task={'subject':subject,'source':source_data(reference),'inspection':reference['inspection'],
          'motionGrammar':(HERE/'scene_prompt.txt').read_text().split('Motion:',1)[1]}
    if feedback:task['previousAttempt']=feedback
    inputs={'source':source_data(reference),'inspection':reference['inspection'],'unitScale':reference.get('unitScale',{'sourceUnit':'scene unit','sceneUnitsPerSourceUnit':1})}
    compiled={}
    def check_program(reply):
        run=subprocess.run(['node',str(HERE/'compile-layout.cjs')],input=json.dumps({'inputs':inputs,'code':reply['code']}),
                           capture_output=True,text=True,timeout=35)
        if run.returncode:raise ValueError(run.stderr.strip()[-1400:])
        value=json.loads(run.stdout)
        check(value)
        compiled.clear()
        compiled.update(value)
    checkpoint=reference.get('resumeLayout') if not feedback else None
    if checkpoint:
        if not isinstance(checkpoint,str) or not re.fullmatch('[0-9a-f]{64}',checkpoint):
            raise ValueError('A layout checkpoint must identify a selected-model receipt in the local cache')
        folder=author.work/'geometry-author'/checkpoint
        request=json.loads((folder/'request.json').read_text())
        if request['model']!=author.model or request['provider']!=author.provider or request['stage'] not in ('dimensioned-layout-program','repair-layout-program'):
            raise ValueError('This checkpoint must come from the same geometry author and a layout-program stage')
        original_evidence=request['input'].get('source',{}).get('sources',[])
        if not retains_sources(original_evidence,reference['sources']):raise ValueError('The checkpoint uses different source documents')
        reply=json.loads((folder/'accepted.json').read_text())
        key=checkpoint
        try:check_program(reply)
        except (ValueError,KeyError,TypeError) as error:
            finding=str(error)
            for _ in range(3):
                try:
                    reply,key=amend_layout(author,reply['code'],inputs,subject,finding,key)
                    check_program(reply)
                    store(author.work/'geometry-author'/key/'accepted.json',reply)
                    break
                except (ValueError,KeyError,TypeError) as amend_error:
                    finding=str(amend_error)
            else:
                task.update(priorCode=reply['code'],finding=finding)
                reply,key=ask(author,'dimensioned-layout-program',(HERE/'layout-program.txt').read_text(),task,6200,images_for(reference,base),check_program)
    else:
        reply,key=ask(author,'dimensioned-layout-program',(HERE/'layout-program.txt').read_text(),task,6200,images_for(reference,base),check_program)
    replay_inputs=subprocess.run(['node',str(HERE/'compile-layout.cjs'),'--capture-inputs'],
                      input=json.dumps({'inputs':inputs,'code':reply['code']}),capture_output=True,text=True,timeout=35)
    if replay_inputs.returncode:raise ValueError(replay_inputs.stderr.strip())
    compiled['calculationInputs']=json.loads(replay_inputs.stdout)
    compiled['calculationProgram']=reply['code']
    return compiled,key


def compile_group(drawing, group_id, program, inspection=None, construction_version=2):
    task=json.dumps({'layout':drawing,'group':group_id,'code':program,'inspection':inspection,'constructionVersion':construction_version})
    result=subprocess.run(['node',str(HERE/'compile-group.cjs')],input=task,capture_output=True,
                          text=True,timeout=35)
    if result.returncode:raise ValueError(result.stderr.strip()[-1400:])
    group=json.loads(result.stdout)
    expected={p['id'] for p in drawing['parts'] if p['group']==group_id}
    if set(group['pieces'])!=expected:raise ValueError('Emit a surface for every assigned part. Missing: '+str(sorted(expected-set(group['pieces']))))
    from validate import validate_piece
    for part,pieces in group['pieces'].items():
        for i,piece in enumerate(pieces):validate_piece(piece,part+' piece '+str(i))
    return group


def group_checkpoint(author,reference,group,receipt,component=None):
    if not isinstance(receipt,str) or not re.fullmatch('[0-9a-f]{64}',receipt):
        raise ValueError('A geometry group checkpoint needs a local receipt ID')
    folder=author.work/'geometry-author'/receipt
    request=json.loads((folder/'request.json').read_text())
    stage='construct-'+group+('-component' if component is not None else '')
    if request.get('model')!=author.model or request.get('provider')!=author.provider or request.get('stage')!=stage:
        raise ValueError('Resume '+group+' using its construction receipt from the selected model')
    if component is not None and set(request.get('input',{}).get('component',{}).get('parts',[]))!=set(component):
        raise ValueError('The component receipt belongs to different physical parts')
    evidence=request.get('input',{}).get('source',{}).get('sources')
    if not retains_sources(evidence,reference['sources']):raise ValueError(group+' checkpoint uses different source documents')
    program=json.loads((folder/'accepted.json').read_text())
    if not isinstance(program.get('code'),str):raise ValueError('Geometry checkpoint is missing its original program')
    return {'code':program['code'],'receipt':receipt}


def write_group(author,subject,ref,base,drawing,group,prior=None,findings=None):
    name=group['id']
    # The groups use the compiled drawing. Repeating the entire layout program or sampled motion here
    # obscures attachment points and can exceed a local model's context.
    group_drawing={k:v for k,v in drawing.items() if k not in ('calculationProgram','calculationInputs')}
    group_drawing['parts']=[{**p,'motion':{'kind':'keyframes','samples':len(p['motion']['frames'])}}
                            if p.get('motion',{}).get('kind')=='keyframes' else p for p in drawing['parts']]
    task={'subject':subject,'group':name,'assignment':group,'layout':group_drawing,'source':source_data(ref),
          'inspection':ref['inspection']}
    if findings:task.update(previousCode=prior,findings=findings)
    compiled={}
    def check(reply):
        compiled.update(compile_group(drawing,name,reply['code'],ref['inspection']))
    answer,key=ask(author,'construct-'+name,(HERE/'program.txt').read_text(),task,8500,
                   images_for(ref,base),check)
    return {'code':answer['code'],'receipt':key},compiled


def write_components(author, subject, reference, drawing, group, assignments, finding=''):
    """Split an assembly at real part boundaries while keeping its signed world drawing."""
    ids = {p['id'] for p in drawing['parts'] if p['group'] == group}
    listed = [pid for item in assignments for pid in item['parts']]
    if set(listed) != ids or len(listed) != len(ids):
        raise ValueError('Each assigned part must have exactly one geometry authoring step')
    api = (HERE / 'program.txt').read_text()
    instructions = (api + '\nAuthor the assigned parts only. Keep the program compact. Use a shared function for '
                    'mirror images or repeated equipment. Put each distinct part ID inside withPart. '
                    'Use fromUnits and offsetUnits to keep source dimensions distinct from world coordinates.')
    blocks, receipts = [], []
    for item in assignments:
        component_ids = set(item['parts'])
        local_drawing = {**drawing, 'parts':[
            {**p, 'group':group if p['id'] in component_ids else None} for p in drawing['parts']]}
        task = {'subject': subject, 'group': group, 'component': item, 'finding': finding,
                'source': source_data(reference), 'unitScale': drawing['unitScale'],
                'landmarks':drawing['landmarks'], 'dimensions':drawing.get('dimensions',{}),
                'parts':[{k:v for k,v in p.items() if k in ('id','at','parent','form','why','motion')}
                         for p in drawing['parts'] if p['id'] in component_ids]}
        def check(reply):
            compile_group(local_drawing, group, reply['code'], reference['inspection'])
        if item.get('componentReceipt'):
            saved=group_checkpoint(author,reference,group,item['componentReceipt'],component_ids)
            try:
                check(saved)
                answer,receipt=saved,saved['receipt']
            except (ValueError,KeyError,TypeError) as error:
                task.update(previousCode=saved['code'],finding=str(error))
                answer,receipt=ask(author,'construct-'+group+'-component',instructions,task,3600,check=check)
        elif item.get('method')=='profiles':
            answer,receipt=write_profiles(author,local_drawing,group,item['parts'],task,check)
        else:
            try:
                answer, receipt = ask(author, 'construct-'+group+'-component', instructions, task, 3600, check=check)
            except (ValueError,KeyError,TypeError) as exc:
                if len(component_ids)!=1:raise
                decision,_=ask(author,'choose-component-repair',
                    'Can all required surfaces of this one part be constructed from connected, swept solid cross sections '
                    'without losing a required aperture, articulation, dial scale or changing topology? '
                    'Return {"profileDrawing":true or false,"reason":"explain the actual surface requirement"}.',
                    {**task,'previousError':str(exc)},300)
                if decision.get('profileDrawing') is not True:raise
                answer,receipt=write_profiles(author,local_drawing,group,item['parts'],task,check)
        blocks.append('{\n'+answer['code']+'\n}')
        receipts.append(receipt)
    program = '\n'.join(blocks)
    compiled = compile_group(drawing, group, program, reference['inspection'])
    entry = {'stage':'construct-'+group,'provider':author.provider,'model':author.model,
             'input':{'source':{'sources':reference['sources']},'group':group,
                      'componentReceipts':receipts,'assignments':assignments}}
    key = fingerprint([entry, program])
    folder = author.work / 'geometry-author' / key
    store(folder/'request.json',entry)
    store(folder/'accepted.json',{'code':program})
    return {'code':program,'receipt':key},compiled


def profile_program(part_id, drawing):
    """Encode the model's original cross sections on a common source-unit datum."""
    features=drawing['features']
    if len({f['id'] for f in features})!=len(features):raise ValueError('Give each physical feature its own name')
    forms=[]
    for f in features:
        stations=[[row[:3],*row[3:]] for row in f['stations']]
        if any(len(row)!=5 or min(row[3:])<=0 for row in f['stations']):
            raise ValueError(f['id']+' requires stations [x,y,z,positive half width,positive half depth]')
        forms.append({'id':f['id'],'shape':'sweep','mat':f['material'],'side':f['side'],
                      'extra':{'color':f['color']},'stations':stations})
    args=[part_id,forms,{'origin':part_id}]
    return 'drawForms('+','.join(json.dumps(arg,ensure_ascii=False,separators=(',',':')) for arg in args)+');'


def write_profiles(author,drawing,group,part_ids,task,check):
    if len(part_ids)!=1:raise ValueError('A profile table uses one registered part datum')
    name=part_ids[0]
    origin=next(p['at'] for p in drawing['parts'] if p['id']==name)
    scale=drawing['unitScale']['sceneUnitsPerSourceUnit']
    points={key:[(x-o)/scale for x,o in zip(pos,origin)] for key,pos in drawing['landmarks'].items()}
    instructions=('Author a dimensioned drawing of this real component from the evidence. Every feature is a solid '
      'swept through its own list of [x,y,z,halfWidth,halfDepth] sections. All five numbers are source-unit lengths. '
      'The registered part pivot is the origin and the supplied landmarks already use this local source-unit frame. '
      'Use a three-number side vector across the first radius. Use real thickness, actual supports, semantic material '
      'keys and a six-digit hex color. Place stations at actual changes in contour. Keep straight spans to their two ends. '
      'Preserve measured interfaces and the visible profile in each view.')
    def validate(value):check({'code':profile_program(name,value)})
    task={**task,'part':name,'sourceUnit':drawing['unitScale'].get('sourceUnit'),'localLandmarks':points}
    try:
        answer,key=ask(author,'dimensioned-profile-drawing',instructions,task,2800,check=validate)
        return {'code':profile_program(name,answer)},key
    except (ValueError,KeyError,TypeError) as error:
        return write_fitted_profiles(author,name,task,str(error),check)


def write_fitted_profiles(author,name,task,finding,check):
    """Let one author specify shared joints once and draw each physical member separately."""
    from validate import MATERIALS
    points=dict(task['localLandmarks'])
    points[name]=[0,0,0]
    def register(value):
        joints=dict(points)
        for joint in value['joints']:
            key,pos=joint['id'],joint['at']
            if not isinstance(key,str) or key in joints or not isinstance(pos,list) or len(pos)!=3 or not all(type(x) in (int,float) for x in pos):
                raise ValueError('Name each new joint once and give its three local source-unit coordinates')
            joints[key]=pos
        features=value['members']
        if not 1<=len(features)<=32 or len({f['id'] for f in features})!=len(features):
            raise ValueError('Give each physical member a distinct name')
        for f in features:
            if f['start'] not in joints or f['end'] not in joints or joints[f['start']]==joints[f['end']]:
                raise ValueError(f['id']+' needs two distinct registered contacts')
            if f['material'] not in MATERIALS or not re.fullmatch(r'#[0-9a-fA-F]{6}',f['color']):
                raise ValueError('Give '+f['id']+' a semantic material and a hex color')
        return joints
    plan,key=ask(author,'register-profile-members',
        'Lay out this component in physical source units. Return {joints:[{id,at:[x,y,z]}],members:[{id,start,end,side:[x,y,z],material,color}]}. '
        'Use the existing named contacts where available. Declare any additional real junction once. Members sharing a seat use its same name. '
        'Each member is a solid drawn between its two ends, with its transverse width along side. Use the supplied evidence and include every required feature.',
        {**task,'currentFinding':finding,'availableMaterials':sorted(MATERIALS)},1500,check=register)
    joints=register(plan)
    def row(n):return {'type':'array','items':{'type':'number'},'minItems':n,'maxItems':n}
    fields={'startRadii':row(2),'interior':{'type':'array','items':row(5),'maxItems':16},'endRadii':row(2)}
    schema={'type':'json_schema','json_schema':{'name':'fitted_member','schema':{
        'type':'object','properties':fields,'required':list(fields),'additionalProperties':False}}}
    features=[]
    receipts=[]
    for f in plan['members']:
        a,b=joints[f['start']],joints[f['end']]
        def feature(table):
            stations=[a+table['startRadii'],*table['interior'],b+table['endRadii']]
            if any(s[:3]==t[:3] for s,t in zip(stations,stations[1:])):raise ValueError('Each interior station must be distinct from its neighbours and both ends')
            out={**f,'stations':stations}
            profile_program(name,{'features':[out]})
            return out
        table,receipt=ask(author,'draw-fitted-member',
            'Draw only the named member between the two supplied contacts in one local source-unit frame. Choose the two cross-sectional half-radii at each end. '
            'Inside, add [x,y,z,halfWidth,halfDepth] only at changes of shape or direction. A straight constant section has an empty interior. '
            'Do not repeat either endpoint. Match the source section and curvature over the full length.',
            {'subject':task['subject'],'part':name,'member':f,'sourceUnit':task['sourceUnit'],'start':a,'end':b,
             'evidence':task['source'],'finding':finding},650,check=feature,response_format=schema)
        features.append(feature(table))
        receipts.append(receipt)
    program={'code':profile_program(name,{'features':features})}
    check(program)
    entry={'stage':'construct-'+task['group']+'-component','provider':author.provider,'model':author.model,
           'input':{'component':{'parts':[name]},'source':{'sources':task['source']['sources']},'jointReceipt':key,'memberReceipts':receipts}}
    receipt=fingerprint([entry,program])
    folder=author.work/'geometry-author'/receipt
    store(folder/'request.json',entry)
    store(folder/'accepted.json',program)
    return program,receipt


def combine(drawing,groups):
    import copy
    result={k:copy.deepcopy(drawing[k]) for k in ('period','stages','playback','checks','drives','instruments','finishes','palette','tracks','steps') if k in drawing}
    result['parts']=[]
    centers={p['id']:p['at'] for p in drawing['parts']}
    for item in drawing['parts']:
        part={k:copy.deepcopy(item[k]) for k in ('id','name','why','shell','at','explode','parent','motion','instrument') if k in item}
        if part.get('parent'):
            part['at']=[a-b for a,b in zip(part['at'],centers[part['parent']])]
        part['pieces']=groups[item['group']]['pieces'][item['id']]
        motion=groups[item['group']].get('motions',{}).get(item['id'])
        if motion:
            if drawing.get('motionSolved') and part.get('motion')!=motion:
                raise ValueError('The group must retain the verified shared motion of '+part['id'])
            part['motion']=motion
        result['parts'].append(part)
    for group in groups.values():
        if group['tracks']:result.setdefault('tracks',{}).update(group['tracks'])
    return result


def revision(author,recipe,findings,images=()):
    request={'subject':recipe['subject'],'layout':recipe['layout'],'findings':findings,
             'groups':[g['id'] for g in recipe['layout']['groups']]}
    directions=('Diagnose the measured or rendered discrepancies in this specific draft. Return {"groups":["affected-group-id"],'
                '"layoutChange":false,"instructions":"For each group give an exact coordinate, orientation, geometry, or physical-law repair and its source."}. '
                'If the shared pivots, stage definitions, part grouping, drives or native constraints are themselves inconsistent with the source, '
                'set layoutChange to true and describe a corrected common landmark plan. Preserve independent measurements, thresholds and sources. '
                'A missing authored mesh belongs to its group. A structural dimension error can require multiple groups. Name at least one assigned group.')
    valid={g['id'] for g in recipe['layout']['groups']}
    def check(x):
        if type(x.get('layoutChange')) is not bool or not x.get('instructions') or not x.get('groups') or not set(x['groups'])<=valid:
            raise ValueError('Give actual group IDs and a specific repair')
    return ask(author,'diagnose-geometry',directions,request,2000,images,check)[0]


def construct(author,subject,ref,base,verify,prior=None,findings=None,review_images=()):
    base=Path(base)
    copied={**ref,'figures':[{**r,'file':str((base/r['file']).resolve())} for r in ref.get('figures',[])]}
    initial={'subject':subject,'reference':copied,'model':author.model,'provider':author.provider,'programs':{}}
    recipe=read_recipe(author,prior) if prior else initial
    if recipe is not initial and (recipe['model']!=author.model or recipe['provider']!=author.provider):
        raise ValueError('Resume geometry repair with the model that authored this scene')
    findings=findings or []
    for step in range(5):
        correction=revision(author,recipe,findings,review_images if step==0 else ()) if findings and recipe.get('layout') else None
        redraw=not recipe.get('layout') or (correction and correction['layoutChange'])
        if redraw:
            past={'layout':recipe.get('layout'),'findings':findings,'instruction':correction} if correction else None
            drawing,key=layout(author,subject,ref,base,past)
            recipe.update(layout=drawing,layoutReceipt=key,programs={})
        else:drawing=recipe['layout']
        groups={}
        failed=[]
        def draw_group(g):
            name=g['id']
            last=recipe['programs'].get(name)
            if not last and not findings and ref.get('resumeGroups',{}).get(name):
                last=group_checkpoint(author,ref,name,ref['resumeGroups'][name])
            update=bool(correction and name in correction['groups'])
            try:
                notes={'diagnosis':correction,'measured':findings} if correction else None
                assignments=ref.get('resumeComponents',{}).get(name)
                if assignments and not last and not findings:
                    program,compiled=write_components(author,subject,ref,drawing,name,assignments)
                    return name,program,compiled,None
                if last and not update:
                    try:return name,last,compile_group(drawing,name,last['code'],ref['inspection']),None
                    except (ValueError,KeyError,TypeError) as checkpoint_error:
                        notes={'checkpointFinding':str(checkpoint_error),'instruction':'Repair your source program against the current calculated drawing.'}
                program,compiled=write_group(author,subject,ref,base,drawing,g,last['code'] if last else None,notes)
                return name,program,compiled,None
            except (ValueError,KeyError,TypeError) as exc:
                members=[p for p in drawing['parts'] if p['group']==name]
                if len(members)>1:
                    assignments=[{'parts':[p['id']],'form':p['form'],'interfaces':g.get('instructions','')} for p in members]
                    try:
                        program,compiled=write_components(author,subject,ref,drawing,name,assignments,str(exc))
                        return name,program,compiled,None
                    except (ValueError,KeyError,TypeError) as member_error:
                        return name,None,None,str(member_error)
                return name,None,None,str(exc)
        assignments=drawing['groups']
        # The host answers one request at a time. Direct providers can construct independent assemblies together.
        if author.provider=='host' or len(assignments)==1:
            results=list(map(draw_group,assignments))
        else:
            with ThreadPoolExecutor(max_workers=min(3,len(assignments))) as workers:
                results=list(workers.map(draw_group,assignments))
        for name,program,compiled,error in results:
            if error:
                failed.append({'group':name,'error':error})
            else:
                recipe['programs'][name]=program
                groups[name]=compiled
        if failed:
            findings=failed
            persist_recipe(author,recipe)
            continue
        key=persist_recipe(author,recipe)
        try:
            artifact=combine(drawing,groups)
            verify(artifact)
        except (ValueError,KeyError,TypeError,IndexError) as exc:
            findings=[{'nativeGeometryOrMotion':str(exc)}]
            continue
        artifact['authorship']={'mode':'model-programs','provider':author.provider,'model':author.model,
            'recipe':key,'plan':ref.get('planReceipt'),'layout':recipe['layoutReceipt'],
            'groups':{name:v['receipt'] for name,v in recipe['programs'].items()},
            'geometrySHA256':fingerprint({k:artifact.get(k) for k in ('parts','tracks','drives','period','stages','checks','instruments','playback')})}
        artifact['authorship']['research']=ref.get('researchReceipts',[])
        artifact['construction']={'version':2,'layout':drawing,'programs':recipe['programs']}
        artifact['summary']=ref.get('summary') or ref['facts']
        return artifact
    raise ValueError('The selected model still has unresolved construction findings. '+json.dumps(findings)[:1500]+
                     ' Private programs and evidence: '+str(author.work/'geometry-author'))


def persist_recipe(author,recipe):
    key=fingerprint(recipe)
    store(author.work/'recipes'/(key+'.json'),recipe)
    return key


def read_recipe(author,key):
    if not isinstance(key,str) or len(key)!=64 or any(c not in '0123456789abcdef' for c in key):raise ValueError('Invalid geometry recipe identifier')
    path=author.work/'recipes'/(key+'.json')
    if not path.is_file():raise ValueError('The local authoring recipe is unavailable. Use the original source file and subject to rebuild with the selected model.')
    return json.loads(path.read_text(encoding='utf-8'))


def repair(author,scene,findings,verify,review_images=()):
    old=read_recipe(author,scene['authorship']['recipe'])
    generated=construct(author,old['subject'],old['reference'],Path.cwd(),verify,scene['authorship']['recipe'],findings,review_images)
    result=dict(scene)
    for k in ('parts','tracks','drives','period','stages','checks','instruments','playback','finishes','steps'):
        result.pop(k,None)
    result.update(generated)
    result.pop('inspectionReview',None)
    result.pop('physicalInventory',None)
    return result


def questions(author, subject):
    directions=('You are researching the real subject you will model. Choose a precise variant if the request allows. '
                'Return {"queries":["specific authoritative search query", "..."],"targets":["dimension and figure to find", '
                '"measurable operating relationship"]}. Seek a source table or calibrated orthographic figure and a physical sequence. '
                'Choose manufacturer/service manuals, lab manuals, atlases or surveyed field data appropriate to the request. '
                'Do not invent URLs or dimensions.')
    def check(obj):
        if not isinstance(obj.get('queries'),list) or not 1<=len(obj['queries'])<=8 or not obj.get('targets'):
            raise ValueError('Give 1–8 real search queries and the specific information to recover')
    return ask(author,'source-questions',directions,{'subject':subject},1200,check=check)


def read_sources(author,subject,ref):
    """The model directs retrieval. Excerpts and source fingerprints stay in its working evidence."""
    from urllib.parse import urlsplit
    usable=[{'index':i,'title':s['title'],'url':s['url']} for i,s in enumerate(ref['sources'])
            if urlsplit(s.get('url','')).scheme in ('https','http')]
    if not usable:return {},None
    directions=('Choose two to four specific searches within these real reference documents to verify the geometry and operation needed by the exhibit. '
                'Return {"lookups":[{"source":0,"term":"a short literal row label or term"}]}. Use the supplied source indexes. '
                'A table label, distinctive component name or short technical phrase works better than a sentence. Prefer primary documents.')
    def check(v):
        if not isinstance(v.get('lookups'),list) or not 1<=len(v['lookups'])<=4:raise ValueError('Provide 1–4 lookups')
        for item in v['lookups']:
            if item.get('source') not in {u['index'] for u in usable} or not isinstance(item.get('term'),str) or not item['term'].strip():
                raise ValueError('Use a supplied public source index and a short search term')
    result,key=ask(author,'read-source-tables',directions,{'subject':subject,'sources':usable,'observations':ref.get('facts')},700,check=check)
    saved=author.work/'geometry-author'/key/'retrieved.json'
    cached=json.loads(saved.read_text()) if saved.is_file() else []
    if cached and all('matches' in row for row in cached):return cached,key
    rows=[]
    for spec in result['lookups']:
        url=ref['sources'][spec['source']]['url']
        try:
            proc=subprocess.run([os.sys.executable,str(HERE/'reference_evidence.py'),'find',url,spec['term']],
                                capture_output=True,text=True,timeout=75)
            if proc.returncode:raise ValueError(proc.stderr.splitlines()[-1][:250])
            data=json.loads(proc.stdout)
            rows.append({**spec,'sha256':data['sha256'],'method':data.get('method','literal'),'matches':data['matches'][:3]})
        except (ValueError,OSError,subprocess.TimeoutExpired,IndexError) as error:
            rows.append({**spec,'unavailable':str(error)[:250]})
    store(saved,rows)
    return rows,key
