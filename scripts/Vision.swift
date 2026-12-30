// Standalone offline helper. The caller supplies only JPG frames rendered to the project cache.
import Foundation
import Vision

func infer(_ path: String) -> [String: Any] {
    let classifier = VNClassifyImageRequest()
    let faces = VNDetectFaceRectanglesRequest()
    let pose = VNDetectHumanBodyPoseRequest()
    let text = VNRecognizeTextRequest()
    text.recognitionLanguages = ["zh-Hans", "en-US"]
    text.recognitionLevel = .accurate
    text.usesLanguageCorrection = false
    text.minimumTextHeight = 0.04
    let handler = VNImageRequestHandler(url: URL(fileURLWithPath: path), options: [:])
    var result: [String: Any] = [:]
    do {
        try handler.perform([classifier, faces, pose])
        let labels = (classifier.results ?? []).filter { $0.confidence >= 0.19 }.prefix(8)
        result["labels"] = labels.map { $0.identifier.replacingOccurrences(of: "_", with: " ") }
        result["confidence"] = labels.map { $0.confidence }
        var hints: Set<String> = []
        let boxes = (faces.results ?? []).filter { $0.confidence >= 0.65 }
        if let face = boxes.max(by: { $0.boundingBox.height < $1.boundingBox.height }) {
            let box = face.boundingBox
            hints.insert("人物")
            hints.insert(box.height >= 0.32 ? "近景" : box.height >= 0.15 ? "中景" : "远景")
            hints.insert(box.midX < 0.34 ? "人物靠左" : box.midX > 0.66 ? "人物靠右" : "人物居中")
            if boxes.count > 1 { hints.insert("多人") }
        }
        for human in (pose.results ?? []) {
            guard let joints = try? human.recognizedPoints(.all) else { continue }
            if let neck = joints[.neck], neck.confidence >= 0.5 { hints.insert("人物") }
            for (wrist, shoulder) in [(VNHumanBodyPoseObservation.JointName.leftWrist, VNHumanBodyPoseObservation.JointName.leftShoulder),
                                     (.rightWrist, .rightShoulder)] {
                guard let w = joints[wrist], let s = joints[shoulder],
                      min(w.confidence, s.confidence) > 0.5 else { continue }
                if w.location.y > s.location.y + 0.045 { hints.insert("举手") }
            }
        }
        result["cues"] = hints.sorted()
    } catch {
        result["error"] = error.localizedDescription
    }
    if (try? handler.perform([text])) != nil {
        result["ocr"] = (text.results ?? []).prefix(12).compactMap { $0.topCandidates(1).first?.string }.joined(separator: " ")
    }
    return result
}

let input = try JSONDecoder().decode([String].self, from: FileHandle.standardInput.readDataToEndOfFile())
let rows = input.map { path in autoreleasepool { infer(path) } }
FileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject: rows))
