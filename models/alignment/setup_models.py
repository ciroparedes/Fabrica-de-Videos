"""Explicit one-time preparation. This is the only alignment command with network access."""
import hashlib
import importlib.metadata
import json
import os
from pathlib import Path

ROOT = Path(__file__).resolve().parent
os.environ.setdefault("HF_HUB_DISABLE_TELEMETRY", "1")
os.environ.setdefault("HF_HUB_DISABLE_XET", "1")


def main():
    from huggingface_hub import HfApi, snapshot_download
    import nltk
    api = HfApi()
    specs = {
        "asr": ("Systran/faster-whisper-medium", ["config.json", "model.bin", "tokenizer.json", "vocabulary.json", "vocabulary.txt", "preprocessor_config.json"]),
        "alignment": ("jonatasgrosman/wav2vec2-large-xlsr-53-spanish", ["config.json", "model.safetensors", "pytorch_model.bin", "preprocessor_config.json", "tokenizer_config.json", "special_tokens_map.json", "vocab.json"]),
    }
    manifest = {"schemaVersion": 1, "python": "3.11", "whisperx": importlib.metadata.version("whisperx"), "device": "cpu", "computeType": "int8", "models": {}}
    for role, (repo, files) in specs.items():
        previous = ROOT / 'models-manifest.json'
        prior = json.loads(previous.read_text()) if previous.exists() else {}
        revision = prior.get('models', {}).get(role, {}).get('revision') or api.model_info(repo).sha
        directory = ROOT / "models" / role
        print(f"Preparando {role}: {repo} @ {revision}", flush=True)
        snapshot_download(repo_id=repo, revision=revision, allow_patterns=files, local_dir=directory, max_workers=4)
        manifest["models"][role] = {"repository": repo, "revision": revision, "directory": str(directory.relative_to(ROOT)), "files": {}}
        for file in sorted(directory.iterdir()):
            if file.is_file():
                digest = hashlib.sha256()
                with file.open('rb') as stream:
                    for block in iter(lambda: stream.read(1024 * 1024), b''): digest.update(block)
                manifest["models"][role]["files"][file.name] = {"sha256": digest.hexdigest(), "bytes": file.stat().st_size}
    nltk.download('punkt_tab', download_dir=ROOT / 'nltk_data', quiet=True, raise_on_error=True)
    (ROOT / 'models-manifest.json').write_text(json.dumps(manifest, indent=2) + '\n')
    print('Modelos locales preparados. Los trabajos posteriores funcionan sin red.', flush=True)


if __name__ == '__main__': main()
