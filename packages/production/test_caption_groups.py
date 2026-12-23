"""The director chooses phrases. Neither renderer may replace or skip words."""

import json
import tempfile
from pathlib import Path
from unittest import TestCase

import media


class CaptionGroups(TestCase):
    def test_partition_preserves_the_effective_clock_in_both_renderers(self):
        with tempfile.TemporaryDirectory() as tmp:
            ep = Path(tmp).resolve()
            (ep / "scenes").mkdir()
            (ep / "scenes/text.tsx").touch()
            media.save(ep / "data/brief.json", {})
            media.save(ep / "data/style.json", {"name": "Libre"})
            words = [dict(id=f"w{i}", text=text, startMs=i*250, endMs=i*250+180)
                     for i, text in enumerate(["¿Ya", "llegó?", "¡Sí!"])]
            source = dict(durationMs=1000, sha256="master")
            media.save(ep / "data/voice-clock.json", dict(words=words, source=source))
            words[1]["startMs"] += 41
            media.save(ep / "data/alignment.json", dict(
                words=words, verified=True, segments=[], sourceSha256=source["sha256"],
                clockSha256=media.digest(ep / "data/voice-clock.json"),
            ))
            clock = media.effective_clock(ep)
            spec = dict(version=2, entry="scenes/text.tsx")
            self.assertNotIn("captionGroups", media.scene_props(ep, spec, clock, {}, None))
            first = dict(firstWordId="w0", lastWordId="w1")
            last = dict(firstWordId="w2", lastWordId="w2")
            groups = [first, last]
            spec["captionGroups"] = groups
            _, events, _, cues = media._compile_cut(ep, spec, clock)
            resolved = media.scene_props(ep, spec, clock, events, cues)["captionGroups"]
            self.assertIs(resolved, cues)
            self.assertEqual(resolved[0], dict(**first, startMs=0, endMs=430, words=words[:2], text="¿Ya llegó?"))
            self.assertEqual(resolved[1], dict(**last, startMs=500, endMs=680, words=words[2:], text="¡Sí!"))
            with self.assertRaisesRegex(ValueError, "captionGroups"):
                media.compile_cut(ep, dict(spec, version=1), clock)
            invalid = [None, {}, [], [last], [first], [first, first, last], [dict(first, text="nuevo"), last],
                       [dict(first, lastWordId="w9")], [first, dict(last, lastWordId="w0")]]
            for value in invalid:
                with self.subTest(value=value), self.assertRaisesRegex(ValueError, "captionGroups"):
                    media.compile_cut(ep, dict(spec, captionGroups=value), clock)
            compare = """
                const {captionGroups} = require(process.argv[1]);
                const [words, groups, invalid] = JSON.parse(process.argv[2]);
                for (const bad of invalid) {
                  require('node:assert/strict').throws(() => captionGroups(words, bad), /captionGroups/);
                }
                console.log(JSON.stringify(captionGroups(words, groups)));
            """
            generated = media.run("node", "-e", compare, media.ENGINE / "src/caption-groups.cjs",
                                  json.dumps([words, groups, invalid]))
            self.assertEqual(json.loads(generated), resolved)
