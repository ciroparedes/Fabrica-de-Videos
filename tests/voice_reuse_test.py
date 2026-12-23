"""Offline integration of the immutable voice path, from workflow options to Studio."""

import asyncio
import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
import wave
from contextlib import redirect_stderr, redirect_stdout
from io import StringIO
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts/workflows'))
sys.path.insert(0, str(ROOT / 'packages/production'))
import produce_episode
import direction
import run_local
import media


class VoiceReuse(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.runtime = SimpleNamespace(projects=self.root)
        self.source = self.root / 'episodes/original'
        self.job = self.root / 'proj_test'
        self.studio = self.root / 'studio-data'
        for d in (self.source / 'data', self.source / 'source', self.job / '00-guion', self.job / 'work', self.studio):
            d.mkdir(parents=True)
        self.master = self.source / 'source/master.wav'
        with wave.open(str(self.master), 'wb') as wav:
            wav.setparams((1, 2, 24000, 0, 'NONE', ''))
            wav.writeframes(bytes(48000))
        digest = hashlib.sha256(self.master.read_bytes()).hexdigest()
        self.script = '¿Otra vez?\n'
        (self.source / 'data/script.txt').write_text(self.script)
        self.clock = {
            'source': {'sha256': digest, 'durationMs': 1000},
            'words': [{'id': 'w1', 'text': '¿Otra'}, {'id': 'w2', 'text': 'vez?'}],
            'segments': [{'firstWordId': 'w1', 'lastWordId': 'w2'}],
            'visual': {'shots': [{'startMs': 0, 'endMs': 1000}]},
            'alignment': {'verified': True, 'sourceSha256': digest},
        }
        for name in ('voice-clock', 'technical'):
            (self.source / f'data/{name}.json').write_text(json.dumps(self.clock))
        self.start = ['run', '--request-id', 'test', '--reuse-voice', 'original', '--style', 'dada']
        self.resume = ['resume', '--project', self.job.name]

    def parse(self, argv):
        return run_local.graph_args(run_local.parse_args(argv), self.runtime)

    def test_engine_default_and_existing_requests(self):
        self.assertEqual(self.parse(self.start)["engine"], "auto")
        for name in ("auto", "python", "video", "remotion"):
            request = self.parse(self.start + ["--engine", name])
            self.assertEqual(request["engine"], name)
            media.save(self.job / "work/workflow-request.json", request)
            self.assertEqual(self.parse(self.resume)["engine"], name)
        del request["engine"]
        media.save(self.job / "work/workflow-request.json", request)
        self.assertNotIn("engine", self.parse(self.resume))
        self.assertEqual(self.runtime.engine, "legacy")
        with redirect_stderr(StringIO()), self.assertRaises(SystemExit):
            self.parse(self.resume + ["--engine", "python"])

    def test_local_presenter_is_explicit_sealed_and_resumable(self):
        import presenter
        self.assertNotIn("localPresenter", self.parse(self.start))
        for args in (["run", "--topic", "Mi idea"], self.start + ["--no-presenter"],
                     self.start + ["--flow-account", "cuenta"], self.resume):
            with redirect_stderr(StringIO()), self.assertRaises(SystemExit):
                self.parse(args + ["--reuse-presenter"])
        source = self.source / "assets/ciro.mp4"
        source.parent.mkdir()
        source.write_bytes(b"local")
        plan = dict(version=1, durationMs=1000, voiceSha256=self.clock["source"]["sha256"],
                    clockSha256=media.checksum(self.clock["words"]), montageSha256=media.digest(source),
                    performance={"status": "viewed"},
                    appearances=[dict(id="a", mode="full", status="ready"),
                                 dict(id="b", mode="bust", status="substituted")])
        media.save(self.source / "data/presenter.json", plan)
        request = self.parse(self.start + ["--reuse-presenter"])
        key = request["localPresenter"]
        ep = self.source.parent / "new"
        (ep / "assets").mkdir(parents=True)
        media.save(ep / "data/voice-clock.json", self.clock)
        with self.assertRaises(ValueError):
            presenter.import_track(ep, "original", "changed")
        result = presenter.import_track(ep, "original", key)
        self.assertNotIn("performance", result)
        self.assertTrue(presenter.complete(ep, result, allow_partial=True))
        source.write_bytes(b"changed")
        with self.assertRaises(run_local.WorkflowError):
            self.parse(self.start + ["--reuse-presenter"])
        result["performance"] = {"status": "viewed", "viewed": ["a"], "unread": []}
        media.save(ep / "data/presenter.json", result)
        self.assertEqual(presenter.import_track(ep, "original", key), result)
        (ep / "assets/ciro.mp4").write_bytes(b"changed")
        with self.assertRaises(ValueError):
            presenter.import_track(ep, "original", key)

    def studio_commands(self, request):
        (self.job / 'work/workflow-request.json').write_text(json.dumps(request))
        produce_episode.freeze_manual_script(self.job / '00-guion', request['scriptFile'])
        (self.studio / 'projects.json').write_text(json.dumps([{'id': self.job.name, 'name': 'Voz'}]))
        env = dict(os.environ, NODE_TEST_CONTEXT='test', FABRICA_PROJECTS_ROOT=str(self.root),
                   FABRICA_LIBRARY_ROOT=str(self.root / 'library'), VOZ_CIRO_DATA_DIR=str(self.studio),
                   VOZ_CIRO_DISABLE_DOTENV='1', FABRICA_WORKFLOW_WORKER='0',
                   FABRICA_WORKFLOW_REUSE_VOICE='original',
                   FABRICA_WORKFLOW_VOICE_HASHES=json.dumps(request['voiceHashes']))
        cmd = ['node', 'scripts/fabrica.mjs', 'voice', 'prepare', '--project', self.job.name]

        def invoke(*args):
            return subprocess.run(args, cwd=ROOT, env=env, text=True, capture_output=True, timeout=20)

        return invoke, cmd

    def test_cli_result_keeps_complete_last_object_across_logs(self):
        response = '{"error":{"code":"SIN_VOZ"}}'
        self.assertEqual(produce_episode.cli_result('log {pending} {"prev":1}\n' + response + '\nfin'),
                         json.loads(response))
        self.assertEqual(produce_episode.cli_result('mensaje sin JSON'), {})

    def test_creative_script_imports_without_sync_or_seal_but_cannot_pass_publication(self):
        request = dict(self.parse(self.start), projectId=self.job.name)
        self.assertEqual(request['delivery'], 'creative')
        invoke, _ = self.studio_commands(request)
        folder = self.job / '00-guion'

        async def offline(*args, **kwargs):
            op = args[2:4]
            self.assertIn(op, [('status', '--project'), ('research', 'save'), ('voice', 'prepare')])
            result = invoke(*args)
            async def communicate():
                return result.stdout.encode(), result.stderr.encode()
            return SimpleNamespace(returncode=result.returncode, communicate=communicate), None

        runtime = SimpleNamespace(projects=self.root, reuse_media=False, bind=lambda *_: None,
                                  phase=lambda _: None, log=lambda _: None, complete=lambda: None)
        with (patch.object(produce_episode, 'spawn_process', offline),
              patch('director.produce', return_value={'status': 'ready'}) as montage,
              redirect_stdout(StringIO())):
            asyncio.run(produce_episode.run(runtime, request))
            montage.assert_awaited_once()
            self.assertIsNone(runtime.framing_version)
            original = runtime.episode_dir
            asyncio.run(produce_episode.run(runtime, dict(request, revisionFeedback='Ajusta la luz')))
            self.assertIsNone(runtime.framing_version)
            self.assertEqual(original, runtime.episode_dir)
        self.assertEqual((original / 'source/master.wav').read_bytes(), self.master.read_bytes())
        self.assertEqual(json.loads((folder / 'brief.json').read_text())['evidence'], [])
        self.assertFalse((folder / 'research.md').exists() or (folder / 'audit-seal.json').exists())
        draft = folder / 'script-draft.md'
        self.assertEqual(draft.read_bytes(), self.script.encode())
        cmd = ['node', 'scripts/fabrica.mjs', 'research', 'promote', '--project', self.job.name]
        draft.write_text(self.script.rstrip())
        self.assertIn('CREATIVE_DRAFT_CHANGED', invoke(*cmd).stderr)
        draft.write_text(self.script)
        saved = self.job / 'work/workflow-request.json'
        saved.write_text(json.dumps(dict(request, delivery='publication')))
        self.assertIn('STAGE_AUDIT_REQUIRED', invoke(*cmd).stderr)
        saved.write_text(json.dumps(request))
        promoted = invoke(*cmd)
        self.assertEqual(promoted.returncode, 0, promoted.stderr)
        self.assertFalse((folder / 'audit-seal.json').exists())

    def test_single_request_to_final_mp4_and_studio_without_a_human_step(self):
        self._creative_run(from_topic=False)

    def test_single_topic_keeps_the_same_director_from_script_to_final_mp4(self):
        with patch.dict(os.environ, FABRICA_CREATIVE_REHEARSAL="1"):
            self._creative_run(from_topic=True)

    def test_one_authorship_when_interrupted_before_research_save(self):
        self._resume_authorship(interrupt_save=True)

    def test_one_authorship_when_interrupted_before_voice(self):
        self._resume_authorship(interrupt_save=False)

    def _resume_authorship(self, *, interrupt_save):
        """Use a fresh runtime to resume before the CLI save or at the voice provider."""
        opening = 'Se acabó el pan a las nueve. ¿Cuánto más habríamos vendido?'
        answer = 'La caja solo registra los trescientos que vendimos, no los pedidos que faltó atender.'
        # The quoted resolution may precede a closing line unrelated to the learning objective.
        script = opening + ' ' + answer + ' Mañana prendemos el horno más temprano.'
        promise = 'Explicar por qué las ventas registradas no bastan para medir la demanda.'
        source = dict(url='https://example.org/caja', fragment='La caja registró trescientos panes vendidos.')
        beat = dict(id='caja', after=opening, purpose='Ver la caja', durationMs=1270, sound='silence')
        marks = [
            dict(id=key, after=anchor, purpose=purpose, durationMs=0, sound='voice')
            for key, anchor, purpose in (
                ('bridge', opening, 'El estante vacío deja a la vista la cola de clientes.'),
                ('cause', opening, 'La caja cuenta cada venta.'),
                ('effect', answer, 'Los clientes que se van sin pan no aparecen en el total.'),
            )
        ]
        turns, attempts, voice = [], [], []
        spawn = produce_episode.spawn_process
        profile = self.root / 'library/editorial/style-profile.md'
        profile.parent.mkdir(parents=True, exist_ok=True)
        original = 'Conversación espontánea, cercana y directa con el público.'
        profile.write_text(original)

        async def direct(runtime, prompt, schema, role, agent, model, session, **kwargs):
            self.assertEqual((agent, model), ('fabrica_director', 'creative'))
            self.assertFalse(kwargs.get('text_only'))
            self.assertIsNone(session)
            turns.append((role, session))
            self.assertEqual(schema, produce_episode.DONE_SCHEMA)
            self.assertTrue(kwargs['allow_network'] and kwargs['retain_session'] and kwargs['research_media'])
            self.assertEqual(prompt.count(original), 1)
            self.assertIn('narrativeMode', prompt)
            tmp = self.root / runtime.project_id / 'work/guion'
            (tmp / 'script.txt').write_text(script + '\n')
            media.save(tmp / 'brief.json', dict(
                singlePromise=promise, narrativeBasis=dict(opening=opening, payoff=answer),
                narrativeMode='explanation', openingVisual='Se vende el último pan y sigue la cola.',
                evidence=[dict(scriptQuote=answer, source=source)], storyBeats=[beat, *marks],
            ))
            return dict(ok=True, summary='Listo'), 'director'

        async def interrupt(*args, **kwargs):
            if args[2:4] == ('research', 'save'):
                attempts.append(Path(args[args.index('--script') + 1]).read_text())
                if interrupt_save and len(attempts) == 1:
                    raise asyncio.CancelledError()
            if args[2:4] == ('voice', 'prepare'):
                voice.append(Path(args[args.index('--text-file') + 1]).read_text())
                raise asyncio.CancelledError()
            return await spawn(*args, **kwargs)

        def run_until_interruption(*args):
            runtime = run_local.Runtime(ROOT, 'codex', 'test', None, False)
            runtime.creative_delivery = True
            request = run_local.graph_args(run_local.parse_args(args), runtime)
            with self.assertRaises(asyncio.CancelledError):
                asyncio.run(produce_episode.run(runtime, request))
            self.assertEqual(runtime.narrative_version, 2)
            self.assertEqual(runtime.rehearsal, bool(voice))
            return self.root / runtime.project_id

        with (patch.dict(os.environ, NODE_TEST_CONTEXT='test', FABRICA_PROJECTS_ROOT=str(self.root),
                         FABRICA_LIBRARY_ROOT=str(self.root / 'library'), VOZ_CIRO_DATA_DIR=str(self.studio),
                         VOZ_CIRO_DISABLE_DOTENV='1', FABRICA_WORKFLOW_WORKER='0', FABRICA_CREATIVE_REHEARSAL=''),
              patch.object(produce_episode, 'spawn_process', interrupt),
              patch.object(run_local.Runtime, 'run_worker', direct), redirect_stderr(StringIO())):
            project = run_until_interruption('run', '--request-id', 'direct', '--topic', '¿Qué pasa si se agota el pan?',
                                             '--style', 'free', '--no-presenter')
            self.assertIs(media.read(project / 'work/direction-profile.json')['narrative'], True)
            self.assertEqual((project / '00-guion/meta.json').exists(), not interrupt_save)
            profile.write_text('Tratamiento formal y lenguaje especializado.')
            self.assertEqual(run_until_interruption('resume', '--project', project.name), project)
            self.assertEqual((project / 'work/voice-profile.md').read_text(), original)
        self.assertEqual(turns, [('Dirección audiovisual', None)])
        self.assertEqual(attempts, [script + '\n'] * (2 if interrupt_save else 1))
        self.assertEqual(voice, [script + '\n'] * (1 if interrupt_save else 2))
        brief = media.read(project / '00-guion/brief.json')
        self.assertEqual(brief['singlePromise'], promise)
        fact, = brief['evidence']
        self.assertEqual(fact['scriptQuote'], answer)
        self.assertEqual(fact['source']['url'], source['url'])
        self.assertEqual(fact['source']['fragment'], source['fragment'])
        self.assertEqual(brief['narrativeMode'], 'explanation')
        self.assertEqual(brief['storyBeats'], [
            dict(item, afterWord=len(opening.split()) + (len(answer.split()) if item['id'] == 'effect' else 0))
            for item in [beat, *marks]
        ])
        digest = hashlib.sha256((script + '\0' + promise).encode()).hexdigest()
        self.assertEqual(brief['narrativeBasis'], dict(opening=opening, payoff=answer, sha256=digest))
        meta = media.read(project / '00-guion/meta.json')
        self.assertEqual(meta['creativeAuthorId'], 'director')
        events = [json.loads(line) for line in (project / 'work/workflow-events.jsonl').read_text().splitlines()]
        self.assertEqual(sum(event['event'] == 'creative_draft' for event in events), 1)
        self.assertFalse(any(event['event'] == 'metadata_repair' for event in events))
        writing, = [event for event in events if event['event'] == 'narrative_writing']
        self.assertEqual((writing['mode'], writing['changes']), ('direct', 0))
        self.assertEqual(writing['scriptSha256'], meta['creativeScriptSha256'])
        for private in (opening, answer, promise, source['url']):
            self.assertNotIn(private, json.dumps(writing, ensure_ascii=False))

    def test_user_purpose_precedes_reference_suggestions_across_both_deliveries(self):
        reference = produce_episode.reference_dossier(dict(
            url="https://example.org/video", dedup={"recommendation": "Cambia de tema"},
            analysis=dict(videoTitleSummary="Sesión municipal", keyClaimsAndData=["Dos sesiones"],
                          suggestedPillar="tecnología", suggestedSpanishAngle="Haz una fábula"),
        ))
        self.assertEqual(reference["analysis"], {"videoTitleSummary":"Sesión municipal", "keyClaimsAndData":["Dos sesiones"]})
        file = self.job / "00-guion/creator-brief-0.md"
        material = "Material de consulta sobre otro enfoque."
        for source in [dict(mode="radar"), dict(inputFile="material.txt"), dict(videoId="123"), {}]:
            instructions = {}
            for topic in ["Informa sobre el pleno municipal.", "Compara dos sintetizadores para músicos.",
                          "Cuéntame un misterio sin resolver.", "Resume lo confirmado sobre el estreno."]:
                file.write_text(material if source else topic)
                for creative in (True, False):
                    request = dict(source, topic=topic, presenter=creative)
                    prompt = produce_episode.authoring_instructions(file, request, creative=creative)
                    self.assertEqual(prompt.count(topic), 1)
                    # Changing genre must not select a different template or add instructions.
                    common = prompt.replace(topic, "")
                    self.assertEqual(common, instructions.setdefault(creative, common))
                    if source:
                        self.assertLess(prompt.index(topic), prompt.index(material))
                    self.assertEqual(prompt.count(direction.NARRATIVE_GUIDE.read_text().strip()), 1)
                    for field in ("singlePromise", "narrativeBasis", "opening", "payoff"):
                        self.assertRegex(prompt, rf"\b{field}\b")
                    self.assertEqual("research.md" in prompt, not creative)
                    self.assertEqual("Incluye a Ciro" in prompt, creative)
                    self.assertNotIn("Ciro abre y cierra", prompt)
                    self.assertIn("Dirección artística del estudio", prompt)
                    self.assertNotRegex(prompt, r"resuelva la historia|elige.*protagonistas|pillar|IA práctica")

    def test_default_presenter_uses_the_same_director_and_delivers_on_flow_failure(self):
        with patch.dict(os.environ, FABRICA_FLOW_RUNTIME_DIR=str(self.root / 'flow'), FABRICA_WORKFLOW_WORKER='0',
                        FABRICA_FLOW_EMAIL='studio@example.org', FABRICA_WORKFLOW_REUSE_MEDIA='0'):
            cli = ['node', 'scripts/fabrica.mjs', 'flow']
            added = subprocess.check_output([*cli, 'add-account', '--email', 'qa@example.org'], cwd=ROOT)
            self._creative_run(from_topic=True, presenter=True, account=json.loads(added)['accountId'])
            self.assertEqual(json.loads(subprocess.check_output([*cli, 'account'], cwd=ROOT))['expectedEmail'],
                             'studio@example.org')

    def test_literal_reused_voice_can_add_ciro_without_regenerating_the_voice(self):
        self._creative_run(from_topic=False, presenter=True, available=True)

    def test_director_can_read_the_real_take_before_ending_the_parallel_turn(self):
        self._creative_run(from_topic=True, presenter=True, available=True, early=True)

    def _creative_run(self, *, from_topic, presenter=False, available=False, early=False, account=None):
        """Use the real launcher, Studio, clock, mixer, encoder and status with an offline director."""
        media.run('ffmpeg', '-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=f=440:d=1:r=24000', self.master)
        digest = media.digest(self.master)
        self.clock['source']['sha256'] = self.clock['alignment']['sourceSha256'] = digest
        for index, word in enumerate(self.clock['words']):
            word.update(startMs=500 * index, endMs=500 * (index + 1))
        for name in ('voice-clock', 'technical'):
            media.save(self.source / f'data/{name}.json', self.clock)
        calls = []
        flow_started = visuals_started = None
        spawn = produce_episode.spawn_process

        async def offline_voice(*args, **kwargs):
            self.assertEqual(kwargs.get('env', {}).get('FABRICA_FLOW_ACCOUNT_ID'), account if args[2] == 'flow' else None)
            if args[2] == 'flow' and args[3] != 'partition':
                self.assertTrue(presenter)
                self.assertEqual(args[3], 'run')
                self.assertIn('--visual-fallback', args)
                if flow_started.is_set():
                    self.assertIn('--retry-presenter', args)
                    self.assertTrue(available)
                    flow_started.clear()
                self.assertFalse(flow_started.is_set())
                flow_started.set()
                await asyncio.wait_for(visuals_started.wait(), timeout=4)
                # Replace the external provider before Chrome, credentials or network access.
                if available:
                    media.run('ffmpeg', '-v', 'error', '-f', 'lavfi', '-i', 'color=red:s=360x640:d=1:r=24',
                              '-preset', 'ultrafast', self.studio / 'test-track.mp4')
                    return await spawn('node', '-e', 'console.log(JSON.stringify({ok:true,flowOutcome:"complete",'
                                       'montage:{fileName:"test-track.mp4",scenes:[{scene:1,takeId:"offline"}]}}))', **kwargs)
                return await spawn('node', '-e', 'console.log(JSON.stringify({ok:true,flowOutcome:"unavailable",'
                                   'flowAccount:{id:process.env.FABRICA_FLOW_ACCOUNT_ID},'
                                   'flowBlocker:{code:"FLOW_PROFILE_IN_USE"}}))', **kwargs)
            if args[2:4] == ('voice', 'prepare') and from_topic:
                # Substitute a known local recording at the provider boundary.
                hashes = run_local.voice_snapshot(self.root, 'original')[2]
                kwargs['env'] = dict(os.environ, FABRICA_WORKFLOW_REUSE_VOICE='original',
                                     FABRICA_WORKFLOW_VOICE_HASHES=json.dumps(hashes))
            return await spawn(*args, **kwargs)

        async def doctor(*, audit):
            self.assertFalse(audit)
            return dict.fromkeys(('available', 'authenticated', 'vision', 'audio', 'video'), True)

        cover_title = 'El color escondido'

        async def direct(runtime, prompt, *args, **kwargs):
            if args[1] == 'Conceptos de portada':
                self.assertEqual(args[2:4], ('fabrica_director', 'pro'))
                if (runtime.episode_dir / 'work/portadas/actual.json').is_file():
                    self.assertIn(cover_title, prompt)
                plan = dict(proposito='Explorar el color', productoLanzado='', titular=cover_title,
                            escena='Ciro abre una grieta luminosa en un muro azul.', marca=0, recursos=[])
                return run_local.validate(plan, args[0]), 'cover'
            if args[1] == 'Lectura de miniatura':
                self.assertEqual(args[2:4], ('fabrica_director', 'pro'))
                self.assertNotIn(cover_title, prompt)
                self.assertGreaterEqual(len(kwargs['images']), 3)
                reading = dict(titular=cover_title, accion='Abre el muro', legible=True, focoClaro=True,
                               aportaInformacion=True, anunciaLanzamiento=False, temaReconocible=True,
                               referenciasFieles=True, estiloCoherente=True, acabadoCuidado=True,
                               impactoVisual=True, textoEsencial=True, correccion='')
                return run_local.validate(reading, args[0]), 'thumb'
            calls.append(args[2])
            self.assertEqual(args[2], 'fabrica_director')
            self.assertFalse(kwargs.get('text_only'))
            if args[0] == produce_episode.DONE_SCHEMA:
                modules = direction.fingerprint(prompt)['modules']
                self.assertEqual(modules[:2], ['encargo', 'narrativa'])
                self.assertEqual(modules.count('narrativa'), 1)
                self.assertEqual(prompt.count(direction.NARRATIVE_GUIDE.read_text().strip()), 1)
                self.assertEqual(modules.count('investigacion'), 1)
                self.assertIs(kwargs['research_media'], True)
                self.assertNotIn('Duración orientativa', prompt)
                self.assertNotIn('Referencias de voz', prompt)
                self.assertIn('openingVisual', prompt)
                self.assertNotIn('<!-- astra-1/encuadre -->', prompt)
                self.assertTrue(from_topic)
                self.assertIsNone(args[4])
                self.assertIn('Modo creativo', prompt)
                self.assertIn('Repetición', prompt)
                self.assertIn('identidad audiovisual original', prompt)
                self.assertNotIn('research.md', prompt)
                self.assertNotIn('pillar', prompt)
                self.assertNotIn('targetMinutes', prompt)
                tmp = self.root / runtime.project_id / 'work/guion'
                (tmp / 'script.txt').write_text(self.script)
                brief = dict(singlePromise='Otra vez', narrativeMode='other', narrativeBasis=dict(
                    opening=self.script.strip(), payoff=self.script.strip()))
                if early:
                    brief['openingVisual'] = 'El primer cambio de color se ve al comenzar.'
                media.save(tmp / 'brief.json', brief)
                return dict(ok=True, summary='Listo'), 'director'
            self.assertNotIn('narrativa', direction.fingerprint(prompt)['modules'])
            if 'appearances' in args[0]['properties']:
                self.assertNotIn('<!-- astra-1/encuadre -->', prompt)
                self.assertTrue(presenter)
                self.assertEqual(args[4], 'director' if from_topic else None)
                self.assertEqual(args[1], 'Dirección audiovisual')
                self.assertTrue(kwargs['allow_network'] and kwargs['retain_session'])
                self.assertIsNotNone(kwargs['videos'])
                return dict(appearances=[]), 'director'
            if any(k.startswith("Pasaje_") for k in kwargs.get("videos", {})):
                self.assertEqual(args[1:], ("Dirección audiovisual", "fabrica_director", "creative", "director"))
                self.assertTrue(kwargs["retain_session"] and kwargs["allow_network"] and kwargs["creative_authoring"])
                (label, path), = kwargs["videos"].items()
                self.assertEqual(set(label.split("_")), {"Pasaje", "inicio", "accion", "cierre"})
                self.assertNotIn(direction.kernel(), prompt)
                return dict(summary="Observado", complexPhysics=False, videoReads=[
                    dict(video=label, sha256=media.digest(path), start=0, end=1, fps=10, frames=10, audio=True)
                ]), "director"
            self.assertEqual(args[4], 'director' if from_topic or presenter else None)
            def viewed(path, label=None):
                sha = media.digest(path)
                return dict(summary='Listo', complexPhysics=False, videoReads=[
                    dict(video=label or 'work:' + sha[:16], sha256=sha, start=0, end=1,
                         fps=6, frames=6, audio=True, hasAudio=True)
                ]), 'director'

            if kwargs.get('video_mode') == 'coverage':
                self.assertTrue(available and not early)
                (label, path), = kwargs['videos'].items()
                self.assertEqual(label, 'Actuacion_ciro-1')
                return viewed(path, label)
            if 'Faltan estas tomas de Ciro' in prompt:
                self.assertTrue(presenter and not available)
                self.assertEqual(kwargs['videos'], {})
                self.assertIn('ciro-1 0–1000 ms', prompt)
                self.assertIn('Mantén al mismo sujeto en acción', prompt)
                return dict(summary='Continúa la acción original', complexPhysics=False), 'director'
            self.assertIn('Modo creativo', prompt)
            self.assertEqual(prompt.count('<!-- astra-1/encuadre -->'), 1)
            self.assertEqual(prompt.count('<!-- astra-1/apertura -->'), int(early))
            self.assertEqual('El primer cambio de color' in prompt, early)
            self.assertNotIn('FABRICA_WORKFLOW_VOICE_REVIEW', os.environ)
            ep = runtime.episode_dir
            if presenter:
                visuals_started.set()
                await asyncio.wait_for(flow_started.wait(), timeout=4)
                self.assertIn('data/presenter.json', prompt)
                self.assertEqual(media.read(ep / 'data/presenter.json')['appearances'][0]['scenes'], [1])
            media.run('ffmpeg', '-v', 'error', '-f', 'lavfi', '-i', 'color=blue:s=1080x1920:d=1:r=30',
                      '-preset', 'ultrafast', ep / 'assets/movie.mp4')
            media.save(ep / 'data/style.json', dict(name='Prueba', musicAllowed=False))
            media.save(ep / 'data/editorial.json', dict(version=2, video='assets/movie.mp4',
                 copy='Prueba de color #Arte', coverPrompt='Color y movimiento'))
            if early:
                async def wait_for_take():
                    while not (paths := list((ep / 'work').glob('acting-*/Actuacion_*.mp4'))):
                        await asyncio.sleep(.02)
                    return paths
                paths = await asyncio.wait_for(wait_for_take(), timeout=8)
                self.assertIn(str(paths[0].parent), prompt)
                self.assertFalse((ep / 'assets/ciro.mp4').exists())
                return viewed(paths[0])
            return dict(summary='Listo', complexPhysics=False), 'director'

        async def close():
            pass

        def execute(args, *, interrupted=False):
            async def invoke():
                nonlocal flow_started, visuals_started
                if flow_started is None:
                    flow_started, visuals_started = asyncio.Event(), asyncio.Event()
                return await run_local.execute(run_local.parse_args(args), ROOT)
            with redirect_stdout(StringIO()) as out, redirect_stderr(StringIO()) as err:
                code = asyncio.run(invoke())
            if interrupted:
                self.assertEqual(code, 130, err.getvalue())
                return
            self.assertEqual(code, 0, err.getvalue())
            return json.loads(out.getvalue())

        identity = self.root / 'library/editorial/ciro-identity/test.png'
        identity.parent.mkdir(parents=True, exist_ok=True)
        media.run('ffmpeg', '-v', 'error', '-f', 'lavfi', '-i', 'color=green:s=120x160', '-frames:v', 1, identity)

        async def image(runtime, prompt, schema, role, references, *, aspect_ratio):
            self.assertEqual(aspect_ratio, '3:4')
            self.assertEqual(role, 'portada-tiktok')
            self.assertIn(cover_title, prompt)
            if not available:
                self.assertEqual(references, [identity])
            return dict(imagePath=str(identity))

        adapter = SimpleNamespace(doctor=doctor, close=close, release_session=lambda _: close())
        with (patch.dict(os.environ, NODE_TEST_CONTEXT='test', FABRICA_PROJECTS_ROOT=str(self.root),
                         FABRICA_LIBRARY_ROOT=str(self.root / 'library'), VOZ_CIRO_DATA_DIR=str(self.studio),
                         VOZ_CIRO_DISABLE_DOTENV='1', FABRICA_WORKFLOW_WORKER='0', FABRICA_WORKFLOW_VOICE_REVIEW='codex'),
              patch.dict(run_local.RUNNERS, codex=lambda _: adapter),
              patch.object(produce_episode, 'spawn_process', offline_voice),
              patch.object(run_local.Runtime, 'generate_image', image),
              patch.object(run_local.Runtime, 'run_worker', direct)):
            start = ['run', '--request-id', 'idea', '--topic', 'Repetición', '--style'] if from_topic else self.start[:-1]
            result = execute(start + ['free', '--runner', 'codex'] + ([] if presenter else ['--no-presenter'])
                             + (['--flow-account', account] if account else []))
            job = result['projectId']
            pin = media.read(self.root / job / 'work/direction-profile.json')
            self.assertEqual(pin['framing'], 'contexto-1')
            if from_topic:
                self.assertIs(pin['narrative'], True)
            else:
                self.assertNotIn('narrative', pin)
            self.assertIs(pin.get('audiovisual', False), from_topic)
            self.assertIs(pin.get('naturalDuration', False), from_topic)
            ep = self.root / 'episodes' / result['episodeId']
            if from_topic:
                project = self.root / job
                draft = project / '00-guion'
                brief = media.read(draft / 'brief.json')
                self.assertEqual(brief['singlePromise'], 'Otra vez')
                self.assertEqual('openingVisual' in brief, early)
                self.assertEqual(brief, media.read(ep / 'data/brief.json'))
                self.assertNotIn('El primer cambio de color', (ep / 'data/script.txt').read_text())
                self.assertEqual((brief['presenter'], brief['evidence'], brief['targetMinutes']), (presenter, [], 2))
                self.assertFalse((draft / 'research.md').exists())
                events = (project / 'work/workflow-events.jsonl').read_text().splitlines()
                if account:
                    self.assertEqual([e['id'] for e in map(json.loads, events) if e['event'] == 'flow_account'], [account])
                stats, = [event for event in map(json.loads, events) if event['event'] == 'creative_draft']
                self.assertEqual(stats['briefBytes'], (draft / 'brief.json').stat().st_size)
                self.assertEqual(stats['scriptBytes'], len(self.script.encode()))
                self.assertEqual(stats['sourcesCount'], 0)
            final = ep / 'output/final.mp4'
            self.assertTrue(final.is_file())
            self.assertEqual({p.name for p in final.parent.iterdir()}, {'final.mp4', 'portada-tiktok.png', 'descripcion.txt'})
            self.assertEqual((final.parent / 'descripcion.txt').read_text(), 'Prueba de color #Arte')
            self.assertEqual(result['delivery']['file'], os.path.relpath(final, ROOT))
            self.assertEqual(result['delivery']['files'], {
                'video': result['delivery']['file'],
                'cover': os.path.relpath(final.parent / 'portada-tiktok.png', ROOT),
                'description': os.path.relpath(final.parent / 'descripcion.txt', ROOT),
            })
            self.assertEqual(media.digest(ep / 'source/master.wav'), digest)
            self.assertEqual(execute(['resume', '--project', job]), result)
            status = json.loads(media.run('node', 'scripts/fabrica.mjs', 'status', '--project', job))
            self.assertEqual(status['delivery'], 'creative')
            self.assertEqual(status['preview']['status'], 'ready')
            self.assertEqual(status['preview']['sha256'], result['delivery']['sha256'])
            if not presenter and not from_topic:
                original = final.stat().st_ino
                old = media.digest(final.parent / 'portada-tiktok.png')
                cover_title = '¿Qué color tiene el 0?'
                refreshed = execute(['resume', '--project', job, '--runner', 'codex', '--regenerate-cover',
                                     '--cover-title', cover_title])
                metrics = media.read(self.root / job / 'work/workflow-metrics.json')
                self.assertIn('Portada y descripción', metrics['stages'])
                self.assertNotIn('null', metrics['stages'])
                self.assertEqual(refreshed, result)
                self.assertEqual(execute(['resume', '--project', job]), result)
                selection = media.read(ep / 'work/portadas/actual.json')
                self.assertEqual(selection['titular'], cover_title)
                jobdir = selection['carpeta']
                self.assertEqual(media.digest(ep / 'work/portadas' / jobdir / 'anterior.png'), old)
                self.assertEqual(final.stat().st_ino, original)
                self._check_visual_revision(execute, job, ep, result['delivery'], identity)
            if pin.get("rehearsal"):
                self.assertEqual(result["delivery"]["rehearsal"]["status"], "verified")
                self.assertEqual(status["preview"]["rehearsal"], result["delivery"]["rehearsal"])
            turns = 1 + from_topic + presenter + (presenter and not early) + int(pin.get("rehearsal", False))
            self.assertEqual(calls, ['fabrica_director'] * turns)
            self.assertFalse(list((ep / 'work').glob('acting-*')))
            self.assertEqual(flow_started.is_set(), presenter)
            if available:
                self.assertFalse(result['delivery']['presenter']['missing'])
                self.assertEqual(result['delivery']['presenter']['performance'],
                                 dict(status='viewed', viewed=['ciro-1'], unread=[]))
                slot, = status['episodeOverview']['presenterAppearances']
                self.assertEqual((slot['role'], slot['status']), ('inset', 'ready'))
                self.assertEqual(media.digest(ep / 'assets/ciro.mp4'), media.digest(self.studio / 'test-track.mp4'))
            elif presenter:
                self.assertEqual(result['delivery']['presenter']['missing'], ['ciro-1'])
                slot, = status['episodeOverview']['presenterAppearances']
                self.assertEqual((slot['role'], slot['reason']), ('inset', 'FLOW_PROFILE_IN_USE'))
                self.assertFalse((ep / 'assets/ciro.mp4').exists())
                # Our offline stand-in imports a local WAV. A real topic has no imported voice.
                manifest = self.root / job / 'manifest.json'
                data = media.read(manifest)
                self.assertEqual(data.pop('voiceOrigin'), 'original')
                media.save(manifest, data)
                available = True
                retry = ['resume', '--project', job, '--runner', 'codex', '--retry-presenter']
                with patch.object(run_local.Runtime, 'run_worker', side_effect=AssertionError("director")):
                    recovered = execute(retry)
                    self.assertFalse(recovered['delivery']['presenter']['missing'])
                    self.assertNotEqual(recovered['delivery']['sha256'], result['delivery']['sha256'])
                    self.assertEqual(media.digest(ep / 'source/master.wav'), digest)
                    self.assertEqual(execute(retry), recovered)
                    self.assertEqual(execute(['resume', '--project', job]), recovered)
                    self.assertEqual(media.read(self.root / job / 'manifest.json')['previewHistory'][-1]['sha256'],
                                     result['delivery']['sha256'])
            self.assertFalse((self.root / job / '00-guion/audit-seal.json').exists())
            self.assertFalse((ep / 'output/render.json').exists())

    def _check_visual_revision(self, execute, job, ep, original, identity):
        """A literal, reused voice gets art direction without new narration or another cover."""
        feedback = 'Cambia solo el fondo a verde.'
        unchanged = ('source/master.wav', 'data/voice-clock.json', 'data/editorial.json',
                     'output/portada-tiktok.png', 'output/descripcion.txt')
        before = [media.digest(ep / name) for name in unchanged]
        turns = []

        async def revise(runtime, prompt, *args, videos, **kwargs):
            turn = len(turns)
            turns.append(list(videos))
            self.assertEqual(prompt.count(feedback), 1)
            self.assertEqual(direction.fingerprint(prompt)['modules'].count('acabado'), int(bool(videos)))
            self.assertNotIn('puedes replantearla', prompt)
            self.assertEqual(args[4], None if turn in (0, 3) else 'director')
            if turn == 0:
                media.save(ep / 'work/image-requests.json', [dict(file='assets/color.png', prompt='Verde')])
            elif turn == 1:
                self.assertIn('assets/color.png', prompt)
                media.run('ffmpeg', '-v', 'error', '-y', '-loop', '1', '-framerate', '30', '-i', ep / 'assets/color.png',
                          '-vf', 'scale=1080:1920,setsar=1,format=yuv420p', '-t', '1', '-preset', 'ultrafast',
                          ep / 'assets/movie.mp4')
                media.save(ep / 'work/experiment/request.json', dict(cut='episode', startMs=0, endMs=800))
            elif turn == 2:
                raise asyncio.CancelledError()
            elif turn == 3:
                media.save(ep / 'work/experiment/request.json', dict(cut='episode'))
            return dict(summary='Fondo verde', complexPhysics=False), 'director'

        resume = ['resume', '--project', job, '--runner', 'codex']
        with (patch.object(run_local.Runtime, 'run_worker', revise),
              patch.object(run_local.Runtime, 'generate_image', return_value=dict(imagePath=str(identity))) as generate):
            execute(['revise', '--project', job, '--runner', 'codex', '--feedback', feedback,
                     '--sha256', original['sha256']], interrupted=True)
            revised = execute(resume)
            self.assertEqual(revised, execute(resume))
            generate.assert_awaited_once()
        self.assertEqual(turns, [[], [], ['Ensayo'], ['Ensayo'], ['EnsayoIntegrado']])
        self.assertEqual(revised['episodeId'], ep.name)
        self.assertNotEqual(revised['delivery']['sha256'], original['sha256'])
        self.assertEqual([media.digest(ep / name) for name in unchanged], before)

    def test_promoting_never_repeats_or_modifies_the_voice_and_reuses_only_matching_proof(self):
        self.runtime.episode_dir = self.source
        self.runtime.phase = lambda _: None
        folder = self.job / '00-guion'
        (folder / 'script-draft.md').write_text(self.script)
        request = self.parse(self.start)
        note = dict(approved=True, reviewer='listener', defects=[], candidate='movie',
                    sourceSha256=request['voiceHashes']['source/master.wav'], observations='Texto completo.',
                    videoReads=[dict(video='Voz', sha256='movie', start=0, end=1, frames=3, audio=True)])

        def check(publish):
            asyncio.run(produce_episode.check_recorded_voice(self.runtime, folder, request, publish=publish))

        with patch('voice_audition.audition', return_value=note) as listen:
            check(False)
            listen.assert_not_awaited()
            check(True)
            check(True)
            listen.assert_awaited_once_with(self.runtime, self.master, self.script)
            receipt = self.job / 'work/voice-audition.json'
            report = json.loads(receipt.read_text())
            report['report']['videoReads'][0]['audio'] = False
            receipt.write_text(json.dumps(report))
            with self.assertRaisesRegex(ValueError, 'audio'):
                check(True)
            (folder / 'script-draft.md').write_text(self.script + '¡Otro!')
            with self.assertRaisesRegex(RuntimeError, 'VOICE_INVALID'):
                check(True)
        self.assertEqual(self.parse(self.start)['voiceHashes'], request['voiceHashes'])

    def test_literal_voice_is_independent_of_images_flow_and_the_original_after_import(self):
        request = dict(self.parse(self.start), delivery='publication')
        self.assertEqual(request['mode'], 'manual_script')
        self.assertEqual(Path(request['scriptFile']).read_text(), self.script)
        self.assertEqual(self.runtime.reuse_voice, 'original')
        self.assertFalse(run_local.parse_args(self.start).reuse_media)
        invoke, cmd = self.studio_commands(request)
        self.assertNotEqual(invoke(*cmd).returncode, 0, 'requires its own editorial review')
        prepared = invoke('node', '-e', """
        const {editorial,stageAudits,cfg} = require('./packages/core/projects.cjs');
        const args = {projectId:'proj_test',stage:'research',cfg};
        (async () => {
          const scriptText = require('fs').readFileSync(cfg.projectsRoot+'/proj_test/00-guion/manual-script.txt','utf8');
          editorial.saveProjectResearch(args.projectId, {scriptText, researchMarkdown:'Obra de ficción.',
            brief:{title:'¿Otra vez?',mode:'directed',pillar:'ia-vida-trabajo',thesis:'La repetición.',
              targetMinutes:1,singlePromise:'Un recuerdo que se repite.',evidence:[],presenter:false}}, {cfg});
          const packet = await stageAudits.prepareStageAuditPacket(args);
          stageAudits.sealStageAuditVerdict({...args,verdict:{
            authorId:'test-author',reviewerId:'test-facts',status:'pass',checks:{factualCoverage:true},
            reviewedItems:packet.expectedItems,failedItems:[],
            factReview:{reviewerId:'test-facts',complete:true,issues:[],decisions:[],sources:[],
              evidenceSha256:packet.evidenceSha256,scriptDraftSha256:packet.inputHashes.scriptDraftSha256},
          }});
        })();
        """)
        self.assertEqual(prepared.returncode, 0, prepared.stderr)
        original = self.master.read_bytes()
        self.master.write_bytes(b'changed')
        self.assertIn('Cambió la voz de origen', invoke(*cmd).stderr)
        self.master.write_bytes(original)
        result = invoke(*cmd)
        self.assertEqual(result.returncode, 0, result.stderr)
        episode = self.root / 'episodes' / json.loads(result.stdout)['episodeId']
        self.assertNotEqual(episode, self.source)
        stored = json.loads((self.studio / 'projects.json').read_text())[0]
        self.assertEqual((self.studio / stored['masterWavFileName']).read_bytes(), original)
        self.assertFalse(json.loads((self.studio / stored['jsonFileName']).read_text())['escenas'][0]['needsFlow'])
        self.assertNotEqual(invoke(*cmd).returncode, 0, 'must not overwrite the existing voice')
        shutil.rmtree(self.source)
        self.assertEqual(self.parse(self.resume)['voiceHashes'], request['voiceHashes'])
        (episode / 'data/voice-clock.json').write_text(json.dumps(self.clock, indent=2))
        with self.assertRaisesRegex(run_local.WorkflowError, 'cambió'):
            self.parse(self.resume)

    def test_refuses_different_text_unverified_clock_and_substituted_master(self):
        other = self.root / 'other.txt'
        other.write_text(self.script.rstrip())
        with self.assertRaisesRegex(run_local.WorkflowError, 'idéntico'):
            self.parse(self.start + ['--script-file', str(other)])
        self.clock['alignment']['verified'] = False
        (self.source / 'data/voice-clock.json').write_text(json.dumps(self.clock))
        with self.assertRaisesRegex(run_local.WorkflowError, 'alineación'):
            self.parse(self.start)
        self.master.write_bytes(b'not the original')
        with self.assertRaisesRegex(run_local.WorkflowError, 'sellos'):
            self.parse(self.start)
