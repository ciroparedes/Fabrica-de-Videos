import Accelerate
import AVFoundation
import CoreGraphics
import CoreMedia
import CoreML
import CoreVideo
import Darwin
import Foundation
import Vision
import zlib

struct TimeRangeSec: Codable {
  let startSec: Double
  let endSec: Double
}

struct MatteReport: Encodable {
  let ok: Bool
  let input: String
  let output: String
  let width: Int
  let height: Int
  let fps: Double
  let quality: String
  let preserveTimeline: Bool
  let framesTotal: Int
  let framesSegmented: Int
  let ranges: [TimeRangeSec]
  let elapsedMs: Double
  let segmentationMs: Double
  let postprocessMs: Double
  let encodeWaitMs: Double
  let msPerFrame: Double
  let msPerSegmentedFrame: Double
}

struct StillReport: Encodable {
  let ok: Bool
  let mode: String
  let input: String
  let output: String
  let width: Int
  let height: Int
  let fps: Double
  let quality: String
  let stillAtSec: Double
  let actualPtsSec: Double
  let elapsedMs: Double
  let segmentationMs: Double
  let postprocessMs: Double
}

struct Config {
  var inputPath: String = ""
  var outputPath: String = ""
  var ffmpegPath: String = "ffmpeg"
  var startSec: Double? = nil
  var endSec: Double? = nil
  var rangesArg: String? = nil
  var stillAtSec: Double? = nil
  var preserveTimeline: Bool = false
  var quality: String = "accurate"
  var ema: Float = 0.72
  var despill: Float = 0.85
  var edgeChoke: Float = 0.08
  var featherRadius: Int = 3
  var crf: Int = 28
  var cpuUsed: Int = 4
  var threads: Int = 4
}

private func usageAndExit(_ message: String? = nil) -> Never {
  if let msg = message {
    fputs("Error: \(msg)\n", stderr)
  }
  fputs(
    """
    Usage: vision-person-matte --input <raw.mp4> --output <cutout.webm> [options]
      --ffmpeg <path>          Path to ffmpeg binary (with libvpx-vp9 + yuva420p)
      --start-sec <sec>        Single range start in seconds
      --end-sec <sec>          Single range end in seconds
      --ranges <csv>           Comma-separated ranges e.g. "3.0-8.0,15.5-22.0"
      --still-at-sec <sec>     Export a single transparent RGBA PNG cutout frame at timestamp <sec>
      --preserve-timeline      Emit 0-alpha transparent frames outside requested ranges (1:1 timeline sync)
      --quality <accurate|balanced>  Vision segmentation quality (default: accurate)
      --ema <0..1>             Temporal EMA current-frame weight (default: 0.72)
      --despill <0..1>         Blue/cyan edge spill decontamination strength (default: 0.85)
      --edge-choke <0..0.4>    Low-alpha edge contract threshold (default: 0.08)
      --feather-radius <1|3|5> Upscaled mask smoothing kernel size (default: 3)
      --crf <15..50>           VP9 CRF quality (default: 28)
      --cpu-used <0..8>        VP9 cpu-used speed preset (default: 4)
      --threads <1..16>        FFmpeg encoder threads (default: 4)
    """,
    stderr
  )
  exit(2)
}

private func parseArgs() -> Config {
  var cfg = Config()
  let args = Array(CommandLine.arguments.dropFirst())
  var i = 0
  while i < args.count {
    let flag = args[i]
    func nextVal() -> String {
      guard i + 1 < args.count else { usageAndExit("Missing value for \(flag)") }
      let v = args[i + 1]
      i += 2
      return v
    }
    switch flag {
    case "--input":
      cfg.inputPath = nextVal()
    case "--output":
      cfg.outputPath = nextVal()
    case "--ffmpeg":
      cfg.ffmpegPath = nextVal()
    case "--start-sec":
      guard let v = Double(nextVal()), v.isFinite, v >= 0 else { usageAndExit("Invalid --start-sec") }
      cfg.startSec = v
    case "--end-sec":
      guard let v = Double(nextVal()), v.isFinite, v > 0 else { usageAndExit("Invalid --end-sec") }
      cfg.endSec = v
    case "--ranges":
      cfg.rangesArg = nextVal()
    case "--still-at-sec":
      guard let v = Double(nextVal()), v.isFinite, v >= 0 else { usageAndExit("Invalid --still-at-sec") }
      cfg.stillAtSec = v
    case "--preserve-timeline":
      cfg.preserveTimeline = true
      i += 1
    case "--quality":
      let q = nextVal().lowercased()
      guard q == "accurate" || q == "balanced" else { usageAndExit("Invalid --quality: \(q)") }
      cfg.quality = q
    case "--ema":
      guard let v = Float(nextVal()), v.isFinite, v >= 0.05, v <= 1.0 else { usageAndExit("Invalid --ema") }
      cfg.ema = v
    case "--despill":
      guard let v = Float(nextVal()), v.isFinite, v >= 0.0, v <= 1.0 else { usageAndExit("Invalid --despill") }
      cfg.despill = v
    case "--edge-choke":
      guard let v = Float(nextVal()), v.isFinite, v >= 0.0, v <= 0.4 else { usageAndExit("Invalid --edge-choke") }
      cfg.edgeChoke = v
    case "--feather-radius":
      guard let v = Int(nextVal()), [1, 3, 5, 7].contains(v) else { usageAndExit("Invalid --feather-radius (use 1, 3, 5, or 7)") }
      cfg.featherRadius = v
    case "--crf":
      guard let v = Int(nextVal()), v >= 10, v <= 60 else { usageAndExit("Invalid --crf") }
      cfg.crf = v
    case "--cpu-used":
      guard let v = Int(nextVal()), v >= 0, v <= 8 else { usageAndExit("Invalid --cpu-used") }
      cfg.cpuUsed = v
    case "--threads":
      guard let v = Int(nextVal()), v >= 1, v <= 16 else { usageAndExit("Invalid --threads") }
      cfg.threads = v
    case "--help", "-h":
      usageAndExit()
    default:
      i += 1
    }
  }
  if cfg.inputPath.isEmpty || cfg.outputPath.isEmpty {
    usageAndExit("--input and --output are required")
  }
  return cfg
}

private func parseRanges(cfg: Config, durationSec: Double) -> [TimeRangeSec] {
  var raw: [TimeRangeSec] = []
  if let csv = cfg.rangesArg, !csv.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
    for token in csv.split(separator: ",") {
      let trimmed = token.trimmingCharacters(in: .whitespacesAndNewlines)
      let sep: Character = trimmed.contains(":") ? ":" : "-"
      let parts = trimmed.split(separator: sep, maxSplits: 1)
      guard parts.count == 2,
            let s = Double(parts[0].trimmingCharacters(in: .whitespaces)),
            let e = Double(parts[1].trimmingCharacters(in: .whitespaces)),
            s.isFinite, e.isFinite, e > s else {
        usageAndExit("Invalid range token: \(trimmed)")
      }
      raw.append(TimeRangeSec(startSec: max(0.0, s), endSec: min(durationSec, e)))
    }
  } else if cfg.startSec != nil || cfg.endSec != nil {
    let s = max(0.0, cfg.startSec ?? 0.0)
    let e = min(durationSec, cfg.endSec ?? durationSec)
    if e <= s {
      usageAndExit("Invalid range: startSec (\(s)) >= endSec (\(e))")
    }
    raw.append(TimeRangeSec(startSec: s, endSec: e))
  } else {
    raw.append(TimeRangeSec(startSec: 0.0, endSec: durationSec))
  }

  let sorted = raw.filter { $0.endSec > $0.startSec + 0.001 }.sorted { $0.startSec < $1.startSec }
  guard !sorted.isEmpty else { usageAndExit("No valid time ranges within video duration \(durationSec)s") }
  var merged: [TimeRangeSec] = [sorted[0]]
  for r in sorted.dropFirst() {
    let prev = merged[merged.count - 1]
    if r.startSec <= prev.endSec + 0.001 {
      merged[merged.count - 1] = TimeRangeSec(startSec: prev.startSec, endSec: max(prev.endSec, r.endSec))
    } else {
      merged.append(r)
    }
  }
  return merged
}

private func timeInRanges(_ sec: Double, _ ranges: [TimeRangeSec], halfFrameTol: Double) -> Bool {
  for r in ranges {
    if sec >= r.startSec - halfFrameTol && sec < r.endSec - halfFrameTol {
      return true
    }
  }
  return false
}

private func upscaleAndSmoothMask(
  maskBuffer: CVPixelBuffer,
  dstWidth: Int,
  dstHeight: Int,
  featherRadius: Int,
  upscaled: inout [UInt8],
  smoothed: inout [UInt8]
) -> Bool {
  CVPixelBufferLockBaseAddress(maskBuffer, .readOnly)
  defer { CVPixelBufferUnlockBaseAddress(maskBuffer, .readOnly) }

  guard let srcBase = CVPixelBufferGetBaseAddress(maskBuffer) else { return false }
  let srcW = CVPixelBufferGetWidth(maskBuffer)
  let srcH = CVPixelBufferGetHeight(maskBuffer)
  let srcBytesPerRow = CVPixelBufferGetBytesPerRow(maskBuffer)

  var srcV = vImage_Buffer(
    data: srcBase,
    height: vImagePixelCount(srcH),
    width: vImagePixelCount(srcW),
    rowBytes: srcBytesPerRow
  )

  let scaleOk: vImage_Error = upscaled.withUnsafeMutableBytes { rawDst in
    var dstV = vImage_Buffer(
      data: rawDst.baseAddress!,
      height: vImagePixelCount(dstHeight),
      width: vImagePixelCount(dstWidth),
      rowBytes: dstWidth
    )
    return vImageScale_Planar8(&srcV, &dstV, nil, vImage_Flags(kvImageHighQualityResampling))
  }
  if scaleOk != kvImageNoError { return false }

  if featherRadius <= 1 {
    smoothed = upscaled
    return true
  }

  let kSize = UInt32(featherRadius)
  let convOk: vImage_Error = upscaled.withUnsafeMutableBytes { rawIn in
    smoothed.withUnsafeMutableBytes { rawOut in
      var inV = vImage_Buffer(
        data: rawIn.baseAddress!,
        height: vImagePixelCount(dstHeight),
        width: vImagePixelCount(dstWidth),
        rowBytes: dstWidth
      )
      var outV = vImage_Buffer(
        data: rawOut.baseAddress!,
        height: vImagePixelCount(dstHeight),
        width: vImagePixelCount(dstWidth),
        rowBytes: dstWidth
      )
      return vImageBoxConvolve_Planar8(
        &inV,
        &outV,
        nil,
        0,
        0,
        kSize,
        kSize,
        0,
        vImage_Flags(kvImageEdgeExtend)
      )
    }
  }
  if convOk != kvImageNoError {
    smoothed = upscaled
  }
  return true
}

private func appendBE32(_ out: inout [UInt8], _ value: UInt32) {
  out.append(UInt8((value >> 24) & 0xFF))
  out.append(UInt8((value >> 16) & 0xFF))
  out.append(UInt8((value >> 8) & 0xFF))
  out.append(UInt8(value & 0xFF))
}

private func appendPNGChunk(_ out: inout [UInt8], type: [UInt8], payload: UnsafePointer<UInt8>, length: Int) {
  appendBE32(&out, UInt32(length))
  out.append(contentsOf: type)
  if length > 0 {
    out.append(contentsOf: UnsafeBufferPointer(start: payload, count: length))
  }
  var crc = zlib.crc32(0, nil, 0)
  crc = type.withUnsafeBufferPointer { tp in
    zlib.crc32(crc, tp.baseAddress, UInt32(tp.count))
  }
  if length > 0 {
    crc = zlib.crc32(crc, payload, UInt32(length))
  }
  appendBE32(&out, UInt32(crc & 0xFFFF_FFFF))
}

/// Wraps pre-filtered RGBA scanlines (filter=0 byte + width*4 RGBA per row) into a
/// zero-compression (Z_NO_COMPRESSION) PNG frame in memory (<1ms) for Remotion ffmpeg image2pipe.
private func encodeStoredPNG(
  width: Int,
  height: Int,
  scanlines: [UInt8],
  zlibScratch: inout [UInt8],
  pngOut: inout [UInt8],
  compressionLevel: Int32 = Z_NO_COMPRESSION
) -> Bool {
  var destLen = uLongf(zlibScratch.count)
  let rc = scanlines.withUnsafeBufferPointer { srcPtr in
    zlibScratch.withUnsafeMutableBufferPointer { dstPtr in
      compress2(
        dstPtr.baseAddress,
        &destLen,
        srcPtr.baseAddress,
        uLong(srcPtr.count),
        compressionLevel
      )
    }
  }
  guard rc == Z_OK else { return false }

  pngOut.removeAll(keepingCapacity: true)
  pngOut.append(contentsOf: [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])

  var ihdr = [UInt8]()
  ihdr.reserveCapacity(13)
  appendBE32(&ihdr, UInt32(width))
  appendBE32(&ihdr, UInt32(height))
  ihdr.append(8) // 8-bit
  ihdr.append(6) // RGBA
  ihdr.append(0) // deflate
  ihdr.append(0) // adaptive filter
  ihdr.append(0) // no interlace
  ihdr.withUnsafeBufferPointer { p in
    appendPNGChunk(&pngOut, type: [0x49, 0x48, 0x44, 0x52], payload: p.baseAddress!, length: p.count)
  }

  zlibScratch.withUnsafeBufferPointer { p in
    appendPNGChunk(&pngOut, type: [0x49, 0x44, 0x41, 0x54], payload: p.baseAddress!, length: Int(destLen))
  }

  pngOut.append(contentsOf: [0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4E, 0x44, 0xAE, 0x42, 0x60, 0x82])
  return true
}

private func compositeCleanRGBAScanlines(
  frameBuffer: CVPixelBuffer,
  mask: [UInt8],
  width: Int,
  height: Int,
  ema: Float,
  despill: Float,
  edgeChoke: Float,
  hasPrev: Bool,
  prevAlpha: inout [Float],
  outScanlines: inout [UInt8]
) -> Bool {
  CVPixelBufferLockBaseAddress(frameBuffer, .readOnly)
  defer { CVPixelBufferUnlockBaseAddress(frameBuffer, .readOnly) }

  guard let base = CVPixelBufferGetBaseAddress(frameBuffer) else { return false }
  let srcW = CVPixelBufferGetWidth(frameBuffer)
  let srcH = CVPixelBufferGetHeight(frameBuffer)
  let bytesPerRow = CVPixelBufferGetBytesPerRow(frameBuffer)
  guard srcW >= width && srcH >= height && bytesPerRow >= width * 4 else { return false }
  let srcPtr = base.assumingMemoryBound(to: UInt8.self)

  let lo: Float = min(0.45, 0.08 + edgeChoke)
  let hi: Float = 0.86
  let invSpan: Float = 1.0 / max(0.05, hi - lo)
  let inv255: Float = 1.0 / 255.0
  let oneMinusEma: Float = 1.0 - ema
  let scanRowBytes = 1 + width * 4

  mask.withUnsafeBufferPointer { maskPtr in
    prevAlpha.withUnsafeMutableBufferPointer { prevPtr in
      outScanlines.withUnsafeMutableBufferPointer { dstPtr in
        guard let mBase = maskPtr.baseAddress,
              let pBase = prevPtr.baseAddress,
              let dBase = dstPtr.baseAddress else { return }

        for y in 0..<height {
          let srcRowOffset = y * bytesPerRow
          let pixelRowStart = y * width
          let dstRowStart = y * scanRowBytes
          dBase[dstRowStart] = 0 // PNG filter type 0 (None)
          for x in 0..<width {
            let pIdx = pixelRowStart + x
            let m = Float(mBase[pIdx]) * inv255

            // Motion-adaptive temporal EMA: smooths micro edge chatter while never ghosting fast motion
            let aTemp: Float
            if hasPrev {
              let prev = pBase[pIdx]
              let diff = abs(m - prev)
              if diff < 0.22 {
                aTemp = ema * m + oneMinusEma * prev
              } else {
                let dynW = min(1.0, ema + (diff - 0.22) * 1.6)
                aTemp = dynW * m + (1.0 - dynW) * prev
              }
            } else {
              aTemp = m
            }
            pBase[pIdx] = aTemp

            let alphaF: Float
            if aTemp <= lo {
              alphaF = 0.0
            } else if aTemp >= hi {
              alphaF = 1.0
            } else {
              let t = (aTemp - lo) * invSpan
              alphaF = t * t * (3.0 - 2.0 * t)
            }

            let dstOff = dstRowStart + 1 + x * 4
            if alphaF <= 0.002 {
              // Neutral dark zero-chroma transparent pixels eliminate 4:2:0 yuva420p chroma bleed halos
              dBase[dstOff] = 16
              dBase[dstOff + 1] = 18
              dBase[dstOff + 2] = 22
              dBase[dstOff + 3] = 0
              continue
            }

            let srcOff = srcRowOffset + x * 4
            var bf = Float(srcPtr[srcOff])
            var gf = Float(srcPtr[srcOff + 1])
            var rf = Float(srcPtr[srcOff + 2])

            // Blue/cyan studio backlight decontamination ONLY on boundary pixels (interior face/glasses 100% untouched)
            if alphaF < 0.96 && despill > 0.0 {
              let edgeW = (1.0 - alphaF) * despill
              let maxRG = max(rf, gf)
              if bf > maxRG {
                bf -= (bf - maxRG) * min(1.0, edgeW * 1.45)
              }
              let minGB = min(gf, bf)
              if minGB > rf {
                let cyanExcess = minGB - rf
                let k = min(1.0, edgeW * 1.10)
                gf -= cyanExcess * k * 0.85
                bf -= cyanExcess * k * 1.05
              }
              if alphaF < 0.42 {
                let fringePull = (1.0 - alphaF / 0.42) * 0.48 * despill
                let luma = 0.299 * rf + 0.587 * gf + 0.114 * bf
                let targetLuma = min(luma, 44.0)
                rf = rf * (1.0 - fringePull) + targetLuma * fringePull
                gf = gf * (1.0 - fringePull) + targetLuma * fringePull
                bf = bf * (1.0 - fringePull) + targetLuma * fringePull
              }
            }

            dBase[dstOff] = UInt8(max(0.0, min(255.0, rf + 0.5)))
            dBase[dstOff + 1] = UInt8(max(0.0, min(255.0, gf + 0.5)))
            dBase[dstOff + 2] = UInt8(max(0.0, min(255.0, bf + 0.5)))
            dBase[dstOff + 3] = UInt8(max(0.0, min(255.0, alphaF * 255.0 + 0.5)))
          }
        }
      }
    }
  }
  return true
}

private func spawnFfmpeg(
  ffmpegPath: String,
  fps: Double,
  crf: Int,
  cpuUsed: Int,
  threads: Int,
  outputPath: String
) throws -> (process: Process, stdin: FileHandle, stderrBuffer: UnsafeMutablePointer<Data>, stderrGroup: DispatchGroup) {
  let proc = Process()
  proc.executableURL = URL(fileURLWithPath: ffmpegPath)
  let fpsStr = String(format: "%.6f", fps)
  proc.arguments = [
    "-v", "error",
    "-nostdin",
    "-y",
    "-r", fpsStr,
    "-f", "image2pipe",
    "-vcodec", "png",
    "-i", "pipe:0",
    "-c:v", "libvpx-vp9",
    "-pix_fmt", "yuva420p",
    "-g", "12",
    "-keyint_min", "12",
    "-auto-alt-ref", "0",
    "-crf", String(crf),
    "-b:v", "0",
    "-deadline", "good",
    "-cpu-used", String(cpuUsed),
    "-row-mt", "1",
    "-threads", String(threads),
    "-metadata:s:v:0", "alpha_mode=1",
    outputPath,
  ]

  var env = ProcessInfo.processInfo.environment
  let binDir = URL(fileURLWithPath: ffmpegPath).deletingLastPathComponent().path
  if let existing = env["DYLD_LIBRARY_PATH"], !existing.isEmpty {
    env["DYLD_LIBRARY_PATH"] = "\(binDir):\(existing)"
  } else {
    env["DYLD_LIBRARY_PATH"] = binDir
  }
  proc.environment = env

  let stdinPipe = Pipe()
  let stderrPipe = Pipe()
  proc.standardInput = stdinPipe
  proc.standardOutput = FileHandle.nullDevice
  proc.standardError = stderrPipe

  let errBox = UnsafeMutablePointer<Data>.allocate(capacity: 1)
  errBox.initialize(to: Data())
  let errGroup = DispatchGroup()
  errGroup.enter()
  DispatchQueue.global(qos: .utility).async {
    let data = stderrPipe.fileHandleForReading.readDataToEndOfFile()
    errBox.pointee = data
    errGroup.leave()
  }

  try proc.run()
  return (proc, stdinPipe.fileHandleForWriting, errBox, errGroup)
}

private func runMain() throws {
  signal(SIGPIPE, SIG_IGN)
  let tTotalStart = CFAbsoluteTimeGetCurrent()
  let cfg = parseArgs()

  let inputURL = URL(fileURLWithPath: cfg.inputPath)
  guard FileManager.default.fileExists(atPath: cfg.inputPath) else {
    usageAndExit("Input file not found: \(cfg.inputPath)")
  }
  let outputParent = URL(fileURLWithPath: cfg.outputPath).deletingLastPathComponent()
  try FileManager.default.createDirectory(at: outputParent, withIntermediateDirectories: true)

  let asset = AVURLAsset(url: inputURL)
  guard let videoTrack = asset.tracks(withMediaType: .video).first else {
    usageAndExit("Input file has no video track: \(cfg.inputPath)")
  }

  let prefTransform = videoTrack.preferredTransform
  let needsTransform =
    abs(prefTransform.a - 1.0) > 1e-3 ||
    abs(prefTransform.b) > 1e-3 ||
    abs(prefTransform.c) > 1e-3 ||
    abs(prefTransform.d - 1.0) > 1e-3
  let orientationComposition: AVVideoComposition? = needsTransform ? AVVideoComposition(propertiesOf: asset) : nil
  let displaySize = orientationComposition?.renderSize ?? videoTrack.naturalSize.applying(prefTransform)
  let width = max(2, Int(abs(displaySize.width).rounded()))
  let height = max(2, Int(abs(displaySize.height).rounded()))
  let durationSec = CMTimeGetSeconds(asset.duration)
  guard durationSec.isFinite && durationSec > 0 else {
    usageAndExit("Could not read valid duration from \(cfg.inputPath)")
  }
  let nominalFps = Double(videoTrack.nominalFrameRate)
  let fps = nominalFps.isFinite && nominalFps > 1.0 ? nominalFps : 24.0
  let halfFrameTol = 0.5 / fps

  let pixelCount = width * height
  let scanRowBytes = 1 + width * 4
  let scanlinesCount = height * scanRowBytes
  var upscaledMask = [UInt8](repeating: 0, count: pixelCount)
  var smoothedMask = [UInt8](repeating: 0, count: pixelCount)
  var prevAlpha = [Float](repeating: 0, count: pixelCount)
  var scanlines = [UInt8](repeating: 0, count: scanlinesCount)
  var zlibScratch = [UInt8](repeating: 0, count: Int(compressBound(uLong(scanlinesCount))) + 64)
  var pngScratch = [UInt8]()
  pngScratch.reserveCapacity(scanlinesCount + 4096)

  if let requestedStillSec = cfg.stillAtSec {
    if requestedStillSec > durationSec + 0.001 {
      usageAndExit("stillAtSec (\(requestedStillSec)s) exceeds video duration (\(durationSec)s)")
    }
    let targetSec = min(max(0.0, requestedStillSec), max(0.0, durationSec - (1.0 / fps)))

    func extractClosestSample(windowStart: Double, windowDur: Double?) throws -> (CMSampleBuffer, Double)? {
      let reader = try AVAssetReader(asset: asset)
      if let dur = windowDur {
        let startCM = CMTime(seconds: max(0.0, windowStart), preferredTimescale: 60000)
        let durCM = CMTime(seconds: max(0.05, dur), preferredTimescale: 60000)
        reader.timeRange = CMTimeRange(start: startCM, duration: durCM)
      }
      let outputSettings: [String: Any] = [
        kCVPixelBufferPixelFormatTypeKey as String: Int(kCVPixelFormatType_32BGRA),
      ]
      let readerOutput: AVAssetReaderOutput
      if let comp = orientationComposition {
        let compOut = AVAssetReaderVideoCompositionOutput(videoTracks: [videoTrack], videoSettings: outputSettings)
        compOut.videoComposition = comp
        compOut.alwaysCopiesSampleData = false
        readerOutput = compOut
      } else {
        let trackOut = AVAssetReaderTrackOutput(track: videoTrack, outputSettings: outputSettings)
        trackOut.alwaysCopiesSampleData = false
        readerOutput = trackOut
      }
      guard reader.canAdd(readerOutput) else {
        throw NSError(domain: "vision-person-matte", code: 3, userInfo: [NSLocalizedDescriptionKey: "Cannot attach AVAssetReaderOutput"])
      }
      reader.add(readerOutput)
      guard reader.startReading() else {
        throw reader.error ?? NSError(domain: "vision-person-matte", code: 4, userInfo: [NSLocalizedDescriptionKey: "AVAssetReader failed to start"])
      }
      var bestSample: CMSampleBuffer? = nil
      var bestPts: Double = 0.0
      var bestDelta: Double = Double.greatestFiniteMagnitude
      while reader.status == .reading {
        guard let sample = readerOutput.copyNextSampleBuffer() else { break }
        let pts = CMTimeGetSeconds(CMSampleBufferGetPresentationTimeStamp(sample))
        let delta = abs(pts - targetSec)
        if delta <= bestDelta {
          bestSample = sample
          bestPts = pts
          bestDelta = delta
        }
        if pts >= targetSec + halfFrameTol && bestSample != nil {
          reader.cancelReading()
          break
        }
      }
      if let s = bestSample {
        return (s, bestPts)
      }
      return nil
    }

    let picked =
      try extractClosestSample(windowStart: max(0.0, targetSec - 0.15), windowDur: 0.45) ??
      extractClosestSample(windowStart: 0.0, windowDur: nil)
    guard let (chosenSample, actualPts) = picked,
          let pixelBuffer = CMSampleBufferGetImageBuffer(chosenSample) else {
      throw NSError(domain: "vision-person-matte", code: 9, userInfo: [NSLocalizedDescriptionKey: "Could not decode frame near \(requestedStillSec)s"])
    }

    let sequenceHandler = VNSequenceRequestHandler()
    let segRequest = VNGeneratePersonSegmentationRequest()
    segRequest.qualityLevel = cfg.quality == "balanced" ? .balanced : .accurate
    segRequest.outputPixelFormat = kCVPixelFormatType_OneComponent8

    let tSeg0 = CFAbsoluteTimeGetCurrent()
    do {
      try sequenceHandler.perform([segRequest], on: pixelBuffer, orientation: .up)
    } catch {
      if #available(macOS 14.0, *) {
        if let cpu = MLComputeDevice.allComputeDevices.first(where: { if case .cpu = $0 { return true }; return false }) {
          segRequest.setComputeDevice(cpu, for: .main)
        }
      }
      try sequenceHandler.perform([segRequest], on: pixelBuffer, orientation: .up)
    }
    let segmentationSec = CFAbsoluteTimeGetCurrent() - tSeg0

    let tPost0 = CFAbsoluteTimeGetCurrent()
    var composited = false
    if let maskObs = segRequest.results?.first as? VNPixelBufferObservation,
       upscaleAndSmoothMask(
         maskBuffer: maskObs.pixelBuffer,
         dstWidth: width,
         dstHeight: height,
         featherRadius: cfg.featherRadius,
         upscaled: &upscaledMask,
         smoothed: &smoothedMask
       ),
       compositeCleanRGBAScanlines(
         frameBuffer: pixelBuffer,
         mask: smoothedMask,
         width: width,
         height: height,
         ema: 1.0,
         despill: cfg.despill,
         edgeChoke: cfg.edgeChoke,
         hasPrev: false,
         prevAlpha: &prevAlpha,
         outScanlines: &scanlines
       ) {
      composited = true
    }
    if !composited {
      // Match video-loop resilience: if Vision yields no observation on an empty frame, emit a valid transparent RGBA PNG.
      for y in 0..<height {
        let rowBase = y * scanRowBytes
        scanlines[rowBase] = 0
        for x in 0..<width {
          let off = rowBase + 1 + x * 4
          scanlines[off] = 16
          scanlines[off + 1] = 18
          scanlines[off + 2] = 22
          scanlines[off + 3] = 0
        }
      }
    }
    guard encodeStoredPNG(
      width: width,
      height: height,
      scanlines: scanlines,
      zlibScratch: &zlibScratch,
      pngOut: &pngScratch,
      compressionLevel: Z_DEFAULT_COMPRESSION
    ) else {
      throw NSError(domain: "vision-person-matte", code: 10, userInfo: [NSLocalizedDescriptionKey: "Failed to encode still RGBA PNG at \(requestedStillSec)s"])
    }
    let postprocessSec = CFAbsoluteTimeGetCurrent() - tPost0

    let outURL = URL(fileURLWithPath: cfg.outputPath)
    try pngScratch.withUnsafeBytes { rawBuf in
      try Data(rawBuf).write(to: outURL, options: .atomic)
    }

    let totalMs = (CFAbsoluteTimeGetCurrent() - tTotalStart) * 1000.0
    let stillReport = StillReport(
      ok: true,
      mode: "still",
      input: cfg.inputPath,
      output: cfg.outputPath,
      width: width,
      height: height,
      fps: fps,
      quality: cfg.quality,
      stillAtSec: requestedStillSec,
      actualPtsSec: (actualPts * 10000.0).rounded() / 10000.0,
      elapsedMs: (totalMs * 100.0).rounded() / 100.0,
      segmentationMs: (segmentationSec * 100000.0).rounded() / 100.0,
      postprocessMs: (postprocessSec * 100000.0).rounded() / 100.0
    )
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.sortedKeys]
    let encoded = try encoder.encode(stillReport)
    if let json = String(data: encoded, encoding: .utf8) {
      print(json)
    }
    return
  }

  let ranges = parseRanges(cfg: cfg, durationSec: durationSec)

  let (ffmpegProc, ffmpegStdin, errBox, errGroup) = try spawnFfmpeg(
    ffmpegPath: cfg.ffmpegPath,
    fps: fps,
    crf: cfg.crf,
    cpuUsed: cfg.cpuUsed,
    threads: cfg.threads,
    outputPath: cfg.outputPath
  )

  // Pre-encoded transparent PNG frame (neutral zero-chroma dark RGB + alpha 0) for skipped timeline segments
  var transparentScanlines = [UInt8](repeating: 0, count: scanlinesCount)
  for y in 0..<height {
    let rowBase = y * scanRowBytes
    transparentScanlines[rowBase] = 0
    for x in 0..<width {
      let off = rowBase + 1 + x * 4
      transparentScanlines[off] = 16
      transparentScanlines[off + 1] = 18
      transparentScanlines[off + 2] = 22
      transparentScanlines[off + 3] = 0
    }
  }
  var transparentPNGBytes = [UInt8]()
  guard encodeStoredPNG(
    width: width,
    height: height,
    scanlines: transparentScanlines,
    zlibScratch: &zlibScratch,
    pngOut: &transparentPNGBytes
  ) else {
    throw NSError(domain: "vision-person-matte", code: 5, userInfo: [NSLocalizedDescriptionKey: "Failed to encode transparent PNG template"])
  }
  let transparentFrame = Data(transparentPNGBytes)

  let sequenceHandler = VNSequenceRequestHandler()
  let segRequest = VNGeneratePersonSegmentationRequest()
  segRequest.qualityLevel = cfg.quality == "balanced" ? .balanced : .accurate
  segRequest.outputPixelFormat = kCVPixelFormatType_OneComponent8
  var forcedCpuFallback = false

  var framesTotal = 0
  var framesSegmented = 0
  var segmentationSec = 0.0
  var postprocessSec = 0.0
  var writeSec = 0.0

  func writeFrameBytes(_ data: Data) throws {
    let t0 = CFAbsoluteTimeGetCurrent()
    try ffmpegStdin.write(contentsOf: data)
    writeSec += CFAbsoluteTimeGetCurrent() - t0
  }

  func processInterval(startSec: Double, endSec: Double, filterByRanges: Bool) throws {
    let reader = try AVAssetReader(asset: asset)
    if !filterByRanges {
      let startCM = CMTime(seconds: startSec, preferredTimescale: 60000)
      let durCM = CMTime(seconds: max(0.001, endSec - startSec), preferredTimescale: 60000)
      reader.timeRange = CMTimeRange(start: startCM, duration: durCM)
    }
    let outputSettings: [String: Any] = [
      kCVPixelBufferPixelFormatTypeKey as String: Int(kCVPixelFormatType_32BGRA),
    ]
    let readerOutput: AVAssetReaderOutput
    if let comp = orientationComposition {
      let compOut = AVAssetReaderVideoCompositionOutput(videoTracks: [videoTrack], videoSettings: outputSettings)
      compOut.videoComposition = comp
      compOut.alwaysCopiesSampleData = false
      readerOutput = compOut
    } else {
      let trackOut = AVAssetReaderTrackOutput(track: videoTrack, outputSettings: outputSettings)
      trackOut.alwaysCopiesSampleData = false
      readerOutput = trackOut
    }
    guard reader.canAdd(readerOutput) else {
      throw NSError(domain: "vision-person-matte", code: 3, userInfo: [NSLocalizedDescriptionKey: "Cannot attach AVAssetReaderOutput"])
    }
    reader.add(readerOutput)
    guard reader.startReading() else {
      throw reader.error ?? NSError(domain: "vision-person-matte", code: 4, userInfo: [NSLocalizedDescriptionKey: "AVAssetReader failed to start"])
    }

    var hasPrevInRun = false
    while reader.status == .reading {
      var didContinue = false
      try autoreleasepool {
        guard let sample = readerOutput.copyNextSampleBuffer() else { return }
        didContinue = true
        let ptsSec = CMTimeGetSeconds(CMSampleBufferGetPresentationTimeStamp(sample))

        if filterByRanges && !timeInRanges(ptsSec, ranges, halfFrameTol: halfFrameTol) {
          hasPrevInRun = false
          try writeFrameBytes(transparentFrame)
          framesTotal += 1
          return
        }

        guard let pixelBuffer = CMSampleBufferGetImageBuffer(sample) else { return }
        let tSeg0 = CFAbsoluteTimeGetCurrent()
        do {
          try sequenceHandler.perform([segRequest], on: pixelBuffer, orientation: .up)
        } catch {
          if !forcedCpuFallback {
            if #available(macOS 14.0, *) {
              if let cpu = MLComputeDevice.allComputeDevices.first(where: { if case .cpu = $0 { return true }; return false }) {
                segRequest.setComputeDevice(cpu, for: .main)
              }
            }
            forcedCpuFallback = true
            try sequenceHandler.perform([segRequest], on: pixelBuffer, orientation: .up)
          } else {
            throw error
          }
        }
        segmentationSec += CFAbsoluteTimeGetCurrent() - tSeg0

        let tPost0 = CFAbsoluteTimeGetCurrent()
        guard let maskObs = segRequest.results?.first as? VNPixelBufferObservation else {
          hasPrevInRun = false
          try writeFrameBytes(transparentFrame)
          framesTotal += 1
          return
        }
        let okMask = upscaleAndSmoothMask(
          maskBuffer: maskObs.pixelBuffer,
          dstWidth: width,
          dstHeight: height,
          featherRadius: cfg.featherRadius,
          upscaled: &upscaledMask,
          smoothed: &smoothedMask
        )
        if !okMask {
          hasPrevInRun = false
          try writeFrameBytes(transparentFrame)
          framesTotal += 1
          return
        }

        guard compositeCleanRGBAScanlines(
          frameBuffer: pixelBuffer,
          mask: smoothedMask,
          width: width,
          height: height,
          ema: cfg.ema,
          despill: cfg.despill,
          edgeChoke: cfg.edgeChoke,
          hasPrev: hasPrevInRun,
          prevAlpha: &prevAlpha,
          outScanlines: &scanlines
        ) else {
          let actualW = CVPixelBufferGetWidth(pixelBuffer)
          let actualH = CVPixelBufferGetHeight(pixelBuffer)
          throw NSError(
            domain: "vision-person-matte",
            code: 7,
            userInfo: [NSLocalizedDescriptionKey: "Decoded frame dimensions \(actualW)x\(actualH) do not match expected \(width)x\(height)"]
          )
        }
        hasPrevInRun = true
        guard encodeStoredPNG(
          width: width,
          height: height,
          scanlines: scanlines,
          zlibScratch: &zlibScratch,
          pngOut: &pngScratch
        ) else {
          throw NSError(domain: "vision-person-matte", code: 6, userInfo: [NSLocalizedDescriptionKey: "Failed to encode RGBA PNG frame"])
        }
        postprocessSec += CFAbsoluteTimeGetCurrent() - tPost0

        let frameData = pngScratch.withUnsafeBytes { Data($0) }
        try writeFrameBytes(frameData)
        framesTotal += 1
        framesSegmented += 1
      }
      if !didContinue { break }
    }
    if reader.status == .failed, let err = reader.error {
      throw err
    }
  }

  var streamError: Error? = nil
  do {
    if cfg.preserveTimeline {
      try processInterval(startSec: 0.0, endSec: durationSec, filterByRanges: true)
    } else {
      for r in ranges {
        try processInterval(startSec: r.startSec, endSec: r.endSec, filterByRanges: false)
      }
    }
  } catch {
    streamError = error
  }

  let tWait0 = CFAbsoluteTimeGetCurrent()
  try? ffmpegStdin.close()
  ffmpegProc.waitUntilExit()
  errGroup.wait()
  let encodeWaitSec = writeSec + (CFAbsoluteTimeGetCurrent() - tWait0)

  let errString = String(data: errBox.pointee, encoding: .utf8) ?? ""
  errBox.deinitialize(count: 1)
  errBox.deallocate()

  if let err = streamError {
    let suffix = errString.trimmingCharacters(in: .whitespacesAndNewlines)
    let detail = suffix.isEmpty ? err.localizedDescription : "\(err.localizedDescription) (ffmpeg: \(suffix))"
    throw NSError(domain: "vision-person-matte", code: 8, userInfo: [NSLocalizedDescriptionKey: detail])
  }

  if ffmpegProc.terminationStatus != 0 {
    fputs("ffmpeg exited with status \(ffmpegProc.terminationStatus): \(errString)\n", stderr)
    exit(1)
  }

  let totalMs = (CFAbsoluteTimeGetCurrent() - tTotalStart) * 1000.0
  let report = MatteReport(
    ok: true,
    input: cfg.inputPath,
    output: cfg.outputPath,
    width: width,
    height: height,
    fps: fps,
    quality: cfg.quality,
    preserveTimeline: cfg.preserveTimeline,
    framesTotal: framesTotal,
    framesSegmented: framesSegmented,
    ranges: ranges,
    elapsedMs: (totalMs * 100.0).rounded() / 100.0,
    segmentationMs: (segmentationSec * 100000.0).rounded() / 100.0,
    postprocessMs: (postprocessSec * 100000.0).rounded() / 100.0,
    encodeWaitMs: (encodeWaitSec * 100000.0).rounded() / 100.0,
    msPerFrame: framesTotal > 0 ? ((totalMs / Double(framesTotal)) * 100.0).rounded() / 100.0 : 0.0,
    msPerSegmentedFrame: framesSegmented > 0 ? (((segmentationSec + postprocessSec) * 1000.0 / Double(framesSegmented)) * 100.0).rounded() / 100.0 : 0.0
  )

  let encoder = JSONEncoder()
  encoder.outputFormatting = [.sortedKeys]
  let encoded = try encoder.encode(report)
  if let json = String(data: encoded, encoding: .utf8) {
    print(json)
  }
}

do {
  try runMain()
} catch {
  fputs("vision-person-matte failed: \(error.localizedDescription)\n", stderr)
  exit(1)
}
