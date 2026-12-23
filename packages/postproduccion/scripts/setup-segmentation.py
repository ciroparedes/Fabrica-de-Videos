#!/usr/bin/env python3
"""Explicit one-time local SAM2 provisioning. This is the only segmentation script that downloads."""
from pathlib import Path
import hashlib,json,os,shutil,subprocess,sys,urllib.request

CODE_ROOT=Path(__file__).resolve().parents[1]
ROOT=Path(__file__).resolve().parents[3]
ENV=ROOT/'.runtime/segmentation'
MODEL_DIR=ROOT/'models/segmentation'
COMMIT='2b90b9f5ceec907a1c18123530e92e794ad901a4'
SOURCE=f'https://github.com/facebookresearch/sam2/archive/{COMMIT}.zip'
CHECKPOINT='https://dl.fbaipublicfiles.com/segment_anything_2/092824/sam2.1_hiera_tiny.pt'
CHECKPOINT_SHA256='7402e0d864fa82708a20fbd15bc84245c2f26dff0eb43a4b5b93452deb34be69'
BASE=Path(os.environ.get('STUDIO_BASE_PYTHON') or sys.executable)
LOCK=CODE_ROOT/'locks/segmentation.requirements.txt'

def run(args):
    subprocess.run([str(x) for x in args],cwd=ROOT,check=True,env=dict(os.environ,SAM2_BUILD_CUDA='0',PIP_DISABLE_PIP_VERSION_CHECK='1',PYTHONDONTWRITEBYTECODE='1'))

def checksum(path):
    result=hashlib.sha256()
    with path.open('rb') as source:
        for data in iter(lambda:source.read(1024*1024),b''):result.update(data)
    return result.hexdigest()

def main():
    if not BASE.is_file():raise SystemExit('The configured base Python is unavailable.')
    version=subprocess.check_output([str(BASE),'-c','import sys;print(f"{sys.version_info.major}.{sys.version_info.minor}")'],text=True).strip()
    if version!='3.12':raise SystemExit('The pinned setup requires Python 3.12.')
    if not (ENV/'bin/python').exists():
        ENV.parent.mkdir(parents=True,exist_ok=True);run([BASE,'-m','venv',ENV])
    python=ENV/'bin/python'
    actual=subprocess.check_output([str(python),'-c','import sys;print(f"{sys.version_info.major}.{sys.version_info.minor}")'],text=True).strip()
    if actual!='3.12':raise SystemExit('Existing segmentation environment is not Python 3.12; recreate it explicitly.')
    # SAM's build imports Torch. Bootstrap build dependencies from the SAME lock.
    bootstrap=[line.strip() for line in LOCK.read_text().splitlines() if line.split('==')[0].lower() in {'setuptools','wheel','torch','torchvision','numpy','pillow'}]
    run([python,'-m','pip','install','--no-cache-dir',*bootstrap])
    run([python,'-m','pip','install','--no-cache-dir','--no-build-isolation','-r',LOCK])
    run([python,'-m','pip','check'])
    MODEL_DIR.mkdir(parents=True,exist_ok=True)
    target=MODEL_DIR/'sam2.1_hiera_tiny.pt';manifest_path=MODEL_DIR/'manifest.json'
    if not target.exists() or checksum(target)!=CHECKPOINT_SHA256:
        partial=target.with_suffix('.part')
        print('Downloading the official SAM 2.1 Tiny checkpoint…',flush=True)
        try:
            with urllib.request.urlopen(CHECKPOINT,timeout=60) as source,partial.open('wb') as dest:
                shutil.copyfileobj(source,dest,length=1024*1024)
            if checksum(partial)!=CHECKPOINT_SHA256:raise RuntimeError('The checkpoint does not match the pinned revision.')
            partial.replace(target)
        finally:
            if partial.exists():partial.unlink()
    manifest={'backend':'sam2.1','model':'hiera_tiny','config':'configs/sam2.1/sam2.1_hiera_t.yaml','sourceCommit':COMMIT,'sourceArchive':SOURCE,'checkpointUrl':CHECKPOINT,'checkpointFile':target.name,'bytes':target.stat().st_size,'sha256':checksum(target),'license':'Apache-2.0','licenseFile':'library/licenses/SAM2-Apache-2.0.txt','cudaExtension':False}
    manifest_path.write_text(json.dumps(manifest,indent=2)+'\n')
    print(json.dumps({'status':'ready','environment':str(ENV.relative_to(ROOT)),'checkpointBytes':manifest['bytes'],'lock':str(LOCK.relative_to(ROOT))}),flush=True)

if __name__=='__main__':main()
