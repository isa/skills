"""Produce and cache interchange files for one authoritative Asset3D scene."""
from contextlib import contextmanager
from pathlib import Path
import hashlib
import os
import shutil
import struct
import subprocess
import sys
import tempfile
import zipfile
from fbx_paths import make_portable

SCRIPTS=Path(__file__).resolve().parent
ASSETS=SCRIPTS.parent/'assets'
FORMATS=('glb','fbx','blend')

@contextmanager
def file_lock(path):
    path.parent.mkdir(parents=True,exist_ok=True)
    with path.open('a+b') as handle:
        if os.name=='nt':
            import msvcrt,time
            if not handle.tell():handle.write(b'0');handle.flush()
            handle.seek(0)
            while True:
                try:msvcrt.locking(handle.fileno(),msvcrt.LK_NBLCK,1);break
                except OSError:time.sleep(.2)
        else:
            import fcntl
            fcntl.flock(handle,fcntl.LOCK_EX)
        try:yield
        finally:
            if os.name=='nt':handle.seek(0);msvcrt.locking(handle.fileno(),msvcrt.LK_UNLCK,1)
            else:fcntl.flock(handle,fcntl.LOCK_UN)

def blender_program():
    if os.environ.get('ASSET3D_BLENDER'):
        choices=[os.environ['ASSET3D_BLENDER']]
    else:
        choices=[shutil.which('blender'),'/Applications/Blender.app/Contents/MacOS/Blender',
                 Path.home()/'Applications/Blender.app/Contents/MacOS/Blender',
                 Path.home()/'Library/Application Support/asset3d/tools/Blender.app/Contents/MacOS/Blender']
        if os.name=='nt':
            choices+=sorted((Path(os.environ.get('ProgramFiles',r'C:\Program Files'))/'Blender Foundation').glob('Blender */blender.exe'),reverse=True)
    for candidate in choices:
        if candidate and Path(candidate).is_file():return str(Path(candidate).resolve())
    raise ValueError('The default model pack requires Blender 4.5 LTS or later. Install Blender or set ASSET3D_BLENDER to its executable.')

def run(command,timeout=600):
    try:result=subprocess.run(command,capture_output=True,text=True,timeout=timeout)
    except subprocess.TimeoutExpired as exc:raise ValueError('Export timed out in '+Path(command[0]).name) from exc
    if result.returncode:
        raise ValueError(f'{Path(command[0]).name} export failed. '+(result.stdout+'\n'+result.stderr).strip()[-2400:])
    return result.stdout

def exchange_files(source,cache):
    blender=blender_program()
    version=run([blender,'--version'],30).splitlines()[0]
    h=hashlib.sha256(source+version.encode())
    for folder,names in [(ASSETS,('vendor.js','geometry.js','motion.js','explosion.js','dials.js','finishes.js','export-vendor.js','export-scene.js')),
                         (SCRIPTS,('browser.mjs','write-glb.mjs','blender-export.py','sample-exchange.cjs','check-exchange.py','interchange.py','fbx_paths.py'))]:
        for name in names:h.update((folder/name).read_bytes())
    root=cache/'interchange';key=h.hexdigest()
    cachefile=root/(key+'.zip')
    with file_lock(root/(key+'.lock')):
        if cachefile.is_file():
            try:
                with zipfile.ZipFile(cachefile) as saved:return {ext:saved.read(ext) for ext in FORMATS}
            except (OSError,KeyError,zipfile.BadZipFile):pass
        with tempfile.TemporaryDirectory(prefix='build-',dir=root) as tmp:
            stage=Path(tmp);(stage/'model.scene').write_bytes(source)
            run(['node',str(SCRIPTS/'write-glb.mjs'),str(stage/'model.scene'),str(stage/'model.glb')])
            run([blender,'--background','--factory-startup','--disable-autoexec','--python-exit-code','1',
                 '--python',str(SCRIPTS/'blender-export.py'),'--',str(stage)],timeout=1200)
            make_portable(stage/'model.fbx')
            run(['node',str(SCRIPTS/'sample-exchange.cjs'),str(stage)])
            run([blender,'--background','--factory-startup','--disable-autoexec','--python-exit-code','1',
                 '--python',str(SCRIPTS/'check-exchange.py'),'--',str(stage)],timeout=1200)
            result={ext:(stage/('model.'+ext)).read_bytes() for ext in FORMATS}
            glb=result['glb']
            if glb[:4]!=b'glTF' or struct.unpack_from('<II',glb,4)!=(2,len(glb)) or not result['fbx'].startswith(b'Kaydara FBX Binary') or len(result['blend'])<100:
                raise ValueError('Interchange export produced an incomplete model.')
            archive=stage/'complete.zip'
            with zipfile.ZipFile(archive,'w') as saved:
                for ext,body in result.items():saved.writestr(ext,body)
            os.replace(archive,cachefile)
            return result
