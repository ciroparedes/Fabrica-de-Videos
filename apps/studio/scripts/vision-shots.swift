import AVFoundation
import CoreGraphics
import CoreML
import Foundation
import ImageIO
import Vision

struct FrameInput: Decodable {
  let atMs: Double
  let frameIndex: Int
  let file: String
}

struct SegmentInput: Decodable {
  let id: String
  let startMs: Double
  let endMs: Double
}

struct VisionRequest: Decodable {
  let durationMs: Double
  let frames: [FrameInput]
  let segments: [SegmentInput]?
}

struct NormalizedRect: Codable, Equatable {
  let x: Double
  let y: Double
  let w: Double
  let h: Double
}

struct ShotOutput: Encodable {
  let id: String
  let startMs: Double
  let endMs: Double
  let regions: [String: NormalizedRect]
  let protectedRegionIds: [String]
  let freeZones: [NormalizedRect]
}

struct VisualOutput: Encodable {
  let hasPresenter: Bool
  let hasBurnedInCaptions: Bool
  let shots: [ShotOutput]
}

struct CLIResponse: Encodable {
  let ok: Bool
  let visual: VisualOutput
}

struct ImageRegionsOutput: Encodable {
  let ok: Bool
  let width: Int
  let height: Int
  let faces: [NormalizedRect]
  let humans: [NormalizedRect]
  let face: NormalizedRect?
  let head: NormalizedRect?
  let person: NormalizedRect?
}

private func clampInt(_ value: Int, _ lo: Int, _ hi: Int) -> Int {
  return min(hi, max(lo, value))
}

/// Convert raw top-left coordinates into strictly valid [0..1] 4-decimal NormalizedRect:
/// 0 <= x < 1, 0 <= y < 1, w > 0, h > 0, x + w <= 1, y + h <= 1.
private func makeTopLeftRect(x rawX: Double, y rawY: Double, w rawW: Double, h rawH: Double) -> NormalizedRect? {
  guard rawW.isFinite, rawH.isFinite, rawX.isFinite, rawY.isFinite else { return nil }
  guard rawW > 0.0001, rawH > 0.0001 else { return nil }
  var left = clampInt(Int((rawX * 10000.0).rounded()), 0, 9998)
  var top = clampInt(Int((rawY * 10000.0).rounded()), 0, 9998)
  let right = clampInt(Int(((rawX + rawW) * 10000.0).rounded()), left + 1, 10000)
  let bottom = clampInt(Int(((rawY + rawH) * 10000.0).rounded()), top + 1, 10000)
  var wInt = max(1, right - left)
  var hInt = max(1, bottom - top)
  if left + wInt > 10000 { wInt = 10000 - left }
  if top + hInt > 10000 { hInt = 10000 - top }
  if wInt < 1 { left = 9998; wInt = 1 }
  if hInt < 1 { top = 9998; hInt = 1 }

  var x = Double(left) / 10000.0
  var y = Double(top) / 10000.0
  var w = Double(wInt) / 10000.0
  var h = Double(hInt) / 10000.0
  while x + w > 1.0 {
    if wInt > 1 {
      wInt -= 1
      w = Double(wInt) / 10000.0
    } else {
      left = max(0, left - 1)
      x = Double(left) / 10000.0
    }
  }
  while y + h > 1.0 {
    if hInt > 1 {
      hInt -= 1
      h = Double(hInt) / 10000.0
    } else {
      top = max(0, top - 1)
      y = Double(top) / 10000.0
    }
  }
  return NormalizedRect(x: x, y: y, w: w, h: h)
}

/// Convert Vision bottom-left bounding box into top-left NormalizedRect.
private func fromVisionBox(_ bbox: CGRect) -> NormalizedRect? {
  let rawX = Double(bbox.origin.x)
  let rawW = Double(bbox.size.width)
  let rawH = Double(bbox.size.height)
  let rawY = 1.0 - Double(bbox.origin.y) - rawH
  return makeTopLeftRect(x: rawX, y: rawY, w: rawW, h: rawH)
}

private func unionRect(_ a: NormalizedRect, _ b: NormalizedRect) -> NormalizedRect {
  let x0 = min(a.x, b.x)
  let y0 = min(a.y, b.y)
  let x1 = max(a.x + a.w, b.x + b.w)
  let y1 = max(a.y + a.h, b.y + b.h)
  return makeTopLeftRect(x: x0, y: y0, w: x1 - x0, h: y1 - y0) ?? a
}

private func deriveHead(from face: NormalizedRect, person: NormalizedRect? = nil) -> NormalizedRect {
  let x0 = max(0.0, face.x - 0.18 * face.w)
  let x1 = min(1.0, face.x + face.w + 0.18 * face.w)
  var y0 = max(0.0, face.y - 0.46 * face.h)
  if let p = person, p.y < y0, face.y - p.y <= 0.85 * face.h {
    y0 = max(0.0, p.y)
  }
  let y1 = min(1.0, face.y + face.h + 0.20 * face.h)
  return makeTopLeftRect(x: x0, y: y0, w: x1 - x0, h: y1 - y0) ?? face
}

private func computeFreeZones(head: NormalizedRect?, face: NormalizedRect?, person: NormalizedRect?) -> [NormalizedRect] {
  var zones: [NormalizedRect] = []
  let guardBox: NormalizedRect? = {
    if let h = head, let f = face { return unionRect(h, f) }
    return head ?? face ?? person
  }()

  guard let subject = guardBox else {
    if let def = makeTopLeftRect(x: 0.06, y: 0.56, w: 0.88, h: 0.28) {
      return [def]
    }
    return []
  }

  let subjectBottom = subject.y + subject.h
  if subjectBottom <= 0.54 {
    if let lower = makeTopLeftRect(x: 0.06, y: 0.56, w: 0.88, h: 0.28) {
      zones.append(lower)
    }
  } else {
    let startY = subjectBottom + 0.04
    if startY < 0.74, let lower = makeTopLeftRect(x: 0.06, y: startY, w: 0.88, h: 0.86 - startY) {
      zones.append(lower)
    }
  }

  if subject.y >= 0.24 {
    let availH = subject.y - 0.10
    if availH >= 0.12, let upper = makeTopLeftRect(x: 0.06, y: 0.06, w: 0.88, h: availH) {
      zones.append(upper)
    }
  }

  return zones
}

struct FrameObservation {
  let atMs: Double
  let face: NormalizedRect?
  let head: NormalizedRect?
  let person: NormalizedRect?
  let hasCaptionText: Bool
}

private func performRequest(_ handler: VNImageRequestHandler, _ request: VNRequest) {
  do {
    try handler.perform([request])
  } catch {
    if #available(macOS 14.0, *) {
      if let cpu = MLComputeDevice.allComputeDevices.first(where: { if case .cpu = $0 { return true }; return false }) {
        request.setComputeDevice(cpu, for: .main)
      }
    }
    try? handler.perform([request])
  }
}

private func analyzeFrame(_ frame: FrameInput) -> FrameObservation {
  let url = URL(fileURLWithPath: frame.file)
  guard let source = CGImageSourceCreateWithURL(url as CFURL, nil),
        let cgImage = CGImageSourceCreateImageAtIndex(source, 0, nil) else {
    return FrameObservation(atMs: frame.atMs, face: nil, head: nil, person: nil, hasCaptionText: false)
  }

  let handler = VNImageRequestHandler(cgImage: cgImage, orientation: .up, options: [:])

  let faceReq = VNDetectFaceRectanglesRequest()
  performRequest(handler, faceReq)
  let largestFace = (faceReq.results ?? [])
    .max(by: { ($0.boundingBox.width * $0.boundingBox.height) < ($1.boundingBox.width * $1.boundingBox.height) })
    .flatMap { fromVisionBox($0.boundingBox) }

  let humanUpperReq = VNDetectHumanRectanglesRequest()
  humanUpperReq.upperBodyOnly = true
  performRequest(handler, humanUpperReq)

  let humanFullReq = VNDetectHumanRectanglesRequest()
  humanFullReq.upperBodyOnly = false
  performRequest(handler, humanFullReq)

  let allHumans = ((humanUpperReq.results ?? []) + (humanFullReq.results ?? []))
    .compactMap { fromVisionBox($0.boundingBox) }
  var rawPerson: NormalizedRect? = nil
  if !allHumans.isEmpty {
    if let anchor = largestFace {
      let overlapping = allHumans.filter { h in
        let ix0 = max(h.x, anchor.x)
        let iy0 = max(h.y, anchor.y)
        let ix1 = min(h.x + h.w, anchor.x + anchor.w)
        let iy1 = min(h.y + h.h, anchor.y + anchor.h)
        return ix1 > ix0 - 0.05 && iy1 > iy0 - 0.12
      }
      let pool = overlapping.isEmpty ? allHumans : overlapping
      var merged = pool[0]
      for item in pool.dropFirst() {
        merged = unionRect(merged, item)
      }
      rawPerson = merged
    } else {
      rawPerson = allHumans.max(by: { ($0.w * $0.h) < ($1.w * $1.h) })
    }
  }
  let derivedHead = largestFace.map { deriveHead(from: $0, person: rawPerson) }
  var detectedPerson: NormalizedRect? = nil
  if let p = rawPerson {
    if let anchor = derivedHead ?? largestFace {
      detectedPerson = unionRect(p, anchor)
    } else {
      detectedPerson = p
    }
  }

  let textReq = VNRecognizeTextRequest()
  textReq.recognitionLevel = .fast
  textReq.usesLanguageCorrection = false
  performRequest(handler, textReq)

  var captionBoxes: [NormalizedRect] = []
  var captionTokenCount = 0
  var captionLetterCount = 0
  for obs in textReq.results ?? [] {
    guard let topCandidate = obs.topCandidates(1).first,
          topCandidate.confidence >= 0.45,
          !topCandidate.string.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
          let box = fromVisionBox(obs.boundingBox) else {
      continue
    }
    let cy = box.y + box.h * 0.5
    let inCaptionBand = (box.y >= 0.35 && (box.y + box.h) <= 0.97) || (cy >= 0.37 && cy <= 0.96)
    let isHorizontal = box.w > box.h * 1.1
    if inCaptionBand && isHorizontal {
      captionBoxes.append(box)
      let alphaTokens = topCandidate.string
        .components(separatedBy: CharacterSet.letters.inverted)
        .filter { $0.count >= 2 }
      captionTokenCount += alphaTokens.count
      captionLetterCount += alphaTokens.reduce(0) { $0 + $1.count }
    }
  }

  var hasCaptionSpan = captionBoxes.contains(where: { $0.w >= 0.22 })
  if !hasCaptionSpan && captionBoxes.count >= 1 && captionTokenCount >= 2 && captionLetterCount >= 6 {
    let minX = captionBoxes.map { $0.x }.min() ?? 0.0
    let maxX = captionBoxes.map { $0.x + $0.w }.max() ?? 0.0
    if maxX - minX >= 0.12 {
      hasCaptionSpan = true
    }
  }
  if !hasCaptionSpan && captionBoxes.count >= 2 {
    for i in 0..<captionBoxes.count {
      let baseCy = captionBoxes[i].y + captionBoxes[i].h * 0.5
      var minX = captionBoxes[i].x
      var maxX = captionBoxes[i].x + captionBoxes[i].w
      for j in 0..<captionBoxes.count where j != i {
        let otherCy = captionBoxes[j].y + captionBoxes[j].h * 0.5
        if abs(baseCy - otherCy) <= 0.035 {
          minX = min(minX, captionBoxes[j].x)
          maxX = max(maxX, captionBoxes[j].x + captionBoxes[j].w)
        }
      }
      if maxX - minX >= 0.22 {
        hasCaptionSpan = true
        break
      }
    }
  }

  return FrameObservation(
    atMs: frame.atMs,
    face: largestFace,
    head: derivedHead,
    person: detectedPerson,
    hasCaptionText: hasCaptionSpan
  )
}

private struct TimeWindow {
  let startMs: Double
  let endMs: Double
}

private func subdivideWindowByFrames(_ window: TimeWindow, isLastWindow: Bool, sortedFrames: [FrameObservation]) -> [TimeWindow] {
  let local = sortedFrames.filter {
    $0.atMs >= window.startMs - 0.001 && (isLastWindow ? $0.atMs <= window.endMs + 0.001 : $0.atMs < window.endMs - 0.001)
  }
  if local.count <= 1 {
    return [window]
  }
  var cutPoints: [Double] = [window.startMs]
  for i in 1..<local.count {
    let prevAnchor = local[i - 1].head ?? local[i - 1].person
    let currAnchor = local[i].head ?? local[i].person
    var shouldSplit = false
    if let pa = prevAnchor, let ca = currAnchor {
      let dx = abs((pa.x + pa.w * 0.5) - (ca.x + ca.w * 0.5))
      let dy = abs((pa.y + pa.h * 0.5) - (ca.y + ca.h * 0.5))
      if dx > 0.12 || dy > 0.12 {
        shouldSplit = true
      }
    } else if (prevAnchor == nil) != (currAnchor == nil) {
      shouldSplit = true
    }
    if shouldSplit {
      let mid = ((local[i - 1].atMs + local[i].atMs) * 0.5).rounded()
      if mid > cutPoints.last! + 1.0 && mid < window.endMs - 1.0 {
        cutPoints.append(mid)
      }
    }
  }
  cutPoints.append(window.endMs)
  var result: [TimeWindow] = []
  for i in 0..<(cutPoints.count - 1) {
    result.append(TimeWindow(startMs: cutPoints[i], endMs: cutPoints[i + 1]))
  }
  return result
}

private func buildTimeWindows(durationMs: Double, frames: [FrameObservation], segments: [SegmentInput]?) -> [TimeWindow] {
  guard durationMs > 0 else { return [] }
  var baseWindows: [TimeWindow] = []
  if let segs = segments, !segs.isEmpty {
    let valid = segs
      .map { SegmentInput(id: $0.id, startMs: max(0.0, min(durationMs, $0.startMs)), endMs: max(0.0, min(durationMs, $0.endMs))) }
      .filter { $0.endMs > $0.startMs }
      .sorted(by: { $0.startMs < $1.startMs })
    if !valid.isEmpty {
      var cursor = 0.0
      for (idx, seg) in valid.enumerated() {
        let rawStart = idx == 0 ? 0.0 : max(cursor, seg.startMs)
        let s: Double
        if rawStart > cursor + 1.0 {
          baseWindows.append(TimeWindow(startMs: cursor, endMs: rawStart))
          s = rawStart
        } else {
          s = cursor
        }
        let e = idx == valid.count - 1 ? durationMs : max(s, seg.endMs)
        if e > s {
          baseWindows.append(TimeWindow(startMs: s, endMs: e))
          cursor = e
        }
      }
      if cursor < durationMs - 0.001 {
        if let last = baseWindows.popLast() {
          baseWindows.append(TimeWindow(startMs: last.startMs, endMs: durationMs))
        } else {
          baseWindows.append(TimeWindow(startMs: 0.0, endMs: durationMs))
        }
      }
    }
  }
  if baseWindows.isEmpty {
    baseWindows = [TimeWindow(startMs: 0.0, endMs: durationMs)]
  }
  let sorted = frames.sorted(by: { $0.atMs < $1.atMs })
  var windows: [TimeWindow] = []
  for (idx, win) in baseWindows.enumerated() {
    windows.append(contentsOf: subdivideWindowByFrames(win, isLastWindow: idx == baseWindows.count - 1, sortedFrames: sorted))
  }
  return windows
}

private func detectFacesAndHumans(cgImage: CGImage) -> (faces: [NormalizedRect], humans: [NormalizedRect]) {
  let handler = VNImageRequestHandler(cgImage: cgImage, orientation: .up, options: [:])
  let faceReq = VNDetectFaceRectanglesRequest()
  performRequest(handler, faceReq)
  let faces = (faceReq.results ?? []).compactMap { fromVisionBox($0.boundingBox) }
  let humanUpperReq = VNDetectHumanRectanglesRequest()
  humanUpperReq.upperBodyOnly = true
  performRequest(handler, humanUpperReq)
  let humanFullReq = VNDetectHumanRectanglesRequest()
  humanFullReq.upperBodyOnly = false
  performRequest(handler, humanFullReq)
  let humans = ((humanUpperReq.results ?? []) + (humanFullReq.results ?? [])).compactMap { fromVisionBox($0.boundingBox) }
  return (faces, humans)
}

private func analyzeImageSubjects(file: String) -> ImageRegionsOutput {
  let url = URL(fileURLWithPath: file)
  guard let source = CGImageSourceCreateWithURL(url as CFURL, nil),
        let cgImage = CGImageSourceCreateImageAtIndex(source, 0, nil) else {
    return ImageRegionsOutput(ok: false, width: 0, height: 0, faces: [], humans: [], face: nil, head: nil, person: nil)
  }
  let (rawFaces, rawHumans) = detectFacesAndHumans(cgImage: cgImage)
  let sortedFaces = rawFaces.sorted { ($0.w * $0.h) > ($1.w * $1.h) }
  let largestFace = sortedFaces.first
  var rawPerson: NormalizedRect? = nil
  if !rawHumans.isEmpty {
    if let anchor = largestFace {
      let overlapping = rawHumans.filter { h in
        let ix0 = max(h.x, anchor.x), iy0 = max(h.y, anchor.y)
        let ix1 = min(h.x + h.w, anchor.x + anchor.w), iy1 = min(h.y + h.h, anchor.y + anchor.h)
        return ix1 > ix0 - 0.05 && iy1 > iy0 - 0.12
      }
      let pool = overlapping.isEmpty ? rawHumans : overlapping
      var merged = pool[0]
      for item in pool.dropFirst() { merged = unionRect(merged, item) }
      rawPerson = merged
    } else {
      rawPerson = rawHumans.max(by: { ($0.w * $0.h) < ($1.w * $1.h) })
    }
  }
  let derivedHead = largestFace.map { deriveHead(from: $0, person: rawPerson) }
  let detectedPerson = rawPerson.map { p in (derivedHead ?? largestFace).map { unionRect(p, $0) } ?? p }
  return ImageRegionsOutput(
    ok: true,
    width: cgImage.width,
    height: cgImage.height,
    faces: sortedFaces,
    humans: rawHumans,
    face: largestFace,
    head: derivedHead,
    person: detectedPerson
  )
}

struct EyeBlinkItemOutput: Codable {
  let file: String
  let faceDetected: Bool
  let leftEar: Double?
  let rightEar: Double?
  let meanEar: Double?
  let eyesClosed: Bool
}

struct EyeBlinkBatchOutput: Codable {
  let ok: Bool
  let thresholdEar: Double
  let results: [EyeBlinkItemOutput]
}

private func computeEyeAspectRatio(_ region: VNFaceLandmarkRegion2D?, faceBox: CGRect, imgW: Double, imgH: Double) -> Double? {
  guard let region = region, region.pointCount >= 4 else { return nil }
  let pts = region.normalizedPoints.map { pt -> CGPoint in
    let gx = (faceBox.origin.x + CGFloat(pt.x) * faceBox.width) * CGFloat(imgW)
    let gy = (faceBox.origin.y + CGFloat(pt.y) * faceBox.height) * CGFloat(imgH)
    return CGPoint(x: gx, y: gy)
  }
  guard let minXPt = pts.min(by: { $0.x < $1.x }),
        let maxXPt = pts.max(by: { $0.x < $1.x }),
        let minYPt = pts.min(by: { $0.y < $1.y }),
        let maxYPt = pts.max(by: { $0.y < $1.y }) else {
    return nil
  }
  let horiz = hypot(Double(maxXPt.x - minXPt.x), Double(maxXPt.y - minXPt.y))
  let vert = Double(maxYPt.y - minYPt.y)
  guard horiz > 1.0 else { return nil }
  return (vert / horiz * 10000.0).rounded() / 10000.0
}

private func analyzeEyeBlink(file: String, thresholdEar: Double) -> EyeBlinkItemOutput {
  let url = URL(fileURLWithPath: file)
  guard let source = CGImageSourceCreateWithURL(url as CFURL, nil),
        let cgImage = CGImageSourceCreateImageAtIndex(source, 0, nil) else {
    return EyeBlinkItemOutput(file: file, faceDetected: false, leftEar: nil, rightEar: nil, meanEar: nil, eyesClosed: false)
  }
  let handler = VNImageRequestHandler(cgImage: cgImage, orientation: .up, options: [:])
  let landmarksReq = VNDetectFaceLandmarksRequest()
  performRequest(handler, landmarksReq)
  guard let primaryFace = (landmarksReq.results ?? [])
    .max(by: { ($0.boundingBox.width * $0.boundingBox.height) < ($1.boundingBox.width * $1.boundingBox.height) }) else {
    return EyeBlinkItemOutput(file: file, faceDetected: false, leftEar: nil, rightEar: nil, meanEar: nil, eyesClosed: false)
  }
  let imgW = Double(cgImage.width)
  let imgH = Double(cgImage.height)
  let leftEar = computeEyeAspectRatio(primaryFace.landmarks?.leftEye, faceBox: primaryFace.boundingBox, imgW: imgW, imgH: imgH)
  let rightEar = computeEyeAspectRatio(primaryFace.landmarks?.rightEye, faceBox: primaryFace.boundingBox, imgW: imgW, imgH: imgH)
  let ears = [leftEar, rightEar].compactMap { $0 }
  let meanEar: Double? = ears.isEmpty ? nil : ((ears.reduce(0.0, +) / Double(ears.count)) * 10000.0).rounded() / 10000.0
  let closed = meanEar != nil && meanEar! < thresholdEar
  return EyeBlinkItemOutput(
    file: file,
    faceDetected: true,
    leftEar: leftEar,
    rightEar: rightEar,
    meanEar: meanEar,
    eyesClosed: closed
  )
}

struct OcrSampleItem: Codable {
  let atSec: Double
  let tokens: [String]
  let letterCount: Int
  let spanWidth: Double
  let box: NormalizedRect?
  let hit: Bool
}

struct OcrSubtitlesOutput: Codable {
  let ok: Bool
  let file: String
  let durationSec: Double
  let burnedInSubtitles: Bool
  let hitCount: Int
  let samples: [OcrSampleItem]
}

private func loadAssetDurationSeconds(_ asset: AVAsset) -> Double {
  let sem = DispatchSemaphore(value: 0)
  var loadedSec: Double = 0.0
  Task {
    if let dur = try? await asset.load(.duration) {
      let s = CMTimeGetSeconds(dur)
      if s.isFinite && s > 0.0 { loadedSec = s }
    }
    sem.signal()
  }
  sem.wait()
  return loadedSec
}

private func copyFrameSync(_ generator: AVAssetImageGenerator, at cmTime: CMTime) -> (CGImage, Double)? {
  let sem = DispatchSemaphore(value: 0)
  var outImage: CGImage? = nil
  var actualSec: Double = 0.0
  generator.generateCGImageAsynchronously(for: cmTime) { cgImg, actualTime, _ in
    outImage = cgImg
    let s = CMTimeGetSeconds(actualTime)
    actualSec = s.isFinite ? s : CMTimeGetSeconds(cmTime)
    sem.signal()
  }
  sem.wait()
  guard let img = outImage else { return nil }
  return (img, actualSec)
}

// Only the lip contours enter this measurement. Rotation and camera zoom
// cancel out by projecting onto the normal to the mouth, in mouth widths.
struct LipSample: Codable {
  let atMs: Int
  let aperture: Double
  let width: Double
}

private func lipSample(_ image: CGImage, atMs: Int) -> LipSample? {
  let request = VNDetectFaceLandmarksRequest()
  request.constellation = .constellation76Points
  let handler = VNImageRequestHandler(cgImage: image, orientation: .up, options: [:])
  performRequest(handler, request)
  guard let faces = request.results, faces.count == 1, let face = faces.first,
        face.confidence >= 0.8, abs(face.yaw?.doubleValue ?? 0) < 0.56,
        let outer = face.landmarks?.outerLips, let inner = face.landmarks?.innerLips,
        inner.pointCount > 4, outer.pointCount > 4 else { return nil }
  let width = face.boundingBox.width * CGFloat(image.width)
  let height = face.boundingBox.height * CGFloat(image.height)
  guard width >= 80 else { return nil }
  func points(_ contour: VNFaceLandmarkRegion2D) -> [CGPoint] {
    contour.normalizedPoints.map { CGPoint(x: $0.x * width, y: $0.y * height) }
  }
  let lips = points(outer)
  guard let a = lips.min(by: { $0.x < $1.x }), let b = lips.max(by: { $0.x < $1.x }),
        lips.allSatisfy({ $0.y > 0 && $0.y < height * 0.58 }) else { return nil }
  let dx = b.x - a.x, dy = b.y - a.y
  let span = hypot(dx, dy)
  guard span > width * 0.19 && span < width * 0.72 else { return nil }
  let projected = points(inner).map { (($0.y - a.y) * dx - ($0.x - a.x) * dy) / (span * span) }
  guard let top = projected.max(), let bottom = projected.min() else { return nil }
  guard let error = inner.precisionEstimatesPerPoint?.max(), error < 0.018 else { return nil }
  // Only closed mouths can result in a retry. Skip them if a hand covers the lips.
  if top - bottom < 0.05 {
    let hands = VNDetectHumanHandPoseRequest()
    performRequest(handler, hands)
    guard let observations = hands.results else { return nil }
    let centerY = (a.y + b.y) / 2
    let area = CGRect(x: face.boundingBox.minX + (a.x - span * 0.2) / CGFloat(image.width),
                      y: face.boundingBox.minY + (centerY - span * 0.5) / CGFloat(image.height),
                      width: 1.4 * span / CGFloat(image.width), height: span / CGFloat(image.height))
    for hand in observations {
      guard let points = try? hand.recognizedPoints(.all) else { return nil }
      if points.values.contains(where: { $0.confidence >= 0.3 && area.contains($0.location) }) { return nil }
    }
  }
  return LipSample(atMs: atMs, aperture: Double(top - bottom), width: Double(span / width))
}

private func sampleLips(file: String, times: [Int]) -> [LipSample] {
  let generator = AVAssetImageGenerator(asset: AVURLAsset(url: URL(fileURLWithPath: file)))
  generator.appliesPreferredTrackTransform = true
  generator.maximumSize = CGSize(width: 480, height: 854)
  generator.requestedTimeToleranceBefore = CMTime(value: 1, timescale: 36)
  generator.requestedTimeToleranceAfter = generator.requestedTimeToleranceBefore
  return times.compactMap { ms in
    autoreleasepool {
      guard let (image, sec) = copyFrameSync(generator, at: CMTime(value: Int64(ms), timescale: 1000))
        else { return nil }
      return lipSample(image, atMs: Int((sec * 1000).rounded()))
    }
  }
}

private func analyzeVideoSubtitlesOcr(file: String) -> OcrSubtitlesOutput {
  let url = URL(fileURLWithPath: file)
  guard FileManager.default.fileExists(atPath: file) else {
    return OcrSubtitlesOutput(ok: false, file: file, durationSec: 0.0, burnedInSubtitles: false, hitCount: 0, samples: [])
  }
  let asset = AVURLAsset(url: url, options: [AVURLAssetPreferPreciseDurationAndTimingKey: false])
  let rawDur = loadAssetDurationSeconds(asset)
  let durationSec = rawDur.isFinite && rawDur > 0.0 ? (rawDur * 1000.0).rounded() / 1000.0 : 0.0
  guard durationSec > 0.0 else {
    return OcrSubtitlesOutput(ok: false, file: file, durationSec: 0.0, burnedInSubtitles: false, hitCount: 0, samples: [])
  }

  let generator = AVAssetImageGenerator(asset: asset)
  generator.appliesPreferredTrackTransform = true
  generator.maximumSize = CGSize(width: 480, height: 854)
  let tol = CMTime(seconds: 1.0, preferredTimescale: 600)
  generator.requestedTimeToleranceBefore = tol
  generator.requestedTimeToleranceAfter = tol

  var sampleTimes: [Double] = []
  if durationSec <= 2.0 {
    sampleTimes.append(max(0.08, durationSec * 0.5))
  } else {
    var t = 0.8
    while t < durationSec - 0.2 {
      sampleTimes.append((t * 100.0).rounded() / 100.0)
      t += 2.0
    }
    if sampleTimes.isEmpty {
      sampleTimes.append(max(0.1, durationSec * 0.5))
    }
  }

  var samples: [OcrSampleItem] = []
  var hitCount = 0
  var lastActualSec: Double = -999.0

  for sec in sampleTimes {
    let cmTime = CMTime(seconds: sec, preferredTimescale: 600)
    guard let (cgImage, actualSec) = copyFrameSync(generator, at: cmTime) else {
      continue
    }
    if abs(actualSec - lastActualSec) < 0.05 {
      continue
    }
    lastActualSec = actualSec
    let handler = VNImageRequestHandler(cgImage: cgImage, orientation: .up, options: [:])
    let textReq = VNRecognizeTextRequest()
    textReq.recognitionLevel = .fast
    textReq.usesLanguageCorrection = false
    if #available(macOS 14.0, *) {
      if let cpu = MLComputeDevice.allComputeDevices.first(where: { if case .cpu = $0 { return true }; return false }) {
        textReq.setComputeDevice(cpu, for: .main)
      }
    }
    performRequest(handler, textReq)

    var frameTokens: [String] = []
    var frameBoxes: [NormalizedRect] = []
    for obs in textReq.results ?? [] {
      guard let topCandidate = obs.topCandidates(1).first,
            topCandidate.confidence >= 0.40,
            let box = fromVisionBox(obs.boundingBox) else {
        continue
      }
      let cy = box.y + box.h * 0.5
      let inBand = (box.y >= 0.35 && (box.y + box.h) <= 0.97) || (cy >= 0.35 && cy <= 0.97)
      let isHorizontal = box.w > box.h * 0.9
      guard inBand && isHorizontal else { continue }

      let alphaTokens = topCandidate.string
        .components(separatedBy: CharacterSet.letters.inverted)
        .filter { $0.count >= 2 }
      if !alphaTokens.isEmpty {
        frameTokens.append(contentsOf: alphaTokens)
        frameBoxes.append(box)
      }
    }

    let letterCount = frameTokens.reduce(0) { $0 + $1.count }
    var mergedBox: NormalizedRect? = nil
    for b in frameBoxes {
      mergedBox = mergedBox.map { unionRect($0, b) } ?? b
    }
    let spanWidth = mergedBox.map { ($0.w * 10000.0).rounded() / 10000.0 } ?? 0.0
    let hit = frameTokens.count >= 2 && letterCount >= 6 && spanWidth >= 0.12
    if hit { hitCount += 1 }
    if !frameTokens.isEmpty {
      samples.append(
        OcrSampleItem(
          atSec: (actualSec * 100.0).rounded() / 100.0,
          tokens: frameTokens,
          letterCount: letterCount,
          spanWidth: spanWidth,
          box: mergedBox,
          hit: hit
        )
      )
    }
    if hit { break }
  }

  return OcrSubtitlesOutput(
    ok: true,
    file: file,
    durationSec: durationSec,
    burnedInSubtitles: hitCount > 0,
    hitCount: hitCount,
    samples: samples
  )
}

struct OcrSubtitlesBatchOutput: Codable {
  let ok: Bool
  let results: [OcrSubtitlesOutput]
}

private func parseArguments() -> (requestPath: String?, imagePath: String?, blinkFiles: [String], blinkThreshold: Double, ocrSubtitlesFiles: [String], outputPath: String?) {
  let args = Array(CommandLine.arguments.dropFirst())
  var requestPath: String? = nil
  var imagePath: String? = nil
  var blinkFiles: [String] = []
  var blinkThreshold: Double = 0.152
  var ocrSubtitlesFiles: [String] = []
  var outputPath: String? = nil
  var i = 0
  while i < args.count {
    switch args[i] {
    case "--request":
      if i + 1 < args.count { requestPath = args[i + 1]; i += 2 } else { i += 1 }
    case "--image":
      if i + 1 < args.count { imagePath = args[i + 1]; i += 2 } else { i += 1 }
    case "--blink-check":
      if i + 1 < args.count { blinkFiles.append(args[i + 1]); i += 2 } else { i += 1 }
    case "--blink-threshold":
      if i + 1 < args.count, let v = Double(args[i + 1]) { blinkThreshold = v; i += 2 } else { i += 1 }
    case "--ocr-subtitles":
      if i + 1 < args.count { ocrSubtitlesFiles.append(args[i + 1]); i += 2 } else { i += 1 }
    case "--output":
      if i + 1 < args.count { outputPath = args[i + 1]; i += 2 } else { i += 1 }
    default:
      i += 1
    }
  }
  if requestPath == nil && imagePath == nil && blinkFiles.isEmpty && ocrSubtitlesFiles.isEmpty {
    fputs("Usage: vision-shots (--request <request.json> | --image <image.png> | --blink-check <img.png>... | --ocr-subtitles <clip.mp4>...) [--blink-threshold <ear>] [--output <output.json>]\n", stderr)
    exit(2)
  }
  return (requestPath, imagePath, blinkFiles, blinkThreshold, ocrSubtitlesFiles, outputPath)
}

if CommandLine.arguments.count == 4 && CommandLine.arguments[1] == "--lip-motion" {
  let times = CommandLine.arguments[3].split(separator: ",").compactMap { Int($0) }
  let samples = sampleLips(file: CommandLine.arguments[2], times: times)
  print(String(decoding: try JSONEncoder().encode(samples), as: UTF8.self))
  exit(0)
}
let (requestPath, imagePath, blinkFiles, blinkThreshold, ocrSubtitlesFiles, outputPath) = parseArguments()
if !ocrSubtitlesFiles.isEmpty {
  let encoder = JSONEncoder()
  encoder.outputFormatting = [.sortedKeys]
  if ocrSubtitlesFiles.count == 1 {
    let outStruct = analyzeVideoSubtitlesOcr(file: ocrSubtitlesFiles[0])
    let encoded = try encoder.encode(outStruct)
    if let out = outputPath {
      try encoded.write(to: URL(fileURLWithPath: out))
    }
    if let text = String(data: encoded, encoding: .utf8) {
      print(text)
    }
    exit(outStruct.ok ? 0 : 1)
  } else {
    let results = ocrSubtitlesFiles.map { analyzeVideoSubtitlesOcr(file: $0) }
    let batch = OcrSubtitlesBatchOutput(ok: results.allSatisfy { $0.ok }, results: results)
    let encoded = try encoder.encode(batch)
    if let out = outputPath {
      try encoded.write(to: URL(fileURLWithPath: out))
    }
    if let text = String(data: encoded, encoding: .utf8) {
      print(text)
    }
    exit(batch.ok ? 0 : 1)
  }
}
if !blinkFiles.isEmpty {
  let encoder = JSONEncoder()
  encoder.outputFormatting = [.sortedKeys]
  let batch = EyeBlinkBatchOutput(
    ok: true,
    thresholdEar: blinkThreshold,
    results: blinkFiles.map { analyzeEyeBlink(file: $0, thresholdEar: blinkThreshold) }
  )
  let encoded = try encoder.encode(batch)
  if let out = outputPath {
    try encoded.write(to: URL(fileURLWithPath: out))
  }
  if let text = String(data: encoded, encoding: .utf8) {
    print(text)
  }
  exit(0)
}
if let imgFile = imagePath {
  let encoder = JSONEncoder()
  encoder.outputFormatting = [.sortedKeys]
  let encoded = try encoder.encode(analyzeImageSubjects(file: imgFile))
  if let out = outputPath {
    try encoded.write(to: URL(fileURLWithPath: out))
  }
  if let text = String(data: encoded, encoding: .utf8) {
    print(text)
  }
  exit(0)
}
let requestData = try Data(contentsOf: URL(fileURLWithPath: requestPath!))
let request = try JSONDecoder().decode(VisionRequest.self, from: requestData)

let observations = request.frames.map { analyzeFrame($0) }
let presenterFrames = observations.filter { $0.face != nil || $0.person != nil }
let hasPresenter = !presenterFrames.isEmpty
let captionFrameCount = observations.filter { $0.hasCaptionText }.count
let hasBurnedInCaptions = captionFrameCount >= 2

var shots: [ShotOutput] = []
if hasPresenter && request.durationMs > 0 {
  let windows = buildTimeWindows(durationMs: request.durationMs, frames: observations, segments: request.segments)
  for (index, win) in windows.enumerated() {
    let isLast = index == windows.count - 1
    let windowObs = observations.filter {
      $0.atMs >= win.startMs - 0.001 && (isLast ? $0.atMs <= win.endMs + 0.001 : $0.atMs < win.endMs - 0.001)
    }
    let chosen: [FrameObservation]
    if !windowObs.isEmpty {
      // Respect actual observations in this window (including B-roll windows with zero presenter detections).
      chosen = windowObs.filter { $0.face != nil || $0.person != nil }
    } else {
      let mid = (win.startMs + win.endMs) * 0.5
      if let nearest = observations.min(by: { abs($0.atMs - mid) < abs($1.atMs - mid) }),
         (nearest.face != nil || nearest.person != nil) {
        chosen = [nearest]
      } else {
        chosen = []
      }
    }

    var mergedFace: NormalizedRect? = nil
    var mergedHead: NormalizedRect? = nil
    var mergedPerson: NormalizedRect? = nil
    for obs in chosen {
      if let f = obs.face { mergedFace = mergedFace.map { unionRect($0, f) } ?? f }
      if let h = obs.head { mergedHead = mergedHead.map { unionRect($0, h) } ?? h }
      if let p = obs.person { mergedPerson = mergedPerson.map { unionRect($0, p) } ?? p }
    }
    if mergedHead == nil, let f = mergedFace {
      mergedHead = deriveHead(from: f, person: mergedPerson)
    }

    var regions: [String: NormalizedRect] = [:]
    if let f = mergedFace { regions["face"] = f }
    if let h = mergedHead { regions["head"] = h }
    if let p = mergedPerson { regions["person"] = p }

    let protectedIds = ["head", "face"].filter { regions[$0] != nil }

    let freeZones = computeFreeZones(head: mergedHead, face: mergedFace, person: mergedPerson)
    shots.append(
      ShotOutput(
        id: "shot-\(index + 1)",
        startMs: win.startMs,
        endMs: win.endMs,
        regions: regions,
        protectedRegionIds: protectedIds,
        freeZones: freeZones
      )
    )
  }
}

let response = CLIResponse(
  ok: true,
  visual: VisualOutput(
    hasPresenter: hasPresenter,
    hasBurnedInCaptions: hasBurnedInCaptions,
    shots: shots
  )
)

let encoder = JSONEncoder()
encoder.outputFormatting = [.sortedKeys]
let encoded = try encoder.encode(response)
if let out = outputPath {
  try encoded.write(to: URL(fileURLWithPath: out))
}
if let text = String(data: encoded, encoding: .utf8) {
  print(text)
}
