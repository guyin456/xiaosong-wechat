import Foundation
import CoreImage
import AppKit
let message = FileHandle.standardInput.readDataToEndOfFile()
let filter = CIFilter(name: "CIQRCodeGenerator")!
filter.setValue(message, forKey: "inputMessage")
filter.setValue("M", forKey: "inputCorrectionLevel")
let qr = filter.outputImage!
let area = qr.extent.insetBy(dx: -5, dy: -5)
let framed = qr.composited(over: CIImage(color: CIColor.white).cropped(to: area))
let image = framed.transformed(by: CGAffineTransform(scaleX: 7, y: 7))
try CIContext().writePNGRepresentation(of: image, to: URL(fileURLWithPath: CommandLine.arguments[1]), format: .RGBA8, colorSpace: CGColorSpace(name: CGColorSpace.sRGB)!)
