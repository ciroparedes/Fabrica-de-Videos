"""One author, immutable speech and bounded metadata recovery before recording."""
import hashlib
import json
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / "scripts/workflows"), str(ROOT / "packages/production")]
import narrative
import produce_episode


def sha(data):
    return hashlib.sha256(data).hexdigest()


class Narrative(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name).resolve()
        self.folder = root / "00-guion"
        self.folder.mkdir()
        self.stage = root / "work/guion"
        self.stage.parent.mkdir()
        self.script = self.stage / "script.txt"
        self.metadata = self.stage / "brief.json"
        self.text = "¿Lo entregará?\r\nSe queda con la mano en el bolsillo."
        self.basis = dict(opening="¿Lo entregará?", payoff="con la mano en el bolsillo.")
        self.brief = dict(singlePromise="Sentir la duda.", narrativeBasis=self.basis,
                          evidence=[dict(scriptQuote=self.basis["opening"], kind="interpretation")],
                          storyBeats=[dict(id="final", after="END", durationMs=500, sound="silence")])
        self.rt = SimpleNamespace(audiovisual=True, run_worker=AsyncMock(side_effect=self.write),
                                  release_session=AsyncMock(), note=Mock(), log=Mock())
        self.cli = AsyncMock(side_effect=self.save)

    def test_exact_quotes_hash_and_whitespace(self):
        original = "  " + self.text + "\n"
        self.brief["singlePromise"] += " "
        self.assertEqual(narrative.seal(original, self.brief), sha((self.text + "\n").encode()))
        self.assertEqual(self.brief["narrativeBasis"]["sha256"], sha((self.text + "\0Sentir la duda.").encode()))
        narrative.seal(original, self.brief)
        for text, promise in [(self.text + " Más.", "Sentir la duda."), (original, "Otra promesa")]:
            with self.assertRaisesRegex((RuntimeError, ValueError), "huella"):
                narrative.seal(text, dict(self.brief, singlePromise=promise))

    def test_reject_nonliteral_or_missing_fields(self):
        for extra in [dict(singlePromise=" "), dict(singlePromise="a\0b"), dict(narrativeBasis=None),
                      dict(narrativeBasis=dict(self.basis, opening="Se queda")),
                      dict(narrativeBasis=dict(self.basis, payoff="Lo entregó."))]:
            with self.subTest(extra=extra), self.assertRaises(ValueError):
                narrative.seal(self.text, dict(self.brief, **extra))
        line = "Me quedé."
        narrative.seal(line, dict(singlePromise="Duda.", narrativeBasis=dict(opening=line, payoff=line)))

    def write(self, *args, **kwargs):
        self.script.write_bytes(self.text.encode())
        self.metadata.write_text(json.dumps(self.brief))
        return {"ok": True}, "original"

    def save(self, *args, **kwargs):
        raw = self.script.read_bytes() + b"\n"
        brief = self.metadata.read_bytes()
        (self.folder / "script-draft.md").write_bytes(raw)
        (self.folder / "brief.json").write_bytes(brief)
        (self.folder / "meta.json").write_text(json.dumps(dict(creativeScriptSha256=sha(raw),
                                                               creativeBriefSha256=sha(brief))))
        return dict(rc=0, data={"research": {"sourcesCount": 0}})

    def draft(self):
        return produce_episode.direct_draft(self.rt, self.cli, self.folder, "Encargo", (), {})

    async def test_reference_session_continues_in_the_one_authoring_turn(self):
        self.rt.reference_session = "full-study"
        await self.draft()
        self.rt.run_worker.assert_awaited_once()
        self.assertEqual(self.rt.run_worker.await_args.args[5], "full-study")

    def test_repair_cannot_downgrade_explanation_or_replace_visual_opening(self):
        before = dict(self.brief, narrativeMode="explanation", openingVisual="Se abre una puerta.")
        for changed in ({"narrativeMode": "other"}, {"openingVisual": "Una ventana."}):
            with self.assertRaisesRegex(RuntimeError, "WORKFLOW_DRAFT_CHANGED"):
                narrative.check_repair(before, dict(before, **changed), self.text, narrative_version=2)
        narrative.check_repair(self.brief, before, self.text, narrative_version=2)

    async def test_one_turn_even_after_storage_failure(self):
        self.cli.side_effect = None
        self.cli.return_value = dict(rc=1, stderr="disco lleno", data={})
        with self.assertRaisesRegex(RuntimeError, "disco lleno"):
            await self.draft()
        self.cli.side_effect = self.save
        self.assertIsNone(await self.draft())
        self.rt.run_worker.assert_awaited_once()
        self.assertFalse(self.stage.exists())
        saved = json.loads((self.folder / "brief.json").read_text())
        self.assertEqual(saved["creativeAuthorId"], "original")
        self.assertEqual(saved["storyBeats"], self.brief["storyBeats"])

    async def test_transient_storage_error_only_retries_the_same_files(self):
        def locked(*args, **kwargs):
            self.cli.side_effect = self.save
            return dict(rc=1, data=dict(error=dict(code="EBUSY")), stderr="")

        self.cli.side_effect = locked
        self.assertEqual(await self.draft(), "original")
        self.assertEqual(self.cli.await_args_list[0], self.cli.await_args_list[1])
        self.rt.run_worker.assert_awaited_once()

    async def test_orphan_script_is_not_overwritten_by_a_new_author(self):
        self.stage.mkdir()
        self.write()
        with self.assertRaisesRegex(RuntimeError, "WORKFLOW_DRAFT_CHANGED"):
            await self.draft()
        self.rt.run_worker.assert_not_called()
        self.assertEqual(self.script.read_bytes(), self.text.encode())

    async def test_changed_checkpoint_or_hash_is_not_repaired(self):
        self.cli.side_effect = InterruptedError
        with self.assertRaises(InterruptedError):
            await self.draft()
        receipt = self.stage.with_suffix(".json")
        record = json.loads(receipt.read_text())
        record["state"]["brief"]["singlePromise"] = "Otra historia"
        receipt.write_text(json.dumps(record))
        with self.assertRaisesRegex(RuntimeError, "WORKFLOW_DRAFT_CHANGED"):
            await self.draft()
        self.rt.run_worker.assert_awaited_once()

    async def test_one_repair_in_original_session_with_words_frozen(self):
        def writer(*args, **kwargs):
            if not args[5]:
                result = self.write()
                self.metadata.write_text(json.dumps(dict(self.brief, narrativeBasis={})))
                return result
            self.assertEqual(args[5], "original")
            self.assertEqual(self.script.read_bytes(), self.text.encode())
            self.metadata.write_text(json.dumps(self.brief))
            return {"ok": True}, "original"

        self.rt.run_worker.side_effect = writer
        self.assertEqual(await self.draft(), "original")
        self.assertEqual(self.rt.run_worker.await_count, 2)
        self.cli.assert_awaited_once()

    async def test_one_repair_limit_including_after_resume(self):
        self.cli.side_effect = None
        error = {"code": "CREATIVE_METADATA_INVALID", "message": "Falta respaldo."}
        self.cli.return_value = dict(rc=1, data=dict(error=error), stderr="")
        for _ in range(2):
            with self.assertRaisesRegex(RuntimeError, "WORKFLOW_NARRATIVE_INVALID.*respaldo"):
                await self.draft()
        self.assertEqual(self.rt.run_worker.await_count, 2)
        self.assertEqual(self.script.read_bytes(), self.text.encode())

    async def test_tampering_before_resume_is_not_a_metadata_problem(self):
        self.cli.side_effect = InterruptedError
        with self.assertRaises(InterruptedError):
            await self.draft()
        self.script.write_text("Una historia distinta.")
        with self.assertRaisesRegex(RuntimeError, "WORKFLOW_DRAFT_CHANGED"):
            await self.draft()
        self.rt.run_worker.assert_awaited_once()
        self.cli.assert_awaited_once()

    async def test_no_unsealing_and_no_erasing_evidence_or_beats_on_repair(self):
        for key in ("evidence", "storyBeats", "singlePromise", "script"):
            with self.subTest(key=key), tempfile.TemporaryDirectory() as tmp:
                self.folder = Path(tmp).resolve() / "00-guion"
                self.stage = self.folder.parent / "work/guion"
                self.stage.parent.mkdir()
                self.script, self.metadata = self.stage / "script.txt", self.stage / "brief.json"

                def writer(*args, **kwargs):
                    result = self.write()
                    if args[5]:
                        if key == "script":
                            self.script.write_text("Otro relato.")
                        else:
                            self.metadata.write_text(json.dumps(dict(self.brief, **{key: "Otro" if key == "singlePromise" else []})))
                    else:
                        self.metadata.write_text(json.dumps(dict(self.brief, narrativeBasis={})))
                    return result

                self.rt.run_worker.side_effect = writer
                with self.assertRaisesRegex(RuntimeError, "WORKFLOW_"):
                    await self.draft()
                self.cli.assert_not_called()
                self.assertEqual(self.script.read_bytes(), self.text.encode())

    async def test_publication_preserves_literal_script_and_independent_audit_input(self):
        self.stage.mkdir()
        self.write()
        files = [self.metadata, self.script]
        self.rt.run_worker.side_effect = None
        self.rt.run_worker.return_value = ({"ok": True}, "original")
        for frozen in (None, sha(self.script.read_bytes())):
            author, brief, error = await produce_episode.publication_draft(
                self.rt, "Encargo", None, files, frozen=frozen, images=(), videos={})
            self.assertIsNone(error)
            self.assertEqual(author, "original")
            if frozen:
                self.assertEqual(brief, self.brief)
            else:
                self.assertIn("sha256", brief["narrativeBasis"])
        self.assertEqual(self.rt.run_worker.await_count, 2)
