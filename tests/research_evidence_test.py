"""The independent audit gets retrieved text only. These tests use no external services."""

import asyncio
import hashlib
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts/workflows"))
import produce_episode as workflow
import research_evidence as evidence


class EvidenceTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.folder = Path(self.directory.name)
        self.url = "https://example.org/inventory"
        self.claim = {
            "id": "stock",
            "kind": "fact",
            "claim": "Un pedido de cinco cajas",
            "scriptQuote": "cinco cajas",
            "source": {"url": self.url, "date": "2025-01-01", "fragment": "cinco cajas"},
        }
        self.decision = {"id": "stock", "verdict": "supported", "reason": "Lo confirma el inventario."}
        self.brief = {
            "manualScript": True,
            "singlePromise": "¿Cuántas cajas?",
            "evidence": [self.claim],
        }
        self.script = "Hay cinco cajas."
        self.page = f"Antes. {self.script} Después."
        self.received = (self.url, hashlib.sha256(self.page.encode()).hexdigest(), self.page)
        self.facts = {
            "complete": True,
            "issues": [],
            "summary": "El inventario coincide.",
            "decisions": [self.decision],
        }
        self.runtime = SimpleNamespace(
            audit=AsyncMock(return_value={"reviewerId": "reader", "status": "pass", "failedItems": []}),
            run_worker=AsyncMock(return_value=(self.facts, "facts-session")),
        )
        self.packet = {"requiredChecks": ["comprehension"], "packetFile": "packet.json"}

    async def review(self):
        (self.folder / "brief.json").write_text(json.dumps(self.brief))
        (self.folder / "script-draft.md").write_text(self.script)
        return await workflow.review_script(self.runtime, self.packet, self.folder, "author-session")

    def test_manual_snapshot_freezes_original_bytes_and_rejects_tampered_resume(self):
        external = self.folder / "given.txt"
        raw = "  Palabra por palabra.\r\n".encode()
        external.write_bytes(raw)
        folder = self.folder / "saved"
        path, digest = workflow.freeze_manual_script(folder, external)
        self.assertEqual(path.read_bytes(), raw)
        external.unlink()
        self.assertEqual(workflow.freeze_manual_script(folder, external), (path, digest))
        path.write_text("Otro texto")
        with self.assertRaises(ValueError):
            workflow.freeze_manual_script(folder, external)

    def test_reused_voice_only_suggests_source_links_for_matching_spoken_claims(self):
        source = self.folder / "script.txt"
        source.write_text(self.script)
        original, frozen = workflow.freeze_manual_script(self.folder / "saved", source)
        request = dict(reuseVoice="original", scriptFile=str(source.resolve()),
                       voiceHashes={"data/script.txt": frozen})
        self.assertFalse(workflow.previous_sources(request, original, frozen))
        self.brief["narrativeSpine"] = {"protagonist": "Personaje anterior"}
        self.brief["evidence"].extend([
            self.claim,
            dict(self.claim, scriptQuote="", source={"url": "https://example.org/old-visual"}),
            dict(self.claim, scriptQuote="diez cajas", source={"url": "https://example.org/old-claim"}),
        ])
        (self.folder / "brief.json").write_text(json.dumps(self.brief))
        note = workflow.previous_sources(request, original, frozen)
        self.assertEqual(json.loads(note.split("\n")[-1]), {self.url: "cinco cajas"})
        self.assertNotIn("Personaje anterior", note)
        self.assertFalse(workflow.previous_sources(request, original, "changed"))
        self.assertFalse(workflow.previous_sources({}, original, frozen))

    def test_public_text_only(self):
        parser = evidence.VisibleText()
        parser.feed("<article>Se enviaron <strong>cinco</strong> cajas.</article><script>seis cajas</script>")
        self.assertEqual(evidence.normalize(" ".join(parser.parts)), "Se enviaron cinco cajas.")
        with patch.object(
            evidence.socket, "getaddrinfo", return_value=[(None, None, None, None, ("127.0.0.1", 443))]
        ):
            with self.assertRaisesRegex(ValueError, "público"):
                evidence.fetch_passage_source(self.url)
        with self.assertRaises(ValueError):
            evidence.fetch_passage_source("file:///tmp/not-a-source")

    async def test_shared_page_and_missing_fragment(self):
        second = {**self.claim, "id": "other", "source": {**self.claim["source"], "fragment": "seis cajas"}}
        with patch.object(evidence, "fetch_passage_source", return_value=self.received) as fetch:
            receipts, problems = await evidence.fetch_receipts([self.claim, second])
        fetch.assert_called_once_with(self.url)
        self.assertEqual([item["id"] for item in receipts], ["stock"])
        self.assertEqual(receipts[0]["sha256"], self.received[1])
        self.assertIn("other", problems[0])

    async def test_manual_requires_real_receipt_but_avoids_voice_critique(self):
        with patch.object(evidence, "fetch_passage_source", return_value=self.received):
            result = await self.review()
        self.runtime.audit.assert_not_awaited()
        self.assertEqual(result["status"], "pass")
        self.assertEqual(result["authorId"], "author-session")
        self.assertEqual(
            result["factReview"]["scriptDraftSha256"], hashlib.sha256(self.script.encode()).hexdigest()
        )
        args = self.runtime.run_worker.await_args
        self.assertIn(self.page, args.args[0])
        self.assertNotIn("story", json.loads(args.args[0].split("\n")[-1]))
        self.assertEqual(args.args[4], "research")
        self.assertTrue(args.kwargs.get("audit_dir"))
        self.assertFalse(args.kwargs.get("allow_network"))

    async def test_network_errors_are_factual_blockers_even_if_model_passes(self):
        with patch.object(evidence, "fetch_passage_source", side_effect=TimeoutError):
            result = await self.review()
        self.assertEqual(result["status"], "fail")
        self.assertFalse(result["checks"]["factualCoverage"])
        self.assertIn("stock", result["failedItems"][0]["defect"])

    async def test_missing_decision_blocks_approval_even_if_model_says_complete(self):
        self.facts["decisions"] = []
        with patch.object(evidence, "fetch_passage_source", return_value=self.received):
            result = await self.review()
        self.assertEqual(result["status"], "fail")

    async def test_new_script_needs_cold_pass_and_an_independent_voice_reviewer(self):
        self.brief["manualScript"] = False
        with patch.object(evidence, "fetch_passage_source", return_value=self.received):
            result = await self.review()
            self.assertEqual(result["reviewerId"], "reader")
            self.assertTrue(self.runtime.audit.await_args.kwargs["cold"])
            self.runtime.audit.return_value["reviewerId"] = "facts-session"
            with self.assertRaisesRegex(RuntimeError, "independientes"):
                await self.review()

    async def test_generated_story_receives_independent_reviews_concurrently(self):
        self.brief["manualScript"] = False
        started = asyncio.Event()

        async def facts(*args):
            await asyncio.wait_for(started.wait(), 1)
            return dict(self.facts, reviewerId="facts-session")

        async def read(*args, **kwargs):
            started.set()
            return self.runtime.audit.return_value

        self.runtime.audit.side_effect = read
        with patch.object(evidence, "inspect_facts", side_effect=facts):
            result = await self.review()
        self.assertEqual(result["reviewerId"], "reader")
        self.assertEqual(result["factReview"]["reviewerId"], "facts-session")

    async def test_manual_packet_from_cli_is_bound_to_unicode_text_and_exact_claims(self):
        # Real CLI + Python coordinator, isolated test workspace and simulated reviewer.
        root = self.folder
        studio = root / "projects/studio-data"
        studio.mkdir(parents=True)
        (studio / "projects.json").write_text(json.dumps([{"id": "sample", "scriptText": ""}]))
        env = dict(
            os.environ,
            FABRICA_WORKSPACE_ROOT=str(root),
            FABRICA_PROJECTS_ROOT=str(root / "projects"),
            VOZ_CIRO_DATA_DIR=str(studio),
            FABRICA_LIBRARY_ROOT=str(root / "library"),
            FABRICA_DELIVERY_DIR=str(root / "exports"),
        )

        async def cli(*args):
            cmd = ["node", str(Path(workflow.ROOT) / "scripts/fabrica.mjs"), *args, "--project", "sample"]
            return json.loads(await asyncio.to_thread(subprocess.check_output, cmd, env=env, text=True))

        source = root / "script.txt"
        source.write_bytes("¿Cuántas cajas?\r\nHay cinco cajas.\r\n".encode())
        folder = root / "projects/sample/00-guion"
        workflow.freeze_manual_script(folder, source)
        brief = self.brief
        brief.update(
            title="Inventario de depósito",
            thesis="Es importante confirmar el stock antes de vender.",
            mode="directed",
            pillar="ia-vida-trabajo",
            targetMinutes=1,
            presenter=False,
        )
        brief["evidence"][0]["source"]["fragment"] = "Hay cinco cajas."
        spec = root / "brief.json"
        spec.write_text(json.dumps(brief))
        notes = root / "research.md"
        notes.write_text(self.url)
        await cli("research", "save", "--brief", spec, "--script", source, "--research", notes)
        packet = await cli("audit", "prepare", "--stage", "research")
        with patch.object(evidence, "fetch_passage_source", return_value=self.received):
            verdict = await workflow.review_script(self.runtime, packet, folder, "author-session")
        for key, wanted in (
            ("evidenceSha256", packet["evidenceSha256"]),
            ("scriptDraftSha256", packet["inputHashes"]["scriptDraftSha256"]),
        ):
            self.assertEqual(verdict["factReview"][key], wanted)
        review_path = root / "review.json"
        review_path.write_text(json.dumps(verdict))
        result = await cli("audit", "seal", "--stage", "research", "--verdict", review_path)
        self.assertTrue(result["passed"])
        self.assertEqual((folder / "script-draft.md").read_bytes(), source.read_bytes())

    async def test_omission_from_register_is_blocked_by_independent_reading(self):
        self.brief["evidence"] = []
        self.facts.update(
            complete=False, decisions=[], issues=["El guion habla de cinco cajas sin respaldo."]
        )
        result = await self.review()
        self.assertEqual(result["status"], "fail")
        self.assertIn("cinco cajas", result["failedItems"][0]["defect"])
