import Foundation
import NaturalLanguage

struct EmbedRequest: Decodable {
    let texts: [String]
    let language: String?
}

struct EmbedResponse: Encodable {
    let ok: Bool
    let dimension: Int
    let method: String
    let vectors: [[Double]]
}

func normalize(_ v: [Double]) -> [Double] {
    var normSq = 0.0
    for x in v { normSq += x * x }
    if normSq <= 1e-12 { return v }
    let inv = 1.0 / sqrt(normSq)
    return v.map { Double(round(100000.0 * ($0 * inv)) / 100000.0) }
}

let inputData = FileHandle.standardInput.readDataToEndOfFile()
guard let req = try? JSONDecoder().decode(EmbedRequest.self, from: inputData) else {
    let err = "{\"ok\":false,\"error\":\"Invalid JSON input\"}\n"
    FileHandle.standardOutput.write(Data(err.utf8))
    exit(1)
}

let lang: NLLanguage = (req.language == "en") ? .english : .spanish
if let sentenceEmb = NLEmbedding.sentenceEmbedding(for: lang) ?? NLEmbedding.sentenceEmbedding(for: .english) {
    let dim = sentenceEmb.dimension
    let vectors: [[Double]] = req.texts.map { text in
        let clean = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if clean.isEmpty { return Array(repeating: 0.0, count: dim) }
        if let vec = sentenceEmb.vector(for: clean) {
            return normalize(vec)
        }
        return Array(repeating: 0.0, count: dim)
    }
    let out = EmbedResponse(ok: true, dimension: dim, method: "nl_sentence_embedding", vectors: vectors)
    if let encoded = try? JSONEncoder().encode(out) {
        FileHandle.standardOutput.write(encoded)
        FileHandle.standardOutput.write(Data("\n".utf8))
        exit(0)
    }
}

if let wordEmb = NLEmbedding.wordEmbedding(for: lang) ?? NLEmbedding.wordEmbedding(for: .english) {
    let dim = wordEmb.dimension
    let vectors: [[Double]] = req.texts.map { text in
        let tokenizer = NLTokenizer(unit: .word)
        tokenizer.string = text.lowercased()
        var sum = Array(repeating: 0.0, count: dim)
        var count = 0.0
        tokenizer.enumerateTokens(in: text.lowercased().startIndex..<text.lowercased().endIndex) { range, _ in
            let token = String(text.lowercased()[range])
            if let v = wordEmb.vector(for: token) {
                for i in 0..<dim { sum[i] += v[i] }
                count += 1.0
            }
            return true
        }
        if count > 0 {
            for i in 0..<dim { sum[i] /= count }
        }
        return normalize(sum)
    }
    let out = EmbedResponse(ok: true, dimension: dim, method: "nl_word_mean_embedding", vectors: vectors)
    if let encoded = try? JSONEncoder().encode(out) {
        FileHandle.standardOutput.write(encoded)
        FileHandle.standardOutput.write(Data("\n".utf8))
        exit(0)
    }
}

let fallbackErr = "{\"ok\":false,\"error\":\"NLEmbedding unavailable\"}\n"
FileHandle.standardOutput.write(Data(fallbackErr.utf8))
exit(2)
